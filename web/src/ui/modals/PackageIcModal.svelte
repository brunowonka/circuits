<script lang="ts">
import { onMount } from 'svelte';
import type { WorkspaceStore } from '../state/workspace.svelte';
import { setupModalFocus, trapModalTabKey } from './modalFocus';

interface Props {
  workspace: WorkspaceStore;
}

const { workspace }: Props = $props();

let dialogEl: HTMLDivElement | undefined = $state(undefined);
let nameInputEl: HTMLInputElement | undefined = $state(undefined);

const validation = $derived(workspace.packageValidation);
const maxPins = $derived(Math.max(1, validation.inputs.length, validation.outputs.length));
const chipRows = $derived(maxPins + 1);
const svgHeight = $derived(Math.max(88, chipRows * 24 + 20));

onMount(() =>
  setupModalFocus(
    () => dialogEl,
    () => nameInputEl,
  ),
);

function handleBackdropClick(event: MouseEvent): void {
  if (event.target === event.currentTarget) {
    workspace.closeModal();
  }
}

function handleNameInput(event: Event): void {
  workspace.setPackageIcName((event.currentTarget as HTMLInputElement).value);
}

function handleNameKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' && validation.ok) {
    event.preventDefault();
    workspace.confirmPackageIc();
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
    aria-labelledby="package-ic-title"
    tabindex="-1"
  >
    <header class="modal-header">
      <div>
        <h2 id="package-ic-title" class="modal-title">Package Circuit as Custom IC</h2>
        <p class="modal-subtitle">
          Extracts West <code>Input</code> and East <code>Output</code> port markers sorted by Y
          then X into a reusable hierarchical chip.
        </p>
      </div>
      <button
        type="button"
        class="close-btn"
        aria-label="Close Package Custom IC Dialog"
        onclick={() => workspace.closeModal()}
      >
        &#10005;
      </button>
    </header>

    <div class="modal-body">
      <div class="form-col">
        <div class="field-group">
          <label class="field-label" for="ic-display-name">IC Display Name</label>
          <input
            bind:this={nameInputEl}
            id="ic-display-name"
            class="text-input"
            type="text"
            placeholder="e.g. HALF_ADDER"
            value={workspace.packageIcName}
            oninput={handleNameInput}
            onkeydown={handleNameKeydown}
          />
          <div class="derived-row">
            <span>Canonical <code>typeId</code>:</span>
            <code class="type-pill">{validation.derivedTypeId}</code>
            {#if validation.isOverwrite}
              <span class="overwrite-note">Will update existing IC</span>
            {/if}
          </div>
        </div>

        <div class="ports-box">
          <h3 class="section-title">DETECTED PORT MARKERS (SORTED Y THEN X)</h3>
          <div class="ports-grid">
            <div>
              <div class="port-col-head">Inputs (West: {validation.inputs.length})</div>
              {#if validation.inputs.length === 0}
                <span class="muted-note">None</span>
              {:else}
                <ul class="port-list">
                  {#each validation.inputs as port, i (`in-${i}`)}
                    <li>
                      <code>{port.name || '(empty)'}</code>
                      <span class="coord">({port.x}, {port.y})</span>
                    </li>
                  {/each}
                </ul>
              {/if}
            </div>
            <div>
              <div class="port-col-head">Outputs (East: {validation.outputs.length})</div>
              {#if validation.outputs.length === 0}
                <span class="muted-note">None</span>
              {:else}
                <ul class="port-list">
                  {#each validation.outputs as port, i (`out-${i}`)}
                    <li>
                      <code>{port.name || '(empty)'}</code>
                      <span class="coord">({port.x}, {port.y})</span>
                    </li>
                  {/each}
                </ul>
              {/if}
            </div>
          </div>
        </div>

        {#if validation.ok}
          <div class="validation-box ok" role="status">
            <strong>Validation Passed:</strong> Ports are unique, no internal input shorting, and no
            circular subcircuit dependencies detected.
          </div>
        {:else}
          <div class="validation-box error" role="alert">
            <strong>Packaging Blocked:</strong>
            <ul>
              {#if validation.nameError}
                <li>{validation.nameError}</li>
              {/if}
              {#each validation.diagnostics as diag, i (`diag-${i}`)}
                <li>{diag.message}</li>
              {/each}
            </ul>
          </div>
        {/if}
      </div>

      <div class="preview-col">
        <h3 class="section-title">LIVE CHIP SYMBOL PREVIEW (4 &times; {chipRows}u)</h3>
        <div class="svg-stage">
          <svg
            width="230"
            height={svgHeight}
            viewBox={`0 0 230 ${svgHeight}`}
            role="img"
            aria-label="Custom IC DIP symbol preview"
          >
            <rect
              x="55"
              y="10"
              width="120"
              height={svgHeight - 20}
              rx="6"
              fill="#1c2128"
              stroke="#3b82f6"
              stroke-width="2"
            />
            <path
              d="M 103 10 A 12 12 0 0 0 127 10"
              fill="#0d1117"
              stroke="#3b82f6"
              stroke-width="1.5"
            />
            <text
              x="115"
              y="32"
              text-anchor="middle"
              fill="#e6edf3"
              font-size="11"
              font-family="monospace"
              font-weight="700"
            >
              {validation.trimmedName || 'CUSTOM_IC'}
            </text>

            {#each validation.inputs as port, i (`svg-in-${i}`)}
              {@const py = 46 + i * 22}
              <line x1="25" y1={py} x2="55" y2={py} stroke="#8b949e" stroke-width="2" />
              <circle cx="25" cy={py} r="3.5" fill="#3b82f6" />
              <text
                x="62"
                y={py + 4}
                fill="#93c5fd"
                font-size="10"
                font-family="monospace"
              >
                {port.name || '?'}
              </text>
            {/each}

            {#each validation.outputs as port, i (`svg-out-${i}`)}
              {@const py = 46 + i * 22}
              <line x1="175" y1={py} x2="205" y2={py} stroke="#8b949e" stroke-width="2" />
              <circle cx="205" cy={py} r="3.5" fill="#22c55e" />
              <text
                x="168"
                y={py + 4}
                text-anchor="end"
                fill="#86efac"
                font-size="10"
                font-family="monospace"
              >
                {port.name || '?'}
              </text>
            {/each}
          </svg>
        </div>
      </div>
    </div>

    <footer class="modal-footer">
      <button type="button" class="secondary-btn" onclick={() => workspace.closeModal()}>
        Cancel
      </button>
      <button
        type="button"
        class="primary-btn"
        disabled={!validation.ok}
        onclick={() => workspace.confirmPackageIc()}
      >
        Save to Custom ICs
      </button>
    </footer>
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
    width: min(780px, 100%);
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
    cursor: pointer;
  }

  .modal-body {
    padding: 16px 18px;
    display: grid;
    grid-template-columns: 1.2fr 1fr;
    gap: 16px;
    overflow-y: auto;
  }

  .form-col,
  .preview-col {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .field-group {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .field-label,
  .section-title {
    margin: 0;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.05em;
    color: var(--text-muted);
  }

  .text-input {
    height: 34px;
    padding: 0 10px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border-default);
    background: var(--bg-input);
    font-size: 13px;
  }

  .derived-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    font-size: 11px;
    color: var(--text-secondary);
  }

  .type-pill {
    padding: 2px 6px;
    border-radius: var(--radius-sm);
    background: var(--bg-ctrl);
    border: 1px solid var(--border-default);
    color: var(--accent-text);
  }

  .overwrite-note {
    color: var(--warning-text);
  }

  .ports-box {
    padding: 10px 12px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border-default);
    background: var(--bg-panel-subtle);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .ports-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }

  .port-col-head {
    font-size: 11px;
    font-weight: 600;
    color: var(--text-secondary);
    margin-bottom: 4px;
  }

  .port-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 11px;
  }

  .port-list li {
    display: flex;
    justify-content: space-between;
    gap: 6px;
  }

  .coord,
  .muted-note {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--text-muted);
  }

  .validation-box {
    padding: 10px 12px;
    border-radius: var(--radius-md);
    font-size: 12px;
  }

  .validation-box.ok {
    background: var(--success-tint);
    border: 1px solid var(--success-border);
    color: var(--success-text);
  }

  .validation-box.error {
    background: var(--danger-tint);
    border: 1px solid var(--danger-border);
    color: var(--danger-text);
  }

  .validation-box ul {
    margin: 6px 0 0;
    padding-left: 18px;
  }

  .svg-stage {
    flex: 1;
    min-height: 180px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border-default);
    background: var(--bg-input);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 12px;
  }

  .modal-footer {
    padding: 12px 18px;
    border-top: 1px solid var(--border-default);
    display: flex;
    justify-content: flex-end;
    gap: 10px;
  }

  .primary-btn,
  .secondary-btn {
    height: 34px;
    padding: 0 14px;
    border-radius: var(--radius-md);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }

  .primary-btn {
    border: 1px solid var(--accent-border);
    background: var(--accent-primary);
    color: #fff;
  }

  .primary-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .secondary-btn {
    border: 1px solid var(--border-default);
    background: var(--bg-ctrl);
  }
</style>
