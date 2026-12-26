#!/usr/bin/env python3
"""Tests the patch by running stock and patched v1.4 firmware code in a CPU emulator.

    pip install unicorn
    python3 firmware/test/test_patch.py path/to/RNDsynth-v1.4.bin

This covers the synth engine, the MIDI handlers, and the main loop with a simulated button and flash memory.
It does not cover the hardware itself: USB, the audio codec, the real flash chip, and whether everything still runs fast enough in real time.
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
    assert new().cmd(0x40)[0].hex() == 'f06f627860010402f7'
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

# ---- patterns saved with the button, synth player
LOG = 0x081C0000; S = 0x2407FC00
seed_now = lambda e: e.u32(ENG + 0x8518)
def hold(e, ms=5300):
    e.button(True); o = list(e.main_loop(ms)); e.button(False); return o + list(e.main_loop(200))
def saved(e):
    out = []
    while True:
        ms = msgs(e.cmd(0x4A, len(out)), 0x6A)
        if len(ms) == 1 and len(ms[0]) == 8 and len(out) >= ms[0][6]: assert ms[0][6] == len(out); return out
        assert [m[7] for m in ms] == [0, 1, 2] and all(len(m) <= 34 and max(m[1:-1]) < 128 for m in ms)
        d = b''
        for m in ms:
            c = m[8:-1]
            for k in range(0, len(c), 8): d += bytes(c[k + 1 + b] | (c[k] >> b & 1) << 7 for b in range(7))
        assert len(d) == 56; v = struct.unpack('<6I', d[:24])
        out.append(dict(id=v[0], seed=v[1], reroll=v[2:6], mask=d[24], rev_mask=d[25], rev=d[26:32], engine=d[32:36], levels=d[36:45],
                        mult=d[45], locks=d[46], root=d[47], octave=d[48] - 3, scale=d[49], bpm=d[50] | d[51] << 8, muted=d[52], soloed=d[53]))
def reboot(e, patched=True):                # a new power-on with the same saved patterns
    f = RND(img if patched else stock, target(img, 0x37BAA) if patched else None); f.begin(1)
    f.uc.mem_write(LOG, bytes(e.uc.mem_read(LOG, 0x20000))); f.bad_flash = set(e.bad_flash); f.trng = e.trng; return f
def ready(seed=seeds[2], **k): e = new(**k); e.cmd(0x10, *seed7(seed)); e.main_loop(50); return e

@test
def short_press_gives_the_same_new_pattern_as_stock():
    a, b = ready(patched=False), ready()
    for ms in (40, 700, 4800):
        a.button(True); a.main_loop(60); a.button(False); a.main_loop(200)
        old = seed_now(b); b.button(True); b.main_loop(ms); assert seed_now(b) == old, 'changed before release'
        b.button(False); b.main_loop(200); assert seed_now(b) == seed_now(a) != old and b.cmd(0x18) == a.cmd(0x18)
    assert saved(b) == [] and bytes(b.uc.mem_read(LOG, 64)) == b'\xFF' * 64
@test
def holding_saves_and_the_pattern_plays_on():
    e = ready(); s = seed_now(e); d = e.cmd(0x18); mem = lambda: e.uc.mem_read(TRK, 4 * 0xD4); m = mem()
    e.button(True); assert not e.main_loop(4900) and e.u32(S + 0x140) == 0
    o = e.main_loop(200); assert [x.hex() for x in o] == ['f06f62786e01f7'] and e.u32(S + 0x140) == 9600
    assert not e.main_loop(9000); e.button(False); assert not e.main_loop(300)
    assert seed_now(e) == s and e.cmd(0x18) == d and mem() == m
    assert [p['seed'] for p in saved(e)] == [s] and e.cmd(0x49)[0][8:10] == b'\1\1'
    hold(e); assert len(saved(e)) == 1, 'the same pattern was saved twice'
    e.button(True); e.main_loop(60); e.button(False); e.main_loop(200); assert seed_now(e) != s
    hold(e); assert [p['seed'] for p in saved(e)] == [s, seed_now(e)]
@test
def switched_off_the_button_is_stock():
    a, b = ready(patched=False), ready(); b.cmd(0x50, 0); assert b.cmd(0x49)[0][8] == 0
    for e in (a, b): e.main_loop(2500)
    for ms in (60, 6000):
        old = seed_now(b); r = []
        for e in (a, b): e.button(True); r.append(list(e.main_loop(ms)))
        assert seed_now(a) == seed_now(b) != old and r[0] == r[1], 'must start on the press'
        for e in (a, b): e.button(False); r.append(list(e.main_loop(300)))
        assert r[2] == r[3] and a.cmd(0x18) == b.cmd(0x18)
    assert saved(b) == []; b.cmd(0x50, 1); hold(b); assert len(saved(b)) == 1
@test
def switch_and_types_survive_power_off():
    for on in (0, 1):
        for m in (1, 6, 7):
            e = ready(); e.cmd(0x44, m); e.cmd(0x50, on); e.main_loop(2500)
            w = [bytes(e.uc.mem_read(a, 32)) for a in range(0x081E0000, 0x081E0400, 32)]; w = [x for x in w if x != b'\xFF' * 32]; assert w
            lo, h = e.call(target(img, 0xC41E), (APP + 0xC,)), e.uc.reg_read(UC_ARM_REG_R1)
            assert struct.pack('<II', lo, h) in w[-1], 'the switch was not in the saved settings'
            f = new(); f.call(target(img, 0xC8F6), (APP + 0xC, 0, lo, h)); q = f.cmd(0x49)[0]; assert (q[5], q[8]) == (m, on)
            assert f.call(target(img, 0xC41E), (APP + 0xC,)) == lo and f.uc.reg_read(UC_ARM_REG_R1) == h
    f = new(); f.call(target(img, 0xC8F6), (APP + 0xC, 0, 0xFFFFFFFF, 0xFFFFFFFF)); assert f.cmd(0x49)[0][8] == 1
@test
def saved_pattern_holds_every_edit():
    for s in seeds[:6]:
        e = ready(s); n = len(tracks(e)); sd = msgs(e.cmd(0x12, n - 1), 0x62)[0][6:11]; e.cmd(0x45, 0, *b'Plucked String')
        e.cc(1, 7, 90); e.cc(2, 7, 84); e.cc(n + 1, 91, 17); e.cc(1, 86, 9); e.cmd(0x47, 100); e.cmd(0x1D, 23, 1); e.cc(1, 9, 3)
        e.uc.mem_write(0x2001F800, bytes([0, 67, 100, 0])); e.call(0x20E58, (APP + 0xC, 0x2001F800)); e.cmd(0x16, 0, 1); e.main_loop(30)
        d = e.cmd(0x18); hold(e); p, = saved(e)
        assert p['seed'] == s and p['mask'] == 1 << (n - 1) and seed7(p['reroll'][n - 1]) == list(sd), p
        assert p['rev_mask'] == 2 and p['rev'][1] == 9 and p['mult'] == 100 and p['bpm'] == 151 and p['muted'] == 1 and p['soloed'] == 0, p
        assert bytes(p['levels'][1:]) == bytes(msgs(d, 0x28)[0][5:13]) and p['levels'][:2] == bytes([90, 84]) and p['levels'][4 + n] == 17, p
        assert p['locks'] == 3 and p['root'] == 7 and p['scale'] == 2, p
        order = ['Subtractive', 'FM', 'Acid (303)', 'Noise', 'Speech', 'Plucked String', 'SuperSaw', 'Harmonic']
        assert [order[x] for x in p['engine'][:n]] == [t[1] for t in tracks(e)] and all(x == 127 for x in p['engine'][n:])
        e.cmd(0x10, *seed7(s)); hold(e); q = saved(e)[1]; assert q['mask'] == q['rev_mask'] == q['muted'] == 0, 'old edits stuck'
@test
def deleting_and_power_cycles():
    e = ready(); ids = []
    for s in seeds[:5]: e.cmd(0x10, *seed7(s)); hold(e)
    L = saved(e); assert [p['seed'] for p in L] == seeds[:5] and len({p['id'] for p in L}) == 5
    r = e.cmd(0x4B, *seed7(L[1]['id']))[0]; assert r[4] == 0x6B and list(r[5:10]) == seed7(L[1]['id']) and r[10] == 1
    assert e.cmd(0x4B, *seed7(L[1]['id']))[0][10] == 1 and e.cmd(0x4B, *seed7(12345))[0][10] == 1
    want = [L[0], L[2], L[3], L[4]]; assert saved(e) == want; e = reboot(e); assert saved(e) == want
    e.main_loop(20); e.cmd(0x10, *seed7(seeds[1])); hold(e); assert [p['seed'] for p in saved(e)] == [p['seed'] for p in want] + [seeds[1]]
    for p in saved(e): e.cmd(0x4B, *seed7(p['id']))
    e = reboot(e); assert saved(e) == [] and not e.erased
    st = reboot(e, patched=False); st.main_loop(100)         # the official firmware must not mind our data
@test
def a_power_cut_while_writing_loses_only_that_pattern():
    base = ready(); hold(base); keep = saved(base)
    for broken in ('first half', 'second half', 'unreadable first', 'unreadable second', 'delete'):
        e = reboot(base); e.main_loop(20); e.cmd(0x10, *seed7(seeds[4])); hold(e); two = saved(e); assert len(two) == 2
        if broken == 'delete':
            e.cmd(0x4B, *seed7(two[1]['id'])); e.uc.mem_write(LOG + 128 + 12, b'\0\0\0\0' * 3 + b'\xFF' * 8); want = two
        else:
            at = LOG + 64 + 32 * ('second' in broken); want = keep
            if 'unreadable' in broken: e.bad_flash.add(at)
            else: e.uc.mem_write(LOG + 96, b'\xFF' * 32)
            if broken == 'first half': e.uc.mem_write(LOG + 64 + 16, b'\xFF' * 16)
        f = reboot(e); assert saved(f) == want, broken
        f.main_loop(20); f.cmd(0x10, *seed7(seeds[6])); hold(f); assert [p['seed'] for p in saved(f)] == [p['seed'] for p in want] + [seeds[6]], broken
@test
def full_memory():
    def fill(e, n, first=0):                # writes valid records the way the firmware does
        a = LOG + 64 * first
        for i in range(first, first + n):
            w = [0x50444E52, 1000 + i, i + 1] + [0] * 12; e.uc.mem_write(a, struct.pack('<16I', *w, csum(w))); a += 64
        return a
    def csum(w):
        h = 0x811C9DC5
        for x in w: h = (h ^ x) * 16777619 & 0xFFFFFFFF; h ^= h >> 15
        return h
    def drop(e, a, ids):
        for i in ids: w = [0x44444E52, i, 0, 0, 0, 0, 0]; e.uc.mem_write(a, struct.pack('<8I', *w, csum(w))); a += 32
    e = ready(); fill(e, 98); assert e.cmd(0x49)[0][9] == 98; o = hold(e); assert msgs(o, 0x6E) and len(saved(e)) == 99
    e.cmd(0x10, *seed7(seeds[9])); assert not msgs(hold(e), 0x6E) and e.u8(S + 0x13E) == 2 and len(saved(e)) == 99 and not e.erased, 'must refuse, not lose'
    e = ready(); a = fill(e, 300); drop(e, a, range(1000, 1300)); assert saved(e) == []; hold(e); assert e.erased == [6] and len(saved(e)) == 1
    e = ready(); a = LOG + 0x1FF60; e.uc.mem_write(LOG, bytes(0x1FF60)); w = [0x50444E52, 77, 5] + [0] * 12      # used up, one kept
    e.uc.mem_write(a, struct.pack('<16I', *w, csum(w))); assert len(saved(e)) == 1
    assert not msgs(hold(e), 0x6E) and not e.erased and len(saved(e)) == 1; assert e.cmd(0x4B, *seed7(77))[0][10] == 1 and saved(e) == []
    assert msgs(hold(e), 0x6E) and e.erased == [6] and [p['seed'] for p in saved(e)] == [seeds[2]]
@test
def beeps_are_audible_and_then_gone():
    pk = {}
    for kind in ('ok', 'refused'):
        e, q = ready(), ready()
        if kind == 'refused': e.cmd(0x4C, 1); q.cmd(0x4C, 1)
        q.main_loop(5600); hold(e, 5400); e.cmd(0x18); assert e.u32(S + 0x140) == 9600
        x, y = play(e, 700), play(q, 700); d = [a - b for a, b in zip(x, y)]
        pk[kind] = max(map(abs, d[:19200])); assert 0.05 < pk[kind] < 0.25 and max(map(abs, x)) <= 1.0, pk
        assert max(map(abs, d[19300:])) < 1e-6, 'something is left after the beep'
    return 'peaks %.2f, %.2f' % (pk['ok'], pk['refused'])
def settings(e, t, g=127):
    v = {}; n = None
    for m in msgs(e.cmd(0x4D, t, g), 0x6D):
        assert m[5] == t and len(m) <= 34; n = m[8]
        for k in range(9, len(m) - 1, 2): v[m[7] + (k - 9) // 2] = m[k] | m[k + 1] << 7
    assert sorted(v) == list(range(n or 0)); return [v[i] for i in range(n or 0)]
@test
def settings_read_back_what_the_synth_uses():
    def watch(e, got):
        for vt in (0x3b138, 0x3b194, 0x3b1f0, 0x3b24c, 0x3b2a8, 0x3b304, 0x3b360, 0x3b3bc):
            f = struct.unpack_from('<I', stock, vt + 0x2C)[0] & ~1
            def h(uc, a, s, u):
                got[(uc.reg_read(UC_ARM_REG_R0), uc.reg_read(UC_ARM_REG_R1))] = struct.unpack('<f', struct.pack('<I', uc.reg_read(UC_ARM_REG_S0)))[0]
            e.uc.hook_add(UC_HOOK_CODE, h, begin=f, end=f)
    n = 0
    for s in seeds[:6]:
        e = RND(img, target(img, 0x37BAA)); got = {}; watch(e, got); e.begin(1); got.clear(); e.cmd(0x10, *seed7(s)); e.cmd(0x12, 0)
        for t in range(len(tracks(e))):
            obj = e.u32(TRK + 0xD4 * t + 0xAC); v = settings(e, t); assert v
            for i, x in enumerate(v): assert abs(x / 16383 - got[(obj, i)]) < 1e-4, (t, i); n += 1
        got.clear(); g = msgs(e.cmd(0x4D, 0, 127), 0x6D)[0][6]; e.cmd(0x4E, 0, g, 1, 5, 100)
        assert list(got) == [(e.u32(TRK + 0xAC), 1)] and abs(list(got.values())[0] - (100 * 128 + 5) / 16383) < 1e-6 and settings(e, 0)[1] == 100 * 128 + 5
    return '%d settings' % n
def mods(e, t, g=127):
    v = []
    for m in msgs(e.cmd(0x52, t, g), 0x72): assert m[5] == t and m[7] == len(v) and len(m) <= 34; v += [m[k] | m[k + 1] << 7 for k in range(9, len(m) - 1, 2)]; n = m[8]
    assert len(v) == n; return v
def fresh_load(e, s): e.cmd(0x43, 0); e.cmd(0x1C); e.cmd(0x47, 64); e.cmd(0x10, *seed7(s)); return [m.hex() for c in (0x18, 0x48) for m in e.cmd(c)]
@test
def edits_do_not_reach_the_next_patch():
    # solo is what matters most: v1.4 keeps it on a track the next pattern does not use, which silences everything
    for a, b in ((seeds[0], 0x92F3277B), (seeds[1], 0x56363B4B), (0xDC52BDCA, 0x538E504E), (seeds[3], seeds[9]), (seeds[4], seeds[10])):
        got = []
        for edit in (False, True):
            e = new(); e.cmd(0x46, 1); fresh_load(e, a)
            if edit:
                for t in range(4): e.cmd(0x16, t, 1); e.cmd(0x17, t, 1)
                # no reroll here: like any other patch played before, it shifts free-running oscillators (stock does too)
                e.cmd(0x45, 3, *b'FM'); e.cmd(0x1D, 100, 0); e.cc(1, 9, 5); key(e, 67, 100); key(e, 67, 0)
                for c in range(85, 91): e.cc(1, c, 99)
                for c in (1, 2, 3, 4, 5): e.cc(c, 7, 20)
                for c in (2, 3, 4, 5): e.cc(c, 91, 120)
                e.cmd(0x47, 120)
                for g in range(8): e.cmd(0x4E, 1, g, 0, *[9] * 20); e.cmd(0x53, 1, g, 0, *[99] * 20)
            d = fresh_load(e, b); on = [bytes.fromhex(m)[5] for m in d if m[8:10] == '22']
            got.append((d, [settings(e, t) + mods(e, t) for t in on], [e.u8(TRK + 0xD4 * t + k) for t in range(4) for k in (4, 5)], play(e, 300)))
        assert got[0][0] == got[1][0], 'dump'
        assert got[0][1] == got[1][1], 'sounds'
        assert not any(got[1][2]), 'mute or solo left on'
        assert max(abs(x - y) for x, y in zip(got[0][3], got[1][3])) < 1e-6, 'audio'
@test
def modulation_amounts():
    e = new(); n = [7, 9, 5, 5, 6, 7, 8, 19]; used = 0
    for g in range(8): assert len(mods(e, 2, g)) == 2 * n[g]
    for s in seeds[:8]:                     # what the generator picked is what we read
        got = {}; e2 = new()
        for vt in (0x3b138, 0x3b194, 0x3b1f0, 0x3b24c, 0x3b2a8, 0x3b304, 0x3b360, 0x3b3bc):
            f = struct.unpack_from('<I', stock, vt + 0x30)[0] & ~1
            def h(uc, a, sz, u): got[(uc.reg_read(UC_ARM_REG_R0), uc.reg_read(UC_ARM_REG_R1), uc.reg_read(UC_ARM_REG_R2))] = struct.unpack('<f', struct.pack('<I', uc.reg_read(UC_ARM_REG_S0)))[0]
            e2.uc.hook_add(UC_HOOK_CODE, h, begin=f, end=f)
        e2.cmd(0x10, *seed7(s)); obj = e2.u32(TRK + 0xAC); v = mods(e2, 0); k = len(v) // 2
        for (o, lfo, t), x in got.items():
            if o == obj and t > 3: assert abs(v[lfo * k + t] / 16383 - x) < 1e-4, (lfo, t); used += x > 0
    assert used > 3
    e.cmd(0x4C, 1)
    for g in range(8):
        want = [random.randrange(16384) for _ in range(2 * n[g])]; before = [mods(e, 0, q) for q in range(8) if q != g]; st = settings(e, 0, g)
        for i, x in enumerate(want): e.cmd(0x53, 0, g, i, x & 127, x >> 7)
        assert mods(e, 0, g) == want and [mods(e, 0, q) for q in range(8) if q != g] == before and settings(e, 0, g) == st
        e.cmd(0x53, 0, g, 2 * n[g], 1, 1); assert mods(e, 0, g) == want
        for c, read in ((0x53, mods), (0x4E, settings)):      # many at once, as the editor sends them
            want = [random.randrange(16384) for _ in read(e, 0, g)]
            for i in range(0, len(want), 10): e.cmd(c, 0, g, i, *[b for x in want[i:i + 10] for b in (x & 127, x >> 7)])
            assert read(e, 0, g) == want; k = len(want); e.cmd(c, 0, g, k - 1, 1, 0, 2, 0); assert read(e, 0, g) == want[:-1] + [1]
    return '%d amounts in use' % used
def key(e, n, v): e.uc.mem_write(0x2001F800, bytes([0, n, v, 0])); e.call(0x20E58 if v else 0x1AF4C, (APP + 0xC, 0x2001F800))
@test
def player_plays_only_the_chosen_synth():
    e = new(); rms = lambda x: (sum(v * v for v in x) / len(x)) ** .5; quiet = []
    e.cmd(0x10, *seed7(seeds[2])); assert e.cmd(0x4C, 1)[0].hex() == 'f06f62786c01f7'; play(e, 3000); assert rms(play(e, 200)) < 1e-4, 'pattern still sounds'
    for g in range(8):
        for mode in (0, 2):
            e.cmd(0x4F, g, mode, 1); v = settings(e, 0, g); assert settings(e, 0) == v, g
            for i in (0, 1, 2, 3): e.cmd(0x4E, 0, g, i, 0, (0, 40, 127, 10)[i])
            key(e, 60, 100); x = rms(play(e, 300)); key(e, 60, 0); play(e, 1500); y = rms(play(e, 100))
            if x < 0.002: quiet.append((g, mode, x))
            assert y < max(x / 4, 1e-3), ('note hangs', g, mode, x, y)
    assert not quiet, quiet
@test
def leaving_the_player_brings_the_pattern_back():
    for s in seeds[:5]:
        a, b = new(), new()
        for e in (a, b): e.cmd(0x10, *seed7(s))
        b.cmd(0x4C, 1); b.cmd(0x4F, 3, 2, 1); b.cmd(0x4E, 0, 3, 0, 1, 1); key(b, 50, 90); play(b, 50); key(b, 50, 0)
        assert b.cmd(0x4C, 0)[0].hex() == 'f06f62786c00f7'
        for e in (a, b): e.cmd(0x1C); e.cmd(0x10, *seed7(s))
        assert a.cmd(0x18) == b.cmd(0x18) and [settings(a, t) for t in range(4)] == [settings(b, t) for t in range(4)]
        assert max(map(abs, play(b, 600))) > 1e-3
@test
def button_in_the_player():
    e = ready(); e.cmd(0x4C, 1); assert not [m for m in hold(e) if m[4] == 0x6E] and saved(e) == [] and e.u8(ENG + 0x58468) == 1
    old = seed_now(e); e.button(True); e.main_loop(60); e.button(False); o = e.main_loop(200)
    assert e.u8(ENG + 0x58468) == 0 and seed_now(e) != old and msgs(o, 0x10) and msgs(o, 0x6C)[0][5] == 0, 'a press must start a pattern'

@test
def factory_settings():
    for s in seeds[:4]:
        a, e = ready(s), ready(s); hold(e); assert len(saved(e)) == 1
        e.cmd(0x44, 1); e.cmd(0x50, 0); e.cmd(0x47, 9); e.cc(1, 7, 30); e.cc(2, 7, 9); e.cc(2, 91, 5); e.cc(1, 86, 3); e.cc(1, 9, 4); key(e, 67, 90)
        e.cmd(0x12, 0); e.cmd(0x45, 0, *b'Plucked String'); e.cmd(0x16, 0, 1); e.cmd(0x4C, 1); e.cmd(0x4F, 3, 2, 1); d = e.cmd(0x18)
        for bad in ((), (0x52,), (0x52, 0x53, 0x55), (0x52, 0x53, 0x54, 0)): assert not e.cmd(0x51, *bad) and len(saved(e)) == 1 and e.cmd(0x18) == d
        assert [m.hex() for m in e.cmd(0x51, 0x52, 0x53, 0x54)] == ['f06f62787101f7'] and e.erased == [6]
        assert bytes(e.uc.mem_read(LOG, 0x20000)) == b'\xFF' * 0x20000 and saved(e) == []
        for c in (0x18, 0x48): assert e.cmd(c) == a.cmd(c), hex(c)
        assert e.cmd(0x49) == a.cmd(0x49) and [settings(a, t) for t in range(4)] == [settings(e, t) for t in range(4)]
        assert all(e.uc.mem_read(TRK + 0xD4 * t + 4, 2) == a.uc.mem_read(TRK + 0xD4 * t + 4, 2) for t in range(4)) and e.f32(ENG + 0x5870C) == a.f32(ENG + 0x5870C)
        assert e.cmd(0x51, 0x52, 0x53, 0x54) and e.erased == [6], 'an empty log was erased again'
        for x in (a, e): x.main_loop(2500)
        assert a.call(target(img, 0xC41E), (APP + 0xC,)) == e.call(target(img, 0xC41E), (APP + 0xC,)) and hold(e) and len(saved(e)) == 1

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
