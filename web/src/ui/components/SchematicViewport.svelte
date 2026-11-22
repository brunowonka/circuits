<script lang="ts">
import { type ComponentTypeId, getComponentDescriptor } from '../../core';
import type { WorkspaceStore } from '../state/workspace.svelte';
import CanvasPlaceholderList from './CanvasPlaceholderList.svelte';

interface Props {
  workspace: WorkspaceStore;
}

const { workspace }: Props = $props();

const armedDescriptor = $derived(
  workspace.armedComponentTypeId !== null
    ? getComponentDescriptor(workspace.armedComponentTypeId, workspace.customIcRegistry)
    : undefined,
);

const gridPx = $derived(Math.max(8, Math.round((24 * workspace.preferences.zoomPercent) / 100)));

function computeGridCoords(
  clientX: number,
  clientY: number,
  el: HTMLElement,
): { x: number; y: number } {
  const rect = el.getBoundingClientRect();
  const relX = clientX - rect.left;
  const relY = clientY - rect.top;
  const step = Math.max(8, gridPx);
  return {
    x: Math.round(relX / step),
    y: Math.round(relY / step),
  };
}

function handlePointerMove(event: PointerEvent): void {
  const el = event.currentTarget as HTMLElement;
  const coords = computeGridCoords(event.clientX, event.clientY, el);
  workspace.setCursorGridPos(coords.x, coords.y);
}

function handleDragOver(event: DragEvent): void {
  event.preventDefault();
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'copy';
  }
}

function handleDrop(event: DragEvent): void {
  event.preventDefault();
  const rawTypeId =
    event.dataTransfer?.getData('application/x-circuits-typeid') ||
    event.dataTransfer?.getData('text/plain') ||
    '';
  if (rawTypeId.length === 0) return;

  const typeId = rawTypeId as ComponentTypeId;
  const desc = getComponentDescriptor(typeId, workspace.customIcRegistry);
  if (!desc) return;

  const el = event.currentTarget as HTMLElement;
  const coords = computeGridCoords(event.clientX, event.clientY, el);
  workspace.placeComponent(typeId, coords);
}

function isEmptyViewportTarget(target: EventTarget | null, currentTarget: HTMLElement): boolean {
  if (!(target instanceof HTMLElement)) {
    return target === currentTarget;
  }
  if (target === currentTarget) {
    return true;
  }
  return (
    target.closest(
      '.component-card, .armed-dropzone, .placeholder-header, .tool-pill, .armed-pill, .error-banner, .viewport-hud-pill, button, a, input, select, textarea',
    ) === null
  );
}

function handleViewportClick(event: MouseEvent): void {
  const el = event.currentTarget as HTMLElement;
  if (!isEmptyViewportTarget(event.target, el)) return;
  if (workspace.armedComponentTypeId !== null) {
    const coords = computeGridCoords(event.clientX, event.clientY, el);
    workspace.placeComponent(workspace.armedComponentTypeId, coords);
    return;
  }
  workspace.clearSelection();
}
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<main
  class="viewport"
  class:grid-visible={workspace.preferences.gridVisible}
  class:pan-cursor={workspace.effectiveToolMode === 'pan'}
  style:--grid-step={`${gridPx}px`}
  aria-label="Schematic Viewport"
  onpointermove={handlePointerMove}
  onpointerleave={() => workspace.clearCursorGridPos()}
  ondragover={handleDragOver}
  ondrop={handleDrop}
  onclick={handleViewportClick}
>
  <div class="hud-top-left">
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
        onclick={() => workspace.rotateSelectedOrGhost(90)}
      >
        Rot: R ({workspace.ghostRotation}°)
      </button>
    </div>

    {#if armedDescriptor}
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
    <div class="error-banner" role="alert">
      {#if workspace.hasCompileErrors}
        {@const firstDiag = workspace.compileDiagnostics[0]}
        <div class="error-banner-head">
          <span class="error-title">
            ! {firstDiag?.code === 'MULTI_DRIVER_CONTENTION'
              ? 'Multi-Driver Short (Compilation Blocked)'
              : 'Netlist Compilation Error (Blocked)'}
          </span>
          {#if workspace.canUndo}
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

  <!-- Phase 3 swap boundary: replace <CanvasPlaceholderList> with <PixiCanvas> -->
  <div class="viewport-content-slot">
    <CanvasPlaceholderList {workspace} />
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
        title="Reset Zoom to 100%"
        onclick={() => workspace.resetZoom()}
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

  .viewport.grid-visible {
    background-image: radial-gradient(circle, rgba(139, 148, 158, 0.25) 1px, transparent 1px);
    background-size: var(--grid-step) var(--grid-step);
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
  .viewport-hud-pill,
  .armed-pill {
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

  .pill-btn:hover {
    background: var(--bg-ctrl);
    color: var(--text-primary);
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
    padding: 60px var(--hud-inset) 62px;
    overflow-y: auto;
  }
</style>
