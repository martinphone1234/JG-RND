<script lang="ts">
  import Navbar from "./lib/components/Navbar.svelte";
  import Librarian from "./lib/components/Librarian.svelte";
  import PatchEditor from "./lib/components/PatchEditor.svelte";
  import SynthPlayer from "./lib/components/SynthPlayer.svelte";
  import Disclaimer from "./lib/components/Disclaimer.svelte";
  import FirmwareModal from "./lib/components/FirmwareModal.svelte";
  import {
    midiStore,
    midiActivityStore,
    connectedFirmware,
    isDisclaimerOpen,
    isFirmwareModalOpen,
    viewStore,
  } from "./lib/stores";
  import { LATEST_FIRMWARE_STRING } from "./lib/types";
</script>

<div class="app-layout">
  <!-- Top Control Toolbar -->
  <Navbar />

  <!-- Main Split Workstation -->
  <main class="workbench">
    <!-- Left Panel: Librarian -->
    <aside class="panel-left">
      <Librarian />
    </aside>

    <!-- Right Panel: Patch Editor & Hardware Controls -->
    <section class="panel-right">
      <!-- Stays in place under the player: it also works out the size of the whole app -->
      <div class="pattern-view" inert={$viewStore === "synth"}>
        <PatchEditor />
      </div>
      {#if $viewStore === "synth"}
        <SynthPlayer />
      {/if}
    </section>
  </main>


  <!-- Industrial Chassis Footer / Status Bar -->
  <footer class="status-bar">
    <div class="status-left">
      <span class="status-tag"
        >Knowledge is Porridge</span
      >
      <span class="status-meta">
        <a
          href="https://github.com/jgharding/JG-RND"
          target="_blank"
          rel="noopener noreferrer"
          class="status-link">MOC VERSION OF JG-RND</a
        >
        <button type="button" class="risk-link" onclick={() => isDisclaimerOpen.set(true)}
          >DISCLAIMER</button
        >
      </span>
    </div>

    <div class="status-center">
      <div class="telemetry">
        <div class="led-block" title="Transmission (TX)">
          <span class="led-label">TX</span>
          <span class="led led-tx" class:active={$midiActivityStore.tx}></span>
        </div>

        <div class="led-block" title="Reception (RX)">
          <span class="led-label">RX</span>
          <span class="led led-rx" class:active={$midiActivityStore.rx}></span>
        </div>

        <div class="connection-status">
          <span
            class="status-dot"
            class:connected={$midiStore.selectedInputId && $midiStore.selectedOutputId}
          ></span>
          <span class="status-text">{$midiStore.statusText}</span>
        </div>
      </div>
    </div>

    <div class="status-right">
      {#if $connectedFirmware}
        {#if $connectedFirmware.needsUpdate}
          <button
            type="button"
            class="status-update-btn"
            onclick={() => isFirmwareModalOpen.set(true)}
            title="Open the firmware patcher"
          >
            <span class="pulse-dot"></span>
            PATCH AVAILABLE: {$connectedFirmware.versionString} → {LATEST_FIRMWARE_STRING}
          </button>
        {:else}
          <span class="status-info"
            >FIRMWARE: {$connectedFirmware.versionString} (LATEST)</span
          >
        {/if}
      {:else}
        <span class="status-info"
          >FOR FIRMWARE: {LATEST_FIRMWARE_STRING}</span
        >
      {/if}
    </div>
  </footer>

  <!-- Firmware patcher (opened from UPDATE FIRMWARE in the options menu, or the status bar) -->
  <FirmwareModal />
  <Disclaimer />
</div>

<style>
  .risk-link {
    margin-left: 10px;
    padding: 0;
    border: none;
    background: none;
    color: var(--color-accent-text);
    font: inherit;
    text-decoration: underline;
    cursor: pointer;
  }

  .app-layout {
    display: flex;
    flex-direction: column;
    /* Viewport units ignore the root zoom, so divide by it to fill the window exactly */
    width: calc(100vw / (var(--ui-scale) * var(--app-scale) * var(--os-scale)));
    height: calc(100vh / (var(--ui-scale) * var(--app-scale) * var(--os-scale)));
    overflow: hidden;
    /* Breakpoints below use this container (in scaled px) instead of the raw window width */
    container: app / inline-size;
    background: var(--bg-app);
  }

  .workbench {
    flex: 1;
    display: grid;
    grid-template-columns: 510px 1fr;
    min-height: 0; /* Important for flex/grid overflow scrolling */
    background: var(--bg-workbench);
  }

  @container app (max-width: 1180px) {
    .workbench {
      grid-template-columns: 460px 1fr;
    }
  }

  @container app (max-width: 860px) {
    .workbench {
      grid-template-columns: 1fr;
      grid-template-rows: 350px 1fr;
    }
  }

  .panel-left {
    min-height: 0;
    height: 100%;
    overflow: hidden;
  }

  .pattern-view {
    height: 100%;
  }

  .panel-right {
    position: relative;
    min-height: 0;
    height: 100%;
    overflow: hidden;
  }

  .status-bar {
    position: relative;
    height: 28px;
    background: var(--bg-app);
    border-top: 1px solid var(--border-subtle);
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 16px;
    font-family: "JetBrains Mono", monospace;
    font-size: 10px;
    color: #9292d3;
    user-select: none;
    z-index: 40;
  }

  .status-left {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .status-tag {
    background: var(--bg-surface);
    color: var(--color-accent);
    font-weight: 700;
    padding: 1px 6px;
    border-radius: 2px;
    font-size: 9px;
  }

  .status-link {
    color: #9292d3;
    text-decoration: none;
    transition: color 0.15s ease;
  }

  .status-link:hover {
    color: var(--color-accent-text);
    text-decoration: underline;
  }

  .status-center {
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .telemetry {
    display: flex;
    align-items: center;
    gap: 12px;
    background: #15152d;
    padding: 2px 10px;
    border-radius: 4px;
    border: 1px solid #212145;
    height: 21px;
    box-sizing: border-box;
  }

  .led-block {
    display: flex;
    align-items: center;
    gap: 5px;
  }

  .led-label {
    font-family: "Chakra Petch", monospace;
    font-size: 9px;
    font-weight: 700;
    color: #9292d3;
    line-height: 1;
  }

  .led {
    width: 6.5px;
    height: 6.5px;
    border-radius: 50%;
    background: #252550;
    border: 1px solid #303058;
    transition: all 0.08s ease;
  }

  .led-tx.active {
    background: var(--color-accent);
    border-color: var(--color-accent-light);
    box-shadow: 0 0 6px var(--color-accent-glow);
  }

  .led-rx.active {
    background: #00e676;
    border-color: #69f0ae;
    box-shadow: 0 0 6px #00e676;
  }

  .connection-status {
    display: flex;
    align-items: center;
    gap: 6px;
    padding-left: 8px;
    border-left: 1px solid #222249;
  }

  .status-dot {
    width: 6.5px;
    height: 6.5px;
    border-radius: 50%;
    background: #e53e3e;
    box-shadow: 0 0 5px #e53e3e;
  }

  .status-dot.connected {
    background: #00e676;
    box-shadow: 0 0 6px rgba(0, 230, 118, 0.6);
  }


  .status-text {
    font-family: "JetBrains Mono", monospace;
    font-size: 9.5px;
    font-weight: 600;
    color: #c9c9e9;
    letter-spacing: 0.5px;
    line-height: 1;
  }

  .status-right {
    color: #9292d3;
    display: flex;
    align-items: center;
    gap: 10px;
  }


  /* Firmware Update Badge */
  .status-update-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: rgba(255, 183, 77, 0.15);
    border: 1px solid #ffb74d;
    color: #ffb74d;
    font-family: var(--font-mono);
    font-size: 0.65rem;
    font-weight: 700;
    letter-spacing: 0.05em;
    padding: 2px 8px;
    border-radius: 4px;
    cursor: pointer;
    text-decoration: none;
    transition: all 0.2s ease;
  }

  .status-update-btn:hover {
    background: #ffb74d;
    color: #000;
  }

  .pulse-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #ffb74d;
    animation: pulse 1.5s infinite;
  }

  @keyframes pulse {
    0% {
      opacity: 0.4;
      transform: scale(0.9);
    }
    50% {
      opacity: 1;
      transform: scale(1.2);
    }
    100% {
      opacity: 0.4;
      transform: scale(0.9);
    }
  }
</style>
