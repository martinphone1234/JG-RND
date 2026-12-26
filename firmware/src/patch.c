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
 *   46 0|1             editor session: a new random patch clears all locks, mutes and solos first (not saved)
 *   47 v               master reverb multiplier, 64 = x1, 127 = x2
 *   48                 reverb readout    -> 68 predelay tone diff1 diff2 room decay
 *   49                 state             -> 69 mask multiplier session hold-to-save saved-count
 *   4A i               saved pattern i   -> 6A i count part data.. (parts 0-2: 56 bytes, 7 packed in 8), or 6A i count
 *   4B id0..id4        delete a pattern  -> 6B id0..id4 1 (0 if it could not be deleted)
 *   4C 0|1             synth player off or on: the pattern stops and channel 1 notes play track 1's synth  -> 6C 0|1
 *                      (6C 0 is also sent when the button switches it off)
 *   4D trk eng         read settings     -> 6D trk eng start count (lo hi)..., up to 10 settings a message
 *   4E trk eng i (lo hi)...  change settings from number i on, 0-16383 each
 *   4F eng mode role   synth player: choose the synth, voice mode (0 mono, 2 poly) and envelope range (role)
 *   52 trk eng         read modulation amounts -> 72 trk eng start count (lo hi)...: LFO 1 then LFO 2, one per target
 *   53 trk eng i (lo hi)...  change amounts from number i on, 0-16383. Pitch (target 1) runs to 12 semitones, others to 1
 *   50 0|1             hold the button 5 s to save the pattern; 0 = stock button behaviour (saved)
 *   51 52 53 54        back to factory settings: levels, key/scale/synth locks, mutes, our own settings, and all
 *                      patterns saved on the RND are erased; the pattern itself plays on without its edits
 *                      -> 71 1 (0 if the saved patterns could not be erased)
 *                      6E count is sent when the button has saved a pattern
 * MIDI channel 1 CC 85-90 set predelay, tone, diffusion 1, diffusion 2, room size, decay.
 */
typedef unsigned char u8; typedef unsigned short u16; typedef unsigned int u32;
typedef unsigned long long u64;

#define VER_MAJOR 1
#define VER_MINOR 4
#define VER_PATCH 2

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
#define fw_reset_levels FN(0x080235C8, void, void *)
#define fw_load_seed   FN(0x08024B14, void, void *, u32)
#define fw_dump_track  FN(0x0800D310, void, void *, u32)
#define fw_predelay    FN(0x08034364, void, u32, float)
#define fw_tone        FN(0x0803439C, void, u32, float)
#define fw_diffusion   FN(0x080343BC, void, u32, u32, float)
#define fw_room        FN(0x08034434, void, u32, float)
#define fw_decay       FN(0x080343E8, void, u32, float)
#define fw_millis      FN(0x08037E4C, u32, void)
#define fw_button      FN(0x0800B5BC, void, u8 *)
#define fw_manual      FN(0x08017518, void, u32, u32)
#define fw_unlock      FN(0x08001D20, u32, void)
#define fw_lock        FN(0x08001D6C, u32, void)
#define fw_program     FN(0x08001E60, u32, u32, u32, const void *)
#define fw_erase       FN(0x08001FD8, u32, const u32 *, u32 *)
#define fw_bpm         FN(0x08023B78, float, void *)

/* State sits in RAM that stock v1.4 neither uses nor clears; patch_main sets it at power-on. */
struct state {
    u32 hold;              /* audio blocks left in the load hold   (offset 0, used from asm) */
    float rev_mult;        /* master reverb multiplier             (offset 4, used from asm) */
    float jack_gain, usb_gain;
    u32 seed_in, seed_out;
    u8 seed_in_valid, seed_out_valid, types_off, session;
    u8 rev_mult_cc;
    float usb[2][32];                       /* offset 0x20, used from asm */
    u32 press_time, reroll[4];
    u8 press, no_hold, reroll_mask, rev_mask;
    u8 rev_cc[6];
    u16 beep_kind;
    u32 beep;                               /* samples left of the beep */
    float osc[2][2];
};
#define S ((volatile struct state *)0x2407FC00u)
#define USB_L 0x2407FC20u
#define USB_R 0x2407FCA0u
_Static_assert(__builtin_offsetof(struct state, usb) == 0x20, "usb buffer offset");
_Static_assert(sizeof(struct state) <= 0x400, "state size");

#define SETTINGS ((volatile u16 *)0x2407F400u)  /* last value of every synth setting: [track][engine][27] */
#define N_SET 27u
_Static_assert(0x2407F400u + 4 * 8 * N_SET * 2 <= 0x2407FC00u, "settings table size");

#define HOLD_BLOCKS 9216u                   /* 16 samples each, about 3 s */
#define LIM_THRESH  0.98855f
#define LIM_RELEASE 0.0002603f
#define JACK_GAIN   0.4f                    /* the stock jack output gain */

#define MUTE_AT 4u                         /* in a track: on/off byte, then solo */
#define NAKED __attribute__((naked, used))
#define USED  __attribute__((used, noinline))

/* ---- power-on ---- */
USED void patch_init(void) {
    S->hold = 0; S->rev_mult = 1.0f; S->rev_mult_cc = 64;
    S->jack_gain = S->usb_gain = 1.0f;
    S->seed_in_valid = S->seed_out_valid = S->types_off = S->session = 0;
    S->press = S->no_hold = S->reroll_mask = S->rev_mask = 0; S->beep = 0;
    for (u32 i = 0; i < 4 * 8 * N_SET; i++) SETTINGS[i] = 8192;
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
    if (trk < 4) { S->reroll[trk] = S->seed_out; S->reroll_mask |= 1u << trk; }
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

/* Every pattern load starts here, so what was changed on the previous pattern no longer applies. */
/* Stock leaves the mute and solo of tracks the next pattern does not use, and a solo left there silences it all. */
static void unmute_all(void) {
    for (u32 t = 0; t < 4; t++) { volatile u8 *trk = (volatile u8 *)TRACK(t); trk[MUTE_AT] = trk[MUTE_AT + 1] = 0; }
}
USED void new_pattern(void) {
    S->reroll_mask = S->rev_mask = 0;
    if (S->session) unmute_all();
}
NAKED void hook_load(void) {
    __asm__("push {r0, r1, r2, lr}\n bl new_pattern\n pop.w {r0, r1, r2, lr}\n"
            "push.w {r4, r5, r6, r7, r8, r9, r10, r11, lr}\n ldr r3, =0x08023F49\n bx r3\n .ltorg");
}

/* ---- our own saved settings: spare bits 28-31 of the stock settings word ----
 * Bits 28-30 are the patch types that are off, bit 31 turns hold-to-save off. All set = never saved. */
USED u64 hook_pack(void *obj) { return fw_pack(obj) | (u64)(S->types_off | S->no_hold << 3) << 60; }
USED void take_types(u32 hi) {
    u32 v = hi >> 28;
    S->no_hold = v == 15 ? 0 : v >> 3;
    S->types_off = (v & 7) == 7 ? 0 : v & 7;
}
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
/* Beeps are mixed in after the limiters. kind 1: saved (two rising notes), 2: could not save (one low note) */
#define BEEP_LEN 9600u
static void beep(u32 kind) {
    for (u32 i = 0; i < 2; i++) { S->osc[i][0] = 0.0f; S->osc[i][1] = 1.0f; }
    S->beep_kind = kind; S->beep = BEEP_LEN;
}
static void add_beep(float *l, float *r, u32 n, u32 out) {
    u32 left = S->beep;
    if (!left) return;
    /* w = 2 pi f / 48000 for 1319, 1760 and 220 Hz */
    float w = S->beep_kind == 2 ? 0.0288f : left > BEEP_LEN / 2 ? 0.17266f : 0.23038f;
    float a = S->osc[out][0], b = S->osc[out][1];
    while (n-- && left) {
        float v, k = left < 480 ? (float)left / 480.0f : left > BEEP_LEN - 480 ? (float)(BEEP_LEN - left) / 480.0f : 1.0f;
        a += w * b; b -= w * a; left--;
        v = a * k * 0.12f;
        *l += v; *r += v; l++; r++;
    }
    S->osc[out][0] = a; S->osc[out][1] = b;
    if (out == 0) S->beep = left;
}
USED void jack_out(float **ch, u32 n) {
    float *l = ch[0], *r = ch[1], g = S->jack_gain;
    u32 len = n;
    while (n--) {
        float a = *l * JACK_GAIN, b = *r * JACK_GAIN;
        g = limit(g, a, b);
        *l++ = a * g; *r++ = b * g;
    }
    S->jack_gain = g;
    add_beep(ch[0], ch[1], len, 0);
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
    add_beep((float *)S->usb[0], (float *)S->usb[1], n, 1);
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
    if (m[1] >= 85 && m[1] <= 90) { S->rev_mask |= 1u << (m[1] - 85); S->rev_cc[m[1] - 85] = m[2] & 0x7F; }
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

/* ---- synth settings ----
 * Every synth has a numbered list of settings, 0 to 1. The stock firmware sets them all through one call,
 * where we note each value so the editor can read it back. */
static u32 synth(u32 trk, u32 eng) { return ((u32 *)((u32 *)TRACK(trk))[9])[eng]; }
static u32 synth_index(u32 trk, u32 obj) {
    for (u32 e = 0; e < 8; e++) if (synth(trk, e) == obj) return e;
    return 0x7F;
}
#define VT(obj, slot) ((*(u32 **)(obj))[slot])
static u32 n_settings(u32 obj) { u32 n = ((u32 (*)(u32))VT(obj, 8))(obj); return n > N_SET ? N_SET : n; }
static void apply_setting(u32 obj, u32 i, u32 v) { ((void (*)(u32, u32, float))VT(obj, 11))(obj, i, (float)v / 16383.0f); }
USED void note_setting(u32 obj, u32 i, float v) {
    u32 trk = (obj - 0x2401400Cu) / 0x9E9Cu, e;
    if (trk > 3 || i >= N_SET || (e = synth_index(trk, obj)) > 7) return;
    SETTINGS[(trk * 8 + e) * N_SET + i] = v <= 0.0f ? 0 : v >= 1.0f ? 16383 : (u16)(v * 16383.0f + 0.5f);
}
NAKED void hook_setting(void) {             /* stands in for vmul.f32 s0, s6, s5 before the call */
    __asm__("push {r0, r1, r2, r3, r4, lr}\n vmul.f32 s0, s6, s5\n vpush {s0, s1}\n bl note_setting\n"
            "vpop {s0, s1}\n pop {r0, r1, r2, r3, r4, pc}\n");
}
/* Each synth has two LFOs with an amount for every target: volume, pitch, pan, the speed of LFO 2 (from LFO 1 only), then its own.
 * We use the stored amounts directly, because the stock setter refuses some targets outside certain patterns. */
static volatile float *mod_amount(u32 obj, u32 eng, u32 i, u32 targets) {
    static const u16 at[8] = {0x8F4, 0x7D4, 0x248, 0x684, 0x604, 0x5834, 0xC04, 0x684};
    return (volatile float *)(obj + at[eng]) + (i / targets) * 20 + i % targets;
}
static u32 n_targets(u32 obj) { return ((u32 (*)(u32))VT(obj, 9))(obj); }
static u32 irq_off(void) { u32 p; __asm__ volatile("mrs %0, primask\n cpsid i" : "=r"(p) :: "memory"); return p; }
static void irq_restore(u32 p) { if (!p) __asm__ volatile("cpsie i" ::: "memory"); }

static u32 manual(void) { return *(volatile u8 *)(ENG + 0x58468u); }
static void send_settings(u8 *app, u32 trk, u32 eng, u32 mods) {
    u8 m[32]; u32 n, i = 0, targets;
    if (trk > 3) return;
    if (eng > 7) eng = synth_index(trk, ((u32 *)TRACK(trk))[0xAC / 4]);
    if (eng > 7) return;
    targets = n_targets(synth(trk, eng));
    n = mods ? 2 * targets : n_settings(synth(trk, eng));
    while (i < n) {
        u32 k = 8;
        m[3] = mods ? 0x72 : 0x6D; m[4] = trk; m[5] = eng; m[6] = i; m[7] = n;
        for (; k < 28 && i < n; i++) {
            u32 v;
            if (mods) {
                float f = *mod_amount(synth(trk, eng), eng, i, targets) / (i % targets == 1 ? 12.0f : 1.0f);
                v = f >= 1.0f ? 16383 : f <= 0.0f ? 0 : (u32)(f * 16383.0f + 0.5f);
            } else v = SETTINGS[(trk * 8 + eng) * N_SET + i];
            m[k++] = v & 0x7F; m[k++] = v >> 7;
        }
        send(app, m, k);
    }
}
static void player_synth(u32 eng, u32 mode, u32 role) {
    struct { u32 role, mode; float a, b, c; } cfg;
    u32 obj, n, p;
    if (!manual() || eng > 7 || mode > 2 || role > 3) return;
    obj = synth(0, eng);
    cfg.role = role; cfg.mode = mode; cfg.a = 0.5f; cfg.b = role == 0 ? 0.5f : role == 3 ? 0.125f : 0.25f; cfg.c = 0.0f;
    p = irq_off();
    ((void (*)(u32))VT(obj, 7))(obj);                       /* reset */
    ((void (*)(u32, void *))VT(obj, 5))(obj, &cfg);
    n = n_settings(obj);
    for (u32 i = 0; i < n; i++) apply_setting(obj, i, SETTINGS[eng * N_SET + i]);
    ((volatile u32 *)TRACK(0))[0xAC / 4] = obj;
    ((volatile float *)TRACK(0))[0xC4 / 4] = 0.25f;         /* a fixed reverb send, so a sound is always the same */
    irq_restore(p);
}

/* ---- patterns saved on the RND ----
 * A log in flash sector 0x081C0000, which stock v1.4 does not use (its own settings are in the next one). A flash
 * word is 32 bytes and can be written once between erases: a pattern takes two, a deletion adds one. */
#define LOG 0x081C0000u
#define LOG_END 0x081E0000u
#define PATTERN_MAGIC 0x50444E52u           /* "RNDP" */
#define DELETE_MAGIC  0x44444E52u           /* "RNDD" */
#define MAX_SAVED 99u
struct pattern {
    u32 magic, id, seed, reroll[4];
    u8 reroll_mask, rev_mask, rev[6], engine[4];
    u8 levels[9];                           /* CC values: master, track 1-4 volume, track 1-4 reverb */
    u8 rev_mult, locks, root, octave, scale;/* locks: 1 key, 2 scale; octave + 3 */
    u16 bpm;
    u8 muted, soloed, spare[2];
    u32 sum;
};
_Static_assert(sizeof(struct pattern) == 64, "pattern size");

static u32 checksum(const u32 *p, u32 words) {
    u32 h = 0x811C9DC5u;
    while (words--) { h = (h ^ *p++) * 16777619u; h ^= h >> 15; }
    return h;
}
/* Copies one flash word. A word whose writing was cut short by a power loss can raise a bus fault when read, so
 * faults are masked, the way the stock firmware reads its own log. Returns 0 if the word is unreadable. */
static u32 flash_read(u32 a, u32 *out) {
    volatile u32 *scb = (volatile u32 *)0xE000ED00u;
    u32 fm, bad;
    scb[0x28 / 4] |= 0x8000;
    __asm__ volatile("mrs %0, faultmask\n cpsid f" : "=r"(fm) :: "memory");
    scb[0x14 / 4] |= 0x100;
    __asm__ volatile("dsb" ::: "memory");
    for (u32 i = 0; i < 8; i++) out[i] = ((volatile u32 *)a)[i];
    __asm__ volatile("dmb" ::: "memory");
    bad = scb[0x28 / 4] & 0x8000;
    if (bad) scb[0x28 / 4] = 0x8000;
    scb[0x14 / 4] &= ~0x100u;
    __asm__ volatile("msr faultmask, %0\n cpsie f\n dsb" :: "r"(fm) : "memory");
    return !bad;
}
static void uncache(u32 a) {
    __asm__ volatile("dsb" ::: "memory");
    *(volatile u32 *)0xE000EF5Cu = a;
    __asm__ volatile("dsb\n isb" ::: "memory");
}
static u32 blank(const u32 *w) { for (u32 i = 0; i < 8; i++) if (w[i] != 0xFFFFFFFFu) return 0; return 1; }
static void clear_flash_errors(void) { *(volatile u32 *)0x52002114u = 0x17EE0000u; }
static u32 flash_write(u32 a, const u32 *w) {
    u32 back[8], err;
    if (fw_unlock()) return 0;
    clear_flash_errors();
    err = fw_program(1, a, w);
    fw_lock(); uncache(a);
    if (err || !flash_read(a, back)) return 0;
    for (u32 i = 0; i < 8; i++) if (back[i] != w[i]) return 0;
    return 1;
}
static u32 pattern_at(u32 a, struct pattern *p) {
    u32 *w = (u32 *)p;
    return a + 64 <= LOG_END && flash_read(a, w) && p->magic == PATTERN_MAGIC && flash_read(a + 32, w + 8)
        && checksum(w, 15) == p->sum;
}
static u32 deleted(u32 a, u32 id) {
    u32 w[8];
    for (; a < LOG_END; a += 32) {
        if (!flash_read(a, w)) continue;
        if (blank(w)) return 0;
        if (w[0] == DELETE_MAGIC && w[1] == id && w[7] == checksum(w, 7)) return 1;
    }
    return 0;
}
static u32 same_pattern(const struct pattern *a, const struct pattern *b) {      /* apart from magic, id and sum */
    for (u32 k = 2; k < 15; k++) if (((const u32 *)a)[k] != ((const u32 *)b)[k]) return 0;
    return 1;
}
/* Walks the log. Returns how many patterns are kept; copies pattern number want into *out and the first free
 * address into *end. Writing always continues after the last used word, so the first blank word is the end.
 * With find set, *found tells whether a kept pattern has its id (or, if that is 0, the same content). */
static u32 walk_find(u32 want, struct pattern *out, u32 *end, const struct pattern *find, u32 *found) {
    struct pattern p; u32 w[8], n = 0, a = LOG;
    while (a < LOG_END) {
        if (flash_read(a, w) && blank(w)) break;
        if (pattern_at(a, &p)) {
            a += 64;
            if (deleted(a, p.id)) continue;
            if (n == want && out) *out = p;
            if (find && (find->id ? p.id == find->id : same_pattern(&p, find))) *found = 1;
            n++;
        } else a += 32;
    }
    if (end) *end = a;
    return n;
}
static u32 walk(u32 want, struct pattern *out, u32 *end) { return walk_find(want, out, end, 0, 0); }
static u32 erase_log(void) {
    u32 what[5] = {0, 2, 6, 1, 0x30}, bad = 0, err;   /* one sector: bank 2, sector 6 */
    if (fw_unlock()) return 0;
    clear_flash_errors();
    err = fw_erase(what, &bad);
    fw_lock();
    for (u32 a = LOG; a < LOG_END; a += 32) uncache(a);
    return !err;
}
static u32 delete_pattern(u32 id) {
    struct pattern p; u32 w[8], end, found = 0;
    p.id = id;
    if (!id) return 0;
    walk_find(0, 0, &end, &p, &found);
    if (!found) return 1;                   /* already gone */
    for (u32 i = 2; i < 7; i++) w[i] = 0;
    w[0] = DELETE_MAGIC; w[1] = id; w[7] = checksum(w, 7);
    return end < LOG_END && flash_write(end, w);
}
static u32 cc_scaled(u32 a, float k) { u32 v = (u32)(*(volatile float *)a * k + 0.5f); return v > 127 ? 127 : v; }
static u32 save_pattern(u8 *app) {
    struct pattern p; u32 *w = (u32 *)&p, n, end, found = 0;
    volatile u8 *e = (volatile u8 *)ENG;
    for (u32 i = 0; i < 16; i++) w[i] = 0;
    p.magic = PATTERN_MAGIC; p.seed = *(volatile u32 *)(ENG + 0x8518u);
    p.reroll_mask = S->reroll_mask; p.rev_mask = S->rev_mask;
    for (u32 i = 0; i < 6; i++) if (p.rev_mask >> i & 1) p.rev[i] = S->rev_cc[i];
    for (u32 t = 0; t < 4; t++) {
        volatile u8 *trk = (volatile u8 *)TRACK(t);
        p.engine[t] = 0x7F;
        if (!track_active(t)) continue;
        p.engine[t] = synth_index(t, *(volatile u32 *)(trk + 0xAC));
        if (p.reroll_mask >> t & 1) p.reroll[t] = S->reroll[t];
        p.muted |= (trk[MUTE_AT] != 0) << t; p.soloed |= (trk[MUTE_AT + 1] != 0) << t;
    }
    for (u32 i = 0; i < 5; i++) p.levels[i] = cc_scaled(ENG + 0x5870Cu + 4 * i, 63.5f);
    for (u32 i = 0; i < 4; i++) p.levels[5 + i] = cc_scaled(ENG + 0x58724u + 4 * i, 127.0f);
    p.rev_mult = S->rev_mult_cc;
    if (e[0x15]) { p.locks |= 1; p.root = e[0x14]; p.octave = (signed char)e[0x29] + 3; }
    if (e[0x17]) { p.locks |= 2; p.scale = e[0x16]; }
    p.bpm = (u16)(fw_bpm(app + 0xC) + 0.5f);

    n = walk_find(0, 0, &end, &p, &found);
    if (found) return 1;                    /* already saved exactly like this */
    if (n >= MAX_SAVED) return 0;
    /* Start again when everything was deleted and a fair part is used (this keeps walks short), or when it is
     * full. Always keep room to delete everything that is kept. */
    if (end + 64 + 32 * (n + 1) > LOG_END || (!n && end >= LOG + 0x4000)) {
        if (n || !erase_log()) return 0;
        end = LOG;
    }
    do p.id = fw_trng(); while (!p.id);
    p.sum = checksum(w, 15);
    return flash_write(end, w) && flash_write(end + 32, w + 8);
}

/* ---- the button ----
 * Stock starts a new pattern when the button goes down. With hold-to-save on, that waits until it is let go, and
 * holding it for 5 seconds saves the pattern that is playing instead. */
#define HOLD_MS 5000u
static void button_pattern(u8 *app) {       /* what the stock firmware does on a press */
    if (manual()) {
        u8 m[8];
        fw_manual(ENG, 0);
        m[3] = 0x6C; m[4] = 0; send(app, m, 5);     /* tell the editor its player was switched off */
    }
    app[0xA648] = 1; app[0xA640] = 1; *(volatile u32 *)(app + 0xA644) = fw_millis();
}
USED void button_down(u8 *app) {
    if (S->no_hold) { button_pattern(app); return; }
    S->press = 1; S->press_time = fw_millis();
}
NAKED void hook_press(void) {
    __asm__("mov r0, r8\n bl button_down\n ldr r0, =0x0800DCDD\n bx r0\n .ltorg");
}
USED void hook_button(u8 *btn) {            /* every pass of the main loop */
    u8 *app = btn - 0xA518;
    fw_button(btn);
    if (!S->press) return;
    if (!(btn[0x1C] & 0x7F)) {              /* seven reads in a row say it is up */
        if (S->press == 1) button_pattern(app);
        S->press = 0;
    } else if (S->press == 1 && fw_millis() - S->press_time >= HOLD_MS) {
        u8 m[8]; u32 ok = !manual() && save_pattern(app);
        S->press = 2;
        beep(ok ? 1 : 2);
        if (ok) { m[3] = 0x6E; m[4] = walk(0, 0, 0); send(app, m, 5); }
    }
}

/* ---- SysEx ---- */
static void send_pattern(u8 *app, u32 i) {
    struct pattern p; u8 m[32]; const u8 *d = (const u8 *)&p + 4;   /* id up to and including spare: 56 bytes */
    u32 n = walk(i, &p, 0);
    m[3] = 0x6A; m[4] = i; m[5] = n;
    if (i >= n) { send(app, m, 6); return; }
    for (u32 part = 0, at = 0; part < 3; part++) {
        u32 k = 7;
        m[6] = part;
        for (u32 g = 0; g < 3 && at < 56; g++, at += 7) {
            m[k] = 0;
            for (u32 b = 0; b < 7; b++) { m[k] |= (d[at + b] >> 7) << b; m[k + 1 + b] = d[at + b] & 0x7F; }
            k += 8;
        }
        send(app, m, k);
    }
}
static u32 factory_reset(u8 *app) {
    void *obj = app + 0xC; u32 end;
    u32 ok;
    walk(0, 0, &end);
    ok = end == LOG || erase_log();         /* an unused log needs no erase */
    if (manual()) fw_manual(ENG, 0);
    S->types_off = S->no_hold = S->press = 0; S->rev_mult = 1.0f; S->rev_mult_cc = 64;
    fw_clear_locks(obj); fw_reset_levels(obj);
    unmute_all();
    fw_load_seed(obj, *(volatile u32 *)(ENG + 0x8518u));
    return ok;
}
static u32 get_seed(const u8 *d) { return d[0] | d[1] << 7 | d[2] << 14 | d[3] << 21 | (u32)(d[4] & 15) << 28; }
USED u32 command(const u8 *d, u32 len, u8 *app) {
    u8 m[16];
    u32 p;
    if (len < 4 || d[0] != 0x6F || d[1] != 0x62 || d[2] != 0x78 || d[3] < 0x40) return 0;
    switch (d[3]) {
    case 0x40:
        m[3] = 0x60; m[4] = VER_MAJOR; m[5] = VER_MINOR; m[6] = VER_PATCH; send(app, m, 7); break;
    case 0x42:
        if (len != 10) break;
        S->seed_in = get_seed(d + 5);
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
        m[3] = 0x69; m[4] = ~S->types_off & 7; m[5] = S->rev_mult_cc; m[6] = S->session;
        m[7] = !S->no_hold; m[8] = walk(0, 0, 0); send(app, m, 9); break;
    case 0x4A: if (len == 5) send_pattern(app, d[4]); break;
    case 0x4B:
        if (len != 9) break;
        m[3] = 0x6B; put_seed(m + 4, get_seed(d + 4)); m[9] = delete_pattern(get_seed(d + 4)); send(app, m, 10); break;
    case 0x4C:
        if (len != 5) break;
        if (manual() != (d[4] != 0)) fw_manual(ENG, d[4] != 0);
        m[3] = 0x6C; m[4] = manual(); send(app, m, 5); break;
    case 0x4D: case 0x52: if (len == 6) send_settings(app, d[4], d[5], d[3] == 0x52); break;
    case 0x53: case 0x4E: {
        u32 obj, n, t, i, k;
        if (len < 9 || !(len & 1) || d[4] > 3 || d[5] > 7) break;
        obj = synth(d[4], d[5]); t = n_targets(obj); n = d[3] == 0x53 ? 2 * t : n_settings(obj); i = d[6];
        p = irq_off();
        for (k = 7; k + 1 < len && i < n; k += 2, i++) {
            u32 v = (d[k] & 0x7F) | (d[k + 1] & 0x7F) << 7;
            if (d[3] == 0x53) *mod_amount(obj, d[5], i, t) = (float)v * ((i % t == 1 ? 12.0f : 1.0f) / 16383.0f);
            else { SETTINGS[(d[4] * 8 + d[5]) * N_SET + i] = v; apply_setting(obj, i, v); }
        }
        irq_restore(p); break;
    }
    case 0x4F: if (len == 7) player_synth(d[4], d[5], d[6]); break;
    case 0x51:
        if (len != 7 || d[4] != 0x52 || d[5] != 0x53 || d[6] != 0x54) break;
        m[3] = 0x71; m[4] = factory_reset(app); send(app, m, 5); break;
    case 0x50: if (len == 5) { S->no_hold = !d[4]; S->press = 0; } break;
    }
    return 1;
}
/* in: r0 data, r1 length, r2 output, r5 app. Returns 0 (nothing for the stock handler) if handled. */
NAKED void hook_sysex(void) {
    __asm__("push {r0, r1, r2, lr}\n mov r2, r5\n bl command\n mov r3, r0\n"
            "pop.w {r0, r1, r2, lr}\n cbz r3, 1f\n movs r0, #0\n bx lr\n"
            "1: ldr r3, =0x0802CA2D\n bx r3\n .ltorg");
}
