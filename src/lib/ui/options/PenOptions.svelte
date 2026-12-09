<script lang="ts">
  import Icon from '../Icon.svelte';
  import Menu from '../Menu.svelte';
  import NumberField from '../NumberField.svelte';
  import SelectField from '../SelectField.svelte';
  import PenChips from './PenChips.svelte';
  import SwatchRow from './SwatchRow.svelte';
  import { HIGHLIGHTER_COLORS, INK_COLORS } from '$lib/editor/colors';
  import { addFavourite, HIGHLIGHTER_SIZES, makeDefaultPen, PEN_SIZES, PEN_TYPE_OPTIONS, stepSize } from '$lib/editor/pens';
  import { activeTool, currentPen, dialog, setToolOption, toolOptions, type MenuItem } from '$lib/stores/app';
  import type { PenType } from '$lib/stores/preferences';

  const marker = $derived($activeTool === 'highlighter');
  const pen = $derived(currentPen($activeTool, $toolOptions));

  // pen and highlighter are one pen with a type, picking a type switches the tool too
  function setType(type: string) {
    const next = type as PenType;
    if (next === 'highlighter') {
      activeTool.set('highlighter');
      return;
    }
    setToolOption('penType', next);
    activeTool.set('pen');
  }

  function setColor(color: string) {
    setToolOption(marker ? 'highlighterColor' : 'penColor', color);
  }

  const sizes = $derived(marker ? HIGHLIGHTER_SIZES : PEN_SIZES);

  function setSize(size: number) {
    setToolOption(marker ? 'highlighterSize' : 'penSize', size);
  }

  const menu = $derived<MenuItem[]>([
    { label: 'Add to favourites', action: () => addFavourite(pen) },
    { label: 'Make default pen', action: () => makeDefaultPen(pen) },
    { separator: true, label: '' },
    { label: 'Edit favourites...', action: () => dialog.set({ kind: 'preferences', category: 'pens' }) }
  ]);
</script>

<PenChips />
<span class="sep"></span>
<SwatchRow value={pen.color} colors={marker ? HIGHLIGHTER_COLORS : INK_COLORS} onchange={setColor} label="Pen color" />
<span class="sep"></span>
<span class="label">size</span>
<div class="size">
  <button
    class="icon-btn"
    onclick={() => setSize(stepSize(pen.size, -1, sizes))}
    disabled={pen.size <= sizes.min}
    title="Thinner"
    aria-label="Smaller size">
    <Icon name="minus" size={14} />
  </button>
  <div class="size-value">
    <NumberField
      value={pen.size}
      min={sizes.min}
      max={sizes.max}
      step={sizes.step}
      precision={sizes.precision}
      label={marker ? 'Highlighter size' : 'Pen size'}
      onchange={setSize} />
  </div>
  <button
    class="icon-btn"
    onclick={() => setSize(stepSize(pen.size, 1, sizes))}
    disabled={pen.size >= sizes.max}
    title="Thicker"
    aria-label="Bigger size">
    <Icon name="plus" size={14} />
  </button>
</div>
<span class="sep"></span>
<div class="type">
  <SelectField value={pen.type} options={PEN_TYPE_OPTIONS} label="Pen type" onchange={setType} />
</div>
<Menu items={menu}>
  {#snippet trigger({ toggle })}
    <button class="icon-btn" onclick={toggle} title="Favourites and default pen" aria-label="Pen options">
      <Icon name="more" size={14} />
    </button>
  {/snippet}
</Menu>

<style>
  .sep {
    width: 1px;
    height: 16px;
    margin: 0 6px;
    background: var(--border);
    flex-shrink: 0;
  }

  .label {
    margin-right: 6px;
    font-size: 11px;
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .size {
    display: flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }

  .size-value {
    width: 50px;
  }

  .type {
    width: 104px;
    flex-shrink: 0;
  }

  .icon-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    margin-left: 2px;
    color: var(--text-secondary);
    flex-shrink: 0;
  }

  .size .icon-btn {
    margin-left: 0;
  }

  .icon-btn:hover:not(:disabled) {
    background: var(--bg-hover);
    color: var(--text-primary);
  }

  .icon-btn:disabled {
    opacity: 0.35;
    cursor: default;
  }
</style>
