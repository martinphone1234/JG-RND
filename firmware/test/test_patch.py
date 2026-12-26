#!/usr/bin/env python3
"""Tests the patch by running stock and patched v1.4 firmware code in a CPU emulator.

    pip install unicorn
    python3 firmware/test/test_patch.py path/to/RNDsynth-v1.4.bin

This covers the synth engine and the MIDI handlers. It does not cover the hardware itself: USB, the
audio codec, flash storage, and whether everything still runs fast enough in real time.
"""
import hashlib, json, os, random, struct, sys
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
from rnd_emu import *

stock = open(sys.argv[1], 'rb').read()
doc = json.load(open(os.path.join(HERE, '../../public/firmware/rnd-v1.4-patch.json')))
assert hashlib.sha256(stock).hexdigest() == doc['baseSha256'], 'not the official v1.4 file'
img = bytearray(stock) + bytes(doc['resultSize'] - len(stock))
for r in doc['patches']:
    b = bytes.fromhex(r['bytesHex']); img[r['offset']:r['offset'] + len(b)] = b
img = bytes(img); assert hashlib.sha256(img).hexdigest() == doc['resultSha256']

def target(image, off):
    h1, h2 = struct.unpack_from('<HH', image, off)
    s = h1 >> 10 & 1; i1 = ~((h2 >> 13 & 1) ^ s) & 1; i2 = ~((h2 >> 11 & 1) ^ s) & 1
    v = s << 24 | i1 << 23 | i2 << 22 | (h1 & 0x3FF) << 12 | (h2 & 0x7FF) << 1
    return off + 4 + (v - (1 << 25) if s else v)
def new(seed=1, patched=True):
    e = RND(img if patched else stock, target(img, 0x37BAA) if patched else None); e.begin(seed); return e
def msgs(rs, cmd): return [m for m in rs if m[4] == cmd]
def types(e): return msgs(e.cmd(0x18), 0x21)[0][5]
def tracks(e): return [(m[5], m[8:-2].decode()) for m in msgs(e.cmd(0x18), 0x22)]
def play(e, blocks=60, cb=True):
    o = []
    for _ in range(blocks): l, r = e.audio(cb=cb); o += [*l, *r]
    return o
RV = 0x2403BDD0; TRK = ENG + 0x2FF8C; NAMES = ['FM', 'Acid (303)', 'Harmonic', 'Noise', 'Plucked String', 'Speech', 'Subtractive', 'SuperSaw']
random.seed(7); seeds = [random.getrandbits(32) for _ in range(24)]
tests = []
def test(f): tests.append(f); return f

@test
def version():
    assert new().cmd(0x40)[0].hex() == 'f06f627860010401f7'
    assert msgs(new().cmd(0x19), 0x23)[0][5:7] == b'\x01\x04'
    assert not new(patched=False).cmd(0x40), 'stock must ignore our commands'
@test
def seeds_sound_identical_to_stock():
    a, b = new(patched=False), new(); loud = 0
    for s in seeds:
        ra, rb = a.cmd(0x10, *seed7(s)), b.cmd(0x10, *seed7(s)); assert ra == rb
        assert a.cmd(0x18) == b.cmd(0x18)
        x, y = play(a, 150), play(b, 150); assert x == y, hex(s); loud = max(loud, max(map(abs, x)))
    assert loud > 0.01, loud
    return 'peak %.3f' % loud
@test
def random_patches_identical_to_stock_when_unrestricted():
    a, b = new(patched=False), new()
    for _ in range(10): assert a.cmd(0x10) == b.cmd(0x10) and a.cmd(0x18) == b.cmd(0x18)
@test
def reroll_reports_and_replays_its_seed():
    e = new()
    for s in seeds[:8]:
        e.cmd(0x10, *seed7(s)); n = len(tracks(e))
        for t in range(n):
            r = msgs(e.cmd(0x12, t), 0x62); assert len(r) == 1 and r[0][5] == t
            sd = r[0][6:11]; assert list(sd) == seed7(e.trng_log[-1])
            q = msgs(e.cmd(0x42, t, *sd), 0x62); assert len(q) == 1 and q[0][6:11] == sd
            e.cmd(0x10, *seed7(s))
        assert not msgs(e.cmd(0x42, n, 1, 2, 3, 4, 5), 0x62) and not msgs(e.cmd(0x12, 9), 0x62)
        k = len(e.trng_log); e.cmd(0x12, 0); assert len(e.trng_log) == k + 1, 'stale seed reused'
@test
def seeded_reroll_equals_stock_reroll():
    for s in (seeds[0], seeds[2], seeds[3]):
        a, b, c = new(patched=False), new(), new()
        for x in (a, b, c): x.cmd(0x10, *seed7(s))
        a.cmd(0x12, 0); b.cmd(0x42, 0, *seed7(a.trng_log[-1]))
        x = play(a, 400); assert max(map(abs, x)) > 0.001 and x == play(b, 400) and x != play(c, 400)
@test
def load_hold():
    rms = lambda x: (sum(v * v for v in x) / len(x)) ** .5
    for s in (seeds[0], seeds[2], seeds[3]):
        a, b = new(), new()
        a.cmd(0x10, *seed7(s)); ref = play(a, 800); play(b, 40)
        b.cmd(0x43, 1); b.cmd(0x10, *seed7(s)); held = play(b, 400); assert not any(held[-64 * 380:]), 'not silent'
        assert b.cmd(0x18) == a.cmd(0x18), 'patch did not load under the hold'
        b.cmd(0x43, 0); got = play(b, 800)      # nothing of the start may have been lost
        assert rms(ref) > 0.0005 and 0.7 < rms(got) / rms(ref) < 1.4, (rms(ref), rms(got))
    e = new(); e.cmd(0x43, 1); e.cmd(0x10, *seed7(seeds[0])); n = 0
    while e.u32(0x2407FC00): play(e, 50, cb=False); n += 50; assert n < 9000
    return 'auto-release after %.2f s' % (n * 32 / 48000)
@test
def patch_type_mask():
    seen = {}
    for m in range(1, 8):
        e = new(); e.cmd(0x44, m); got = set()
        for _ in range(40): e.cmd(0x10); got.add(types(e))
        assert got == {t for t in range(3) if m >> t & 1}, (m, got)
        w = 0x2001F700; e.call(target(img, 0xC41E), (APP + 0xC,))
        lo, hi = e.uc.reg_read(UC_ARM_REG_R0), e.uc.reg_read(UC_ARM_REG_R1); assert hi >> 28 == ~m & 7
        f = new(); f.call(target(img, 0xC8F6), (APP + 0xC, 0, lo, hi)); assert f.cmd(0x49)[0][5] == m
        st = new(patched=False); st.call(0x234C0, (APP + 0xC, 0, lo, hi)); a = st.call(0x23374, (APP + 0xC,))
        assert (a, st.uc.reg_read(UC_ARM_REG_R1)) == (lo, hi & 0x0FFFFFFF), 'stock misreads the saved word'
        seen[m] = got
    e = new(); e.cmd(0x44, 2); e.cmd(0x44, 0); assert e.cmd(0x49)[0][5] == 7
    e.call(target(img, 0xC8F6), (APP + 0xC, 0, 0xFFFFFFFF, 0xFFFFFFFF)); assert e.cmd(0x49)[0][5] == 7
@test
def levels_survive_save_and_restore():
    e = new(); e.cc(1, 7, 100); e.cc(2, 7, 11); e.cc(4, 91, 33); a = msgs(e.cmd(0x18), 0x28)
    e.call(target(img, 0xC41E), (APP + 0xC,)); lo, hi = e.uc.reg_read(UC_ARM_REG_R0), e.uc.reg_read(UC_ARM_REG_R1)
    f = new(); f.call(target(img, 0xC8F6), (APP + 0xC, 0, lo, hi)); assert msgs(f.cmd(0x18), 0x28) == a
@test
def reverb_ccs():
    e = new(); base = bytearray(e.cmd(0x48)[0])
    for i, cc in enumerate((85, 86, 87, 88, 89, 90)):
        for v in (0, 1, 64, 90, 126, 127):
            e.cc(1, cc, v); base[5 + i] = v; assert e.cmd(0x48)[0] == bytes(base), (cc, v)
            play(e, 2); assert e.cmd(0x48)[0] == bytes(base), ('after audio', cc, v)
        e.cc(2, cc, 5); assert e.cmd(0x48)[0] == bytes(base), 'only channel 1 may set reverb'
    a = new(); b = new(); b.cc(1, 90, 127); b.cc(1, 89, 120)
    for x in (a, b): x.cc(1, 91, 127)
    assert play(a, 300) != play(b, 300)
@test
def reverb_readout_matches_seed():
    e = new(); fn = {0x34364: 0, 0x3439C: 1, 0x343BC: 2, 0x34434: 4, 0x343E8: 5}; got = {}
    def h(uc, a, s, u):
        i = fn[a - BASE]; i += i == 2 and uc.reg_read(UC_ARM_REG_R1)
        got[i] = struct.unpack('<f', struct.pack('<I', uc.reg_read(UC_ARM_REG_S0)))[0]
    for a in fn: e.uc.hook_add(UC_HOOK_CODE, h, begin=BASE + a, end=BASE + a)
    for s in seeds:
        e.cmd(0x10, *seed7(s)); r = e.cmd(0x48)[0][5:11]
        for i in range(6): assert abs(got[i] * 127 - r[i]) <= 0.55, (hex(s), i, got[i] * 127, r[i])
@test
def other_ccs_still_reach_stock():
    a, b = new(patched=False), new()
    for ch, cc, v in [(1, 7, 90), (2, 7, 20), (3, 91, 100), (1, 91, 70), (1, 9, 5), (1, 14, 2), (1, 64, 127), (6, 7, 9)]:
        a.cc(ch, cc, v); b.cc(ch, cc, v); assert a.cmd(0x18) == b.cmd(0x18), (ch, cc)
    assert play(a, 100) == play(b, 100)
@test
def engine_select():
    e = new()
    for s in seeds[:6]:
        e.cmd(0x10, *seed7(s)); n = len(tracks(e))
        for t in range(n):
            for name in NAMES:
                pre = bytes(e.uc.mem_read(TRK + 0xD4 * t, 0xD4)); k = len(e.trng_log)
                r = msgs(e.cmd(0x45, t, *name.encode()), 0x22)
                assert len(r) == 1 and r[0][5] == t and r[0][8:-2].decode() == name, (name, r)
                post = bytes(e.uc.mem_read(TRK + 0xD4 * t, 0xD4)); assert len(e.trng_log) == k
                assert pre[:0xAC] + pre[0xB0:] == post[:0xAC] + post[0xB0:], 'more than the engine changed'
                assert dict(tracks(e))[t] == name; play(e, 4)
        assert not e.cmd(0x45, n, *b'FM') and not e.cmd(0x45, 0, *b'F') and not e.cmd(0x45, 0, *b'FMx')
@test
def editor_session_clears_locks():
    for on in (0, 1):
        e = new(); e.cmd(0x46, on); e.cmd(0x1B, 0, *b'Speech'); e.cmd(0x1F, 1)
        lock = lambda: msgs(e.cmd(0x18), 0x26)[0][5:10]
        assert any(lock()); e.cmd(0x10); assert any(lock()) == (not on)
@test
def reverb_multiplier():
    out = {}
    for v in (0, 32, 64, 127):
        e = new(); e.cmd(0x10, *seed7(seeds[3])); e.cc(1, 91, 100); e.cmd(0x47, v); assert e.cmd(0x49)[0][6] == v
        out[v] = play(e, 700)
    e = new(patched=False); e.cmd(0x10, *seed7(seeds[3])); e.cc(1, 91, 100); assert play(e, 700) == out[64]
    d = lambda v: sum((x - y) ** 2 for x, y in zip(out[v], out[0])) ** .5
    assert d(64) > 0 and abs(d(32) / d(64) - .5) < .02 and abs(d(127) / d(64) - 2) < .05, (d(32) / d(64), d(127) / d(64))
@test
def jack_limiter():
    e = new(); L, R, P = 0x2001E000, 0x2001E400, 0x2001E800; pk = 0
    e.uc.mem_write(P, struct.pack('<II', L, R)); fn = target(img, 0xBB62)
    # the hook ends the callback, so enter it the way the callback leaves its registers
    for i in range(40):
        amp = 5.0 if i < 10 else 1.0
        l = [amp * (-1) ** k * (0.2 + 0.8 * random.random()) for k in range(32)]; r = [x / 2 for x in l]
        e.uc.mem_write(L, struct.pack('<32f', *l)); e.uc.mem_write(R, struct.pack('<32f', *r))
        e.uc.reg_write(UC_ARM_REG_R4, 32); e.uc.reg_write(UC_ARM_REG_R5, P)
        e.call(fn, stack=(0, 0, 0, STOP | 1))
        a = struct.unpack('<32f', e.uc.mem_read(L, 128)); b = struct.unpack('<32f', e.uc.mem_read(R, 128))
        pk = max(pk, *map(abs, a)); assert all(abs(y * 2 - x) < 1e-5 for x, y in zip(a, b)), 'stereo image moved'
    for _ in range(140):
        e.uc.mem_write(L, struct.pack('<32f', *[.5] * 32)); e.uc.mem_write(R, struct.pack('<32f', *[.5] * 32))
        e.uc.reg_write(UC_ARM_REG_R4, 32); e.uc.reg_write(UC_ARM_REG_R5, P); e.call(fn, stack=(0, 0, 0, STOP | 1))
    a = struct.unpack('<32f', e.uc.mem_read(L, 128)); assert abs(a[-1] - 0.2) < 1e-6, 'gain did not recover'
    assert 0.9 < pk <= 0.98856, pk
    return 'peak %.4f from an input of 5.0' % pk
@test
def usb_master_limited_and_otherwise_stock():
    seen = {}
    def run(patched, loud):
        e = new(patched=patched); e.cmd(0x10, *seed7(seeds[2])); buf = []
        def h(uc, a, s, u):
            c = uc.reg_read(UC_ARM_REG_R1)
            if c < 2: buf.append((c, uc.reg_read(UC_ARM_REG_R3), struct.unpack('<16f', uc.mem_read(uc.reg_read(UC_ARM_REG_R2), 64))))
        e.uc.hook_add(UC_HOOK_CODE, h, begin=BASE + 0xB65C, end=BASE + 0xB65C)
        if loud: e.cc(1, 7, 127); [e.cc(c, 7, 127) for c in range(2, 6)]
        play(e, 200); return buf
    a, b = run(False, False), run(True, False); assert a, 'USB output did not run'; assert a == b
    c = run(True, True); pk = max(abs(x) for _, _, v in c for x in v); assert pk <= 0.98856, pk
    # force overload through the real hook
    e = new(); L, R = 0x2001E000, 0x2001E400; got = []
    e.uc.mem_write(L, struct.pack('<16f', *[3.] * 16)); e.uc.mem_write(R, struct.pack('<16f', *[-1.5] * 16))
    def g(uc, a, s, u): got.append((uc.reg_read(UC_ARM_REG_R1), struct.unpack('<16f', uc.mem_read(uc.reg_read(UC_ARM_REG_R2), 64))))
    e.uc.hook_add(UC_HOOK_CODE, g, begin=BASE + 0xB65C, end=BASE + 0xB65C)
    e.uc.reg_write(UC_ARM_REG_R6, R); e.call(target(img, 0x21A88), (0, 0, L, 16), stack=(0,))
    e.call(target(img, 0x21A96), (0, 1, R, 16), stack=(0,))
    assert [c for c, _ in got] == [0, 1] and max(got[0][1]) <= .98856 and abs(got[1][1][3] + got[0][1][3] / 2) < 1e-6
    return 'USB blocks compared: %d' % len(a)
def check_recall(s):
    # The editor's own sequence: edit a patch, move on to others, then load it again with its edits.
    def note(e, n):
        for f, v in ((0x20E58, 100), (0x1AF4C, 0)): e.uc.mem_write(0x2001F800, bytes([0, n, v, 0])); e.call(f, (APP + 0xC, 0x2001F800))
    a, b = new(), new(); a.cmd(0x46, 1); b.cmd(0x46, 1); a.cmd(0x10, *seed7(s))
    a.cmd(0x12, 0); sd = msgs(a.cmd(0x12, 0), 0x62)[0][6:11]; a.cmd(0x45, 0, *b'Plucked String'); a.cc(2, 7, 84); a.cc(1, 86, 9)
    a.cmd(0x1D, 23, 1); a.cc(1, 9, 2); note(a, 67)
    for x in seeds[5:8]: b.cmd(0x10, *seed7(x)); b.cc(1, 9, 7); b.cmd(0x12, 0); play(b, 20)
    b.cmd(0x10); play(b, 20); b.cmd(0x43, 1); b.cmd(0x1C); b.cmd(0x10, *seed7(s)); b.cmd(0x42, 0, *sd); b.cmd(0x1D, 23, 1)
    b.cc(1, 9, 2); note(b, 67); b.cc(2, 7, 84); b.cmd(0x45, 0, *b'Plucked String'); b.cc(1, 86, 9)
    play(b, 1500); b.cmd(0x43, 1); play(b, 1500); b.cmd(0x43, 0)     # let the old reverb tail die away
    assert [m for m in a.cmd(0x18)] == [m for m in b.cmd(0x18)] and a.cmd(0x48) == b.cmd(0x48)
    for k in range(int.from_bytes(a.uc.mem_read(0x240135F0, 4), 'little') - int.from_bytes(a.uc.mem_read(0x240135EC, 4), 'little')):
        if k % 20 == 0: assert a.uc.mem_read(TRK + 0xD4 * (k // 20), 0xB0) == b.uc.mem_read(TRK + 0xD4 * (k // 20), 0xB0), k
    x, y = play(a, 1500), play(b, 1500); rms = lambda v: (sum(q * q for q in v) / len(v)) ** .5
    assert rms(x) > .001 and 0.8 < rms(y) / rms(x) < 1.25, (rms(x), rms(y))
@test
def saved_edits_recall_the_same_sound(): check_recall(seeds[3])
@test
def saved_edits_recall_the_same_drone(): check_recall(seeds[0])
@test
def malformed_commands_are_harmless():
    e = new(); r = random.Random(3)
    for _ in range(400): e.cmd(r.randrange(0x40, 0x80), *[r.randrange(128) for _ in range(r.randrange(0, 24))])
    e.cmd(0x43, 0); e.cmd(0x10, *seed7(5)); assert e.cmd(0x18); play(e, 20)

def run(name):
    f = globals()[name]
    try: note = f(); return True, 'PASS %s %s' % (name.replace('_', ' '), '(%s)' % note if note else '')
    except Exception as x:
        import traceback
        return False, 'FAIL %s line %d: %s %s' % (name, traceback.extract_tb(x.__traceback__)[-1].lineno, type(x).__name__, str(x)[:300])
if __name__ == '__main__':
    from multiprocessing import get_context
    pick = sys.argv[2:]                     # optional: only tests whose name contains one of these words
    names = [f.__name__ for f in tests if not pick or any(p in f.__name__ for p in pick)]
    with get_context('fork').Pool(min(6, os.cpu_count() or 1)) as pool: res = pool.map(run, names, chunksize=1)
    for _, line in res: print(line)
    print('%d of %d passed' % (sum(ok for ok, _ in res), len(res))); sys.exit(not all(ok for ok, _ in res))
