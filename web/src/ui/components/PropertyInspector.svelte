<script lang="ts">
import {
  ALU_OPCODE_TABLE,
  type AnnotationFontSize,
  type AnnotationLineStyle,
  type ComponentId,
  type DisplayRadix,
  LED_COLOR_TOKENS,
  type LedColor,
  type PlacedComponent,
  type RotationDeg,
  formatByteValue,
  getComponentDescriptor,
  isAnnotationTypeId,
  isPinnableIoType,
  rgb332ToRgb,
} from '../../core';
import {
  ADDER_A_PIN_NAMES,
  ADDER_B_PIN_NAMES,
  ADDER_SUM_PIN_NAMES,
  ALU_OP_PIN_NAMES,
  ALU_OUT_PIN_NAMES,
  COLOR_LED_PIN_NAMES,
  DEC_Y4_PIN_NAMES,
  DEC_Y8_PIN_NAMES,
  DOT_MATRIX_ADDR_PIN_NAMES,
  GATE_IN4_PIN_NAMES,
  INPUT8_PIN_NAMES,
  LATCH_D_PIN_NAMES,
  MEM_ADDR_PIN_NAMES,
  MEM_DIN_PIN_NAMES,
  MEM_DOUT_PIN_NAMES,
  MUX8_IN_PIN_NAMES,
  MUX_A4_PIN_NAMES,
  MUX_B4_PIN_NAMES,
  MUX_C4_PIN_NAMES,
  MUX_D4_PIN_NAMES,
  MUX_OUT4_PIN_NAMES,
  MUX_SEL2_PIN_NAMES,
  MUX_SEL3_PIN_NAMES,
  Q_BYTE_PIN_NAMES,
  REG4_D_PIN_NAMES,
  REG4_Q_PIN_NAMES,
  REGFILE_DIN_PIN_NAMES,
  REGFILE_QA_PIN_NAMES,
  REGFILE_QB_PIN_NAMES,
  REGFILE_RA_PIN_NAMES,
  REGFILE_RB_PIN_NAMES,
  REGFILE_WA_PIN_NAMES,
  RING4_T_PIN_NAMES,
  SCOPE8_PIN_NAMES,
  countLitMatrixPixels,
  decodeAsciiVramString,
  decodeDotMatrixCoords,
  formatAsciiByteHint,
  formatAsciiInputGlyph,
  formatHex16,
  formatHexNibble,
  formatInput8EditValue,
  formatRgbHex,
  parseAnnotationDimension,
  parseAsciiCharInput,
  parseInput8Value,
  readBitGroup,
  summarizeMemoryChunks,
} from '../state/inspectorHelpers';
import type { WorkspaceStore } from '../state/workspace.svelte';
import { formatFrequencyHz } from '../state/workspaceLogic';

interface Props {
  workspace: WorkspaceStore;
}

const { workspace }: Props = $props();

const ROTATIONS: readonly RotationDeg[] = [0, 90, 180, 270];
const LED_COLORS: readonly LedColor[] = ['red', 'green', 'yellow', 'blue'];
const CLOCK_PRESETS: readonly number[] = [1, 10, 100];
const RADIX_OPTIONS: readonly {
  readonly value: DisplayRadix;
  readonly label: string;
}[] = [
  { value: 'bin', label: 'BIN' },
  { value: 'dec', label: 'DEC' },
  { value: 'hex', label: 'HEX' },
];
const INPUT8_PRESETS: readonly {
  readonly value: number;
  readonly label: string;
}[] = [
  { value: 0, label: '0 (0x00)' },
  { value: 128, label: '128 (0x80)' },
  { value: 255, label: '255 (0xFF)' },
];
const ASCII_INPUT_PRESETS: readonly {
  readonly value: number;
  readonly label: string;
}[] = [
  { value: 65, label: "'A'" },
  { value: 32, label: "' '" },
  { value: 48, label: "'0'" },
  { value: 10, label: "'\\n'" },
];
const MUX_C8_PIN_NAMES = ['c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7'] as const;
const MUX_D8_PIN_NAMES = ['d0', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7'] as const;
const LINE_STYLE_OPTIONS: readonly {
  readonly value: AnnotationLineStyle;
  readonly label: string;
}[] = [
  { value: 'dashed', label: 'Dashed' },
  { value: 'solid', label: 'Solid' },
];
const FONT_SIZE_OPTIONS: readonly {
  readonly value: AnnotationFontSize;
  readonly label: string;
}[] = [
  { value: 'sm', label: 'S (12px)' },
  { value: 'md', label: 'M (14px)' },
  { value: 'lg', label: 'L (18px)' },
];

const FF_RULES: Readonly<Record<string, { readonly name: string; readonly summary: string }>> = {
  ff_d: {
    name: 'D Flip-Flop (COMP-011)',
    summary: 'Rising edge clk (0→1): Q⁺ = D, Q̄⁺ = ¬Q⁺ (1 tick). Reset: Q = 0, Q̄ = 1.',
  },
  ff_sr: {
    name: 'SR Flip-Flop (COMP-012)',
    summary:
      'Rising edge clk (0→1): S=1,R=0 → Set (1); S=0,R=1 → Reset (0); S=0,R=0 or S=1,R=1 → Hold. Reset: Q = 0, Q̄ = 1.',
  },
  ff_jk: {
    name: 'JK Flip-Flop (COMP-013)',
    summary:
      'Rising edge clk (0→1): J=1,K=0 → Set (1); J=0,K=1 → Reset (0); J=K=1 → Toggle (¬Q); J=K=0 → Hold. Reset: Q = 0, Q̄ = 1.',
  },
  ff_t: {
    name: 'T Flip-Flop (COMP-014)',
    summary: 'Rising edge clk (0→1): T=1 → Toggle (¬Q); T=0 → Hold (1 tick). Reset: Q = 0, Q̄ = 1.',
  },
};

const GATE_EQUATIONS: Readonly<Record<string, string>> = {
  gate_not: 'Y = ¬A',
  gate_and: 'Y = A ∧ B',
  gate_nand: 'Y = ¬(A ∧ B)',
  gate_or: 'Y = A ∨ B',
  gate_nor: 'Y = ¬(A ∨ B)',
  gate_xor: 'Y = A ⊕ B',
  gate_xnor: 'Y = ¬(A ⊕ B)',
  gate_and_4: 'Y = in0 ∧ in1 ∧ in2 ∧ in3',
  gate_and_8: 'Y = ∧(in0..in7) (1 iff 0xFF)',
  gate_nor_4: 'Y = ¬(in0 ∨ in1 ∨ in2 ∨ in3)',
  gate_nor_8: 'Y = ¬∨(in0..in7) (1 iff 0x00)',
};

const MUX_TYPES: ReadonlySet<string> = new Set([
  'mux_2to1_1',
  'mux_2to1_4',
  'mux_2to1_8',
  'mux_4to1_1',
  'mux_4to1_4',
  'mux_4to1_8',
  'mux_8to1_1',
]);

let clockValidationErrorState = $state<{
  compId: ComponentId;
  message: string;
} | null>(null);
let clockInputEl: HTMLInputElement | undefined = $state(undefined);
let input8ValidationErrorState = $state<{
  compId: ComponentId;
  message: string;
} | null>(null);
let input8ValueEl: HTMLInputElement | undefined = $state(undefined);
let boxDimensionErrorState = $state<{
  compId: ComponentId;
  field: 'width' | 'height';
  message: string;
} | null>(null);
let boxWidthEl: HTMLInputElement | undefined = $state(undefined);
let boxHeightEl: HTMLInputElement | undefined = $state(undefined);

const selectedComp = $derived(
  workspace.inspectorMode === 'single' ? (workspace.selectedComponents[0] ?? null) : null,
);

const isSelectedAnnotation = $derived(
  selectedComp !== null && isAnnotationTypeId(selectedComp.typeId),
);

const clockValidationError = $derived(
  selectedComp !== null &&
    selectedComp.typeId === 'io_clock' &&
    clockValidationErrorState?.compId === selectedComp.id
    ? clockValidationErrorState.message
    : null,
);

const input8ValidationError = $derived(
  selectedComp !== null &&
    (selectedComp.typeId === 'io_input_8' || selectedComp.typeId === 'io_ascii_input') &&
    input8ValidationErrorState?.compId === selectedComp.id
    ? input8ValidationErrorState.message
    : null,
);

const boxDimensionError = $derived(
  selectedComp !== null &&
    (selectedComp.typeId === 'anno_box' || selectedComp.typeId === 'anno_inline_note') &&
    boxDimensionErrorState?.compId === selectedComp.id
    ? boxDimensionErrorState.message
    : null,
);

$effect(() => {
  const activeId = selectedComp?.id ?? null;
  if (clockValidationErrorState !== null && clockValidationErrorState.compId !== activeId) {
    clockValidationErrorState = null;
  }
  if (input8ValidationErrorState !== null && input8ValidationErrorState.compId !== activeId) {
    input8ValidationErrorState = null;
  }
  if (boxDimensionErrorState !== null && boxDimensionErrorState.compId !== activeId) {
    boxDimensionErrorState = null;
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

const hasRotatableSelection = $derived(
  workspace.selectedComponents.some((c) => !isAnnotationTypeId(c.typeId)),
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

function isMuxType(typeId: string): boolean {
  return MUX_TYPES.has(typeId);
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

function isFlipFlopType(typeId: string): boolean {
  return typeId in FF_RULES;
}

function handleInput8ValueCommit(comp: PlacedComponent, event: Event): void {
  const input = event.currentTarget as HTMLInputElement;
  const activeRadix: DisplayRadix = comp.params.radix ?? 'dec';
  const defaultVal = comp.typeId === 'io_ascii_input' ? 65 : 0;
  const currentVal = comp.params.value ?? defaultVal;
  if (workspace.activePeekIc !== null) {
    input.value = formatInput8EditValue(currentVal, activeRadix);
    return;
  }
  const parsed = parseInput8Value(input.value);
  if (parsed === null) {
    input.value = formatInput8EditValue(currentVal, activeRadix);
    input8ValidationErrorState = {
      compId: comp.id,
      message: 'Value must be an integer 0..255 (or 0x00..0xFF, 0b00000000..11111111).',
    };
    return;
  }
  input8ValidationErrorState = null;
  input.value = formatInput8EditValue(parsed, activeRadix);
  workspace.updateComponentProps(comp.id, { params: { value: parsed } });
}

function handleAsciiCharCommit(comp: PlacedComponent, event: Event): void {
  const input = event.currentTarget as HTMLInputElement;
  const currentVal = comp.params.value ?? 65;
  if (workspace.activePeekIc !== null) {
    input.value = formatAsciiInputGlyph(currentVal);
    return;
  }
  const parsed = parseAsciiCharInput(input.value);
  if (parsed === null) {
    input.value = formatAsciiInputGlyph(currentVal);
    input8ValidationErrorState = {
      compId: comp.id,
      message: 'Character input accepts a single ASCII character or \\n.',
    };
    return;
  }
  input8ValidationErrorState = null;
  input.value = formatAsciiInputGlyph(parsed);
  workspace.updateComponentProps(comp.id, { params: { value: parsed } });
}

function commitInput8Value(comp: PlacedComponent, nextVal: number): void {
  if (workspace.activePeekIc !== null) return;
  const clamped = Math.max(0, Math.min(255, Math.round(nextVal)));
  const activeRadix: DisplayRadix = comp.params.radix ?? 'dec';
  input8ValidationErrorState = null;
  if (input8ValueEl !== undefined) {
    input8ValueEl.value = formatInput8EditValue(clamped, activeRadix);
  }
  workspace.updateComponentProps(comp.id, { params: { value: clamped } });
}

function handleBoxDimensionCommit(
  comp: PlacedComponent,
  field: 'width' | 'height',
  event: Event,
): void {
  const input = event.currentTarget as HTMLInputElement;
  const defaultWidth = comp.typeId === 'anno_inline_note' ? 10 : 8;
  const currentVal =
    field === 'width' ? (comp.params.width ?? defaultWidth) : (comp.params.height ?? 6);
  if (workspace.activePeekIc !== null) {
    input.value = String(currentVal);
    return;
  }
  const parsed = parseAnnotationDimension(input.value);
  if (parsed === null) {
    input.value = String(currentVal);
    boxDimensionErrorState = {
      compId: comp.id,
      field,
      message: `${field === 'width' ? 'Width' : 'Height'} must be an integer 2..100u.`,
    };
    return;
  }
  boxDimensionErrorState = null;
  input.value = String(parsed);
  workspace.updateComponentProps(comp.id, {
    params: field === 'width' ? { width: parsed } : { height: parsed },
  });
}

function commitBoxDimension(
  comp: PlacedComponent,
  field: 'width' | 'height',
  nextVal: number,
): void {
  if (workspace.activePeekIc !== null) return;
  const clamped = Math.max(2, Math.min(100, Math.round(nextVal)));
  boxDimensionErrorState = null;
  const el = field === 'width' ? boxWidthEl : boxHeightEl;
  if (el !== undefined) {
    el.value = String(clamped);
  }
  workspace.updateComponentProps(comp.id, {
    params: field === 'width' ? { width: clamped } : { height: clamped },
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
    </div>
  {:else if workspace.inspectorMode === 'single' && selectedComp !== null}
    {@const pinNodes =
      workspace.activePeekIc !== null ? undefined : workspace.getComponentPinNodes(selectedComp.id)}
    {@const pinStates =
      workspace.activePeekIc !== null ? {} : workspace.getComponentPinStates(selectedComp.id)}
    {@const displayWidth =
      selectedComp.typeId === 'anno_box' || selectedComp.typeId === 'anno_inline_note'
        ? (selectedComp.params.width ??
          selectedDesc?.gridWidth ??
          (selectedComp.typeId === 'anno_inline_note' ? 10 : 8))
        : (selectedDesc?.gridWidth ?? 2)}
    {@const displayHeight =
      selectedComp.typeId === 'anno_box' || selectedComp.typeId === 'anno_inline_note'
        ? (selectedComp.params.height ?? selectedDesc?.gridHeight ?? 6)
        : (selectedDesc?.gridHeight ?? 2)}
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

        <label class="field-label" for="inspector-comp-label">
          {selectedComp.typeId === 'anno_label'
            ? 'Text'
            : selectedComp.typeId === 'anno_inline_note'
              ? 'Header Label'
              : 'Label (REQ-COMP-004)'}
        </label>
        <input
          id="inspector-comp-label"
          class="text-input"
          type="text"
          placeholder={selectedComp.typeId === 'anno_label'
            ? 'e.g. Data Path'
            : selectedComp.typeId === 'anno_inline_note'
              ? 'e.g. Opcode Reference (op[2:0])'
              : selectedComp.typeId === 'anno_note'
                ? 'e.g. Timing Notes'
                : isSelectedAnnotation
                  ? 'e.g. ALU Stage'
                  : 'e.g. SW_EN, CLK, U1'}
          value={selectedComp.label}
          disabled={workspace.activePeekIc !== null}
          onchange={(e) => handleLabelCommit(selectedComp, e)}
          onkeydown={handleInputEnter}
        />

        {#if !isSelectedAnnotation}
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
        {/if}

        <div class="kv-row">
          <span>Grid Pos</span>
          <span class="mono-val">
            ({selectedComp.x}, {selectedComp.y}) &bull; Footprint: {displayWidth} &times;
            {displayHeight}u
          </span>
        </div>
      </section>

      <section class="section">
        <h3 class="section-title">COMPONENT PARAMETERS</h3>

        {#if isPinnableIoType(selectedComp.typeId)}
          {@const isPinned = selectedComp.params.pinned === true}
          <div class="pin-display-block">
            <span class="field-label">PINNED HUD DISPLAY</span>
            <label class="toggle-row" class:disabled={workspace.activePeekIc !== null}>
              <input
                type="checkbox"
                checked={isPinned}
                disabled={workspace.activePeekIc !== null}
                onchange={(e) =>
                  workspace.updateComponentProps(selectedComp.id, {
                    params: { pinned: (e.currentTarget as HTMLInputElement).checked },
                  })}
              />
              <span>Pin to corner HUD</span>
            </label>
            <p class="muted-note">
              Docks a live 100%-scale card in the top-right corner HUD across all zoom and pan views without wires.{#if !workspace.preferences.pinnedEnabled} (Global Pinned toggle is currently OFF.){/if}
            </p>
          </div>
        {/if}

        {#if isGateType(selectedComp.typeId)}
          <div class="info-box">
            <div class="mono-val">{GATE_EQUATIONS[selectedComp.typeId]}</div>
            {#if selectedComp.typeId === 'gate_and_4' || selectedComp.typeId === 'gate_nor_4'}
              {@const in4 = readBitGroup(pinStates, GATE_IN4_PIN_NAMES)}
              <div class="mono-val">IN[3:0]: {formatHexNibble(in4)} | OUT={pinStates.out ?? 0}</div>
            {:else if selectedComp.typeId === 'gate_and_8' || selectedComp.typeId === 'gate_nor_8'}
              {@const in8 = readBitGroup(pinStates, SCOPE8_PIN_NAMES)}
              <div class="mono-val">
                IN[7:0]: {formatByteValue(in8, 'hex', false)} ({formatByteValue(in8, 'bin', false)}) |
                OUT={pinStates.out ?? 0}
              </div>
            {:else if selectedComp.typeId === 'gate_xnor'}
              <div class="mono-val">
                A={pinStates.a ?? 0}, B={pinStates.b ?? 0} &rarr; OUT={pinStates.out ?? 0}
              </div>
              <div class="muted-note">Settles 0&rarr;1 on Tick 0&rarr;1 when A == B.</div>
            {/if}
            <div class="muted-note">Unit propagation delay: 1 simulation tick</div>
          </div>
        {:else if isMuxType(selectedComp.typeId)}
          <div class="info-box">
            <div>Multiplexer ({selectedDesc?.reqId ?? 'MUX'})</div>
            {#if selectedComp.typeId === 'mux_2to1_1'}
              {@const sel = pinStates.sel ?? 0}
              <div class="mono-val">
                SEL={sel} &rarr; Channel {sel === 1 ? 'B' : 'A'} (OUT={pinStates.out ?? 0})
              </div>
            {:else if selectedComp.typeId === 'mux_2to1_4'}
              {@const sel = pinStates.sel ?? 0}
              {@const a4 = readBitGroup(pinStates, MUX_A4_PIN_NAMES)}
              {@const b4 = readBitGroup(pinStates, MUX_B4_PIN_NAMES)}
              {@const out4 = readBitGroup(pinStates, MUX_OUT4_PIN_NAMES)}
              <div class="mono-val">
                SEL={sel} &rarr; {sel === 1 ? 'B' : 'A'} | A={formatHexNibble(a4)} B=
                {formatHexNibble(b4)} &rarr; OUT={formatHexNibble(out4)}
              </div>
            {:else if selectedComp.typeId === 'mux_2to1_8'}
              {@const sel = pinStates.sel ?? 0}
              {@const a8 = readBitGroup(pinStates, ADDER_A_PIN_NAMES)}
              {@const b8 = readBitGroup(pinStates, ADDER_B_PIN_NAMES)}
              {@const out8 = readBitGroup(pinStates, ALU_OUT_PIN_NAMES)}
              <div class="mono-val">
                SEL={sel} &rarr; {sel === 1 ? 'B' : 'A'} | A={formatByteValue(a8, 'hex', false)} B=
                {formatByteValue(b8, 'hex', false)} &rarr; OUT={formatByteValue(out8, 'hex', false)}
              </div>
            {:else if selectedComp.typeId === 'mux_4to1_1'}
              {@const sel2 = readBitGroup(pinStates, MUX_SEL2_PIN_NAMES)}
              {@const channelName = ['A', 'B', 'C', 'D'][sel2] ?? 'A'}
              <div class="mono-val">
                SEL={sel2} ({pinStates.sel1 ?? 0}
                {pinStates.sel0 ?? 0}) &rarr; Channel {channelName} (OUT={pinStates.out ?? 0})
              </div>
            {:else if selectedComp.typeId === 'mux_4to1_4'}
              {@const sel2 = readBitGroup(pinStates, MUX_SEL2_PIN_NAMES)}
              {@const channelName = ['A', 'B', 'C', 'D'][sel2] ?? 'A'}
              {@const a4 = readBitGroup(pinStates, MUX_A4_PIN_NAMES)}
              {@const b4 = readBitGroup(pinStates, MUX_B4_PIN_NAMES)}
              {@const c4 = readBitGroup(pinStates, MUX_C4_PIN_NAMES)}
              {@const d4 = readBitGroup(pinStates, MUX_D4_PIN_NAMES)}
              {@const out4 = readBitGroup(pinStates, MUX_OUT4_PIN_NAMES)}
              <div class="mono-val">
                SEL={sel2} ({pinStates.sel1 ?? 0}
                {pinStates.sel0 ?? 0}) &rarr; {channelName} | OUT={formatHexNibble(out4)}
              </div>
              <div class="mono-val">
                A={formatHexNibble(a4)} B={formatHexNibble(b4)} C={formatHexNibble(c4)} D=
                {formatHexNibble(d4)}
              </div>
            {:else if selectedComp.typeId === 'mux_4to1_8'}
              {@const sel2 = readBitGroup(pinStates, MUX_SEL2_PIN_NAMES)}
              {@const channelName = ['A', 'B', 'C', 'D'][sel2] ?? 'A'}
              {@const a8 = readBitGroup(pinStates, ADDER_A_PIN_NAMES)}
              {@const b8 = readBitGroup(pinStates, ADDER_B_PIN_NAMES)}
              {@const c8 = readBitGroup(pinStates, MUX_C8_PIN_NAMES)}
              {@const d8 = readBitGroup(pinStates, MUX_D8_PIN_NAMES)}
              {@const out8 = readBitGroup(pinStates, ALU_OUT_PIN_NAMES)}
              <div class="mono-val">
                SEL={sel2} ({pinStates.sel1 ?? 0}
                {pinStates.sel0 ?? 0}) &rarr; {channelName} | OUT=
                {formatByteValue(out8, 'hex', false)}
              </div>
              <div class="mono-val">
                A={formatByteValue(a8, 'hex', false)} B={formatByteValue(b8, 'hex', false)} C=
                {formatByteValue(c8, 'hex', false)} D={formatByteValue(d8, 'hex', false)}
              </div>
            {:else if selectedComp.typeId === 'mux_8to1_1'}
              {@const sel3 = readBitGroup(pinStates, MUX_SEL3_PIN_NAMES)}
              {@const inMask = readBitGroup(pinStates, MUX8_IN_PIN_NAMES)}
              <div class="mono-val">
                SEL={sel3} &rarr; in{sel3} (OUT={pinStates.out ?? 0})
              </div>
              <div class="mono-val">IN[7:0]: {formatByteValue(inMask, 'bin', false)}</div>
            {/if}
            <div class="muted-note">Combinational (1 tick). Unwired sel defaults to 0 (Channel A).</div>
          </div>
        {:else if selectedComp.typeId === 'dec_2to4'}
          {@const en = pinStates.en ?? 0}
          {@const sel2 = readBitGroup(pinStates, MUX_SEL2_PIN_NAMES)}
          {@const y4 = readBitGroup(pinStates, DEC_Y4_PIN_NAMES)}
          <div class="info-box">
            <div>2:4 Binary Decoder (<code>COMP-042</code>)</div>
            <div class="mono-val">
              EN={en} | SEL={sel2} ({pinStates.sel1 ?? 0}
              {pinStates.sel0 ?? 0}) &rarr; Y={formatHexNibble(y4)} (y3..y0)
            </div>
            <div class="muted-note">
              When EN=1, drives y[sel]=1 and all others 0 (1 tick). When EN=0, all outputs 0.
            </div>
          </div>
        {:else if selectedComp.typeId === 'dec_3to8'}
          {@const en = pinStates.en ?? 0}
          {@const sel3 = readBitGroup(pinStates, MUX_SEL3_PIN_NAMES)}
          {@const y8 = readBitGroup(pinStates, DEC_Y8_PIN_NAMES)}
          <div class="info-box">
            <div>3:8 Binary Decoder (<code>COMP-043</code>)</div>
            <div class="mono-val">
              EN={en} | SEL={sel3} &rarr; Y={formatByteValue(y8, 'hex', false)} (
              {formatByteValue(y8, 'bin', false)})
            </div>
            <div class="muted-note">
              When EN=1, drives y[sel]=1 and all others 0 (1 tick). When EN=0, all outputs 0.
            </div>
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
        {:else if selectedComp.typeId === 'io_input_8'}
          {@const activeRadix = selectedComp.params.radix ?? 'dec'}
          {@const initialVal = selectedComp.params.value ?? 0}
          {@const liveVal =
            workspace.getPendingByteInput(selectedComp.id) ??
            ('out0' in pinStates ? readBitGroup(pinStates, INPUT8_PIN_NAMES) : initialVal)}
          <span class="field-label">Display Radix</span>
          <div class="segmented">
            {#each RADIX_OPTIONS as opt (opt.value)}
              <button
                type="button"
                class="seg-btn"
                class:active={activeRadix === opt.value}
                disabled={workspace.activePeekIc !== null}
                onclick={() =>
                  workspace.updateComponentProps(selectedComp.id, { params: { radix: opt.value } })}
              >
                {opt.label}
              </button>
            {/each}
          </div>

          <label class="field-label" for="input8-initial-value">Initial / Reset Value (0..255)</label>
          <div class="stepper-row">
            <button
              type="button"
              class="stepper-btn"
              aria-label="Decrement initial value"
              disabled={workspace.activePeekIc !== null || initialVal <= 0}
              onclick={() => commitInput8Value(selectedComp, initialVal - 1)}
            >
              &minus;
            </button>
            {#key `${selectedComp.id}-${activeRadix}`}
              <input
                bind:this={input8ValueEl}
                id="input8-initial-value"
                class="text-input mono-input"
                type="text"
                value={formatInput8EditValue(initialVal, activeRadix)}
                disabled={workspace.activePeekIc !== null}
                oninput={() => {
                  if (input8ValidationErrorState?.compId === selectedComp.id) {
                    input8ValidationErrorState = null;
                  }
                }}
                onchange={(e) => handleInput8ValueCommit(selectedComp, e)}
                onkeydown={handleInputEnter}
              />
            {/key}
            <button
              type="button"
              class="stepper-btn"
              aria-label="Increment initial value"
              disabled={workspace.activePeekIc !== null || initialVal >= 255}
              onclick={() => commitInput8Value(selectedComp, initialVal + 1)}
            >
              +
            </button>
          </div>
          <p class="muted-note">Accepts 0..255, 0x00..0xFF, or 0b00000000..11111111</p>
          {#if input8ValidationError}
            <p class="validation-error">{input8ValidationError}</p>
          {/if}

          <div class="preset-row">
            {#each INPUT8_PRESETS as preset (preset.value)}
              <button
                type="button"
                class="preset-btn"
                class:active={initialVal === preset.value}
                disabled={workspace.activePeekIc !== null}
                onclick={() => commitInput8Value(selectedComp, preset.value)}
              >
                {preset.label}
              </button>
            {/each}
          </div>

          <div class="info-box">
            <div class="mono-val">
              Live Output: {formatByteValue(liveVal, 'dec', false)} |{' '}
              {formatByteValue(liveVal, 'hex', false)} | {formatByteValue(liveVal, 'bin', false)}
            </div>
            <div class="muted-note">
              Click &#9650;/&#9660; on canvas to step live (no Undo); Reset restores Initial Value.
            </div>
          </div>
        {:else if selectedComp.typeId === 'io_ascii_input'}
          {@const initialVal = selectedComp.params.value ?? 65}
          {@const isArmed = workspace.armedAsciiInputId === selectedComp.id}
          {@const liveVal =
            workspace.getPendingByteInput(selectedComp.id) ??
            ('out0' in pinStates ? readBitGroup(pinStates, INPUT8_PIN_NAMES) : initialVal)}
          <span class="field-label">Keyboard Capture (COMP-046)</span>
          <button
            type="button"
            class="action-btn full-width"
            class:primary={isArmed}
            disabled={workspace.activePeekIc !== null}
            onclick={(e) => {
              (e.currentTarget as HTMLButtonElement).blur();
              workspace.toggleArmAsciiInput(selectedComp.id);
            }}
          >
            {isArmed ? 'Stop Keyboard Capture (Esc)' : 'Start Keyboard Capture'}
          </button>
          <p class="muted-note">
            Click keycap on canvas or button above to type ASCII keys live onto <code>out0..out7</code>.
          </p>

          <label class="field-label" for="ascii-initial-value">Initial / Reset Byte (0..255)</label>
          <div class="stepper-row">
            <button
              type="button"
              class="stepper-btn"
              aria-label="Decrement ASCII byte"
              disabled={workspace.activePeekIc !== null || initialVal <= 0}
              onclick={() => commitInput8Value(selectedComp, initialVal - 1)}
            >
              &minus;
            </button>
            {#key `${selectedComp.id}-ascii-${initialVal}`}
              <input
                bind:this={input8ValueEl}
                id="ascii-initial-value"
                class="text-input mono-input"
                type="text"
                value={formatInput8EditValue(initialVal, 'dec')}
                disabled={workspace.activePeekIc !== null}
                oninput={() => {
                  if (input8ValidationErrorState?.compId === selectedComp.id) {
                    input8ValidationErrorState = null;
                  }
                }}
                onchange={(e) => handleInput8ValueCommit(selectedComp, e)}
                onkeydown={handleInputEnter}
              />
            {/key}
            <button
              type="button"
              class="stepper-btn"
              aria-label="Increment ASCII byte"
              disabled={workspace.activePeekIc !== null || initialVal >= 255}
              onclick={() => commitInput8Value(selectedComp, initialVal + 1)}
            >
              +
            </button>
          </div>

          <label class="field-label" for="ascii-initial-char">Character Shortcut</label>
          {#key `${selectedComp.id}-asciichar-${initialVal}`}
            <input
              id="ascii-initial-char"
              class="text-input mono-input"
              type="text"
              maxlength="3"
              value={formatAsciiInputGlyph(initialVal)}
              disabled={workspace.activePeekIc !== null}
              oninput={() => {
                if (input8ValidationErrorState?.compId === selectedComp.id) {
                  input8ValidationErrorState = null;
                }
              }}
              onchange={(e) => handleAsciiCharCommit(selectedComp, e)}
              onkeydown={handleInputEnter}
            />
          {/key}
          {#if input8ValidationError}
            <p class="validation-error">{input8ValidationError}</p>
          {/if}

          <div class="preset-row">
            {#each ASCII_INPUT_PRESETS as preset (preset.value)}
              <button
                type="button"
                class="preset-btn"
                class:active={initialVal === preset.value}
                disabled={workspace.activePeekIc !== null}
                onclick={() => commitInput8Value(selectedComp, preset.value)}
              >
                {preset.label}
              </button>
            {/each}
          </div>

          <div class="info-box">
            <div class="mono-val">
              Live Output: {formatAsciiInputGlyph(liveVal)} &bull;{' '}
              {formatByteValue(liveVal, 'hex', false)} ({liveVal})
            </div>
            <div class="muted-note">
              Default initial byte is 65 (0x41 'A'). Reset restores Initial Byte.
            </div>
          </div>
        {:else if selectedComp.typeId === 'io_const_1'}
          <div class="info-box">
            <div>Constant HIGH (1) Rail (<code>COMP-047</code>)</div>
            <div class="mono-val">OUT={pinStates.out ?? 1} (Always driven HIGH = 1)</div>
            <div class="muted-note">
              Constant HIGH (1) rail (settles 0→1 on Tick 0→1) for active-high enables and carry-ins.
            </div>
          </div>
        {:else if selectedComp.typeId === 'io_scope_8'}
          {@const activeRadix = selectedComp.params.radix ?? 'dec'}
          {@const isSigned = selectedComp.params.signed === true}
          {@const liveVal = readBitGroup(pinStates, SCOPE8_PIN_NAMES)}
          <span class="field-label">Display Radix</span>
          <div class="segmented">
            {#each RADIX_OPTIONS as opt (opt.value)}
              <button
                type="button"
                class="seg-btn"
                class:active={activeRadix === opt.value}
                disabled={workspace.activePeekIc !== null}
                onclick={() =>
                  workspace.updateComponentProps(selectedComp.id, { params: { radix: opt.value } })}
              >
                {opt.label}
              </button>
            {/each}
          </div>

          <span class="field-label">Decimal Sign</span>
          <div class="segmented">
            <button
              type="button"
              class="seg-btn"
              class:active={!isSigned}
              disabled={workspace.activePeekIc !== null || activeRadix !== 'dec'}
              onclick={() =>
                workspace.updateComponentProps(selectedComp.id, { params: { signed: false } })}
            >
              Unsigned (0..255)
            </button>
            <button
              type="button"
              class="seg-btn"
              class:active={isSigned}
              disabled={workspace.activePeekIc !== null || activeRadix !== 'dec'}
              onclick={() =>
                workspace.updateComponentProps(selectedComp.id, { params: { signed: true } })}
            >
              Signed (-128..127)
            </button>
          </div>
          {#if activeRadix !== 'dec'}
            <p class="muted-note">Sign mode applies when Display Radix is DEC.</p>
          {/if}

          <div class="info-box">
            <div class="section-title">LIVE DECODED READOUT (SAB)</div>
            <div class="mono-val">
              BIN: {formatByteValue(liveVal, 'bin', false)} | DEC:{' '}
              {formatByteValue(liveVal, 'dec', false)} (Signed:{' '}
              {formatByteValue(liveVal, 'dec', true)}) | HEX: {formatByteValue(liveVal, 'hex', false)}
            </div>
          </div>
        {:else if selectedComp.typeId === 'io_7seg'}
          {@const activeColor = selectedComp.params.color ?? 'red'}
          {@const isActiveLow = selectedComp.params.activeLow === true}
          <span class="field-label">Segment Color (COMP-019)</span>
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

          <span class="field-label">Input Polarity</span>
          <div class="segmented">
            <button
              type="button"
              class="seg-btn"
              class:active={!isActiveLow}
              disabled={workspace.activePeekIc !== null}
              onclick={() =>
                workspace.updateComponentProps(selectedComp.id, { params: { activeLow: false } })}
            >
              Active High (1=On)
            </button>
            <button
              type="button"
              class="seg-btn"
              class:active={isActiveLow}
              disabled={workspace.activePeekIc !== null}
              onclick={() =>
                workspace.updateComponentProps(selectedComp.id, { params: { activeLow: true } })}
            >
              Active Low (0=On)
            </button>
          </div>
          <p class="muted-note">Direct mapping: pins a..g + dp (no built-in BCD decoder).</p>
        {:else if selectedComp.typeId === 'io_color_led'}
          {@const rawByte = readBitGroup(pinStates, COLOR_LED_PIN_NAMES)}
          {@const rgb = rgb332ToRgb(rawByte)}
          {@const previewHex = rawByte === 0 ? '#1E2430' : formatRgbHex(rgb.r, rgb.g, rgb.b)}
          <div class="info-box">
            <div class="color-led-preview-row">
              <span
                class="color-led-swatch"
                style:background-color={previewHex}
                aria-label={`Color LED preview ${previewHex}`}
              ></span>
              <div class="mono-val">
                RGB332: {formatByteValue(rawByte, 'hex', false)} &rarr; {previewHex}
              </div>
            </div>
            <div class="mono-val">
              Channels: R={rgb.r}, G={rgb.g}, B={rgb.b}
            </div>
            <div class="muted-note">
              R[7:5]=r2..r0 | G[4:2]=g2..g0 | B[1:0]=b1..b0 (0x00 unlit)
            </div>
          </div>
        {:else if selectedComp.typeId === 'io_ascii_display'}
          {@const vram =
            workspace.activePeekIc !== null ? null : workspace.readVramRegion(selectedComp.id)}
          {@const previewText = decodeAsciiVramString(vram?.data, 25)}
          {@const dByte = readBitGroup(pinStates, LATCH_D_PIN_NAMES)}
          {@const clkVal = pinStates.clk ?? 0}
          {@const rstVal = pinStates.rst ?? 0}
          <span class="field-label">Live 25-Char Buffer Preview (VRAM)</span>
          <div class="ascii-preview-well" aria-label="ASCII display buffer preview">{previewText}</div>
          <div class="info-box">
            <div class="section-title">LIVE INPUT PINS (SAB)</div>
            <div class="mono-val">
              D0..7: {formatByteValue(dByte, 'hex', false)} ({formatAsciiByteHint(dByte)}) | CLK=
              {clkVal}
            </div>
            <div class="mono-val">RST={rstVal} (Active-high clear)</div>
          </div>
          <div class="info-box">
            <div class="section-title">BYTE &amp; CONTROL RULES (COMP-034)</div>
            <div class="muted-note">
              <code>0x00</code>: No-op &bull; <code>0xFF</code>: Clear all 25 chars to space &bull;
              <code>0x20..0x7E</code>: Scroll left &amp; append &bull; Other: Scroll left &amp;
              <code>?</code>. Async <code>RST=1</code> clears immediately.
            </div>
          </div>
        {:else if selectedComp.typeId === 'io_dot_matrix_16'}
          {@const activeColor = selectedComp.params.color ?? 'red'}
          {@const vram =
            workspace.activePeekIc !== null ? null : workspace.readVramRegion(selectedComp.id)}
          {@const litCount = countLitMatrixPixels(vram?.data)}
          {@const addrByte = readBitGroup(pinStates, DOT_MATRIX_ADDR_PIN_NAMES)}
          {@const coords = decodeDotMatrixCoords(addrByte)}
          {@const valPin = pinStates.val ?? 0}
          {@const clkPin = pinStates.clk ?? 0}
          {@const rstPin = pinStates.rst ?? 0}
          <span class="field-label">LED Pixel Color (COMP-036)</span>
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
          <div class="info-box">
            <div class="section-title">LIVE VRAM MATRIX STATUS</div>
            <div class="mono-val">Lit Pixels: {litCount} / 256</div>
            <div class="mono-val">
              Target Addr: {formatByteValue(addrByte, 'hex', false)} (Row {coords.row}, Col{' '}
              {coords.col})
            </div>
            <div class="mono-val">VAL={valPin} | CLK={clkPin} | RST={rstPin}</div>
          </div>
          <div class="info-box">
            <div class="section-title">RASTER MAPPING &amp; SCALING</div>
            <div class="muted-note">
              <code>addr = (row &lt;&lt; 4) | col</code> (row = <code>a[7:4]</code>, col =
              <code>a[3:0]</code>). 16&times;16 <code>R8_UNORM</code> texture with
              <code>scaleMode = 'nearest'</code> (<code>REQ-REND-004</code>).
            </div>
          </div>
        {:else if isFlipFlopType(selectedComp.typeId)}
          {@const ffRule = FF_RULES[selectedComp.typeId]}
          <div class="info-box">
            <div>{ffRule?.name}</div>
            <div class="muted-note">{ffRule?.summary}</div>
            <div class="mono-val">
              Live State: Q={pinStates.q ?? 0} | Q&#772;={pinStates.q_bar ?? 1}
            </div>
          </div>
        {:else if selectedComp.typeId === 'seq_latch_8'}
          {@const qByte = readBitGroup(pinStates, Q_BYTE_PIN_NAMES)}
          {@const dByte = readBitGroup(pinStates, LATCH_D_PIN_NAMES)}
          <div class="info-box">
            <div>8-Bit Level-Sensitive D-Latch (<code>COMP-015</code>)</div>
            <div class="muted-note">
              EN=1 transparent (Q=D, 1 tick); EN=0 holds Q. Reset: Q=0x00.
            </div>
            <div class="mono-val">
              Q: {formatByteValue(qByte, 'hex', false)} ({qByte}) | D:{' '}
              {formatByteValue(dByte, 'hex', false)} | EN={pinStates.en ?? 0}
            </div>
          </div>
        {:else if selectedComp.typeId === 'seq_counter_8'}
          {@const qByte = readBitGroup(pinStates, Q_BYTE_PIN_NAMES)}
          <div class="info-box">
            <div>8-Bit Binary Counter (<code>COMP-016</code>)</div>
            <div class="muted-note">
              Active-high RST=1 clears Q=0x00; rising CLK (0→1) with RST=0 increments (Q+1)&amp;0xFF.
            </div>
            <div class="mono-val">
              Count: {formatByteValue(qByte, 'hex', false)} ({qByte}) | RST={pinStates.rst ?? 0}
            </div>
          </div>
        {:else if selectedComp.typeId === 'seq_reg_8'}
          {@const qByte = readBitGroup(pinStates, Q_BYTE_PIN_NAMES)}
          {@const dByte = readBitGroup(pinStates, LATCH_D_PIN_NAMES)}
          <div class="info-box">
            <div>8-Bit Register (<code>COMP-037</code>)</div>
            <div class="muted-note">
              Rising <code>CLK</code> writes <code>D[7:0]</code> when <code>WE=1</code>; async{' '}
              <code>RST=1</code> clears <code>Q=0x00</code>.
            </div>
            <div class="mono-val">
              Q: {formatByteValue(qByte, 'hex', false)} ({qByte}) | D:{' '}
              {formatByteValue(dByte, 'hex', false)} | WE={pinStates.we ?? 0} CLK=
              {pinStates.clk ?? 0} RST={pinStates.rst ?? 0}
            </div>
          </div>
        {:else if selectedComp.typeId === 'seq_reg_4'}
          {@const q4 = readBitGroup(pinStates, REG4_Q_PIN_NAMES)}
          {@const d4 = readBitGroup(pinStates, REG4_D_PIN_NAMES)}
          <div class="info-box">
            <div>4-Bit Register (<code>COMP-038</code>)</div>
            <div class="muted-note">
              Rising <code>CLK</code> writes <code>D[3:0]</code> when <code>WE=1</code>; async{' '}
              <code>RST=1</code> clears <code>Q=0x0</code>.
            </div>
            <div class="mono-val">
              Q: {formatHexNibble(q4)} ({q4}) | D: {formatHexNibble(d4)} | WE={pinStates.we ?? 0}
              {' '}CLK={pinStates.clk ?? 0} RST={pinStates.rst ?? 0}
            </div>
          </div>
        {:else if selectedComp.typeId === 'seq_pc_8'}
          {@const qByte = readBitGroup(pinStates, Q_BYTE_PIN_NAMES)}
          {@const dByte = readBitGroup(pinStates, LATCH_D_PIN_NAMES)}
          {@const cout = pinStates.cout ?? 0}
          <div class="info-box">
            <div>8-Bit Program Counter (<code>COMP-039</code>)</div>
            <div class="muted-note">
              Async <code>RST=1</code> &rarr; 0x00; rising <code>CLK</code>: <code>LOAD=1</code>{' '}
              loads D, else <code>INC=1</code> increments. Combinatorial{' '}
              <code>COUT = (!rst &amp;&amp; !load &amp;&amp; inc &amp;&amp; q==0xFF)</code>.
            </div>
            <div class="mono-val">
              PC: {formatByteValue(qByte, 'hex', false)} ({qByte}) | D:{' '}
              {formatByteValue(dByte, 'hex', false)} | COUT={cout}
            </div>
            <div class="mono-val">
              LOAD={pinStates.load ?? 0} | INC={pinStates.inc ?? 0} | CLK={pinStates.clk ?? 0} |
              RST={pinStates.rst ?? 0}
            </div>
          </div>
        {:else if selectedComp.typeId === 'seq_regfile_4x8'}
          {@const qa = readBitGroup(pinStates, REGFILE_QA_PIN_NAMES)}
          {@const qb = readBitGroup(pinStates, REGFILE_QB_PIN_NAMES)}
          {@const din = readBitGroup(pinStates, REGFILE_DIN_PIN_NAMES)}
          {@const wa = readBitGroup(pinStates, REGFILE_WA_PIN_NAMES)}
          {@const ra = readBitGroup(pinStates, REGFILE_RA_PIN_NAMES)}
          {@const rb = readBitGroup(pinStates, REGFILE_RB_PIN_NAMES)}
          <div class="info-box">
            <div>4&times;8 Register File (<code>COMP-040</code>)</div>
            <div class="muted-note">
              2 combinatorial read ports (<code>ra→qa</code>, <code>rb→qb</code>); rising{' '}
              <code>CLK</code> writes <code>din</code> to <code>R[wa]</code> when <code>WE=1</code>;
              async <code>RST=1</code> clears all 4 registers.
            </div>
            <div class="mono-val">
              Port A: R{ra} &rarr; {formatByteValue(qa, 'hex', false)} ({qa}) | Port B: R{rb} &rarr;{' '}
              {formatByteValue(qb, 'hex', false)} ({qb})
            </div>
            <div class="mono-val">
              Write: R{wa} &larr; {formatByteValue(din, 'hex', false)} | WE={pinStates.we ?? 0} CLK=
              {pinStates.clk ?? 0} RST={pinStates.rst ?? 0}
            </div>
          </div>
        {:else if selectedComp.typeId === 'seq_ring_4'}
          {@const tMask = readBitGroup(pinStates, RING4_T_PIN_NAMES)}
          {@const activePhase =
            (tMask & 1) !== 0
              ? 'T0'
              : (tMask & 2) !== 0
                ? 'T1'
                : (tMask & 4) !== 0
                  ? 'T2'
                  : (tMask & 8) !== 0
                    ? 'T3'
                    : 'T0'}
          <div class="info-box">
            <div>4-Phase Ring Counter (<code>COMP-041</code>)</div>
            <div class="muted-note">
              One-hot sequencer: initializes <code>T0=1</code>; advances on rising <code>CLK</code>{' '}
              unless <code>HALT=1</code>; async <code>RST=1</code> resets to <code>T0=1</code>.
            </div>
            <div class="mono-val">
              Phase: {activePhase} (t3..t0: {pinStates.t3 ?? 0}
              {pinStates.t2 ?? 0}
              {pinStates.t1 ?? 0}
              {pinStates.t0 ?? 1}) | HALT={pinStates.halt ?? 0} RST={pinStates.rst ?? 0}
            </div>
          </div>
        {:else if selectedComp.typeId === 'seq_roll_latch_8'}
          {@const qByte = readBitGroup(pinStates, Q_BYTE_PIN_NAMES)}
          {@const dByte = readBitGroup(pinStates, LATCH_D_PIN_NAMES)}
          {@const cout = pinStates.cout ?? 0}
          {@const load = pinStates.load ?? 0}
          {@const dir = pinStates.dir ?? 0}
          {@const cin = pinStates.cin ?? 0}
          {@const thruC = pinStates.thru_c ?? 0}
          {@const rst = pinStates.rst ?? 0}
          <div class="info-box">
            <div>Rolling 8-Bit Latch (<code>COMP-022</code>)</div>
            <div class="mono-val">
              Mode: {rst === 1
                ? 'ASYNC RESET'
                : load === 1
                  ? 'PARALLEL LOAD'
                  : `${dir === 0 ? 'ROL (Left)' : 'ROR (Right)'} • ${thruC === 1 ? '9b via CIN' : '8b Circular'}`}
            </div>
            <div class="mono-val">
              Q: {formatByteValue(qByte, 'hex', false)} ({qByte}) | COUT={cout} | D=
              {formatByteValue(dByte, 'hex', false)}
            </div>
            <div class="mono-val">
              LOAD={load} DIR={dir} CIN={cin} THRU_C={thruC} RST={rst}
            </div>
            <div class="muted-note">
              Async RST=1 clears Q=0x00, COUT=0; rising CLK captures/rolls (1 tick).
            </div>
          </div>
        {:else if selectedComp.typeId === 'mem_rw_64k'}
          {@const isReadOnly = selectedComp.params.readOnly === true}
          {@const chunkSummary = summarizeMemoryChunks(selectedComp.params.initialChunks)}
          {@const addrVal = readBitGroup(pinStates, MEM_ADDR_PIN_NAMES)}
          {@const dinVal = readBitGroup(pinStates, MEM_DIN_PIN_NAMES)}
          {@const doutVal = readBitGroup(pinStates, MEM_DOUT_PIN_NAMES)}
          {@const rwVal = pinStates.rw ?? 0}
          <span class="field-label">Memory Mode (COMP-035)</span>
          <div class="segmented">
            <button
              type="button"
              class="seg-btn"
              class:active={!isReadOnly}
              disabled={workspace.activePeekIc !== null}
              onclick={() =>
                workspace.updateComponentProps(selectedComp.id, { params: { readOnly: false } })}
            >
              RAM (R/W)
            </button>
            <button
              type="button"
              class="seg-btn"
              class:active={isReadOnly}
              disabled={workspace.activePeekIc !== null}
              onclick={() =>
                workspace.updateComponentProps(selectedComp.id, { params: { readOnly: true } })}
            >
              ROM (RO)
            </button>
          </div>
          <button
            type="button"
            class="action-btn primary full-width"
            onclick={() => workspace.openMemoryDetail(selectedComp.id)}
          >
            Inspect / Edit Memory...
          </button>
          <div class="info-box">
            <div class="section-title">PERSISTED INITIAL IMAGE</div>
            <div class="mono-val">65,536 B (16,384 &times; 32b words)</div>
            <div class="mono-val">
              Chunks: {chunkSummary.chunkCount === 0
                ? 'None (all 0x00)'
                : `${chunkSummary.chunkCount} sparse (${chunkSummary.totalBytes} B)`}
            </div>
            <div class="muted-note">Reset restores initialChunks.</div>
          </div>
          <div class="info-box">
            <div class="section-title">LIVE BUS PINS (SAB)</div>
            <div class="mono-val">ADDR: {formatHex16(addrVal)} ({addrVal})</div>
            <div class="mono-val">
              DIN: {formatByteValue(dinVal, 'hex', false)} ({dinVal}) | RW={rwVal} (
              {rwVal === 1 ? 'Write' : 'Read'})
            </div>
            <div class="mono-val">
              DOUT: {formatByteValue(doutVal, 'hex', false)} ({doutVal})
            </div>
            <div class="muted-note">Double-click part on canvas to open Modal D.</div>
          </div>
        {:else if selectedComp.typeId === 'arith_adder_8'}
          {@const aByte = readBitGroup(pinStates, ADDER_A_PIN_NAMES)}
          {@const bByte = readBitGroup(pinStates, ADDER_B_PIN_NAMES)}
          {@const sumByte = readBitGroup(pinStates, ADDER_SUM_PIN_NAMES)}
          {@const cin = pinStates.cin ?? 0}
          {@const cout = pinStates.cout ?? 0}
          <div class="info-box">
            <div>8-Bit Combinational Adder (<code>COMP-017</code>)</div>
            <div class="muted-note">Computes &#123;Cout, Sum[7:0]&#125; = A + B + Cin (1 tick).</div>
            <div class="mono-val">
              A={aByte} + B={bByte} + Cin={cin} &rarr; Sum={sumByte} (
              {formatByteValue(sumByte, 'hex', false)}), Cout={cout}
            </div>
          </div>
        {:else if selectedComp.typeId === 'arith_alu_8'}
          {@const opCode = readBitGroup(pinStates, ALU_OP_PIN_NAMES)}
          {@const activeSpec = ALU_OPCODE_TABLE[opCode] ?? ALU_OPCODE_TABLE[0]}
          {@const aByte = readBitGroup(pinStates, ADDER_A_PIN_NAMES)}
          {@const bByte = readBitGroup(pinStates, ADDER_B_PIN_NAMES)}
          {@const outByte = readBitGroup(pinStates, ALU_OUT_PIN_NAMES)}
          {@const zFlag = pinStates.zero ?? 0}
          {@const cFlag = pinStates.carry ?? 0}
          {@const nFlag = pinStates.neg ?? 0}
          {@const vFlag = pinStates.ovf ?? 0}
          <div class="info-box alu-live-box">
            <div class="section-title">
              LIVE OP: {activeSpec?.bits ?? '000'} ({activeSpec?.mnemonic ?? 'ADD'})
            </div>
            <div class="mono-val">
              A={formatByteValue(aByte, 'hex', false)} ({aByte}) &nbsp;B=
              {formatByteValue(bByte, 'hex', false)} ({bByte})
            </div>
            <div class="mono-val">
              OUT = {formatByteValue(outByte, 'hex', false)} ({outByte})
            </div>
            <div class="flag-pills-row">
              <span class="flag-pill" class:active={zFlag === 1}>Z={zFlag}</span>
              <span class="flag-pill" class:active={cFlag === 1}>C={cFlag}</span>
              <span class="flag-pill" class:active={nFlag === 1}>N={nFlag}</span>
              <span class="flag-pill" class:active={vFlag === 1}>V={vFlag}</span>
            </div>
          </div>
          <span class="field-label">OPCODE TRUTH TABLE (op2..op0)</span>
          <div class="opcode-table">
            {#each ALU_OPCODE_TABLE as row (row.op)}
              <div class="opcode-row" class:active={row.op === opCode}>
                <span class="opcode-bits">{row.bits}</span>
                <span class="opcode-mnem">{row.mnemonic}</span>
                <span class="opcode-expr">{row.operation}</span>
              </div>
            {/each}
          </div>
          <div class="info-box">
            <div class="muted-note">
              Z: out==0x00 &bull; C: add/sub/roll/NEG &bull; N: out[7] &bull; V: signed ovf &bull;
              Combinational: 1 tick delay.
            </div>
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
        {:else if selectedComp.typeId === 'anno_tunnel'}
          {@const trimmedTunnelName = selectedComp.label.trim()}
          <div class="info-box">
            <div>Net Tunnel (<code>REQ-NET-008</code>)</div>
            {#if trimmedTunnelName.length === 0}
              <div class="validation-error">
                Requires a non-empty tunnel label. Blank tunnels remain isolated and do not alias.
              </div>
            {:else}
              <div class="mono-val">Aliased Net Name: <strong>{trimmedTunnelName}</strong></div>
              <div class="muted-note">
                Electrically joins all tunnels with identical trimmed case-sensitive label within this
                schematic scope (never crosses Custom IC boundaries).
              </div>
            {/if}
          </div>
        {:else if selectedComp.typeId === 'anno_box'}
          {@const boxWidth = selectedComp.params.width ?? 8}
          {@const boxHeight = selectedComp.params.height ?? 6}
          {@const activeLineStyle = selectedComp.params.lineStyle ?? 'dashed'}
          <label class="field-label" for="anno-box-width">Width (u)</label>
          <div class="stepper-row">
            <button
              type="button"
              class="stepper-btn"
              aria-label="Decrement box width"
              disabled={workspace.activePeekIc !== null || boxWidth <= 2}
              onclick={() => commitBoxDimension(selectedComp, 'width', boxWidth - 1)}
            >
              &minus;
            </button>
            {#key `${selectedComp.id}-w-${boxWidth}`}
              <input
                bind:this={boxWidthEl}
                id="anno-box-width"
                class="text-input mono-input"
                type="number"
                min="2"
                max="100"
                step="1"
                value={boxWidth}
                disabled={workspace.activePeekIc !== null}
                oninput={() => {
                  if (
                    boxDimensionErrorState?.compId === selectedComp.id &&
                    boxDimensionErrorState.field === 'width'
                  ) {
                    boxDimensionErrorState = null;
                  }
                }}
                onchange={(e) => handleBoxDimensionCommit(selectedComp, 'width', e)}
                onkeydown={handleInputEnter}
              />
            {/key}
            <button
              type="button"
              class="stepper-btn"
              aria-label="Increment box width"
              disabled={workspace.activePeekIc !== null || boxWidth >= 100}
              onclick={() => commitBoxDimension(selectedComp, 'width', boxWidth + 1)}
            >
              +
            </button>
          </div>

          <label class="field-label" for="anno-box-height">Height (u)</label>
          <div class="stepper-row">
            <button
              type="button"
              class="stepper-btn"
              aria-label="Decrement box height"
              disabled={workspace.activePeekIc !== null || boxHeight <= 2}
              onclick={() => commitBoxDimension(selectedComp, 'height', boxHeight - 1)}
            >
              &minus;
            </button>
            {#key `${selectedComp.id}-h-${boxHeight}`}
              <input
                bind:this={boxHeightEl}
                id="anno-box-height"
                class="text-input mono-input"
                type="number"
                min="2"
                max="100"
                step="1"
                value={boxHeight}
                disabled={workspace.activePeekIc !== null}
                oninput={() => {
                  if (
                    boxDimensionErrorState?.compId === selectedComp.id &&
                    boxDimensionErrorState.field === 'height'
                  ) {
                    boxDimensionErrorState = null;
                  }
                }}
                onchange={(e) => handleBoxDimensionCommit(selectedComp, 'height', e)}
                onkeydown={handleInputEnter}
              />
            {/key}
            <button
              type="button"
              class="stepper-btn"
              aria-label="Increment box height"
              disabled={workspace.activePeekIc !== null || boxHeight >= 100}
              onclick={() => commitBoxDimension(selectedComp, 'height', boxHeight + 1)}
            >
              +
            </button>
          </div>
          <p class="muted-note">Integer grid dimensions clamped to 2..100u</p>
          {#if boxDimensionError}
            <p class="validation-error">{boxDimensionError}</p>
          {/if}

          <span class="field-label">Line Style</span>
          <div class="segmented">
            {#each LINE_STYLE_OPTIONS as opt (opt.value)}
              <button
                type="button"
                class="seg-btn"
                class:active={activeLineStyle === opt.value}
                disabled={workspace.activePeekIc !== null}
                onclick={() =>
                  workspace.updateComponentProps(selectedComp.id, {
                    params: { lineStyle: opt.value },
                  })}
              >
                {opt.label}
              </button>
            {/each}
          </div>

          <div class="info-box">
            <div class="muted-note">
              Zero simulation effect; draws in back behind wires &amp; parts; drag corners to
              resize.
            </div>
          </div>
        {:else if selectedComp.typeId === 'anno_label'}
          {@const activeFontSize = selectedComp.params.fontSize ?? 'md'}
          <span class="field-label">Text Size</span>
          <div class="segmented">
            {#each FONT_SIZE_OPTIONS as opt (opt.value)}
              <button
                type="button"
                class="seg-btn"
                class:active={activeFontSize === opt.value}
                disabled={workspace.activePeekIc !== null}
                onclick={() =>
                  workspace.updateComponentProps(selectedComp.id, {
                    params: { fontSize: opt.value },
                  })}
              >
                {opt.label}
              </button>
            {/each}
          </div>

          <div class="info-box">
            <div class="muted-note">
              Zero simulation effect; upright 0&deg; floating label rendered in labelLayer.
            </div>
          </div>
        {:else if selectedComp.typeId === 'anno_note'}
          {@const noteText = selectedComp.params.text ?? ''}
          {@const charCount = noteText.length}
          {@const lineCount = charCount === 0 ? 0 : noteText.split('\n').length}
          <div class="kv-row">
            <span class="field-label">Note Body (Plain Text)</span>
            <span class="mono-val">
              {lineCount} {lineCount === 1 ? 'line' : 'lines'} &bull; {charCount} chars
            </span>
          </div>
          <button
            type="button"
            class="note-preview-btn"
            onclick={() => workspace.openNoteEditor(selectedComp.id)}
          >
            {#if noteText.trim().length === 0}
              <span class="muted-note">Empty note. Click to add plain-text note...</span>
            {:else}
              <pre class="note-preview-text">{noteText}</pre>
            {/if}
          </button>
          <button
            type="button"
            class="action-btn primary full-width"
            onclick={() => workspace.openNoteEditor(selectedComp.id)}
          >
            {workspace.activePeekIc !== null ? 'View Note Text...' : 'Edit Note Text...'}
          </button>
          <div class="info-box">
            <div class="muted-note">
              Zero simulation effect; upright 0&deg; compact 2&times;2u note card. Double-click on
              canvas or click above to open Modal E.
            </div>
          </div>
        {:else if selectedComp.typeId === 'anno_inline_note'}
          {@const noteText = selectedComp.params.text ?? ''}
          {@const charCount = noteText.length}
          {@const lineCount = charCount === 0 ? 0 : noteText.split('\n').length}
          {@const noteWidth = selectedComp.params.width ?? 10}
          {@const noteHeight = selectedComp.params.height ?? 6}
          {@const activeLineStyle = selectedComp.params.lineStyle ?? 'dashed'}
          {@const activeFontSize = selectedComp.params.fontSize ?? 'sm'}
          <div class="kv-row">
            <span class="field-label">Note Body (Plain Text)</span>
            <span class="mono-val">
              {lineCount} {lineCount === 1 ? 'line' : 'lines'} &bull; {charCount} chars
            </span>
          </div>
          <button
            type="button"
            class="note-preview-btn"
            onclick={() => workspace.openNoteEditor(selectedComp.id)}
          >
            {#if noteText.trim().length === 0}
              <span class="muted-note">Empty inline note. Click to add plain-text note...</span>
            {:else}
              <pre class="note-preview-text">{noteText}</pre>
            {/if}
          </button>
          <button
            type="button"
            class="action-btn primary full-width"
            onclick={() => workspace.openNoteEditor(selectedComp.id)}
          >
            {workspace.activePeekIc !== null ? 'View Note Text...' : 'Edit Note Text...'}
          </button>

          <label class="field-label" for="anno-inline-note-width">Width (u)</label>
          <div class="stepper-row">
            <button
              type="button"
              class="stepper-btn"
              aria-label="Decrement inline note width"
              disabled={workspace.activePeekIc !== null || noteWidth <= 2}
              onclick={() => commitBoxDimension(selectedComp, 'width', noteWidth - 1)}
            >
              &minus;
            </button>
            {#key `${selectedComp.id}-w-${noteWidth}`}
              <input
                bind:this={boxWidthEl}
                id="anno-inline-note-width"
                class="text-input mono-input"
                type="number"
                min="2"
                max="100"
                step="1"
                value={noteWidth}
                disabled={workspace.activePeekIc !== null}
                oninput={() => {
                  if (
                    boxDimensionErrorState?.compId === selectedComp.id &&
                    boxDimensionErrorState.field === 'width'
                  ) {
                    boxDimensionErrorState = null;
                  }
                }}
                onchange={(e) => handleBoxDimensionCommit(selectedComp, 'width', e)}
                onkeydown={handleInputEnter}
              />
            {/key}
            <button
              type="button"
              class="stepper-btn"
              aria-label="Increment inline note width"
              disabled={workspace.activePeekIc !== null || noteWidth >= 100}
              onclick={() => commitBoxDimension(selectedComp, 'width', noteWidth + 1)}
            >
              +
            </button>
          </div>

          <label class="field-label" for="anno-inline-note-height">Height (u)</label>
          <div class="stepper-row">
            <button
              type="button"
              class="stepper-btn"
              aria-label="Decrement inline note height"
              disabled={workspace.activePeekIc !== null || noteHeight <= 2}
              onclick={() => commitBoxDimension(selectedComp, 'height', noteHeight - 1)}
            >
              &minus;
            </button>
            {#key `${selectedComp.id}-h-${noteHeight}`}
              <input
                bind:this={boxHeightEl}
                id="anno-inline-note-height"
                class="text-input mono-input"
                type="number"
                min="2"
                max="100"
                step="1"
                value={noteHeight}
                disabled={workspace.activePeekIc !== null}
                oninput={() => {
                  if (
                    boxDimensionErrorState?.compId === selectedComp.id &&
                    boxDimensionErrorState.field === 'height'
                  ) {
                    boxDimensionErrorState = null;
                  }
                }}
                onchange={(e) => handleBoxDimensionCommit(selectedComp, 'height', e)}
                onkeydown={handleInputEnter}
              />
            {/key}
            <button
              type="button"
              class="stepper-btn"
              aria-label="Increment inline note height"
              disabled={workspace.activePeekIc !== null || noteHeight >= 100}
              onclick={() => commitBoxDimension(selectedComp, 'height', noteHeight + 1)}
            >
              +
            </button>
          </div>
          <p class="muted-note">Integer grid dimensions clamped to 2..100u</p>
          {#if boxDimensionError}
            <p class="validation-error">{boxDimensionError}</p>
          {/if}

          <span class="field-label">Line Style</span>
          <div class="segmented">
            {#each LINE_STYLE_OPTIONS as opt (opt.value)}
              <button
                type="button"
                class="seg-btn"
                class:active={activeLineStyle === opt.value}
                disabled={workspace.activePeekIc !== null}
                onclick={() =>
                  workspace.updateComponentProps(selectedComp.id, {
                    params: { lineStyle: opt.value },
                  })}
              >
                {opt.label}
              </button>
            {/each}
          </div>

          <span class="field-label">Text Size</span>
          <div class="segmented">
            {#each FONT_SIZE_OPTIONS as opt (opt.value)}
              <button
                type="button"
                class="seg-btn"
                class:active={activeFontSize === opt.value}
                disabled={workspace.activePeekIc !== null}
                onclick={() =>
                  workspace.updateComponentProps(selectedComp.id, {
                    params: { fontSize: opt.value },
                  })}
              >
                {opt.label}
              </button>
            {/each}
          </div>

          <div class="info-box">
            <div class="muted-note">
              Zero simulation effect; draws in back behind wires &amp; parts; drag corners to
              resize or double-click to edit note.
            </div>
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

      {#if !isSelectedAnnotation}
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
      {/if}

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
            disabled={!hasRotatableSelection || workspace.activePeekIc !== null}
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

  .stepper-row {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .stepper-row .text-input {
    flex: 1;
    min-width: 0;
  }

  .stepper-btn {
    width: 30px;
    height: 30px;
    flex-shrink: 0;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-default);
    background: var(--bg-ctrl);
    color: var(--text-primary);
    font-family: var(--font-mono);
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
  }

  .stepper-btn:hover:not(:disabled) {
    background: var(--bg-ctrl-hover);
    border-color: var(--border-strong);
  }

  .stepper-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .color-led-preview-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .color-led-swatch {
    width: 18px;
    height: 18px;
    border-radius: 50%;
    border: 1px solid var(--border-strong);
    flex-shrink: 0;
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

  .action-btn.primary {
    border-color: var(--accent-border);
    background: var(--accent-primary);
    color: #fff;
    font-weight: 600;
  }

  .action-btn.primary:hover:not(:disabled) {
    background: var(--accent-bright);
    border-color: var(--accent-bright);
  }

  .action-btn.danger {
    border-color: var(--danger-border);
    background: var(--danger-tint);
    color: var(--danger-text);
  }

  .action-btn.full-width {
    flex: none;
    width: 100%;
    min-height: 32px;
  }

  .note-preview-btn {
    width: 100%;
    padding: 8px 10px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-default);
    background: var(--bg-input);
    color: var(--text-primary);
    text-align: left;
    cursor: pointer;
    max-height: 84px;
    overflow: hidden;
  }

  .note-preview-btn:hover {
    border-color: var(--border-strong);
    background: var(--bg-panel-subtle);
  }

  .note-preview-text {
    margin: 0;
    font-family: var(--font-mono);
    font-size: 11px;
    line-height: 1.4;
    white-space: pre-wrap;
    word-break: break-word;
    color: var(--text-secondary);
  }

  .alu-live-box {
    border-color: var(--accent-border);
  }

  .flag-pills-row {
    display: flex;
    gap: 4px;
    margin-top: 2px;
  }

  .flag-pill {
    flex: 1;
    text-align: center;
    padding: 2px 4px;
    border-radius: var(--radius-sm);
    background: var(--signal-low-bg);
    border: 1px solid var(--border-default);
    font-family: var(--font-mono);
    font-size: 10px;
    color: var(--text-muted);
  }

  .flag-pill.active {
    background: var(--accent-tint);
    border-color: var(--accent-border);
    color: var(--accent-text);
  }

  .opcode-table {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .opcode-row {
    display: grid;
    grid-template-columns: 28px 34px 1fr;
    align-items: center;
    gap: 6px;
    padding: 3px 6px;
    border-radius: var(--radius-sm);
    background: var(--bg-panel-subtle);
    border: 1px solid var(--border-subtle);
    font-family: var(--font-mono);
    font-size: 10px;
    color: var(--text-secondary);
  }

  .opcode-row.active {
    background: var(--accent-tint);
    border-color: var(--accent-border);
    color: var(--accent-text);
  }

  .opcode-bits {
    color: var(--text-muted);
  }

  .opcode-mnem {
    font-weight: 700;
  }

  .opcode-expr {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ascii-preview-well {
    padding: 8px 10px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-default);
    background: var(--bg-canvas);
    color: var(--text-primary);
    font-family: var(--font-mono);
    font-size: 12px;
    letter-spacing: 0.04em;
    white-space: pre;
    overflow-x: auto;
  }

  .pin-display-block {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px 10px;
    border-radius: var(--radius-sm);
    background: var(--bg-panel-subtle);
    border: 1px solid var(--border-subtle);
  }

  .toggle-row {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    color: var(--text-primary);
    cursor: pointer;
    user-select: none;
  }

  .toggle-row.disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .toggle-row input[type='checkbox'] {
    margin: 0;
    accent-color: var(--accent-primary);
    cursor: inherit;
  }
</style>
