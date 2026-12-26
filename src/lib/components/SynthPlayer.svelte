<script lang="ts">
  import { onMount } from "svelte";
  import { get } from "svelte/store";
  import {
    activeProceduralLevels,
    activeTracks,
    connectedFirmware,
    midiStore,
    playerOnStore,
    selectedPatch,
    viewStore,
  } from "../stores";
  import { ROOT_NOTES, SCALES, SYNTH_ENGINES, resolveEngineIndex, type SynthSound } from "../types";
  import { midiManager } from "../midi/midiManager";
  import {
    AMP_GROUP,
    LFO_SETTINGS,
    MOD_TARGETS,
    SYNTHS,
    formatSetting,
    inScale,
    presetsStore,
    scaleNote,
    snapToScale,
    storePresets,
    type Preset,
    type Setting,
  } from "../midi/synths";
  import Knob from "./Knob.svelte";
  import Icon from "./Icon.svelte";
  import PresetFiles from "./PresetFiles.svelte";

  const RANGES = [
    { value: 0, label: "Short" },
    { value: 1, label: "Medium" },
    { value: 3, label: "Long" },
  ];

  // Settings of the page itself, remembered in this browser
  const OPTIONS_KEY = "rnd_synth_player";
  const stored = (() => {
    try {
      return JSON.parse(window.localStorage.getItem(OPTIONS_KEY) ?? "{}") ?? {};
    } catch {
      return {};
    }
  })();
  const whole = (v: unknown, max: number, fallback: number) =>
    Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max ? (v as number) : fallback;
  let poly = $state(stored.poly !== false);
  let range = $state(RANGES.some((r) => r.value === stored.range) ? stored.range : 1);
  let locked = $state(stored.locked === true);
  let root = $state(whole(stored.root, 11, 0));
  let scale = $state(whole(stored.scale, SCALES.length - 1, 0));
  let octave = $state(whole(stored.octave, 7, 3));
  let velocity = $state(whole(stored.velocity, 127, 100) || 100);
  let keyboardId = $state(typeof stored.keyboardId === "string" ? stored.keyboardId : "");
  $effect(() => {
    const options = JSON.stringify({ poly, range, locked, root, scale, octave, velocity, keyboardId });
    try {
      window.localStorage.setItem(OPTIONS_KEY, options);
    } catch {
      // only a convenience
    }
  });

  let engine = $state(0);
  // Every synth's sound as edited here, read from the RND the first time it is chosen
  let sounds = $state<(SynthSound | null)[]>(SYNTH_ENGINES.map(() => null));
  const sound = $derived(sounds[engine]);
  // What the sound was when chosen, so changed knobs stand out
  let reference = $state<SynthSound | null>(null);
  let message = $state("");
  let busy = $state(false);
  let level = $state(64);
  let reverb = $state(64);

  const ready = $derived(!!$connectedFirmware?.patched && $connectedFirmware.patch >= 2);
  const synth = $derived(SYNTHS[engine]);
  const groups = $derived([...(synth.common ? [AMP_GROUP] : []), ...synth.groups]);
  const targets = $derived([...MOD_TARGETS, ...synth.targets]);
  const shown = (setting: Setting) => poly || !setting.poly;

  // Leaving the page brings the pattern back
  onMount(() => () => {
    releaseAll();
    midiManager.listenToKeyboard("", () => {});
    if (get(playerOnStore)) midiManager.resumePattern();
  });

  // Start as soon as the RND is there, on the synth track 1 is using
  let started = false;
  $effect(() => {
    if (!ready) {
      started = false;
    } else if (!started) {
      started = true;
      const current = resolveEngineIndex(get(activeTracks)[0]?.engine);
      start(current >= 0 ? current : 0);
    }
  });

  async function start(next = engine) {
    busy = true;
    message = "";
    const ok = await midiManager.startPlayer();
    if (ok) {
      sendLevels();
      await choose(next);
    } else {
      message = "The RND did not answer. Check the cable, then press Stop pattern.";
    }
    busy = false;
  }

  async function togglePattern() {
    if (busy) return;
    if ($playerOnStore) {
      releaseAll();
      busy = true;
      await midiManager.resumePattern();
      busy = false;
    } else {
      await start();
    }
  }

  async function choose(next: number) {
    releaseAll();
    engine = next;
    if (!$playerOnStore) return;
    const known = sounds[next] ?? (await midiManager.readSound(0, next));
    if (!known) {
      message = "The RND did not send this synth's settings. Choose it again.";
      return;
    }
    message = "";
    sounds[next] = known;
    if (engine === next) {
      reference = $state.snapshot(known);
      await send();
    }
  }

  async function send() {
    if (sound && $playerOnStore) await midiManager.playerSelect($state.snapshot(sound), poly, range);
  }

  function sendLevels() {
    midiManager.sendControlChange(2, 7, level);
    midiManager.sendControlChange(2, 91, reverb);
  }

  function setValue(kind: "values" | "mods", index: number, percent: number) {
    if (!sound) return;
    const value = Math.round((percent / 127) * 16383);
    sound[kind][index] = value;
    midiManager.sendSoundValue(kind, 0, engine, index, value);
  }

  // Knobs run from 0 to 127; the synths take 0 to 16383
  const knob = (value: number | undefined) => Math.round(((value ?? 0) / 16383) * 127);

  // ===== Playing =====
  const BLACK = [1, 3, 6, 8, 10];
  const base = $derived(12 * (octave + 1));
  const keys = $derived(Array.from({ length: 37 }, (_, i) => base + i).filter((n) => n < 128));
  const whiteKeys = $derived(keys.filter((n) => !BLACK.includes(n % 12)));
  const playable = (note: number) => !locked || inScale(note, root, scale);
  // Which note each finger, key or MIDI key is holding, so that it is always the one released
  const held = new Map<string, number>();
  let sounding = $state<number[]>([]);

  function press(source: string, note: number, vel = velocity) {
    if (!$playerOnStore || held.has(source) || note < 0 || note > 127) return;
    if ([...held.values()].includes(note)) {
      held.set(source, note);
      return;
    }
    held.set(source, note);
    sounding = [...held.values()];
    midiManager.playerNote(note, Math.max(1, vel));
  }

  function release(source: string) {
    const note = held.get(source);
    if (note === undefined) return;
    held.delete(source);
    sounding = [...held.values()];
    if (!sounding.includes(note)) midiManager.playerNote(note, 0);
  }

  function releaseAll() {
    for (const source of [...held.keys()]) release(source);
  }

  function pressPointer(e: PointerEvent, note: number) {
    if (e.type === "pointerenter" && !(e.buttons & 1)) return;
    (e.target as HTMLElement).releasePointerCapture?.(e.pointerId);
    release(`pointer ${e.pointerId}`);
    if (playable(note)) press(`pointer ${e.pointerId}`, note);
  }

  // Computer keys: piano layout when playing every note, neighbouring keys = neighbouring scale notes when locked
  const PIANO = ["KeyA", "KeyW", "KeyS", "KeyE", "KeyD", "KeyF", "KeyT", "KeyG", "KeyY", "KeyH", "KeyU", "KeyJ", "KeyK", "KeyO", "KeyL", "KeyP", "Semicolon", "Quote"];
  const ROW = ["KeyA", "KeyS", "KeyD", "KeyF", "KeyG", "KeyH", "KeyJ", "KeyK", "KeyL", "Semicolon", "Quote"];
  const UPPER = ["KeyQ", "KeyW", "KeyE", "KeyR", "KeyT", "KeyY", "KeyU", "KeyI", "KeyO", "KeyP"];
  const computerBase = $derived(base + 12);

  function noteOfKey(code: string): number | null {
    if (!locked) return PIANO.includes(code) ? computerBase + PIANO.indexOf(code) : null;
    const lower = ROW.indexOf(code);
    if (lower >= 0) return scaleNote(computerBase, root, scale, lower);
    const upper = UPPER.indexOf(code);
    return upper >= 0 ? scaleNote(computerBase + 12, root, scale, upper) : null;
  }

  function isTyping(e: KeyboardEvent) {
    const el = e.target as HTMLElement;
    return !!el.closest?.("select, textarea, [contenteditable]") || (el instanceof HTMLInputElement && !["range", "checkbox", "radio"].includes(el.type));
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e) || !$playerOnStore) return;
    if (e.code === "KeyZ" || e.code === "KeyX") {
      if (!e.repeat) octave = Math.min(7, Math.max(0, octave + (e.code === "KeyX" ? 1 : -1)));
      return;
    }
    const note = noteOfKey(e.code);
    if (note === null) return;
    e.preventDefault();
    if (!e.repeat) press(e.code, note);
  }

  // MIDI keyboard
  const keyboards = $derived($midiStore.inputPorts.filter((p) => p.state === "connected" && p.id !== $midiStore.selectedInputId));
  $effect(() => {
    const id = keyboards.some((p) => p.id === keyboardId) ? keyboardId : "";
    midiManager.listenToKeyboard(id, (note, vel) => {
      if (vel > 0) press(`midi ${note}`, locked ? snapToScale(note, root, scale) : note, vel);
      else release(`midi ${note}`);
    });
  });

  // ===== Presets =====
  const presets = $derived($presetsStore);
  let presetName = $state("");
  const enginePresets = $derived(presets.filter((p) => p.sound.engine === engine));

  function savePresets(next: Preset[]) {
    if (storePresets(next)) {
      message = "";
    } else {
      message = "The browser could not store the preset. Its storage may be full or blocked.";
    }
  }

  function savePreset() {
    const name = presetName.trim();
    if (!sound || !name) return;
    const old = presets.find((p) => p.name === name && p.sound.engine === engine);
    const preset: Preset = { id: old?.id ?? crypto.randomUUID(), name, sound: { ...$state.snapshot(sound), name }, poly, range };
    savePresets([...presets.filter((p) => p.id !== preset.id), preset]);
    reference = $state.snapshot(sound);
  }

  async function loadPreset(preset: Preset) {
    releaseAll();
    engine = preset.sound.engine;
    sounds[engine] = $state.snapshot(preset.sound) as SynthSound;
    reference = $state.snapshot(preset.sound) as SynthSound;
    poly = preset.poly;
    range = preset.range;
    presetName = preset.name;
    await send();
  }

  function deletePreset(preset: Preset) {
    savePresets(presets.filter((p) => p.id !== preset.id));
  }

  // Put the sound on a track of the pattern, which starts playing again to hear it
  const usableTracks = $derived($activeTracks.filter((t) => t.active));
  async function useOnTrack(track: number) {
    if (!sound || busy) return;
    busy = true;
    const chosen = { ...$state.snapshot(sound), name: presetName.trim() || "Synth player" } as SynthSound;
    releaseAll();
    await midiManager.resumePattern();
    await midiManager.useSoundOnTrack(track, chosen);
    busy = false;
    viewStore.set("pattern");
  }
</script>

<svelte:window onkeydown={handleKeyDown} onkeyup={(e) => release(e.code)} onblur={releaseAll} onpointerup={(e) => release(`pointer ${e.pointerId}`)} onpointercancel={(e) => release(`pointer ${e.pointerId}`)} />

{#snippet setting(item: Setting, tag?: string)}
  {#if shown(item) && sound}
    <Knob
      label={item.label}
      {tag}
      value={knob(sound.values[item.index])}
      defaultValue={knob(reference?.values[item.index])}
      formatValue={() => formatSetting(sound.values[item.index], item)}
      onchange={(v) => setValue("values", item.index, v)}
      borderless
    />
  {/if}
{/snippet}

<div class="player">
  {#if !ready}
    <div class="player-empty">
      <h3>{$connectedFirmware ? "This page needs editor patch 2" : "Connect your RND"}</h3>
      <p>
        {$connectedFirmware
          ? "Update the RND's firmware from the EDITOR menu, then come back here."
          : "Plug in the RND and choose it under MIDI IN and MIDI OUT to play its synths."}
      </p>
    </div>
  {:else}
    <div class="bar">
      <button type="button" class="pattern-btn" class:stopped={$playerOnStore} disabled={busy} onclick={togglePattern}>
        {$playerOnStore ? "START PATTERN" : "STOP PATTERN"}
      </button>
      <div class="synths" role="group" aria-label="Synth">
        {#each SYNTH_ENGINES as name, i}
          <button type="button" class:active={engine === i} aria-pressed={engine === i} disabled={busy || !$playerOnStore} onclick={() => choose(i)}>{name}</button>
        {/each}
      </div>
    </div>
    {#if message}<p class="message" role="alert">{message}</p>{/if}
    {#if !$playerOnStore && !busy}
      <p class="hint">The pattern is playing. Stop it to play the synths yourself.</p>
    {/if}

    <div class="panels" inert={!$playerOnStore}>
      <section class="panel">
        <h4>PLAY</h4>
        <div class="knobs">
          <Knob label="LEVEL" tag="CH 2 CC 7" value={level} defaultValue={64} onchange={(v) => { level = v; midiManager.sendControlChange(2, 7, v); }} borderless />
          <Knob label="REVERB" tag="CH 2 CC 91" value={reverb} defaultValue={64} onchange={(v) => { reverb = v; midiManager.sendControlChange(2, 91, v); }} borderless />
        </div>
        <label>Voices
          <select value={poly ? "poly" : "mono"} onchange={(e) => { releaseAll(); poly = (e.target as HTMLSelectElement).value === "poly"; send(); }}>
            <option value="poly">Several</option><option value="mono">One</option>
          </select>
        </label>
        <label>Envelope times
          <select value={range} onchange={(e) => { releaseAll(); range = Number((e.target as HTMLSelectElement).value); send(); }}>
            {#each RANGES as r}<option value={r.value}>{r.label}</option>{/each}
          </select>
        </label>
      </section>
      {#each groups as group (group.title)}
        {#if group.settings.some(shown)}
          <section class="panel">
            <h4>{group.title}</h4>
            <div class="knobs">{#each group.settings as item (item.index)}{@render setting(item)}{/each}</div>
          </section>
        {/if}
      {/each}
      {#each LFO_SETTINGS as items, lfo}
        <section class="panel">
          <h4>LFO {lfo + 1}</h4>
          <div class="knobs">
            {#each items as item (item.index)}{@render setting(item, "LFO")}{/each}
            {#if sound}
              {#each targets as target, t}
                {#if target && (t !== 3 || lfo === 0)}
                  {@const at = lfo * targets.length + t}
                  <Knob label={target} tag="AMOUNT" value={knob(sound.mods[at])} defaultValue={knob(reference?.mods[at])} formatValue={() => formatSetting(sound.mods[at])} onchange={(v) => setValue("mods", at, v)} borderless />
                {/if}
              {/each}
            {/if}
          </div>
        </section>
      {/each}
      <section class="panel presets">
        <h4>PRESETS</h4>
        <form onsubmit={(e) => { e.preventDefault(); savePreset(); }}>
          <input type="text" placeholder="Preset name" aria-label="Preset name" maxlength="60" bind:value={presetName} />
          <button type="submit" disabled={!sound || !presetName.trim()}>SAVE</button>
        </form>
        {#if enginePresets.length > 0}
          <ul>
            {#each enginePresets as preset (preset.id)}
              <li>
                <button type="button" class="preset" onclick={() => loadPreset(preset)}>{preset.name}</button>
                <button type="button" class="delete" title="Delete preset" aria-label="Delete {preset.name}" onclick={() => deletePreset(preset)}><Icon name="trash" size={12} /></button>
              </li>
            {/each}
          </ul>
        {:else}
          <p class="hint">No presets for {SYNTH_ENGINES[engine]} yet.</p>
        {/if}
        <div class="preset-files"><PresetFiles /></div>
        {#if $selectedPatch && usableTracks.length > 0}
          <div class="use">
            <span>Use in the pattern on track</span>
            {#each usableTracks as t}
              <button type="button" disabled={!sound || busy} title="Track {t.track + 1}: now {t.engine}" onclick={() => useOnTrack(t.track)}>{t.track + 1}</button>
            {/each}
          </div>
        {/if}
      </section>
    </div>

    <div class="keyboard-area" inert={!$playerOnStore}>
      <div class="key-options">
        <label>Notes
          <select value={locked ? "scale" : "all"} onchange={(e) => { releaseAll(); locked = (e.target as HTMLSelectElement).value === "scale"; }}>
            <option value="all">Chromatic</option><option value="scale">Locked to key</option>
          </select>
        </label>
        {#if locked}
          <label>Key
            <select bind:value={root} onchange={releaseAll}>{#each ROOT_NOTES as name, i}<option value={i}>{name}</option>{/each}</select>
          </label>
          <label>Scale
            <select bind:value={scale} onchange={releaseAll}>{#each SCALES as name, i}<option value={i}>{name}</option>{/each}</select>
          </label>
        {/if}
        <label>Octave
          <select bind:value={octave} onchange={releaseAll}>{#each [0, 1, 2, 3, 4, 5, 6, 7] as o}<option value={o}>C{o}</option>{/each}</select>
        </label>
        <label>Velocity <input type="range" min="1" max="127" bind:value={velocity} /></label>
        <label>MIDI keyboard
          <select bind:value={keyboardId} onchange={releaseAll}>
            <option value="">Off</option>
            {#each keyboards as p}<option value={p.id}>{p.name}</option>{/each}
          </select>
        </label>
      </div>
      <div class="keyboard" style:--whites={whiteKeys.length}>
        {#each keys as note (note)}
          {@const black = BLACK.includes(note % 12)}
          <button
            type="button"
            class="key"
            class:black
            class:off={!playable(note)}
            class:root={locked && (note - root) % 12 === 0}
            class:sounding={sounding.includes(note)}
            style:--at={whiteKeys.filter((w) => w < note).length}
            tabindex="-1"
            aria-label="{ROOT_NOTES[note % 12]}{Math.floor(note / 12) - 1}"
            onpointerdown={(e) => pressPointer(e, note)}
            onpointerenter={(e) => pressPointer(e, note)}
          >{#if note % 12 === 0}C{note / 12 - 1}{/if}</button>
        {/each}
      </div>
      <p class="hint">
        {locked ? "Computer keys A to ' play the scale from the root, Q to P one octave higher." : "Computer keys A to ' play the white keys, the row above the black ones."}
        Z and X change the octave.
      </p>
    </div>
  {/if}
</div>

<style>
  .player {
    position: absolute;
    inset: 0;
    z-index: 5;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px 16px;
    background: var(--bg-workbench);
    color: #b9b9f3;
    font-size: 12px;
  }

  .player-empty {
    margin: auto;
    max-width: 380px;
    text-align: center;
  }

  .player-empty h3,
  h4 {
    margin: 0 0 8px;
    font-family: "Chakra Petch", monospace;
    letter-spacing: 1px;
    color: var(--color-accent-text);
  }

  h4 {
    font-size: 12px;
  }

  .bar,
  .synths,
  .key-options,
  .knobs,
  .use {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }

  .bar {
    gap: 14px;
  }

  button,
  select,
  input[type="text"] {
    border: 1px solid var(--border-box);
    border-radius: 4px;
    background: var(--bg-surface);
    color: #dadaf8;
    font: inherit;
    padding: 6px 10px;
  }

  button {
    cursor: pointer;
  }

  button:hover:not(:disabled) {
    border-color: var(--border-hover);
  }

  button:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .synths button.active,
  .pattern-btn {
    border-color: var(--color-accent);
    color: var(--color-accent-text);
  }

  .pattern-btn {
    min-width: 130px;
    font-family: "Chakra Petch", monospace;
    font-weight: 700;
    letter-spacing: 0.5px;
  }

  .pattern-btn.stopped {
    background: var(--color-accent);
    color: var(--on-accent);
  }

  .message {
    margin: 0;
    color: var(--color-accent-text);
  }

  .hint {
    margin: 0;
    font-size: 11px;
    color: #c9c9e9;
  }

  .panels {
    display: flex;
    flex-wrap: wrap;
    align-content: flex-start;
    gap: 8px;
    flex: 1;
    min-height: 0;
    overflow: auto;
  }

  .panels[inert],
  .keyboard-area[inert] {
    opacity: 0.45;
  }

  .panel,
  .keyboard-area {
    padding: 10px 12px;
    border: 1px solid var(--border-subtle);
    border-radius: 6px;
    background: var(--bg-panel);
  }

  .panel label,
  .key-options label {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 6px;
    color: #d7d7ef;
  }

  .key-options {
    gap: 14px;
    margin-bottom: 10px;
  }

  .key-options label {
    margin: 0;
  }

  .presets {
    min-width: 230px;
    flex: 1;
  }

  .key-options input {
    accent-color: var(--color-accent);
  }

  .presets form {
    display: flex;
    gap: 6px;
    margin-bottom: 8px;
  }

  .presets input {
    flex: 1;
    min-width: 0;
  }

  .presets ul {
    max-height: 130px;
    margin: 0;
    padding: 0;
    overflow: auto;
    list-style: none;
  }

  .presets li {
    display: flex;
    gap: 4px;
    margin-bottom: 4px;
  }

  .preset {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-align: left;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .preset-files,
  .use {
    margin-top: 10px;
  }

  .keyboard {
    position: relative;
    height: 110px;
    margin-bottom: 8px;
    touch-action: none;
    user-select: none;
  }

  .key {
    position: absolute;
    top: 0;
    left: calc(var(--at) * 100% / var(--whites));
    display: flex;
    align-items: flex-end;
    justify-content: center;
    width: calc(100% / var(--whites) - 1px);
    height: 100%;
    padding: 0 0 6px;
    border-radius: 0 0 4px 4px;
    background: #d2d2f7;
    color: var(--on-accent);
    font-size: 10px;
  }

  .key.black {
    z-index: 1;
    left: calc((var(--at) - 0.31) * 100% / var(--whites));
    width: calc(62% / var(--whites));
    height: 62%;
    background: #181834;
  }

  .key.root {
    box-shadow: inset 0 -6px 0 var(--color-accent);
  }

  .key.off {
    opacity: 0.28;
    cursor: default;
  }

  .key.sounding {
    background: var(--color-accent);
  }
</style>
