#!/usr/bin/env python3
"""Builds the v1.4 patch. Needs Apple clang or any clang with ARM support, and your own copy of the
official RNDsynth-v1.4.bin:

    python3 firmware/build.py path/to/RNDsynth-v1.4.bin [--bin out.bin]

Writes public/firmware/rnd-v1.4-patch.json, which holds only our changes and no Cyma Forma code
beyond the redirected instructions. --bin also writes a patched image for tests; do not share it.
"""
import argparse, hashlib, json, os, struct, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
BASE, SIZE = 0x08000000, 247032
SHA = '5e1bf3ce57af880117de72661d787148cbf758a4b94fb434514f303dc5f972e6'
CODE = (SIZE + 31) & ~31

# (offset, kind, hook, expected stock bytes or branch target)
HOOKS = [
    (0x37BAA, 'bl', 'hook_main', 0x36EC4),
    (0x0E012, 'bl', 'hook_sysex', 0x2CA2C),
    (0x0E0FE, 'bl', 'hook_reroll', 0x22BEC),
    (0x22C12, 'bl', 'reroll_seed', 0x36FB8),
    (0x24C6A, 'bl', 'hook_random_patch', 0x36FB8),
    *[(o, 'bl', 'hook_pack', 0x23374) for o in (0xC41E, 0xCCFE, 0xD2E0, 0xD722, 0xD9DE, 0xDB00)],
    (0x0C8F6, 'bl', 'hook_unpack', 0x234C0),
    (0x24C5E, 'b', 'hook_cc', 0x24B2C),
    (0x2155C, 'bl', 'hook_hold', '99f86804'),      # ldrb.w r0, [r9, #0x468]
    (0x2189E, 'bl', 'hook_hold', '99f86804'),
    (0x21DFC, 'bl', 'hook_rev_mult', '09f5856c'),  # add.w ip, r9, #0x428
    (0x0BB62, 'b', 'hook_jack', '002c72d0'),       # cmp r4, #0; beq
    (0x21A88, 'bl', 'hook_usb_l', 0x0B65C),
    (0x21A96, 'bl', 'hook_usb_r', 0x0B65C),
    (0x23F44, 'b', 'hook_load', '2de9f04f'),       # push.w {r4-r11, lr}
    (0x1EF12, 'bl', 'hook_setting', '23ee220a'),   # vmul.f32 s0, s6, s5
    (0x0DE2C, 'b', 'hook_press', '84f84836'),      # strb.w r3, [r4, #0x648]
    (0x0D8D2, 'bl', 'hook_button', 0x0B5BC),
]

def branch(src, dst, link):
    d = dst - (src + 4)
    assert -(1 << 24) <= d < (1 << 24) and not d & 1
    s = d >> 31 & 1; j1 = ~((d >> 23 & 1) ^ s) & 1; j2 = ~((d >> 22 & 1) ^ s) & 1
    return struct.pack('<HH', 0xF000 | s << 10 | d >> 12 & 0x3FF,
                       (0xD000 if link else 0x9000) | j1 << 13 | j2 << 11 | d >> 1 & 0x7FF)

def link(obj, addr):
    """Lays out one relocatable ARM object at addr. Returns (bytes, symbols)."""
    d = open(obj, 'rb').read()
    shoff, = struct.unpack_from('<I', d, 0x20); shn, = struct.unpack_from('<H', d, 0x30)
    sec = [struct.unpack_from('<10I', d, shoff + 40 * i) for i in range(shn)]
    out, pos = bytearray(), {}
    for i, s in enumerate(sec):
        if s[1] in (1, 8) and s[2] & 2 and s[5]:          # allocated contents
            assert s[1] == 1 and not s[2] & 1, 'writable data is not supported'
            while len(out) % max(s[8], 1): out.append(0)
            pos[i] = len(out); out += d[s[4]:s[4] + s[5]]
    symt = next(s for s in sec if s[1] == 2); strt = sec[symt[6]]
    syms, by_name = [], {}
    for o in range(symt[4], symt[4] + symt[5], 16):
        n, v, _, info, _, shndx = struct.unpack_from('<IIIBBH', d, o)
        name = d[strt[4] + n:d.index(b'\0', strt[4] + n)].decode()
        a = None if shndx not in pos else addr + pos[shndx] + v
        syms.append((name, a)); by_name[name] = a
    for s in sec:
        assert s[1] != 4, 'RELA not expected'
        if s[1] != 9 or s[7] not in pos: continue
        for o in range(s[4], s[4] + s[5], 8):
            off, inf = struct.unpack_from('<II', d, o); name, a = syms[inf >> 8]; t = inf & 0xFF
            assert a is not None, 'undefined symbol ' + name
            p = pos[s[7]] + off
            if t in (10, 30):                              # THM_CALL, THM_JUMP24
                h1, h2 = struct.unpack_from('<HH', out, p)
                assert (h1 & 0x7FF, h2 & 0x7FF) in ((0x7FF, 0x7FE),), 'unexpected addend'
                out[p:p + 4] = branch(addr + p, a & ~1, t == 10)
            elif t == 2:                                   # ABS32
                struct.pack_into('<I', out, p, struct.unpack_from('<I', out, p)[0] + a & 0xFFFFFFFF)
            elif t in (47, 48):                            # THM_MOVW_ABS_NC, THM_MOVT_ABS
                h1, h2 = struct.unpack_from('<HH', out, p)
                add = (h1 & 15) << 12 | (h1 >> 10 & 1) << 11 | (h2 >> 12 & 7) << 8 | h2 & 0xFF
                v = (a + (add - 0x10000 if add & 0x8000 else add)) & 0xFFFFFFFF
                v = v >> 16 if t == 48 else v & 0xFFFF
                struct.pack_into('<HH', out, p, h1 & 0xFBF0 | v >> 12 | (v >> 11 & 1) << 10,
                                 h2 & 0x8F00 | (v >> 8 & 7) << 12 | v & 0xFF)
            else: raise SystemExit('relocation type %d not supported' % t)
    return bytes(out), by_name

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('stock'); ap.add_argument('--bin')
    a = ap.parse_args()
    stock = open(a.stock, 'rb').read()
    if len(stock) != SIZE or hashlib.sha256(stock).hexdigest() != SHA:
        raise SystemExit('That file is not the official RNDsynth-v1.4.bin.')
    with tempfile.TemporaryDirectory() as t:
        obj = os.path.join(t, 'patch.o')
        subprocess.run(['clang', '-target', 'thumbv7em-none-eabihf', '-mcpu=cortex-m7', '-mfpu=fpv5-d16',
                        '-Os', '-ffreestanding', '-fno-builtin', '-fno-jump-tables', '-mno-unaligned-access',
                        '-fno-unwind-tables', '-fno-exceptions', '-Wall', '-Werror', '-Wno-unused-function',
                        '-c', os.path.join(HERE, 'src/patch.c'), '-o', obj], check=True)
        blob, syms = link(obj, BASE + CODE)
    assert CODE + len(blob) <= 0x40000, 'patch no longer fits before the next flash sector'
    img = bytearray(stock) + b'\xFF' * (CODE - SIZE) + blob
    while len(img) % 8: img.append(0xFF)
    recs = [(SIZE, bytes(img[SIZE:]))]
    for off, kind, name, want in HOOKS:
        have = stock[off:off + 4]
        exp = bytes.fromhex(want) if isinstance(want, str) else branch(BASE + off, BASE + want, kind == 'bl')
        assert have == exp, 'stock bytes at %#x are %s, expected %s' % (off, have.hex(), exp.hex())
        new = branch(BASE + off, syms[name] & ~1, kind == 'bl')
        img[off:off + 4] = new; recs.append((off, new))
    doc = dict(version='1.4.2', baseSha256=SHA, baseSize=SIZE,
               resultSha256=hashlib.sha256(img).hexdigest(), resultSize=len(img),
               patches=[dict(offset=o, bytesHex=b.hex()) for o, b in sorted(recs)])
    p = os.path.join(HERE, '../public/firmware/rnd-v1.4-patch.json')
    with open(p, 'w') as f: json.dump(doc, f, indent=1); f.write('\n')
    if a.bin: open(a.bin, 'wb').write(img)
    print('patch code %d bytes, %d hooks, image %d bytes, sha256 %s' % (len(blob), len(HOOKS), len(img), doc['resultSha256']))

if __name__ == '__main__': main()
