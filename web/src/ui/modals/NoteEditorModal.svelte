<script lang="ts">
import { onMount } from 'svelte';
import {
  type ComponentId,
  MAX_NOTE_TEXT_LENGTH,
  isNoteAnnotationTypeId,
  normalizeNoteText,
} from '../../core';
import type { WorkspaceStore } from '../state/workspace.svelte';
import { setupModalFocus, trapModalTabKey } from './modalFocus';

interface Props {
  workspace: WorkspaceStore;
}

const { workspace }: Props = $props();

let dialogEl: HTMLDivElement | undefined = $state(undefined);
let textareaEl: HTMLTextAreaElement | undefined = $state(undefined);

let draftLabel = $state('');
let draftText = $state('');
let lastLoadedCompId: ComponentId | null = null;
let lastLoadedSessionEpoch: number | null = null;

const targetComp = $derived.by(() => {
  const id = workspace.activeNoteComponentId;
  if (id === null) return null;
  const list =
    workspace.activePeekIc !== null
      ? workspace.activePeekIc.schematic.components
      : workspace.project.schematic.components;
  return list.find((c) => c.id === id && isNoteAnnotationTypeId(c.typeId)) ?? null;
});

const isPeekMode = $derived(workspace.activePeekIc !== null);
const isInlineNote = $derived(targetComp?.typeId === 'anno_inline_note');
const footprintLabel = $derived(
  isInlineNote
    ? `${targetComp?.params.width ?? 10} × ${targetComp?.params.height ?? 6}u`
    : '2 × 2u',
);

function clampNormalizedNoteText(raw: string): string {
  const normalized = normalizeNoteText(raw);
  if (normalized.length <= MAX_NOTE_TEXT_LENGTH) {
    return normalized;
  }
  const high = normalized.charCodeAt(MAX_NOTE_TEXT_LENGTH - 1);
  const low = normalized.charCodeAt(MAX_NOTE_TEXT_LENGTH);
  const cut =
    high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff
      ? MAX_NOTE_TEXT_LENGTH - 1
      : MAX_NOTE_TEXT_LENGTH;
  return normalized.slice(0, cut);
}

const normalizedDraftText = $derived(clampNormalizedNoteText(draftText));
const initialText = $derived(targetComp?.params.text ?? '');
const hasUnsavedChanges = $derived(
  targetComp !== null &&
    !isPeekMode &&
    (draftLabel !== targetComp.label || normalizedDraftText !== initialText),
);
const lineCount = $derived(
  normalizedDraftText.length === 0 ? 0 : normalizedDraftText.split('\n').length,
);

onMount(() => {
  if (targetComp !== null && lastLoadedCompId === null) {
    lastLoadedCompId = targetComp.id;
    lastLoadedSessionEpoch = workspace.sessionEpoch;
    draftLabel = targetComp.label;
    draftText = targetComp.params.text ?? '';
  }
  return setupModalFocus(
    () => dialogEl,
    () => textareaEl,
  );
});

$effect(() => {
  const comp = targetComp;
  const sessionEpoch = workspace.sessionEpoch;
  if (comp !== null && (comp.id !== lastLoadedCompId || sessionEpoch !== lastLoadedSessionEpoch)) {
    lastLoadedCompId = comp.id;
    lastLoadedSessionEpoch = sessionEpoch;
    draftLabel = comp.label;
    draftText = comp.params.text ?? '';
  }
});

function handleBackdropClick(event: MouseEvent): void {
  if (event.target === event.currentTarget) {
    workspace.closeModal();
  }
}

function handleSave(): void {
  const comp = targetComp;
  if (comp === null || isPeekMode) return;
  const normalizedText = clampNormalizedNoteText(draftText);
  const currentText = comp.params.text ?? '';
  if (draftLabel !== comp.label || normalizedText !== currentText) {
    workspace.updateComponentProps(comp.id, {
      label: draftLabel,
      params: { text: normalizedText },
    });
  }
  workspace.closeModal();
}

function handleTitleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) {
    event.preventDefault();
  }
}

function handleWindowKeydown(event: KeyboardEvent): void {
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
    event.preventDefault();
    if (!isPeekMode) {
      handleSave();
    }
    return;
  }
  trapModalTabKey(dialogEl, event);
}
</script>

<svelte:window onkeydown={handleWindowKeydown} />

<div class="modal-backdrop" role="presentation" onclick={handleBackdropClick}>
  <div
    bind:this={dialogEl}
    class="modal-dialog"
    role="dialog"
    aria-modal="true"
    aria-labelledby="note-editor-title"
    tabindex="-1"
  >
    <header class="modal-header">
      <div class="header-left">
        <div class="title-row">
          <h2 id="note-editor-title" class="modal-title">
            {#if isPeekMode}
              {isInlineNote ? 'View Inline Note' : 'View Note'}
            {:else}
              {isInlineNote ? 'Edit Inline Note' : 'Edit Note'}
            {/if}
          </h2>
          {#if targetComp !== null}
            <code class="meta-pill">#{targetComp.id}</code>
            <span class="meta-pill">{footprintLabel}</span>
          {/if}
        </div>
        <p class="modal-subtitle">
          Plain-text schematic annotation (zero rich text or simulation effect).
        </p>
      </div>
      <button
        type="button"
        class="close-btn"
        aria-label="Close Note Editor"
        onclick={() => workspace.closeModal()}
      >
        &#10005;
      </button>
    </header>

    {#if isPeekMode}
      <div class="status-banner warning" role="status">
        <span>
          <strong>Custom IC Peek Mode (Read-Only):</strong> Exit IC Peek to edit this note. Text
          remains selectable for copying.
        </span>
      </div>
    {/if}

    <div class="modal-body">
      <div class="field-group">
        <label class="field-label" for="note-header-title">
          {isInlineNote ? 'Header Title (Optional)' : 'Title / Caption (Optional)'}
        </label>
        <input
          id="note-header-title"
          class="text-input"
          type="text"
          bind:value={draftLabel}
          disabled={isPeekMode}
          placeholder={isInlineNote ? 'e.g. Opcode Reference (op[2:0])' : 'e.g. Timing Notes'}
          onkeydown={handleTitleKeydown}
        />
      </div>

      <div class="field-group">
        <label class="field-label" for="note-body-textarea">Note Body (Plain Text)</label>
        <textarea
          bind:this={textareaEl}
          id="note-body-textarea"
          class="note-textarea"
          bind:value={draftText}
          maxlength={MAX_NOTE_TEXT_LENGTH}
          readonly={isPeekMode}
          placeholder="Enter plain-text note..."
        ></textarea>
      </div>

      <div class="meta-row">
        <div class="meta-left">
          <span class="counter-text">
            {lineCount} {lineCount === 1 ? 'line' : 'lines'} &bull; {normalizedDraftText.length} /
            {MAX_NOTE_TEXT_LENGTH} chars
          </span>
          {#if hasUnsavedChanges}
            <span class="unsaved-pill">Unsaved changes</span>
          {/if}
        </div>
        <span class="shortcut-hint">
          {#if isPeekMode}
            Esc: close
          {:else}
            Enter: newline &bull; Ctrl/Cmd+Enter: save &bull; Esc: cancel
          {/if}
        </span>
      </div>
    </div>

    <footer class="modal-footer">
      <button type="button" class="secondary-btn" onclick={() => workspace.closeModal()}>
        {isPeekMode ? 'Close' : 'Cancel'}
      </button>
      <button type="button" class="primary-btn" disabled={isPeekMode} onclick={handleSave}>
        Save Note
      </button>
    </footer>
  </div>
</div>

<style>
  .modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: 105;
    background: var(--bg-backdrop);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
  }

  .modal-dialog {
    width: min(640px, calc(100vw - 32px));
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

  .header-left {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .title-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .modal-title {
    margin: 0;
    font-size: 16px;
  }

  .meta-pill {
    padding: 2px 6px;
    border-radius: var(--radius-sm);
    background: var(--bg-ctrl);
    border: 1px solid var(--border-default);
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--accent-text);
  }

  .modal-subtitle {
    margin: 0;
    font-size: 12px;
    color: var(--text-muted);
  }

  .close-btn {
    width: 28px;
    height: 28px;
    flex-shrink: 0;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-default);
    background: var(--bg-ctrl);
    cursor: pointer;
  }

  .close-btn:hover {
    background: var(--bg-ctrl-hover);
    border-color: var(--border-strong);
  }

  .status-banner {
    padding: 8px 18px;
    font-size: 12px;
    border-bottom: 1px solid var(--border-default);
  }

  .status-banner.warning {
    background: var(--warning-tint);
    border-bottom-color: var(--warning-border);
    color: var(--warning-text);
  }

  .modal-body {
    padding: 16px 18px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    overflow-y: auto;
  }

  .field-group {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .field-label {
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
    color: var(--text-primary);
    font-size: 13px;
  }

  .text-input:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .note-textarea {
    width: 100%;
    min-height: 240px;
    padding: 10px 12px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border-default);
    background: var(--bg-input);
    color: var(--text-primary);
    font-family: var(--font-mono);
    font-size: 13px;
    line-height: 1.5;
    resize: vertical;
  }

  .note-textarea[readonly] {
    background: var(--bg-panel-subtle);
    color: var(--text-secondary);
  }

  .meta-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    font-size: 11px;
    color: var(--text-muted);
  }

  .meta-left {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .counter-text {
    font-family: var(--font-mono);
  }

  .unsaved-pill {
    padding: 1px 6px;
    border-radius: var(--radius-sm);
    background: var(--warning-tint);
    border: 1px solid var(--warning-border);
    color: var(--warning-text);
    font-weight: 600;
  }

  .shortcut-hint {
    font-family: var(--font-mono);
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

  .primary-btn:hover:not(:disabled) {
    background: var(--accent-bright);
    border-color: var(--accent-bright);
  }

  .primary-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .secondary-btn {
    border: 1px solid var(--border-default);
    background: var(--bg-ctrl);
  }

  .secondary-btn:hover {
    background: var(--bg-ctrl-hover);
    border-color: var(--border-strong);
  }
</style>
