/**
 * The 8 synths inside the RND. Cyma Forma does not document their settings: these names describe what each one was
 * measured to do in the emulated firmware (loudness, spectrum, envelope times).
 */
import { get, writable } from 'svelte/store';
import { downloadText } from '../download';
import { SYNTH_ENGINES, isSynthSound, type SynthSound } from '../types';

export interface Setting {
  index: number;
  label: string;
  steps?: string[]; // a choice rather than a range
  format?: (position: number) => string; // position 0-1
  poly?: boolean; // only does something with several voices
}
export interface SettingGroup {
  title: string;
  settings: Setting[];
}
interface Synth {
  common: boolean; // has the envelope and velocity settings 0-4
  groups: SettingGroup[];
  targets: (string | null)[]; // LFO targets after the common ones; null = no effect found
}

const s = (index: number, label: string, steps?: string[]): Setting => ({ index, label, ...(steps && { steps }) });
const poly = (index: number, label: string): Setting => ({ index, label, poly: true });
const adsr = (from: number, make = s) => ['ATTACK', 'DECAY', 'SUSTAIN', 'RELEASE'].map((label, i) => make(from + i, label));
const harmonics = Array.from({ length: 15 }, (_, i) => `H${i + 1}`);

const ratios = Array.from({ length: 18 }, (_, i) => String(i + 1));
/** Same pitch, then a growing detune, then a fifth up, then an octave down. */
const osc2Tune = (x: number) => (x < 1 / 3 ? '0' : x < 2 / 3 ? `+${Math.round((x * 3 - 1) * 100)}%` : x < 5 / 6 ? '+7' : '-12');

export const MOD_TARGETS = ['VOLUME', 'PITCH', 'PAN', 'LFO 2 RATE'];

/** In the order of SYNTH_ENGINES. */
export const SYNTHS: Synth[] = [
  {
    common: true,
    groups: [
      { title: 'OSCILLATORS', settings: [s(17, 'SHAPE'), s(18, 'PULSE WIDTH'), { index: 19, label: 'OSC 2 TUNE', format: osc2Tune }, s(20, 'OSC 2 LEVEL')] },
      { title: 'FILTER', settings: [s(9, 'CUTOFF'), s(10, 'RESONANCE'), s(16, 'ENVELOPE'), s(11, 'VELOCITY')] },
      { title: 'FILTER ENVELOPE', settings: adsr(12) },
    ],
    targets: ['CUTOFF', 'SHAPE', 'PULSE WIDTH'],
  },
  {
    common: true,
    groups: [
      { title: 'OPERATORS', settings: [s(9, 'ALGORITHM', ['1', '2', '3']), s(18, 'CARRIER FEEDBACK')] },
      { title: 'MODULATOR 1', settings: [s(10, 'AMOUNT'), s(14, 'RATIO', ratios), s(16, 'FEEDBACK'), s(12, 'VELOCITY'), ...adsr(19)] },
      { title: 'MODULATOR 2', settings: [s(11, 'AMOUNT'), s(15, 'RATIO', ratios), s(17, 'FEEDBACK'), s(13, 'VELOCITY'), ...adsr(23)] },
    ],
    targets: ['MOD 1 AMOUNT', 'MOD 2 AMOUNT', 'MOD 1 FEEDBACK', 'MOD 2 FEEDBACK', 'CARRIER FEEDBACK'],
  },
  {
    common: false,
    groups: [
      { title: 'OSCILLATOR', settings: [s(14, 'WAVEFORM', ['1', '2']), s(16, 'SUB'), s(17, 'DRIVE')] },
      { title: 'FILTER', settings: [s(9, 'CUTOFF'), s(10, 'RESONANCE'), s(15, 'MODE', ['1', '2', '3']), s(11, 'ENVELOPE'), s(13, 'DECAY'), s(12, 'VELOCITY')] },
    ],
    targets: ['CUTOFF'],
  },
  { common: true, groups: [{ title: 'NOISE', settings: [s(9, 'DENSITY'), s(12, 'RESONANCE')] }], targets: [null] },
  {
    common: true,
    groups: [
      { title: 'VOICE', settings: [s(9, 'VOWEL'), s(10, 'TIMBRE'), s(16, 'VOWEL ENVELOPE'), s(17, 'VOWEL VELOCITY')] },
      { title: 'VOWEL ENVELOPE', settings: adsr(12) },
    ],
    targets: ['VOWEL', 'TIMBRE'],
  },
  { common: false, groups: [{ title: 'STRING', settings: [s(9, 'STRUCTURE'), s(10, 'BRIGHTNESS'), s(11, 'DAMPING')] }], targets: ['STRUCTURE', 'BRIGHTNESS', 'DAMPING'] },
  {
    common: true,
    groups: [
      { title: 'OSCILLATORS', settings: [s(12, 'SAWS', ['3', '5', '7']), s(13, 'DETUNE'), s(9, 'SHAPE'), s(10, 'BODY'), s(11, 'LOW CUT')] },
      { title: 'FILTER', settings: [s(14, 'CUTOFF'), s(15, 'RESONANCE'), poly(21, 'ENVELOPE'), poly(16, 'VELOCITY')] },
      { title: 'FILTER ENVELOPE', settings: adsr(17, poly) },
    ],
    targets: ['SHAPE', 'BODY', 'LOW CUT', 'CUTOFF'],
  },
  {
    common: true,
    groups: [
      { title: 'HARMONICS', settings: [s(24, 'COUNT'), ...harmonics.map((label, i) => s(9 + i, label))] },
    ],
    targets: harmonics,
  },
];

export const AMP_GROUP: SettingGroup = { title: 'ENVELOPE', settings: [...adsr(0), s(4, 'VELOCITY')] };
const shapes = ['1', '2', '3', '4', '5'];
export const LFO_SETTINGS = [
  [s(5, 'RATE'), s(6, 'SHAPE', shapes)],
  [s(7, 'RATE'), s(8, 'SHAPE', shapes)],
];

/** Shows a stored value (0-16383). */
export function formatSetting(value: number, setting?: Setting): string {
  const x = value / 16383;
  if (setting?.format) return setting.format(x);
  if (setting?.steps) return setting.steps[Math.round(x * (setting.steps.length - 1))];
  return String(Math.round(x * 100));
}

// ===== Scales, semitones above the root. Same order as SCALES; read from the firmware's own table. =====
export const SCALE_NOTES: number[][] = [
  [0, 2, 4, 5, 7, 9, 11],
  [0, 2, 3, 5, 7, 8, 10],
  [0, 2, 3, 5, 7, 8, 11],
  [0, 3, 5, 6, 7, 10],
  [0, 2, 4, 7, 9],
  [0, 3, 5, 7, 10],
  [0, 2, 3, 5, 7, 9, 10],
  [0, 1, 3, 5, 7, 8, 10],
  [0, 2, 4, 6, 7, 9, 11],
  [0, 2, 4, 5, 7, 9, 10],
  [0, 1, 3, 5, 6, 8, 10],
  [0, 2, 4, 6, 8, 10],
  [0, 1, 4, 5, 7, 8, 11],
  [0, 2, 3, 6, 7, 8, 11],
  [0, 1, 4, 5, 7, 8, 10],
  [0, 2, 3, 7, 8],
  [0, 1, 5, 7, 10],
  [0, 2, 4, 6, 9, 10],
  [0, 2, 3, 5, 6, 8, 9, 11],
  [0, 1, 4, 5, 6, 8, 11],
];

const mod12 = (n: number) => ((n % 12) + 12) % 12;
export const inScale = (note: number, root: number, scale: number) => SCALE_NOTES[scale].includes(mod12(note - root));

/** The nearest note of the scale, the lower one of two that are equally close. */
export function snapToScale(note: number, root: number, scale: number): number {
  for (let d = 0; d < 12; d++) {
    if (inScale(note - d, root, scale)) return note - d;
    if (inScale(note + d, root, scale)) return note + d;
  }
  return note;
}

/** The note `degree` steps above the root in the octave starting at `base` (a C). */
export function scaleNote(base: number, root: number, scale: number, degree: number): number {
  const notes = SCALE_NOTES[scale];
  return base + root + 12 * Math.floor(degree / notes.length) + notes[degree % notes.length];
}

// ===== Presets, kept in this browser =====
export interface Preset {
  id: string;
  name: string;
  sound: SynthSound;
  poly: boolean;
  range: number;
}
const PRESETS_KEY = 'rnd_synth_presets';

/** Presets of a file: only those whose sound has every setting and LFO amount of its synth. */
function readPresets(list: any[]): Preset[] {
  return list.flatMap((p) => {
    if (typeof p?.id !== 'string' || typeof p.name !== 'string' || !p.name.trim() || !isSynthSound(p.sound)) return [];
    const { engine, values, mods } = p.sound as SynthSound;
    const synth = SYNTHS[engine];
    const last = Math.max(...[...synth.groups.flatMap((g) => g.settings), ...LFO_SETTINGS.flat()].map((item) => item.index));
    if (values.length <= last || mods.length < 2 * (MOD_TARGETS.length + synth.targets.length)) return [];
    const name = p.name.trim().slice(0, 60);
    return [{ id: p.id, name, sound: { engine, values, mods, name }, poly: p.poly !== false, range: [0, 1, 3].includes(p.range) ? p.range : 1 }];
  });
}

function loadPresets(): Preset[] {
  try {
    const list = JSON.parse(window.localStorage.getItem(PRESETS_KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string' && isSynthSound(p.sound)) : [];
  } catch {
    return [];
  }
}

const presets = writable<Preset[]>(loadPresets());
export const presetsStore = { subscribe: presets.subscribe };

/** False if the browser refused to store them; the presets then stay as they were. */
export function storePresets(list: Preset[]): boolean {
  try {
    window.localStorage.setItem(PRESETS_KEY, JSON.stringify(list));
    presets.set(list);
    return true;
  } catch {
    return false;
  }
}

export function exportPresets(): void {
  downloadText(JSON.stringify({ type: 'rnd-editor-presets', version: 1, presets: get(presets) }, null, 1), 'rnd_synth_presets', 'json', 'application/json');
}

/** Adds the presets of an exported file; never changes or replaces one that is here. Returns what happened. */
export function importPresets(text: string): string {
  let file: any;
  try {
    file = JSON.parse(text);
  } catch {
    file = null;
  }
  if (file?.type !== 'rnd-editor-presets' || !Array.isArray(file.presets)) return 'This is not a preset file from this editor. Nothing was imported.';
  if (file.version !== 1) return 'This file comes from a newer version of the editor. Nothing was imported.';

  const list = [...get(presets)];
  const content = (p: Preset) => JSON.stringify([p.sound.engine, p.sound.values, p.sound.mods, p.poly, p.range]);
  const baseName = (name: string) => name.replace(/ \(\d{1,2}\)$/, ''); // not the 303 of "Acid (303)"
  const read = readPresets(file.presets);
  let added = 0;
  for (const p of read) {
    const sameSynth = list.filter((q) => q.sound.engine === p.sound.engine);
    // Already here, also if an earlier import had to give it a number
    if (sameSynth.some((q) => content(q) === content(p) && (q.name === p.name || baseName(q.name) === baseName(p.name)))) continue;
    let name = p.name;
    for (let n = 2; sameSynth.some((q) => q.name === name); n++) name = `${baseName(p.name).slice(0, 54)} (${n})`;
    const id = list.some((q) => q.id === p.id) ? crypto.randomUUID() : p.id;
    list.push({ ...p, id, name, sound: { ...p.sound, name } });
    added++;
  }
  if (added > 0 && !storePresets(list)) return 'The browser could not store the presets. Its storage may be full or blocked. Nothing was imported.';

  const count = (n: number) => (n === 1 ? '1 preset' : `${n} presets`);
  const parts = [`${count(added)} imported.`];
  if (read.length > added) parts.push(`${count(read.length - added)} already here.`);
  if (file.presets.length > read.length) parts.push(`${count(file.presets.length - read.length)} could not be read.`);
  return parts.join(' ');
}

export const synthName = (engine: number) => SYNTH_ENGINES[engine];
