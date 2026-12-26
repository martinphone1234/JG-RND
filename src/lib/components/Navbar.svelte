<script lang="ts">
  import PresetFiles from "./PresetFiles.svelte";
  import { onMount } from "svelte";
  import {
    midiStore,
    selectedPatch,
    ignoreOsScalingStore,
    isFirmwareModalOpen,
    uiZoomStore,
    UI_ZOOM_DEFAULT,
    UI_ZOOM_MIN,
    UI_ZOOM_MAX,
    connectedFirmware,
    holdToSaveStore,
    viewStore,
  } from "../stores";
  import { midiManager } from "../midi/midiManager";
  import Icon from "./Icon.svelte";

  onMount(() => {
    midiManager.initMidi();
  });

  function handleInputSelect(e: Event) {
    const target = e.target as HTMLSelectElement;
    midiManager.selectInput(target.value);
  }

  function handleOutputSelect(e: Event) {
    const target = e.target as HTMLSelectElement;
    midiManager.selectOutput(target.value);
  }

  function handleRefreshMidi() {
    midiManager.rescanPorts();
  }

  // Main options menu, opened from the badge
  let optionsOpen = $state(false);
  let brandEl: HTMLDivElement;
  // OS display scaling x browser zoom, read when the menu opens
  let detectedScale = $state(100);
  const finePointer = window.matchMedia?.("(pointer: fine)").matches ?? true;

  function toggleOptions() {
    optionsOpen = !optionsOpen;
    if (optionsOpen) detectedScale = Math.round((window.devicePixelRatio || 1) * 100);
  }

  // App zoom slider (percent). Snaps to common values when within ZOOM_SNAP_RANGE of them,
  // any whole percent in between is allowed. Double-click resets, the readout can be typed in.
  const ZOOM_SNAP_POINTS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200];
  const ZOOM_SNAP_RANGE = 2;
  const zoomPercent = $derived(Math.round($uiZoomStore * 100));
  let zoomText = $state("");
  let zoomEditing = $state(false);
  // While the slider is dragged its value is only previewed, and applied on release: zooming
  // live would resize the slider under the pointer and make the drag jump.
  let zoomDragValue = $state<number | null>(null);
  const shownZoomPercent = $derived(zoomDragValue ?? zoomPercent);

  function clampZoomPercent(percent: number, snap: boolean) {
    let value = Math.round(
      Math.min(UI_ZOOM_MAX * 100, Math.max(UI_ZOOM_MIN * 100, percent)),
    );
    if (snap) {
      const near = ZOOM_SNAP_POINTS.find((p) => Math.abs(p - value) <= ZOOM_SNAP_RANGE);
      if (near !== undefined) value = near;
    }
    return value;
  }

  function handleZoomSliderInput(e: Event) {
    zoomDragValue = clampZoomPercent(Number((e.target as HTMLInputElement).value), true);
  }

  function handleZoomSliderChange() {
    if (zoomDragValue !== null) uiZoomStore.set(zoomDragValue / 100);
    zoomDragValue = null;
  }

  function resetZoom() {
    uiZoomStore.set(UI_ZOOM_DEFAULT);
  }

  function startZoomEdit(e: FocusEvent) {
    zoomEditing = true;
    zoomText = String(zoomPercent);
    // Select after Svelte has written the text in
    requestAnimationFrame(() => (e.target as HTMLInputElement).select());
  }

  function commitZoomEdit() {
    const typed = parseFloat(zoomText);
    if (Number.isFinite(typed)) uiZoomStore.set(clampZoomPercent(typed, false) / 100);
    zoomEditing = false;
  }

  function handleZoomKeydown(e: KeyboardEvent) {
    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
    else if (e.key === "Escape") {
      e.stopPropagation(); // cancel the edit only, keep the menu open
      zoomEditing = false;
      (e.target as HTMLInputElement).blur();
    }
  }

  function openFirmwareUpdate() {
    optionsOpen = false;
    isFirmwareModalOpen.set(true);
  }

  // Return to factory settings
  let resetState = $state<"closed" | "confirm" | "working" | "ok" | "failed" | "no answer">("closed");

  function openReset() {
    optionsOpen = false;
    resetState = "confirm";
  }

  async function confirmReset() {
    resetState = "working";
    viewStore.set("pattern");
    resetState = await midiManager.factoryReset();
  }

  function handleWindowPointerDown(e: PointerEvent) {
    if (optionsOpen && !brandEl.contains(e.target as Node)) optionsOpen = false;
  }

  function handleWindowKeydown(e: KeyboardEvent) {
    if (e.key === "Escape" && resetState !== "closed" && resetState !== "working") resetState = "closed";
    if (optionsOpen && e.key === "Escape" && !zoomEditing) optionsOpen = false;
  }
</script>

<svelte:window
  onpointerdown={handleWindowPointerDown}
  onkeydown={handleWindowKeydown}
/>

<header class="navbar">
  <!-- Brand / Title -->
  <div class="brand" bind:this={brandEl}>
    <button
      class="brand-badge"
      class:open={optionsOpen}
      title="Options"
      aria-haspopup="true"
      aria-expanded={optionsOpen}
      onclick={toggleOptions}
    >
      EDITOR
    </button>
    {#if optionsOpen}
      <div class="options-menu" role="menu">
        <div class="options-heading">OPTIONS</div>
        <div class="options-section">
          <div class="options-section-title">DISPLAY</div>
          <label class="option-row" class:disabled={!finePointer}>
            <input
              type="checkbox"
              bind:checked={$ignoreOsScalingStore}
              disabled={!finePointer}
            />
            <span class="option-text">
              <span class="option-label">Ignore Windows display scaling</span>
              <span class="option-hint">
                {#if finePointer}
                  Sizes the app by the monitor's real pixels, as on a 100% scaled
                  display. Also cancels browser zoom while on. Detected scale: {detectedScale}%.
                {:else}
                  Desktop only.
                {/if}
              </span>
            </span>
          </label>
          <div class="zoom-row">
            <div class="zoom-header">
              <label class="option-label" for="app-zoom-slider">App zoom</label>
              <input
                class="zoom-value"
                type="text"
                inputmode="decimal"
                aria-label="App zoom percent"
                title="Click to type a zoom percent"
                value={zoomEditing ? zoomText : `${shownZoomPercent}%`}
                oninput={(e) => (zoomText = (e.target as HTMLInputElement).value)}
                onfocus={startZoomEdit}
                onblur={commitZoomEdit}
                onkeydown={handleZoomKeydown}
              />
            </div>
            <input
              id="app-zoom-slider"
              class="zoom-slider"
              type="range"
              min={UI_ZOOM_MIN * 100}
              max={UI_ZOOM_MAX * 100}
              step="1"
              value={shownZoomPercent}
              title="Double-click to reset to {Math.round(UI_ZOOM_DEFAULT * 100)}%"
              oninput={handleZoomSliderInput}
              onchange={handleZoomSliderChange}
              ondblclick={resetZoom}
            />
            <span class="option-hint">
              Snaps to common sizes. Double-click to reset to {Math.round(
                UI_ZOOM_DEFAULT * 100,
              )}%.
            </span>
          </div>
        </div>
        <div class="options-section">
          <div class="options-section-title">SYNTH PLAYER PRESETS</div>
          <PresetFiles />
        </div>
        <div class="options-section">
          <div class="options-section-title">RND BUTTON</div>
          <label class="option-row" class:disabled={$holdToSaveStore === null}>
            <input
              type="checkbox"
              checked={$holdToSaveStore ?? false}
              disabled={$holdToSaveStore === null}
              onchange={(e) =>
                midiManager.setHoldToSave((e.target as HTMLInputElement).checked)}
            />
            <span class="option-text">
              <span class="option-label">Hold for 5 seconds to save</span>
              <span class="option-hint">
                {#if $holdToSaveStore === null}
                  {$connectedFirmware
                    ? "Needs editor patch 2 on the RND."
                    : "Connect the RND to change this."}
                {:else}
                  On: a short press starts a new pattern when you let go. Holding
                  saves the playing pattern on the RND until it is next connected
                  to the editor. Off: a press starts a new pattern at once.
                {/if}
              </span>
            </span>
          </label>
        </div>
        <button
          type="button"
          class="reset-btn"
          disabled={$holdToSaveStore === null}
          title={$holdToSaveStore === null ? "Needs an RND with editor patch 2" : undefined}
          onclick={openReset}
        >
          RETURN TO FACTORY SETTINGS
        </button>
        <button type="button" class="firmware-btn" onclick={openFirmwareUpdate}>
          UPDATE FIRMWARE
        </button>
      </div>
    {/if}
    <div class="brand-text">
      <span class="brand-title">RND by CYMA FORMA & BAMBOUNOU</span>
      <span class="brand-sub">PATCH LIBRARIAN & EDITOR</span>
    </div>
  </div>

  <div class="view-switch" role="group" aria-label="View">
    <button
      type="button"
      class:active={$viewStore === "pattern"}
      aria-pressed={$viewStore === "pattern"}
      onclick={() => viewStore.set("pattern")}>PATTERN</button
    >
    <button
      type="button"
      class:active={$viewStore === "synth"}
      aria-pressed={$viewStore === "synth"}
      onclick={() => viewStore.set("synth")}>SYNTH PLAYER</button
    >
  </div>

  <!-- Center: Large Patch Name -->
  <div class="navbar-center-patch">
    <h2 class="patch-heading">
      {$viewStore === "synth"
        ? "Synth Player"
        : $selectedPatch
        ? $selectedPatch.name
        : "No Patch Selected (Press Trigger or Row)"}
    </h2>
  </div>

  <!-- Furthest right & right-justified: MIDI Device Selectors -->
  <div
    class="midi-selectors"
    class:unconnected={!$midiStore.selectedInputId ||
      !$midiStore.selectedOutputId}
  >
    <!-- Input Selector -->
    <div class="selector-group">
      <label for="midi-in-select">MIDI IN</label>
      <select
        id="midi-in-select"
        value={$midiStore.selectedInputId}
        onchange={handleInputSelect}
      >
        <option value="">(None)</option>
        {#each $midiStore.inputPorts as port}
          <option value={port.id}>{port.name}</option>
        {/each}
      </select>
    </div>

    <!-- Output Selector -->
    <div class="selector-group">
      <label for="midi-out-select">MIDI OUT</label>
      <select
        id="midi-out-select"
        value={$midiStore.selectedOutputId}
        onchange={handleOutputSelect}
      >
        <option value="">(None)</option>
        {#each $midiStore.outputPorts as port}
          <option value={port.id}>{port.name}</option>
        {/each}
      </select>
    </div>

    <!-- Refresh Ports Button -->
    <button
      class="icon-btn"
      title="Rescan MIDI Ports (retries MIDI permission if it was denied)"
      onclick={handleRefreshMidi}
    >
      <Icon name="refresh" size={14} />
    </button>
  </div>
</header>

{#if resetState !== "closed"}
  <div class="reset-backdrop">
    <div class="reset-dialog" role="dialog" aria-modal="true" aria-labelledby="reset-title">
      <h3 id="reset-title">Return to factory settings</h3>
      {#if resetState === "confirm" || resetState === "working"}
        <p>
          This undoes the changes the editor made on your RND: levels, reverb,
          mutes, key and scale, pattern types and the button setting.
        </p>
        <p class="reset-warning">
          Patterns still saved on the RND are erased and cannot be recovered.
          Your library in this editor stays.
        </p>
      {:else if resetState === "ok"}
        <p>Done. Your RND is back to its factory settings.</p>
      {:else if resetState === "failed"}
        <p class="reset-warning">
          The settings were reset, but the patterns saved on the RND could not be
          erased. Unplug the RND, plug it in and try again.
        </p>
      {:else}
        <p class="reset-warning">
          The RND did not answer, so it may not have been reset. Check the cable
          and try again.
        </p>
      {/if}
      <details>
        <summary>To remove the editor's firmware too</summary>
        <ol>
          <li>Unplug the RND. Hold its BOOT button while plugging it in.</li>
          <li>
            Open <a href="https://updater.cymaforma.com/" target="_blank" rel="noopener noreferrer"
              >Cyma Forma's updater</a
            > and install the official firmware v1.4.
          </li>
        </ol>
      </details>
      <div class="reset-actions">
        {#if resetState === "confirm" || resetState === "working"}
          <button type="button" class="reset-cancel" disabled={resetState === "working"} onclick={() => (resetState = "closed")}
            >CANCEL</button
          >
          <button type="button" class="reset-confirm" disabled={resetState === "working"} onclick={confirmReset}
            >{resetState === "working" ? "RESETTING…" : "RESET THE RND"}</button
          >
        {:else}
          <button type="button" class="reset-cancel" onclick={() => (resetState = "closed")}>CLOSE</button>
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  .navbar {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    background: var(--bg-panel);
    border-bottom: 2px solid var(--border-box);
    padding: 7px 20px;
    color: #dadaf8;
    font-family: "Space Grotesk", system-ui, sans-serif;
    user-select: none;
    box-shadow: var(--box-shadow-panel);
    z-index: 50;
  }

  .brand {
    min-width: 84px;
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .brand-badge {
    flex-shrink: 0;
    background: var(--color-accent);
    color: var(--on-accent);
    font-family: "Chakra Petch", monospace;
    font-weight: 800;
    font-size: 15px;
    padding: 3px 8px;
    border-radius: 3px;
    letter-spacing: 1px;
    height: 26px;
    box-sizing: border-box;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    cursor: pointer;
    transition:
      background 0.15s ease,
      color 0.15s ease;
  }

  .brand-badge:hover,
  .brand-badge.open {
    background: #ffffff;
    color: #000000;
  }

  .options-menu {
    position: absolute;
    top: calc(100% + 10px);
    left: 0;
    width: 300px;
    background: var(--bg-panel);
    border: 1px solid var(--color-accent);
    border-radius: 4px;
    box-shadow:
      var(--box-shadow-panel),
      0 8px 24px rgba(0, 0, 0, 0.5);
    padding: 12px;
    z-index: 100;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .options-heading {
    font-family: "Chakra Petch", monospace;
    font-weight: 700;
    font-size: 13px;
    letter-spacing: 1.5px;
    color: var(--color-accent-text);
  }

  .options-section {
    display: flex;
    flex-direction: column;
    gap: 6px;
    background: var(--bg-sub-box);
    border: 1px solid var(--border-subtle);
    border-radius: 4px;
    padding: 8px 10px;
  }

  .options-section-title {
    font-family: "Chakra Petch", monospace;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 1px;
    color: #9898d5;
  }

  .option-row {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    cursor: pointer;
  }

  .option-row.disabled {
    cursor: default;
    opacity: 0.5;
  }

  .option-row input {
    margin: 2px 0 0;
    accent-color: var(--color-accent);
    cursor: inherit;
  }

  .option-text {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .option-label {
    font-size: 12px;
    font-weight: 600;
    color: #dadaf8;
  }

  .zoom-row {
    display: flex;
    flex-direction: column;
    gap: 5px;
    margin-top: 6px;
    padding-top: 8px;
    border-top: 1px solid var(--border-subtle);
  }

  .zoom-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .zoom-value {
    width: 56px;
    background: var(--bg-surface);
    color: var(--color-accent-text);
    border: 1px solid var(--border-box);
    border-radius: 3px;
    padding: 2px 6px;
    font-family: "JetBrains Mono", monospace;
    font-size: 11px;
    text-align: right;
    outline: none;
    cursor: text;
  }

  .zoom-value:focus {
    border-color: var(--color-accent);
  }

  .zoom-slider {
    width: 100%;
    margin: 0;
    accent-color: var(--color-accent);
    cursor: pointer;
  }

  .firmware-btn {
    background: var(--color-accent);
    color: var(--on-accent);
    border: none;
    border-radius: 4px;
    padding: 8px 10px;
    font-family: "Chakra Petch", monospace;
    font-size: 12px;
    font-weight: 800;
    letter-spacing: 1px;
    cursor: pointer;
    transition:
      background 0.15s ease,
      color 0.15s ease;
  }

  .firmware-btn:hover {
    background: #ffffff;
    color: #000000;
  }

  .option-hint {
    font-size: 10px;
    line-height: 1.4;
    color: #d7d7ef;
  }

  .brand-text {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .brand-title {
    font-family: "Chakra Petch", monospace;
    font-weight: 700;
    font-size: 13px;
    letter-spacing: 1.5px;
    color: #ffffff;
  }

  .brand-sub {
    font-size: 10px;
    color: #9898d5;
    letter-spacing: 0.8px;
    font-weight: 500;
  }

  .midi-selectors {
    display: flex;
    align-items: center;
    gap: 12px;
    background: var(--bg-sub-box);
    padding: 6px 12px;
    border-radius: 4px;
    border: 1px solid var(--border-subtle);
    transition: all 0.2s ease;
    margin-left: auto;
    flex-shrink: 0;
  }

  .midi-selectors.unconnected {
    border-color: var(--color-accent);
    box-shadow: 0 0 10px var(--color-accent-glow);
    animation: midi-warning-pulse 2.2s infinite ease-in-out;
  }

  @keyframes midi-warning-pulse {
    0%,
    100% {
      border-color: var(--color-accent);
      box-shadow: 0 0 6px var(--color-accent-glow);
    }
    50% {
      border-color: var(--color-accent-light);
      box-shadow: 0 0 14px var(--color-accent-glow);
    }
  }

  .selector-group {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .selector-group label {
    font-family: "Chakra Petch", monospace;
    font-size: 11px;
    font-weight: 700;
    color: var(--color-accent-text);
    letter-spacing: 0.5px;
    transition: color 0.15s ease;
  }

  .selector-group select {
    background: var(--bg-surface);
    color: #b9b9f3;
    border: 1px solid var(--border-box);
    padding: 4px 8px;
    font-size: 11px;
    font-family: "JetBrains Mono", monospace;
    border-radius: 3px;
    max-width: 170px;
    outline: none;
    cursor: pointer;
  }

  .selector-group select:focus {
    border-color: var(--color-accent);
  }

  .icon-btn {
    background: var(--bg-surface);
    border: 1px solid var(--border-box);
    color: #d7d7ef;
    border-radius: 3px;
    padding: 4px 6px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .icon-btn:hover:not(:disabled) {
    color: var(--color-accent-text);
    border-color: var(--color-accent);
  }

  .navbar-center-patch {
    /* takes the room the buttons and selectors leave, and shortens before it would cover them */
    flex: 1 1 0;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 12px;
    min-width: 0;
    pointer-events: auto;
  }

  .patch-heading {
    margin: 0;
    font-family: "Chakra Petch", monospace;
    font-size: 32px;
    font-weight: 700;
    line-height: 36px;
    color: #f7f7fe;
    letter-spacing: 0.8px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .view-switch {
    display: flex;
    flex-shrink: 0;
    gap: 4px;
  }

  .view-switch button {
    height: 26px;
    padding: 0 10px;
    border: 1px solid var(--border-box);
    border-radius: 3px;
    background: var(--bg-surface);
    color: #d7d7ef;
    font-family: "Chakra Petch", monospace;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.5px;
    white-space: nowrap;
    cursor: pointer;
  }

  .view-switch button:hover {
    color: #ffffff;
    border-color: var(--border-hover);
  }

  .view-switch button.active {
    border-color: var(--color-accent);
    color: var(--color-accent-text);
  }

  .reset-btn {
    padding: 8px 10px;
    border: 1px solid var(--border-hover);
    border-radius: 4px;
    background: var(--bg-surface);
    color: #dadaf8;
    font-family: "Chakra Petch", monospace;
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 1px;
    cursor: pointer;
  }

  .reset-btn:hover:not(:disabled) {
    border-color: #ffffff;
    color: #ffffff;
  }

  .reset-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .reset-backdrop {
    position: fixed;
    inset: 0;
    z-index: 200;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(0, 0, 0, 0.65);
  }

  .reset-dialog {
    width: 420px;
    max-width: calc(100% - 32px);
    padding: 18px 20px;
    border: 1px solid var(--border-hover);
    border-radius: 6px;
    background: var(--bg-panel);
    color: #b9b9f3;
    font-size: 13px;
    line-height: 1.5;
    user-select: text;
  }

  .reset-dialog h3 {
    margin: 0 0 10px;
    font-family: "Chakra Petch", monospace;
    font-size: 16px;
    color: #ffffff;
  }

  .reset-dialog p {
    margin: 0 0 10px;
  }

  .reset-dialog .reset-warning {
    color: var(--color-accent-text);
  }

  .reset-dialog summary {
    cursor: pointer;
    color: #d7d7ef;
  }

  .reset-dialog ol {
    margin: 6px 0 0;
    padding-left: 20px;
  }

  .reset-dialog a {
    color: var(--color-accent-text);
  }

  .reset-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 16px;
  }

  .reset-actions button {
    padding: 8px 14px;
    border: 1px solid var(--border-hover);
    border-radius: 4px;
    background: var(--bg-surface);
    color: #dadaf8;
    font-family: "Chakra Petch", monospace;
    font-size: 12px;
    font-weight: 700;
    cursor: pointer;
  }

  .reset-actions .reset-confirm {
    border-color: var(--color-accent);
    background: var(--color-accent);
    color: var(--on-accent);
  }

  .reset-actions button:disabled {
    opacity: 0.6;
    cursor: default;
  }
</style>
