"""Runs the RND's real synth engine and SysEx/CC handlers (v1.4) under Unicorn.

Hardware is not emulated: the engine is constructed and driven directly, the way main() does it.
"""
import struct
from unicorn import *
from unicorn.arm_const import *
from unicorn.unicorn_const import *

BASE = 0x08000000
APP = 0x24001490            # application object; engine wrapper at +0xC, MIDI port at +0x10
ENG = 0x2400BAF0            # synth engine
STOP = 0x1FFF0000           # return address that ends a call
F = dict(engine_begin=0x24FE4, sysex=0xDFFC, cc=0x24C5C, render=0x22B4C, audio_cb=0xBB14,
         midi_queue=0x275AC, midi_flush=0x2737C, init_array=0x39CD0, delay_ms=0x37E5C, millis=0x37E4C, gen_random=0x24C68)

class RND:
    def __init__(self, image, entry_hook=None):
        self.img = image
        # Unicorn's Cortex-M7 lacks double-precision FP, so use the "max" core, whose Thumb-2 and
        # FPv5 behaviour is the same, and turn M-profile PRIMASK reads into "interrupts enabled".
        uc = self.uc = Uc(UC_ARCH_ARM, UC_MODE_THUMB)
        uc.ctl_set_cpu_model(UC_CPU_ARM_MAX)
        uc.mem_map(BASE, 0x200000)
        uc.mem_map(0x20000000, 0x20000)      # DTCM
        uc.mem_map(0x24000000, 0x80000)      # AXI SRAM
        uc.mem_map(0x30000000, 0x48000)
        uc.mem_map(0x38000000, 0x10000)
        uc.mem_map(0x40000000, 0x20000000)   # peripherals read as RAM
        uc.mem_map(0xE0000000, 0x100000)
        uc.mem_map(STOP & ~0xFFF, 0x1000)
        uc.mem_write(BASE, self._no_primask(image))
        uc.mem_write(0x2407FF00, b'\xA5' * 0x100)   # RAM the startup code never clears
        self.trng = 0x12345678; self.trng_log = []
        uc.hook_add(UC_HOOK_MEM_READ, self._rng, begin=0x48021804, end=0x4802180B)
        self.out = []
        uc.hook_add(UC_HOOK_CODE, self._midi, begin=BASE + F['midi_queue'], end=BASE + F['midi_queue'])
        uc.hook_add(UC_HOOK_CODE, self._skip, begin=BASE + F['midi_flush'], end=BASE + F['midi_flush'])
        uc.hook_add(UC_HOOK_CODE, self._skip, begin=BASE + F['delay_ms'], end=BASE + F['delay_ms'])
        uc.hook_add(UC_HOOK_CODE, self._millis, begin=BASE + F['millis'], end=BASE + F['millis'])
        self.now = 1000
        uc.reg_write(UC_ARM_REG_C1_C0_2, 0xF << 20)
        uc.reg_write(UC_ARM_REG_FPEXC, 0x40000000)
        uc.reg_write(UC_ARM_REG_SP, 0x20020000)
        # .data / .bss exactly as Reset_Handler does
        uc.mem_write(0x24000000, image[0x3C43C:0x3C43C + 0xBC])
        uc.mem_write(0x240000C0, b'\0' * (0x24067658 - 0x240000C0))
        self.call(F['init_array'], n=200_000_000)
        uc.reg_write(UC_ARM_REG_FPSCR, 0x01000000)
        if entry_hook:      # patched image: run its power-on stub, with main() itself stubbed out
            uc.hook_add(UC_HOOK_CODE, self._skip, begin=BASE + 0x36EC4, end=BASE + 0x36EC4)
            self.call(entry_hook)

    @staticmethod
    def _no_primask(image):
        b = bytearray(image)
        for o in range(0, len(b) - 3, 2):
            hw1, hw2 = struct.unpack_from('<HH', b, o)
            if hw1 == 0xF3EF and hw2 & 0xF0FF == 0x8010:      # mrs rd, primask -> mov.w rd, #0
                struct.pack_into('<HH', b, o, 0xF04F, hw2 & 0x0F00)
        return bytes(b)
    def _rng(self, uc, access, addr, size, value, ud):
        if addr == 0x48021804: uc.mem_write(addr, struct.pack('<I', 1))
        else:
            self.trng = (self.trng * 1664525 + 1013904223) & 0xFFFFFFFF
            self.trng_log.append(self.trng)
            uc.mem_write(0x48021808, struct.pack('<I', self.trng))
    def _midi(self, uc, addr, size, ud):
        p = uc.reg_read(UC_ARM_REG_R1); d = bytes(uc.mem_read(p, 0x28))
        self.out.append(d[:struct.unpack_from('<I', d, 0x24)[0]])
        uc.reg_write(UC_ARM_REG_PC, uc.reg_read(UC_ARM_REG_LR))
    def _skip(self, uc, addr, size, ud):
        uc.reg_write(UC_ARM_REG_PC, uc.reg_read(UC_ARM_REG_LR))

    def _millis(self, uc, addr, size, ud):
        self.now += 1; uc.reg_write(UC_ARM_REG_R0, self.now)
        uc.reg_write(UC_ARM_REG_PC, uc.reg_read(UC_ARM_REG_LR))

    def call(self, off, r=(), s=(), stack=(), n=400_000_000):
        uc = self.uc
        sp = 0x2001F000 - 4 * ((len(stack) + 1) & ~1)
        for i, v in enumerate(stack): uc.mem_write(sp + 4 * i, struct.pack('<I', v))
        uc.reg_write(UC_ARM_REG_SP, sp)
        for i, v in enumerate(r): uc.reg_write(UC_ARM_REG_R0 + i, v & 0xFFFFFFFF)
        for i, v in enumerate(s): uc.reg_write(UC_ARM_REG_S0 + i, struct.unpack('<I', struct.pack('<f', v))[0])
        uc.reg_write(UC_ARM_REG_LR, STOP | 1)
        a = off if off >= BASE else BASE + off
        try: uc.emu_start(a | 1, STOP, count=n)
        except UcError as e:
            raise RuntimeError('%s at pc=%#x lr=%#x' % (e, uc.reg_read(UC_ARM_REG_PC), uc.reg_read(UC_ARM_REG_LR)))
        assert uc.reg_read(UC_ARM_REG_PC) & ~1 == STOP, 'did not return, pc=%#x' % uc.reg_read(UC_ARM_REG_PC)
        return uc.reg_read(UC_ARM_REG_R0)

    # -- memory
    def u8(self, a): return self.uc.mem_read(a, 1)[0]
    def u32(self, a): return struct.unpack('<I', self.uc.mem_read(a, 4))[0]
    def f32(self, a): return struct.unpack('<f', self.uc.mem_read(a, 4))[0]
    def w32(self, a, v): self.uc.mem_write(a, struct.pack('<I', v & 0xFFFFFFFF))

    # -- driving the synth
    def begin(self, seed=None, rate=48000.0, lock=0):
        p = 0x2001F800
        if seed is not None: self.w32(p, seed)
        self.call(F['engine_begin'], (APP + 0xC, 0, p if seed is not None else 0, lock), (rate,))
    def sysex(self, *b):
        """Payload without F0/F7. Returns the replies as bytes with F0..F7."""
        self.out = []
        p = 0x2001F800
        self.uc.mem_write(p, struct.pack('<I', len(b)) + bytes(b))
        self.call(F['sysex'], (APP, p)); return self.out
    def cmd(self, *b): return self.sysex(0x6F, 0x62, 0x78, *b)
    def cc(self, ch, cc, v):
        """ch is 1-based like the manual."""
        p = 0x2001F800; self.uc.mem_write(p, bytes([ch - 1, cc, v, 0]))
        self.call(F['cc'], (APP + 0xC, p))
    def audio(self, frames=32, cb=True):
        L, R, P = 0x2001E000, 0x2001E400, 0x2001E800
        self.uc.mem_write(P, struct.pack('<II', L, R))
        if cb: self.call(F['audio_cb'], (0, P, frames))
        else: self.call(F['render'], (APP + 0xC, L, R, frames))
        g = lambda a: struct.unpack('<%df' % frames, self.uc.mem_read(a, 4 * frames))
        return g(L), g(R)

def seed7(s): return [s & 127, s >> 7 & 127, s >> 14 & 127, s >> 21 & 127, s >> 28 & 15]
def dump(replies): return [(hex(m[4]), m[5:-1].hex()) for m in replies]
