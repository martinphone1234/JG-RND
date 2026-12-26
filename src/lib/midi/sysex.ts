import {
  SYSEX_HEADER,
  SYSEX_TERMINATOR,
  type GlobalSettings,
  type TrackConfig,
  BPM_MAX,
  BPM_MIN,
  firmwareName,
} from '../types';
import type { ReverbValues } from './procedural';

/**
 * Converts a Uint8Array or number array to an uppercase hex string without spaces.
 * Example: [0xF0, 0x6F, 0x62, 0x78, 0x10, ...] -> "F06F627810..."
 */
export function bytesToHex(bytes: Uint8Array | number[]): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join('');
}

/**
 * Parses a hex string (with or without spaces) into a Uint8Array.
 */
export function hexToBytes(hex: string): Uint8Array {
  const sanitized = hex.replace(/[\s,]/g, '');
  if (sanitized.length % 2 !== 0) {
    throw new Error('Hex string must have an even number of characters');
  }
  const bytes = new Uint8Array(sanitized.length / 2);
  for (let i = 0; i < sanitized.length; i += 2) {
    bytes[i / 2] = parseInt(sanitized.substring(i, i + 2), 16);
  }
  return bytes;
}

/**
 * Checks if a byte sequence is a valid RND Synth SysEx message.
 */
function isValidRndSysEx(bytes: Uint8Array | number[]): boolean {
  if (bytes.length < 5) return false;
  if (bytes[0] !== SYSEX_HEADER[0]) return false; // 0xF0
  if (bytes[1] !== SYSEX_HEADER[1]) return false; // 0x6F
  if (bytes[2] !== SYSEX_HEADER[2]) return false; // 0x62
  if (bytes[3] !== SYSEX_HEADER[3]) return false; // 0x78
  if (bytes[bytes.length - 1] !== SYSEX_TERMINATOR) return false; // 0xF7
  return true;
}

export type ParsedSysEx =
  | { type: 'seed'; seed: number; rawHex: string }
  | { type: 'delimiter' }
  | { type: 'global'; settings: GlobalSettings }
  | { type: 'track'; trackConfig: TrackConfig }
  | { type: 'rerollSeed'; track: number; seed: number }
  | { type: 'levels'; volumes: number[]; reverbs: number[] }
  | { type: 'reverb'; values: ReverbValues }
  | {
      type: 'version';
      patched: boolean;
      major: number;
      minor: number;
      patch: number;
      versionString: string;
      rawHex: string;
    }
  | { type: 'state'; holdToSave: boolean; savedCount: number }
  | { type: 'savedPattern'; index: number; count: number; part: number; data: Uint8Array }
  | { type: 'patternDeleted'; id: string; ok: boolean }
  | { type: 'patternSaved'; count: number }
  | { type: 'player'; on: boolean }
  | { type: 'sound'; kind: 'values' | 'mods'; track: number; engine: number; start: number; count: number; values: number[] }
  | { type: 'factoryReset'; ok: boolean }
  | { type: 'unknown'; command: number; rawHex: string };

/**
 * Parses an incoming RND Synth SysEx byte array.
 */
export function parseSysExMessage(bytes: Uint8Array): ParsedSysEx | null {
  if (!isValidRndSysEx(bytes)) return null;

  const command = bytes[4];
  const rawHex = bytesToHex(bytes);

  switch (command) {
    case 0x10: {
      // Seed payload: F0 6F 62 78 10 <b0> <b1> <b2> <b3> <b4> F7 (11 bytes)
      if (bytes.length < 11) return null;
      const b0 = bytes[5] & 0x7f;
      const b1 = bytes[6] & 0x7f;
      const b2 = bytes[7] & 0x7f;
      const b3 = bytes[8] & 0x7f;
      const b4 = bytes[9] & 0x0f;

      const seed =
        (b0 | (b1 << 7) | (b2 << 14) | (b3 << 21) | (b4 << 28)) >>> 0;

      return { type: 'seed', seed, rawHex };
    }

    case 0x20: {
      // Delimiter: F0 6F 62 78 20 F7 (6 bytes)
      return { type: 'delimiter' };
    }

    case 0x21: {
      // Global settings: F0 6F 62 78 21 <type> <bpm_l> <bpm_h> <root> <scale> F7 (11 bytes)
      if (bytes.length < 11) return null;
      const patchType = bytes[5] & 0x7f;
      const bpmLow = bytes[6] & 0x7f;
      const bpmHigh = bytes[7] & 0x7f;
      const bpm = (bpmLow | (bpmHigh << 7)) >>> 0;
      const root = bytes[8] & 0x7f;
      const scale = bytes[9] & 0x7f;

      return {
        type: 'global',
        settings: {
          type: Math.min(Math.max(patchType, 0), 2),
          bpm: Math.min(Math.max(bpm, BPM_MIN), BPM_MAX),
          root: Math.min(Math.max(root, 0), 11),
          scale: Math.min(Math.max(scale, 0), 19),
        },
      };
    }

    case 0x22: {
      // Track config: F0 6F 62 78 22 <track> <role> <mode> <name...> 00 F7
      if (bytes.length < 9) return null;
      const track = bytes[5] & 0x7f;
      const role = bytes[6] & 0x7f;
      const mode = bytes[7] & 0x7f;

      // Extract ASCII engine string up to 0x00 or F7
      let engineName = '';
      for (let i = 8; i < bytes.length - 1; i++) {
        if (bytes[i] === 0x00) break;
        engineName += String.fromCharCode(bytes[i]);
      }

      return {
        type: 'track',
        trackConfig: {
          track: Math.min(Math.max(track, 0), 3),
          active: true,
          role: Math.min(Math.max(role, 0), 3),
          mode: Math.min(Math.max(mode, 0), 2),
          engine: engineName.trim() || 'Unknown',
        },
      };
    }

    case 0x23: {
      // Official v1.4 capability reply (to 0x19): F0 6F 62 78 23 01 04 F7
      if (bytes.length !== 8) return null;
      return { type: 'version', patched: false, major: bytes[5], minor: bytes[6], patch: 0, versionString: `v${bytes[5]}.${bytes[6]} (official)`, rawHex };
    }

    case 0x28: {
      // Mixer levels: F0 6F 62 78 28 <volume 1-4> <reverb 1-4> <flags> F7
      if (bytes.length < 15) return null;
      return { type: 'levels', volumes: Array.from(bytes.slice(5, 9)), reverbs: Array.from(bytes.slice(9, 13)) };
    }

    // ---- replies added by our firmware patch (firmware/src/patch.c) ----
    case 0x60: {
      // Version: F0 6F 62 78 60 <major> <minor> <patch> F7
      if (bytes.length !== 9) return null;
      return { type: 'version', patched: true, major: bytes[5], minor: bytes[6], patch: bytes[7], versionString: firmwareName(bytes[7]), rawHex };
    }

    case 0x62: {
      // Reroll seed: F0 6F 62 78 62 <track> <s0> <s1> <s2> <s3> <s4> F7
      if (bytes.length < 12) return null;
      const seed =
        (bytes[6] | (bytes[7] << 7) | (bytes[8] << 14) | (bytes[9] << 21) | ((bytes[10] & 0x0f) << 28)) >>> 0;
      return { type: 'rerollSeed', track: bytes[5] & 0x03, seed };
    }

    case 0x68: {
      // Reverb values as CC 85-90: F0 6F 62 78 68 <6 values> F7
      if (bytes.length !== 12) return null;
      return { type: 'reverb', values: Array.from(bytes.slice(5, 11)) as ReverbValues };
    }

    case 0x69: // State: <types> <reverb mult> <session> <hold to save> <saved patterns>
      if (bytes.length !== 11) return null;
      return { type: 'state', holdToSave: bytes[8] === 1, savedCount: bytes[9] };

    case 0x6a: // Pattern saved with the button, in 3 parts. Without a part: there is no pattern with that number
      if (bytes.length < 8) return null;
      return { type: 'savedPattern', index: bytes[5], count: bytes[6], part: bytes.length > 8 ? bytes[7] : -1, data: bytes.slice(8, -1) };

    case 0x6b:
      if (bytes.length !== 12) return null;
      return { type: 'patternDeleted', id: bytesToHex(bytes.slice(5, 10)), ok: bytes[10] === 1 };

    case 0x6c:
      return { type: 'player', on: bytes[5] === 1 };

    case 0x6d:
    case 0x72: {
      // Synth settings / LFO amounts: <track> <engine> <first> <count> <lo hi>...
      if (bytes.length < 10) return null;
      const values: number[] = [];
      for (let i = 9; i + 2 < bytes.length; i += 2) values.push(bytes[i] | (bytes[i + 1] << 7));
      return { type: 'sound', kind: command === 0x6d ? 'values' : 'mods', track: bytes[5], engine: bytes[6], start: bytes[7], count: bytes[8], values };
    }

    case 0x6e:
      return { type: 'patternSaved', count: bytes[5] };

    case 0x71:
      return { type: 'factoryReset', ok: bytes[5] === 1 };

    case 0x7f: {
      // Version reply of the original JG-RND firmware (based on v1.3)
      if (bytes.length < 10) return null;
      const patch = bytes[7] | (bytes[8] << 7);
      return { type: 'version', patched: false, major: bytes[5], minor: bytes[6], patch, versionString: `v${bytes[5]}.${bytes[6]}-JGpatch-${String(patch).padStart(3, '0')}`, rawHex };
    }

    default:
      return { type: 'unknown', command, rawHex };
  }
}

// ================= OUTGOING MESSAGE ENCODERS =================

/**
 * Builds Seed SysEx message (0x10):
 * F0 6F 62 78 10 <b0> <b1> <b2> <b3> <b4> F7
 */
export function buildSeedSysEx(seed: number): Uint8Array {
  const uSeed = seed >>> 0;
  const b0 = (uSeed >> 0) & 0x7f;
  const b1 = (uSeed >> 7) & 0x7f;
  const b2 = (uSeed >> 14) & 0x7f;
  const b3 = (uSeed >> 21) & 0x7f;
  const b4 = (uSeed >> 28) & 0x0f;

  return new Uint8Array([
    0xf0, 0x6f, 0x62, 0x78, 0x10, b0, b1, b2, b3, b4, 0xf7,
  ]);
}

/**
 * Builds Hardware Random Seed Generation SysEx message (0x10 with no payload bytes):
 * F0 6F 62 78 10 F7
 * Triggers hardware TRNG generator (0x8020b80) on the RND synth to generate a new random seed.
 */
export function buildGenerateSeedSysEx(): Uint8Array {
  return new Uint8Array([0xf0, 0x6f, 0x62, 0x78, 0x10, 0xf7]);
}

/**
 * Builds Hardware Trigger / Patch Dump SysEx message (0x18):
 * F0 6F 62 78 18 F7
 * Requests the synth to dump the currently active patch (0x800cc44) over MIDI.
 */
export function buildTriggerSysEx(): Uint8Array {
  return new Uint8Array([0xf0, 0x6f, 0x62, 0x78, 0x18, 0xf7]);
}

/**
 * Builds Re-randomize Track SysEx message (0x12):
 * F0 6F 62 78 12 <track: 00-03> F7
 */
export function buildRerollTrackSysEx(trackIndex: number): Uint8Array {
  return new Uint8Array([0xf0, 0x6f, 0x62, 0x78, 0x12, trackIndex & 0x03, 0xf7]);
}

/** Every RND message: F0 6F 62 78 <command> <data...> F7 */
const rnd = (...body: number[]) => new Uint8Array([...SYSEX_HEADER, ...body, SYSEX_TERMINATOR]);
const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0) & 0x7f);

// ---- official v1.4 commands ----

/** Clears every lock (type, track count, key, scale, engines), so a seed loads as it was generated. */
export const buildClearLocksSysEx = () => rnd(0x1c);
/** Tempo; the RND limits it to 50-190 and ignores it while it follows an external clock. */
export const buildBpmSysEx = (bpm: number) => rnd(0x1d, Math.round(bpm) & 0x7f, (Math.round(bpm) >> 7) & 0x7f);
/** Selects and locks an engine by name. This also re-randomises its sound, so it is only a fallback. */
export const buildOfficialEngineSysEx = (track: number, engine: string) => rnd(0x1b, track & 3, ...ascii(engine));
/** Asks official v1.4 for its version (reply 0x23). */
export const buildOfficialVersionSysEx = () => rnd(0x19);

// ---- commands added by our firmware patch (firmware/src/patch.c); official firmware ignores them ----

/** Version inquiry (reply 0x60). */
export const buildVersionInquirySysEx = () => rnd(0x40);
/** Rerolls a track from a known seed, giving exactly the same sound again (reply 0x62). */
export const buildSeededRerollSysEx = (track: number, seed: number) =>
  rnd(0x42, track & 3, seed & 0x7f, (seed >>> 7) & 0x7f, (seed >>> 14) & 0x7f, (seed >>> 21) & 0x7f, (seed >>> 28) & 0x0f);
/** Freezes the RND silently, so a seed and its edits load before the first note. Releases itself after ~3 s. */
export const buildLoadHoldSysEx = (hold: boolean) => rnd(0x43, hold ? 1 : 0);
/** Patch types the generator may pick: bit 0 looping, bit 1 drone, bit 2 jingle. Saved in the RND. */
export const buildTypeMaskSysEx = (mask: number) => rnd(0x44, mask & 7);
/** Selects a track's engine without touching the rest of its sound (reply 0x22). */
export const buildDirectEngineSysEx = (track: number, engine: string) => rnd(0x45, track & 3, ...ascii(engine));
/** While on, a new random patch first clears all locks, so edits to one patch never leak into the next. */
export const buildSessionSysEx = (on: boolean) => rnd(0x46, on ? 1 : 0);
/** Master reverb multiplier: 64 = x1, 127 = x2. */
export const buildReverbMultSysEx = (value: number) => rnd(0x47, value & 0x7f);
/** Asks for the current reverb values (reply 0x68). */
export const buildReverbReadSysEx = () => rnd(0x48);

/** Asks for the RND's own settings (reply 0x69). */
export const buildStateSysEx = () => rnd(0x49);
/** Asks for a pattern saved with the button, 0 = oldest (reply 0x6A). */
export const buildReadPatternSysEx = (index: number) => rnd(0x4a, index & 0x7f);
/** Deletes a saved pattern from the RND; the id is the 5 bytes in hex (reply 0x6B). */
export const buildDeletePatternSysEx = (id: string) => rnd(0x4b, ...hexToBytes(id));
/** Synth player on / off: the pattern stops and channel 1 notes play track 1's synth (reply 0x6C). */
export const buildPlayerSysEx = (on: boolean) => rnd(0x4c, on ? 1 : 0);
/** Asks for a synth's settings (reply 0x6D) and LFO amounts (reply 0x72); engine 127 = the track's current one. */
export const buildReadSoundSysEx = (track: number, engine: number) => [rnd(0x4d, track & 3, engine), rnd(0x52, track & 3, engine)];
/** Changes synth settings or LFO amounts from number `start` on. At most 10 values fit in one message. */
export const buildSoundSysEx = (kind: 'values' | 'mods', track: number, engine: number, start: number, values: number[]) =>
  rnd(kind === 'values' ? 0x4e : 0x53, track & 3, engine, start, ...values.flatMap((v) => [v & 0x7f, (v >> 7) & 0x7f]));
/** Synth player: picks the synth. Mode 0 mono, 2 poly; range 0-3 sets how long its envelopes can be. */
export const buildPlayerSynthSysEx = (engine: number, mode: number, range: number) => rnd(0x4f, engine & 7, mode, range);
/** Whether holding the RND's button for 5 seconds saves the pattern. Remembered by the RND. */
export const buildHoldToSaveSysEx = (on: boolean) => rnd(0x50, on ? 1 : 0);
/** Back to factory settings; also erases the patterns saved on the RND (reply 0x71). */
export const buildFactoryResetSysEx = () => rnd(0x51, 0x52, 0x53, 0x54);

/** A pattern saved with the RND's button (struct pattern in firmware/src/patch.c). */
export interface SavedPattern {
  id: string;
  seed: number;
  rerollSeeds: (number | null)[];
  reverb: { [cc: number]: number };
  engines: (number | null)[]; // null = track not used
  masterVolume: number;
  trackVolumes: number[];
  trackReverbs: number[];
  masterReverb: number;
  key: { root: number; octave: number } | null; // null = the seed's own key
  scale: number | null;
  bpm: number;
  mutes: boolean[];
  solos: boolean[];
}

export function parseSavedPattern(parts: Uint8Array[]): SavedPattern | null {
  const d: number[] = [];
  for (const part of parts)
    for (let g = 0; g + 7 < part.length; g += 8) for (let b = 0; b < 7; b++) d.push(part[g + 1 + b] | (((part[g] >> b) & 1) << 7));
  if (d.length !== 56) return null;
  const u32 = (at: number) => (d[at] | (d[at + 1] << 8) | (d[at + 2] << 16) | (d[at + 3] << 24)) >>> 0;
  const four = [0, 1, 2, 3];
  const id = u32(0);
  return {
    id: bytesToHex(four.concat(4).map((i) => (i < 4 ? (id >>> (7 * i)) & 0x7f : id >>> 28))),
    seed: u32(4),
    rerollSeeds: four.map((i) => ((d[24] >> i) & 1 ? u32(8 + 4 * i) : null)),
    reverb: Object.fromEntries([0, 1, 2, 3, 4, 5].filter((i) => (d[25] >> i) & 1).map((i) => [85 + i, d[26 + i]])),
    engines: four.map((i) => (d[32 + i] < 8 ? d[32 + i] : null)),
    masterVolume: d[36],
    trackVolumes: d.slice(37, 41),
    trackReverbs: d.slice(41, 45),
    masterReverb: d[45],
    key: d[46] & 1 ? { root: d[47], octave: 4 + (d[48] - 3) } : null,
    scale: d[46] & 2 ? d[49] : null,
    bpm: d[50] | (d[51] << 8),
    mutes: four.map((i) => !!((d[52] >> i) & 1)),
    solos: four.map((i) => !!((d[53] >> i) & 1)),
  };
}

/** Version inquiry of the original JG-RND firmware (v1.3 based), to recognise it. */
export const buildJgVersionSysEx = () => rnd(0x7e);

/**
 * Builds Track Mute SysEx message (0x16):
 * F0 6F 62 78 16 <track: 00-03> <00=Unmuted|01=Muted> F7
 */
export function buildMuteTrackSysEx(trackIndex: number, muted: boolean): Uint8Array {
  return new Uint8Array([
    0xf0,
    0x6f,
    0x62,
    0x78,
    0x16,
    trackIndex & 0x03,
    muted ? 0x01 : 0x00,
    0xf7,
  ]);
}

/**
 * Builds Track Solo SysEx message (0x17):
 * F0 6F 62 78 17 <track: 00-03> <00=Unsoloed|01=Soloed> F7
 */
export function buildSoloTrackSysEx(trackIndex: number, soloed: boolean): Uint8Array {
  return new Uint8Array([
    0xf0,
    0x6f,
    0x62,
    0x78,
    0x17,
    trackIndex & 0x03,
    soloed ? 0x01 : 0x00,
    0xf7,
  ]);
}
