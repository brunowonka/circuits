<script lang="ts">
import type { ComponentDescriptor, ComponentTypeId, PaletteCategory } from '../../core';
import type { WorkspaceStore } from '../state/workspace.svelte';

interface Props {
  workspace: WorkspaceStore;
}

const { workspace }: Props = $props();

const CATEGORIES: readonly PaletteCategory[] = [
  'Logic Gates',
  'Multiplexers',
  'Sequential',
  'Memory',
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
        placeholder="Search parts (e.g. nand, mux, alu, 64k)..."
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
                      <span class="part-glyph" aria-hidden="true">
                        <svg
                          class="part-glyph-svg"
                          width="13"
                          height="13"
                          viewBox="0 0 16 16"
                          fill="none"
                          stroke="currentColor"
                          stroke-width="1.4"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                          aria-hidden="true"
                        >
                          {#if item.typeId === 'gate_not'}
                            <path d="M2 3l8 5-8 5z" />
                            <circle cx="12" cy="8" r="1.5" />
                          {:else if item.typeId === 'gate_and'}
                            <path d="M3 3h4a5 5 0 0 1 0 10H3z" />
                          {:else if item.typeId === 'gate_nand'}
                            <path d="M2 3h4a5 5 0 0 1 0 10H2z" />
                            <circle cx="12.5" cy="8" r="1.5" />
                          {:else if item.typeId === 'gate_or'}
                            <path d="M2 3c2 3 2 7 0 10 5 0 9-2.5 11-5-2-2.5-6-5-11-5z" />
                          {:else if item.typeId === 'gate_nor'}
                            <path d="M1.5 3c1.8 3 1.8 7 0 10 4.2 0 7.5-2.5 9-5-1.5-2.5-4.8-5-9-5z" />
                            <circle cx="12.5" cy="8" r="1.5" />
                          {:else if item.typeId === 'gate_xor'}
                            <path d="M1.5 3c2 3 2 7 0 10" />
                            <path d="M4 3c2 3 2 7 0 10 4.5 0 8-2.5 10-5-2-2.5-5.5-5-10-5z" />
                          {:else if item.typeId === 'gate_xnor'}
                            <path d="M1 3c1.8 3 1.8 7 0 10" />
                            <path d="M3.2 3c1.8 3 1.8 7 0 10 3.8 0 6.5-2.5 8-5-1.5-2.5-4.2-5-8-5z" />
                            <circle cx="13" cy="8" r="1.5" />
                          {:else if item.typeId === 'gate_and_4'}
                            <path d="M1 3.5h2M1 6.5h2M1 9.5h2M1 12.5h2M3 2.5h4.5a5.5 5.5 0 0 1 0 11H3zM13 8h2" />
                          {:else if item.typeId === 'gate_and_8'}
                            <path d="M1.5 2.5v11M1.5 4h1.5M1.5 8h1.5M1.5 12h1.5M3 2.5h4.5a5.5 5.5 0 0 1 0 11H3zM13 8h2" />
                          {:else if item.typeId === 'gate_nor_4'}
                            <path d="M1 3.5h1.8M1 6.5h1.8M1 9.5h1.8M1 12.5h1.8" />
                            <path d="M2.5 2.5c1.5 3 1.5 8 0 11 4.5 0 7.5-2.5 9-5.5-1.5-3-4.5-5.5-9-5.5z" />
                            <circle cx="13" cy="8" r="1.5" />
                          {:else if item.typeId === 'gate_nor_8'}
                            <path d="M1.2 2.5v11M1.2 4h1.3M1.2 8h1.3M1.2 12h1.3" />
                            <path d="M2.5 2.5c1.5 3 1.5 8 0 11 4.5 0 7.5-2.5 9-5.5-1.5-3-4.5-5.5-9-5.5z" />
                            <circle cx="13" cy="8" r="1.5" />
                          {:else}
                            <path d="M8 2l6 6-6 6-6-6z" />
                          {/if}
                        </svg>
                      </span>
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
                          {#if item.typeId === 'mux_2to1_1' || item.typeId === 'mux_2to1_4' || item.typeId === 'mux_2to1_8'}
                            <svg
                              class="part-glyph-svg"
                              width="14"
                              height="14"
                              viewBox="0 0 16 16"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.4"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                              aria-hidden="true"
                            >
                              <path d="M3 2l10 3v6l-10 3z" />
                              <path d="M3 8h10M7 13v2" />
                            </svg>
                          {:else if item.typeId === 'mux_4to1_1' || item.typeId === 'mux_4to1_4' || item.typeId === 'mux_4to1_8' || item.typeId === 'mux_8to1_1'}
                            <svg
                              class="part-glyph-svg"
                              width="14"
                              height="14"
                              viewBox="0 0 16 16"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.4"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                              aria-hidden="true"
                            >
                              <path d="M3 1.5l10 2.8v7.4L3 14.5z" />
                              <path d="M3 5.8h10M3 10.2h10M6 13.5V15M9 12.6V15" />
                            </svg>
                          {:else if item.typeId === 'dec_2to4' || item.typeId === 'dec_3to8'}
                            <svg
                              class="part-glyph-svg"
                              width="14"
                              height="14"
                              viewBox="0 0 16 16"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.4"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                              aria-hidden="true"
                            >
                              <path d="M13 1.5l-10 2.8v7.4l10 2.8z" />
                              <path d="M1.2 6H3M1.2 10H3M13 4.5h1.8M13 8h1.8M13 11.5h1.8" />
                            </svg>
                          {:else if item.typeId === 'ff_d' || item.typeId === 'ff_sr' || item.typeId === 'ff_jk' || item.typeId === 'ff_t'}
                            &#9707;
                          {:else if item.typeId === 'seq_latch_8'}
                            &#9638;
                          {:else if item.typeId === 'seq_counter_8'}
                            &#8635;
                          {:else if item.typeId === 'seq_reg_8' || item.typeId === 'seq_reg_4'}
                            <svg
                              class="part-glyph-svg"
                              width="14"
                              height="14"
                              viewBox="0 0 16 16"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.4"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                              aria-hidden="true"
                            >
                              <rect x="2.5" y="2" width="11" height="12" rx="1.2" />
                              <path d="M2.5 10l2.3 1.2-2.3 1.2M6 6h4M8 4v4" />
                            </svg>
                          {:else if item.typeId === 'seq_pc_8'}
                            <svg
                              class="part-glyph-svg"
                              width="14"
                              height="14"
                              viewBox="0 0 16 16"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.4"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                              aria-hidden="true"
                            >
                              <rect x="2.5" y="2" width="11" height="12" rx="1.2" />
                              <path d="M2.5 10.5l2.3 1.1-2.3 1.1M5.5 6.5h4.5M8.5 4.8l1.7 1.7-1.7 1.7" />
                            </svg>
                          {:else if item.typeId === 'seq_regfile_4x8'}
                            <svg
                              class="part-glyph-svg"
                              width="14"
                              height="14"
                              viewBox="0 0 16 16"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.4"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                              aria-hidden="true"
                            >
                              <rect x="2.5" y="2" width="11" height="12" rx="1.2" />
                              <path d="M2.5 5h11M2.5 8h11M2.5 11h11" />
                            </svg>
                          {:else if item.typeId === 'seq_ring_4'}
                            <svg
                              class="part-glyph-svg"
                              width="14"
                              height="14"
                              viewBox="0 0 16 16"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.4"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                              aria-hidden="true"
                            >
                              <circle cx="8" cy="8" r="5" />
                              <circle cx="8" cy="3" r="1.1" fill="currentColor" />
                              <path d="M11 6l1.5 1.5" />
                            </svg>
                          {:else if item.typeId === 'seq_roll_latch_8'}
                            <svg
                              class="part-glyph-svg"
                              width="14"
                              height="14"
                              viewBox="0 0 16 16"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.4"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                              aria-hidden="true"
                            >
                              <rect x="2.5" y="2" width="11" height="12" rx="1" />
                              <path d="M2.5 10.5l2.5 1.2-2.5 1.2" />
                              <path d="M6.2 6.5a2.4 2.4 0 1 1 3.6 2.1M10.4 6.2l-.3 2.2-2.2-.3" />
                            </svg>
                          {:else if item.typeId === 'mem_rw_64k'}
                            <svg
                              class="part-glyph-svg"
                              width="14"
                              height="14"
                              viewBox="0 0 16 16"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.4"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                              aria-hidden="true"
                            >
                              <rect x="3" y="2" width="10.5" height="12" rx="1" />
                              <path d="M3 6h10.5M3 10h10.5M8.2 2v12M1.2 4.5H3M1.2 8H3M1.2 11.5H3" />
                            </svg>
                          {:else if item.typeId === 'arith_adder_8'}
                            &#931;
                          {:else if item.typeId === 'arith_alu_8'}
                            <svg
                              class="part-glyph-svg"
                              width="14"
                              height="14"
                              viewBox="0 0 16 16"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.4"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                              aria-hidden="true"
                            >
                              <rect x="2.5" y="2" width="11" height="12" rx="1.5" />
                              <path d="M5 6h3M6.5 4.5v3M9.5 10.5l2 2M11.5 10.5l-2 2" />
                            </svg>
                          {:else if item.typeId === 'io_button'}
                            &#9673;
                          {:else if item.typeId === 'io_switch'}
                            &#9645;
                          {:else if item.typeId === 'io_clock'}
                            &#9098;
                          {:else if item.typeId === 'io_input_8'}
                            &#8645;
                          {:else if item.typeId === 'io_ascii_input'}
                            <svg
                              class="part-glyph-svg"
                              width="14"
                              height="14"
                              viewBox="0 0 16 16"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.4"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                              aria-hidden="true"
                            >
                              <rect x="2" y="2.5" width="12" height="11" rx="1.8" />
                              <path d="M5.5 10.5L8 5l2.5 5.5M6.3 9h3.4" />
                            </svg>
                          {:else if item.typeId === 'io_const_1'}
                            <svg
                              class="part-glyph-svg"
                              width="14"
                              height="14"
                              viewBox="0 0 16 16"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.5"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                              aria-hidden="true"
                            >
                              <path d="M4 3h8M8 3v10M8 8h5" />
                            </svg>
                          {:else if item.typeId === 'io_led'}
                            &#9679;
                          {:else if item.typeId === 'io_7seg'}
                            &#9647;
                          {:else if item.typeId === 'io_color_led'}
                            &#9678;
                          {:else if item.typeId === 'io_scope_8'}
                            &#9776;
                          {:else if item.typeId === 'io_ascii_display'}
                            <svg
                              class="part-glyph-svg"
                              width="14"
                              height="14"
                              viewBox="0 0 16 16"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.4"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                              aria-hidden="true"
                            >
                              <rect x="1.5" y="3" width="13" height="10" rx="1.5" />
                              <path d="M3.5 8h4M9.5 6.5v3M11.5 8h1" />
                            </svg>
                          {:else if item.typeId === 'io_dot_matrix_16'}
                            <svg
                              class="part-glyph-svg"
                              width="14"
                              height="14"
                              viewBox="0 0 16 16"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.3"
                              aria-hidden="true"
                            >
                              <rect x="2" y="2" width="12" height="12" rx="1.5" />
                              <circle cx="5" cy="5" r="0.9" fill="currentColor" stroke="none" />
                              <circle cx="8" cy="5" r="0.9" fill="currentColor" stroke="none" />
                              <circle cx="11" cy="5" r="0.9" fill="currentColor" stroke="none" />
                              <circle cx="5" cy="8" r="0.9" fill="currentColor" stroke="none" />
                              <circle cx="8" cy="8" r="0.9" fill="currentColor" stroke="none" />
                              <circle cx="11" cy="11" r="0.9" fill="currentColor" stroke="none" />
                            </svg>
                          {:else if item.typeId === 'port_input'}
                            &#8674;
                          {:else if item.typeId === 'port_output'}
                            &#8672;
                          {:else if item.typeId === 'anno_tunnel'}
                            <svg
                              class="part-glyph-svg"
                              width="14"
                              height="14"
                              viewBox="0 0 16 16"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.4"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                              aria-hidden="true"
                            >
                              <path d="M1.5 8H4M4 4h6.5l3.5 4-3.5 4H4z" />
                            </svg>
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
                          {:else if item.typeId === 'anno_note'}
                            <svg
                              class="part-glyph-svg"
                              width="14"
                              height="14"
                              viewBox="0 0 16 16"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.35"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                              aria-hidden="true"
                            >
                              <path d="M3 2h7l3 3v9H3z" />
                              <path d="M10 2v3h3" />
                              <path d="M5 7.5h6M5 10h6M5 12.2h3.5" />
                            </svg>
                          {:else if item.typeId === 'anno_inline_note'}
                            <svg
                              class="part-glyph-svg"
                              width="14"
                              height="14"
                              viewBox="0 0 16 16"
                              fill="none"
                              stroke="currentColor"
                              stroke-linecap="round"
                              aria-hidden="true"
                            >
                              <rect
                                x="1.5"
                                y="2.5"
                                width="13"
                                height="11"
                                rx="1.5"
                                stroke-width="1.4"
                                stroke-dasharray="3 2"
                              />
                              <path d="M4 6h8M4 8.5h6.5M4 11h5" stroke-width="1.3" />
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
    min-width: 0;
    height: 34px;
    padding: 0 6px;
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: 11px;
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
