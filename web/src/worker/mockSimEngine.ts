import {
  type BuiltinComponentTypeId,
  type ComponentId,
  type FlattenedNetlist,
  type LogicLevel,
  MAX_SAFE_COMPONENT_ID,
  type NetlistComponent,
  type NetlistPinBinding,
  type NodeId,
  asComponentId,
  asNodeId,
  isLogicLevel,
} from '../core';
import {
  INPUT_KIND_BUTTON_SET,
  INPUT_KIND_BYTE_SET,
  INPUT_KIND_SWITCH_SET,
  type InputKind,
  type LoadNetlistMode,
  type NetlistDiagnosticDto,
  type StepOutcome,
} from './protocol';

interface PinSignature {
  readonly inputs: number;
  readonly outputs: number;
}

const PIN_SIGNATURES: Readonly<Record<BuiltinComponentTypeId, PinSignature>> = {
  gate_not: { inputs: 1, outputs: 1 },
  gate_and: { inputs: 2, outputs: 1 },
  gate_nand: { inputs: 2, outputs: 1 },
  gate_or: { inputs: 2, outputs: 1 },
  gate_nor: { inputs: 2, outputs: 1 },
  gate_xor: { inputs: 2, outputs: 1 },
  ff_d: { inputs: 2, outputs: 2 },
  ff_sr: { inputs: 3, outputs: 2 },
  ff_jk: { inputs: 3, outputs: 2 },
  ff_t: { inputs: 2, outputs: 2 },
  seq_latch_8: { inputs: 9, outputs: 8 },
  seq_counter_8: { inputs: 2, outputs: 8 },
  arith_adder_8: { inputs: 17, outputs: 9 },
  io_button: { inputs: 0, outputs: 1 },
  io_switch: { inputs: 0, outputs: 1 },
  io_clock: { inputs: 0, outputs: 1 },
  io_input_8: { inputs: 0, outputs: 8 },
  io_led: { inputs: 1, outputs: 0 },
  io_7seg: { inputs: 8, outputs: 0 },
  io_color_led: { inputs: 8, outputs: 0 },
  io_scope_8: { inputs: 8, outputs: 0 },
};

function isBuiltinTypeId(raw: unknown): raw is BuiltinComponentTypeId {
  return typeof raw === 'string' && Object.hasOwn(PIN_SIGNATURES, raw);
}

export type ParseNetlistResult =
  | { readonly ok: true; readonly netlist: FlattenedNetlist }
  | {
      readonly ok: false;
      readonly code: 'NETLIST_JSON_SYNTAX_ERROR' | 'NETLIST_VALIDATION_ERROR';
      readonly message: string;
      readonly diagnostic?: NetlistDiagnosticDto;
    };

function validationFailure(message: string, diagnostic?: NetlistDiagnosticDto): ParseNetlistResult {
  return diagnostic !== undefined
    ? { ok: false, code: 'NETLIST_VALIDATION_ERROR', message, diagnostic }
    : { ok: false, code: 'NETLIST_VALIDATION_ERROR', message };
}

function validatePinBindings(
  compId: ComponentId,
  direction: 'input' | 'output',
  rawPins: unknown,
  expectedCount: number,
  nodeCount: number,
):
  | { readonly ok: true; readonly pins: NetlistPinBinding[] }
  | { readonly ok: false; readonly error: ParseNetlistResult } {
  if (!Array.isArray(rawPins) || rawPins.length !== expectedCount) {
    return {
      ok: false,
      error: validationFailure(
        `Component #${compId} expected ${expectedCount} ${direction} pins, found ${Array.isArray(rawPins) ? rawPins.length : 'non-array'}.`,
        {
          kind: 'InvalidPinArity',
          message: `Expected ${expectedCount} ${direction} pins.`,
          componentId: compId,
        },
      ),
    };
  }

  const validatedPins: NetlistPinBinding[] = [];
  for (const rawPin of rawPins) {
    if (typeof rawPin !== 'object' || rawPin === null || Array.isArray(rawPin)) {
      return {
        ok: false,
        error: validationFailure(`Component #${compId} has malformed pin binding.`, {
          kind: 'UnsupportedBitWidth',
          message: 'Malformed pin binding.',
          componentId: compId,
        }),
      };
    }
    const pinObj = rawPin as { readonly bitWidth?: unknown; readonly nodes?: unknown };
    if (pinObj.bitWidth !== 1 || !Array.isArray(pinObj.nodes) || pinObj.nodes.length !== 1) {
      return {
        ok: false,
        error: validationFailure(
          `Component #${compId} requires bitWidth === 1 and nodes.length === 1.`,
          {
            kind: 'UnsupportedBitWidth',
            message: 'v1 requires bitWidth === 1 and nodes.length === 1.',
            componentId: compId,
          },
        ),
      };
    }
    const rawNodeId = pinObj.nodes[0];
    if (
      typeof rawNodeId !== 'number' ||
      !Number.isInteger(rawNodeId) ||
      rawNodeId < 0 ||
      rawNodeId >= nodeCount
    ) {
      const validU32NodeId =
        typeof rawNodeId === 'number' &&
        Number.isInteger(rawNodeId) &&
        rawNodeId >= 0 &&
        rawNodeId <= 0xffff_ffff
          ? rawNodeId === 0
            ? 0
            : rawNodeId
          : undefined;
      return {
        ok: false,
        error: validationFailure(
          `Component #${compId} references out-of-bounds NodeId ${String(rawNodeId)} (nodeCount=${nodeCount}).`,
          {
            kind: 'NodeOutOfBounds',
            message: `NodeId ${String(rawNodeId)} out of bounds [0..${nodeCount}).`,
            componentId: compId,
            ...(validU32NodeId !== undefined ? { nodeId: validU32NodeId } : {}),
          },
        ),
      };
    }
    validatedPins.push({ bitWidth: 1, nodes: [asNodeId(rawNodeId === 0 ? 0 : rawNodeId)] });
  }

  return { ok: true, pins: validatedPins };
}

export function parseAndValidateNetlist(netlistJson: string): ParseNetlistResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(netlistJson);
  } catch (err) {
    return {
      ok: false,
      code: 'NETLIST_JSON_SYNTAX_ERROR',
      message: err instanceof Error ? err.message : 'Invalid netlist JSON syntax.',
    };
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return validationFailure('Netlist root must be a JSON object.');
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.schemaVersion !== 1) {
    return validationFailure(
      `Unsupported netlist schemaVersion: ${String(obj.schemaVersion)} (expected 1).`,
      {
        kind: 'UnsupportedSchemaVersion',
        message: `Unsupported schemaVersion ${String(obj.schemaVersion)}.`,
      },
    );
  }

  if (
    typeof obj.netlistGeneration !== 'number' ||
    !Number.isInteger(obj.netlistGeneration) ||
    obj.netlistGeneration < 1 ||
    obj.netlistGeneration > 0xffff_ffff
  ) {
    return validationFailure(
      `Invalid netlistGeneration: ${String(obj.netlistGeneration)} (expected uint32 >= 1).`,
      {
        kind: 'InvalidParam',
        message: 'netlistGeneration must be a positive 32-bit integer.',
      },
    );
  }

  if (
    typeof obj.nodeCount !== 'number' ||
    !Number.isInteger(obj.nodeCount) ||
    obj.nodeCount < 0 ||
    obj.nodeCount > 0xffff_ffff
  ) {
    return validationFailure(`Invalid nodeCount: ${String(obj.nodeCount)}.`, {
      kind: 'InvalidParam',
      message: 'nodeCount must be a non-negative 32-bit integer.',
    });
  }

  if (!Array.isArray(obj.components)) {
    return validationFailure('Netlist components must be an array.');
  }

  const nodeCount = obj.nodeCount === 0 ? 0 : obj.nodeCount;
  const seenIds = new Set<ComponentId>();
  const driverByNode = new Map<NodeId, ComponentId>();
  const validatedComponents: NetlistComponent[] = [];

  for (const rawComp of obj.components) {
    if (typeof rawComp !== 'object' || rawComp === null || Array.isArray(rawComp)) {
      return validationFailure('Netlist component entry must be an object.');
    }
    const compObj = rawComp as Record<string, unknown>;

    if (
      typeof compObj.id !== 'number' ||
      !Number.isSafeInteger(compObj.id) ||
      compObj.id < 1 ||
      compObj.id > MAX_SAFE_COMPONENT_ID
    ) {
      return validationFailure(`Invalid ComponentId: ${String(compObj.id)}.`, {
        kind: 'InvalidComponentId',
        message: `ComponentId ${String(compObj.id)} must be in 1..${MAX_SAFE_COMPONENT_ID}.`,
      });
    }
    const compId = asComponentId(compObj.id);

    if (seenIds.has(compId)) {
      return validationFailure(`Duplicate ComponentId: ${compId}.`, {
        kind: 'DuplicateComponentId',
        message: `Duplicate ComponentId ${compId}.`,
        componentId: compId,
      });
    }
    seenIds.add(compId);

    if (!isBuiltinTypeId(compObj.typeId)) {
      return validationFailure(
        `Unknown component typeId: ${String(compObj.typeId)} on #${compId}.`,
        {
          kind: 'UnknownComponentType',
          message: `Unknown typeId "${String(compObj.typeId)}".`,
          componentId: compId,
        },
      );
    }
    const typeId = compObj.typeId;
    const sig = PIN_SIGNATURES[typeId];

    const inRes = validatePinBindings(compId, 'input', compObj.inputs, sig.inputs, nodeCount);
    if (!inRes.ok) return inRes.error;

    const outRes = validatePinBindings(compId, 'output', compObj.outputs, sig.outputs, nodeCount);
    if (!outRes.ok) return outRes.error;

    for (const outPin of outRes.pins) {
      const outNode = outPin.nodes[0];
      if (outNode === undefined) continue;
      const firstDriver = driverByNode.get(outNode);
      if (firstDriver !== undefined) {
        return validationFailure(`Node ${outNode} driven by both #${firstDriver} and #${compId}.`, {
          kind: 'MultiDriverNode',
          message: `Multi-driver contention on Node ${outNode}.`,
          componentId: firstDriver,
          secondaryComponentId: compId,
          nodeId: outNode,
        });
      }
      driverByNode.set(outNode, compId);
    }

    const hasParamsProp = Object.hasOwn(compObj, 'params') && compObj.params !== undefined;
    const isPlainParams =
      typeof compObj.params === 'object' &&
      compObj.params !== null &&
      !Array.isArray(compObj.params);
    const rawParams = isPlainParams ? (compObj.params as Record<string, unknown>) : {};

    if (typeId === 'io_switch') {
      const defaultState = rawParams.defaultState;
      if (!isLogicLevel(defaultState)) {
        return validationFailure(
          `io_switch #${compId} requires defaultState 0 | 1, got ${String(defaultState)}.`,
          {
            kind: 'InvalidParam',
            message: 'io_switch.params.defaultState must be 0 or 1.',
            componentId: compId,
          },
        );
      }
      validatedComponents.push({
        id: compId,
        typeId: 'io_switch',
        inputs: inRes.pins,
        outputs: outRes.pins,
        params: { defaultState: defaultState === 0 ? 0 : 1 },
      });
    } else if (typeId === 'io_clock') {
      const halfPeriodTicks = rawParams.halfPeriodTicks;
      if (
        typeof halfPeriodTicks !== 'number' ||
        !Number.isSafeInteger(halfPeriodTicks) ||
        halfPeriodTicks < 1
      ) {
        return validationFailure(
          `io_clock #${compId} requires integer halfPeriodTicks >= 1, got ${String(halfPeriodTicks)}.`,
          {
            kind: 'InvalidParam',
            message: 'io_clock.params.halfPeriodTicks must be safe integer >= 1.',
            componentId: compId,
          },
        );
      }
      validatedComponents.push({
        id: compId,
        typeId: 'io_clock',
        inputs: inRes.pins,
        outputs: outRes.pins,
        params: { halfPeriodTicks },
      });
    } else if (typeId === 'io_input_8') {
      if (hasParamsProp && !isPlainParams) {
        return validationFailure(`io_input_8 #${compId} params must be an object.`, {
          kind: 'InvalidParam',
          message: 'io_input_8.params must be an object.',
          componentId: compId,
        });
      }
      let validatedValue: number | undefined;
      if (Object.hasOwn(rawParams, 'value') && rawParams.value !== undefined) {
        const rawVal = rawParams.value;
        if (typeof rawVal !== 'number' || !Number.isInteger(rawVal) || rawVal < 0 || rawVal > 255) {
          return validationFailure(`io_input_8 #${compId} requires integer value in 0..=255.`, {
            kind: 'InvalidParam',
            message: 'io_input_8.params.value must be an integer in 0..=255.',
            componentId: compId,
          });
        }
        validatedValue = rawVal === 0 ? 0 : rawVal;
      }
      validatedComponents.push({
        id: compId,
        typeId: 'io_input_8',
        inputs: inRes.pins,
        outputs: outRes.pins,
        params: validatedValue === undefined ? {} : { value: validatedValue },
      });
    } else {
      validatedComponents.push({
        id: compId,
        typeId,
        inputs: inRes.pins,
        outputs: outRes.pins,
        params: {},
      });
    }
  }

  return {
    ok: true,
    netlist: {
      schemaVersion: 1,
      netlistGeneration: obj.netlistGeneration,
      nodeCount,
      components: validatedComponents,
    },
  };
}

type GateTypeId = 'gate_not' | 'gate_and' | 'gate_nand' | 'gate_or' | 'gate_nor' | 'gate_xor';
type FlipFlopTypeId = 'ff_d' | 'ff_sr' | 'ff_jk' | 'ff_t';
type ObserverTypeId = 'io_led' | 'io_7seg' | 'io_color_led' | 'io_scope_8';

type EvalUnitState =
  | {
      readonly kind: 'gate';
      readonly typeId: GateTypeId;
      readonly inNodes: readonly NodeId[];
      readonly outNode: NodeId;
      currentOutput: LogicLevel;
    }
  | {
      readonly kind: 'flipflop';
      readonly typeId: FlipFlopTypeId;
      readonly inNodes: readonly NodeId[];
      readonly clkNode: NodeId;
      readonly qNode: NodeId;
      readonly qBarNode: NodeId;
      storedQ: LogicLevel;
      prevClk: LogicLevel;
      outQCurrent: LogicLevel;
      outQBarCurrent: LogicLevel;
    }
  | {
      readonly kind: 'latch8';
      readonly typeId: 'seq_latch_8';
      readonly dNodes: readonly NodeId[];
      readonly enNode: NodeId;
      readonly qNodes: readonly NodeId[];
      storedValue: number;
      outCurrent: number;
    }
  | {
      readonly kind: 'counter8';
      readonly typeId: 'seq_counter_8';
      readonly clkNode: NodeId;
      readonly rstNode: NodeId;
      readonly qNodes: readonly NodeId[];
      count: number;
      prevClk: LogicLevel;
      outCurrent: number;
    }
  | {
      readonly kind: 'adder8';
      readonly typeId: 'arith_adder_8';
      readonly aNodes: readonly NodeId[];
      readonly bNodes: readonly NodeId[];
      readonly cinNode: NodeId;
      readonly sumNodes: readonly NodeId[];
      readonly coutNode: NodeId;
      currentSum: number;
      currentCout: LogicLevel;
    };

type MockComponentState =
  | EvalUnitState
  | {
      readonly kind: 'io_button';
      readonly typeId: 'io_button';
      readonly outNode: NodeId;
      currentOutput: LogicLevel;
    }
  | {
      readonly kind: 'io_switch';
      readonly typeId: 'io_switch';
      readonly outNode: NodeId;
      defaultState: LogicLevel;
      currentOutput: LogicLevel;
      hasBeenActuated: boolean;
    }
  | {
      readonly kind: 'io_clock';
      readonly typeId: 'io_clock';
      readonly outNode: NodeId;
      halfPeriodTicks: bigint;
      ticksUntilNextEdge: bigint;
      currentOutput: LogicLevel;
    }
  | {
      readonly kind: 'io_input_8';
      readonly typeId: 'io_input_8';
      readonly outNodes: readonly NodeId[];
      defaultValue: number;
      currentValue: number;
      hasBeenActuated: boolean;
    }
  | {
      readonly kind: 'observer';
      readonly typeId: ObserverTypeId;
    };

type PendingEvalUpdate =
  | {
      readonly kind: 'gate';
      readonly unit: Extract<EvalUnitState, { readonly kind: 'gate' }>;
      readonly nextOutput: LogicLevel;
    }
  | {
      readonly kind: 'flipflop';
      readonly unit: Extract<EvalUnitState, { readonly kind: 'flipflop' }>;
      readonly nextQ: LogicLevel;
      readonly nextQBar: LogicLevel;
      readonly nextPrevClk: LogicLevel;
    }
  | {
      readonly kind: 'latch8';
      readonly unit: Extract<EvalUnitState, { readonly kind: 'latch8' }>;
      readonly nextValue: number;
    }
  | {
      readonly kind: 'counter8';
      readonly unit: Extract<EvalUnitState, { readonly kind: 'counter8' }>;
      readonly nextCount: number;
      readonly nextPrevClk: LogicLevel;
    }
  | {
      readonly kind: 'adder8';
      readonly unit: Extract<EvalUnitState, { readonly kind: 'adder8' }>;
      readonly nextSum: number;
      readonly nextCout: LogicLevel;
    };

interface PhysicalButtonRecord {
  readonly level: LogicLevel;
  readonly ringIdx: number;
  readonly arenaGen: number;
}

function readBit(nodeStates: Uint8Array, nodeId: NodeId): LogicLevel {
  return ((nodeStates[nodeId] ?? 0) & 1) as LogicLevel;
}

function readByte(nodeStates: Uint8Array, nodes: readonly NodeId[]): number {
  let byte = 0;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node !== undefined && ((nodeStates[node] ?? 0) & 1) === 1) {
      byte |= 1 << i;
    }
  }
  return byte;
}

function writeByte(nodeStates: Uint8Array, nodes: readonly NodeId[], byte: number): void {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node !== undefined) {
      nodeStates[node] = (byte >>> i) & 1;
    }
  }
}

function evalGate(
  typeId: GateTypeId,
  nodeStates: Uint8Array,
  inNodes: readonly NodeId[],
): LogicLevel {
  const a = readBit(nodeStates, inNodes[0] ?? asNodeId(0));
  if (typeId === 'gate_not') {
    return a === 0 ? 1 : 0;
  }
  const b = readBit(nodeStates, inNodes[1] ?? asNodeId(0));
  switch (typeId) {
    case 'gate_and':
      return a === 1 && b === 1 ? 1 : 0;
    case 'gate_nand':
      return a === 1 && b === 1 ? 0 : 1;
    case 'gate_or':
      return a === 1 || b === 1 ? 1 : 0;
    case 'gate_nor':
      return a === 0 && b === 0 ? 1 : 0;
    case 'gate_xor':
      return a !== b ? 1 : 0;
  }
}

function evaluateUnit(unit: EvalUnitState, nodeStates: Uint8Array): PendingEvalUpdate | null {
  switch (unit.kind) {
    case 'gate': {
      const nextOutput = evalGate(unit.typeId, nodeStates, unit.inNodes);
      if (nextOutput !== unit.currentOutput) {
        return { kind: 'gate', unit, nextOutput };
      }
      return null;
    }
    case 'flipflop': {
      const currClk = readBit(nodeStates, unit.clkNode);
      const rising = unit.prevClk === 0 && currClk === 1;
      let nextQ: LogicLevel = unit.storedQ;
      if (rising) {
        switch (unit.typeId) {
          case 'ff_d':
            nextQ = readBit(nodeStates, unit.inNodes[0] ?? asNodeId(0));
            break;
          case 'ff_sr': {
            const s = readBit(nodeStates, unit.inNodes[0] ?? asNodeId(0));
            const r = readBit(nodeStates, unit.inNodes[2] ?? asNodeId(0));
            if (s === 1 && r === 0) {
              nextQ = 1;
            } else if (s === 0 && r === 1) {
              nextQ = 0;
            }
            // (0, 0) and (1, 1) both hold storedQ
            break;
          }
          case 'ff_jk': {
            const j = readBit(nodeStates, unit.inNodes[0] ?? asNodeId(0));
            const k = readBit(nodeStates, unit.inNodes[2] ?? asNodeId(0));
            if (j === 1 && k === 0) {
              nextQ = 1;
            } else if (j === 0 && k === 1) {
              nextQ = 0;
            } else if (j === 1 && k === 1) {
              nextQ = unit.storedQ === 0 ? 1 : 0;
            }
            break;
          }
          case 'ff_t': {
            const t = readBit(nodeStates, unit.inNodes[0] ?? asNodeId(0));
            if (t === 1) {
              nextQ = unit.storedQ === 0 ? 1 : 0;
            }
            break;
          }
        }
      }
      const nextQBar: LogicLevel = nextQ === 0 ? 1 : 0;
      if (
        nextQ !== unit.outQCurrent ||
        nextQBar !== unit.outQBarCurrent ||
        nextQ !== unit.storedQ ||
        currClk !== unit.prevClk
      ) {
        return { kind: 'flipflop', unit, nextQ, nextQBar, nextPrevClk: currClk };
      }
      return null;
    }
    case 'latch8': {
      const en = readBit(nodeStates, unit.enNode);
      const nextValue = en === 1 ? readByte(nodeStates, unit.dNodes) : unit.storedValue;
      if (nextValue !== unit.outCurrent || nextValue !== unit.storedValue) {
        return { kind: 'latch8', unit, nextValue };
      }
      return null;
    }
    case 'counter8': {
      const currClk = readBit(nodeStates, unit.clkNode);
      const rst = readBit(nodeStates, unit.rstNode);
      let nextCount = unit.count;
      if (rst === 1) {
        nextCount = 0;
      } else if (unit.prevClk === 0 && currClk === 1) {
        nextCount = (unit.count + 1) & 0xff;
      }
      if (nextCount !== unit.outCurrent || nextCount !== unit.count || currClk !== unit.prevClk) {
        return { kind: 'counter8', unit, nextCount, nextPrevClk: currClk };
      }
      return null;
    }
    case 'adder8': {
      const aVal = readByte(nodeStates, unit.aNodes);
      const bVal = readByte(nodeStates, unit.bNodes);
      const cinVal = readBit(nodeStates, unit.cinNode);
      const total = aVal + bVal + cinVal;
      const nextSum = total & 0xff;
      const nextCout: LogicLevel = total > 0xff ? 1 : 0;
      if (nextSum !== unit.currentSum || nextCout !== unit.currentCout) {
        return { kind: 'adder8', unit, nextSum, nextCout };
      }
      return null;
    }
  }
}

export class MockSimEngine {
  private activeNetlist: FlattenedNetlist | null = null;
  private nodeStates = new Uint8Array(0);
  private componentStates = new Map<ComponentId, MockComponentState>();
  private evalUnits: EvalUnitState[] = [];
  private clocks: Extract<MockComponentState, { readonly kind: 'io_clock' }>[] = [];
  private readonly physicalButtonState = new Map<ComponentId, PhysicalButtonRecord>();
  private currentTick = 0n;

  getCurrentTick(): bigint {
    return this.currentTick;
  }

  getNodeCount(): number {
    return this.activeNetlist?.nodeCount ?? 0;
  }

  getNetlistGeneration(): number {
    return this.activeNetlist?.netlistGeneration ?? 0;
  }

  getNodeState(nodeId: NodeId): LogicLevel {
    if (nodeId < 0 || nodeId >= this.nodeStates.length) {
      return 0;
    }
    return ((this.nodeStates[nodeId] ?? 0) & 1) as LogicLevel;
  }

  copyNodeStatesTo(dst: Uint8Array): void {
    const count = Math.min(this.nodeStates.length, dst.length);
    if (count > 0) {
      dst.set(this.nodeStates.subarray(0, count), 0);
    }
    if (count < dst.length) {
      dst.fill(0, count);
    }
  }

  loadNetlist(
    netlistJson: string,
    mode: LoadNetlistMode,
    heldButtons: readonly ComponentId[] = [],
    ringFenceWriteIdx = 0,
    fenceArenaGen = 0,
  ): ParseNetlistResult {
    const parsed = parseAndValidateNetlist(netlistJson);
    if (!parsed.ok) {
      return parsed;
    }
    this.applyValidatedNetlist(parsed.netlist, mode, heldButtons, ringFenceWriteIdx, fenceArenaGen);
    return parsed;
  }

  private resolveHeldButtonAtReset(
    id: ComponentId,
    heldSet: ReadonlySet<ComponentId>,
    ringFenceWriteIdx: number,
    fenceArenaGen: number,
  ): LogicLevel {
    if (!heldSet.has(id)) {
      return 0;
    }
    const physical = this.physicalButtonState.get(id);
    if (
      physical !== undefined &&
      physical.arenaGen === fenceArenaGen &&
      ((physical.ringIdx - ringFenceWriteIdx) | 0) >= 0
    ) {
      return physical.level;
    }
    return 1;
  }

  private applyValidatedNetlist(
    netlist: FlattenedNetlist,
    mode: LoadNetlistMode,
    heldButtons: readonly ComponentId[],
    ringFenceWriteIdx: number,
    fenceArenaGen: number,
  ): void {
    const prevStates =
      mode === 'preserveState' ? this.componentStates : new Map<ComponentId, MockComponentState>();
    if (mode === 'coldReset') {
      this.currentTick = 0n;
    }

    const nextNodeStates = new Uint8Array(netlist.nodeCount);
    const nextComponentStates = new Map<ComponentId, MockComponentState>();
    const nextEvalUnits: EvalUnitState[] = [];
    const nextClocks: Extract<MockComponentState, { readonly kind: 'io_clock' }>[] = [];
    const heldSet = new Set(heldButtons);

    for (const comp of netlist.components) {
      const prev = prevStates.get(comp.id);
      const sameType = prev !== undefined && prev.typeId === comp.typeId;

      if (comp.typeId === 'io_switch') {
        const outNode = comp.outputs[0]?.nodes[0] ?? asNodeId(0);
        const defaultState = comp.params.defaultState;
        let currentOutput: LogicLevel = defaultState;
        let hasBeenActuated = false;

        if (mode === 'preserveState' && sameType && prev.kind === 'io_switch') {
          hasBeenActuated = prev.hasBeenActuated;
          if (!hasBeenActuated && this.currentTick === 0n) {
            currentOutput = defaultState;
          } else {
            currentOutput = prev.currentOutput;
          }
        }

        nextNodeStates[outNode] = currentOutput;
        nextComponentStates.set(comp.id, {
          kind: 'io_switch',
          typeId: 'io_switch',
          outNode,
          defaultState,
          currentOutput,
          hasBeenActuated,
        });
      } else if (comp.typeId === 'io_button') {
        const outNode = comp.outputs[0]?.nodes[0] ?? asNodeId(0);
        const currentOutput: LogicLevel =
          mode === 'preserveState' && sameType && prev.kind === 'io_button'
            ? prev.currentOutput
            : mode === 'coldReset'
              ? this.resolveHeldButtonAtReset(comp.id, heldSet, ringFenceWriteIdx, fenceArenaGen)
              : 0;
        nextNodeStates[outNode] = currentOutput;
        nextComponentStates.set(comp.id, {
          kind: 'io_button',
          typeId: 'io_button',
          outNode,
          currentOutput,
        });
      } else if (comp.typeId === 'io_clock') {
        const outNode = comp.outputs[0]?.nodes[0] ?? asNodeId(0);
        const newHalf = BigInt(comp.params.halfPeriodTicks);
        let currentOutput: LogicLevel;
        let ticksUntilNextEdge: bigint;

        if (mode === 'preserveState' && sameType && prev.kind === 'io_clock') {
          currentOutput = prev.currentOutput;
          if (newHalf === prev.halfPeriodTicks) {
            ticksUntilNextEdge = prev.ticksUntilNextEdge;
          } else {
            const minVal = prev.ticksUntilNextEdge < newHalf ? prev.ticksUntilNextEdge : newHalf;
            ticksUntilNextEdge = minVal >= 1n ? minVal : 1n;
          }
        } else {
          const halfCycles = this.currentTick / newHalf;
          currentOutput = halfCycles % 2n === 0n ? 0 : 1;
          ticksUntilNextEdge = newHalf - (this.currentTick % newHalf);
        }

        nextNodeStates[outNode] = currentOutput;
        const clockState: Extract<MockComponentState, { readonly kind: 'io_clock' }> = {
          kind: 'io_clock',
          typeId: 'io_clock',
          outNode,
          halfPeriodTicks: newHalf,
          ticksUntilNextEdge,
          currentOutput,
        };
        nextComponentStates.set(comp.id, clockState);
        nextClocks.push(clockState);
      } else if (comp.typeId === 'io_input_8') {
        const outNodes = comp.outputs.map((p) => p.nodes[0] ?? asNodeId(0));
        const defaultValue = comp.params.value ?? 0;
        let currentValue = defaultValue;
        let hasBeenActuated = false;

        if (mode === 'preserveState' && sameType && prev.kind === 'io_input_8') {
          hasBeenActuated = prev.hasBeenActuated;
          if (defaultValue !== prev.defaultValue || (!hasBeenActuated && this.currentTick === 0n)) {
            currentValue = defaultValue;
          } else {
            currentValue = prev.currentValue;
          }
        }

        writeByte(nextNodeStates, outNodes, currentValue);
        nextComponentStates.set(comp.id, {
          kind: 'io_input_8',
          typeId: 'io_input_8',
          outNodes,
          defaultValue,
          currentValue,
          hasBeenActuated,
        });
      } else if (
        comp.typeId === 'io_led' ||
        comp.typeId === 'io_7seg' ||
        comp.typeId === 'io_color_led' ||
        comp.typeId === 'io_scope_8'
      ) {
        nextComponentStates.set(comp.id, {
          kind: 'observer',
          typeId: comp.typeId,
        });
      } else if (
        comp.typeId === 'ff_d' ||
        comp.typeId === 'ff_sr' ||
        comp.typeId === 'ff_jk' ||
        comp.typeId === 'ff_t'
      ) {
        const inNodes = comp.inputs.map((p) => p.nodes[0] ?? asNodeId(0));
        const clkNode = inNodes[1] ?? asNodeId(0);
        const qNode = comp.outputs[0]?.nodes[0] ?? asNodeId(0);
        const qBarNode = comp.outputs[1]?.nodes[0] ?? asNodeId(0);

        let storedQ: LogicLevel = 0;
        let prevClk: LogicLevel = 0;
        let outQCurrent: LogicLevel = 0;
        let outQBarCurrent: LogicLevel = 0;
        if (mode === 'preserveState' && sameType && prev.kind === 'flipflop') {
          storedQ = prev.storedQ;
          prevClk = prev.prevClk;
          outQCurrent = prev.outQCurrent;
          outQBarCurrent = prev.outQBarCurrent;
        }
        nextNodeStates[qNode] = outQCurrent;
        nextNodeStates[qBarNode] = outQBarCurrent;

        const ffState: Extract<EvalUnitState, { readonly kind: 'flipflop' }> = {
          kind: 'flipflop',
          typeId: comp.typeId,
          inNodes,
          clkNode,
          qNode,
          qBarNode,
          storedQ,
          prevClk,
          outQCurrent,
          outQBarCurrent,
        };
        nextComponentStates.set(comp.id, ffState);
        nextEvalUnits.push(ffState);
      } else if (comp.typeId === 'seq_latch_8') {
        const dNodes = comp.inputs.slice(0, 8).map((p) => p.nodes[0] ?? asNodeId(0));
        const enNode = comp.inputs[8]?.nodes[0] ?? asNodeId(0);
        const qNodes = comp.outputs.map((p) => p.nodes[0] ?? asNodeId(0));

        let storedValue = 0;
        let outCurrent = 0;
        if (mode === 'preserveState' && sameType && prev.kind === 'latch8') {
          storedValue = prev.storedValue;
          outCurrent = prev.outCurrent;
        }
        writeByte(nextNodeStates, qNodes, outCurrent);

        const latchState: Extract<EvalUnitState, { readonly kind: 'latch8' }> = {
          kind: 'latch8',
          typeId: 'seq_latch_8',
          dNodes,
          enNode,
          qNodes,
          storedValue,
          outCurrent,
        };
        nextComponentStates.set(comp.id, latchState);
        nextEvalUnits.push(latchState);
      } else if (comp.typeId === 'seq_counter_8') {
        const clkNode = comp.inputs[0]?.nodes[0] ?? asNodeId(0);
        const rstNode = comp.inputs[1]?.nodes[0] ?? asNodeId(0);
        const qNodes = comp.outputs.map((p) => p.nodes[0] ?? asNodeId(0));

        let count = 0;
        let prevClk: LogicLevel = 0;
        let outCurrent = 0;
        if (mode === 'preserveState' && sameType && prev.kind === 'counter8') {
          count = prev.count;
          prevClk = prev.prevClk;
          outCurrent = prev.outCurrent;
        }
        writeByte(nextNodeStates, qNodes, outCurrent);

        const ctrState: Extract<EvalUnitState, { readonly kind: 'counter8' }> = {
          kind: 'counter8',
          typeId: 'seq_counter_8',
          clkNode,
          rstNode,
          qNodes,
          count,
          prevClk,
          outCurrent,
        };
        nextComponentStates.set(comp.id, ctrState);
        nextEvalUnits.push(ctrState);
      } else if (comp.typeId === 'arith_adder_8') {
        const aNodes = comp.inputs.slice(0, 8).map((p) => p.nodes[0] ?? asNodeId(0));
        const bNodes = comp.inputs.slice(8, 16).map((p) => p.nodes[0] ?? asNodeId(0));
        const cinNode = comp.inputs[16]?.nodes[0] ?? asNodeId(0);
        const sumNodes = comp.outputs.slice(0, 8).map((p) => p.nodes[0] ?? asNodeId(0));
        const coutNode = comp.outputs[8]?.nodes[0] ?? asNodeId(0);

        let currentSum = 0;
        let currentCout: LogicLevel = 0;
        if (mode === 'preserveState' && sameType && prev.kind === 'adder8') {
          currentSum = prev.currentSum;
          currentCout = prev.currentCout;
        }
        writeByte(nextNodeStates, sumNodes, currentSum);
        nextNodeStates[coutNode] = currentCout;

        const adderState: Extract<EvalUnitState, { readonly kind: 'adder8' }> = {
          kind: 'adder8',
          typeId: 'arith_adder_8',
          aNodes,
          bNodes,
          cinNode,
          sumNodes,
          coutNode,
          currentSum,
          currentCout,
        };
        nextComponentStates.set(comp.id, adderState);
        nextEvalUnits.push(adderState);
      } else {
        const inNodes = comp.inputs.map((p) => p.nodes[0] ?? asNodeId(0));
        const outNode = comp.outputs[0]?.nodes[0] ?? asNodeId(0);
        const currentOutput: LogicLevel =
          mode === 'preserveState' && sameType && prev.kind === 'gate' ? prev.currentOutput : 0;
        nextNodeStates[outNode] = currentOutput;
        const gateState: Extract<EvalUnitState, { readonly kind: 'gate' }> = {
          kind: 'gate',
          typeId: comp.typeId,
          inNodes,
          outNode,
          currentOutput,
        };
        nextComponentStates.set(comp.id, gateState);
        nextEvalUnits.push(gateState);
      }
    }

    this.activeNetlist = netlist;
    this.nodeStates = nextNodeStates;
    this.componentStates = nextComponentStates;
    this.evalUnits = nextEvalUnits;
    this.clocks = nextClocks;
  }

  reset(heldButtons: readonly ComponentId[] = [], ringFenceWriteIdx = 0, fenceArenaGen = 0): void {
    if (this.activeNetlist === null) {
      this.currentTick = 0n;
      return;
    }
    this.applyValidatedNetlist(
      this.activeNetlist,
      'coldReset',
      heldButtons,
      ringFenceWriteIdx,
      fenceArenaGen,
    );
  }

  applyInputPoke(
    componentId: ComponentId,
    kind: InputKind,
    value: number,
    ringIdx = 0,
    arenaGen = 0,
  ): boolean {
    if (
      !Number.isSafeInteger(componentId) ||
      componentId < 1 ||
      componentId > MAX_SAFE_COMPONENT_ID
    ) {
      return false;
    }

    if (kind === INPUT_KIND_BUTTON_SET || kind === INPUT_KIND_SWITCH_SET) {
      if (value !== 0 && value !== 1) {
        return false;
      }
      const level = (value === 0 ? 0 : 1) as LogicLevel;
      if (kind === INPUT_KIND_BUTTON_SET) {
        this.physicalButtonState.set(componentId, { level, ringIdx, arenaGen });
      }
      const state = this.componentStates.get(componentId);
      if (state === undefined) {
        return false;
      }
      if (kind === INPUT_KIND_BUTTON_SET && state.kind === 'io_button') {
        state.currentOutput = level;
        this.nodeStates[state.outNode] = level;
        return true;
      }
      if (kind === INPUT_KIND_SWITCH_SET && state.kind === 'io_switch') {
        state.currentOutput = level;
        state.hasBeenActuated = true;
        this.nodeStates[state.outNode] = level;
        return true;
      }
      return false;
    }

    if (kind === INPUT_KIND_BYTE_SET) {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 255) {
        return false;
      }
      const state = this.componentStates.get(componentId);
      if (state === undefined || state.kind !== 'io_input_8') {
        return false;
      }
      const byte = value === 0 ? 0 : value;
      state.currentValue = byte;
      state.hasBeenActuated = true;
      writeByte(this.nodeStates, state.outNodes, byte);
      return true;
    }

    return false;
  }

  hasPendingGateChange(): boolean {
    for (const unit of this.evalUnits) {
      if (evaluateUnit(unit, this.nodeStates) !== null) {
        return true;
      }
    }
    return false;
  }

  stepSingleTick(): bigint {
    const pending: PendingEvalUpdate[] = [];
    for (const unit of this.evalUnits) {
      const update = evaluateUnit(unit, this.nodeStates);
      if (update !== null) {
        pending.push(update);
      }
    }

    this.currentTick += 1n;

    for (const clk of this.clocks) {
      clk.ticksUntilNextEdge -= 1n;
      if (clk.ticksUntilNextEdge === 0n) {
        clk.currentOutput = clk.currentOutput === 0 ? 1 : 0;
        clk.ticksUntilNextEdge = clk.halfPeriodTicks;
        this.nodeStates[clk.outNode] = clk.currentOutput;
      }
    }

    for (const update of pending) {
      switch (update.kind) {
        case 'gate':
          update.unit.currentOutput = update.nextOutput;
          this.nodeStates[update.unit.outNode] = update.nextOutput;
          break;
        case 'flipflop':
          update.unit.storedQ = update.nextQ;
          update.unit.prevClk = update.nextPrevClk;
          update.unit.outQCurrent = update.nextQ;
          update.unit.outQBarCurrent = update.nextQBar;
          this.nodeStates[update.unit.qNode] = update.nextQ;
          this.nodeStates[update.unit.qBarNode] = update.nextQBar;
          break;
        case 'latch8':
          update.unit.storedValue = update.nextValue;
          update.unit.outCurrent = update.nextValue;
          writeByte(this.nodeStates, update.unit.qNodes, update.nextValue);
          break;
        case 'counter8':
          update.unit.count = update.nextCount;
          update.unit.prevClk = update.nextPrevClk;
          update.unit.outCurrent = update.nextCount;
          writeByte(this.nodeStates, update.unit.qNodes, update.nextCount);
          break;
        case 'adder8':
          update.unit.currentSum = update.nextSum;
          update.unit.currentCout = update.nextCout;
          writeByte(this.nodeStates, update.unit.sumNodes, update.nextSum);
          this.nodeStates[update.unit.coutNode] = update.nextCout;
          break;
      }
    }

    return this.currentTick;
  }

  private minTicksUntilClockEdge(): bigint | null {
    if (this.clocks.length === 0) {
      return null;
    }
    let minTicks = this.clocks[0]?.ticksUntilNextEdge ?? 1n;
    for (let i = 1; i < this.clocks.length; i++) {
      const clk = this.clocks[i];
      if (clk !== undefined && clk.ticksUntilNextEdge < minTicks) {
        minTicks = clk.ticksUntilNextEdge;
      }
    }
    return minTicks;
  }

  advanceTicks(ticks: bigint): bigint {
    let remaining = ticks;
    while (remaining > 0n) {
      if (!this.hasPendingGateChange()) {
        const minEdge = this.minTicksUntilClockEdge();
        if (minEdge === null) {
          this.currentTick += remaining;
          remaining = 0n;
          break;
        }
        if (minEdge > 1n) {
          const jump = remaining < minEdge - 1n ? remaining : minEdge - 1n;
          for (const clk of this.clocks) {
            clk.ticksUntilNextEdge -= jump;
          }
          this.currentTick += jump;
          remaining -= jump;
          if (remaining === 0n) {
            break;
          }
        }
      }
      this.stepSingleTick();
      remaining -= 1n;
    }
    return this.currentTick;
  }

  stepClockEdge(maxActiveTicksBudget = 1_000_000): {
    readonly stepOutcome: StepOutcome;
    readonly ticksAdvanced: bigint;
  } {
    if (this.clocks.length === 0) {
      return { stepOutcome: 'no_clocks', ticksAdvanced: 0n };
    }

    const startTick = this.currentTick;
    let activeTicks = 0;

    while (true) {
      const minEdge = this.minTicksUntilClockEdge();
      if (minEdge === null) {
        return { stepOutcome: 'no_clocks', ticksAdvanced: 0n };
      }

      if (!this.hasPendingGateChange()) {
        if (minEdge > 1n) {
          const jump = minEdge - 1n;
          for (const clk of this.clocks) {
            clk.ticksUntilNextEdge -= jump;
          }
          this.currentTick += jump;
        }
        this.stepSingleTick();
        return {
          stepOutcome: 'clock_edge_reached',
          ticksAdvanced: this.currentTick - startTick,
        };
      }

      if (activeTicks >= maxActiveTicksBudget) {
        return {
          stepOutcome: 'budget_exhausted',
          ticksAdvanced: this.currentTick - startTick,
        };
      }

      this.stepSingleTick();
      activeTicks += 1;
      if (minEdge === 1n) {
        return {
          stepOutcome: 'clock_edge_reached',
          ticksAdvanced: this.currentTick - startTick,
        };
      }
    }
  }
}
