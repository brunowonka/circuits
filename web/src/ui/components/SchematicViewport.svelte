<script lang="ts">
import { setContext } from 'svelte';
import { getComponentDescriptor } from '../../core';
import type { WorkspaceStore } from '../state/workspace.svelte';
import PixiCanvas from './PixiCanvas.svelte';

const HUD_TOP_INSET_CONTEXT = Symbol.for('circuits:hud-top-inset');

interface Props {
  workspace: WorkspaceStore;
}

const { workspace }: Props = $props();

let viewportEl: HTMLElement | undefined = $state(undefined);
let hudTopLeftEl: HTMLDivElement | undefined = $state(undefined);
let errorBannerEl: HTMLDivElement | undefined = $state(undefined);
let hudTopInset = $state(16);

setContext(HUD_TOP_INSET_CONTEXT, () => hudTopInset);

function measureHudTopInset(): void {
  if (!viewportEl) {
    hudTopInset = 16;
    return;
  }
  const vpRect = viewportEl.getBoundingClientRect();
  const hasBanner = workspace.hasCompileErrors || workspace.workerError !== null;
  if (hasBanner && errorBannerEl) {
    const bannerRect = errorBannerEl.getBoundingClientRect();
    const bannerBottom = Math.ceil(bannerRect.bottom - vpRect.top);
    hudTopInset = Math.max(16, bannerBottom + 8);
    return;
  }
  if (hudTopLeftEl && vpRect.width > 0) {
    const topLeftRect = hudTopLeftEl.getBoundingClientRect();
    const topLeftRight = topLeftRect.right - vpRect.left;
    const topLeftBottom = Math.ceil(topLeftRect.bottom - vpRect.top);
    if (topLeftRight + 300 >= vpRect.width) {
      hudTopInset = Math.max(16, topLeftBottom + 8);
      return;
    }
  }
  hudTopInset = 16;
}

$effect(() => {
  void workspace.hasCompileErrors;
  void workspace.workerError;
  void workspace.compileDiagnostics;
  void workspace.armedComponentTypeId;
  void workspace.activePeekIc;
  void workspace.peekIcStack;

  measureHudTopInset();

  if (typeof ResizeObserver === 'undefined') {
    return;
  }
  const observer = new ResizeObserver(() => {
    measureHudTopInset();
  });
  if (viewportEl) observer.observe(viewportEl);
  if (hudTopLeftEl) observer.observe(hudTopLeftEl);
  if (errorBannerEl) observer.observe(errorBannerEl);
  return () => {
    observer.disconnect();
  };
});

const armedDescriptor = $derived(
  workspace.armedComponentTypeId !== null
    ? getComponentDescriptor(workspace.armedComponentTypeId, workspace.customIcRegistry)
    : undefined,
);

const peekBreadcrumb = $derived(
  workspace.peekIcStack.map((id) => workspace.customIcRegistry.get(id)?.name ?? id).join(' › '),
);
</script>

<main
  bind:this={viewportEl}
  class="viewport"
  class:pan-cursor={workspace.effectiveToolMode === 'pan' || workspace.activePeekIc !== null}
  aria-label="Schematic Viewport"
>
  <div class="hud-top-left" bind:this={hudTopLeftEl}>
    <div class="tool-pill" role="toolbar" aria-label="Canvas Tool Modes">
      <button
        type="button"
        class="pill-btn"
        class:active={workspace.effectiveToolMode === 'select'}
        onclick={() => workspace.setToolMode('select')}
      >
        Select (V)
      </button>
      <button
        type="button"
        class="pill-btn"
        class:active={workspace.effectiveToolMode === 'wire'}
        disabled={workspace.activePeekIc !== null}
        onclick={() => workspace.setToolMode('wire')}
      >
        Wire (W)
      </button>
      <button
        type="button"
        class="pill-btn"
        class:active={workspace.effectiveToolMode === 'pan'}
        onclick={() => workspace.setToolMode('pan')}
      >
        Pan (Spc)
      </button>
      <span class="pill-divider" aria-hidden="true"></span>
      <button
        type="button"
        class="pill-btn"
        title="Rotate Selection or Ghost Placement +90° (R)"
        disabled={workspace.activePeekIc !== null}
        onclick={() => workspace.rotateSelectedOrGhost(90)}
      >
        Rot: R ({workspace.ghostRotation}°)
      </button>
    </div>

    <div class="pinned-pill" role="group" aria-label="Corner Pinned HUD Toggle">
      <button
        type="button"
        class="pill-btn"
        class:active={workspace.preferences.pinnedEnabled}
        aria-pressed={workspace.preferences.pinnedEnabled}
        disabled={workspace.activePeekIc !== null}
        title="Toggle Corner Pinned IO HUD (P)"
        onclick={() => workspace.togglePinnedEnabled()}
      >
        Pinned: {workspace.preferences.pinnedEnabled ? 'ON' : 'OFF'}
      </button>
    </div>

    {#if workspace.activePeekIc !== null}
      <div class="peek-pill" role="status" aria-live="polite">
        <span class="peek-label">
          Viewing Subcircuit:
          <strong>
            {workspace.peekIcStack.length > 1 ? peekBreadcrumb : workspace.activePeekIc.name}
          </strong>
          (Read-Only)
        </span>
        <button
          type="button"
          class="peek-btn"
          title="Return to previous view (Esc)"
          onclick={() => workspace.exitIcPeek()}
        >
          &larr; Back
        </button>
        {#if workspace.peekIcStack.length > 1}
          <button
            type="button"
            class="peek-btn"
            title="Exit all subcircuit views"
            onclick={() => workspace.exitAllIcPeek()}
          >
            Exit
          </button>
        {/if}
      </div>
    {:else if armedDescriptor}
      <div class="armed-pill">
        <span>Placing: <strong>{armedDescriptor.name}</strong> (Click canvas or Esc)</span>
        <button
          type="button"
          class="armed-cancel"
          aria-label="Cancel part placement"
          onclick={() => workspace.armPlacement(null)}
        >
          &#10005;
        </button>
      </div>
    {/if}
  </div>

  {#if workspace.hasCompileErrors || workspace.workerError !== null}
    <div class="error-banner" role="alert" bind:this={errorBannerEl}>
      {#if workspace.hasCompileErrors}
        {@const firstDiag = workspace.compileDiagnostics[0]}
        <div class="error-banner-head">
          <span class="error-title">
            ! {firstDiag?.code === 'MULTI_DRIVER_CONTENTION'
              ? 'Multi-Driver Short (Compilation Blocked)'
              : 'Netlist Compilation Error (Blocked)'}
          </span>
          {#if workspace.canUndo && workspace.activePeekIc === null}
            <button type="button" class="banner-undo-btn" onclick={() => workspace.undo()}>
              Undo (Ctrl/Cmd+Z)
            </button>
          {/if}
        </div>
        <ul class="error-list">
          {#each workspace.compileDiagnostics as diag, idx (`${diag.code}-${idx}`)}
            <li>{diag.message}</li>
          {/each}
        </ul>
      {:else if workspace.workerError !== null}
        <div class="error-banner-head">
          <span class="error-title">! Simulation Worker Error ({workspace.workerError.code})</span>
        </div>
        <p class="error-msg">{workspace.workerError.message}</p>
      {/if}
    </div>
  {/if}

  <div class="viewport-content-slot">
    <PixiCanvas {workspace} />
  </div>

  <div class="hud-bottom-right">
    <div class="viewport-hud-pill" role="toolbar" aria-label="Viewport Grid and Zoom Controls">
      <button
        type="button"
        class="pill-btn"
        class:active={workspace.preferences.gridVisible}
        onclick={() => workspace.toggleGridVisible()}
      >
        Grid: {workspace.preferences.gridVisible ? 'ON' : 'OFF'}
      </button>
      <button
        type="button"
        class="pill-btn"
        class:active={workspace.preferences.snapToGrid}
        onclick={() => workspace.toggleSnapToGrid()}
      >
        Snap: {workspace.preferences.snapToGrid ? '1u' : 'OFF'}
      </button>
      <span class="pill-divider" aria-hidden="true"></span>
      <button
        type="button"
        class="pill-btn zoom-step"
        aria-label="Zoom Out"
        onclick={() => workspace.zoomOut()}
      >
        -
      </button>
      <span class="zoom-readout">{workspace.preferences.zoomPercent}%</span>
      <button
        type="button"
        class="pill-btn zoom-step"
        aria-label="Zoom In"
        onclick={() => workspace.zoomIn()}
      >
        +
      </button>
      <button
        type="button"
        class="pill-btn"
        title="Fit Schematic to View (F)"
        onclick={() => workspace.fitToView()}
      >
        Fit
      </button>
    </div>
  </div>
</main>

<style>
  .viewport {
    flex: 1;
    min-width: 0;
    height: 100%;
    position: relative;
    overflow: hidden;
    background-color: var(--bg-canvas);
    display: flex;
    flex-direction: column;
  }

  .viewport.pan-cursor {
    cursor: grab;
  }

  .hud-top-left {
    position: absolute;
    top: var(--hud-inset);
    left: var(--hud-inset);
    z-index: 10;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    pointer-events: none;
  }

  .hud-bottom-right {
    position: absolute;
    bottom: var(--hud-inset);
    right: var(--hud-inset);
    z-index: 10;
    pointer-events: none;
  }

  .tool-pill,
  .pinned-pill,
  .viewport-hud-pill,
  .armed-pill,
  .peek-pill {
    pointer-events: auto;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 6px;
    border-radius: var(--radius-md);
    background: rgba(22, 27, 34, 0.94);
    border: 1px solid var(--border-default);
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
    user-select: none;
  }

  .armed-pill {
    padding: 5px 10px;
    gap: 8px;
    border-color: var(--accent-border);
    background: var(--accent-tint);
    color: var(--accent-text);
    font-size: 12px;
  }

  .peek-pill {
    padding: 4px 8px;
    gap: 8px;
    border-color: rgba(245, 158, 11, 0.45);
    background: rgba(217, 119, 6, 0.16);
    color: #fcd34d;
    font-size: 12px;
  }

  .peek-btn {
    height: 24px;
    padding: 0 8px;
    border-radius: var(--radius-sm);
    border: 1px solid rgba(245, 158, 11, 0.45);
    background: rgba(22, 27, 34, 0.85);
    color: #fde68a;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }

  .peek-btn:hover {
    background: rgba(245, 158, 11, 0.25);
  }

  .armed-cancel {
    border: none;
    background: transparent;
    color: var(--accent-text);
    cursor: pointer;
    font-size: 12px;
    padding: 0 2px;
  }

  .pill-btn {
    height: 26px;
    padding: 0 8px;
    border-radius: var(--radius-sm);
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-secondary);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
  }

  .pill-btn:hover:not(:disabled) {
    background: var(--bg-ctrl);
    color: var(--text-primary);
  }

  .pill-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .pill-btn.active {
    background: var(--accent-tint);
    border-color: var(--accent-border);
    color: var(--accent-text);
  }

  .pill-divider {
    width: 1px;
    height: 16px;
    background: var(--border-default);
    margin: 0 2px;
  }

  .zoom-step {
    width: 24px;
    padding: 0;
  }

  .zoom-readout {
    min-width: 44px;
    text-align: center;
    font-family: var(--font-mono);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    color: var(--text-primary);
  }

  .error-banner {
    position: absolute;
    top: 58px;
    left: var(--hud-inset);
    right: var(--hud-inset);
    z-index: 12;
    padding: 10px 14px;
    border-radius: var(--radius-md);
    background: var(--danger-tint);
    border: 1px solid var(--danger-border);
    color: var(--danger-text);
    backdrop-filter: blur(4px);
    pointer-events: auto;
  }

  .error-banner-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  .error-title {
    font-size: 12px;
    font-weight: 700;
  }

  .banner-undo-btn {
    height: 24px;
    padding: 0 10px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--danger-border);
    background: rgba(220, 38, 38, 0.28);
    color: #fff;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }

  .error-list {
    margin: 6px 0 0;
    padding-left: 18px;
    font-size: 12px;
  }

  .error-msg {
    margin: 4px 0 0;
    font-size: 12px;
  }

  .viewport-content-slot {
    flex: 1;
    min-height: 0;
    width: 100%;
    height: 100%;
    position: relative;
    overflow: hidden;
    padding: 0;
  }
</style>
