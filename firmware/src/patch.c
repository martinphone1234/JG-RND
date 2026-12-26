/*
 * Firmware additions for the Cyma Forma RND Synth, for official firmware v1.4.
 * This file contains only our own code. It is appended after the end of the stock image and reached
 * through a few redirected instructions (see build.py). All addresses refer to stock v1.4.
 *
 * SysEx commands added here (F0 6F 62 78 <cmd> ... F7). Stock v1.4 uses 10-28, so ours start at 40.
 *   40                 version           -> 60 major minor patch
 *   42 trk s0..s4      seeded reroll     -> 62 trk s0..s4   (also sent after a stock reroll, cmd 12)
 *   43 0|1             load hold: sequencer and voices frozen and silent (auto-release ~3 s)
 *   44 mask            patch types the random generator may pick: 1 loop, 2 drone, 4 jingle (saved)
 *   45 trk name...     select a track's engine without re-randomising its sound
 *   46 0|1             editor session: a new random patch clears all locks first (not saved)
 *   47 v               master reverb multiplier, 64 = x1, 127 = x2
 *   48                 reverb readout    -> 68 predelay tone diff1 diff2 room decay
 *   49                 state             -> 69 mask multiplier session
 * MIDI channel 1 CC 85-90 set predelay, tone, diffusion 1, diffusion 2, room size, decay.
 */
typedef unsigned char u8; typedef unsigned short u16; typedef unsigned int u32;
typedef unsigned long long u64;

#define VER_MAJOR 1
#define VER_MINOR 4
#define VER_PATCH 1

#define ENG        0x2400BAF0u              /* synth engine object */
#define REVERB     0x2403BDD0u              /* reverb object */
#define TRACK(i)   (ENG + 0x2FF8Cu + 0xD4u * (i))
#define TRK_BEGIN  (*(volatile u32 *)0x24012AF0u + 0)

/* stock functions */
#define FN(addr, ret, ...) ((ret (*)(__VA_ARGS__))((addr) | 1u))
#define fw_trng        FN(0x08036FB8, u32, void)
#define fw_reroll      FN(0x08022BEC, void, void *, u32)
#define fw_clear_locks FN(0x08023340, void, void *)
#define fw_pack        FN(0x08023374, u64, void *)
#define fw_midi_frame  FN(0x0800B510, void, void *, const u8 *, u32)
#define fw_midi_queue  FN(0x080275AC, void, void *, void *, u32)
#define fw_midi_flush  FN(0x0802737C, void, void *)
#define fw_delay_ms    FN(0x08037E5C, void, u32)
#define fw_dump_track  FN(0x0800D310, void, void *, u32)
#define fw_predelay    FN(0x08034364, void, u32, float)
#define fw_tone        FN(0x0803439C, void, u32, float)
#define fw_diffusion   FN(0x080343BC, void, u32, u32, float)
#define fw_room        FN(0x08034434, void, u32, float)
#define fw_decay       FN(0x080343E8, void, u32, float)

/* State sits in RAM that stock v1.4 neither uses nor clears; patch_main sets it at power-on. */
struct state {
    u32 hold;              /* audio blocks left in the load hold   (offset 0, used from asm) */
    float rev_mult;        /* master reverb multiplier             (offset 4, used from asm) */
    float jack_gain, usb_gain;
    u32 seed_in, seed_out;
    u8 seed_in_valid, seed_out_valid, types_off, session;
    u8 rev_mult_cc;
    float usb[2][32];
};
#define S ((volatile struct state *)0x2407FC00u)
#define USB_L 0x2407FC20u
#define USB_R 0x2407FCA0u
_Static_assert(__builtin_offsetof(struct state, usb) == 0x20, "usb buffer offset");
_Static_assert(sizeof(struct state) <= 0x400, "state size");

#define HOLD_BLOCKS 9216u                   /* 16 samples each, about 3 s */
#define LIM_THRESH  0.98855f
#define LIM_RELEASE 0.0002603f
#define JACK_GAIN   0.4f                    /* the stock jack output gain */

#define NAKED __attribute__((naked, used))
#define USED  __attribute__((used, noinline))

/* ---- power-on ---- */
USED void patch_init(void) {
    S->hold = 0; S->rev_mult = 1.0f; S->rev_mult_cc = 64;
    S->jack_gain = S->usb_gain = 1.0f;
    S->seed_in_valid = S->seed_out_valid = S->types_off = S->session = 0;
}
NAKED void hook_main(void) {
    __asm__("push {r3, lr}\n bl patch_init\n pop.w {r3, lr}\n"
            "ldr r3, =0x08036EC5\n bx r3\n .ltorg");
}

/* ---- MIDI out ---- */
static void send(u8 *app, u8 *msg, u32 len) {
    u32 frame[10];
    msg[0] = 0x6F; msg[1] = 0x62; msg[2] = 0x78;
    fw_midi_frame(frame, msg, len);
    fw_midi_queue(app + 0x10, frame, 1);
    fw_midi_flush(app + 0x10);
    fw_delay_ms(1);
}
static void put_seed(u8 *p, u32 v) { for (u32 i = 0; i < 5; i++, v >>= 7) p[i] = v & 0x7F; }
static u32 cc_of(float v) { return v <= 0.0f ? 0 : v >= 1.0f ? 127 : (u32)(v * 127.0f + 0.5f); }

/* ---- reroll with a known seed ---- */
USED u32 reroll_seed(void) {
    u32 v = S->seed_in_valid ? S->seed_in : fw_trng();
    S->seed_in_valid = 0; S->seed_out = v; S->seed_out_valid = 1;
    return v;
}
USED void hook_reroll(u8 *wrapper, u32 trk) {
    u8 m[16];
    S->seed_out_valid = 0;
    fw_reroll(wrapper, trk);
    S->seed_in_valid = 0;
    if (!S->seed_out_valid) return;         /* track not active */
    m[3] = 0x62; m[4] = trk; put_seed(m + 5, S->seed_out);
    send(wrapper - 0xC, m, 10);
}

/* ---- random patches ---- */
/* A patch's type is the first MT19937 output of its seed: (x % 5) >> 1. Only state words 0, 1 and 397
 * are needed for that output. */
static u32 seed_type(u32 seed) {
    u32 s = seed, s0 = seed, s1 = 0, y;
    for (u32 i = 1; i <= 397; i++) { s = 1812433253u * (s ^ (s >> 30)) + i; if (i == 1) s1 = s; }
    y = (s0 & 0x80000000u) | (s1 & 0x7FFFFFFFu);
    y = s ^ (y >> 1) ^ ((y & 1) ? 0x9908B0DFu : 0);
    y ^= y >> 11; y ^= (y << 7) & 0x9D2C5680u; y ^= (y << 15) & 0xEFC60000u; y ^= y >> 18;
    return (y % 5u) >> 1;
}
USED u32 hook_random_patch(void) {
    u32 off = S->types_off, seed = fw_trng();
    if (S->session) fw_clear_locks((void *)0x2400149C);
    for (u32 n = 0; off && n < 200 && (off >> seed_type(seed) & 1); n++)
        seed = n < 100 ? fw_trng() : seed * 1664525u + 1013904223u;
    return seed;
}

/* ---- saving the allowed patch types: spare bits 28-30 of the stock settings word ---- */
USED u64 hook_pack(void *obj) { return fw_pack(obj) | (u64)S->types_off << 60; }
USED void take_types(u32 hi) { u32 off = hi >> 28 & 7; S->types_off = off == 7 ? 0 : off; }
NAKED void hook_unpack(void) {
    __asm__("push {r0, r2, r3, lr}\n mov r0, r3\n bl take_types\n pop.w {r0, r2, r3, lr}\n"
            "bic r3, r3, #0xF0000000\n ldr r12, =0x080234C1\n bx r12\n .ltorg");
}

/* ---- load hold: stands in for ldrb.w r0,[r9,#0x468] (the stock pause flag) in the audio loop ---- */
NAKED void hook_hold(void) {
    __asm__("push {r1, r2}\n ldr r1, =0x2407FC00\n ldr r2, [r1]\n cbz r2, 1f\n"
            "subs r2, #1\n str r2, [r1]\n movs r0, #1\n pop {r1, r2}\n bx lr\n"
            "1: ldrb.w r0, [r9, #0x468]\n pop {r1, r2}\n bx lr\n .ltorg");
}

/* ---- master reverb multiplier: s15 is the per-block send scale ---- */
NAKED void hook_rev_mult(void) {
    __asm__("ldr.w r12, =0x2407FC00\n vldr s8, [r12, #4]\n vmul.f32 s15, s15, s8\n"
            "add.w r12, r9, #0x428\n bx lr\n .ltorg");
}

/* ---- limiters: instant attack, linear release, both channels share one gain ---- */
static inline float limit(float g, float l, float r) {
    float a = __builtin_fabsf(l), b = __builtin_fabsf(r), pk = a > b ? a : b;
    g += LIM_RELEASE; if (g > 1.0f) g = 1.0f;
    if (pk * g > LIM_THRESH) g = LIM_THRESH / pk;
    return g;
}
USED void jack_out(float **ch, u32 n) {
    float *l = ch[0], *r = ch[1], g = S->jack_gain;
    while (n--) {
        float a = *l * JACK_GAIN, b = *r * JACK_GAIN;
        g = limit(g, a, b);
        *l++ = a * g; *r++ = b * g;
    }
    S->jack_gain = g;
}
NAKED void hook_jack(void) {                /* replaces the end of the audio callback */
    __asm__("mov r0, r5\n mov r1, r4\n bl jack_out\n pop {r4, r5, r6, pc}\n");
}
USED void usb_limit(const float *l, const float *r, u32 n) {
    float g = S->usb_gain;
    if (n > 32) n = 32;
    for (u32 i = 0; i < n; i++) {
        g = limit(g, l[i], r[i]);
        S->usb[0][i] = l[i] * g; S->usb[1][i] = r[i] * g;
    }
    S->usb_gain = g;
}
NAKED void hook_usb_l(void) {
    __asm__("push {r0, r1, r2, r3, r4, lr}\n mov r0, r2\n mov r1, r6\n mov r2, r3\n bl usb_limit\n"
            "pop.w {r0, r1, r2, r3, r4, lr}\n ldr r2, =0x2407FC20\n"
            "ldr r12, =0x0800B65D\n bx r12\n .ltorg");
}
NAKED void hook_usb_r(void) {
    __asm__("ldr r2, =0x2407FCA0\n ldr r12, =0x0800B65D\n bx r12\n .ltorg");
}

/* ---- MIDI CC 85-90 on channel 1 ---- */
USED u32 reverb_cc(const u8 *m) {
    float v = (float)(m[2] & 0x7F) * (1.0f / 127.0f);
    if (m[0] != 0) return 0;
    switch (m[1]) {
    /* full scale is kept one sample short so the delay read-back below cannot wrap to 0 */
    case 85: fw_predelay(REVERB, v > 0.9997f ? 0.9998f : v); return 1;
    case 86: fw_tone(REVERB, v); return 1;
    case 87: fw_diffusion(REVERB, 0, v); return 1;
    case 88: fw_diffusion(REVERB, 1, v); return 1;
    case 89: fw_room(REVERB, v); return 1;
    case 90: fw_decay(REVERB, v); return 1;
    }
    return 0;
}
NAKED void hook_cc(void) {
    __asm__("push {r0, r1, r2, lr}\n mov r0, r1\n bl reverb_cc\n mov r3, r0\n"
            "pop.w {r0, r1, r2, lr}\n cbz r3, 1f\n bx lr\n"
            "1: ldr r3, =0x08024B2D\n bx r3\n .ltorg");
}

/* ---- engine select ---- */
static int same(const char *a, const u8 *b, u32 n) {
    for (u32 i = 0; i < n; i++) if (a[i] == 0 || (u8)a[i] != b[i]) return 0;
    return a[n] == 0;
}
static int track_active(u32 trk) {          /* same test as the stock reroll: 20-byte list entries */
    u32 a = *(volatile u32 *)0x240135ECu, b = *(volatile u32 *)0x240135F0u;
    return trk < 4 && trk < (b - a) / 20u;
}
static void select_engine(u8 *app, u32 trk, const u8 *name, u32 n) {
    if (!track_active(trk)) return;
    volatile u32 *t = (volatile u32 *)TRACK(trk);
    for (u32 *p = (u32 *)t[9], *e = (u32 *)t[10]; p != e; p++) {
        u32 *vt = *(u32 **)*p;
        if (!same(((const char *(*)(u32))vt[2])(*p), name, n)) continue;
        t[0xAC / 4] = *p;                   /* one aligned word, so atomic for the audio interrupt */
        fw_dump_track(app, trk);
        return;
    }
}

/* ---- SysEx ---- */
USED u32 command(const u8 *d, u32 len, u8 *app) {
    u8 m[16];
    if (len < 4 || d[0] != 0x6F || d[1] != 0x62 || d[2] != 0x78 || d[3] < 0x40) return 0;
    switch (d[3]) {
    case 0x40:
        m[3] = 0x60; m[4] = VER_MAJOR; m[5] = VER_MINOR; m[6] = VER_PATCH; send(app, m, 7); break;
    case 0x42:
        if (len != 10) break;
        S->seed_in = d[5] | d[6] << 7 | d[7] << 14 | d[8] << 21 | (u32)(d[9] & 15) << 28;
        S->seed_in_valid = 1;
        hook_reroll(app + 0xC, d[4]); break;
    case 0x43: if (len == 5) S->hold = d[4] ? HOLD_BLOCKS : 0; break;
    case 0x44:
        if (len == 5) { u32 on = d[4] & 7; S->types_off = on ? ~on & 7 : 0; } break;
    case 0x45: if (len > 5) select_engine(app, d[4], d + 5, len - 5); break;
    case 0x46: if (len == 5) S->session = d[4] != 0; break;
    case 0x47:
        if (len != 5) break;
        S->rev_mult_cc = d[4] & 0x7F;
        S->rev_mult = d[4] <= 64 ? (float)d[4] / 64.0f : 1.0f + (float)(d[4] - 64) / 63.0f; break;
    case 0x48: {
        volatile u16 *pre = (volatile u16 *)(REVERB + 0x4000);
        volatile float *f = (volatile float *)(REVERB + 0x28000);
        u32 both = *(volatile u32 *)pre;    /* write and read positions move together: read at once */
        u32 delay = ((both & 0xFFFF) + 1 - (both >> 16)) & 0xFFF;
        m[3] = 0x68; m[4] = cc_of((float)delay / 4096.0f); m[5] = cc_of(f[0xA8 / 4]);
        m[6] = cc_of(f[0xAC / 4]); m[7] = cc_of(f[0xB0 / 4]); m[8] = cc_of(f[0xBC / 4]);
        m[9] = cc_of(f[0xC0 / 4]); send(app, m, 10); break;
    }
    case 0x49:
        m[3] = 0x69; m[4] = ~S->types_off & 7; m[5] = S->rev_mult_cc; m[6] = S->session; send(app, m, 7); break;
    }
    return 1;
}
/* in: r0 data, r1 length, r2 output, r5 app. Returns 0 (nothing for the stock handler) if handled. */
NAKED void hook_sysex(void) {
    __asm__("push {r0, r1, r2, lr}\n mov r2, r5\n bl command\n mov r3, r0\n"
            "pop.w {r0, r1, r2, lr}\n cbz r3, 1f\n movs r0, #0\n bx lr\n"
            "1: ldr r3, =0x0802CA2D\n bx r3\n .ltorg");
}
