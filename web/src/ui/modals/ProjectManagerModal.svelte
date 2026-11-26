<script lang="ts">
import { onMount } from 'svelte';
import type { ProjectSummary } from '../../storage';
import type { WorkspaceStore } from '../state/workspace.svelte';
import { type ProjectManagerTab, formatBytes } from '../state/workspaceLogic';
import { setupModalFocus, trapModalTabKey } from './modalFocus';

interface Props {
  workspace: WorkspaceStore;
}

const { workspace }: Props = $props();

let dialogEl: HTMLDivElement | undefined = $state(undefined);
let initialFocusEl: HTMLButtonElement | undefined = $state(undefined);
let savedTabEl: HTMLButtonElement | undefined = $state(undefined);
let samplesTabEl: HTMLButtonElement | undefined = $state(undefined);
let fileInputEl: HTMLInputElement | undefined = $state(undefined);
let renamingKey = $state<string | null>(null);
let renameDraft = $state('');

onMount(() =>
  setupModalFocus(
    () => dialogEl,
    () => initialFocusEl,
  ),
);

const usagePercent = $derived(
  workspace.localStorageQuotaBytes > 0
    ? Math.min(
        100,
        Math.round((workspace.localStorageUsageBytes / workspace.localStorageQuotaBytes) * 100),
      )
    : 0,
);

function projectKey(summary: ProjectSummary): string {
  return `${summary.backend}:${summary.id}`;
}

function handleBackdropClick(event: MouseEvent): void {
  if (event.target === event.currentTarget) {
    workspace.closeModal();
  }
}

async function handleFileSelected(event: Event): Promise<void> {
  const input = event.currentTarget as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  const text = await file.text();
  await workspace.requestImportBundle(text);
}

function startRename(summary: ProjectSummary): void {
  renamingKey = projectKey(summary);
  renameDraft = summary.title;
}

async function commitRename(summary: ProjectSummary): Promise<void> {
  const ok = await workspace.renameStoredProject(summary.id, summary.backend, renameDraft);
  if (ok) {
    renamingKey = null;
  }
}

function formatTimestamp(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toLocaleString();
}

function handleTabKeydown(event: KeyboardEvent): void {
  let nextTab: ProjectManagerTab | null = null;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    nextTab = workspace.projectManagerTab === 'saved' ? 'samples' : 'saved';
  } else if (event.key === 'Home') {
    nextTab = 'saved';
  } else if (event.key === 'End') {
    nextTab = 'samples';
  }
  if (nextTab === null) return;
  event.preventDefault();
  workspace.setProjectManagerTab(nextTab);
  const targetEl = nextTab === 'saved' ? savedTabEl : samplesTabEl;
  targetEl?.focus();
}
</script>

<svelte:window onkeydown={(e) => trapModalTabKey(dialogEl, e)} />

<div class="modal-backdrop" role="presentation" onclick={handleBackdropClick}>
  <div
    bind:this={dialogEl}
    class="modal-dialog"
    role="dialog"
    aria-modal="true"
    aria-labelledby="pm-modal-title"
    tabindex="-1"
  >
    <header class="modal-header">
      <div>
        <h2 id="pm-modal-title" class="modal-title">Project Manager &amp; Persistence</h2>
        <p class="modal-subtitle">
          Create, open, duplicate, rename, load curated samples, or exchange portable
          <code>.json</code> circuit bundles.
        </p>
      </div>
      <button
        type="button"
        class="close-btn"
        aria-label="Close Project Manager"
        onclick={() => workspace.closeModal()}
      >
        &#10005;
      </button>
    </header>

    <div class="modal-tabs" role="tablist" aria-label="Project Manager Views">
      <button
        bind:this={savedTabEl}
        id="pm-tab-saved"
        type="button"
        role="tab"
        class="tab-btn"
        class:active={workspace.projectManagerTab === 'saved'}
        aria-selected={workspace.projectManagerTab === 'saved'}
        aria-controls="pm-panel-saved"
        tabindex={workspace.projectManagerTab === 'saved' ? 0 : -1}
        onclick={() => workspace.setProjectManagerTab('saved')}
        onkeydown={handleTabKeydown}
      >
        Saved Projects
      </button>
      <button
        bind:this={samplesTabEl}
        id="pm-tab-samples"
        type="button"
        role="tab"
        class="tab-btn"
        class:active={workspace.projectManagerTab === 'samples'}
        aria-selected={workspace.projectManagerTab === 'samples'}
        aria-controls="pm-panel-samples"
        tabindex={workspace.projectManagerTab === 'samples' ? 0 : -1}
        onclick={() => workspace.setProjectManagerTab('samples')}
        onkeydown={handleTabKeydown}
      >
        Sample Projects
      </button>
    </div>

    <div class="modal-body" class:samples-active={workspace.projectManagerTab === 'samples'}>
      {#if workspace.projectManagerTab === 'saved'}
        <aside class="modal-sidebar">
          <button
            bind:this={initialFocusEl}
            type="button"
            class="primary-btn"
            onclick={() => void workspace.requestNewBlankProject()}
          >
            + Create New Blank Project
          </button>

          <button
            type="button"
            class="secondary-btn"
            onclick={() => fileInputEl?.click()}
          >
            &#11014; Import .json Project Bundle...
          </button>
          <input
            bind:this={fileInputEl}
            type="file"
            accept=".json,application/json"
            class="sr-hidden"
            onchange={handleFileSelected}
          />

          <div class="sidebar-card">
            <h3 class="card-heading">ACTIVE STORAGE BACKEND</h3>
            <div class="backend-choices">
              <button
                type="button"
                class="backend-btn"
                class:active={workspace.preferences.defaultBackend === 'indexeddb'}
                onclick={() => workspace.setPreferredBackend('indexeddb')}
              >
                <strong>IndexedDB</strong>
                <span>Recommended &bull; High Capacity</span>
              </button>
              <button
                type="button"
                class="backend-btn"
                class:active={workspace.preferences.defaultBackend === 'localstorage'}
                onclick={() => workspace.setPreferredBackend('localstorage')}
              >
                <strong>localStorage</strong>
                <span>Quick Browser Key-Value (~5 MB)</span>
              </button>
            </div>

            <div class="quota-meter">
              <div class="quota-row">
                <span>localStorage Usage</span>
                <span class="mono-val">
                  {formatBytes(workspace.localStorageUsageBytes)} /
                  {formatBytes(workspace.localStorageQuotaBytes)}
                </span>
              </div>
              <div class="meter-track">
                <div class="meter-fill" style:width={`${usagePercent}%`}></div>
              </div>
            </div>
          </div>
        </aside>
      {/if}

      <section class="modal-main">
        {#if workspace.pendingUnsavedAction !== null}
          <div class="confirm-banner warning" role="alert">
            <div class="confirm-text">
              <strong>Unsaved changes in "{workspace.project.title}".</strong>
              <span>Save changes before switching projects?</span>
            </div>
            <div class="confirm-actions">
              <button
                type="button"
                class="mini-action primary"
                disabled={workspace.isResolvingUnsavedAction}
                onclick={() => void workspace.resolvePendingUnsavedAction('save')}
              >
                Save &amp; Continue
              </button>
              <button
                type="button"
                class="mini-action"
                disabled={workspace.isResolvingUnsavedAction}
                onclick={() => void workspace.resolvePendingUnsavedAction('discard')}
              >
                Discard Edits
              </button>
              <button
                type="button"
                class="mini-action"
                disabled={workspace.isResolvingUnsavedAction}
                onclick={() => void workspace.resolvePendingUnsavedAction('cancel')}
              >
                Cancel
              </button>
            </div>
          </div>
        {/if}

        {#if workspace.pendingDeleteTarget !== null}
          <div class="confirm-banner danger" role="alert">
            <div class="confirm-text">
              <strong>Delete "{workspace.pendingDeleteTarget.title}"?</strong>
              <span>This removes the saved copy from {workspace.pendingDeleteTarget.backend}.</span>
            </div>
            <div class="confirm-actions">
              <button
                type="button"
                class="mini-action danger"
                onclick={() => void workspace.confirmDeleteProject()}
              >
                Delete Permanently
              </button>
              <button
                type="button"
                class="mini-action"
                onclick={() => workspace.cancelDeleteProject()}
              >
                Cancel
              </button>
            </div>
          </div>
        {/if}

        {#if workspace.modalError !== null}
          <div class="confirm-banner danger" role="alert">
            <span>{workspace.modalError}</span>
            <button type="button" class="mini-action" onclick={() => workspace.clearModalError()}>
              Dismiss
            </button>
          </div>
        {/if}

        {#if workspace.projectManagerTab === 'saved'}
          <div
            id="pm-panel-saved"
            class="tab-panel"
            role="tabpanel"
            aria-labelledby="pm-tab-saved"
          >
            <div class="table-wrap">
              {#if workspace.projectsLoading}
                <p class="empty-msg">Loading saved projects...</p>
              {:else if workspace.projectsList.length === 0}
                <p class="empty-msg">
                  No saved projects found in IndexedDB or localStorage yet. Click <strong>Save</strong>
                  in the top bar or import a <code>.json</code> bundle.
                </p>
              {:else}
                <table class="projects-table">
                  <thead>
                    <tr>
                      <th>PROJECT NAME</th>
                      <th>PARTS / ICs</th>
                      <th>BACKEND</th>
                      <th>MODIFIED</th>
                      <th>ACTIONS</th>
                    </tr>
                  </thead>
                  <tbody>
                    {#each workspace.projectsList as item (projectKey(item))}
                      {@const isCurrent =
                        item.id === workspace.project.id && item.backend === workspace.activeBackend}
                      <tr>
                        <td>
                          {#if renamingKey === projectKey(item)}
                            <div class="rename-inline">
                              <input
                                type="text"
                                class="rename-input"
                                bind:value={renameDraft}
                                onkeydown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    void commitRename(item);
                                  } else if (e.key === 'Escape') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    renamingKey = null;
                                  }
                                }}
                              />
                              <button
                                type="button"
                                class="mini-action primary"
                                onclick={() => void commitRename(item)}
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                class="mini-action"
                                onclick={() => (renamingKey = null)}
                              >
                                Cancel
                              </button>
                            </div>
                          {:else}
                            <span class="row-title">
                              {item.title}
                              {#if isCurrent}
                                <span class="current-tag">Active</span>
                              {/if}
                            </span>
                          {/if}
                        </td>
                        <td class="mono-val">
                          {item.componentCount} parts &bull; {item.customIcCount} ICs
                        </td>
                        <td>
                          <span class="backend-pill">{item.backend}</span>
                        </td>
                        <td class="muted-cell">{formatTimestamp(item.updatedAt)}</td>
                        <td>
                          <div class="row-actions">
                            <button
                              type="button"
                              class="mini-action primary"
                              onclick={() => void workspace.requestOpenProject(item.id, item.backend)}
                            >
                              Open
                            </button>
                            <button
                              type="button"
                              class="mini-action"
                              onclick={() => startRename(item)}
                            >
                              Rename
                            </button>
                            <button
                              type="button"
                              class="mini-action"
                              onclick={() =>
                                void workspace.duplicateStoredProject(item.id, item.backend)}
                            >
                              Duplicate
                            </button>
                            <button
                              type="button"
                              class="mini-action"
                              onclick={() => void workspace.exportProjectBundle(item.id, item.backend)}
                            >
                              Export .json
                            </button>
                            <button
                              type="button"
                              class="mini-action danger"
                              onclick={() => workspace.requestDeleteProject(item)}
                            >
                              Del
                            </button>
                          </div>
                        </td>
                      </tr>
                    {/each}
                  </tbody>
                </table>
              {/if}
            </div>

            <footer class="bundle-footnote">
              Exported <code>.json</code> bundles embed all transitive Custom IC dependencies for
              self-contained portability (<code>REQ-STOR-003</code>).
            </footer>
          </div>
        {:else}
          <div
            id="pm-panel-samples"
            class="tab-panel"
            role="tabpanel"
            aria-labelledby="pm-tab-samples"
          >
            <div class="samples-wrap">
              {#if workspace.samplesManifestStatus === 'loading' || workspace.samplesManifestStatus === 'idle'}
                <p class="empty-msg" role="status">Loading sample projects...</p>
              {:else if workspace.samplesManifestStatus === 'error'}
                <div class="confirm-banner danger" role="alert">
                  <div class="confirm-text">
                    <strong>Failed to load sample projects catalog.</strong>
                    <span>{workspace.samplesError ?? 'Unable to fetch /samples/manifest.json.'}</span>
                  </div>
                  <div class="confirm-actions">
                    <button
                      type="button"
                      class="mini-action primary"
                      onclick={() => void workspace.retryLoadSamplesManifest()}
                    >
                      Retry
                    </button>
                  </div>
                </div>
              {:else if workspace.samplesList.length === 0}
                <p class="empty-msg">No sample projects are listed in the catalog.</p>
              {:else}
                <ul class="sample-list">
                  {#each workspace.samplesList as sample (sample.id)}
                    {@const isLoadingThis = workspace.loadingSampleId === sample.id}
                    <li class="sample-card" class:loading={isLoadingThis}>
                      <div class="sample-meta">
                        <div class="sample-title-row">
                          <strong class="sample-title">{sample.title}</strong>
                          <code class="sample-slug">{sample.id}</code>
                        </div>
                        <p class="sample-desc">{sample.description}</p>
                      </div>
                      <button
                        type="button"
                        class="primary-btn sample-load-btn"
                        disabled={workspace.loadingSampleId !== null}
                        aria-busy={isLoadingThis ? 'true' : undefined}
                        onclick={() => void workspace.requestLoadSample(sample)}
                      >
                        {#if isLoadingThis}
                          <span class="btn-spinner" aria-hidden="true"></span>
                          Loading...
                        {:else}
                          Load
                        {/if}
                      </button>
                    </li>
                  {/each}
                </ul>
              {/if}
            </div>

            <footer class="bundle-footnote">
              Samples open as clean in-memory working copies (<code>isDirty === false</code>,
              <code>lastSavedAt === null</code>) without writing to browser storage until you
              explicitly click <strong>Save</strong> (<code>Ctrl/Cmd+S</code>).
            </footer>
          </div>
        {/if}
      </section>
    </div>
  </div>
</div>

<style>
  .modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: 100;
    background: var(--bg-backdrop);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
  }

  .modal-dialog {
    width: min(980px, 100%);
    max-height: calc(100vh - 48px);
    background: var(--bg-panel);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-lg);
    box-shadow: 0 20px 48px rgba(0, 0, 0, 0.55);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .modal-header {
    padding: 14px 18px;
    border-bottom: 1px solid var(--border-default);
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }

  .modal-title {
    margin: 0;
    font-size: 16px;
    color: var(--text-primary);
  }

  .modal-subtitle {
    margin: 4px 0 0;
    font-size: 12px;
    color: var(--text-muted);
  }

  .close-btn {
    width: 28px;
    height: 28px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-default);
    background: var(--bg-ctrl);
    color: var(--text-secondary);
    cursor: pointer;
  }

  .modal-tabs {
    display: flex;
    align-items: stretch;
    gap: 6px;
    padding: 0 18px;
    background: var(--bg-panel-subtle);
    border-bottom: 1px solid var(--border-default);
  }

  .tab-btn {
    padding: 9px 14px;
    border: none;
    border-bottom: 2px solid transparent;
    background: transparent;
    color: var(--text-muted);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }

  .tab-btn:hover {
    color: var(--text-primary);
  }

  .tab-btn.active {
    color: var(--accent-text);
    border-bottom-color: var(--accent-bright);
    background: var(--bg-panel);
  }

  .modal-body {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: 264px 1fr;
  }

  .modal-body.samples-active {
    grid-template-columns: 1fr;
  }

  .modal-sidebar {
    padding: 16px;
    border-right: 1px solid var(--border-default);
    background: var(--bg-panel-subtle);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .primary-btn,
  .secondary-btn {
    height: 36px;
    padding: 0 12px;
    border-radius: var(--radius-md);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    text-align: left;
  }

  .primary-btn {
    border: 1px solid var(--accent-border);
    background: var(--accent-primary);
    color: #fff;
  }

  .secondary-btn {
    border: 1px solid var(--border-default);
    background: var(--bg-ctrl);
    color: var(--text-primary);
  }

  .sr-hidden {
    display: none;
  }

  .sidebar-card {
    margin-top: 8px;
    padding: 12px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border-default);
    background: var(--bg-panel);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .card-heading {
    margin: 0;
    font-size: 10px;
    letter-spacing: 0.08em;
    color: var(--text-muted);
  }

  .backend-choices {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .backend-btn {
    padding: 8px 10px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-default);
    background: var(--bg-input);
    display: flex;
    flex-direction: column;
    gap: 2px;
    text-align: left;
    cursor: pointer;
    font-size: 12px;
  }

  .backend-btn span {
    font-size: 11px;
    color: var(--text-muted);
  }

  .backend-btn.active {
    border-color: var(--accent-border);
    background: var(--accent-tint);
  }

  .quota-meter {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .quota-row {
    display: flex;
    justify-content: space-between;
    font-size: 11px;
    color: var(--text-secondary);
  }

  .meter-track {
    height: 6px;
    border-radius: 999px;
    background: var(--bg-input);
    border: 1px solid var(--border-default);
    overflow: hidden;
  }

  .meter-fill {
    height: 100%;
    background: var(--accent-bright);
  }

  .modal-main {
    padding: 16px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 12px;
    overflow: hidden;
  }

  .confirm-banner {
    padding: 10px 12px;
    border-radius: var(--radius-md);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    font-size: 12px;
  }

  .confirm-banner.warning {
    background: var(--warning-tint);
    border: 1px solid var(--warning-border);
    color: var(--warning-text);
  }

  .confirm-banner.danger {
    background: var(--danger-tint);
    border: 1px solid var(--danger-border);
    color: var(--danger-text);
  }

  .confirm-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .confirm-actions,
  .row-actions,
  .rename-inline {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }

  .table-wrap {
    flex: 1;
    overflow: auto;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    background: var(--bg-input);
  }

  .projects-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
  }

  .projects-table th,
  .projects-table td {
    padding: 10px 12px;
    border-bottom: 1px solid var(--border-subtle);
    text-align: left;
  }

  .projects-table th {
    font-size: 10px;
    letter-spacing: 0.06em;
    color: var(--text-muted);
    background: var(--bg-panel-subtle);
    position: sticky;
    top: 0;
  }

  .row-title {
    font-weight: 600;
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .current-tag {
    font-size: 10px;
    padding: 1px 6px;
    border-radius: 999px;
    background: var(--accent-tint);
    border: 1px solid var(--accent-border);
    color: var(--accent-text);
  }

  .backend-pill {
    font-family: var(--font-mono);
    font-size: 11px;
    padding: 2px 6px;
    border-radius: var(--radius-sm);
    background: var(--bg-ctrl);
    border: 1px solid var(--border-default);
  }

  .mono-val {
    font-family: var(--font-mono);
    font-size: 11px;
  }

  .muted-cell {
    font-size: 11px;
    color: var(--text-muted);
  }

  .rename-input {
    height: 26px;
    padding: 0 8px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--accent-border);
    background: var(--bg-panel);
    font-size: 12px;
  }

  .mini-action {
    height: 26px;
    padding: 0 8px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-default);
    background: var(--bg-ctrl);
    color: var(--text-primary);
    font-size: 11px;
    cursor: pointer;
    white-space: nowrap;
  }

  .mini-action.primary {
    border-color: var(--accent-border);
    background: var(--accent-tint);
    color: var(--accent-text);
  }

  .mini-action.danger {
    border-color: var(--danger-border);
    background: var(--danger-tint);
    color: var(--danger-text);
  }

  .empty-msg {
    padding: 28px;
    text-align: center;
    color: var(--text-muted);
    font-size: 13px;
  }

  .bundle-footnote {
    font-size: 11px;
    color: var(--text-muted);
  }

  .tab-panel {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 12px;
    overflow: hidden;
  }

  .samples-wrap {
    flex: 1;
    min-height: 0;
    overflow: auto;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    background: var(--bg-input);
    padding: 12px;
  }

  .sample-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .sample-card {
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: center;
    gap: 16px;
    padding: 12px 14px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border-default);
    background: var(--bg-panel);
  }

  .sample-card.loading {
    border-color: var(--accent-border);
    background: var(--accent-tint);
  }

  .sample-meta {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .sample-title-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .sample-title {
    font-size: 13px;
    color: var(--text-primary);
  }

  .sample-slug {
    font-family: var(--font-mono);
    font-size: 11px;
    padding: 1px 6px;
    border-radius: var(--radius-sm);
    background: var(--bg-ctrl);
    border: 1px solid var(--border-default);
    color: var(--text-secondary);
  }

  .sample-desc {
    margin: 0;
    font-size: 12px;
    color: var(--text-muted);
  }

  .sample-load-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-width: 96px;
    text-align: center;
    flex-shrink: 0;
  }

  .sample-load-btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .btn-spinner {
    width: 12px;
    height: 12px;
    border-radius: 999px;
    border: 2px solid rgba(255, 255, 255, 0.35);
    border-top-color: #fff;
    animation: spin 0.75s linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
