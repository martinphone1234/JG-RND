/**
 * Default knob positions for a patch on firmware v1.4.
 *
 * Volumes and reverb sends always start at 64 (volume x1, "the seed's own" reverb send). The six reverb
 * controls are drawn from the seed, but only after a varying number of other draws, so they cannot be
 * worked out here: the patched firmware reports them (SysEx 0x48 -> 0x68) once a patch has loaded.
 */
export const DEFAULT_LEVEL = 64;

/** Values of CC 85-90, in that order: pre-delay, tone, diffusion 1, diffusion 2, room size, decay */
export type ReverbValues = [number, number, number, number, number, number];
const NEUTRAL_REVERB: ReverbValues = [0, 64, 64, 64, 64, 83];

export interface ProceduralPatchLevels {
  seed: number;
  reverbKnown: boolean; // false until the RND has reported this patch's reverb values
  predelayCC: number;
  toneCC: number;
  diffusion1CC: number;
  diffusion2CC: number;
  roomSizeCC: number;
  decayCC: number;
  masterVolumeCC: number;
  masterReverbCC: number;
  trackVolumesCC: number[];
  trackReverbsCC: number[];
}

export function makePatchLevels(seed: number, reverb?: ReverbValues): ProceduralPatchLevels {
  const [predelayCC, toneCC, diffusion1CC, diffusion2CC, roomSizeCC, decayCC] = reverb ?? NEUTRAL_REVERB;
  return {
    seed: seed >>> 0,
    reverbKnown: !!reverb,
    predelayCC,
    toneCC,
    diffusion1CC,
    diffusion2CC,
    roomSizeCC,
    decayCC,
    masterVolumeCC: DEFAULT_LEVEL,
    masterReverbCC: DEFAULT_LEVEL,
    trackVolumesCC: Array(4).fill(DEFAULT_LEVEL),
    trackReverbsCC: Array(4).fill(DEFAULT_LEVEL),
  };
}

/** A stored patch's levels: the reverb values the RND reported earlier, if there are any. */
export function patchLevels(patch: { seed: number; proceduralLevels?: ProceduralPatchLevels }): ProceduralPatchLevels {
  return patch.proceduralLevels?.reverbKnown ? patch.proceduralLevels : makePatchLevels(patch.seed);
}
