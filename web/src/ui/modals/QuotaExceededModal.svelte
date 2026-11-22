<script lang="ts">
import { onMount } from 'svelte';
import type { WorkspaceStore } from '../state/workspace.svelte';
import { formatBytes } from '../state/workspaceLogic';
import { setupModalFocus, trapModalTabKey } from './modalFocus';

interface Props {
  workspace: WorkspaceStore;
}

const { workspace }: Props = $props();

let dialogEl: HTMLDivElement | undefined = $state(undefined);
let primaryBtnEl: HTMLButtonElement | undefined = $state(undefined);

const err = $derived(workspace.quotaError);

onMount(() =>
  setupModalFocus(
    () => dialogEl,
    () => primaryBtnEl,
  ),
);

function handleBackdropClick(event: MouseEvent): void {
  if (event.target === event.currentTarget) {
    workspace.closeModal();
  }
}
</script>

<svelte:window onkeydown={(e) => trapModalTabKey(dialogEl, e)} />

<div class="modal-backdrop" role="presentation" onclick={handleBackdropClick}>
  <div
    bind:this={dialogEl}
    class="modal-dialog"
    role="dialog"
    aria-modal="true"
    aria-labelledby="quota-modal-title"
    tabindex="-1"
  >
    <header class="modal-header danger-header">
      <div>
        <h2 id="quota-modal-title" class="modal-title">
          ! Browser localStorage Quota Exceeded (~5 MB Limit)
        </h2>
        <p class="modal-subtitle">
          Atomic rollback protected existing saved entries. Choose a recovery path below.
        </p>
      </div>
      <button
        type="button"
        class="close-btn"
        aria-label="Dismiss Quota Exceeded Dialog"
        onclick={() => workspace.closeModal()}
      >
        &#10005;
      </button>
    </header>

    <div class="modal-body">
      <div class="integrity-card">
        <strong>Nothing was lost or corrupted.</strong>
        <p>
          All prior projects in <code>localStorage</code> were preserved cleanly via atomic
          snapshot rollback, and your current unsaved schematic edits remain intact in memory.
        </p>
      </div>

      {#if err}
        <div class="diagnostic-grid">
          <div class="diag-card">
            <span class="diag-label">Current Project Payload</span>
            <strong class="diag-value">{formatBytes(err.payloadBytes)}</strong>
          </div>
          <div class="diag-card">
            <span class="diag-label">Existing localStorage / Limit</span>
            <strong class="diag-value">
              {formatBytes(err.estimatedUsedBytes)} / {formatBytes(err.estimatedLimitBytes)}
            </strong>
          </div>
        </div>
      {/if}

      {#if workspace.modalError !== null}
        <div class="inline-err" role="alert">{workspace.modalError}</div>
      {/if}

      <div class="recovery-actions">
        <button
          bind:this={primaryBtnEl}
          type="button"
          class="recovery-btn primary"
          onclick={() => void workspace.switchAndSaveToIndexedDb()}
        >
          <strong>1. Switch &amp; Save to Browser IndexedDB</strong>
          <span>Recommended &mdash; High Capacity; updates default storage preference</span>
        </button>

        <button
          type="button"
          class="recovery-btn"
          onclick={() => workspace.exportQuotaFallbackBundle()}
        >
          <strong>2. Export Self-Contained .json File to Disk</strong>
          <span>Downloads full root schematic + transitive Custom IC bundle</span>
        </button>

        <button
          type="button"
          class="dismiss-btn"
          onclick={() => workspace.closeModal()}
        >
          Dismiss / Cancel (Keep Edits in Memory)
        </button>
      </div>
    </div>
  </div>
</div>

<style>
  .modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: 110;
    background: var(--bg-backdrop);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
  }

  .modal-dialog {
    width: min(560px, 100%);
    background: var(--bg-panel);
    border: 1px solid var(--danger-border);
    border-radius: var(--radius-lg);
    box-shadow: 0 20px 48px rgba(0, 0, 0, 0.6);
    overflow: hidden;
  }

  .modal-header {
    padding: 14px 18px;
    border-bottom: 1px solid var(--danger-border);
    background: var(--danger-tint);
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }

  .modal-title {
    margin: 0;
    font-size: 15px;
    color: var(--danger-text);
  }

  .modal-subtitle {
    margin: 4px 0 0;
    font-size: 12px;
    color: var(--text-secondary);
  }

  .close-btn {
    width: 28px;
    height: 28px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--danger-border);
    background: rgba(13, 17, 23, 0.45);
    color: var(--danger-text);
    cursor: pointer;
  }

  .modal-body {
    padding: 16px 18px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .integrity-card {
    padding: 12px;
    border-radius: var(--radius-md);
    border: 1px solid var(--success-border);
    background: var(--success-tint);
    color: var(--success-text);
    font-size: 12px;
  }

  .integrity-card p {
    margin: 4px 0 0;
    color: var(--text-primary);
  }

  .diagnostic-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }

  .diag-card {
    padding: 10px 12px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border-default);
    background: var(--bg-input);
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .diag-label {
    font-size: 11px;
    color: var(--text-muted);
  }

  .diag-value {
    font-family: var(--font-mono);
    font-size: 13px;
  }

  .inline-err {
    padding: 8px 10px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--danger-border);
    background: var(--danger-tint);
    color: var(--danger-text);
    font-size: 12px;
  }

  .recovery-actions {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .recovery-btn {
    padding: 10px 14px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border-default);
    background: var(--bg-ctrl);
    text-align: left;
    display: flex;
    flex-direction: column;
    gap: 2px;
    cursor: pointer;
  }

  .recovery-btn span {
    font-size: 11px;
    color: var(--text-muted);
  }

  .recovery-btn.primary {
    border-color: var(--accent-border);
    background: var(--accent-primary);
  }

  .recovery-btn.primary span {
    color: #dbeafe;
  }

  .dismiss-btn {
    height: 34px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border-default);
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
    font-size: 12px;
  }
</style>
