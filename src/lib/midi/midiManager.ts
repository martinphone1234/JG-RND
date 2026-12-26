import { get } from 'svelte/store';
import {
  midiStore,
  patchesStore,
  selectedPatchId,
  activeGlobalSettings,
  activeTracks,
  flashRxLed,
  flashTxLed,
  masterVolumeStore,
  masterReverbMultStore,
  trackVolumesStore,
  trackReverbsStore,
  reverbPredelayStore,
  reverbToneStore,
  reverbDiffusion1Store,
  reverbDiffusion2Store,
  reverbDecayStore,
  reverbRoomSizeStore,
  applyProceduralPatchLevels,
  normalizeTracks,
  typesToGenerateMask,
  activePatchBaseline,
  setPatchBaseline,
  clearRerolledTracks,
  rerolledTracksStore,
  setTrackRerollSeed,
  isPatchLoadingStore,
  isSeedDumpPendingStore,
  markActivePatchDirty,
  applyAlteredControls,
  reverbDecayKnobStore,
  connectedFirmware,
  isFirmwareModalOpen,
  activeProceduralLevels,
  applyReportedReverb,
  typesToGenerateStore,
  trackSoundsStore,
  setTrackSound,
  libraryLoadedStore,
  holdToSaveStore,
  rndImportStore,
  playerOnStore,
} from '../stores';
import { getPatchFromDb, savePatchToDb, storePatchVerified } from '../db/database';
import { DEFAULT_LEVEL, makePatchLevels, patchLevels } from './procedural';
import {
  buildBpmSysEx,
  buildClearLocksSysEx,
  buildDirectEngineSysEx,
  buildGenerateSeedSysEx,
  buildJgVersionSysEx,
  buildLoadHoldSysEx,
  buildMuteTrackSysEx,
  buildOfficialEngineSysEx,
  buildOfficialVersionSysEx,
  buildRerollTrackSysEx,
  buildReverbMultSysEx,
  buildReverbReadSysEx,
  buildSeedSysEx,
  buildSeededRerollSysEx,
  buildSessionSysEx,
  buildSoloTrackSysEx,
  buildTriggerSysEx,
  buildTypeMaskSysEx,
  buildVersionInquirySysEx,
  buildDeletePatternSysEx,
  buildFactoryResetSysEx,
  buildHoldToSaveSysEx,
  buildPlayerSynthSysEx,
  buildPlayerSysEx,
  buildReadPatternSysEx,
  buildReadSoundSysEx,
  buildSoundSysEx,
  buildStateSysEx,
  bytesToHex,
  hexToBytes,
  parseSavedPattern,
  parseSysExMessage,
  type ParsedSysEx,
  type SavedPattern,
} from './sysex';
import { MidiTransmissionQueue } from './queue';
import {
  scaleIndexToCC9,
  hasAlteredControls,
  SYNTH_ENGINES,
  getSelectableEngines,
  pickOriginalEngine,
  resolveEngineIndex,
  resolveEngineName,
  getRerollCount,
  getRerollSeed,
  topSortOrders,
  syncFlatFieldsFromAltered,
  LATEST_FIRMWARE_PATCH,
  BPM_MAX,
  BPM_MIN,
  type ConnectedFirmwareInfo,
  type MidiPortInfo,
  type PatchRecord,
  type GlobalSettings,
  type TrackConfig,
  type AlteredControls,
  type SynthSound,
} from '../types';

const TARGET_DEVICE_NAME = 'RND Synth';

export function formatDefaultPatchName(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const year = d.getFullYear();
  const month = pad(d.getMonth() + 1);
  const day = pad(d.getDate());
  const hours = pad(d.getHours());
  const mins = pad(d.getMinutes());
  const secs = pad(d.getSeconds());
  return `Patch ${year}-${month}-${day} ${hours}:${mins}:${secs}`;
}

/** True for a real engine name (not the '—' / '' placeholders used for inactive or unknown tracks). */
function isEngineName(engine: string | number | undefined): engine is string | number {
  return engine !== undefined && engine !== '—' && engine !== '';
}

class MidiManager {
  private midiAccess: MIDIAccess | null = null;
  private queue: MidiTransmissionQueue;
  private currentInputPort: MIDIInput | null = null;
  private currentOutputPort: MIDIOutput | null = null;
  private isResetSeedPending: boolean = false;
  private resetSeedSessionUntil: number = 0;
  private resetSeedTimer: number | null = null;
  private currentLoadingPatchId: string | null = null;
  // Set while a reloaded patch's seed dump is arriving, before any overrides are sent: the 0x22
  // engines in that window are the seed's authentic engines.
  private seedDumpPatchId: string | null = null;
  private incomingSysexResolvers: Array<() => void> = [];
  // Bumped to abandon a firmware check that is still running (new port, disconnect)
  private versionCheckToken = 0;
  // Set once the version inquiries have passed unanswered (firmware older than v1.4)
  private versionCheckExpired: boolean = false;
  private reverbReadTimer: number | null = null;
  // While > now, RND SysEx is the reply to our old-firmware probe (0x18) and must not be ingested
  private stockProbeUntil: number = 0;
  private hasPromptedFirmwareUpdate: boolean = false;
  // Pending questions to the RND: each sees every parsed message until it has its answer
  private listeners = new Set<(msg: ParsedSysEx) => void>();
  private keyboardPort: MIDIInput | null = null;
  private reportedEngines: string[] = []; // each track's engine as last reported by the RND
  private playingSeed: number | null = null; // what the RND last said it plays
  private importing = false;
  private importAgain = false;

  constructor() {
    this.queue = new MidiTransmissionQueue(30); // 30ms rate limit
    this.queue.setSendHandler(this.rawSend.bind(this));
    // The RND's own button goes back to normal v1.4 behaviour (locks are kept) when the editor closes
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', () => {
        if (get(playerOnStore)) this.rawSend(buildPlayerSysEx(false));
        if (this.isPatched()) this.rawSend(buildSessionSysEx(false));
      });
    }
  }

  /** True when the connected RND runs our v1.4 patch, so every editor feature works. */
  private isPatched(): boolean {
    return get(connectedFirmware)?.patched ?? false;
  }

  /** Saving on the RND, the synth player and synth sounds need editor patch 2. */
  public hasPatch2(): boolean {
    const fw = get(connectedFirmware);
    return !!fw?.patched && fw.patch >= 2;
  }

  /** Sends messages and waits until `pick` finds the answer in the RND's replies; null if it does not come in time. */
  private async ask<T>(msgs: Uint8Array[], pick: (msg: ParsedSysEx) => T | undefined, timeoutMs = 600): Promise<T | null> {
    if (!this.currentOutputPort || !this.currentInputPort) return null;
    return new Promise<T | null>((resolve) => {
      const done = (value: T | null) => {
        clearTimeout(timer);
        this.listeners.delete(listen);
        resolve(value);
      };
      const listen = (msg: ParsedSysEx) => {
        const answer = pick(msg);
        if (answer !== undefined) done(answer);
      };
      const timer = window.setTimeout(() => done(null), timeoutMs);
      this.listeners.add(listen);
      msgs.forEach((m) => this.rawSend(m));
    });
  }

  /**
   * v1.4 keeps mute and solo on a track that the next patch does not use, and a solo left there silences the whole
   * patch. Editor patch 2 clears them itself.
   */
  private async clearMutesAndSolos(): Promise<void> {
    if (this.hasPatch2()) return;
    for (let ch = 0; ch < 4; ch++) {
      await this.rawSend(buildMuteTrackSysEx(ch, false));
      await this.rawSend(buildSoloTrackSysEx(ch, false));
    }
  }

  /**
   * Loads a seed exactly as it was generated and asks for the result. Firmware v1.4 keeps locks (key,
   * scale, engines...) from patch to patch, so they are cleared first. Loading also resets all levels,
   * including the master volume, which is put back unless `masterVolume` says otherwise.
   */
  private async sendSeed(seedMsg: Uint8Array, masterVolume: number): Promise<void> {
    await this.rawSend(buildClearLocksSysEx());
    await this.clearMutesAndSolos();
    await this.rawSend(buildReverbMultSysEx(DEFAULT_LEVEL));
    await this.rawSend(seedMsg);
    if (masterVolume !== DEFAULT_LEVEL) await this.sendControlChange(1, 7, masterVolume);
    await this.rawSend(buildTriggerSysEx());
  }

  /** Reads the patch's reverb values from the RND once its dump has arrived (reply handled as 'reverb'). */
  private scheduleReverbRead(): void {
    if (this.reverbReadTimer !== null) clearTimeout(this.reverbReadTimer);
    this.reverbReadTimer = window.setTimeout(() => {
      this.reverbReadTimer = null;
      if (this.isPatched()) this.rawSend(buildReverbReadSysEx());
    }, 120);
  }

  public cancelResetSession(): void {
    this.isResetSeedPending = false;
    this.resetSeedSessionUntil = 0;
    if (this.resetSeedTimer !== null) {
      clearTimeout(this.resetSeedTimer);
      this.resetSeedTimer = null;
    }
  }

  private notifyIncomingSysex(): void {
    if (this.incomingSysexResolvers.length > 0) {
      const resolvers = [...this.incomingSysexResolvers];
      this.incomingSysexResolvers = [];
      for (const res of resolvers) {
        res();
      }
    }
  }

  /**
   * Waits for the RND synth to completely finish its response dump to a patch seed.
   * A dump request (0x18) is answered with a burst: 0x10, 0x20, 0x21, 0x25-0x28 and 0x22 / 0x24 per active track.
   * This function collects incoming messages and waits for an idle period (settleMs, default 65ms)
   * after the last message, with an overall timeout fallback (maxTimeoutMs, default 300ms).
   */
  public async waitForPatchResponse(settleMs: number = 65, maxTimeoutMs: number = 300): Promise<void> {
    return new Promise<void>((resolve) => {
      let resolved = false;
      let idleTimer: number | null = null;
      let hardTimer: number | null = null;

      const finish = () => {
        if (!resolved) {
          resolved = true;
          if (idleTimer !== null) clearTimeout(idleTimer);
          if (hardTimer !== null) clearTimeout(hardTimer);
          this.incomingSysexResolvers = this.incomingSysexResolvers.filter((r) => r !== onMsg);
          resolve();
        }
      };

      const resetIdle = () => {
        if (resolved) return;
        if (idleTimer !== null) clearTimeout(idleTimer);
        idleTimer = window.setTimeout(finish, settleMs);
      };

      const onMsg = () => {
        resetIdle();
      };

      this.incomingSysexResolvers.push(onMsg);

      // Hard timeout safeguard if hardware is offline or does not respond
      hardTimer = window.setTimeout(finish, maxTimeoutMs);
    });
  }

  /**
   * Loads a patch from the librarian:
   * 1. Clears locks, sends the patch SysEx (0x10) to the RND synth and requests a dump (0x18).
   * 2. Waits for RND to send SysEx back (idle 65 ms, 300 ms timeout safeguard).
   * 3. Sequentially sends all saved altered states through the rate-limited transmission queue.
   *
   * Patches with altered controls are loaded under a Load Hold (SysEx 0x43): the RND keeps
   * its sequencer and voices paused and silent from before the seed until the last override has been sent,
   * so the original random patch is never heard and no drone / jingle onset is missed.
   */
  public async loadPatchWithOverrides(patch: PatchRecord): Promise<void> {
    this.cancelResetSession();
    await this.stopPlayer();
    const patchId = patch.id;
    this.currentLoadingPatchId = patchId;
    isPatchLoadingStore.set(true);

    // Snapshot the saved track configurations before sending seed SysEx 0x10,
    // so incoming initial seed telemetry (0x22) cannot clobber saved rerolled engines.
    const savedTracks = patch.tracks ? patch.tracks.map((t) => ({ ...t })) : [];
    const flatEngines = [patch.ch1Engine, patch.ch2Engine, patch.ch3Engine, patch.ch4Engine];

    // Engine to restore on a track: the saved altered engine, or for a rerolled track its saved engine
    const targetEngineFor = (ch: number, rerolled: boolean): string | number | undefined => {
      const altEngine = patch.altered?.engines?.[ch] ?? patch.rndState?.engines[ch] ?? undefined;
      if (altEngine !== undefined) return altEngine;
      if (!rerolled) return undefined;
      return isEngineName(savedTracks[ch]?.engine) ? savedTracks[ch].engine : flatEngines[ch];
    };

    // Clear any pending messages from a previous patch to avoid race conditions
    this.queue.clear();

    const masterVolume = patch.altered?.masterVolume ?? get(masterVolumeStore);
    const needsHold =
      (!!patch.altered && hasAlteredControls(patch.altered)) || !!patch.rndState || masterVolume !== DEFAULT_LEVEL;
    let holdActive = false;

    try {
      // Hold before the seed when overrides follow; otherwise release any hold left by an interrupted load
      await this.rawSend(buildLoadHoldSysEx(needsHold));
      holdActive = needsHold;

      if (patch.sysexHex) {
        const bytes = hexToBytes(patch.sysexHex);
        this.seedDumpPatchId = patchId;
        isSeedDumpPendingStore.set(true);
        this.reportedEngines = [];
        await this.sendSeed(bytes, masterVolume);
      }

      // Wait for RND synth to completely finish generating and dumping patch telemetry
      await this.waitForPatchResponse();
      if (this.seedDumpPatchId === patchId) {
        this.seedDumpPatchId = null;
        isSeedDumpPendingStore.set(false);
      }

      // Guard: Did user select another patch while waiting?
      if (this.currentLoadingPatchId !== patchId) return;

      // The seed's own reverb values, read before any saved reverb edits are applied
      if (this.isPatched()) {
        const reply = this.waitForPatchResponse(5, 200);
        await this.rawSend(buildReverbReadSysEx());
        await reply;
        if (this.currentLoadingPatchId !== patchId) return;
      }

      const alt = patch.rndState ? await this.resolveRndState(patch) : patch.altered;
      if (this.currentLoadingPatchId !== patchId) return;
      if (alt && hasAlteredControls(alt)) {
        // 0. Exact rerolls (Seeded Reroll SysEx 0x42). Replayed first, straight after the seed,
        // so the track regenerates from the same state it was originally rerolled from; engine, volume
        // and reverb alterations below are then layered on top exactly as before.
        for (let ch = 0; ch < 4; ch++) {
          if (this.currentLoadingPatchId !== patchId) return;
          const rerollSeed = getRerollSeed(alt.rerollSeeds?.[ch]);
          if (getRerollCount(alt.rerolls?.[ch]) > 0 && rerollSeed !== undefined) {
            const rerollMsg = buildSeededRerollSysEx(ch, rerollSeed);
            await this.queue.enqueue(rerollMsg, `CH ${ch + 1} Seeded Reroll (0x42) seed=${rerollSeed.toString(16)}`);
          }
        }

        // 1. Tempo BPM
        if (alt.bpm !== undefined) {
          if (this.currentLoadingPatchId !== patchId) return;
          const currentGlobals = get(activeGlobalSettings);
          const updatedGlobals: GlobalSettings = { ...currentGlobals, bpm: alt.bpm };
          activeGlobalSettings.set(updatedGlobals);
          const bpmMsg = buildBpmSysEx(alt.bpm);
          await this.queue.enqueue(bpmMsg, `Altered BPM = ${alt.bpm}`);
        }

        // 2. Musical Scale (CC 9)
        if (alt.scale !== undefined) {
          if (this.currentLoadingPatchId !== patchId) return;
          activeGlobalSettings.update((s) => ({ ...s, scale: alt.scale! }));
          const ccVal = scaleIndexToCC9(alt.scale);
          const scaleMsg = new Uint8Array([0xb0, 9, ccVal & 0x7f]);
          await this.queue.enqueue(scaleMsg, `Altered Scale = ${alt.scale}`);
        }

        // 3. Key Root Note & Octave (Note On / Off)
        if (alt.root !== undefined || alt.octave !== undefined) {
          if (this.currentLoadingPatchId !== patchId) return;
          const root = alt.root ?? get(activeGlobalSettings).root ?? 0;
          const oct = alt.octave ?? get(activeGlobalSettings).octave ?? 4;
          activeGlobalSettings.update((s) => ({
            ...s,
            root: alt.root !== undefined ? alt.root : s.root,
            octave: alt.octave !== undefined ? alt.octave : (s.octave ?? 4),
          }));
          const noteNumber = Math.max(0, Math.min(127, (oct + 1) * 12 + (root % 12)));
          const noteOnMsg = new Uint8Array([0x90, noteNumber & 0x7f, 100]);
          await this.queue.enqueue(noteOnMsg, `Altered Root/Octave Note On`);
          const noteOffMsg = new Uint8Array([0x80, noteNumber & 0x7f, 0]);
          await this.queue.enqueue(noteOffMsg, `Altered Root/Octave Note Off`);
        }

        // 4. Master Reverb Multiplier (the master volume was sent with the seed)
        if (alt.masterReverb !== undefined) {
          if (this.currentLoadingPatchId !== patchId) return;
          await this.queue.enqueue(this.masterReverbMsg(alt.masterReverb), `Altered Master Reverb = ${alt.masterReverb}`);
        }

        // 5. CH 1 - 4 Controls (Volume, Reverb, Mute, Solo)
        for (let ch = 0; ch < 4; ch++) {
          if (this.currentLoadingPatchId !== patchId) return;
          const midiCh = ch + 1; // Channel 2 to 5 (0xb1 to 0xb4)
          const status = 0xb0 | midiCh;

          if (alt.trackVolumes && alt.trackVolumes[ch] !== undefined) {
            const vol = alt.trackVolumes[ch];
            const chVolMsg = new Uint8Array([status, 7, vol & 0x7f]);
            await this.queue.enqueue(chVolMsg, `Altered CH ${ch + 1} Volume = ${vol}`);
          }

          if (alt.trackReverbs && alt.trackReverbs[ch] !== undefined) {
            const rev = alt.trackReverbs[ch];
            const chRevMsg = new Uint8Array([status, 91, rev & 0x7f]);
            await this.queue.enqueue(chRevMsg, `Altered CH ${ch + 1} Reverb = ${rev}`);
          }

          if (alt.mutes && alt.mutes[ch] !== undefined) {
            const muteMsg = buildMuteTrackSysEx(ch, alt.mutes[ch]);
            await this.queue.enqueue(muteMsg, `Altered CH ${ch + 1} Mute = ${alt.mutes[ch]}`);
          }

          if (alt.solos && alt.solos[ch] !== undefined) {
            const soloMsg = buildSoloTrackSysEx(ch, alt.solos[ch]);
            await this.queue.enqueue(soloMsg, `Altered CH ${ch + 1} Solo = ${alt.solos[ch]}`);
          }
        }

        // 6. Track Engines (non-randomizing & clickless on patched firmware)
        for (let ch = 0; ch < 4; ch++) {
          if (this.currentLoadingPatchId !== patchId) return;
          const rCount = getRerollCount(alt.rerolls?.[ch]);
          const targetEngineVal = targetEngineFor(ch, rCount > 0);
          if (isEngineName(targetEngineVal)) {
            const engName = resolveEngineName(targetEngineVal);
            const targetIdx = resolveEngineIndex(engName);
            // Compared with what the RND says it plays: the editor already shows the saved engine
            const curIdx = resolveEngineIndex(this.reportedEngines[ch]);
            if (targetIdx >= 0 && (curIdx !== targetIdx || rCount > 0)) {
              await this.queue.enqueue(this.engineMsg(ch, engName), `CH ${ch + 1} Set Engine to ${engName}`);
            }
          }
        }

        // 7. Own synth settings, which replace the seed's
        if (this.hasPatch2()) {
          for (let ch = 0; ch < 4; ch++) {
            const sound = alt.sounds?.[ch];
            if (!sound) continue;
            for (const msg of this.soundMsgs(ch, sound)) {
              if (this.currentLoadingPatchId !== patchId) return;
              await this.queue.enqueue(msg, `CH ${ch + 1} synth sound`);
            }
          }
        }

        // 8. 6 DSP Reverb controls (CC 85 - 90 on Ch 1)
        if (alt.reverbParams) {
          for (const cc of [85, 86, 87, 88, 89, 90]) {
            if (this.currentLoadingPatchId !== patchId) return;
            if (alt.reverbParams[cc] !== undefined) {
              const val = alt.reverbParams[cc];
              const dspMsg = new Uint8Array([0xb0, cc, val & 0x7f]);
              await this.queue.enqueue(dspMsg, `Altered DSP Reverb CC ${cc} = ${val}`);
            }
          }
        }

        // Every override is queued ahead of this, so the RND applies them all before playback resumes
        if (this.currentLoadingPatchId !== patchId) return;
        await this.queue.enqueue(buildLoadHoldSysEx(false), 'Release Load Hold (0x43)');
        holdActive = false;

        // Wait for all queued messages to finish transmitting to the RND
        await this.queue.waitForDrain();

        // Small grace period to allow final telemetry responses (0x22 / etc) to arrive
        await new Promise((res) => setTimeout(res, 50));

        // Re-apply altered controls so any telemetry received during transmission
        // (such as initial 0x21/0x22 dumps) does not leave UI stores in seed default state
        applyAlteredControls(alt);

        // Ensure rerolled tracks retain their saved engines in activeTracks and patchesStore
        if (alt.rerolls) {
          const rerolledEngines = [0, 1, 2, 3].map((ch) => {
            const eng = getRerollCount(alt.rerolls?.[ch]) > 0 ? targetEngineFor(ch, true) : undefined;
            return isEngineName(eng) ? resolveEngineName(eng) : undefined;
          });
          const withRerolledEngines = (trks?: TrackConfig[]) =>
            normalizeTracks(trks).map((t, ch) => (rerolledEngines[ch] ? { ...t, engine: rerolledEngines[ch]! } : t));

          activeTracks.update(withRerolledEngines);
          patchesStore.update((list) =>
            list.map((p) => (p.id === patchId ? { ...p, tracks: withRerolledEngines(p.tracks) } : p))
          );
        }
      }
    } catch {
      // Cancelled by a newer load (queue cleared) or the RND went away mid-load
    } finally {
      // A newer load manages the hold itself; only release if this load still owns it
      if (holdActive && this.currentLoadingPatchId === patchId) {
        this.rawSend(buildLoadHoldSysEx(false)).catch(() => {});
      }
      if (this.seedDumpPatchId === patchId) {
        this.seedDumpPatchId = null;
        isSeedDumpPendingStore.set(false);
      }
      if (this.currentLoadingPatchId === patchId) {
        isPatchLoadingStore.set(false);
        this.currentLoadingPatchId = null;
      }
    }
  }

  /**
   * Initializes Web MIDI with SysEx permission.
   */
  public async initMidi(): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.requestMIDIAccess) {
      midiStore.update((s) => ({
        ...s,
        isSupported: false,
        statusText: 'Web MIDI API not supported in this browser',
      }));
      return;
    }

    try {
      this.midiAccess = await navigator.requestMIDIAccess({ sysex: true });
      this.midiAccess.onstatechange = () => this.updatePortLists();

      midiStore.update((s) => ({
        ...s,
        isSupported: true,
        isSysexAllowed: true,
        statusText: 'MIDI Ready',
      }));

      this.updatePortLists();
    } catch (err: any) {
      console.warn('Web MIDI SysEx request failed:', err);
      midiStore.update((s) => ({
        ...s,
        isSupported: true,
        isSysexAllowed: false,
        statusText: 'SysEx permission denied or unavailable',
      }));
    }
  }

  /**
   * RESCAN: re-reads the port lists, or retries the Web MIDI permission request if it was denied.
   */
  public rescanPorts(): void {
    if (this.midiAccess) {
      this.updatePortLists();
    } else {
      this.initMidi();
    }
  }

  /**
   * Updates list of available input and output ports and auto-connects to RND Synth.
   */
  public updatePortLists(): void {
    if (!this.midiAccess) return;

    const inputs: MidiPortInfo[] = [];
    const outputs: MidiPortInfo[] = [];

    this.midiAccess.inputs.forEach((port) => {
      inputs.push({
        id: port.id,
        name: port.name ?? 'Unnamed Input',
        manufacturer: port.manufacturer ?? undefined,
        state: port.state,
      });
    });

    this.midiAccess.outputs.forEach((port) => {
      outputs.push({
        id: port.id,
        name: port.name ?? 'Unnamed Output',
        manufacturer: port.manufacturer ?? undefined,
        state: port.state,
      });
    });

    const currentState = get(midiStore);
    let selectedInputId = currentState.selectedInputId;
    let selectedOutputId = currentState.selectedOutputId;

    // Reset to (None) when the selected port has vanished or is no longer connected (e.g. the RND was unplugged)
    if (selectedInputId && !inputs.some((p) => p.id === selectedInputId && p.state === 'connected')) {
      selectedInputId = '';
    }
    if (selectedOutputId && !outputs.some((p) => p.id === selectedOutputId && p.state === 'connected')) {
      selectedOutputId = '';
    }

    // Auto-discovery: automatically search for a connected "RND Synth MIDI"
    const autoInput = inputs.find(
      (p) => p.state === 'connected' && p.name.toLowerCase().includes(TARGET_DEVICE_NAME.toLowerCase())
    );
    if (autoInput && !selectedInputId) {
      selectedInputId = autoInput.id;
    }

    const autoOutput = outputs.find(
      (p) => p.state === 'connected' && p.name.toLowerCase().includes(TARGET_DEVICE_NAME.toLowerCase())
    );
    if (autoOutput && !selectedOutputId) {
      selectedOutputId = autoOutput.id;
    }

    midiStore.update((s) => ({
      ...s,
      inputPorts: inputs,
      outputPorts: outputs,
      selectedInputId,
      selectedOutputId,
      statusText: selectedInputId && selectedOutputId ? 'Connected' : 'Select Ports',
    }));

    // An empty id releases the stale port handle and clears firmware info via handleDisconnect()
    this.selectInput(selectedInputId);
    this.selectOutput(selectedOutputId);
  }

  /**
   * Sets the active MIDI input port.
   */
  public selectInput(portId: string): void {
    if (this.currentInputPort) {
      this.currentInputPort.onmidimessage = null;
      this.currentInputPort.onstatechange = null;
    }

    midiStore.update((s) => ({ ...s, selectedInputId: portId }));
    if (!this.midiAccess) return;

    const input = this.midiAccess.inputs.get(portId);
    if (input) {
      this.currentInputPort = input;
      this.currentInputPort.onstatechange = (e: Event) => {
        if ((e as MIDIConnectionEvent)?.port?.state === 'disconnected') {
          this.handleDisconnect();
        }
      };
      this.currentInputPort.onmidimessage = (event: MIDIMessageEvent) => {
        if (event.data) {
          this.handleIncomingBytes(new Uint8Array(event.data));
        }
      };
      this.checkAndQueryFirmware();
    } else {
      this.currentInputPort = null;
      this.handleDisconnect();
    }
  }

  /**
   * Sets the active MIDI output port.
   */
  public selectOutput(portId: string): void {
    if (this.currentOutputPort) {
      this.currentOutputPort.onstatechange = null;
    }

    midiStore.update((s) => ({ ...s, selectedOutputId: portId }));
    if (!this.midiAccess) return;

    const output = this.midiAccess.outputs.get(portId);
    if (output) {
      this.currentOutputPort = output;
      this.currentOutputPort.onstatechange = (e: Event) => {
        if ((e as MIDIConnectionEvent)?.port?.state === 'disconnected') {
          this.handleDisconnect();
        }
      };
      this.checkAndQueryFirmware();
    } else {
      this.currentOutputPort = null;
      this.handleDisconnect();
    }
  }

  public handleDisconnect(): void {
    holdToSaveStore.set(null);
    playerOnStore.set(false);
    this.playingSeed = null;
    this.versionCheckToken++;
    this.hasPromptedFirmwareUpdate = false;
    this.versionCheckExpired = false;
    this.stockProbeUntil = 0;
    connectedFirmware.set(null);
  }

  /** Records the connected firmware and, once per connection, offers the patcher if it is not ours. */
  private setFirmware(info: Pick<ConnectedFirmwareInfo, 'patched' | 'major' | 'minor' | 'patch' | 'versionString'>): void {
    const isUpToDate = info.patched && info.patch === LATEST_FIRMWARE_PATCH;
    connectedFirmware.set({ ...info, detected: true, isUpToDate, needsUpdate: !isUpToDate });
    if (!isUpToDate && !this.hasPromptedFirmwareUpdate) {
      this.hasPromptedFirmwareUpdate = true;
      isFirmwareModalOpen.set(true);
    }
  }

  /** An RND that answers dumps but no version inquiry: official firmware from before v1.4. */
  private markOldFirmware(): void {
    this.setFirmware({ patched: false, major: 1, minor: 3, patch: 0, versionString: 'v1.3 or older (official)' });
  }

  /**
   * Finds out which firmware is connected by asking in turn: our patch (0x40), the original JG-RND
   * firmware (0x7E), official v1.4 (0x19). Each ignores the questions meant for the ones before it.
   */
  public async checkAndQueryFirmware(): Promise<void> {
    if (!this.currentInputPort || !this.currentOutputPort) return;
    const token = ++this.versionCheckToken;
    const answered = async (ms: number) => {
      await new Promise((res) => setTimeout(res, ms));
      return token !== this.versionCheckToken || !!get(connectedFirmware);
    };
    this.versionCheckExpired = false;

    if (await answered(200)) return;
    for (const inquiry of [
      buildVersionInquirySysEx(),
      buildVersionInquirySysEx(), // asked twice: the RND may still be starting up
      buildJgVersionSysEx(),
      buildOfficialVersionSysEx(),
    ]) {
      await this.rawSend(inquiry);
      if (await answered(600)) return;
    }

    // Nothing answered. Older official firmware still answers a dump request, so probe with that.
    this.versionCheckExpired = true;
    const names = `${this.currentInputPort?.name} ${this.currentOutputPort?.name}`.toLowerCase();
    if (names.includes('rnd')) {
      this.markOldFirmware();
      return;
    }
    this.stockProbeUntil = Date.now() + 1000;
    await this.rawSend(buildTriggerSysEx());
  }

  /** Master reverb control: a true multiplier on our firmware, the plain master reverb CC on official. */
  private masterReverbMsg(value: number): Uint8Array {
    return this.isPatched() ? buildReverbMultSysEx(value) : new Uint8Array([0xb0, 91, value & 0x7f]);
  }

  /** Engine select. Official firmware can only do this by also re-randomising the track's sound. */
  private engineMsg(track: number, engine: string): Uint8Array {
    return this.isPatched() ? buildDirectEngineSysEx(track, engine) : buildOfficialEngineSysEx(track, engine);
  }

  /**
   * Low-level send (also the rate-limited queue's send handler). Silently does nothing while no
   * output port is selected; a port that fails mid-send (e.g. unplugged) is logged, never thrown.
   */
  private async rawSend(data: Uint8Array): Promise<void> {
    if (!this.currentOutputPort) return;
    flashTxLed();
    try {
      this.currentOutputPort.send(data);
    } catch (err) {
      console.error('[MIDI] Send failed:', err);
    }
  }

  /**
   * Handles incoming byte sequences from the RND.
   */
  public handleIncomingBytes(bytes: Uint8Array): void {
    flashRxLed();
    const parsed = parseSysExMessage(bytes);
    if (!parsed) return;
    // Only RND messages count: MIDI clock arriving in between must not look like more of a dump
    this.notifyIncomingSysex();
    [...this.listeners].forEach((listen) => listen(parsed));

    // RND SysEx, but no version reply within the inquiry window: firmware older than v1.4.
    // This also catches a dump triggered later from the RND's own button.
    if (parsed.type !== 'version' && this.versionCheckExpired && !get(connectedFirmware)) {
      this.markOldFirmware();
    }
    // Swallow the reply to our own 0x18 probe so it is not ingested into the Librarian
    if (parsed.type !== 'version' && Date.now() < this.stockProbeUntil) return;

    switch (parsed.type) {
      case 'delimiter': {
        // 0x20: Frame delimiter emitted by hardware before globals (0x21) and active tracks (0x22).
        // The hardware emits 0x22 ONLY for active tracks, so the dump that follows is the single
        // source of truth for which channels are active. Reset the activity flags (keeping each
        // track's engine/role/etc.) for BOTH a newly generated patch and a librarian reload;
        // otherwise stale or defaulted `active: true` flags survive and all 4 channels show active.
        activeTracks.update((list) =>
          normalizeTracks(list).map((t) => ({ ...t, active: false }))
        );
        const activeId = get(selectedPatchId);
        if (activeId) {
          patchesStore.update((list) =>
            list.map((p) => {
              if (p.id !== activeId) return p;
              const tracks = normalizeTracks(p.tracks).map((t) => ({
                ...t,
                active: false,
              }));
              return { ...p, tracks };
            })
          );
        }
        // Only a newly generated patch (not a reload) discards the baseline.
        if (!this.currentLoadingPatchId) {
          activePatchBaseline.set(null);
        }
        break;
      }

      case 'seed': {
        // 0x10: Primary patch payload
        this.playingSeed = parsed.seed;
        const isLoadingSeed = get(isPatchLoadingStore) || this.currentLoadingPatchId !== null;
        if (!isLoadingSeed) {
          clearRerolledTracks();
        }

        const wasResetPending = this.isResetSeedPending;
        const isResetSession = wasResetPending || Date.now() < this.resetSeedSessionUntil;

        // If GET + RESET SEED was clicked, immediately re-send the retrieved seed to the RND
        if (this.isResetSeedPending) {
          this.isResetSeedPending = false;
          if (this.resetSeedTimer !== null) {
            clearTimeout(this.resetSeedTimer);
            this.resetSeedTimer = null;
          }
          const seedToResend = parsed.seed;
          setTimeout(() => this.sendSeed(buildSeedSysEx(seedToResend), DEFAULT_LEVEL), 80);
        }

        const currentPatches = get(patchesStore);
        const cleanIncomingHex = parsed.rawHex.replace(/[\s,]/g, '').toUpperCase();

        // Check if exactly the same seed SysEx already exists in the librarian
        // (a pattern saved on the RND can have the same seed as another entry, so the one in use goes first)
        const inUse = this.currentLoadingPatchId ?? get(selectedPatchId);
        const existing =
          currentPatches.find((p) => p.id === inUse && p.seed === parsed.seed) ??
          currentPatches.find(
            (p) =>
              p.sysexHex.replace(/[\s,]/g, '').toUpperCase() === cleanIncomingHex ||
              p.seed === parsed.seed
          );

        // Default levels; the RND's real ones follow in this dump (0x28) and the reverb read-out (0x68)
        const procedural = existing ? patchLevels(existing) : makePatchLevels(parsed.seed);
        if (!isLoadingSeed) {
          if (get(masterReverbMultStore) !== DEFAULT_LEVEL) this.rawSend(buildReverbMultSysEx(DEFAULT_LEVEL));
          // A new patch from the RND's own button resets its master volume too, which no dump reports:
          // put the volume shown in the editor back
          const masterVolume = get(masterVolumeStore);
          if (!isResetSession && masterVolume !== DEFAULT_LEVEL) this.sendControlChange(1, 7, masterVolume);
        }
        applyProceduralPatchLevels(procedural);
        if (!isLoadingSeed) this.scheduleReverbRead();

        if (existing) {
          // Exactly the same seed sysex received: select it where it already is, do NOT duplicate it!
          selectedPatchId.set(existing.id);

          if (isResetSession) {
            // User requested GET + RESET SEED: reset all BLUE controls to their randomised procedural state!
            // CRUCIAL: Do NOT call applyAlteredControls(existing.altered)!
            this.resetPatchRecordToRandomizedBaseline(existing, parsed.seed, procedural);
          } else {
            setPatchBaseline(existing);
            const g = existing.globalSettings || { bpm: 120, root: 0, octave: 4, scale: 0, type: 0 };
            activeGlobalSettings.set({ octave: 4, ...g });
            const trks = existing.tracks && existing.tracks.length > 0 ? existing.tracks : [
              { track: 0, active: true, role: 0, mode: 0, engine: 'FM', muted: false, soloed: false },
              { track: 1, active: true, role: 1, mode: 0, engine: 'Acid (303)', muted: false, soloed: false },
              { track: 2, active: true, role: 2, mode: 1, engine: 'Harmonic', muted: false, soloed: false },
              { track: 3, active: true, role: 3, mode: 0, engine: 'Noise', muted: false, soloed: false },
            ];
            activeTracks.set(normalizeTracks(trks));
            if (existing.altered) {
              applyAlteredControls(existing.altered);
            }
          }
          break;
        }

        // New unique seed: append as a new row to the librarian, default name, auto-select
        const currentGlobals = get(activeGlobalSettings);
        const initialTracks = normalizeTracks([]); // All 4 tracks start inactive until 0x22 lines arrive

        const newPatch: PatchRecord = {
          id: crypto.randomUUID(),
          name: formatDefaultPatchName(),
          sysexHex: parsed.rawHex,
          seed: parsed.seed,
          createdAt: Date.now(),
          sortOrder: topSortOrders(get(patchesStore))[0],
          isSaved: false,
          globalSettings: { ...currentGlobals },
          tracks: initialTracks,
          proceduralLevels: procedural,
        };

        patchesStore.update((list) => [newPatch, ...list]);
        selectedPatchId.set(newPatch.id);
        activeTracks.set(initialTracks);
        activePatchBaseline.set(null);
        if (isResetSession) {
          this.resetPatchRecordToRandomizedBaseline(newPatch, parsed.seed, procedural);
        }
        break;
      }

      case 'global': {
        // 0x21: Global patch settings
        const activeId = get(selectedPatchId);
        const currentPatches = get(patchesStore);
        const activePatch = activeId ? currentPatches.find((p) => p.id === activeId) : null;
        const alt = activePatch?.altered;

        const isResetSession = this.isResetSeedPending || Date.now() < this.resetSeedSessionUntil;

        // Hardware factory baseline for this seed:
        const generatedBaseline: GlobalSettings = {
          type: parsed.settings.type,
          bpm: parsed.settings.bpm,
          root: parsed.settings.root,
          octave: 4,
          scale: parsed.settings.scale,
        };

        // Determine baseline: preserve existing originalGlobalSettings if present, otherwise set from hardware
        const baseSettings: GlobalSettings = isResetSession
          ? generatedBaseline
          : (activePatch?.originalGlobalSettings || generatedBaseline);

        const isLoading = get(isPatchLoadingStore);

        // Update activePatchBaseline so comparison with activeGlobalSettings correctly identifies edits
        activePatchBaseline.update((curr) => {
          if (!curr || curr.patchId !== activeId) {
            return {
              patchId: activeId,
              bpm: baseSettings.bpm,
              root: baseSettings.root,
              octave: baseSettings.octave ?? 4,
              scale: baseSettings.scale,
              enginePerTrack: ['', '', '', ''],
            };
          }
          // If we are actively loading a patch or already have altered controls for this patch,
          // do NOT let override confirmation telemetry from the synth overwrite a TRUSTED baseline.
          // A provisional baseline (guessed from stored data before any hardware dump) is always
          // replaced here by the real seed defaults, so default controls never show as edited.
          if (!isResetSession && !curr.provisional && (isLoading || activePatch?.altered)) {
            return curr;
          }
          return {
            ...curr,
            bpm: baseSettings.bpm,
            root: baseSettings.root,
            octave: baseSettings.octave ?? 4,
            scale: baseSettings.scale,
            provisional: false,
          };
        });

        // Determine active settings: in a reset session, use pure generated telemetry!
        // While reloading a library patch, any control the user did NOT edit must show the trusted
        // seed default (baseSettings) rather than raw hardware telemetry, which may be latched to a
        // previous patch's key/scale and would otherwise be flagged as an edit.
        const unedited: GlobalSettings = isLoading ? baseSettings : parsed.settings;
        const newActiveGlobals: GlobalSettings = isResetSession ? {
          type: parsed.settings.type,
          bpm: parsed.settings.bpm,
          root: parsed.settings.root,
          octave: 4,
          scale: parsed.settings.scale,
        } : {
          type: parsed.settings.type,
          bpm: alt?.bpm !== undefined ? alt.bpm : unedited.bpm,
          root: alt?.root !== undefined ? alt.root : unedited.root,
          octave: alt?.octave !== undefined ? alt.octave : (activePatch?.globalSettings?.octave ?? 4),
          scale: alt?.scale !== undefined ? alt.scale : unedited.scale,
        };

        activeGlobalSettings.set(newActiveGlobals);

        if (activeId) {
          patchesStore.update((list) =>
            list.map((p) => {
              if (p.id !== activeId) return p;
              return {
                ...p,
                altered: isResetSession ? undefined : p.altered,
                isSaved: isResetSession ? false : p.isSaved,
                originalGlobalSettings: isResetSession ? baseSettings : (p.originalGlobalSettings || baseSettings),
                globalSettings: newActiveGlobals,
              };
            })
          );
        }
        break;
      }

      case 'track': {
        // 0x22: Track configuration for an active track
        const tConfig = parsed.trackConfig;
        this.reportedEngines[tConfig.track] = tConfig.engine;
        const activeId = get(selectedPatchId);
        const isResetSession = this.isResetSeedPending || Date.now() < this.resetSeedSessionUntil;
        const isLoadingTrack = get(isPatchLoadingStore) || this.currentLoadingPatchId !== null;
        const isRerolled = getRerollCount(get(rerolledTracksStore)[tConfig.track]) > 0;
        // A reloaded patch's seed dump reports the seed's own engines, so it corrects any stale
        // stored baseline. Only a saved engine alteration or a reroll keeps the stored engine.
        const isSeedDump = activeId !== null && this.seedDumpPatchId === activeId;
        const hasAlteredEngine =
          get(patchesStore).find((p) => p.id === activeId)?.altered?.engines?.[tConfig.track] !== undefined;
        const keepStoredEngine = (stored: string | undefined) => {
          if (!isLoadingTrack || !stored || stored === '—' || stored === '') return false;
          if (isSeedDump) return isRerolled || hasAlteredEngine;
          return isRerolled || stored !== tConfig.engine;
        };

        activeTracks.update((list) => {
          const updated = normalizeTracks(list);
          const existing = updated[tConfig.track];
          const originalEngine =
            isResetSession || isSeedDump || !existing?.originalEngine || existing.originalEngine === '—'
              ? tConfig.engine
              : existing.originalEngine;
          const engine = keepStoredEngine(existing?.engine) ? existing.engine : tConfig.engine;
          updated[tConfig.track] = {
            ...existing,
            ...tConfig,
            engine,
            originalEngine,
            active: true,
          };
          return updated;
        });

        if (activeId) {
          patchesStore.update((list) =>
            list.map((p) => {
              if (p.id !== activeId) return p;
              const tracks = normalizeTracks(p.tracks);
              const origTracks = p.originalTracks ? [...p.originalTracks] : normalizeTracks([]);
              if (
                isResetSession ||
                isSeedDump ||
                !origTracks[tConfig.track] ||
                origTracks[tConfig.track].engine === '—' ||
                !origTracks[tConfig.track].active
              ) {
                origTracks[tConfig.track] = {
                  ...tracks[tConfig.track],
                  ...tConfig,
                  originalEngine: tConfig.engine,
                  active: true,
                };
              }
              const trackOrigEngine =
                origTracks[tConfig.track]?.originalEngine ||
                origTracks[tConfig.track]?.engine ||
                tConfig.engine;

              const curTrk = tracks[tConfig.track];
              const engine = keepStoredEngine(curTrk?.engine) ? curTrk.engine : tConfig.engine;

              tracks[tConfig.track] = {
                ...tracks[tConfig.track],
                ...tConfig,
                engine,
                originalEngine: trackOrigEngine,
                active: true,
              };
              return { ...p, tracks, originalTracks: origTracks };
            })
          );
        }

        // If a reset seed session is active (brand new seed generated or reset seed requested),
        // populate the baseline with the true seed engines from the hardware.
        // A reloaded patch's seed dump also sets them (it is the seed's own engine, before overrides).
        // Otherwise, DO NOT overwrite baseline engines on standard patch loading or button clicks!
        if (isResetSession || isSeedDump || !isEngineName(get(activePatchBaseline)?.enginePerTrack?.[tConfig.track])) {
          activePatchBaseline.update((curr) => {
            if (!curr || curr.patchId !== activeId) return curr;
            const engines = [...curr.enginePerTrack];
            engines[tConfig.track] = tConfig.engine;
            return { ...curr, enginePerTrack: engines };
          });
        }

        // Trigger dirty/altered check now that activeTracks has updated with confirmed hardware telemetry,
        // but suppress during patch loading so saved status is not clobbered.
        if (!isLoadingTrack) {
          markActivePatchDirty();
        }
        break;
      }

      case 'levels': {
        // 0x28: mixer levels as they really are in the RND. While loading, the saved patch's levels are
        // being applied instead.
        const isLoading = get(isPatchLoadingStore) || this.currentLoadingPatchId !== null;
        if (isLoading || this.isResetSeedPending || Date.now() < this.resetSeedSessionUntil) break;
        if (get(playerOnStore)) break; // the synth player's level, not the paused pattern's
        // Right after connecting, the RND may still play something other than the selected patch
        if (get(patchesStore).find((p) => p.id === get(selectedPatchId))?.seed !== this.playingSeed) break;
        trackVolumesStore.set(parsed.volumes);
        trackReverbsStore.set(parsed.reverbs);
        markActivePatchDirty();
        break;
      }

      case 'reverb': {
        // 0x68: the seed's reverb values
        const active = get(patchesStore).find((p) => p.id === get(selectedPatchId));
        if (!active || get(activeProceduralLevels)?.seed !== active.seed) break;
        applyReportedReverb(parsed.values, active.altered);
        break;
      }

      case 'rerollSeed': {
        // 0x62: seed of a reroll the RND just performed (0x12) or replayed (0x42).
        setTrackRerollSeed(parsed.track, parsed.seed);
        const isLoadingReroll = get(isPatchLoadingStore) || this.currentLoadingPatchId !== null;
        if (!isLoadingReroll) {
          setTrackSound(parsed.track, null); // the reroll replaced it
          markActivePatchDirty();
        }
        break;
      }

      case 'version': {
        this.stockProbeUntil = 0;
        if (get(connectedFirmware)?.patched && !parsed.patched) break;
        this.setFirmware(parsed);
        if (parsed.patched) {
          this.rawSend(buildSessionSysEx(true));
          this.setTypesToGenerate(get(typesToGenerateMask));
          this.rawSend(buildReverbMultSysEx(get(masterReverbMultStore)));
        }
        if (this.hasPatch2()) {
          this.rawSend(buildPlayerSysEx(false)); // in case an earlier editor was cut off in the synth player
          this.rawSend(buildStateSysEx());
        }
        break;
      }

      case 'state': {
        holdToSaveStore.set(parsed.holdToSave);
        if (parsed.savedCount > 0) this.importSavedPatterns();
        break;
      }

      case 'patternSaved': {
        this.importSavedPatterns();
        break;
      }

      case 'player': {
        if (!parsed.on) playerOnStore.set(false); // e.g. the RND's button started a pattern
        break;
      }

      default:
        break;
    }
  }

  // ================= OUTGOING COMMANDS =================

  /**
   * Hardware Trigger Button:
   * 1. Sends Seed Generation SysEx (0x10 empty: F0 6F 62 78 10 F7) to trigger TRNG patch generation on the RND.
   * 2. Small 30ms delay for synth engine initialization.
   * 3. Sends Trigger / Dump SysEx (0x18: F0 6F 62 78 18 F7) to request the synth to dump the new patch over MIDI.
   */
  public async triggerHardware(): Promise<void> {
    await this.stopPlayer();
    // Always re-assert TYPES TO GENERATE before triggering seed generation
    const mask = get(typesToGenerateMask);
    if (this.isPatched()) {
      await this.setTypesToGenerate(mask);
    } else {
      // Official firmware keeps locks, and can only be limited to one type (CC 14; 0 = any)
      await this.rawSend(buildClearLocksSysEx());
      await this.sendControlChange(1, 14, { 1: 1, 2: 2, 4: 3 }[mask] ?? 0);
    }

    await this.clearMutesAndSolos();
    const genMsg = buildGenerateSeedSysEx();
    await this.rawSend(genMsg);
    // Generating over SysEx resets the levels; keep the user's master volume
    const masterVolume = get(masterVolumeStore);
    if (masterVolume !== DEFAULT_LEVEL) await this.sendControlChange(1, 7, masterVolume);

    await new Promise((resolve) => setTimeout(resolve, 30));

    const dumpMsg = buildTriggerSysEx();
    await this.rawSend(dumpMsg);
  }

  /**
   * Resets all BLUE / modified controls to their pristine randomized seed state.
   * Restores:
   *  - Mixer levels, master volume and master reverb to 64
   *  - Reverb controls to the seed's own values
   * Resets active patch controls back to their pristine randomised seed states without saving the patch.
   * This allows the user to audition the randomised seed state, while preserving the saved patch
   * and its altered control settings in the library so that the user can re-click it to restore them.
   */
  public resetPatchRecordToRandomizedBaseline(
    patch?: PatchRecord,
    seed?: number,
    proceduralLevels?: import('./procedural').ProceduralPatchLevels
  ): void {
    const targetPatch = patch || get(patchesStore).find((p) => p.id === get(selectedPatchId));
    const targetSeed = seed ?? targetPatch?.seed ?? get(activePatchBaseline)?.seed ?? 0;
    const procedural =
      proceduralLevels || (targetPatch?.seed === targetSeed ? patchLevels(targetPatch) : makePatchLevels(targetSeed));

    // 1. Reset procedural levels (volumes and sends to 64, the 6 reverb knobs to the seed's values)
    applyProceduralPatchLevels(procedural);
    masterVolumeStore.set(DEFAULT_LEVEL);
    reverbDecayKnobStore.set(procedural.decayCC);

    // 2. Clear reroll glows
    clearRerolledTracks();

    // 3. Reset Global Settings in the editor to randomized original values
    const base = get(activePatchBaseline);
    const origG = targetPatch?.originalGlobalSettings || {
      type: targetPatch?.globalSettings?.type ?? 0,
      bpm: base?.bpm ?? targetPatch?.globalSettings?.bpm ?? 120,
      root: base?.root ?? targetPatch?.globalSettings?.root ?? 0,
      octave: base?.octave ?? targetPatch?.globalSettings?.octave ?? 4,
      scale: base?.scale ?? targetPatch?.globalSettings?.scale ?? 0,
    };

    const cleanG: GlobalSettings = {
      type: origG.type ?? 0,
      bpm: origG.bpm ?? 120,
      root: origG.root ?? 0,
      octave: origG.octave ?? 4,
      scale: origG.scale ?? 0,
    };
    activeGlobalSettings.set(cleanG);

    // 4. Reset Track Configurations in the editor (original engines, unmuted, unsoloed)
    const rawOrigTracks = targetPatch?.originalTracks && targetPatch.originalTracks.length > 0
      ? targetPatch.originalTracks
      : (targetPatch?.tracks && targetPatch.tracks.length > 0 ? targetPatch.tracks : get(activeTracks));
    const cleanTracks = normalizeTracks(rawOrigTracks).map((t, idx) => {
      const origEngine = targetPatch?.originalTracks?.[idx]?.originalEngine
        || targetPatch?.originalTracks?.[idx]?.engine
        || base?.enginePerTrack?.[idx]
        || t.originalEngine
        || t.engine;
      return {
        ...t,
        engine: origEngine && origEngine !== '—' && origEngine !== '' ? origEngine : t.engine,
        originalEngine: origEngine && origEngine !== '—' && origEngine !== '' ? origEngine : t.engine,
        muted: false,
        soloed: false,
      };
    });
    activeTracks.set(cleanTracks);

    // 5. Update activePatchBaseline so that all controls on screen return to non-blue state
    activePatchBaseline.set({
      patchId: targetPatch?.id ?? null,
      seed: targetSeed,
      bpm: cleanG.bpm,
      root: cleanG.root,
      octave: cleanG.octave ?? 4,
      scale: cleanG.scale,
      enginePerTrack: cleanTracks.map((t) => t.engine),
    });

    // 6. Mark active patch in patchesStore as unsaved (isSaved: false) and clear altered controls
    // so that the save button enters the red flashing mode.
    // When the user clicks the SAVE button in the library row, the patch is cleanly persisted in its reset state!
    if (targetPatch) {
      patchesStore.update((list) =>
        list.map((p) => {
          if (p.id !== targetPatch.id) return p;
          return {
            ...p,
            altered: undefined,
            isSaved: false,
            globalSettings: { ...cleanG },
            tracks: cleanTracks.map((t) => ({ ...t })),
          };
        })
      );
    }
  }

  /**
   * Queries the synth hardware for its currently active seed and patch state without generating a new seed.
   * Sends Trigger / Dump SysEx (0x18: F0 6F 62 78 18 F7).
   * When the active seed is received from the RND, it is immediately re-sent back to reset the hardware patch,
   * and all BLUE controls in the web editor are reset to their randomised state.
   */
  public async getAndResetSeed(): Promise<void> {
    await this.stopPlayer();
    clearRerolledTracks();
    if (this.resetSeedTimer !== null) {
      clearTimeout(this.resetSeedTimer);
      this.resetSeedTimer = null;
    }

    if (!this.currentOutputPort) {
      // Disconnected / offline mode: immediately reset active patch to procedural baseline
      this.cancelResetSession();
      const currentActiveId = get(selectedPatchId);
      const currentActive = get(patchesStore).find((p) => p.id === currentActiveId);
      this.resetPatchRecordToRandomizedBaseline(currentActive);
      return;
    }

    this.isResetSeedPending = true;
    this.resetSeedSessionUntil = Date.now() + 2500;
    this.resetSeedTimer = window.setTimeout(() => {
      if (this.isResetSeedPending || Date.now() < this.resetSeedSessionUntil) {
        this.isResetSeedPending = false;
        this.resetSeedSessionUntil = 0;
        this.resetSeedTimer = null;
        // Offline / hardware timeout fallback:
        const currentActiveId = get(selectedPatchId);
        const currentActive = get(patchesStore).find((p) => p.id === currentActiveId);
        this.resetPatchRecordToRandomizedBaseline(currentActive);
      }
    }, 3000);

    const dumpMsg = buildTriggerSysEx();
    await this.rawSend(dumpMsg);
  }

  /**
   * Re-randomize Track (0x12) - Sent immediately on click.
   */
  public async rerollTrack(trackIndex: number): Promise<void> {
    const track = get(activeTracks)[trackIndex];
    if (!track?.active) return;
    const msg = buildRerollTrackSysEx(trackIndex);
    await this.rawSend(msg);
  }

  /**
   * Retrieves the full list of selectable engines for a track:
   * Combines role- and mode-compatible engines with the track's authentic original engine
   * and current engine, ensuring the original generated engine is never lost or excluded.
   */
  public getTrackSelectableEngines(trackIndex: number): string[] {
    const track = get(activeTracks)[trackIndex];
    if (!track) return [...SYNTH_ENGINES];

    const activeId = get(selectedPatchId);
    const curPatch = activeId ? get(patchesStore).find((p) => p.id === activeId) : undefined;
    const originalEngine = pickOriginalEngine(
      track.originalEngine,
      get(activePatchBaseline)?.enginePerTrack?.[trackIndex],
      curPatch?.originalTracks?.[trackIndex]?.originalEngine,
      curPatch?.originalTracks?.[trackIndex]?.engine,
    );
    const result = getSelectableEngines(track.role, track.mode, originalEngine, track.engine);
    return result.length > 0 ? result : [...SYNTH_ENGINES];
  }

  /**
   * Previous Synth Engine (◀ ENGINE button):
   * Cycles backward through the track's selectable engines using Direct Engine Select (SysEx 0x45).
   * Decoupled from procedural re-randomization and unified with dropdown selection.
   */
  public async prevEngineTrack(trackIndex: number): Promise<void> {
    const track = get(activeTracks)[trackIndex];
    if (!track?.active) return;

    const compatible = this.getTrackSelectableEngines(trackIndex);
    const curPos = compatible.indexOf(track.engine);
    const prevPos = curPos >= 0 ? (curPos - 1 + compatible.length) % compatible.length : 0;
    const prevEngine = compatible[prevPos] ?? track.engine;
    const prevHwIdx = resolveEngineIndex(prevEngine);

    await this.setTrackEngine(trackIndex, prevHwIdx, prevEngine);
  }

  /**
   * Next Synth Engine (ENGINE ▶ button):
   * Cycles forward through the track's selectable engines using Direct Engine Select (SysEx 0x45).
   * Decoupled from procedural re-randomization and unified with dropdown selection.
   */
  public async nextEngineTrack(trackIndex: number): Promise<void> {
    const track = get(activeTracks)[trackIndex];
    if (!track?.active) return;

    const compatible = this.getTrackSelectableEngines(trackIndex);
    const curPos = compatible.indexOf(track.engine);
    const nextPos = curPos >= 0 ? (curPos + 1) % compatible.length : 0;
    const nextEngine = compatible[nextPos] ?? track.engine;
    const nextHwIdx = resolveEngineIndex(nextEngine);

    await this.setTrackEngine(trackIndex, nextHwIdx, nextEngine);
  }

  /**
   * Track Engine Select from Dropdown:
   * Sets the track engine directly using SysEx 0x45 (Direct Engine Select).
   * Fully decoupled from procedural re-randomization in our firmware patch,
   * ensuring voice timbre and sound parameters are NEVER re-rolled, while
   * avoiding intermediate circular stepping and audible audio scrolls.
   */
  public async setTrackEngine(trackIndex: number, targetIdx: number, targetName?: string): Promise<void> {
    const track = get(activeTracks)[trackIndex];
    if (!track?.active) return;

    const resolvedName = targetName ?? resolveEngineName(targetIdx);
    const resolvedHwIdx = resolveEngineIndex(resolvedName);
    const curIdx = resolveEngineIndex(track.engine);
    if (curIdx === resolvedHwIdx || resolvedHwIdx < 0) return;

    // Optimistically update the UI track engine, preserving originalEngine
    activeTracks.update((list) => {
      const copy = [...list];
      if (copy[trackIndex]) {
        copy[trackIndex] = {
          ...copy[trackIndex],
          engine: resolvedName,
          originalEngine: copy[trackIndex].originalEngine || track.engine,
        };
      }
      return copy;
    });

    await this.rawSend(this.engineMsg(trackIndex, resolvedName));

    markActivePatchDirty();

    // A seed only sets the synth it chose. Any other one has whatever settings it had last, so they are kept
    // with the patch: otherwise it could sound different when recalled.
    if (this.hasPatch2()) {
      const patchId = get(selectedPatchId);
      const isOriginal = resolvedName === get(activePatchBaseline)?.enginePerTrack?.[trackIndex];
      const kept = get(trackSoundsStore)[trackIndex];
      const sound = isOriginal && !kept?.name ? null : await this.readSound(trackIndex, resolvedHwIdx);
      if (get(selectedPatchId) !== patchId || resolveEngineIndex(get(activeTracks)[trackIndex]?.engine) !== resolvedHwIdx) return;
      setTrackSound(trackIndex, sound);
      markActivePatchDirty();
    }
  }

  /**
   * Mute / Unmute Track (0x16) - Sent immediately on click.
   */
  public async muteTrack(trackIndex: number, muted: boolean): Promise<void> {
    const track = get(activeTracks)[trackIndex];
    if (!track?.active) return;

    activeTracks.update((list) => {
      const updated = [...list];
      if (updated[trackIndex]) {
        updated[trackIndex] = { ...updated[trackIndex], muted };
      }
      return updated;
    });

    const msg = buildMuteTrackSysEx(trackIndex, muted);
    // A patch load clears the queue (rejecting pending sends); that is expected, not an error
    await this.queue.enqueue(msg, `Mute Track ${trackIndex} = ${muted} (0x16)`).catch(() => {});
    markActivePatchDirty();
  }

  /**
   * Solo / Unsolo Track (0x17) - Sent immediately on click.
   */
  public async soloTrack(trackIndex: number, soloed: boolean): Promise<void> {
    const track = get(activeTracks)[trackIndex];
    if (!track?.active) return;

    activeTracks.update((list) => {
      const updated = [...list];
      if (updated[trackIndex]) {
        updated[trackIndex] = { ...updated[trackIndex], soloed };
      }
      return updated;
    });

    const msg = buildSoloTrackSysEx(trackIndex, soloed);
    await this.queue.enqueue(msg, `Solo Track ${trackIndex} = ${soloed} (0x17)`).catch(() => {});
    markActivePatchDirty();
  }

  // ================= MIDI CHANNEL 1 GLOBAL CONTROLS =================

  /**
   * Transmits standard 3-byte Channel Voice MIDI Message (CC, Note On/Off, etc.)
   */
  public async sendChannelMessage(status: number, data1: number, data2: number): Promise<void> {
    const bytes = new Uint8Array([status & 0xff, data1 & 0x7f, data2 & 0x7f]);
    await this.rawSend(bytes);
  }

  /**
   * Sends Control Change (CC) on a specified MIDI channel (1-16).
   */
  public async sendControlChange(channel: number, controller: number, value: number): Promise<void> {
    const ch = Math.max(0, Math.min(15, channel - 1));
    const status = 0xb0 | ch;
    await this.sendChannelMessage(status, controller, value);
  }

  /**
   * Momentarily plays a MIDI note on specified channel (1-16), held for durationMs.
   */
  public async sendMomentaryNote(
    channel: number,
    noteNumber: number,
    durationMs: number = 80,
    velocity: number = 100
  ): Promise<void> {
    const ch = Math.max(0, Math.min(15, channel - 1));
    const noteOn = 0x90 | ch;
    const noteOff = 0x80 | ch;

    await this.sendChannelMessage(noteOn, noteNumber, velocity);
    setTimeout(() => {
      this.sendChannelMessage(noteOff, noteNumber, 0);
    }, durationMs);
  }

  /**
   * Sends Scale Selection CC 9 on Channel 1 (firmware v1.4: one value per scale).
   */
  public async setMusicalScale(scaleIndex: number): Promise<void> {
    const ccVal = scaleIndexToCC9(scaleIndex);
    await this.sendControlChange(1, 9, ccVal);
    markActivePatchDirty();
  }

  /**
   * Momentarily sends tonic note on MIDI Channel 1 to change the RND synth's key root / transpose.
   * Combined with octave: (octave + 1) * 12 + rootIndex (e.g. F2 = 41, G3 = 55, C4 = 60).
   */
  public async setKeyRoot(rootIndex: number, octave: number = 4): Promise<void> {
    const noteNumber = Math.max(0, Math.min(127, (octave + 1) * 12 + (rootIndex % 12)));
    await this.sendMomentaryNote(1, noteNumber, 80, 100);
    markActivePatchDirty();
  }

  /**
   * Sets the tempo (BPM) with SysEx 0x1D.
   * Clamps BPM to the range firmware v1.4 accepts and updates activeGlobalSettings.
   */
  public async setBpm(bpm: number): Promise<void> {
    const currentGlobals = get(activeGlobalSettings);
    const clampedBpm = Math.max(BPM_MIN, Math.min(BPM_MAX, Math.round(bpm)));
    const updatedGlobals: GlobalSettings = {
      ...currentGlobals,
      bpm: clampedBpm,
    };
    activeGlobalSettings.set(updatedGlobals);
    await this.rawSend(buildBpmSysEx(clampedBpm));
    markActivePatchDirty();
  }

  /**
   * Sends Master Volume CC 7 on Channel 1 (0-127).
   */
  public async setMasterVolume(value: number): Promise<void> {
    const val = Math.max(0, Math.min(127, Math.round(value)));
    masterVolumeStore.set(val);
    await this.sendControlChange(1, 7, val);
    markActivePatchDirty();
  }

  /**
   * MASTER REV MULT: SysEx 0x47 (0-127, 64 = x1), scales every track's reverb send.
   */
  public async setMasterReverbMult(value: number): Promise<void> {
    const val = Math.max(0, Math.min(127, Math.round(value)));
    masterReverbMultStore.set(val);
    await this.rawSend(this.masterReverbMsg(val));
    markActivePatchDirty();
  }

  /**
   * Sends Channel Volume CC 7 on Channel 2-5 for CH 1-4 (0-127).
   */
  public async setChannelVolume(channelIndex: number, value: number): Promise<void> {
    const val = Math.max(0, Math.min(127, Math.round(value)));
    const midiChannel = channelIndex + 2; // CH 1 -> Ch 2, CH 2 -> Ch 3, CH 3 -> Ch 4, CH 4 -> Ch 5
    trackVolumesStore.update((vols) => {
      const next = [...vols];
      next[channelIndex] = val;
      return next;
    });
    await this.sendControlChange(midiChannel, 7, val);
    markActivePatchDirty();
  }

  /**
   * Sends Channel Reverb CC 91 on Channel 2-5 for CH 1-4 (0-127).
   */
  public async setChannelReverb(channelIndex: number, value: number): Promise<void> {
    const val = Math.max(0, Math.min(127, Math.round(value)));
    const midiChannel = channelIndex + 2; // CH 1 -> Ch 2, CH 2 -> Ch 3, CH 3 -> Ch 4, CH 4 -> Ch 5
    trackReverbsStore.update((revs) => {
      const next = [...revs];
      next[channelIndex] = val;
      return next;
    });
    await this.sendControlChange(midiChannel, 91, val);
    markActivePatchDirty();
  }

  /**
   * Sends one of the 6 REVERB CONTROLS (CC 85-90 on Channel 1, 0-127):
   * CC 85 PRE-DELAY, CC 86 TONE, CC 87 DIFFUSION 1, CC 88 DIFFUSION 2, CC 89 ROOM SIZE, CC 90 DECAY
   */
  public async setDspReverbParam(
    cc: number,
    value: number,
    options?: { skipDirty?: boolean; fromRamp?: boolean }
  ): Promise<void> {
    const val = Math.max(0, Math.min(127, Math.round(value)));
    // Any direct DECAY change cancels an in-progress release ramp
    if (cc === 90 && !options?.fromRamp) this.decayRampToken++;
    if (cc === 85) reverbPredelayStore.set(val);
    else if (cc === 86) reverbToneStore.set(val);
    else if (cc === 87) reverbDiffusion1Store.set(val);
    else if (cc === 88) reverbDiffusion2Store.set(val);
    else if (cc === 89) reverbRoomSizeStore.set(val);
    else if (cc === 90) reverbDecayStore.set(val);
    await this.sendControlChange(1, cc, val);
    if (!options?.skipDirty) {
      markActivePatchDirty();
    }
  }

  private decayRampToken = 0;

  /**
   * Glides DECAY (CC 90) from its current value to `to` instead of jumping, so releasing INF or
   * switching LATCH off does not cause an abrupt step in the reverb loop (audible pop).
   */
  public async rampReverbDecay(to: number, options?: { skipDirty?: boolean; durationMs?: number }): Promise<void> {
    const token = ++this.decayRampToken;
    const from = get(reverbDecayStore);
    const target = Math.max(0, Math.min(127, Math.round(to)));
    const durationMs = options?.durationMs ?? 250;
    const stepMs = 10;
    const steps = Math.max(1, Math.round(durationMs / stepMs));
    let lastSent = from;
    for (let i = 1; i <= steps; i++) {
      if (token !== this.decayRampToken) return;
      const v = Math.round(from + ((target - from) * i) / steps);
      if (v !== lastSent) {
        lastSent = v;
        await this.setDspReverbParam(90, v, { skipDirty: true, fromRamp: true });
      }
      if (i < steps) await new Promise((res) => setTimeout(res, stepMs));
    }
    if (token === this.decayRampToken && !options?.skipDirty) {
      markActivePatchDirty();
    }
  }

  /**
   * Sends TYPES TO GENERATE to the RND (SysEx 0x44; on official firmware triggerHardware() does it).
   * Mask bits: 1 = Looping, 2 = Drone, 4 = Jingle (1 to 7, default 7 = all).
   */
  public async setTypesToGenerate(mask: number): Promise<void> {
    const val = Math.max(1, Math.min(7, Math.round(mask) || 7));
    if (this.isPatched()) await this.rawSend(buildTypeMaskSysEx(val));
  }

  // ================= SYNTH SOUNDS =================

  /** Reads one synth's settings and LFO amounts from the RND. */
  public async readSound(track: number, engine: number): Promise<SynthSound | null> {
    const got: Record<'values' | 'mods', { values: number[]; complete: boolean }> = {
      values: { values: [], complete: false },
      mods: { values: [], complete: false },
    };
    return this.ask(buildReadSoundSysEx(track, engine), (msg) => {
      if (msg.type !== 'sound' || msg.track !== track || msg.engine !== engine) return undefined;
      const part = got[msg.kind];
      msg.values.forEach((v, i) => (part.values[msg.start + i] = v));
      part.complete = msg.start + msg.values.length >= msg.count;
      return got.values.complete && got.mods.complete ? { engine, values: got.values.values, mods: got.mods.values } : undefined;
    });
  }

  private soundMsgs(track: number, sound: SynthSound): Uint8Array[] {
    const msgs: Uint8Array[] = [];
    for (const kind of ['values', 'mods'] as const) {
      for (let i = 0; i < sound[kind].length; i += 10) {
        msgs.push(buildSoundSysEx(kind, track, sound.engine, i, sound[kind].slice(i, i + 10)));
      }
    }
    return msgs;
  }

  public async sendSoundValue(kind: 'values' | 'mods', track: number, engine: number, index: number, value: number): Promise<void> {
    await this.rawSend(buildSoundSysEx(kind, track, engine, index, [value]));
  }

  /** Puts a synth sound on a track of the current pattern. The pattern has to be playing. */
  public async useSoundOnTrack(track: number, sound: SynthSound): Promise<void> {
    const name = SYNTH_ENGINES[sound.engine];
    if (!get(activeTracks)[track]?.active) return;
    if (resolveEngineIndex(get(activeTracks)[track].engine) !== sound.engine) await this.rawSend(this.engineMsg(track, name));
    for (const msg of this.soundMsgs(track, sound)) await this.rawSend(msg);
    activeTracks.update((list) => list.map((t, i) => (i === track ? { ...t, engine: name, originalEngine: t.originalEngine || t.engine } : t)));
    setTrackSound(track, sound);
    markActivePatchDirty();
  }

  // ================= SYNTH PLAYER =================

  /** Stops the pattern, so the synths can be played. False if the RND did not answer. */
  public async startPlayer(): Promise<boolean> {
    if (!this.hasPatch2()) return false;
    this.cancelResetSession();
    // Drop a patch load that is still running, and its silence
    this.currentLoadingPatchId = null;
    this.queue.clear();
    isPatchLoadingStore.set(false);
    await this.rawSend(buildLoadHoldSysEx(false));
    const on = await this.ask([buildPlayerSysEx(true)], (msg) => (msg.type === 'player' ? msg.on : undefined));
    if (!on) return false;
    playerOnStore.set(true);
    // The player uses track 1: it must be heard whatever the pattern had muted or soloed
    for (let ch = 0; ch < 4; ch++) {
      await this.rawSend(buildMuteTrackSysEx(ch, false));
      await this.rawSend(buildSoloTrackSysEx(ch, false));
    }
    return true;
  }

  private async stopPlayer(): Promise<void> {
    if (!get(playerOnStore)) return;
    playerOnStore.set(false);
    await this.rawSend(buildPlayerSysEx(false));
  }

  /** Brings the current pattern back, with its unsaved edits. */
  public async resumePattern(): Promise<void> {
    const patch = get(patchesStore).find((p) => p.id === get(selectedPatchId));
    if (patch) await this.loadPatchWithOverrides(patch);
    else await this.stopPlayer();
  }

  /** Synth player: selects a synth with its complete sound. */
  public async playerSelect(sound: SynthSound, poly: boolean, range: number): Promise<void> {
    for (const msg of this.soundMsgs(0, sound)) await this.rawSend(msg);
    await this.rawSend(buildPlayerSynthSysEx(sound.engine, poly ? 2 : 0, range));
  }

  /** Plays notes of another MIDI input (a keyboard) through `onNote`; an empty id stops listening. */
  public listenToKeyboard(portId: string, onNote: (note: number, velocity: number) => void): void {
    if (this.keyboardPort) this.keyboardPort.onmidimessage = null;
    this.keyboardPort = null;
    // never the RND's own port: that is where its replies arrive
    const port = portId && portId !== this.currentInputPort?.id ? this.midiAccess?.inputs.get(portId) : undefined;
    if (!port) return;
    this.keyboardPort = port;
    port.onmidimessage = (e: MIDIMessageEvent) => {
      const [status, note, velocity] = e.data ?? [];
      const kind = status & 0xf0;
      if (kind === 0x90) onNote(note, velocity);
      else if (kind === 0x80) onNote(note, 0);
    };
  }

  public playerNote(note: number, velocity: number): void {
    this.rawSend(new Uint8Array([velocity > 0 ? 0x90 : 0x80, note & 0x7f, velocity & 0x7f]));
  }

  // ================= SAVED ON THE RND =================

  /** Turns saving with the RND's button on or off. */
  public async setHoldToSave(on: boolean): Promise<void> {
    if (!this.hasPatch2()) return;
    holdToSaveStore.set(on);
    await this.rawSend(buildHoldToSaveSysEx(on));
    await this.rawSend(buildStateSysEx()); // shows what the RND really has
  }

  private async readSavedPattern(index: number): Promise<SavedPattern | null> {
    const parts: Uint8Array[] = [];
    return this.ask([buildReadPatternSysEx(index)], (msg) => {
      if (msg.type !== 'savedPattern' || msg.index !== index) return undefined;
      if (msg.part < 0) return null;
      parts[msg.part] = msg.data;
      return parts[0] && parts[1] && parts[2] ? parseSavedPattern(parts) : undefined;
    });
  }

  /**
   * Moves the patterns saved with the RND's button into the library. Each one is deleted from the RND only
   * after it has been stored in this browser and read back.
   */
  public async importSavedPatterns(): Promise<void> {
    if (this.importing) {
      this.importAgain = true;
      return;
    }
    this.importing = true;
    try {
      while (!get(libraryLoadedStore) || get(isPatchLoadingStore)) await new Promise((res) => setTimeout(res, 100));
      // Ask the browser not to clear this storage: the library becomes the only copy
      navigator.storage?.persist?.().catch(() => {});
      do {
        this.importAgain = false;
        const patterns: SavedPattern[] = [];
        for (let i = 0; i < 127; i++) {
          const pattern = await this.readSavedPattern(i);
          if (!pattern) break;
          patterns.push(pattern);
        }
        let added = 0;
        let left = 0;
        for (const pattern of patterns) {
          let patch = get(patchesStore).find((p) => p.rndId === pattern.id && p.seed === pattern.seed);
          let stored = !!patch && (await getPatchFromDb(patch.id))?.rndId === pattern.id;
          if (!patch) {
            patch = this.patchFromSaved(pattern, get(patchesStore).filter((p) => p.fromRnd).length + 1);
            stored = await storePatchVerified(patch);
            if (stored) {
              patchesStore.update((list) => [patch!, ...list]);
              added++;
            }
          }
          const deleted =
            stored &&
            (await this.ask([buildDeletePatternSysEx(pattern.id)], (msg) =>
              msg.type === 'patternDeleted' && msg.id === pattern.id ? msg.ok : undefined
            ));
          if (!deleted) left++;
        }
        if (left > 0) {
          rndImportStore.set({
            text: `${left} saved pattern${left === 1 ? ' is' : 's are'} still on the RND because this browser could not store ${left === 1 ? 'it' : 'them'}. Reconnect to try again.`,
            error: true,
          });
        } else if (added > 0) {
          rndImportStore.set({ text: `${added} pattern${added === 1 ? '' : 's'} moved here from the RND.`, error: false });
        }
      } while (this.importAgain);
    } finally {
      this.importing = false;
    }
  }

  private patchFromSaved(p: SavedPattern, number: number): PatchRecord {
    const pick = (list: number[]) => {
      const changed = list.flatMap((v, ch) => (v === DEFAULT_LEVEL ? [] : [[ch, v]]));
      return changed.length > 0 ? Object.fromEntries(changed) : undefined;
    };
    const altered: AlteredControls = {
      ...(p.key && { root: p.key.root, octave: p.key.octave }),
      ...(p.scale !== null && { scale: p.scale }),
      ...(p.masterVolume !== DEFAULT_LEVEL && { masterVolume: p.masterVolume }),
      ...(p.masterReverb !== DEFAULT_LEVEL && { masterReverb: p.masterReverb }),
      ...(pick(p.trackVolumes) && { trackVolumes: pick(p.trackVolumes) }),
      ...(pick(p.trackReverbs) && { trackReverbs: pick(p.trackReverbs) }),
      ...(Object.keys(p.reverb).length > 0 && { reverbParams: p.reverb }),
      ...(p.mutes.some(Boolean) && { mutes: p.mutes }),
      ...(p.solos.some(Boolean) && { solos: p.solos }),
      ...(p.rerollSeeds.some((s) => s !== null) && {
        rerolls: p.rerollSeeds.map((s) => (s === null ? 0 : 1)),
        rerollSeeds: p.rerollSeeds,
      }),
    };
    // Saved while this editor had put its own synth settings on the pattern: the RND cannot store those, we can
    const current = get(patchesStore).find((q) => q.id === get(selectedPatchId));
    if (current?.seed === p.seed) {
      const sounds = get(trackSoundsStore).flatMap((s, ch) => (s && s.engine === p.engines[ch] ? [[ch, s]] : []));
      if (sounds.length > 0) altered.sounds = Object.fromEntries(sounds);
    }
    return syncFlatFieldsFromAltered({
      id: crypto.randomUUID(),
      name: `RND pattern ${number} ${formatDefaultPatchName().replace('Patch ', '')}`,
      sysexHex: bytesToHex(buildSeedSysEx(p.seed)),
      seed: p.seed,
      createdAt: Date.now(),
      sortOrder: topSortOrders(get(patchesStore))[0],
      isSaved: true,
      fromRnd: true,
      rndId: p.id,
      rndState: { bpm: p.bpm, engines: p.engines },
      altered: hasAlteredControls(altered) ? altered : undefined,
      proceduralLevels: makePatchLevels(p.seed),
    });
  }

  /** First load of a pattern saved on the RND: its tempo and synths count as edits only where the seed's differ. */
  private async resolveRndState(patch: PatchRecord): Promise<AlteredControls | undefined> {
    const base = get(activePatchBaseline);
    const { bpm, engines } = patch.rndState!;
    const altered: AlteredControls = { ...patch.altered };
    if (!base || base.patchId !== patch.id || base.provisional) return { ...altered, bpm }; // no answer yet: decide next time
    if (bpm !== base.bpm) altered.bpm = bpm;
    const changed = engines.flatMap((e, ch) => (e !== null && resolveEngineIndex(base.enginePerTrack[ch]) !== e ? [[ch, e]] : []));
    if (changed.length > 0) altered.engines = Object.fromEntries(changed);
    const resolved = (p: PatchRecord): PatchRecord =>
      syncFlatFieldsFromAltered({ ...p, rndState: undefined, altered: hasAlteredControls(altered) ? altered : undefined });
    patchesStore.update((list) => list.map((p) => (p.id === patch.id ? resolved(p) : p)));
    try {
      const saved = await getPatchFromDb(patch.id);
      if (saved?.rndState) await savePatchToDb(resolved(saved));
    } catch (err) {
      console.error('Could not update a pattern from the RND:', err);
    }
    return altered;
  }

  /** Undoes every change the editor made to the RND's settings and erases its saved patterns. The library stays. */
  public async factoryReset(): Promise<'ok' | 'failed' | 'no answer'> {
    // Patterns being moved to the library go first; nothing is erased half way
    while (this.importing) await new Promise((res) => setTimeout(res, 100));
    const ok = await this.ask([buildFactoryResetSysEx()], (msg) => (msg.type === 'factoryReset' ? msg.ok : undefined), 8000);
    if (ok === null) return 'no answer';
    playerOnStore.set(false);
    masterVolumeStore.set(DEFAULT_LEVEL);
    typesToGenerateStore.set([true, true, true]);
    await this.rawSend(buildStateSysEx());
    await this.getAndResetSeed();
    return ok ? 'ok' : 'failed';
  }
}

export const midiManager = new MidiManager();
