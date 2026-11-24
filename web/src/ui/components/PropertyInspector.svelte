<script lang="ts">
import {
  type ComponentId,
  LED_COLOR_TOKENS,
  type LedColor,
  type PlacedComponent,
  type RotationDeg,
  getComponentDescriptor,
} from '../../core';
import type { WorkspaceStore } from '../state/workspace.svelte';
import { formatFrequencyHz } from '../state/workspaceLogic';

interface Props {
  workspace: WorkspaceStore;
}

const { workspace }: Props = $props();

const ROTATIONS: readonly RotationDeg[] = [0, 90, 180, 270];
const LED_COLORS: readonly LedColor[] = ['red', 'green', 'yellow', 'blue'];
const CLOCK_PRESETS: readonly number[] = [1, 10, 100];

const GATE_EQUATIONS: Readonly<Record<string, string>> = {
  gate_not: 'Y = ¬A',
  gate_and: 'Y = A ∧ B',
  gate_nand: 'Y = ¬(A ∧ B)',
  gate_or: 'Y = A ∨ B',
  gate_nor: 'Y = ¬(A ∨ B)',
  gate_xor: 'Y = A ⊕ B',
};

let clockValidationErrorState = $state<{ compId: ComponentId; message: string } | null>(null);
let clockInputEl: HTMLInputElement | undefined = $state(undefined);

const selectedComp = $derived(
  workspace.inspectorMode === 'single' ? (workspace.selectedComponents[0] ?? null) : null,
);

const clockValidationError = $derived(
  selectedComp !== null &&
    selectedComp.typeId === 'io_clock' &&
    clockValidationErrorState?.compId === selectedComp.id
    ? clockValidationErrorState.message
    : null,
);

$effect(() => {
  const activeId = selectedComp?.id ?? null;
  if (clockValidationErrorState !== null && clockValidationErrorState.compId !== activeId) {
    clockValidationErrorState = null;
  }
});

const selectedDesc = $derived(
  selectedComp !== null
    ? getComponentDescriptor(selectedComp.typeId, workspace.customIcRegistry)
    : undefined,
);

const totalSelectedCount = $derived(
  workspace.selectedComponentIds.length + workspace.selectedWireIds.length,
);

const multiSelectionBreakdown = $derived.by(() => {
  const counts = new Map<string, number>();
  for (const comp of workspace.selectedComponents) {
    const desc = getComponentDescriptor(comp.typeId, workspace.customIcRegistry);
    const label = desc?.name ?? comp.typeId;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts.entries()].map(([name, count]) => ({ name, count }));
});

function isGateType(typeId: string): boolean {
  return typeId in GATE_EQUATIONS;
}

function handleProjectTitleCommit(event: Event): void {
  const input = event.currentTarget as HTMLInputElement;
  if (workspace.activePeekIc !== null) {
    input.value = workspace.project.title;
    return;
  }
  const trimmed = input.value.trim();
  if (trimmed.length === 0) {
    input.value = workspace.project.title;
    return;
  }
  workspace.renameProject(trimmed);
}

function handleLabelCommit(comp: PlacedComponent, event: Event): void {
  const input = event.currentTarget as HTMLInputElement;
  if (workspace.activePeekIc !== null) {
    input.value = comp.label;
    return;
  }
  if (input.value === comp.label) return;
  workspace.updateComponentProps(comp.id, { label: input.value });
}

function handleClockHalfPeriodInput(comp: PlacedComponent, event: Event): void {
  const input = event.currentTarget as HTMLInputElement;
  if (workspace.activePeekIc !== null) {
    input.value = String(comp.params.halfPeriodTicks ?? 10);
    return;
  }
  const trimmed = input.value.trim();
  const parsed = Number(trimmed);
  if (trimmed.length === 0 || !Number.isSafeInteger(parsed) || parsed < 1) {
    input.value = String(comp.params.halfPeriodTicks ?? 10);
    clockValidationErrorState = {
      compId: comp.id,
      message: `halfPeriodTicks must be a safe integer >= 1 (max ${Number.MAX_SAFE_INTEGER}).`,
    };
    return;
  }
  clockValidationErrorState = null;
  workspace.updateComponentProps(comp.id, {
    params: { halfPeriodTicks: parsed },
  });
}

function commitClockPreset(comp: PlacedComponent, ticks: number): void {
  if (workspace.activePeekIc !== null) return;
  clockValidationErrorState = null;
  if (clockInputEl !== undefined) {
    clockInputEl.value = String(ticks);
  }
  workspace.updateComponentProps(comp.id, {
    params: { halfPeriodTicks: ticks },
  });
}

function handleInputEnter(event: KeyboardEvent): void {
  if (event.key === 'Enter') {
    (event.currentTarget as HTMLInputElement).blur();
  }
}
</script>

<aside class="inspector" aria-label="Property Inspector">
  {#if workspace.inspectorMode === 'empty'}
    <div class="panel-header">
      <h2 class="panel-title">NO SELECTION &mdash; SCHEMATIC SUMMARY</h2>
    </div>

    <div class="inspector-scroll">
      <section class="section">
        <label class="field-label" for="inspector-project-title">Project Title</label>
        <input
          id="inspector-project-title"
          class="text-input"
          type="text"
          value={workspace.project.title}
          disabled={workspace.activePeekIc !== null}
          onchange={handleProjectTitleCommit}
          onkeydown={handleInputEnter}
        />
      </section>

      <section class="section">
        <h3 class="section-title">COMPILED NETLIST TELEMETRY</h3>
        <div class="kv-row">
          <span>Flattened Primitives</span>
          <span class="mono-val">
            {workspace.lastValidPrimitiveCount} parts ({workspace.project.customIcs.length} Custom ICs)
          </span>
        </div>
        <div class="kv-row">
          <span>1-Bit Electrical Nets</span>
          <span class="mono-val">
            {workspace.lastValidNetlist?.nodeCount ?? 0} nodes
            {#if (workspace.lastValidNetlist?.nodeCount ?? 0) > 0}
              (0..{(workspace.lastValidNetlist?.nodeCount ?? 1) - 1})
            {/if}
          </span>
        </div>
      </section>

      <section class="section">
        <h3 class="section-title">DESIGNATED SUBCIRCUIT PORTS</h3>
        <div class="port-summary">
          <div class="port-col">
            <span class="port-heading">Inputs (West)</span>
            {#if workspace.extractedPorts.inputs.length === 0}
              <span class="muted-note">None</span>
            {:else}
              {#each workspace.extractedPorts.inputs as p, idx (`in-${idx}-${p.x}-${p.y}`)}
                <span class="port-tag">{p.name || '(unlabeled)'}</span>
              {/each}
            {/if}
          </div>
          <div class="port-col">
            <span class="port-heading">Outputs (East)</span>
            {#if workspace.extractedPorts.outputs.length === 0}
              <span class="muted-note">None</span>
            {:else}
              {#each workspace.extractedPorts.outputs as p, idx (`out-${idx}-${p.x}-${p.y}`)}
                <span class="port-tag">{p.name || '(unlabeled)'}</span>
              {/each}
            {/if}
          </div>
        </div>
      </section>

      <section class="section">
        <h3 class="section-title">STORAGE PREFERENCE</h3>
        <div class="segmented">
          <button
            type="button"
            class="seg-btn"
            class:active={workspace.preferences.defaultBackend === 'indexeddb'}
            onclick={() => workspace.setPreferredBackend('indexeddb')}
          >
            IndexedDB
          </button>
          <button
            type="button"
            class="seg-btn"
            class:active={workspace.preferences.defaultBackend === 'localstorage'}
            onclick={() => workspace.setPreferredBackend('localstorage')}
          >
            localStorage (~5MB)
          </button>
        </div>
      </section>
    </div>
  {:else if workspace.inspectorMode === 'single' && selectedComp !== null}
    {@const pinNodes = workspace.getComponentPinNodes(selectedComp.id)}
    {@const pinStates = workspace.getComponentPinStates(selectedComp.id)}
    <div class="panel-header single-header">
      <h2 class="panel-title">PROPERTY INSPECTOR</h2>
      <code class="type-badge">{selectedComp.typeId}</code>
    </div>

    <div class="inspector-scroll">
      <section class="section">
        <h3 class="section-title">IDENTITY &amp; TRANSFORM</h3>

        <div class="kv-row">
          <span>Component ID</span>
          <span class="mono-val">#{selectedComp.id} ({selectedDesc?.name ?? selectedComp.typeId})</span>
        </div>

        <label class="field-label" for="inspector-comp-label">Label (REQ-COMP-004)</label>
        <input
          id="inspector-comp-label"
          class="text-input"
          type="text"
          placeholder="e.g. SW_EN, CLK, U1"
          value={selectedComp.label}
          disabled={workspace.activePeekIc !== null}
          onchange={(e) => handleLabelCommit(selectedComp, e)}
          onkeydown={handleInputEnter}
        />

        <span class="field-label">Rotation (R)</span>
        <div class="segmented">
          {#each ROTATIONS as deg (deg)}
            <button
              type="button"
              class="seg-btn"
              class:active={selectedComp.rotation === deg}
              disabled={workspace.activePeekIc !== null}
              onclick={() => workspace.updateComponentProps(selectedComp.id, { rotation: deg })}
            >
              {deg}°
            </button>
          {/each}
        </div>

        <div class="kv-row">
          <span>Grid Pos</span>
          <span class="mono-val">
            ({selectedComp.x}, {selectedComp.y}) &bull; Footprint: {selectedDesc?.gridWidth ?? 2} &times;
            {selectedDesc?.gridHeight ?? 2}u
          </span>
        </div>
      </section>

      <section class="section">
        <h3 class="section-title">COMPONENT PARAMETERS</h3>

        {#if isGateType(selectedComp.typeId)}
          <div class="info-box">
            <div class="mono-val">{GATE_EQUATIONS[selectedComp.typeId]}</div>
            <div class="muted-note">Unit propagation delay: 1 simulation tick</div>
          </div>
        {:else if selectedComp.typeId === 'io_button'}
          <div class="info-box">
            <div>Momentary Push Button (<code>COMP-007</code>)</div>
            <div class="muted-note">
              Current output: <strong>{pinStates.out ?? 0}</strong>. Hold inner plunger on canvas;
              releases automatically on pointerup/cancel/blur.
            </div>
          </div>
        {:else if selectedComp.typeId === 'io_switch'}
          {@const defState = selectedComp.params.defaultState ?? 0}
          <span class="field-label">Default State (on Reset)</span>
          <div class="segmented">
            <button
              type="button"
              class="seg-btn"
              class:active={defState === 0}
              disabled={workspace.activePeekIc !== null}
              onclick={() =>
                workspace.updateComponentProps(selectedComp.id, { params: { defaultState: 0 } })}
            >
              0 (Low)
            </button>
            <button
              type="button"
              class="seg-btn"
              class:active={defState === 1}
              disabled={workspace.activePeekIc !== null}
              onclick={() =>
                workspace.updateComponentProps(selectedComp.id, { params: { defaultState: 1 } })}
            >
              1 (High)
            </button>
          </div>
          <p class="muted-note">Click the inner switch rocker on the canvas to toggle live.</p>
        {:else if selectedComp.typeId === 'io_clock'}
          {@const halfPeriod = selectedComp.params.halfPeriodTicks ?? 10}
          <label class="field-label" for="clock-half-period">Half-Period (Ticks &ge; 1)</label>
          {#key selectedComp.id}
            <input
              bind:this={clockInputEl}
              id="clock-half-period"
              class="text-input mono-input"
              type="number"
              min="1"
              max={Number.MAX_SAFE_INTEGER}
              step="1"
              value={halfPeriod}
              disabled={workspace.activePeekIc !== null}
              oninput={() => {
                if (clockValidationErrorState?.compId === selectedComp.id) {
                  clockValidationErrorState = null;
                }
              }}
              onchange={(e) => handleClockHalfPeriodInput(selectedComp, e)}
              onkeydown={handleInputEnter}
            />
          {/key}
          {#if clockValidationError}
            <p class="validation-error">{clockValidationError}</p>
          {/if}
          <div class="preset-row">
            {#each CLOCK_PRESETS as preset (preset)}
              <button
                type="button"
                class="preset-btn"
                class:active={halfPeriod === preset}
                disabled={workspace.activePeekIc !== null}
                onclick={() => commitClockPreset(selectedComp, preset)}
              >
                {preset}t
              </button>
            {/each}
          </div>
          <div class="info-box">
            <div>Full Cycle: <strong>{2 * halfPeriod}</strong> gate ticks</div>
            <div>
              Effective: <strong>{formatFrequencyHz(workspace.targetHz / (2 * halfPeriod))}</strong>
              at {formatFrequencyHz(workspace.targetHz)} target
            </div>
          </div>
        {:else if selectedComp.typeId === 'io_led'}
          {@const activeColor = selectedComp.params.color ?? 'red'}
          {@const tokens = LED_COLOR_TOKENS[activeColor]}
          <span class="field-label">LED Color (COMP-010)</span>
          <div class="swatch-grid">
            {#each LED_COLORS as color (color)}
              <button
                type="button"
                class="swatch-btn"
                class:active={activeColor === color}
                disabled={workspace.activePeekIc !== null}
                onclick={() =>
                  workspace.updateComponentProps(selectedComp.id, { params: { color } })}
              >
                <span class="swatch-dot" style:background-color={LED_COLOR_TOKENS[color].lit}></span>
                <span class="swatch-name">{color}</span>
              </button>
            {/each}
          </div>
          <div class="info-box mono-val">
            Lit: {tokens.lit} | Unlit: {tokens.unlit} | Blend: add
          </div>
        {:else if selectedComp.typeId === 'port_input' || selectedComp.typeId === 'port_output'}
          <div class="info-box">
            <div>Zero-Simulation Subcircuit Marker (<code>REQ-NET-007</code>)</div>
            {#if selectedComp.label.trim().length === 0}
              <div class="validation-error">
                Requires a non-empty unique port label before packaging as a Custom IC.
              </div>
            {:else}
              <div class="muted-note">Exposed IC pin: <strong>{selectedComp.label.trim()}</strong></div>
            {/if}
          </div>
        {:else}
          {@const customDef = workspace.project.customIcs.find(
            (ic) => ic.typeId === selectedComp.typeId,
          )}
          <div class="info-box">
            <div>Custom IC: <code>{selectedComp.typeId}</code></div>
            {#if customDef}
              <div class="muted-note">
                Ports: {customDef.inputs.length} in / {customDef.outputs.length} out &bull;
                Internal parts: {customDef.schematic.components.length}
              </div>
            {/if}
          </div>
          <button
            type="button"
            class="action-btn"
            disabled={!customDef}
            onclick={() => workspace.enterIcPeek(selectedComp.typeId)}
          >
            Inspect Internal Circuit
          </button>
        {/if}
      </section>

      <section class="section">
        <h3 class="section-title">LIVE PINS &amp; NETS (1-BIT)</h3>
        {#if selectedDesc}
          <div class="pins-table">
            {#each [...selectedDesc.inputs, ...selectedDesc.outputs] as pin (`${pin.direction}-${pin.name}`)}
              {@const nodeId = pinNodes?.[pin.name]}
              {@const level = pinStates[pin.name] ?? 0}
              <div class="pin-row">
                <span class="pin-dir">{pin.direction === 'input' ? 'IN' : 'OUT'}</span>
                <span class="pin-name">{pin.name}</span>
                <span class="pin-node">{nodeId !== undefined ? `Node #${nodeId}` : 'Uncompiled'}</span>
                <span class="pin-level" class:high={level === 1}>
                  {level === 1 ? 'HIGH (1)' : 'LOW (0)'}
                </span>
              </div>
            {/each}
          </div>
        {/if}
      </section>

      <section class="section actions-footer">
        <button
          type="button"
          class="action-btn"
          disabled={workspace.activePeekIc !== null}
          onclick={() => workspace.duplicateSelected()}
        >
          Duplicate (&#8984;D)
        </button>
        <button
          type="button"
          class="action-btn danger"
          disabled={workspace.activePeekIc !== null}
          onclick={() => workspace.deleteSelected()}
        >
          Delete (&#9003;)
        </button>
      </section>
    </div>
  {:else}
    <div class="panel-header">
      <h2 class="panel-title">MULTI-SELECTION ({totalSelectedCount} ITEMS)</h2>
    </div>

    <div class="inspector-scroll">
      <section class="section">
        <h3 class="section-title">SELECTION BREAKDOWN</h3>
        {#each multiSelectionBreakdown as item (item.name)}
          <div class="kv-row">
            <span>{item.name}</span>
            <span class="mono-val">&times;{item.count}</span>
          </div>
        {/each}
        {#if workspace.selectedWireIds.length > 0}
          <div class="kv-row">
            <span>Wire Segments</span>
            <span class="mono-val">&times;{workspace.selectedWireIds.length}</span>
          </div>
        {/if}
      </section>

      <section class="section">
        <h3 class="section-title">BATCH TRANSFORM &amp; CLIPBOARD</h3>
        <div class="batch-actions">
          <button
            type="button"
            class="action-btn"
            disabled={workspace.selectedComponentIds.length === 0 || workspace.activePeekIc !== null}
            onclick={() => workspace.rotateComponents(workspace.selectedComponentIds, 90)}
          >
            Rotate Selection +90° (R)
          </button>
          <button
            type="button"
            class="action-btn"
            disabled={totalSelectedCount === 0 || workspace.activePeekIc !== null}
            onclick={() => workspace.duplicateSelected()}
          >
            Copy / Duplicate (&#8984;D)
          </button>
        </div>
        <p class="muted-note">
          Individual labels and parameters are hidden while multiple items are selected.
        </p>
      </section>

      <section class="section actions-footer">
        <button
          type="button"
          class="action-btn danger full-width"
          disabled={workspace.activePeekIc !== null}
          onclick={() => workspace.deleteSelected()}
        >
          Delete Selected {totalSelectedCount} Items (&#9003;)
        </button>
      </section>
    </div>
  {/if}
</aside>

<style>
  .inspector {
    width: var(--inspector-width);
    height: 100%;
    flex-shrink: 0;
    background: var(--bg-panel);
    border-left: 1px solid var(--border-default);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .panel-header {
    padding: 10px 12px;
    border-bottom: 1px solid var(--border-default);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .panel-title {
    margin: 0;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.06em;
    color: var(--text-muted);
  }

  .type-badge {
    font-family: var(--font-mono);
    font-size: 11px;
    padding: 2px 6px;
    border-radius: var(--radius-sm);
    background: var(--bg-ctrl);
    border: 1px solid var(--border-default);
    color: var(--accent-text);
  }

  .inspector-scroll {
    flex: 1;
    overflow-y: auto;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .section {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding-bottom: 12px;
    border-bottom: 1px solid var(--border-subtle);
  }

  .section:last-child {
    border-bottom: none;
  }

  .section-title {
    margin: 0;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.08em;
    color: var(--text-muted);
  }

  .field-label {
    font-size: 11px;
    color: var(--text-secondary);
    font-weight: 500;
  }

  .text-input {
    width: 100%;
    height: 30px;
    padding: 0 8px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-default);
    background: var(--bg-input);
    color: var(--text-primary);
    font-size: 12px;
  }

  .text-input:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .mono-input {
    font-family: var(--font-mono);
  }

  .kv-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 12px;
    color: var(--text-secondary);
  }

  .mono-val {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--text-primary);
  }

  .port-summary {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }

  .port-col {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 8px;
    border-radius: var(--radius-sm);
    background: var(--bg-panel-subtle);
    border: 1px solid var(--border-subtle);
  }

  .port-heading {
    font-size: 10px;
    font-weight: 700;
    color: var(--text-muted);
  }

  .port-tag {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--accent-text);
  }

  .segmented {
    display: flex;
    gap: 4px;
    padding: 3px;
    border-radius: var(--radius-md);
    background: var(--bg-input);
    border: 1px solid var(--border-default);
  }

  .seg-btn {
    flex: 1;
    height: 26px;
    padding: 0 6px;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-secondary);
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
  }

  .seg-btn:hover:not(:disabled) {
    background: var(--bg-ctrl);
    color: var(--text-primary);
  }

  .seg-btn:disabled,
  .preset-btn:disabled,
  .swatch-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .seg-btn.active {
    background: var(--accent-tint);
    color: var(--accent-text);
    box-shadow: inset 0 0 0 1px var(--accent-border);
  }

  .info-box {
    padding: 8px 10px;
    border-radius: var(--radius-sm);
    background: var(--bg-panel-subtle);
    border: 1px solid var(--border-subtle);
    font-size: 11px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .muted-note {
    margin: 0;
    font-size: 11px;
    color: var(--text-muted);
  }

  .validation-error {
    margin: 0;
    font-size: 11px;
    color: var(--danger-text);
  }

  .preset-row {
    display: flex;
    gap: 6px;
  }

  .preset-btn {
    flex: 1;
    height: 26px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-default);
    background: var(--bg-ctrl);
    font-family: var(--font-mono);
    font-size: 11px;
    cursor: pointer;
  }

  .preset-btn.active {
    background: var(--accent-tint);
    border-color: var(--accent-border);
    color: var(--accent-text);
  }

  .swatch-grid {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 6px;
  }

  .swatch-btn {
    height: 30px;
    padding: 0 8px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-default);
    background: var(--bg-panel-subtle);
    display: inline-flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
    text-transform: capitalize;
    font-size: 12px;
  }

  .swatch-btn.active {
    border-color: var(--accent-border);
    background: var(--accent-tint);
    color: var(--accent-text);
  }

  .swatch-dot {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    border: 1px solid rgba(255, 255, 255, 0.25);
  }

  .pins-table {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .pin-row {
    display: grid;
    grid-template-columns: 32px 1fr auto auto;
    align-items: center;
    gap: 6px;
    padding: 4px 8px;
    border-radius: var(--radius-sm);
    background: var(--bg-panel-subtle);
    font-family: var(--font-mono);
    font-size: 11px;
  }

  .pin-dir {
    color: var(--text-muted);
    font-size: 10px;
  }

  .pin-name {
    color: var(--text-primary);
  }

  .pin-node {
    color: var(--text-muted);
    font-size: 10px;
  }

  .pin-level {
    padding: 1px 5px;
    border-radius: var(--radius-sm);
    background: var(--signal-low-bg);
    color: var(--text-muted);
    font-size: 10px;
  }

  .pin-level.high {
    background: var(--accent-tint);
    color: var(--accent-text);
  }

  .actions-footer {
    flex-direction: row;
    gap: 8px;
  }

  .batch-actions {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .action-btn {
    flex: 1;
    height: 32px;
    padding: 0 10px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border-default);
    background: var(--bg-ctrl);
    color: var(--text-primary);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
  }

  .action-btn:hover:not(:disabled) {
    background: var(--bg-ctrl-hover);
    border-color: var(--border-strong);
  }

  .action-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .action-btn.danger {
    border-color: var(--danger-border);
    background: var(--danger-tint);
    color: var(--danger-text);
  }

  .action-btn.full-width {
    width: 100%;
  }
</style>
