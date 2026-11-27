<script lang="ts">
import { onMount, tick } from 'svelte';
import { type ComponentId, decodeMemoryChunks, encodeMemoryChunks } from '../../core';
import type { WorkspaceStore } from '../state/workspace.svelte';
import { formatTickCount } from '../state/workspaceLogic';
import {
  MEMORY_BYTES_PER_ROW,
  MEMORY_BYTE_LENGTH,
  MEMORY_ROW_COUNT,
  MEMORY_ROW_HEIGHT_PX,
  type WordByteOrder,
  computeJumpScrollTop,
  computeVirtualRowRange,
  countNonZeroBytes,
  decodeAddressPins,
  formatAsciiChar,
  formatHexAddr,
  formatWordHex,
  isPrintableAsciiCode,
  parseJumpAddress,
  parseWordHexToBytes,
} from './memoryDetailHelpers';
import { setupModalFocus, trapModalTabKey } from './modalFocus';

interface Props {
  workspace: WorkspaceStore;
}

const { workspace }: Props = $props();

const WORD_OFFSETS = [0, 4, 8, 12] as const;
const ASCII_OFFSETS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] as const;
const TOTAL_VIRTUAL_HEIGHT_PX = 4096 * 36;

// Plain non-proxied backing buffer for 64 KiB memory; bufferVersion drives reactive views.
const memoryBytes = new Uint8Array(MEMORY_BYTE_LENGTH);
let bufferVersion = $state(0);

let dialogEl: HTMLDivElement | undefined = $state(undefined);
let jumpInputEl: HTMLInputElement | undefined = $state(undefined);
let viewportEl: HTMLDivElement | undefined = $state(undefined);
let wordInputEl: HTMLInputElement | undefined = $state(undefined);
let asciiInputEl: HTMLInputElement | undefined = $state(undefined);

let byteOrder = $state<WordByteOrder>('BE');
let saveToInitialImage = $state(true);
let romUnlocked = $state(false);
let clearConfirmOpen = $state(false);
let isLoading = $state(false);
let isSaving = $state(false);
let errorAlert = $state<string | null>(null);
let jumpDraft = $state('');
let highlightedAddr = $state<number | null>(null);

let scrollTop = $state(0);
let viewportHeight = $state(420);

let editingWordAddr = $state<number | null>(null);
let wordEditDraft = $state('');
let asciiEditAddr = $state<number | null>(null);
let lastLoadedCompId: ComponentId | null = null;
let lastLoadedSessionEpoch: number | null = null;

const targetComp = $derived.by(() => {
  const id = workspace.activeMemoryComponentId;
  if (id === null) return null;
  const list =
    workspace.activePeekIc !== null
      ? workspace.activePeekIc.schematic.components
      : workspace.project.schematic.components;
  return list.find((c) => c.id === id && c.typeId === 'mem_rw_64k') ?? null;
});

const isPeekMode = $derived(workspace.activePeekIc !== null);
const isReadOnlyRom = $derived(targetComp?.params.readOnly === true);
const canEdit = $derived(targetComp !== null && !isPeekMode && (!isReadOnlyRom || romUnlocked));
const isInteractiveEdit = $derived(canEdit && !isLoading && !isSaving);

const liveAddr = $derived(
  targetComp !== null && !isPeekMode
    ? decodeAddressPins(workspace.getComponentPinStates(targetComp.id))
    : null,
);

const virtualRange = $derived(
  computeVirtualRowRange(scrollTop, viewportHeight, MEMORY_ROW_COUNT, MEMORY_ROW_HEIGHT_PX),
);

const visibleRowIndices = $derived.by(() => {
  const rows: number[] = [];
  for (let r = virtualRange.startRow; r < virtualRange.endRow; r++) {
    rows.push(r);
  }
  return rows;
});

const nonZeroCount = $derived.by(() => {
  void bufferVersion;
  return countNonZeroBytes(memoryBytes);
});

async function refreshLiveMemory(): Promise<void> {
  const comp = targetComp;
  if (comp === null || isLoading || isSaving) return;
  const targetId = comp.id;
  const targetSessionEpoch = workspace.sessionEpoch;
  lastLoadedCompId = targetId;
  lastLoadedSessionEpoch = targetSessionEpoch;
  editingWordAddr = null;
  asciiEditAddr = null;
  clearConfirmOpen = false;
  if (isPeekMode) {
    memoryBytes.set(decodeMemoryChunks(comp.params.initialChunks));
    bufferVersion += 1;
    errorAlert = null;
    return;
  }
  isLoading = true;
  errorAlert = null;
  try {
    // On-demand ReadMemory RPC (zero per-frame postMessage polling)
    const result = await workspace.readMemory(targetId, 0, MEMORY_BYTE_LENGTH);
    if (workspace.sessionEpoch !== targetSessionEpoch) return;
    if (targetComp?.id !== targetId) return;
    if (result.data.byteLength === MEMORY_BYTE_LENGTH) {
      memoryBytes.set(result.data);
    } else {
      memoryBytes.fill(0);
      memoryBytes.set(result.data.subarray(0, MEMORY_BYTE_LENGTH), 0);
    }
    bufferVersion += 1;
  } catch (err) {
    if (workspace.sessionEpoch !== targetSessionEpoch) return;
    if (targetComp?.id !== targetId) return;
    // Fallback to persisted initial image if simulation client is not yet initialized
    memoryBytes.set(decodeMemoryChunks(comp.params.initialChunks));
    bufferVersion += 1;
    errorAlert = err instanceof Error ? err.message : String(err);
  } finally {
    isLoading = false;
    if (targetComp !== null && targetComp.id !== targetId) {
      void refreshLiveMemory();
    } else if (targetComp !== null && workspace.sessionEpoch !== targetSessionEpoch) {
      void refreshLiveMemory();
    }
  }
}

onMount(() => {
  const cleanupFocus = setupModalFocus(
    () => dialogEl,
    () => jumpInputEl,
  );

  let resizeObserver: ResizeObserver | null = null;
  if (viewportEl !== undefined) {
    viewportHeight = Math.max(200, viewportEl.clientHeight || 420);
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          if (entry.contentRect.height > 0) {
            viewportHeight = entry.contentRect.height;
          }
        }
      });
      resizeObserver.observe(viewportEl);
    }
  }

  if (targetComp !== null) {
    lastLoadedCompId = targetComp.id;
    lastLoadedSessionEpoch = workspace.sessionEpoch;
    void refreshLiveMemory();
  }

  return () => {
    resizeObserver?.disconnect();
    cleanupFocus();
  };
});

$effect(() => {
  const comp = targetComp;
  const sessionEpoch = workspace.sessionEpoch;
  if (comp !== null && (comp.id !== lastLoadedCompId || sessionEpoch !== lastLoadedSessionEpoch)) {
    lastLoadedCompId = comp.id;
    lastLoadedSessionEpoch = sessionEpoch;
    romUnlocked = false;
    clearConfirmOpen = false;
    editingWordAddr = null;
    asciiEditAddr = null;
    void refreshLiveMemory();
  }
});

$effect(() => {
  if (editingWordAddr !== null && wordInputEl !== undefined) {
    wordInputEl.focus();
    wordInputEl.select();
  }
});

$effect(() => {
  if (asciiEditAddr !== null && asciiInputEl !== undefined) {
    asciiInputEl.focus();
  }
});

function scrollAddrIntoView(addr: number): void {
  if (viewportEl === undefined) return;
  const rowTop = (addr >>> 4) * MEMORY_ROW_HEIGHT_PX;
  const rowBottom = rowTop + MEMORY_ROW_HEIGHT_PX;
  if (rowTop < viewportEl.scrollTop) {
    viewportEl.scrollTop = rowTop;
    scrollTop = rowTop;
  } else if (rowBottom > viewportEl.scrollTop + viewportHeight) {
    const nextTop = Math.max(0, rowBottom - viewportHeight);
    viewportEl.scrollTop = nextTop;
    scrollTop = nextTop;
  }
}

async function commitMemoryWrite(offset: number, data: Uint8Array): Promise<boolean> {
  const comp = targetComp;
  if (comp === null || !canEdit || isLoading || isSaving) return false;

  const targetId = comp.id;
  const targetProjectId = workspace.project.id;
  const targetSessionEpoch = workspace.sessionEpoch;
  const persistInitial = saveToInitialImage;
  const previous = memoryBytes.slice(offset, offset + data.byteLength);
  memoryBytes.set(data, offset);
  const nextChunks = persistInitial ? encodeMemoryChunks(memoryBytes) : null;
  bufferVersion += 1;
  isSaving = true;
  errorAlert = null;

  try {
    // WriteMemory RPC followed by optional initialChunks update
    await workspace.writeMemory(targetId, offset, data);
    if (
      persistInitial &&
      nextChunks !== null &&
      workspace.sessionEpoch === targetSessionEpoch &&
      workspace.project.id === targetProjectId &&
      workspace.project.schematic.components.some((c) => c.id === targetId)
    ) {
      workspace.updateComponentProps(targetId, {
        params: { initialChunks: nextChunks },
      });
    }
    if (workspace.sessionEpoch !== targetSessionEpoch || targetComp?.id !== targetId) {
      memoryBytes.set(previous, offset);
      bufferVersion += 1;
      editingWordAddr = null;
      asciiEditAddr = null;
      return false;
    }
    return true;
  } catch (err) {
    if (workspace.sessionEpoch === targetSessionEpoch && targetComp?.id === targetId) {
      memoryBytes.set(previous, offset);
      bufferVersion += 1;
      errorAlert = err instanceof Error ? err.message : String(err);
    } else {
      memoryBytes.set(previous, offset);
      bufferVersion += 1;
      editingWordAddr = null;
      asciiEditAddr = null;
    }
    return false;
  } finally {
    isSaving = false;
    if (targetComp !== null && targetComp.id !== targetId) {
      void refreshLiveMemory();
    } else if (targetComp !== null && workspace.sessionEpoch !== targetSessionEpoch) {
      void refreshLiveMemory();
    }
  }
}

function startWordEdit(wordBaseAddr: number): void {
  if (!canEdit || isLoading || isSaving) return;
  asciiEditAddr = null;
  clearConfirmOpen = false;
  errorAlert = null;
  editingWordAddr = wordBaseAddr;
  wordEditDraft = formatWordHex(memoryBytes, wordBaseAddr, byteOrder);
}

async function commitWordEdit(wordBaseAddr: number, advanceDelta = 4): Promise<void> {
  if (!canEdit || isLoading || isSaving) return;
  const parsed = parseWordHexToBytes(wordEditDraft, byteOrder);
  if (parsed === null) {
    errorAlert = 'Enter 1..8 valid hexadecimal digits (optional 0x prefix).';
    return;
  }
  const targetSessionEpoch = workspace.sessionEpoch;
  const ok = await commitMemoryWrite(wordBaseAddr, parsed);
  if (workspace.sessionEpoch !== targetSessionEpoch) {
    editingWordAddr = null;
    return;
  }
  if (!ok || editingWordAddr !== wordBaseAddr) return;

  if (advanceDelta !== 0) {
    const nextAddr = wordBaseAddr + advanceDelta;
    if (nextAddr >= 0 && nextAddr <= 0xfffc) {
      editingWordAddr = nextAddr;
      wordEditDraft = formatWordHex(memoryBytes, nextAddr, byteOrder);
      highlightedAddr = nextAddr;
      scrollAddrIntoView(nextAddr);
      return;
    }
  }
  editingWordAddr = null;
}

async function handleWordInputKeyDown(event: KeyboardEvent, wordBaseAddr: number): Promise<void> {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    cancelInlineEdit();
    return;
  }
  if (isLoading || isSaving) {
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
    }
    return;
  }
  if (event.key === 'Enter') {
    event.preventDefault();
    await commitWordEdit(wordBaseAddr, 4);
  } else if (event.key === 'Tab') {
    event.preventDefault();
    event.stopPropagation();
    await commitWordEdit(wordBaseAddr, event.shiftKey ? -4 : 4);
  }
}

function startAsciiEdit(byteAddr: number): void {
  if (!canEdit || isLoading || isSaving) return;
  editingWordAddr = null;
  clearConfirmOpen = false;
  errorAlert = null;
  asciiEditAddr = byteAddr;
}

async function handleAsciiInputKeyDown(event: KeyboardEvent, byteAddr: number): Promise<void> {
  if (event.ctrlKey || event.metaKey || event.altKey) return;

  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    cancelInlineEdit();
    return;
  }

  if (isLoading || isSaving) {
    if (
      event.key === 'Backspace' ||
      event.key === 'ArrowLeft' ||
      event.key === 'ArrowRight' ||
      event.key === 'Enter' ||
      (event.key.length === 1 && isPrintableAsciiCode(event.key.charCodeAt(0)))
    ) {
      event.preventDefault();
    }
    return;
  }

  if (event.key === 'Backspace' || event.key === 'ArrowLeft') {
    event.preventDefault();
    const prevAddr = Math.max(0, byteAddr - 1);
    asciiEditAddr = prevAddr;
    highlightedAddr = prevAddr;
    scrollAddrIntoView(prevAddr);
    return;
  }

  if (event.key === 'ArrowRight') {
    event.preventDefault();
    const nextAddr = Math.min(0xffff, byteAddr + 1);
    asciiEditAddr = nextAddr;
    highlightedAddr = nextAddr;
    scrollAddrIntoView(nextAddr);
    return;
  }

  if (event.key === 'Enter') {
    event.preventDefault();
    asciiEditAddr = null;
    return;
  }

  if (event.key.length === 1) {
    const code = event.key.charCodeAt(0);
    if (isPrintableAsciiCode(code)) {
      event.preventDefault();
      const targetSessionEpoch = workspace.sessionEpoch;
      const ok = await commitMemoryWrite(byteAddr, new Uint8Array([code]));
      if (workspace.sessionEpoch !== targetSessionEpoch) {
        asciiEditAddr = null;
        return;
      }
      if (!ok || asciiEditAddr !== byteAddr) return;
      const nextAddr = Math.min(0xffff, byteAddr + 1);
      asciiEditAddr = nextAddr;
      highlightedAddr = nextAddr;
      scrollAddrIntoView(nextAddr);
    }
  }
}

function cancelInlineEdit(): void {
  const prevWord = editingWordAddr;
  const prevAscii = asciiEditAddr;
  editingWordAddr = null;
  asciiEditAddr = null;
  errorAlert = null;
  void tick().then(() => {
    if (prevWord !== null) {
      dialogEl?.querySelector<HTMLButtonElement>(`[data-word-addr="${prevWord}"]`)?.focus();
    } else if (prevAscii !== null) {
      dialogEl?.querySelector<HTMLButtonElement>(`[data-ascii-addr="${prevAscii}"]`)?.focus();
    }
  });
}

function handleJumpSubmit(event: SubmitEvent): void {
  event.preventDefault();
  const parsed = parseJumpAddress(jumpDraft);
  if (parsed === null) {
    errorAlert = 'Enter a valid address between 0x0000 and 0xFFFF (0..65535).';
    return;
  }
  errorAlert = null;
  highlightedAddr = parsed;
  const targetTop = computeJumpScrollTop(
    parsed,
    viewportHeight,
    MEMORY_ROW_COUNT,
    MEMORY_ROW_HEIGHT_PX,
  );
  if (viewportEl !== undefined) {
    viewportEl.scrollTop = targetTop;
  }
  scrollTop = targetTop;
}

async function handleConfirmClearAll(): Promise<void> {
  const comp = targetComp;
  if (comp === null || !canEdit || isLoading || isSaving) return;
  clearConfirmOpen = false;
  editingWordAddr = null;
  asciiEditAddr = null;
  const zeros = new Uint8Array(MEMORY_BYTE_LENGTH);
  await commitMemoryWrite(0, zeros);
}

async function handleRestoreInitial(): Promise<void> {
  const comp = targetComp;
  if (comp === null || !canEdit || isLoading || isSaving) return;
  const targetId = comp.id;
  const targetSessionEpoch = workspace.sessionEpoch;
  editingWordAddr = null;
  asciiEditAddr = null;
  clearConfirmOpen = false;
  isSaving = true;
  errorAlert = null;
  const initial = decodeMemoryChunks(comp.params.initialChunks);
  try {
    // Re-apply initialChunks to live Worker RAM via WriteMemory without mutating initialChunks
    await workspace.writeMemory(targetId, 0, initial);
    if (workspace.sessionEpoch !== targetSessionEpoch) return;
    if (targetComp?.id !== targetId) return;
    memoryBytes.set(initial);
    bufferVersion += 1;
  } catch (err) {
    if (workspace.sessionEpoch === targetSessionEpoch && targetComp?.id === targetId) {
      errorAlert = err instanceof Error ? err.message : String(err);
    }
  } finally {
    isSaving = false;
    if (targetComp !== null && targetComp.id !== targetId) {
      void refreshLiveMemory();
    } else if (targetComp !== null && workspace.sessionEpoch !== targetSessionEpoch) {
      void refreshLiveMemory();
    }
  }
}

function handleBackdropClick(event: MouseEvent): void {
  if (event.target === event.currentTarget) {
    workspace.closeModal();
  }
}

function handleWindowKeyDownCapture(event: KeyboardEvent): void {
  if (event.key !== 'Escape') {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  if (editingWordAddr !== null || asciiEditAddr !== null) {
    cancelInlineEdit();
    return;
  }
  if (clearConfirmOpen) {
    clearConfirmOpen = false;
    return;
  }
  workspace.closeModal();
}

function handleViewportScroll(event: Event): void {
  const target = event.currentTarget as HTMLDivElement;
  scrollTop = target.scrollTop;
}

function isWordHighlighted(wordBase: number): boolean {
  void bufferVersion;
  if (highlightedAddr !== null && highlightedAddr >= wordBase && highlightedAddr < wordBase + 4) {
    return true;
  }
  if (liveAddr !== null && liveAddr >= wordBase && liveAddr < wordBase + 4) {
    return true;
  }
  for (let i = 0; i < 4; i++) {
    if ((memoryBytes[wordBase + i] ?? 0) !== 0) {
      return true;
    }
  }
  return false;
}
</script>

<svelte:window
  onkeydowncapture={handleWindowKeyDownCapture}
  onkeydown={(e) => trapModalTabKey(dialogEl, e)}
/>

<div class="modal-backdrop" role="presentation" onclick={handleBackdropClick}>
  <div
    bind:this={dialogEl}
    class="modal-dialog"
    role="dialog"
    aria-modal="true"
    aria-labelledby="memory-detail-title"
    tabindex="-1"
  >
    <header class="modal-header">
      <div class="header-left">
        <div class="title-row">
          <h2 id="memory-detail-title" class="modal-title">
            {#if targetComp !== null}
              #{targetComp.id} &mdash; {targetComp.label || '64 KiB R/W Memory'}
            {:else}
              64 KiB R/W Memory
            {/if}
          </h2>
          <span class="mode-badge" class:rom={isReadOnlyRom}>
            {isReadOnlyRom ? 'ROM (Read-Only)' : 'RAM (R/W)'}
          </span>
        </div>
        <p class="modal-subtitle">
          65,536 bytes / 16,384 &times; 32-bit words (0x0000&ndash;0xFFFF) &bull;
          {MEMORY_ROW_COUNT} virtual rows &times; {MEMORY_ROW_HEIGHT_PX}px
        </p>
      </div>

      <div class="header-controls">
        <div class="segmented" role="group" aria-label="32-bit word byte order">
          <button
            type="button"
            class="seg-btn"
            class:active={byteOrder === 'BE'}
            onclick={() => (byteOrder = 'BE')}
          >
            Byte-Order (BE)
          </button>
          <button
            type="button"
            class="seg-btn"
            class:active={byteOrder === 'LE'}
            onclick={() => (byteOrder = 'LE')}
          >
            Little-Endian (LE)
          </button>
        </div>

        <button
          type="button"
          class="close-btn"
          aria-label="Close Memory Detail"
          onclick={() => workspace.closeModal()}
        >
          &#10005;
        </button>
      </div>
    </header>

    {#if isPeekMode}
      <div class="status-banner info" role="status">
        <span>
          <strong>Custom IC Peek &mdash; Strictly Read-Only:</strong> Editing live memory is
          disabled while inspecting an internal Custom IC schematic.
        </span>
      </div>
    {:else if isReadOnlyRom && !romUnlocked}
      <div class="status-banner warning" role="status">
        <span>
          <strong>ROM Protection Active &mdash; Cells Locked:</strong> Unlock to program ROM
          contents via <code>WriteMemory</code>.
        </span>
        <button type="button" class="banner-btn" onclick={() => (romUnlocked = true)}>
          Unlock ROM Editing
        </button>
      </div>
    {/if}

    <div class="memory-toolbar">
      <form class="jump-form" onsubmit={handleJumpSubmit}>
        <label class="toolbar-label" for="mem-jump-addr">Jump to Address</label>
        <input
          bind:this={jumpInputEl}
          id="mem-jump-addr"
          class="jump-input"
          type="text"
          placeholder="0x0000..0xFFFF or 0..65535"
          bind:value={jumpDraft}
        />
        <button type="submit" class="toolbar-btn">Go</button>
      </form>

      <div class="telemetry-pill">
        <span>Tick: <strong>{formatTickCount(workspace.telemetry.tick)}</strong></span>
        <span class="sep">&bull;</span>
        <span>ADDR: <strong>{liveAddr !== null ? formatHexAddr(liveAddr) : '----'}</strong></span>
        <span class="sep">&bull;</span>
        <span class:running={workspace.isRunning}>
          {workspace.isRunning ? 'Running' : 'Paused'}
        </span>
      </div>

      <button
        type="button"
        class="toolbar-btn"
        disabled={isLoading || isSaving || isPeekMode}
        title="Issue ReadMemory RPC to fetch live 64 KiB contents"
        onclick={() => void refreshLiveMemory()}
      >
        {isLoading ? 'Reading...' : 'Refresh Live'}
      </button>

      <label class="save-init-toggle">
        <input type="checkbox" bind:checked={saveToInitialImage} disabled={!canEdit || isSaving} />
        <span>Save edits to Initial Image</span>
      </label>
    </div>

    {#if errorAlert !== null}
      <div class="status-banner danger" role="alert">
        <span>{errorAlert}</span>
        <button type="button" class="banner-btn" onclick={() => (errorAlert = null)}>Dismiss</button>
      </div>
    {/if}

    {#if clearConfirmOpen}
      <div class="status-banner danger" role="alert">
        <span>
          <strong>Confirm Clear Memory:</strong> Clear all 65,536 bytes to <code>0x00</code>?
        </span>
        <div class="banner-actions">
          <button
            type="button"
            class="banner-btn danger"
            disabled={!isInteractiveEdit}
            onclick={() => void handleConfirmClearAll()}
          >
            Confirm Clear All
          </button>
          <button type="button" class="banner-btn" onclick={() => (clearConfirmOpen = false)}>
            Cancel
          </button>
        </div>
      </div>
    {/if}

    <div
      bind:this={viewportEl}
      class="memory-table-viewport"
      onscroll={handleViewportScroll}
    >
      <div class="table-sticky-header">
        <span class="col-addr">BASE ADDR</span>
        <span class="col-word">WORD +0</span>
        <span class="col-word">WORD +4</span>
        <span class="col-word">WORD +8</span>
        <span class="col-word">WORD +C</span>
        <span class="col-ascii">ASCII (16 BYTES)</span>
      </div>

      <div class="virtual-spacer" style:height={`${TOTAL_VIRTUAL_HEIGHT_PX}px`}>
        {#each visibleRowIndices as rowIdx (rowIdx)}
          {@const rowBase = rowIdx * MEMORY_BYTES_PER_ROW}
          {@const isLiveRow = liveAddr !== null && (liveAddr >>> 4) === rowIdx}
          <div
            class="memory-row"
            class:live-row={isLiveRow}
            style:top={`${rowIdx * MEMORY_ROW_HEIGHT_PX}px`}
            style:height={`${MEMORY_ROW_HEIGHT_PX}px`}
          >
            <span class="cell-addr">
              <span class="live-arrow" aria-hidden="true">{isLiveRow ? '▶' : ''}</span>
              {formatHexAddr(rowBase)}
            </span>

            {#each WORD_OFFSETS as wOff (wOff)}
              {@const wordBase = rowBase + wOff}
              {#if editingWordAddr === wordBase}
                <input
                  bind:this={wordInputEl}
                  class="word-edit-input"
                  type="text"
                  maxlength="10"
                  readonly={isSaving || isLoading}
                  aria-label={`Edit 32-bit word at ${formatHexAddr(wordBase)}`}
                  bind:value={wordEditDraft}
                  onkeydown={(e) => void handleWordInputKeyDown(e, wordBase)}
                  onblur={() => {
                    if (editingWordAddr === wordBase) {
                      editingWordAddr = null;
                    }
                  }}
                />
              {:else}
                {@const wordText =
                  (void bufferVersion, formatWordHex(memoryBytes, wordBase, byteOrder))}
                <button
                  type="button"
                  class="word-cell-btn"
                  class:nonzero={isWordHighlighted(wordBase)}
                  class:live-cell={liveAddr !== null && liveAddr >= wordBase && liveAddr < wordBase + 4}
                  data-word-addr={wordBase}
                  disabled={!isInteractiveEdit}
                  title={isInteractiveEdit
                    ? `Click to edit 32-bit word at ${formatHexAddr(wordBase)} (${byteOrder})`
                    : formatHexAddr(wordBase)}
                  onclick={() => startWordEdit(wordBase)}
                >
                  {wordText}
                </button>
              {/if}
            {/each}

            <div class="ascii-row-cells" aria-label={`ASCII bytes at ${formatHexAddr(rowBase)}`}>
              {#each ASCII_OFFSETS as bOff (bOff)}
                {@const byteAddr = rowBase + bOff}
                {@const byteVal = (void bufferVersion, memoryBytes[byteAddr] ?? 0)}
                {#if asciiEditAddr === byteAddr}
                  <input
                    bind:this={asciiInputEl}
                    class="ascii-slot-input"
                    type="text"
                    readonly
                    value={formatAsciiChar(byteVal)}
                    aria-label={`Edit ASCII byte at ${formatHexAddr(byteAddr)} (printable 0x20..0x7E)`}
                    onkeydown={(e) => void handleAsciiInputKeyDown(e, byteAddr)}
                    onblur={() => {
                      if (asciiEditAddr === byteAddr) {
                        asciiEditAddr = null;
                      }
                    }}
                  />
                {:else}
                  <button
                    type="button"
                    class="ascii-slot-btn"
                    class:nonzero={byteVal !== 0}
                    class:highlighted={highlightedAddr === byteAddr || liveAddr === byteAddr}
                    data-ascii-addr={byteAddr}
                    disabled={!isInteractiveEdit}
                    title={`${formatHexAddr(byteAddr)}: 0x${byteVal.toString(16).toUpperCase().padStart(2, '0')}`}
                    onclick={() => startAsciiEdit(byteAddr)}
                  >
                    {formatAsciiChar(byteVal)}
                  </button>
                {/if}
              {/each}
            </div>
          </div>
        {/each}
      </div>
    </div>

    <footer class="modal-footer">
      <div class="footer-meta">
        <span>65,536 bytes (16,384 words)</span>
        <span class="sep">&bull;</span>
        <span>Non-zero bytes: <strong>{nonZeroCount}</strong></span>
        <span class="sep">&bull;</span>
        <span>Printable ASCII: <code>0x20..0x7E</code></span>
        {#if isSaving}
          <span class="sep">&bull;</span>
          <span class="saving-tag">Writing...</span>
        {/if}
      </div>

      <div class="footer-actions">
        <button
          type="button"
          class="footer-btn danger"
          disabled={!isInteractiveEdit}
          onclick={() => (clearConfirmOpen = true)}
        >
          Clear Memory...
        </button>
        <button
          type="button"
          class="footer-btn"
          disabled={!isInteractiveEdit}
          onclick={() => void handleRestoreInitial()}
        >
          Restore Initial
        </button>
        <button type="button" class="footer-btn primary" onclick={() => workspace.closeModal()}>
          Close
        </button>
      </div>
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
    width: min(1040px, calc(100vw - 32px));
    max-height: calc(100vh - 48px);
    height: min(760px, calc(100vh - 48px));
    background: var(--bg-panel);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-lg);
    box-shadow: 0 20px 48px rgba(0, 0, 0, 0.55);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .modal-header {
    padding: 12px 16px;
    border-bottom: 1px solid var(--border-default);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-shrink: 0;
  }

  .header-left {
    min-width: 0;
  }

  .title-row {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .modal-title {
    margin: 0;
    font-size: 15px;
    color: var(--text-primary);
  }

  .mode-badge {
    font-family: var(--font-mono);
    font-size: 11px;
    padding: 2px 7px;
    border-radius: var(--radius-sm);
    background: var(--accent-tint);
    border: 1px solid var(--accent-border);
    color: var(--accent-text);
  }

  .mode-badge.rom {
    background: var(--warning-tint);
    border-color: var(--warning-border);
    color: var(--warning-text);
  }

  .modal-subtitle {
    margin: 3px 0 0;
    font-size: 11px;
    color: var(--text-muted);
  }

  .header-controls {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-shrink: 0;
  }

  .segmented {
    display: flex;
    gap: 3px;
    padding: 2px;
    border-radius: var(--radius-md);
    background: var(--bg-input);
    border: 1px solid var(--border-default);
  }

  .seg-btn {
    height: 26px;
    padding: 0 9px;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-secondary);
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
  }

  .seg-btn.active {
    background: var(--accent-tint);
    color: var(--accent-text);
    box-shadow: inset 0 0 0 1px var(--accent-border);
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

  .status-banner {
    padding: 8px 16px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    font-size: 12px;
    flex-shrink: 0;
    border-bottom: 1px solid var(--border-default);
  }

  .status-banner.info {
    background: var(--accent-tint);
    color: var(--accent-text);
  }

  .status-banner.warning {
    background: var(--warning-tint);
    color: var(--warning-text);
  }

  .status-banner.danger {
    background: var(--danger-tint);
    color: var(--danger-text);
  }

  .banner-actions {
    display: flex;
    gap: 6px;
  }

  .banner-btn {
    height: 26px;
    padding: 0 10px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-strong);
    background: var(--bg-ctrl);
    color: var(--text-primary);
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }

  .banner-btn.danger {
    border-color: var(--danger-border);
    background: var(--danger-base);
    color: #fff;
  }

  .memory-toolbar {
    padding: 8px 16px;
    border-bottom: 1px solid var(--border-default);
    background: var(--bg-panel-subtle);
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
    flex-shrink: 0;
  }

  .jump-form {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .toolbar-label {
    font-size: 11px;
    font-weight: 600;
    color: var(--text-secondary);
  }

  .jump-input {
    width: 170px;
    height: 28px;
    padding: 0 8px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-default);
    background: var(--bg-input);
    font-family: var(--font-mono);
    font-size: 12px;
  }

  .toolbar-btn {
    height: 28px;
    padding: 0 10px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-default);
    background: var(--bg-ctrl);
    color: var(--text-primary);
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }

  .toolbar-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .telemetry-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    border-radius: 999px;
    border: 1px solid var(--border-default);
    background: var(--bg-input);
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--text-secondary);
  }

  .telemetry-pill .running {
    color: var(--success-text);
  }

  .sep {
    color: var(--text-muted);
  }

  .save-init-toggle {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--text-secondary);
    cursor: pointer;
  }

  .memory-table-viewport {
    flex: 1;
    min-height: 280px;
    overflow-y: auto;
    overflow-x: hidden;
    background: var(--bg-input);
    position: relative;
  }

  .table-sticky-header {
    position: sticky;
    top: 0;
    z-index: 2;
    height: 28px;
    padding: 0 12px;
    display: grid;
    grid-template-columns: 92px repeat(4, 108px) 1fr;
    align-items: center;
    gap: 8px;
    background: var(--bg-panel-subtle);
    border-bottom: 1px solid var(--border-default);
    font-family: var(--font-mono);
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.05em;
    color: var(--text-muted);
  }

  .virtual-spacer {
    position: relative;
    width: 100%;
  }

  .memory-row {
    position: absolute;
    left: 0;
    right: 0;
    padding: 0 12px;
    display: grid;
    grid-template-columns: 92px repeat(4, 108px) 1fr;
    align-items: center;
    gap: 8px;
    border-bottom: 1px solid var(--border-subtle);
    font-family: var(--font-mono);
    font-size: 12px;
  }

  .memory-row.live-row {
    background: var(--accent-tint);
  }

  .cell-addr {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--text-muted);
    font-size: 11px;
  }

  .live-arrow {
    display: inline-block;
    width: 12px;
    color: var(--accent-bright);
    font-size: 10px;
  }

  .word-cell-btn,
  .word-edit-input {
    width: 100%;
    height: 26px;
    padding: 0 6px;
    border-radius: var(--radius-sm);
    font-family: var(--font-mono);
    font-size: 12px;
    text-align: center;
  }

  .word-cell-btn {
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
  }

  .word-cell-btn:hover:not(:disabled) {
    background: var(--bg-ctrl);
    border-color: var(--border-default);
    color: var(--text-primary);
  }

  .word-cell-btn:disabled {
    cursor: default;
  }

  .word-cell-btn.nonzero {
    background: var(--warning-tint);
    color: var(--warning-text);
  }

  .word-cell-btn.live-cell {
    border-color: var(--accent-border);
  }

  .word-edit-input {
    border: 1px solid var(--accent-border);
    background: var(--bg-panel);
    color: var(--text-primary);
  }

  .ascii-row-cells {
    display: grid;
    grid-template-columns: repeat(16, minmax(0, 1fr));
    gap: 1px;
    align-items: center;
  }

  .ascii-slot-btn,
  .ascii-slot-input {
    width: 100%;
    height: 24px;
    padding: 0;
    border-radius: 2px;
    font-family: var(--font-mono);
    font-size: 12px;
    text-align: center;
  }

  .ascii-slot-btn {
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
  }

  .ascii-slot-btn:hover:not(:disabled) {
    background: var(--bg-ctrl);
    color: var(--text-primary);
  }

  .ascii-slot-btn:disabled {
    cursor: default;
  }

  .ascii-slot-btn.nonzero {
    color: var(--warning-text);
    background: var(--warning-tint);
  }

  .ascii-slot-btn.highlighted {
    border-color: var(--accent-border);
  }

  .ascii-slot-input {
    border: 1px solid var(--accent-border);
    background: var(--accent-primary);
    color: #fff;
  }

  .modal-footer {
    padding: 10px 16px;
    border-top: 1px solid var(--border-default);
    background: var(--bg-panel-subtle);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-shrink: 0;
  }

  .footer-meta {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 11px;
    color: var(--text-muted);
    flex-wrap: wrap;
  }

  .saving-tag {
    color: var(--accent-text);
    font-weight: 600;
  }

  .footer-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }

  .footer-btn {
    height: 30px;
    padding: 0 12px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border-default);
    background: var(--bg-ctrl);
    color: var(--text-primary);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }

  .footer-btn.primary {
    border-color: var(--accent-border);
    background: var(--accent-primary);
    color: #fff;
  }

  .footer-btn.danger {
    border-color: var(--danger-border);
    background: var(--danger-tint);
    color: var(--danger-text);
  }

  .footer-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
</style>
