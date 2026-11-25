<script lang="ts">
import { SIM_STATUS_FAULTED, SIM_STATUS_PAUSED, SIM_STATUS_RUNNING } from '../../worker';
import type { WorkspaceStore } from '../state/workspace.svelte';
import {
  formatFrequencyHz,
  formatFrequencyMilliHz,
  formatTickCount,
} from '../state/workspaceLogic';

interface Props {
  workspace: WorkspaceStore;
}

const MAX_TARGET_HZ = 25_000_000;
const MAX_SLIDER_LOG = 7.4;

const { workspace }: Props = $props();

const sliderLogValue = $derived(
  workspace.targetHz > 0
    ? Math.min(MAX_SLIDER_LOG, Math.max(0, Math.log10(workspace.targetHz)))
    : 0,
);

const statusInfo = $derived.by(() => {
  switch (workspace.telemetry.simStatus) {
    case SIM_STATUS_RUNNING:
      return { label: 'RUN', cssClass: 'status-run' };
    case SIM_STATUS_PAUSED:
      return { label: 'PAUSE', cssClass: 'status-pause' };
    case SIM_STATUS_FAULTED:
      return { label: 'FAULT', cssClass: 'status-fault' };
    default:
      return { label: 'INIT', cssClass: 'status-init' };
  }
});

function handleTargetSlider(event: Event): void {
  const input = event.currentTarget as HTMLInputElement;
  const logVal = Number.parseFloat(input.value);
  if (!Number.isFinite(logVal)) return;
  const clampedLog = Math.min(MAX_SLIDER_LOG, Math.max(0, logVal));
  const rawHz = 10 ** clampedLog;
  const roundedHz = rawHz >= 100 ? Math.round(rawHz) : Number(rawHz.toFixed(1));
  void workspace.setTargetHz(Math.min(MAX_TARGET_HZ, Math.max(1, roundedHz)));
}
</script>

<header class="topbar" aria-label="Workspace Toolbar and Simulation Transport">
  <div class="group group-left">
    <span class="brand-badge" title="Circuits Digital Logic Simulator">CIRCUITS</span>

    <button
      type="button"
      class="ctrl-btn project-switcher"
      title="Open Project Manager (Switch, New, Import/Export)"
      onclick={() => void workspace.openProjectManagerModal()}
    >
      <span class="caret" aria-hidden="true">&#9662;</span>
      <span class="project-title">
        {workspace.project.title}{workspace.isDirty ? ' *' : ''}
      </span>
    </button>

    <button
      type="button"
      class="ctrl-btn save-btn"
      class:dirty={workspace.isDirty}
      title="Save Project (Ctrl/Cmd+S)"
      onclick={() => void workspace.saveActiveProject()}
    >
      Save
    </button>
  </div>

  <div class="divider" aria-hidden="true"></div>

  <div class="group group-history">
    <button
      type="button"
      class="ctrl-btn icon-btn"
      aria-label="Undo"
      title="Undo (Ctrl/Cmd+Z)"
      disabled={!workspace.canUndo || workspace.activePeekIc !== null}
      onclick={() => workspace.undo()}
    >
      &#8630;
    </button>
    <button
      type="button"
      class="ctrl-btn icon-btn"
      aria-label="Redo"
      title="Redo (Ctrl/Cmd+Shift+Z)"
      disabled={!workspace.canRedo || workspace.activePeekIc !== null}
      onclick={() => workspace.redo()}
    >
      &#8631;
    </button>
  </div>

  <div class="divider" aria-hidden="true"></div>

  <div class="group group-transport">
    <button
      type="button"
      class="ctrl-btn transport-btn"
      class:active={workspace.isRunning}
      aria-pressed={workspace.isRunning}
      disabled={workspace.clientMode === 'uninitialized'}
      title={workspace.isRunning ? 'Pause Simulation' : 'Run Simulation'}
      onclick={() => void workspace.toggleRunPause()}
    >
      {#if workspace.isRunning}
        &#9208; Pause
      {:else}
        &#9654; Run
      {/if}
    </button>

    <button
      type="button"
      class="ctrl-btn transport-btn"
      disabled={workspace.clientMode === 'uninitialized'}
      title="Advance 1 Tick (auto-pauses if running)"
      onclick={() => void workspace.stepTick()}
    >
      +1 Tick
    </button>

    <button
      type="button"
      class="ctrl-btn transport-btn"
      disabled={workspace.clientMode === 'uninitialized'}
      title="Jump to Next Clock Edge (auto-pauses if running)"
      onclick={() => void workspace.stepClockEdge()}
    >
      &#9098; Edge
    </button>

    <button
      type="button"
      class="ctrl-btn transport-btn"
      disabled={workspace.clientMode === 'uninitialized'}
      title="Reset Simulation to Tick 0 (auto-pauses)"
      onclick={() => void workspace.reset()}
    >
      Reset
    </button>
  </div>

  <div class="divider" aria-hidden="true"></div>

  <div class="group group-speed">
    <label class="speed-label" for="target-hz-slider">Target:</label>
    <input
      id="target-hz-slider"
      class="speed-slider"
      type="range"
      min="0"
      max="7.4"
      step="0.05"
      value={sliderLogValue}
      disabled={workspace.clientMode === 'uninitialized'}
      oninput={handleTargetSlider}
      aria-label="Target Simulation Frequency"
    />
    <span class="speed-readout">{formatFrequencyHz(workspace.targetHz)}</span>
  </div>

  <div
    class="telemetry-pill"
    aria-live="polite"
    title={`Live SharedArrayBuffer Telemetry — Tick: ${workspace.telemetry.tick.toLocaleString('en-US')}`}
  >
    <span class={`status-dot ${statusInfo.cssClass}`} aria-hidden="true"></span>
    <span class="telemetry-text">
      {statusInfo.label} | {formatFrequencyMilliHz(workspace.telemetry.achievedMilliHz)} |
      T:{formatTickCount(workspace.telemetry.tick)}
    </span>
  </div>
</header>

<style>
  .topbar {
    height: var(--topbar-height);
    width: 100%;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 12px;
    background: var(--bg-panel);
    border-bottom: 1px solid var(--border-default);
    user-select: none;
  }

  .group {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .group-left {
    flex: 0 1 auto;
  }

  .brand-badge {
    font-family: var(--font-mono);
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.08em;
    padding: 4px 8px;
    border-radius: var(--radius-sm);
    background: var(--bg-ctrl);
    border: 1px solid var(--border-strong);
    color: var(--text-primary);
    flex-shrink: 0;
  }

  .ctrl-btn {
    height: 32px;
    padding: 0 10px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border-default);
    background: var(--bg-ctrl);
    color: var(--text-primary);
    font-size: 12px;
    font-weight: 500;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    cursor: pointer;
    white-space: nowrap;
    transition: background-color 0.12s ease, border-color 0.12s ease;
  }

  .ctrl-btn:hover:not(:disabled) {
    background: var(--bg-ctrl-hover);
    border-color: var(--border-strong);
  }

  .ctrl-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .ctrl-btn.active {
    background: var(--accent-tint);
    border-color: var(--accent-border);
    color: var(--accent-text);
  }

  .project-switcher {
    min-width: 0;
    max-width: 220px;
  }

  .project-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .caret {
    color: var(--text-muted);
    font-size: 10px;
  }

  .save-btn.dirty {
    border-color: var(--accent-border);
    color: var(--accent-text);
  }

  .icon-btn {
    width: 32px;
    padding: 0;
    justify-content: center;
    font-size: 15px;
  }

  .divider {
    width: 1px;
    height: 24px;
    background: var(--border-default);
    flex-shrink: 0;
  }

  .group-speed {
    flex: 0 0 auto;
  }

  .speed-label {
    font-size: 11px;
    color: var(--text-muted);
  }

  .speed-slider {
    width: 96px;
    accent-color: var(--accent-bright);
    cursor: pointer;
  }

  .speed-slider:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .speed-readout {
    min-width: 74px;
    font-family: var(--font-mono);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    color: var(--text-secondary);
    text-align: right;
  }

  .telemetry-pill {
    margin-left: auto;
    min-width: 288px;
    height: 32px;
    padding: 0 10px;
    border-radius: var(--radius-md);
    background: var(--bg-input);
    border: 1px solid var(--border-default);
    display: inline-flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }

  .status-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .status-run {
    background: var(--accent-bright);
    box-shadow: 0 0 6px var(--signal-high-glow);
  }

  .status-pause {
    background: var(--signal-low);
  }

  .status-fault {
    background: var(--danger-bright);
  }

  .status-init {
    background: var(--text-muted);
  }

  .telemetry-text {
    font-family: var(--font-mono);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    color: var(--text-primary);
    white-space: nowrap;
  }
</style>
