<script lang="ts">
  // EXPORT and IMPORT of the synth player's presets, in the EDITOR menu and beside the presets
  import { exportPresets, importPresets, presetsStore } from "../midi/synths";

  let fileInput: HTMLInputElement;
  let result = $state("");

  async function importFile() {
    const file = fileInput.files?.[0];
    if (!file) return;
    result = importPresets(await file.text().catch(() => ""));
    fileInput.value = ""; // so that the same file can be chosen again
  }
</script>

<div class="files">
  <button type="button" onclick={() => fileInput.click()}>IMPORT PRESETS</button>
  <button type="button" disabled={$presetsStore.length === 0} onclick={() => { exportPresets(); result = ""; }}>EXPORT PRESETS</button>
  <input bind:this={fileInput} type="file" accept=".json,application/json" aria-label="Preset file" onchange={importFile} hidden />
</div>
<p class="result" role="status">{result}</p>

<style>
  .files {
    display: flex;
    gap: 6px;
  }

  button {
    flex: 1;
    padding: 6px 8px;
    border: 1px solid var(--border-box);
    border-radius: 4px;
    background: var(--bg-surface);
    color: var(--color-text-main);
    font-size: 11px;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
  }

  button:hover:not(:disabled) {
    border-color: var(--color-accent);
  }

  button:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .result {
    margin: 6px 0 0;
    font-size: 11px;
    line-height: 1.4;
    color: var(--color-text-soft);
  }

  .result:empty {
    display: none;
  }
</style>
