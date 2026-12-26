#!/usr/bin/env python3
"""Runs the built editor against an emulated RND: real v1.4 firmware code, no hardware.

    npm run build && python3 firmware/test/fake_rnd.py path/to/RNDsynth-v1.4.bin [--stock] [--port 8790]

Then open http://localhost:8790. In the browser console:
  await rnd.button()             presses the RND's own button; rnd.button(5300) holds it for 5.3 seconds
  await rnd.button(5300, false)  the same with the editor not connected, so it hears nothing of it
  rnd.key(60, 100)               a key of a second, emulated MIDI keyboard; velocity 0 releases it
  rnd.log                        all MIDI traffic
  await rnd.state()              fingerprints of the synth's memory
The emulator renders no audio here; it only answers MIDI. Saved patterns stay until the script is stopped.
"""
import argparse, functools, hashlib, http.server, json, os, sys
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.join(HERE, '../..')
ap = argparse.ArgumentParser(); ap.add_argument('stock'); ap.add_argument('--stock', dest='plain', action='store_true')
ap.add_argument('--port', type=int, default=8790)
ap.add_argument('--dist', default=os.path.join(ROOT, 'dist')); args = ap.parse_args()
sys.argv = [sys.argv[0], args.stock]; sys.path.insert(0, HERE)
from test_patch import new, APP, TRK

rnd = new(patched=not args.plain)
SHIM = """<script>(() => {
  const log = [], input = { id: 'in', name: 'RND Synth MIDI (emulated)', state: 'connected', type: 'input' };
  let chain = Promise.resolve();
  const keyboard = { id: 'keys', name: 'Test keyboard (emulated)', state: 'connected', type: 'input' };
  const post = (path, data, heard = true) => (chain = chain.then(async () => {
    for (const m of await (await fetch(path, { method: 'POST', body: JSON.stringify(data) })).json()) {
      if (!heard) continue;
      log.push('< ' + m.map((b) => b.toString(16).padStart(2, '0')).join(' '));
      input.onmidimessage?.({ data: new Uint8Array(m) });
    }
  }));
  const output = { id: 'out', name: 'RND Synth MIDI (emulated)', state: 'connected', type: 'output', send(d) {
    log.push('> ' + Array.from(d, (b) => b.toString(16).padStart(2, '0')).join(' ')); post('/midi', Array.from(d)); } };
  const access = { inputs: new Map([['in', input], ['keys', keyboard]]), outputs: new Map([['out', output]]) };
  navigator.requestMIDIAccess = async () => access;
  window.rnd = { log, button: (ms = 60, heard = true) => post('/button', ms, heard),
    key: (note, velocity) => keyboard.onmidimessage?.({ data: new Uint8Array([velocity ? 0x90 : 0x80, note, velocity]) }),
    state: async () => (await chain, (await fetch('/state', { method: 'POST', body: '0' })).json()) };
})()</script>"""

def handle(m):
    if m[0] == 0xF0: return rnd.sysex(*m[1:-1])
    rnd.out = []; ch, kind = m[0] & 15, m[0] & 0xF0
    if kind == 0xB0: rnd.cc(ch + 1, m[1], m[2])
    elif kind in (0x80, 0x90):
        rnd.uc.mem_write(0x2001F800, bytes([ch, m[1], m[2], 0]))
        rnd.call(0x20E58 if kind == 0x90 and m[2] else 0x1AF4C, (APP + 0xC, 0x2001F800))
    return rnd.out

class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
    def reply(self, body, kind):
        self.send_response(200); self.send_header('Content-Type', kind); self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store'); self.end_headers(); self.wfile.write(body)
    def do_GET(self):
        if self.path.split('?')[0] not in ('/', '/index.html'): return super().do_GET()
        page = open(os.path.join(args.dist, 'index.html'), encoding='utf-8').read()
        self.reply(page.replace('<head>', '<head>' + SHIM, 1).encode(), 'text/html; charset=utf-8')
    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if self.path == '/state':           # everything that defines the sound, read from the synth's memory
            mem = {'track %d' % (i + 1): rnd.uc.mem_read(TRK + 0xD4 * i, 0xD4) for i in range(4)}
            mem.update(engines=rnd.uc.mem_read(0x24014000, TRK - 0x24014000), levels=rnd.uc.mem_read(0x24064200, 0x40),
                       reverb=rnd.uc.mem_read(0x2403BDD0 + 0x280A8, 0x1C))
            state = {k: hashlib.sha256(v).hexdigest()[:10] for k, v in mem.items()}
            state['replies'] = ' '.join(m.hex() for c in (0x18, 0x48, 0x49) for m in rnd.cmd(c))
            return self.reply(json.dumps(state).encode(), 'application/json')
        if self.path == '/button':          # held for that many milliseconds, through the firmware's own main loop
            rnd.button(True); out = list(rnd.main_loop(data)); rnd.button(False); out += rnd.main_loop(200)
        else: out = list(handle(data)); out += rnd.main_loop(5)
        self.reply(json.dumps([list(m) for m in out]).encode(), 'application/json')

print('http://localhost:%d (%s firmware)' % (args.port, 'official' if args.plain else 'patched'), flush=True)
http.server.HTTPServer(('127.0.0.1', args.port), functools.partial(Handler, directory=args.dist)).serve_forever()
