<script lang="ts">
  interface Props {
    label: string;
    cc?: number;
    tag?: string; // shown instead of the CC number for controls that are not a CC
    value: number;
    defaultValue?: number;
    min?: number;
    max?: number;
    formatValue?: (val: number) => string | number;
    onchange?: (val: number) => void;
    borderless?: boolean;
  }

  let {
    label,
    cc,
    tag,
    value = $bindable(100),
    defaultValue = 100,
    min = 0,
    max = 127,
    formatValue,
    onchange,
    borderless = false,
  }: Props = $props();

  let isDragging = $state(false);
  let startY = 0;
  let startVal = 0;

  // Calculate arc and pointer angle (-135deg to +135deg, total 270deg)
  const ratio = $derived(
    Math.max(0, Math.min(1, (value - min) / (max - min || 1))),
  );
  const angle = $derived(-135 + ratio * 270);

  // The 270 degree ring is 100 units long (pathLength 400 / 3 for the full circle)
  const defaultAngle = $derived(
    -135 + Math.max(0, Math.min(1, (defaultValue - min) / (max - min || 1))) * 270,
  );

  // The value is written inside the dial, smaller when it is long
  const text = $derived(String(formatValue ? formatValue(value) : value));
  const textSize = $derived(text.length <= 3 ? 17 : text.length <= 4 ? 14.5 : text.length <= 5 ? 12 : text.length <= 7 ? 9.5 : 8.5);

  // Changed state: true if knob has deviated from its patch default
  const isChanged = $derived(
    defaultValue !== undefined && value !== defaultValue,
  );

  function updateValue(newVal: number) {
    const clamped = Math.max(min, Math.min(max, Math.round(newVal)));
    if (clamped !== value) {
      value = clamped;
      onchange?.(clamped);
    }
  }

  function handlePointerDown(e: PointerEvent) {
    e.preventDefault();
    isDragging = true;
    startY = e.clientY;
    startVal = value;

    const onPointerMove = (moveEvent: PointerEvent) => {
      const deltaY = startY - moveEvent.clientY; // drag up increases
      const sensitivity = (max - min) / 120; // 120px drag covers full range
      updateValue(startVal + deltaY * sensitivity);
    };

    const onPointerUp = () => {
      isDragging = false;
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
  }

  function handleWheel(e: WheelEvent) {
    e.preventDefault();
    const step = max - min > 50 ? 2 : 1;
    if (e.deltaY < 0) {
      updateValue(value + step);
    } else {
      updateValue(value - step);
    }
  }

  function handleDblClick() {
    updateValue(defaultValue);
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.key === "ArrowUp" || e.key === "ArrowRight") {
      e.preventDefault();
      updateValue(value + 1);
    } else if (e.key === "ArrowDown" || e.key === "ArrowLeft") {
      e.preventDefault();
      updateValue(value - 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      updateValue(min);
    } else if (e.key === "End") {
      e.preventDefault();
      updateValue(max);
    }
  }
</script>

<div
  class="knob-container"
  class:borderless
  class:dragging={isDragging}
  class:is-changed={isChanged || isDragging}
  role="slider"
  tabindex="0"
  aria-label="{label}{cc !== undefined ? ` (CC ${cc})` : ''}"
  aria-valuenow={value}
  aria-valuemin={min}
  aria-valuemax={max}
  aria-valuetext={text}
  onpointerdown={handlePointerDown}
  onwheel={handleWheel}
  ondblclick={handleDblClick}
  onkeydown={handleKeyDown}
  title="{label}{cc !== undefined ? ` (MIDI CC ${cc})` : ''} - Drag up/down or scroll. Double-click to reset."
>
  <span class="knob-label">{label}</span>

  <svg class="dial" viewBox="0 0 64 60" aria-hidden="true">
    <circle class="ring" cx="32" cy="32" r="25" pathLength="133.333" stroke-dasharray="100 133.333" transform="rotate(135 32 32)" />
    {#if ratio > 0}
      <circle class="ring ring-value" cx="32" cy="32" r="25" pathLength="133.333" stroke-dasharray="{ratio * 100} 133.333" transform="rotate(135 32 32)" />
    {/if}
    <!-- Where the patch had this control -->
    <line class="default-mark" x1="32" y1="0.5" x2="32" y2="3.5" transform="rotate({defaultAngle} 32 32)" />
    <!-- Pointer -->
    <line class="pointer" x1="32" y1="3.5" x2="32" y2="12.5" transform="rotate({angle} 32 32)" />
    <text class="value" x="32" y="32" font-size={textSize}>{text}</text>
  </svg>

  {#if tag || cc !== undefined}
    <span class="knob-cc">{tag ?? `CC ${cc}`}</span>
  {/if}
</div>

<style>
  .knob-container {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
    padding: 7px 5px 6px;
    background: var(--bg-sub-box);
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    user-select: none;
    cursor: ns-resize;
    outline: none;
    transition: border-color 0.15s ease;
    min-width: 80px;
    line-height: 1;
  }

  .knob-container.borderless {
    background: transparent;
    border-color: transparent;
    padding: 0;
    min-width: unset;
  }

  .knob-container:not(.borderless):hover {
    border-color: var(--border-hover);
  }

  .knob-container.is-changed:not(.borderless) {
    border-color: var(--color-changed-dark);
  }

  .knob-container:focus-visible {
    outline: 2px solid var(--color-accent);
    outline-offset: 2px;
  }

  .knob-label {
    font-family: var(--font-sans);
    font-weight: 600;
    font-size: 11px;
    letter-spacing: 0.2px;
    color: var(--color-text-main);
    white-space: nowrap;
    pointer-events: none;
  }

  .knob-cc {
    font-family: var(--font-mono);
    font-size: 9px;
    color: var(--color-text-dim);
    white-space: nowrap;
    pointer-events: none;
  }

  .dial {
    width: 66px;
    height: 62px;
    pointer-events: none;
  }

  .ring {
    fill: none;
    stroke: var(--border-hover);
    stroke-width: 6;
  }

  .ring-value {
    stroke: var(--color-accent);
  }

  .default-mark {
    stroke: var(--color-text-dim);
    stroke-width: 2;
  }

  .pointer {
    stroke: #ffffff;
    stroke-width: 3;
    stroke-linecap: round;
  }

  .value {
    fill: #ffffff;
    font-family: var(--font-mono);
    font-weight: 700;
    text-anchor: middle;
    dominant-baseline: central;
  }

  .is-changed .ring-value {
    stroke: var(--color-changed);
  }

  .is-changed .value,
  .is-changed .knob-label {
    fill: var(--color-changed-light);
    color: var(--color-changed-light);
  }
</style>
