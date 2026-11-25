<script lang="ts">
import type { WorkspaceStore } from '../state/workspace.svelte';

interface Props {
  workspace: WorkspaceStore;
}

const { workspace }: Props = $props();

const cursorLabel = $derived(
  workspace.cursorGridPos !== null
    ? `(${workspace.cursorGridPos.x}, ${workspace.cursorGridPos.y})`
    : '(-, -)',
);

const nodeCount = $derived(workspace.lastValidNetlist?.nodeCount ?? 0);
const backendLabel = $derived(
  workspace.activeBackend === 'indexeddb' ? 'IndexedDB' : 'localStorage',
);

const engineStatus = $derived.by(() => {
  switch (workspace.simBackend) {
    case 'wasm-rust':
      return {
        label: 'Engine: Wasm',
        cssClass: 'status-ok',
        title: 'Simulation engine: Rust/Wasm inside dedicated Web Worker',
      };
    case 'mock-ts':
      return {
        label: 'Engine: TS Mock',
        cssClass: 'status-info',
        title: 'Simulation engine: TypeScript MockSimEngine inside Web Worker',
      };
    case 'degraded-mock':
      return {
        label: 'Engine: Degraded',
        cssClass: 'status-warn',
        title:
          'Simulation engine: main-thread fallback MockSimEngine (SharedArrayBuffer/Worker unavailable)',
      };
    case 'uninitialized':
      return {
        label: 'Engine: Init',
        cssClass: 'status-muted',
        title: 'Simulation engine initializing',
      };
  }
});
</script>

<footer class="status-strip" aria-label="Workspace Diagnostics Status Strip">
  <div class="status-left">
    <span>Cursor: {cursorLabel}</span>
    <span class="sep">|</span>
    <span>Nets: {nodeCount}</span>
    <span class="sep">|</span>
    <span>Primitives: {workspace.lastValidPrimitiveCount}</span>
    <span class="sep">|</span>
    <span class:status-err={workspace.hasCompileErrors}>
      Netlist Gen #{workspace.netlistGeneration}: {workspace.hasCompileErrors
        ? 'Error (Blocked)'
        : 'Valid (0 Shorts)'}
    </span>
  </div>

  {#if workspace.statusNotice !== null}
    <span
      class="status-notice"
      class:status-info={workspace.statusNotice.tone === 'info'}
      class:status-warn={workspace.statusNotice.tone === 'warn'}
      role="status"
      aria-live="polite"
      title={workspace.statusNotice.title}
    >
      {workspace.statusNotice.text}
    </span>
  {/if}

  <div class="status-right">
    <span class={engineStatus.cssClass} title={engineStatus.title}>{engineStatus.label}</span>
    <span class="sep">|</span>
    <span class:status-dirty={workspace.isDirty}>
      Storage: {backendLabel} ({workspace.isDirty ? 'Unsaved *' : 'Saved'})
    </span>
    <span class="sep">|</span>
    <span
      class:status-ok={workspace.isSabIsolated}
      class:status-warn={!workspace.isSabIsolated}
      title={workspace.isolationError?.message ?? 'SharedArrayBuffer Cross-Origin Isolation'}
    >
      SAB Isolated: {workspace.isSabIsolated ? 'OK' : 'Missing/Degraded'}
    </span>
  </div>
</footer>

<style>
  .status-strip {
    height: var(--statusbar-height);
    width: 100%;
    flex-shrink: 0;
    padding: 0 12px;
    background: var(--bg-panel);
    border-top: 1px solid var(--border-default);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--text-muted);
    white-space: nowrap;
    overflow: hidden;
  }

  .status-left,
  .status-right {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .status-left {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .status-right {
    flex-shrink: 0;
  }

  .status-notice {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .sep {
    color: var(--border-strong);
  }

  .status-ok {
    color: var(--success-text);
  }

  .status-info {
    color: var(--text-secondary);
  }

  .status-muted {
    color: var(--text-muted);
  }

  .status-warn {
    color: var(--warning-text);
  }

  .status-err {
    color: var(--danger-text);
  }

  .status-dirty {
    color: var(--accent-text);
  }
</style>
