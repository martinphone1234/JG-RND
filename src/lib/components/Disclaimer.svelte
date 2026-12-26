<script lang="ts">
  import { onMount } from "svelte";
  import { isDisclaimerOpen } from "../stores";

  // Raise the number when the text changes in substance, so that everyone sees it again
  const ACCEPTED_KEY = "rnd_disclaimer_accepted";
  const VERSION = "1";

  let dialog: HTMLDialogElement;
  let accepted = $state(true);

  onMount(() => {
    try {
      accepted = window.localStorage.getItem(ACCEPTED_KEY) === VERSION;
    } catch {
      accepted = false;
    }
    if (!accepted) isDisclaimerOpen.set(true);
  });

  $effect(() => {
    if ($isDisclaimerOpen && !dialog.open) dialog.showModal();
    else if (!$isDisclaimerOpen && dialog.open) dialog.close();
  });

  function accept() {
    accepted = true;
    try {
      window.localStorage.setItem(ACCEPTED_KEY, VERSION);
    } catch {
      // it is shown again next time
    }
    isDisclaimerOpen.set(false);
  }
</script>

<!-- Until it is accepted, Escape does not close it -->
<dialog
  bind:this={dialog}
  aria-labelledby="disclaimer-title"
  onkeydown={(e) => e.stopPropagation()}
  oncancel={(e) => {
    if (!accepted) e.preventDefault();
  }}
  onclose={() => {
    if (accepted) isDisclaimerOpen.set(false);
    else dialog.showModal();
  }}
>
  <h2 id="disclaimer-title">Use at your own risk</h2>
  <div class="text">
    <p>
      <strong>You use this editor, and install its firmware patch, entirely at your own risk.</strong>
      If you do not accept that, close this page and do not flash your RND.
    </p>
    <ul>
      <li>
        <strong>Unofficial.</strong> An independent hobby project, not made, endorsed or supported by Cyma
        Forma, Bambounou or the author of JG-RND. Do not contact them for help with it.
      </li>
      <li>
        <strong>Firmware.</strong> Flashing can fail and leave your RND not working, temporarily or
        permanently. You can normally return to the official firmware, but that is not guaranteed. It may
        affect your warranty.
      </li>
      <li>
        <strong>Your data.</strong> The editor changes settings on your RND and can delete patterns saved on
        it. Your library and presets are kept only in this browser or app and can be lost: export your library regularly.
      </li>
      <li>
        <strong>Loud sound.</strong> The sound can become loud suddenly. Turn the volume down first, above all
        with headphones: loud sound can damage your hearing and your equipment.
      </li>
      <li>
        <strong>Little testing.</strong> It has been checked by hand on one RND. Yours may behave differently.
      </li>
      <li>
        <strong>No warranty, no liability.</strong> Everything is provided "as is", without warranty of any
        kind. To the fullest extent permitted by law, the authors and contributors are not liable for any
        damage or loss from using it, including damage to an RND or other equipment, lost data, loss of
        warranty and hearing damage. Rights that cannot be limited by law where you live are not affected.
      </li>
    </ul>
  </div>
  <button type="button" onclick={accept}>
    {accepted ? "CLOSE" : "I UNDERSTAND AND ACCEPT THE RISK"}
  </button>
</dialog>

<style>
  dialog {
    margin: auto;
    width: 600px;
    max-width: calc(100% - 32px);
    max-height: calc(100% - 32px);
    padding: 20px 22px;
    border: 1px solid var(--color-accent);
    border-radius: 6px;
    background: var(--bg-panel);
    color: #b9b9f3;
    font-family: "Space Grotesk", system-ui, sans-serif;
    font-size: 13px;
    line-height: 1.5;
  }

  dialog[open] {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  dialog::backdrop {
    background: rgba(0, 0, 0, 0.8);
  }

  h2 {
    margin: 0;
    font-family: "Chakra Petch", monospace;
    font-size: 20px;
    color: var(--color-accent-text);
  }

  .text {
    min-height: 0;
    overflow: auto;
    user-select: text;
  }

  p {
    margin: 0 0 10px;
  }

  ul {
    margin: 0;
    padding-left: 18px;
  }

  li {
    margin-bottom: 7px;
  }

  strong {
    color: #ffffff;
  }

  button {
    align-self: flex-end;
    padding: 9px 16px;
    border: none;
    border-radius: 4px;
    background: var(--color-accent);
    color: var(--on-accent);
    font-family: "Chakra Petch", monospace;
    font-size: 13px;
    font-weight: 700;
    cursor: pointer;
  }
</style>
