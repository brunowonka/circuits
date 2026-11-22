<script lang="ts">
import { type ComponentId, type PlacedComponent, getComponentDescriptor } from '../../core';
import type { WorkspaceStore } from '../state/workspace.svelte';

interface Props {
  workspace: WorkspaceStore;
}

const { workspace }: Props = $props();

const components = $derived(workspace.project.schematic.components);
const selectedSet = $derived(new Set(workspace.selectedComponentIds));
const armedDescriptor = $derived(
  workspace.armedComponentTypeId !== null
    ? getComponentDescriptor(workspace.armedComponentTypeId, workspace.customIcRegistry)
    : undefined,
);

function handleRowClick(event: MouseEvent, compId: ComponentId): void {
  const additive = event.ctrlKey || event.metaKey || event.shiftKey;
  workspace.selectComponent(compId, additive);
}

function handleButtonPointerDown(event: PointerEvent, compId: ComponentId): void {
  if (event.button !== 0) return;
  event.stopPropagation();
  const target = event.currentTarget as HTMLButtonElement;
  target.setPointerCapture?.(event.pointerId);
  workspace.pressButton(compId);
}

function handleButtonPointerEnd(event: PointerEvent, compId: ComponentId): void {
  event.stopPropagation();
  workspace.releaseButton(compId);
}

function handleButtonPointerLeave(event: PointerEvent, compId: ComponentId): void {
  const target = event.currentTarget as HTMLButtonElement;
  if (target.hasPointerCapture?.(event.pointerId)) {
    return;
  }
  workspace.releaseButton(compId);
}

function handleButtonKeyDown(event: KeyboardEvent, compId: ComponentId): void {
  if (event.key === 'Enter' || event.key === ' ') {
    if (event.repeat) return;
    event.preventDefault();
    event.stopPropagation();
    workspace.pressButton(compId);
  }
}

function handleButtonKeyUp(event: KeyboardEvent, compId: ComponentId): void {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    event.stopPropagation();
    workspace.releaseButton(compId);
  }
}

function pinStateEntries(comp: PlacedComponent): readonly { name: string; level: 0 | 1 }[] {
  const states = workspace.getComponentPinStates(comp.id);
  return Object.entries(states).map(([name, level]) => ({ name, level }));
}
</script>

<div class="placeholder-wrap">
  <div class="placeholder-header">
    <div>
      <span class="phase-badge">CAD Component List View (Phase 3 PixiJS Canvas Boundary)</span>
      <span class="count-meta">
        {components.length} component{components.length === 1 ? '' : 's'}
        {#if workspace.project.schematic.wires.length > 0}
          &bull; {workspace.project.schematic.wires.length} wire segment{workspace.project.schematic.wires.length === 1 ? '' : 's'}
        {/if}
      </span>
    </div>
  </div>

  {#if armedDescriptor}
    <button
      type="button"
      class="armed-dropzone"
      onclick={() => {
        if (workspace.armedComponentTypeId !== null) {
          workspace.placeComponent(workspace.armedComponentTypeId);
        }
      }}
    >
      + Click here to place <strong>{armedDescriptor.name}</strong> at next grid slot
      ({workspace.ghostRotation}°)
    </button>
  {/if}

  {#if components.length === 0}
    <div class="empty-state">
      <h3>Schematic Canvas Is Empty</h3>
      <p>
        Click a part in the <strong>Parts Palette</strong> to arm placement, double-click a part to
        insert immediately, or drag and drop a part onto the viewport.
      </p>
    </div>
  {:else}
    <ul class="component-list" aria-label="Placed Components">
      {#each components as comp (comp.id)}
        {@const desc = getComponentDescriptor(comp.typeId, workspace.customIcRegistry)}
        {@const isSelected = selectedSet.has(comp.id)}
        {@const pinStates = workspace.getComponentPinStates(comp.id)}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
        <li
          class="component-card"
          class:selected={isSelected}
          onclick={(e) => handleRowClick(e, comp.id)}
        >
          <div class="card-main">
            <div class="card-identity">
              <span class="comp-id">#{comp.id}</span>
              <span class="comp-name">{desc?.name ?? comp.typeId}</span>
              <code class="comp-type">{comp.typeId}</code>
              {#if comp.label.trim().length > 0}
                <span class="comp-label">{comp.label}</span>
              {:else if comp.typeId === 'port_input' || comp.typeId === 'port_output'}
                <span class="port-warning">Needs label</span>
              {/if}
            </div>

            <div class="card-meta">
              <span class="coord-badge">({comp.x}, {comp.y})</span>
              <span class="rot-badge">{comp.rotation}°</span>
            </div>
          </div>

          <div class="card-right">
            <!-- Inner Interactive Actuator / Live Indicator (REQ-EDIT-007) -->
            {#if comp.typeId === 'io_button'}
              {@const pressed = workspace.heldButtons.has(comp.id) || pinStates.out === 1}
              <button
                type="button"
                class="inner-btn"
                class:pressed
                aria-pressed={pressed}
                title="Hold to drive High (1); releases automatically on pointerup/cancel/blur"
                onpointerdown={(e) => handleButtonPointerDown(e, comp.id)}
                onpointerup={(e) => handleButtonPointerEnd(e, comp.id)}
                onpointercancel={(e) => handleButtonPointerEnd(e, comp.id)}
                onlostpointercapture={(e) => handleButtonPointerEnd(e, comp.id)}
                onpointerleave={(e) => handleButtonPointerLeave(e, comp.id)}
                onkeydown={(e) => handleButtonKeyDown(e, comp.id)}
                onkeyup={(e) => handleButtonKeyUp(e, comp.id)}
                onblur={() => workspace.releaseButton(comp.id)}
                onclick={(e) => e.stopPropagation()}
              >
                <span class="btn-plunger"></span>
                <span>{pressed ? 'HIGH (1)' : 'HOLD'}</span>
              </button>
            {:else if comp.typeId === 'io_switch'}
              {@const outLevel = pinStates.out ?? comp.params.defaultState ?? 0}
              <button
                type="button"
                role="switch"
                aria-checked={outLevel === 1}
                class="inner-switch"
                class:on={outLevel === 1}
                title="Click inner rocker to toggle switch without moving frame"
                onclick={(e) => {
                  e.stopPropagation();
                  workspace.toggleSwitch(comp.id);
                }}
              >
                <span class="switch-track">
                  <span class="switch-thumb"></span>
                </span>
                <span class="switch-val">{outLevel}</span>
              </button>
            {:else if comp.typeId === 'io_clock'}
              {@const clkLevel = pinStates.out ?? 0}
              <div class="clock-chip" class:high={clkLevel === 1}>
                <span class="clock-wave" aria-hidden="true">&#9098;</span>
                <span>{clkLevel === 1 ? '1' : '0'} &bull; {comp.params.halfPeriodTicks ?? 10}t</span>
              </div>
            {:else if comp.typeId === 'io_led'}
              {@const led = workspace.getLedVisualState(comp)}
              <div class="led-indicator" title={`LED (${led.color}): ${led.hex}`}>
                <span
                  class="led-lens"
                  style:background-color={led.hex}
                  style:box-shadow={led.level === 1 ? `0 0 12px ${led.hex}` : 'none'}
                ></span>
                <span class="led-state">{led.level === 1 ? 'ON (1)' : 'OFF (0)'}</span>
              </div>
            {:else}
              <div class="pin-strip">
                {#each pinStateEntries(comp) as pin (pin.name)}
                  <span class="pin-pill" class:high={pin.level === 1}>
                    {pin.name}:{pin.level}
                  </span>
                {/each}
              </div>
            {/if}

            <div class="quick-actions">
              <button
                type="button"
                class="mini-btn"
                title="Rotate +90°"
                aria-label={`Rotate ${desc?.name ?? comp.typeId} #${comp.id} by 90 degrees`}
                onclick={(e) => {
                  e.stopPropagation();
                  workspace.rotateComponents([comp.id], 90);
                }}
              >
                &#8635;
              </button>
              <button
                type="button"
                class="mini-btn danger"
                title="Delete Component"
                aria-label={`Delete ${desc?.name ?? comp.typeId} #${comp.id}`}
                onclick={(e) => {
                  e.stopPropagation();
                  workspace.deleteComponents([comp.id]);
                }}
              >
                &#10005;
              </button>
            </div>
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .placeholder-wrap {
    max-width: 840px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .placeholder-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 10px;
    border-radius: var(--radius-md);
    background: rgba(22, 27, 34, 0.85);
    border: 1px solid var(--border-subtle);
  }

  .phase-badge {
    font-size: 11px;
    font-weight: 600;
    color: var(--text-muted);
    margin-right: 10px;
  }

  .count-meta {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--text-secondary);
  }

  .armed-dropzone {
    padding: 12px 14px;
    border-radius: var(--radius-md);
    border: 1px dashed var(--accent-border);
    background: var(--accent-tint);
    color: var(--accent-text);
    font-size: 13px;
    cursor: pointer;
    text-align: center;
  }

  .armed-dropzone:hover {
    background: var(--accent-tint-strong);
  }

  .empty-state {
    margin-top: 24px;
    padding: 36px 24px;
    border-radius: var(--radius-lg);
    border: 1px dashed var(--border-strong);
    background: rgba(22, 27, 34, 0.72);
    text-align: center;
  }

  .empty-state h3 {
    margin: 0 0 8px;
    font-size: 15px;
    color: var(--text-primary);
  }

  .empty-state p {
    margin: 0 auto;
    max-width: 440px;
    font-size: 13px;
    color: var(--text-muted);
  }

  .component-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .component-card {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 12px;
    border-radius: var(--radius-md);
    background: var(--bg-panel);
    border: 1px solid var(--border-default);
    cursor: pointer;
    transition: border-color 0.12s ease, background-color 0.12s ease;
  }

  .component-card:hover {
    border-color: var(--border-strong);
    background: var(--bg-panel-subtle);
  }

  .component-card.selected {
    outline: 2px dashed var(--accent-bright);
    outline-offset: 1px;
    border-color: var(--accent-border);
    background: var(--accent-tint);
  }

  .card-main {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .card-identity {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  .comp-id {
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 700;
    padding: 1px 6px;
    border-radius: var(--radius-sm);
    background: var(--bg-ctrl);
    color: var(--text-secondary);
  }

  .comp-name {
    font-weight: 600;
    font-size: 13px;
    color: var(--text-primary);
  }

  .comp-type {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--text-muted);
  }

  .comp-label {
    font-family: var(--font-mono);
    font-size: 11px;
    padding: 1px 6px;
    border-radius: var(--radius-sm);
    background: var(--accent-tint);
    color: var(--accent-text);
  }

  .port-warning {
    font-size: 11px;
    padding: 1px 6px;
    border-radius: var(--radius-sm);
    background: var(--warning-tint);
    border: 1px solid var(--warning-border);
    color: var(--warning-text);
  }

  .card-meta {
    display: flex;
    align-items: center;
    gap: 8px;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--text-muted);
  }

  .card-right {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-shrink: 0;
  }

  .inner-btn {
    height: 30px;
    padding: 0 10px;
    border-radius: 999px;
    border: 1px dashed var(--border-strong);
    background: var(--bg-ctrl);
    color: var(--text-primary);
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 700;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
    user-select: none;
  }

  .inner-btn .btn-plunger {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--signal-low);
  }

  .inner-btn.pressed {
    background: var(--accent-primary);
    border-color: var(--accent-bright);
    color: #fff;
  }

  .inner-btn.pressed .btn-plunger {
    background: #fff;
  }

  .inner-switch {
    height: 30px;
    padding: 0 10px;
    border-radius: var(--radius-md);
    border: 1px dashed var(--border-strong);
    background: var(--bg-ctrl);
    color: var(--text-secondary);
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 700;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
  }

  .switch-track {
    width: 28px;
    height: 14px;
    border-radius: 999px;
    background: var(--bg-input);
    border: 1px solid var(--border-strong);
    position: relative;
    display: inline-block;
  }

  .switch-thumb {
    position: absolute;
    top: 1px;
    left: 1px;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--signal-low);
    transition: transform 0.1s ease, background-color 0.1s ease;
  }

  .inner-switch.on {
    border-color: var(--accent-border);
    background: var(--accent-tint);
    color: var(--accent-text);
  }

  .inner-switch.on .switch-thumb {
    transform: translateX(14px);
    background: var(--accent-bright);
  }

  .clock-chip {
    height: 28px;
    padding: 0 10px;
    border-radius: var(--radius-sm);
    background: var(--bg-ctrl);
    border: 1px solid var(--border-default);
    font-family: var(--font-mono);
    font-size: 11px;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--text-secondary);
  }

  .clock-chip.high {
    border-color: var(--accent-border);
    color: var(--accent-text);
  }

  .led-indicator {
    height: 28px;
    padding: 0 10px;
    border-radius: var(--radius-sm);
    background: var(--bg-input);
    border: 1px solid var(--border-default);
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }

  .led-lens {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    border: 1px solid rgba(255, 255, 255, 0.25);
    display: inline-block;
  }

  .led-state {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--text-secondary);
  }

  .pin-strip {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    max-width: 240px;
  }

  .pin-pill {
    font-family: var(--font-mono);
    font-size: 10px;
    padding: 2px 6px;
    border-radius: var(--radius-sm);
    background: var(--signal-low-bg);
    border: 1px solid var(--border-default);
    color: var(--text-muted);
  }

  .pin-pill.high {
    background: var(--accent-tint);
    border-color: var(--accent-border);
    color: var(--accent-text);
  }

  .quick-actions {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }

  .mini-btn {
    width: 26px;
    height: 26px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-default);
    background: var(--bg-ctrl);
    color: var(--text-secondary);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 12px;
  }

  .mini-btn:hover {
    background: var(--bg-ctrl-hover);
    color: var(--text-primary);
  }

  .mini-btn.danger:hover {
    border-color: var(--danger-border);
    background: var(--danger-tint);
    color: var(--danger-text);
  }
</style>
