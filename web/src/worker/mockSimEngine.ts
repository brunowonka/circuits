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
  io_button: { inputs: 0, outputs: 1 },
  io_switch: { inputs: 0, outputs: 1 },
  io_clock: { inputs: 0, outputs: 1 },
  io_led: { inputs: 1, outputs: 0 },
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
    if (typeof rawPin !== 'object' || rawPin === null) {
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
      return {
        ok: false,
        error: validationFailure(
          `Component #${compId} references out-of-bounds NodeId ${String(rawNodeId)} (nodeCount=${nodeCount}).`,
          {
            kind: 'NodeOutOfBounds',
            message: `NodeId ${String(rawNodeId)} out of bounds [0..${nodeCount}).`,
            componentId: compId,
            ...(typeof rawNodeId === 'number' && Number.isInteger(rawNodeId)
              ? { nodeId: rawNodeId }
              : {}),
          },
        ),
      };
    }
    validatedPins.push({ bitWidth: 1, nodes: [asNodeId(rawNodeId)] });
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

  const nodeCount = obj.nodeCount;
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

    const rawParams =
      typeof compObj.params === 'object' && compObj.params !== null
        ? (compObj.params as Record<string, unknown>)
        : {};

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
        params: { defaultState },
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

type MockComponentState =
  | {
      readonly kind: 'gate';
      readonly typeId: GateTypeId;
      readonly inNodes: readonly NodeId[];
      readonly outNode: NodeId;
      currentOutput: LogicLevel;
    }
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
      readonly kind: 'io_led';
      readonly typeId: 'io_led';
      readonly inNode: NodeId;
    };

interface PhysicalButtonRecord {
  readonly level: LogicLevel;
  readonly ringIdx: number;
  readonly arenaGen: number;
}

function evalGate(
  typeId: GateTypeId,
  nodeStates: Uint8Array,
  inNodes: readonly NodeId[],
): LogicLevel {
  const a = ((nodeStates[inNodes[0] ?? 0] ?? 0) & 1) as LogicLevel;
  if (typeId === 'gate_not') {
    return a === 0 ? 1 : 0;
  }
  const b = ((nodeStates[inNodes[1] ?? 0] ?? 0) & 1) as LogicLevel;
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

export class MockSimEngine {
  private activeNetlist: FlattenedNetlist | null = null;
  private nodeStates = new Uint8Array(0);
  private componentStates = new Map<ComponentId, MockComponentState>();
  private gates: Extract<MockComponentState, { readonly kind: 'gate' }>[] = [];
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
    const nextGates: Extract<MockComponentState, { readonly kind: 'gate' }>[] = [];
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
        let currentOutput: LogicLevel = 0;
        let ticksUntilNextEdge = newHalf;

        if (mode === 'preserveState' && sameType && prev.kind === 'io_clock') {
          currentOutput = prev.currentOutput;
          if (newHalf === prev.halfPeriodTicks) {
            ticksUntilNextEdge = prev.ticksUntilNextEdge;
          } else {
            const minVal = prev.ticksUntilNextEdge < newHalf ? prev.ticksUntilNextEdge : newHalf;
            ticksUntilNextEdge = minVal >= 1n ? minVal : 1n;
          }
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
      } else if (comp.typeId === 'io_led') {
        const inNode = comp.inputs[0]?.nodes[0] ?? asNodeId(0);
        nextComponentStates.set(comp.id, {
          kind: 'io_led',
          typeId: 'io_led',
          inNode,
        });
      } else {
        const inNodes = comp.inputs.map((p) => p.nodes[0] ?? asNodeId(0));
        const outNode = comp.outputs[0]?.nodes[0] ?? asNodeId(0);
        const currentOutput: LogicLevel =
          mode === 'preserveState' && sameType && prev.kind === 'gate' ? prev.currentOutput : 0;
        nextNodeStates[outNode] = currentOutput;
        const gateState: Extract<MockComponentState, { readonly kind: 'gate' }> = {
          kind: 'gate',
          typeId: comp.typeId,
          inNodes,
          outNode,
          currentOutput,
        };
        nextComponentStates.set(comp.id, gateState);
        nextGates.push(gateState);
      }
    }

    this.activeNetlist = netlist;
    this.nodeStates = nextNodeStates;
    this.componentStates = nextComponentStates;
    this.gates = nextGates;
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
    level: LogicLevel,
    ringIdx = 0,
    arenaGen = 0,
  ): boolean {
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

  hasPendingGateChange(): boolean {
    for (const gate of this.gates) {
      if (evalGate(gate.typeId, this.nodeStates, gate.inNodes) !== gate.currentOutput) {
        return true;
      }
    }
    return false;
  }

  stepSingleTick(): bigint {
    const nextOutputs: LogicLevel[] = new Array<LogicLevel>(this.gates.length);
    for (let i = 0; i < this.gates.length; i++) {
      const gate = this.gates[i];
      if (gate === undefined) continue;
      nextOutputs[i] = evalGate(gate.typeId, this.nodeStates, gate.inNodes);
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

    for (let i = 0; i < this.gates.length; i++) {
      const gate = this.gates[i];
      const nextOut = nextOutputs[i];
      if (gate === undefined || nextOut === undefined) continue;
      gate.currentOutput = nextOut;
      this.nodeStates[gate.outNode] = nextOut;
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
