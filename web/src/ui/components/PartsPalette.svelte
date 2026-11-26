<script lang="ts">
import type { ComponentDescriptor, ComponentTypeId, PaletteCategory } from '../../core';
import type { WorkspaceStore } from '../state/workspace.svelte';

interface Props {
  workspace: WorkspaceStore;
}

const { workspace }: Props = $props();

const CATEGORIES: readonly PaletteCategory[] = [
  'Logic Gates',
  'Sequential',
  'Arithmetic',
  'Inputs & Sources',
  'Indicators & Displays',
  'Subcircuit Ports',
  'Annotations',
  'Custom ICs',
];

let collapsedGroups = $state<Record<string, boolean>>({});

const isPaletteCollapsed = $derived(workspace.preferences.paletteCollapsed);
const hasQuery = $derived(workspace.paletteSearchQuery.trim().length > 0);

function itemsForCategory(category: PaletteCategory): readonly ComponentDescriptor[] {
  return workspace.filteredCatalog.filter((item) => item.category === category);
}

function toggleGroup(category: PaletteCategory): void {
  collapsedGroups = {
    ...collapsedGroups,
    [category]: !collapsedGroups[category],
  };
}

function isGroupCollapsed(category: PaletteCategory): boolean {
  if (hasQuery) return false;
  return collapsedGroups[category] === true;
}

function shortGateName(desc: ComponentDescriptor): string {
  return desc.name.replace(/\s+Gate$/i, '');
}

function customIcPinSummary(typeId: ComponentTypeId): string {
  const def = workspace.project.customIcs.find((ic) => ic.typeId === typeId);
  if (!def) return '';
  return `${def.inputs.length}→${def.outputs.length}`;
}

function handleSearchInput(event: Event): void {
  const target = event.currentTarget as HTMLInputElement;
  workspace.setPaletteSearchQuery(target.value);
}

function handleSearchKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    if (workspace.paletteSearchQuery.length > 0) {
      workspace.setPaletteSearchQuery('');
    } else {
      workspace.armPlacement(null);
      (event.currentTarget as HTMLInputElement).blur();
    }
  }
}

function handleDragStart(event: DragEvent, typeId: ComponentTypeId): void {
  if (workspace.activePeekIc !== null || !event.dataTransfer) return;
  event.dataTransfer.effectAllowed = 'copy';
  event.dataTransfer.setData('application/x-circuits-typeid', typeId);
  event.dataTransfer.setData('text/plain', typeId);
}
</script>

{#if isPaletteCollapsed}
  <aside class="palette palette-collapsed" aria-label="Parts Palette (Collapsed)">
    <button
      type="button"
      class="collapse-rail-btn"
      aria-expanded="false"
      aria-label="Expand Parts Palette"
      title="Expand Parts Palette"
      onclick={() => workspace.togglePaletteCollapsed()}
    >
      &#9654;
    </button>
    <span class="collapsed-label">PARTS</span>
  </aside>
{:else}
  <aside class="palette" aria-label="Parts Palette">
    <div class="palette-header">
      <h2 class="palette-title">PARTS PALETTE</h2>
      <button
        type="button"
        class="collapse-btn"
        aria-expanded="true"
        aria-label="Collapse Parts Palette"
        title="Collapse Parts Palette"
        onclick={() => workspace.togglePaletteCollapsed()}
      >
        &#9664;
      </button>
    </div>

    <div class="search-wrap">
      <input
        type="search"
        class="search-input"
        placeholder="Search parts (e.g. nand, clock)..."
        value={workspace.paletteSearchQuery}
        oninput={handleSearchInput}
        onkeydown={handleSearchKeydown}
        aria-label="Search parts"
      />
      {#if workspace.paletteSearchQuery.length > 0}
        <button
          type="button"
          class="clear-search-btn"
          aria-label="Clear search"
          onclick={() => workspace.setPaletteSearchQuery('')}
        >
          &#10005;
        </button>
      {/if}
    </div>

    <div class="palette-scroll">
      {#each CATEGORIES as category (category)}
        {@const items = itemsForCategory(category)}
        {#if items.length > 0 || category === 'Custom ICs'}
          <section class="category-section">
            <button
              type="button"
              class="category-header"
              aria-expanded={!isGroupCollapsed(category)}
              onclick={() => toggleGroup(category)}
            >
              <span class="cat-chevron" aria-hidden="true">
                {isGroupCollapsed(category) ? '▸' : '▾'}
              </span>
              <span class="cat-name">{category.toUpperCase()} ({items.length})</span>
            </button>

            {#if !isGroupCollapsed(category)}
              {#if category === 'Logic Gates'}
                <div class="gate-grid">
                  {#each items as item (item.typeId)}
                    {@const armed = workspace.armedComponentTypeId === item.typeId}
                    <button
                      type="button"
                      class="part-chip"
                      class:armed
                      draggable={workspace.activePeekIc === null}
                      disabled={workspace.activePeekIc !== null}
                      ondragstart={(e) => handleDragStart(e, item.typeId)}
                      onclick={() => workspace.toggleArmPlacement(item.typeId)}
                      ondblclick={() => workspace.placeComponent(item.typeId)}
                      title={`Click to arm ${item.name} or double-click to place`}
                    >
                      <span class="part-glyph" aria-hidden="true">&#9670;</span>
                      <span class="part-name">{shortGateName(item)}</span>
                    </button>
                  {/each}
                </div>
              {:else}
                <div class="part-list">
                  {#each items as item (item.typeId)}
                    {@const armed = workspace.armedComponentTypeId === item.typeId}
                    <button
                      type="button"
                      class="part-row"
                      class:armed
                      draggable={workspace.activePeekIc === null}
                      disabled={workspace.activePeekIc !== null}
                      ondragstart={(e) => handleDragStart(e, item.typeId)}
                      onclick={() => workspace.toggleArmPlacement(item.typeId)}
                      ondblclick={() => workspace.placeComponent(item.typeId)}
                      title={`Click to arm ${item.name} or double-click to place`}
                    >
                      <span class="row-left">
                        <span class="part-glyph" aria-hidden="true">
                          {#if item.typeId === 'ff_d' || item.typeId === 'ff_sr' || item.typeId === 'ff_jk' || item.typeId === 'ff_t'}
                            &#9707;
                          {:else if item.typeId === 'seq_latch_8'}
                            &#9638;
                          {:else if item.typeId === 'seq_counter_8'}
                            &#8635;
                          {:else if item.typeId === 'arith_adder_8'}
                            &#931;
                          {:else if item.typeId === 'io_button'}
                            &#9673;
                          {:else if item.typeId === 'io_switch'}
                            &#9645;
                          {:else if item.typeId === 'io_clock'}
                            &#9098;
                          {:else if item.typeId === 'io_input_8'}
                            &#8645;
                          {:else if item.typeId === 'io_led'}
                            &#9679;
                          {:else if item.typeId === 'io_7seg'}
                            &#9647;
                          {:else if item.typeId === 'io_color_led'}
                            &#9678;
                          {:else if item.typeId === 'io_scope_8'}
                            &#9776;
                          {:else if item.typeId === 'port_input'}
                            &#8674;
                          {:else if item.typeId === 'port_output'}
                            &#8672;
                          {:else if item.typeId === 'anno_box'}
                            <svg
                              class="part-glyph-svg"
                              width="14"
                              height="14"
                              viewBox="0 0 16 16"
                              aria-hidden="true"
                            >
                              <rect
                                x="2"
                                y="3"
                                width="12"
                                height="10"
                                rx="1.5"
                                fill="none"
                                stroke="currentColor"
                                stroke-width="1.5"
                                stroke-dasharray="3 2"
                              />
                            </svg>
                          {:else if item.typeId === 'anno_label'}
                            <svg
                              class="part-glyph-svg"
                              width="14"
                              height="14"
                              viewBox="0 0 16 16"
                              aria-hidden="true"
                            >
                              <path
                                d="M3 4h10M8 4v9M6 13h4"
                                fill="none"
                                stroke="currentColor"
                                stroke-width="1.6"
                                stroke-linecap="round"
                              />
                            </svg>
                          {:else}
                            &#9635;
                          {/if}
                        </span>
                        <span class="part-name">{item.name}</span>
                      </span>
                      {#if item.isCustom}
                        <span class="pin-summary">{customIcPinSummary(item.typeId)}</span>
                      {/if}
                    </button>
                  {/each}

                  {#if category === 'Custom ICs'}
                    {#if items.length === 0 && !hasQuery}
                      <p class="empty-ic-note">No Custom ICs saved yet.</p>
                    {/if}
                    <button
                      type="button"
                      class="package-ic-btn"
                      disabled={workspace.activePeekIc !== null}
                      onclick={() => workspace.openPackageIcModal()}
                    >
                      + Package Current as IC...
                    </button>
                  {/if}
                </div>
              {/if}
            {/if}
          </section>
        {/if}
      {/each}

      {#if workspace.filteredCatalog.length === 0 && hasQuery}
        <p class="no-matches">No parts match "{workspace.paletteSearchQuery}".</p>
      {/if}
    </div>

    <div class="palette-footer">Click part to place; Esc to cancel</div>
  </aside>
{/if}

<style>
  .palette {
    width: var(--palette-width);
    height: 100%;
    flex-shrink: 0;
    background: var(--bg-panel);
    border-right: 1px solid var(--border-default);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .palette-collapsed {
    width: var(--palette-collapsed-width);
    align-items: center;
    padding-top: 10px;
    gap: 14px;
  }

  .collapse-rail-btn,
  .collapse-btn {
    width: 24px;
    height: 24px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-default);
    background: var(--bg-ctrl);
    color: var(--text-secondary);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 10px;
  }

  .collapse-rail-btn:hover,
  .collapse-btn:hover {
    background: var(--bg-ctrl-hover);
    color: var(--text-primary);
  }

  .collapsed-label {
    writing-mode: vertical-rl;
    text-orientation: mixed;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.14em;
    color: var(--text-muted);
    user-select: none;
  }

  .palette-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 12px 8px;
  }

  .palette-title {
    margin: 0;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.08em;
    color: var(--text-muted);
  }

  .search-wrap {
    position: relative;
    padding: 0 12px 10px;
    border-bottom: 1px solid var(--border-subtle);
  }

  .search-input {
    width: 100%;
    height: 30px;
    padding: 0 26px 0 10px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border-default);
    background: var(--bg-input);
    color: var(--text-primary);
    font-size: 12px;
  }

  .search-input::placeholder {
    color: var(--text-muted);
  }

  .clear-search-btn {
    position: absolute;
    right: 18px;
    top: 5px;
    width: 20px;
    height: 20px;
    border: none;
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
    font-size: 11px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .clear-search-btn:hover {
    color: var(--text-primary);
  }

  .palette-scroll {
    flex: 1;
    overflow-y: auto;
    padding: 8px 12px 12px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .category-section {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .category-header {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 2px 0;
    border: none;
    background: transparent;
    color: var(--text-muted);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.05em;
    cursor: pointer;
    text-align: left;
  }

  .category-header:hover {
    color: var(--text-secondary);
  }

  .gate-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
  }

  .part-chip,
  .part-row {
    border: 1px solid var(--border-default);
    background: var(--bg-panel-subtle);
    color: var(--text-primary);
    border-radius: var(--radius-md);
    cursor: pointer;
    transition: background-color 0.12s ease, border-color 0.12s ease;
  }

  .part-chip {
    height: 36px;
    padding: 0 8px;
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    font-weight: 500;
  }

  .part-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .part-row {
    height: 34px;
    padding: 0 10px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 12px;
    font-weight: 500;
  }

  .row-left {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .part-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .part-glyph {
    color: var(--text-muted);
    font-size: 12px;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .part-glyph-svg {
    display: block;
  }

  .part-chip:hover:not(:disabled),
  .part-row:hover:not(:disabled) {
    background: var(--bg-ctrl);
    border-color: var(--border-strong);
  }

  .part-chip:disabled,
  .part-row:disabled,
  .package-ic-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .part-chip.armed,
  .part-row.armed {
    background: var(--accent-tint);
    border-color: var(--accent-border);
    color: var(--accent-text);
  }

  .pin-summary {
    font-family: var(--font-mono);
    font-size: 10px;
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .empty-ic-note,
  .no-matches {
    margin: 2px 0;
    font-size: 11px;
    color: var(--text-muted);
  }

  .package-ic-btn {
    margin-top: 2px;
    height: 34px;
    padding: 0 10px;
    border-radius: var(--radius-md);
    border: 1px dashed var(--accent-border);
    background: var(--accent-tint);
    color: var(--accent-text);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    text-align: center;
  }

  .package-ic-btn:hover:not(:disabled) {
    background: var(--accent-tint-strong);
  }

  .palette-footer {
    padding: 8px 12px;
    border-top: 1px solid var(--border-subtle);
    font-size: 11px;
    color: var(--text-muted);
  }
</style>
