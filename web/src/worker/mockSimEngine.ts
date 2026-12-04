import {
  type BuiltinComponentTypeId,
  type ComponentId,
  type FlattenedNetlist,
  type LogicLevel,
  MAX_SAFE_COMPONENT_ID,
  type MemRw64kParams,
  type MemoryChunkDto,
  type NetlistComponent,
  type NetlistPinBinding,
  type NodeId,
  asComponentId,
  asNodeId,
  decodeMemoryChunks,
  isLogicLevel,
  validateMemoryChunks,
} from '../core';
import { VRAM_PIXEL_FORMAT_R8_UNORM, type VramPixelFormat } from './arena';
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
  gate_and_4: { inputs: 4, outputs: 1 },
  gate_and_8: { inputs: 8, outputs: 1 },
  gate_nor_4: { inputs: 4, outputs: 1 },
  gate_nor_8: { inputs: 8, outputs: 1 },
  gate_xnor: { inputs: 2, outputs: 1 },
  mux_2to1_1: { inputs: 3, outputs: 1 },
  mux_2to1_4: { inputs: 9, outputs: 4 },
  mux_2to1_8: { inputs: 17, outputs: 8 },
  mux_4to1_1: { inputs: 6, outputs: 1 },
  mux_4to1_4: { inputs: 18, outputs: 4 },
  ff_d: { inputs: 2, outputs: 2 },
  ff_sr: { inputs: 3, outputs: 2 },
  ff_jk: { inputs: 3, outputs: 2 },
  ff_t: { inputs: 2, outputs: 2 },
  seq_latch_8: { inputs: 9, outputs: 8 },
  seq_counter_8: { inputs: 2, outputs: 8 },
  seq_roll_latch_8: { inputs: 14, outputs: 9 },
  arith_adder_8: { inputs: 17, outputs: 9 },
  arith_alu_8: { inputs: 19, outputs: 12 },
  mem_rw_64k: { inputs: 26, outputs: 8 },
  io_button: { inputs: 0, outputs: 1 },
  io_switch: { inputs: 0, outputs: 1 },
  io_clock: { inputs: 0, outputs: 1 },
  io_input_8: { inputs: 0, outputs: 8 },
  io_led: { inputs: 1, outputs: 0 },
  io_7seg: { inputs: 8, outputs: 0 },
  io_color_led: { inputs: 8, outputs: 0 },
  io_scope_8: { inputs: 8, outputs: 0 },
  io_ascii_display: { inputs: 10, outputs: 0 },
  io_dot_matrix_16: { inputs: 11, outputs: 0 },
  seq_reg_8: { inputs: 11, outputs: 8 },
  seq_reg_4: { inputs: 7, outputs: 4 },
  seq_pc_8: { inputs: 12, outputs: 9 },
  seq_regfile_4x8: { inputs: 17, outputs: 16 },
  seq_ring_4: { inputs: 3, outputs: 4 },
  dec_2to4: { inputs: 3, outputs: 4 },
  dec_3to8: { inputs: 4, outputs: 8 },
  mux_4to1_8: { inputs: 34, outputs: 8 },
  mux_8to1_1: { inputs: 11, outputs: 1 },
  io_ascii_input: { inputs: 0, outputs: 8 },
  io_const_1: { inputs: 0, outputs: 1 },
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
    } else if (typeId === 'io_input_8' || typeId === 'io_ascii_input') {
      if (hasParamsProp && !isPlainParams) {
        return validationFailure(`${typeId} #${compId} params must be an object.`, {
          kind: 'InvalidParam',
          message: `${typeId}.params must be an object.`,
          componentId: compId,
        });
      }
      let validatedValue: number | undefined;
      if (Object.hasOwn(rawParams, 'value') && rawParams.value !== undefined) {
        const rawVal = rawParams.value;
        if (typeof rawVal !== 'number' || !Number.isInteger(rawVal) || rawVal < 0 || rawVal > 255) {
          return validationFailure(`${typeId} #${compId} requires integer value in 0..=255.`, {
            kind: 'InvalidParam',
            message: `${typeId}.params.value must be an integer in 0..=255.`,
            componentId: compId,
          });
        }
        validatedValue = rawVal === 0 ? 0 : rawVal;
      }
      validatedComponents.push({
        id: compId,
        typeId,
        inputs: inRes.pins,
        outputs: outRes.pins,
        params: validatedValue === undefined ? {} : { value: validatedValue },
      });
    } else if (typeId === 'mem_rw_64k') {
      if (hasParamsProp && !isPlainParams) {
        return validationFailure(`mem_rw_64k #${compId} params must be an object.`, {
          kind: 'InvalidParam',
          message: 'mem_rw_64k.params must be an object.',
          componentId: compId,
        });
      }
      let validatedReadOnly: boolean | undefined;
      if (Object.hasOwn(rawParams, 'readOnly') && rawParams.readOnly !== undefined) {
        if (typeof rawParams.readOnly !== 'boolean') {
          return validationFailure(`mem_rw_64k #${compId} readOnly must be a boolean.`, {
            kind: 'InvalidParam',
            message: 'mem_rw_64k.params.readOnly must be a boolean.',
            componentId: compId,
          });
        }
        validatedReadOnly = rawParams.readOnly;
      }
      let validatedChunks: readonly MemoryChunkDto[] | undefined;
      if (Object.hasOwn(rawParams, 'initialChunks') && rawParams.initialChunks !== undefined) {
        try {
          const checked = validateMemoryChunks(rawParams.initialChunks);
          validatedChunks = checked.map((chunk) => ({
            offset: chunk.offset,
            dataB64: chunk.dataB64,
          }));
        } catch (err) {
          const reason = err instanceof Error ? err.message : 'Invalid initialChunks.';
          return validationFailure(`mem_rw_64k #${compId} invalid initialChunks: ${reason}`, {
            kind: 'InvalidParam',
            message: reason,
            componentId: compId,
          });
        }
      }
      const memParams: MemRw64kParams = {
        ...(validatedReadOnly !== undefined ? { readOnly: validatedReadOnly } : {}),
        ...(validatedChunks !== undefined ? { initialChunks: validatedChunks } : {}),
      };
      validatedComponents.push({
        id: compId,
        typeId: 'mem_rw_64k',
        inputs: inRes.pins,
        outputs: outRes.pins,
        params: memParams,
      });
    } else {
      switch (typeId) {
        case 'gate_not':
        case 'gate_and':
        case 'gate_nand':
        case 'gate_or':
        case 'gate_nor':
        case 'gate_xor':
        case 'gate_and_4':
        case 'gate_and_8':
        case 'gate_nor_4':
        case 'gate_nor_8':
        case 'gate_xnor':
        case 'mux_2to1_1':
        case 'mux_2to1_4':
        case 'mux_2to1_8':
        case 'mux_4to1_1':
        case 'mux_4to1_4':
          validatedComponents.push({
            id: compId,
            typeId,
            inputs: inRes.pins,
            outputs: outRes.pins,
            params: {},
          });
          break;
        case 'ff_d':
        case 'ff_sr':
        case 'ff_jk':
        case 'ff_t':
        case 'seq_latch_8':
        case 'seq_counter_8':
        case 'seq_roll_latch_8':
        case 'arith_adder_8':
        case 'arith_alu_8':
        case 'io_button':
        case 'io_led':
        case 'io_7seg':
        case 'io_color_led':
        case 'io_scope_8':
        case 'io_ascii_display':
        case 'io_dot_matrix_16':
          validatedComponents.push({
            id: compId,
            typeId,
            inputs: inRes.pins,
            outputs: outRes.pins,
            params: {},
          });
          break;
        case 'seq_reg_8':
        case 'seq_reg_4':
        case 'seq_pc_8':
        case 'seq_regfile_4x8':
        case 'seq_ring_4':
        case 'dec_2to4':
        case 'dec_3to8':
        case 'mux_4to1_8':
        case 'mux_8to1_1':
        case 'io_const_1':
          validatedComponents.push({
            id: compId,
            typeId,
            inputs: inRes.pins,
            outputs: outRes.pins,
            params: {},
          });
          break;
        default: {
          const _exhaustive: never = typeId;
          throw new Error(`Unhandled built-in component type: ${String(_exhaustive)}`);
        }
      }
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

export interface MockVramRegionInfo {
  readonly componentId: ComponentId;
  readonly width: number;
  readonly height: number;
  readonly pixelFormat: VramPixelFormat;
  readonly strideBytes: number;
  readonly byteLength: number;
}

export type MemorySliceResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: 'INVALID_COMMAND_ARGS'; readonly message: string };

type GateTypeId =
  | 'gate_not'
  | 'gate_and'
  | 'gate_nand'
  | 'gate_or'
  | 'gate_nor'
  | 'gate_xor'
  | 'gate_and_4'
  | 'gate_and_8'
  | 'gate_nor_4'
  | 'gate_nor_8'
  | 'gate_xnor';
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
      readonly kind: 'mux2to1_1';
      readonly typeId: 'mux_2to1_1';
      readonly aNode: NodeId;
      readonly bNode: NodeId;
      readonly selNode: NodeId;
      readonly outNode: NodeId;
      currentOutput: LogicLevel;
    }
  | {
      readonly kind: 'mux2to1_4';
      readonly typeId: 'mux_2to1_4';
      readonly aNodes: readonly NodeId[];
      readonly bNodes: readonly NodeId[];
      readonly selNode: NodeId;
      readonly outNodes: readonly NodeId[];
      currentOutput: number;
    }
  | {
      readonly kind: 'mux2to1_8';
      readonly typeId: 'mux_2to1_8';
      readonly aNodes: readonly NodeId[];
      readonly bNodes: readonly NodeId[];
      readonly selNode: NodeId;
      readonly outNodes: readonly NodeId[];
      currentOutput: number;
    }
  | {
      readonly kind: 'mux4to1_1';
      readonly typeId: 'mux_4to1_1';
      readonly aNode: NodeId;
      readonly bNode: NodeId;
      readonly cNode: NodeId;
      readonly dNode: NodeId;
      readonly sel0Node: NodeId;
      readonly sel1Node: NodeId;
      readonly outNode: NodeId;
      currentOutput: LogicLevel;
    }
  | {
      readonly kind: 'mux4to1_4';
      readonly typeId: 'mux_4to1_4';
      readonly aNodes: readonly NodeId[];
      readonly bNodes: readonly NodeId[];
      readonly cNodes: readonly NodeId[];
      readonly dNodes: readonly NodeId[];
      readonly sel0Node: NodeId;
      readonly sel1Node: NodeId;
      readonly outNodes: readonly NodeId[];
      currentOutput: number;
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
      readonly kind: 'rollLatch8';
      readonly typeId: 'seq_roll_latch_8';
      readonly dNodes: readonly NodeId[];
      readonly loadNode: NodeId;
      readonly dirNode: NodeId;
      readonly cinNode: NodeId;
      readonly thruCNode: NodeId;
      readonly clkNode: NodeId;
      readonly rstNode: NodeId;
      readonly qNodes: readonly NodeId[];
      readonly coutNode: NodeId;
      storedValue: number;
      storedCout: LogicLevel;
      prevClk: LogicLevel;
      outCurrent: number;
      outCoutCurrent: LogicLevel;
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
    }
  | {
      readonly kind: 'alu8';
      readonly typeId: 'arith_alu_8';
      readonly aNodes: readonly NodeId[];
      readonly bNodes: readonly NodeId[];
      readonly opNodes: readonly NodeId[];
      readonly outNodes: readonly NodeId[];
      readonly zeroNode: NodeId;
      readonly carryNode: NodeId;
      readonly negNode: NodeId;
      readonly ovfNode: NodeId;
      currentOut: number;
      currentZero: LogicLevel;
      currentCarry: LogicLevel;
      currentNeg: LogicLevel;
      currentOvf: LogicLevel;
    }
  | {
      readonly kind: 'memRw64k';
      readonly typeId: 'mem_rw_64k';
      readonly addrNodes: readonly NodeId[];
      readonly dinNodes: readonly NodeId[];
      readonly rwNode: NodeId;
      readonly clkNode: NodeId;
      readonly doutNodes: readonly NodeId[];
      readonly readOnly: boolean;
      readonly mem: Uint8Array;
      prevClk: LogicLevel;
      doutCurrent: number;
    }
  | {
      readonly kind: 'asciiDisplay';
      readonly typeId: 'io_ascii_display';
      readonly componentId: ComponentId;
      readonly dNodes: readonly NodeId[];
      readonly clkNode: NodeId;
      readonly rstNode: NodeId;
      readonly buf: Uint8Array;
      prevClk: LogicLevel;
      dirty: boolean;
    }
  | {
      readonly kind: 'dotMatrix16';
      readonly typeId: 'io_dot_matrix_16';
      readonly componentId: ComponentId;
      readonly aNodes: readonly NodeId[];
      readonly valNode: NodeId;
      readonly clkNode: NodeId;
      readonly rstNode: NodeId;
      readonly pixels: Uint8Array;
      prevClk: LogicLevel;
      dirty: boolean;
    }
  | {
      readonly kind: 'dec2to4';
      readonly typeId: 'dec_2to4';
      readonly sel0Node: NodeId;
      readonly sel1Node: NodeId;
      readonly enNode: NodeId;
      readonly yNodes: readonly NodeId[];
      outCurrent: number;
    }
  | {
      readonly kind: 'dec3to8';
      readonly typeId: 'dec_3to8';
      readonly selNodes: readonly NodeId[];
      readonly enNode: NodeId;
      readonly yNodes: readonly NodeId[];
      outCurrent: number;
    }
  | {
      readonly kind: 'mux4to1_8';
      readonly typeId: 'mux_4to1_8';
      readonly aNodes: readonly NodeId[];
      readonly bNodes: readonly NodeId[];
      readonly cNodes: readonly NodeId[];
      readonly dNodes: readonly NodeId[];
      readonly sel0Node: NodeId;
      readonly sel1Node: NodeId;
      readonly outNodes: readonly NodeId[];
      currentOutput: number;
    }
  | {
      readonly kind: 'mux8to1_1';
      readonly typeId: 'mux_8to1_1';
      readonly inNodes: readonly NodeId[];
      readonly selNodes: readonly NodeId[];
      readonly outNode: NodeId;
      currentOutput: LogicLevel;
    }
  | {
      readonly kind: 'seqReg8';
      readonly typeId: 'seq_reg_8';
      readonly dNodes: readonly NodeId[];
      readonly weNode: NodeId;
      readonly clkNode: NodeId;
      readonly rstNode: NodeId;
      readonly qNodes: readonly NodeId[];
      storedValue: number;
      prevClk: LogicLevel;
      outCurrent: number;
    }
  | {
      readonly kind: 'seqReg4';
      readonly typeId: 'seq_reg_4';
      readonly dNodes: readonly NodeId[];
      readonly weNode: NodeId;
      readonly clkNode: NodeId;
      readonly rstNode: NodeId;
      readonly qNodes: readonly NodeId[];
      storedValue: number;
      prevClk: LogicLevel;
      outCurrent: number;
    }
  | {
      readonly kind: 'seqPc8';
      readonly typeId: 'seq_pc_8';
      readonly dNodes: readonly NodeId[];
      readonly loadNode: NodeId;
      readonly incNode: NodeId;
      readonly clkNode: NodeId;
      readonly rstNode: NodeId;
      readonly qNodes: readonly NodeId[];
      readonly coutNode: NodeId;
      count: number;
      prevClk: LogicLevel;
      outCurrent: number;
      coutCurrent: LogicLevel;
    }
  | {
      readonly kind: 'seqRegfile4x8';
      readonly typeId: 'seq_regfile_4x8';
      readonly dinNodes: readonly NodeId[];
      readonly waNodes: readonly NodeId[];
      readonly weNode: NodeId;
      readonly raNodes: readonly NodeId[];
      readonly rbNodes: readonly NodeId[];
      readonly clkNode: NodeId;
      readonly rstNode: NodeId;
      readonly qaNodes: readonly NodeId[];
      readonly qbNodes: readonly NodeId[];
      regs: [number, number, number, number];
      prevClk: LogicLevel;
      qaCurrent: number;
      qbCurrent: number;
    }
  | {
      readonly kind: 'seqRing4';
      readonly typeId: 'seq_ring_4';
      readonly clkNode: NodeId;
      readonly haltNode: NodeId;
      readonly rstNode: NodeId;
      readonly tNodes: readonly NodeId[];
      step: number;
      prevClk: LogicLevel;
      outCurrent: number;
    }
  | {
      readonly kind: 'constOne';
      readonly typeId: 'io_const_1';
      readonly outNode: NodeId;
      currentOutput: LogicLevel;
    };

type MockVramRegionState = Extract<
  EvalUnitState,
  { readonly kind: 'asciiDisplay' | 'dotMatrix16' }
>;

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
      readonly typeId: 'io_input_8' | 'io_ascii_input';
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
      readonly kind: 'muxBit';
      readonly unit: Extract<
        EvalUnitState,
        { readonly kind: 'mux2to1_1' | 'mux4to1_1' | 'mux8to1_1' }
      >;
      readonly nextOutput: LogicLevel;
    }
  | {
      readonly kind: 'muxBus';
      readonly unit: Extract<
        EvalUnitState,
        { readonly kind: 'mux2to1_4' | 'mux2to1_8' | 'mux4to1_4' | 'mux4to1_8' }
      >;
      readonly nextOutput: number;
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
      readonly kind: 'rollLatch8';
      readonly unit: Extract<EvalUnitState, { readonly kind: 'rollLatch8' }>;
      readonly nextVal: number;
      readonly nextCout: LogicLevel;
      readonly nextPrevClk: LogicLevel;
    }
  | {
      readonly kind: 'adder8';
      readonly unit: Extract<EvalUnitState, { readonly kind: 'adder8' }>;
      readonly nextSum: number;
      readonly nextCout: LogicLevel;
    }
  | {
      readonly kind: 'alu8';
      readonly unit: Extract<EvalUnitState, { readonly kind: 'alu8' }>;
      readonly nextOut: number;
      readonly nextZero: LogicLevel;
      readonly nextCarry: LogicLevel;
      readonly nextNeg: LogicLevel;
      readonly nextOvf: LogicLevel;
    }
  | {
      readonly kind: 'memRw64k';
      readonly unit: Extract<EvalUnitState, { readonly kind: 'memRw64k' }>;
      readonly nextDout: number;
      readonly nextPrevClk: LogicLevel;
      readonly write: readonly [number, number] | null;
    }
  | {
      readonly kind: 'asciiDisplay';
      readonly unit: Extract<EvalUnitState, { readonly kind: 'asciiDisplay' }>;
      readonly action: 'none' | 'clear' | 'push';
      readonly pushByte: number;
      readonly nextPrevClk: LogicLevel;
    }
  | {
      readonly kind: 'dotMatrix16';
      readonly unit: Extract<EvalUnitState, { readonly kind: 'dotMatrix16' }>;
      readonly action: 'none' | 'clear' | 'setPixel';
      readonly addr: number;
      readonly val: number;
      readonly nextPrevClk: LogicLevel;
    }
  | {
      readonly kind: 'dec2to4';
      readonly unit: Extract<EvalUnitState, { readonly kind: 'dec2to4' }>;
      readonly nextOut: number;
    }
  | {
      readonly kind: 'dec3to8';
      readonly unit: Extract<EvalUnitState, { readonly kind: 'dec3to8' }>;
      readonly nextOut: number;
    }
  | {
      readonly kind: 'seqReg8';
      readonly unit: Extract<EvalUnitState, { readonly kind: 'seqReg8' }>;
      readonly nextVal: number;
      readonly nextPrevClk: LogicLevel;
    }
  | {
      readonly kind: 'seqReg4';
      readonly unit: Extract<EvalUnitState, { readonly kind: 'seqReg4' }>;
      readonly nextVal: number;
      readonly nextPrevClk: LogicLevel;
    }
  | {
      readonly kind: 'seqPc8';
      readonly unit: Extract<EvalUnitState, { readonly kind: 'seqPc8' }>;
      readonly nextCount: number;
      readonly nextCout: LogicLevel;
      readonly nextPrevClk: LogicLevel;
    }
  | {
      readonly kind: 'seqRegfile4x8';
      readonly unit: Extract<EvalUnitState, { readonly kind: 'seqRegfile4x8' }>;
      readonly nextRegs: [number, number, number, number];
      readonly nextQa: number;
      readonly nextQb: number;
      readonly nextPrevClk: LogicLevel;
    }
  | {
      readonly kind: 'seqRing4';
      readonly unit: Extract<EvalUnitState, { readonly kind: 'seqRing4' }>;
      readonly nextStep: number;
      readonly nextOut: number;
      readonly nextPrevClk: LogicLevel;
    }
  | {
      readonly kind: 'constOne';
      readonly unit: Extract<EvalUnitState, { readonly kind: 'constOne' }>;
      readonly nextOutput: LogicLevel;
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

function readU16(nodeStates: Uint8Array, nodes: readonly NodeId[]): number {
  let acc = 0;
  for (let i = 0; i < 16; i++) {
    const node = nodes[i];
    if (node !== undefined && ((nodeStates[node] ?? 0) & 1) === 1) {
      acc |= 1 << i;
    }
  }
  return acc;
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
  if (typeId === 'gate_and_4' || typeId === 'gate_and_8') {
    for (const node of inNodes) {
      if (readBit(nodeStates, node) === 0) {
        return 0;
      }
    }
    return 1;
  }
  if (typeId === 'gate_nor_4' || typeId === 'gate_nor_8') {
    for (const node of inNodes) {
      if (readBit(nodeStates, node) === 1) {
        return 0;
      }
    }
    return 1;
  }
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
    case 'gate_xnor':
      return a === b ? 1 : 0;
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
    case 'mux2to1_1': {
      const nextOutput =
        readBit(nodeStates, unit.selNode) === 0
          ? readBit(nodeStates, unit.aNode)
          : readBit(nodeStates, unit.bNode);
      if (nextOutput !== unit.currentOutput) {
        return { kind: 'muxBit', unit, nextOutput };
      }
      return null;
    }
    case 'mux2to1_4':
    case 'mux2to1_8': {
      const nextOutput =
        readBit(nodeStates, unit.selNode) === 0
          ? readByte(nodeStates, unit.aNodes)
          : readByte(nodeStates, unit.bNodes);
      if (nextOutput !== unit.currentOutput) {
        return { kind: 'muxBus', unit, nextOutput };
      }
      return null;
    }
    case 'mux4to1_1': {
      const s = (readBit(nodeStates, unit.sel1Node) << 1) | readBit(nodeStates, unit.sel0Node);
      const selected =
        s === 0 ? unit.aNode : s === 1 ? unit.bNode : s === 2 ? unit.cNode : unit.dNode;
      const nextOutput = readBit(nodeStates, selected);
      if (nextOutput !== unit.currentOutput) {
        return { kind: 'muxBit', unit, nextOutput };
      }
      return null;
    }
    case 'mux4to1_4': {
      const s = (readBit(nodeStates, unit.sel1Node) << 1) | readBit(nodeStates, unit.sel0Node);
      const selected =
        s === 0 ? unit.aNodes : s === 1 ? unit.bNodes : s === 2 ? unit.cNodes : unit.dNodes;
      const nextOutput = readByte(nodeStates, selected);
      if (nextOutput !== unit.currentOutput) {
        return { kind: 'muxBus', unit, nextOutput };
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
    case 'rollLatch8': {
      const currClk = readBit(nodeStates, unit.clkNode);
      const rst = readBit(nodeStates, unit.rstNode);
      let nextVal = unit.storedValue;
      let nextCout: LogicLevel = unit.storedCout;
      if (rst === 1) {
        nextVal = 0;
        nextCout = 0;
      } else if (unit.prevClk === 0 && currClk === 1) {
        if (readBit(nodeStates, unit.loadNode) === 1) {
          nextVal = readByte(nodeStates, unit.dNodes);
          nextCout = 0;
        } else {
          const thruC = readBit(nodeStates, unit.thruCNode) === 1;
          const cin = readBit(nodeStates, unit.cinNode);
          if (readBit(nodeStates, unit.dirNode) === 0) {
            const msb = (unit.storedValue >>> 7) & 1;
            const bitIn = thruC ? cin : msb;
            nextVal = ((unit.storedValue << 1) | bitIn) & 0xff;
            nextCout = msb === 1 ? 1 : 0;
          } else {
            const lsb = unit.storedValue & 1;
            const bitIn = thruC ? cin : lsb;
            nextVal = (unit.storedValue >>> 1) | ((bitIn & 1) << 7);
            nextCout = lsb === 1 ? 1 : 0;
          }
        }
      }
      if (
        nextVal !== unit.outCurrent ||
        nextCout !== unit.outCoutCurrent ||
        nextVal !== unit.storedValue ||
        nextCout !== unit.storedCout ||
        currClk !== unit.prevClk
      ) {
        return { kind: 'rollLatch8', unit, nextVal, nextCout, nextPrevClk: currClk };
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
    case 'alu8': {
      const a = readByte(nodeStates, unit.aNodes);
      const b = readByte(nodeStates, unit.bNodes);
      const op =
        readBit(nodeStates, unit.opNodes[0] ?? asNodeId(0)) |
        (readBit(nodeStates, unit.opNodes[1] ?? asNodeId(0)) << 1) |
        (readBit(nodeStates, unit.opNodes[2] ?? asNodeId(0)) << 2);

      let nextOut = 0;
      let carryFlag = false;
      let ovfFlag = false;

      switch (op) {
        case 0: {
          const sum = a + b;
          nextOut = sum & 0xff;
          carryFlag = sum > 0xff;
          ovfFlag = (~(a ^ b) & (a ^ nextOut) & 0x80) !== 0;
          break;
        }
        case 1: {
          nextOut = (a - b) & 0xff;
          carryFlag = a < b;
          ovfFlag = ((a ^ b) & (a ^ nextOut) & 0x80) !== 0;
          break;
        }
        case 2:
          nextOut = ((a << 1) | (a >>> 7)) & 0xff;
          carryFlag = (a & 0x80) !== 0;
          break;
        case 3:
          nextOut = ((a >>> 1) | ((a & 1) << 7)) & 0xff;
          carryFlag = (a & 1) !== 0;
          break;
        case 4:
          nextOut = a & b;
          break;
        case 5:
          nextOut = a | b;
          break;
        case 6:
          nextOut = a ^ b;
          break;
        default:
          nextOut = (~a + 1) & 0xff;
          carryFlag = a !== 0;
          ovfFlag = a === 0x80;
          break;
      }

      const nextZero: LogicLevel = nextOut === 0 ? 1 : 0;
      const nextCarry: LogicLevel = carryFlag ? 1 : 0;
      const nextNeg: LogicLevel = (nextOut & 0x80) !== 0 ? 1 : 0;
      const nextOvf: LogicLevel = ovfFlag ? 1 : 0;

      if (
        nextOut !== unit.currentOut ||
        nextZero !== unit.currentZero ||
        nextCarry !== unit.currentCarry ||
        nextNeg !== unit.currentNeg ||
        nextOvf !== unit.currentOvf
      ) {
        return {
          kind: 'alu8',
          unit,
          nextOut,
          nextZero,
          nextCarry,
          nextNeg,
          nextOvf,
        };
      }
      return null;
    }
    case 'memRw64k': {
      const currClk = readBit(nodeStates, unit.clkNode);
      const addr = readU16(nodeStates, unit.addrNodes);
      const rising = unit.prevClk === 0 && currClk === 1;
      const write =
        rising && !unit.readOnly && readBit(nodeStates, unit.rwNode) === 1
          ? ([addr, readByte(nodeStates, unit.dinNodes)] as const)
          : null;
      const nextDout = write !== null ? write[1] : (unit.mem[addr] ?? 0);
      if (nextDout !== unit.doutCurrent || currClk !== unit.prevClk || write !== null) {
        return {
          kind: 'memRw64k',
          unit,
          nextDout,
          nextPrevClk: currClk,
          write,
        };
      }
      return null;
    }
    case 'asciiDisplay': {
      const currClk = readBit(nodeStates, unit.clkNode);
      const rst = readBit(nodeStates, unit.rstNode);
      if (rst === 1) {
        const needsClear = unit.buf.some((b) => b !== 0x20);
        if (needsClear || currClk !== unit.prevClk) {
          return {
            kind: 'asciiDisplay',
            unit,
            action: needsClear ? 'clear' : 'none',
            pushByte: 0,
            nextPrevClk: currClk,
          };
        }
        return null;
      }
      if (unit.prevClk === 0 && currClk === 1) {
        const byte = readByte(nodeStates, unit.dNodes);
        if (byte === 0x00) {
          return { kind: 'asciiDisplay', unit, action: 'none', pushByte: 0, nextPrevClk: currClk };
        }
        if (byte === 0xff) {
          const needsClear = unit.buf.some((b) => b !== 0x20);
          return {
            kind: 'asciiDisplay',
            unit,
            action: needsClear ? 'clear' : 'none',
            pushByte: 0,
            nextPrevClk: currClk,
          };
        }
        const ch = byte >= 0x20 && byte <= 0x7e ? byte : 0x3f;
        return { kind: 'asciiDisplay', unit, action: 'push', pushByte: ch, nextPrevClk: currClk };
      }
      if (currClk !== unit.prevClk) {
        return { kind: 'asciiDisplay', unit, action: 'none', pushByte: 0, nextPrevClk: currClk };
      }
      return null;
    }
    case 'dotMatrix16': {
      const currClk = readBit(nodeStates, unit.clkNode);
      const rst = readBit(nodeStates, unit.rstNode);
      if (rst === 1) {
        const needsClear = unit.pixels.some((p) => p !== 0);
        if (needsClear || currClk !== unit.prevClk) {
          return {
            kind: 'dotMatrix16',
            unit,
            action: needsClear ? 'clear' : 'none',
            addr: 0,
            val: 0,
            nextPrevClk: currClk,
          };
        }
        return null;
      }
      if (unit.prevClk === 0 && currClk === 1) {
        const addr = readByte(nodeStates, unit.aNodes);
        const val = readBit(nodeStates, unit.valNode) === 1 ? 0xff : 0x00;
        return {
          kind: 'dotMatrix16',
          unit,
          action: 'setPixel',
          addr,
          val,
          nextPrevClk: currClk,
        };
      }
      if (currClk !== unit.prevClk) {
        return {
          kind: 'dotMatrix16',
          unit,
          action: 'none',
          addr: 0,
          val: 0,
          nextPrevClk: currClk,
        };
      }
      return null;
    }
    case 'dec2to4': {
      const en = readBit(nodeStates, unit.enNode);
      const nextOut =
        en === 1
          ? 1 << ((readBit(nodeStates, unit.sel1Node) << 1) | readBit(nodeStates, unit.sel0Node))
          : 0;
      if (nextOut !== unit.outCurrent) {
        return { kind: 'dec2to4', unit, nextOut };
      }
      return null;
    }
    case 'dec3to8': {
      const en = readBit(nodeStates, unit.enNode);
      const s =
        readBit(nodeStates, unit.selNodes[0] ?? asNodeId(0)) |
        (readBit(nodeStates, unit.selNodes[1] ?? asNodeId(0)) << 1) |
        (readBit(nodeStates, unit.selNodes[2] ?? asNodeId(0)) << 2);
      const nextOut = en === 1 ? 1 << s : 0;
      if (nextOut !== unit.outCurrent) {
        return { kind: 'dec3to8', unit, nextOut };
      }
      return null;
    }
    case 'mux4to1_8': {
      const s = (readBit(nodeStates, unit.sel1Node) << 1) | readBit(nodeStates, unit.sel0Node);
      const selected =
        s === 0 ? unit.aNodes : s === 1 ? unit.bNodes : s === 2 ? unit.cNodes : unit.dNodes;
      const nextOutput = readByte(nodeStates, selected);
      if (nextOutput !== unit.currentOutput) {
        return { kind: 'muxBus', unit, nextOutput };
      }
      return null;
    }
    case 'mux8to1_1': {
      const s =
        readBit(nodeStates, unit.selNodes[0] ?? asNodeId(0)) |
        (readBit(nodeStates, unit.selNodes[1] ?? asNodeId(0)) << 1) |
        (readBit(nodeStates, unit.selNodes[2] ?? asNodeId(0)) << 2);
      const nextOutput = readBit(nodeStates, unit.inNodes[s] ?? asNodeId(0));
      if (nextOutput !== unit.currentOutput) {
        return { kind: 'muxBit', unit, nextOutput };
      }
      return null;
    }
    case 'seqReg8': {
      const currClk = readBit(nodeStates, unit.clkNode);
      const rst = readBit(nodeStates, unit.rstNode);
      let nextVal = unit.storedValue;
      if (rst === 1) {
        nextVal = 0;
      } else if (unit.prevClk === 0 && currClk === 1) {
        if (readBit(nodeStates, unit.weNode) === 1) {
          nextVal = readByte(nodeStates, unit.dNodes);
        }
      }
      if (nextVal !== unit.outCurrent || nextVal !== unit.storedValue || currClk !== unit.prevClk) {
        return { kind: 'seqReg8', unit, nextVal, nextPrevClk: currClk };
      }
      return null;
    }
    case 'seqReg4': {
      const currClk = readBit(nodeStates, unit.clkNode);
      const rst = readBit(nodeStates, unit.rstNode);
      let nextVal = unit.storedValue;
      if (rst === 1) {
        nextVal = 0;
      } else if (unit.prevClk === 0 && currClk === 1) {
        if (readBit(nodeStates, unit.weNode) === 1) {
          nextVal = readByte(nodeStates, unit.dNodes) & 0x0f;
        }
      }
      if (nextVal !== unit.outCurrent || nextVal !== unit.storedValue || currClk !== unit.prevClk) {
        return { kind: 'seqReg4', unit, nextVal, nextPrevClk: currClk };
      }
      return null;
    }
    case 'seqPc8': {
      const currClk = readBit(nodeStates, unit.clkNode);
      const rst = readBit(nodeStates, unit.rstNode);
      const load = readBit(nodeStates, unit.loadNode);
      const inc = readBit(nodeStates, unit.incNode);
      let nextCount = unit.count;
      if (rst === 1) {
        nextCount = 0;
      } else if (unit.prevClk === 0 && currClk === 1) {
        if (load === 1) {
          nextCount = readByte(nodeStates, unit.dNodes);
        } else if (inc === 1) {
          nextCount = (unit.count + 1) & 0xff;
        }
      }
      const nextCout: LogicLevel =
        rst === 0 && load === 0 && inc === 1 && nextCount === 0xff ? 1 : 0;
      if (
        nextCount !== unit.outCurrent ||
        nextCount !== unit.count ||
        nextCout !== unit.coutCurrent ||
        currClk !== unit.prevClk
      ) {
        return { kind: 'seqPc8', unit, nextCount, nextCout, nextPrevClk: currClk };
      }
      return null;
    }
    case 'seqRegfile4x8': {
      const currClk = readBit(nodeStates, unit.clkNode);
      const rst = readBit(nodeStates, unit.rstNode);
      const rising = unit.prevClk === 0 && currClk === 1;
      const nextRegs: [number, number, number, number] = [
        unit.regs[0],
        unit.regs[1],
        unit.regs[2],
        unit.regs[3],
      ];
      if (rst === 1) {
        nextRegs[0] = 0;
        nextRegs[1] = 0;
        nextRegs[2] = 0;
        nextRegs[3] = 0;
      } else if (rising && readBit(nodeStates, unit.weNode) === 1) {
        const wa =
          readBit(nodeStates, unit.waNodes[0] ?? asNodeId(0)) |
          (readBit(nodeStates, unit.waNodes[1] ?? asNodeId(0)) << 1);
        nextRegs[wa] = readByte(nodeStates, unit.dinNodes);
      }
      const ra =
        readBit(nodeStates, unit.raNodes[0] ?? asNodeId(0)) |
        (readBit(nodeStates, unit.raNodes[1] ?? asNodeId(0)) << 1);
      const rb =
        readBit(nodeStates, unit.rbNodes[0] ?? asNodeId(0)) |
        (readBit(nodeStates, unit.rbNodes[1] ?? asNodeId(0)) << 1);
      const nextQa = nextRegs[ra] ?? 0;
      const nextQb = nextRegs[rb] ?? 0;
      const regsChanged =
        nextRegs[0] !== unit.regs[0] ||
        nextRegs[1] !== unit.regs[1] ||
        nextRegs[2] !== unit.regs[2] ||
        nextRegs[3] !== unit.regs[3];
      if (
        regsChanged ||
        nextQa !== unit.qaCurrent ||
        nextQb !== unit.qbCurrent ||
        currClk !== unit.prevClk
      ) {
        return { kind: 'seqRegfile4x8', unit, nextRegs, nextQa, nextQb, nextPrevClk: currClk };
      }
      return null;
    }
    case 'seqRing4': {
      const currClk = readBit(nodeStates, unit.clkNode);
      const rst = readBit(nodeStates, unit.rstNode);
      const halt = readBit(nodeStates, unit.haltNode);
      let nextStep = unit.step;
      if (rst === 1) {
        nextStep = 0;
      } else if (unit.prevClk === 0 && currClk === 1 && halt === 0) {
        nextStep = (unit.step + 1) & 3;
      }
      const nextOut = 1 << nextStep;
      if (nextOut !== unit.outCurrent || nextStep !== unit.step || currClk !== unit.prevClk) {
        return { kind: 'seqRing4', unit, nextStep, nextOut, nextPrevClk: currClk };
      }
      return null;
    }
    case 'constOne': {
      if (unit.currentOutput !== 1) {
        return { kind: 'constOne', unit, nextOutput: 1 };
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
  private vramRegions: MockVramRegionState[] = [];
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

  getVramRegionCount(): number {
    return this.vramRegions.length;
  }

  getVramRegionInfo(slot: number): MockVramRegionInfo | null {
    if (!Number.isInteger(slot) || slot < 0 || slot >= this.vramRegions.length) {
      return null;
    }
    const region = this.vramRegions[slot];
    if (region === undefined) {
      return null;
    }
    if (region.kind === 'asciiDisplay') {
      return {
        componentId: region.componentId,
        width: 25,
        height: 1,
        pixelFormat: VRAM_PIXEL_FORMAT_R8_UNORM,
        strideBytes: 25,
        byteLength: 25,
      };
    }
    return {
      componentId: region.componentId,
      width: 16,
      height: 16,
      pixelFormat: VRAM_PIXEL_FORMAT_R8_UNORM,
      strideBytes: 16,
      byteLength: 256,
    };
  }

  getVramDescriptors(): readonly MockVramRegionInfo[] {
    const out: MockVramRegionInfo[] = [];
    for (let slot = 0; slot < this.vramRegions.length; slot++) {
      const info = this.getVramRegionInfo(slot);
      if (info !== null) {
        out.push(info);
      }
    }
    return out;
  }

  takeVramDirtyFlag(slot: number): boolean {
    if (!Number.isInteger(slot) || slot < 0 || slot >= this.vramRegions.length) {
      return false;
    }
    const region = this.vramRegions[slot];
    if (region === undefined) {
      return false;
    }
    const prev = region.dirty;
    region.dirty = false;
    return prev;
  }

  copyVramSliceTo(slot: number, dst: Uint8Array): number {
    if (!Number.isInteger(slot) || slot < 0 || slot >= this.vramRegions.length) {
      return 0;
    }
    const region = this.vramRegions[slot];
    if (region === undefined) {
      return 0;
    }
    const src = region.kind === 'asciiDisplay' ? region.buf : region.pixels;
    const count = Math.min(src.byteLength, dst.byteLength);
    if (count > 0) {
      dst.set(src.subarray(0, count), 0);
    }
    return count;
  }

  copyMemorySlice(componentId: ComponentId, offset: number, out: Uint8Array): MemorySliceResult {
    if (
      !Number.isSafeInteger(componentId) ||
      componentId < 1 ||
      componentId > MAX_SAFE_COMPONENT_ID
    ) {
      return {
        ok: false,
        code: 'INVALID_COMMAND_ARGS',
        message: `Invalid memory ComponentId: ${String(componentId)}.`,
      };
    }
    const state = this.componentStates.get(componentId);
    if (state === undefined) {
      return {
        ok: false,
        code: 'INVALID_COMMAND_ARGS',
        message: `Component #${componentId} not found.`,
      };
    }
    if (state.kind !== 'memRw64k') {
      return {
        ok: false,
        code: 'INVALID_COMMAND_ARGS',
        message: `Component #${componentId} is not a mem_rw_64k memory.`,
      };
    }
    if (!(out instanceof Uint8Array) || out.byteLength === 0) {
      return {
        ok: false,
        code: 'INVALID_COMMAND_ARGS',
        message: 'Memory read length must be >= 1.',
      };
    }
    if (!Number.isInteger(offset) || offset < 0 || offset > 65_535) {
      return {
        ok: false,
        code: 'INVALID_COMMAND_ARGS',
        message: `Memory offset ${String(offset)} out of bounds 0..=65535.`,
      };
    }
    const end = offset + out.byteLength;
    if (end > 65_536) {
      return {
        ok: false,
        code: 'INVALID_COMMAND_ARGS',
        message: `Memory slice [${offset}..${end}) exceeds 65536 bytes.`,
      };
    }
    out.set(state.mem.subarray(offset, end), 0);
    return { ok: true };
  }

  writeMemorySlice(componentId: ComponentId, offset: number, data: Uint8Array): MemorySliceResult {
    if (
      !Number.isSafeInteger(componentId) ||
      componentId < 1 ||
      componentId > MAX_SAFE_COMPONENT_ID
    ) {
      return {
        ok: false,
        code: 'INVALID_COMMAND_ARGS',
        message: `Invalid memory ComponentId: ${String(componentId)}.`,
      };
    }
    const state = this.componentStates.get(componentId);
    if (state === undefined) {
      return {
        ok: false,
        code: 'INVALID_COMMAND_ARGS',
        message: `Component #${componentId} not found.`,
      };
    }
    if (state.kind !== 'memRw64k') {
      return {
        ok: false,
        code: 'INVALID_COMMAND_ARGS',
        message: `Component #${componentId} is not a mem_rw_64k memory.`,
      };
    }
    if (!(data instanceof Uint8Array) || data.byteLength === 0) {
      return {
        ok: false,
        code: 'INVALID_COMMAND_ARGS',
        message: 'Memory write payload must be a non-empty Uint8Array.',
      };
    }
    if (!Number.isInteger(offset) || offset < 0 || offset > 65_535) {
      return {
        ok: false,
        code: 'INVALID_COMMAND_ARGS',
        message: `Memory offset ${String(offset)} out of bounds 0..=65535.`,
      };
    }
    const end = offset + data.byteLength;
    if (end > 65_536) {
      return {
        ok: false,
        code: 'INVALID_COMMAND_ARGS',
        message: `Memory slice [${offset}..${end}) exceeds 65536 bytes.`,
      };
    }
    state.mem.set(data, offset);
    return { ok: true };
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
    const nextVramRegions: MockVramRegionState[] = [];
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
      } else if (comp.typeId === 'io_input_8' || comp.typeId === 'io_ascii_input') {
        const outNodes = comp.outputs.map((p) => p.nodes[0] ?? asNodeId(0));
        const defaultValue = comp.params.value ?? (comp.typeId === 'io_ascii_input' ? 65 : 0);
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
          typeId: comp.typeId,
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
      } else if (comp.typeId === 'seq_roll_latch_8') {
        const dNodes = comp.inputs.slice(0, 8).map((p) => p.nodes[0] ?? asNodeId(0));
        const loadNode = comp.inputs[8]?.nodes[0] ?? asNodeId(0);
        const dirNode = comp.inputs[9]?.nodes[0] ?? asNodeId(0);
        const cinNode = comp.inputs[10]?.nodes[0] ?? asNodeId(0);
        const thruCNode = comp.inputs[11]?.nodes[0] ?? asNodeId(0);
        const clkNode = comp.inputs[12]?.nodes[0] ?? asNodeId(0);
        const rstNode = comp.inputs[13]?.nodes[0] ?? asNodeId(0);
        const qNodes = comp.outputs.slice(0, 8).map((p) => p.nodes[0] ?? asNodeId(0));
        const coutNode = comp.outputs[8]?.nodes[0] ?? asNodeId(0);

        let storedValue = 0;
        let storedCout: LogicLevel = 0;
        let prevClk: LogicLevel = 0;
        let outCurrent = 0;
        let outCoutCurrent: LogicLevel = 0;
        if (mode === 'preserveState' && sameType && prev.kind === 'rollLatch8') {
          storedValue = prev.storedValue;
          storedCout = prev.storedCout;
          prevClk = prev.prevClk;
          outCurrent = prev.outCurrent;
          outCoutCurrent = prev.outCoutCurrent;
        }
        writeByte(nextNodeStates, qNodes, outCurrent);
        nextNodeStates[coutNode] = outCoutCurrent;

        const rlState: Extract<EvalUnitState, { readonly kind: 'rollLatch8' }> = {
          kind: 'rollLatch8',
          typeId: 'seq_roll_latch_8',
          dNodes,
          loadNode,
          dirNode,
          cinNode,
          thruCNode,
          clkNode,
          rstNode,
          qNodes,
          coutNode,
          storedValue,
          storedCout,
          prevClk,
          outCurrent,
          outCoutCurrent,
        };
        nextComponentStates.set(comp.id, rlState);
        nextEvalUnits.push(rlState);
      } else if (comp.typeId === 'mux_2to1_1') {
        const aNode = comp.inputs[0]?.nodes[0] ?? asNodeId(0);
        const bNode = comp.inputs[1]?.nodes[0] ?? asNodeId(0);
        const selNode = comp.inputs[2]?.nodes[0] ?? asNodeId(0);
        const outNode = comp.outputs[0]?.nodes[0] ?? asNodeId(0);
        const currentOutput: LogicLevel =
          mode === 'preserveState' && sameType && prev.kind === 'mux2to1_1'
            ? prev.currentOutput
            : 0;
        nextNodeStates[outNode] = currentOutput;
        const muxState: Extract<EvalUnitState, { readonly kind: 'mux2to1_1' }> = {
          kind: 'mux2to1_1',
          typeId: 'mux_2to1_1',
          aNode,
          bNode,
          selNode,
          outNode,
          currentOutput,
        };
        nextComponentStates.set(comp.id, muxState);
        nextEvalUnits.push(muxState);
      } else if (comp.typeId === 'mux_2to1_4') {
        const aNodes = comp.inputs.slice(0, 4).map((p) => p.nodes[0] ?? asNodeId(0));
        const bNodes = comp.inputs.slice(4, 8).map((p) => p.nodes[0] ?? asNodeId(0));
        const selNode = comp.inputs[8]?.nodes[0] ?? asNodeId(0);
        const outNodes = comp.outputs.slice(0, 4).map((p) => p.nodes[0] ?? asNodeId(0));
        const currentOutput =
          mode === 'preserveState' && sameType && prev.kind === 'mux2to1_4'
            ? prev.currentOutput
            : 0;
        writeByte(nextNodeStates, outNodes, currentOutput);
        const muxState: Extract<EvalUnitState, { readonly kind: 'mux2to1_4' }> = {
          kind: 'mux2to1_4',
          typeId: 'mux_2to1_4',
          aNodes,
          bNodes,
          selNode,
          outNodes,
          currentOutput,
        };
        nextComponentStates.set(comp.id, muxState);
        nextEvalUnits.push(muxState);
      } else if (comp.typeId === 'mux_2to1_8') {
        const aNodes = comp.inputs.slice(0, 8).map((p) => p.nodes[0] ?? asNodeId(0));
        const bNodes = comp.inputs.slice(8, 16).map((p) => p.nodes[0] ?? asNodeId(0));
        const selNode = comp.inputs[16]?.nodes[0] ?? asNodeId(0);
        const outNodes = comp.outputs.slice(0, 8).map((p) => p.nodes[0] ?? asNodeId(0));
        const currentOutput =
          mode === 'preserveState' && sameType && prev.kind === 'mux2to1_8'
            ? prev.currentOutput
            : 0;
        writeByte(nextNodeStates, outNodes, currentOutput);
        const muxState: Extract<EvalUnitState, { readonly kind: 'mux2to1_8' }> = {
          kind: 'mux2to1_8',
          typeId: 'mux_2to1_8',
          aNodes,
          bNodes,
          selNode,
          outNodes,
          currentOutput,
        };
        nextComponentStates.set(comp.id, muxState);
        nextEvalUnits.push(muxState);
      } else if (comp.typeId === 'mux_4to1_1') {
        const aNode = comp.inputs[0]?.nodes[0] ?? asNodeId(0);
        const bNode = comp.inputs[1]?.nodes[0] ?? asNodeId(0);
        const cNode = comp.inputs[2]?.nodes[0] ?? asNodeId(0);
        const dNode = comp.inputs[3]?.nodes[0] ?? asNodeId(0);
        const sel0Node = comp.inputs[4]?.nodes[0] ?? asNodeId(0);
        const sel1Node = comp.inputs[5]?.nodes[0] ?? asNodeId(0);
        const outNode = comp.outputs[0]?.nodes[0] ?? asNodeId(0);
        const currentOutput: LogicLevel =
          mode === 'preserveState' && sameType && prev.kind === 'mux4to1_1'
            ? prev.currentOutput
            : 0;
        nextNodeStates[outNode] = currentOutput;
        const muxState: Extract<EvalUnitState, { readonly kind: 'mux4to1_1' }> = {
          kind: 'mux4to1_1',
          typeId: 'mux_4to1_1',
          aNode,
          bNode,
          cNode,
          dNode,
          sel0Node,
          sel1Node,
          outNode,
          currentOutput,
        };
        nextComponentStates.set(comp.id, muxState);
        nextEvalUnits.push(muxState);
      } else if (comp.typeId === 'mux_4to1_4') {
        const aNodes = comp.inputs.slice(0, 4).map((p) => p.nodes[0] ?? asNodeId(0));
        const bNodes = comp.inputs.slice(4, 8).map((p) => p.nodes[0] ?? asNodeId(0));
        const cNodes = comp.inputs.slice(8, 12).map((p) => p.nodes[0] ?? asNodeId(0));
        const dNodes = comp.inputs.slice(12, 16).map((p) => p.nodes[0] ?? asNodeId(0));
        const sel0Node = comp.inputs[16]?.nodes[0] ?? asNodeId(0);
        const sel1Node = comp.inputs[17]?.nodes[0] ?? asNodeId(0);
        const outNodes = comp.outputs.slice(0, 4).map((p) => p.nodes[0] ?? asNodeId(0));
        const currentOutput =
          mode === 'preserveState' && sameType && prev.kind === 'mux4to1_4'
            ? prev.currentOutput
            : 0;
        writeByte(nextNodeStates, outNodes, currentOutput);
        const muxState: Extract<EvalUnitState, { readonly kind: 'mux4to1_4' }> = {
          kind: 'mux4to1_4',
          typeId: 'mux_4to1_4',
          aNodes,
          bNodes,
          cNodes,
          dNodes,
          sel0Node,
          sel1Node,
          outNodes,
          currentOutput,
        };
        nextComponentStates.set(comp.id, muxState);
        nextEvalUnits.push(muxState);
      } else if (comp.typeId === 'arith_alu_8') {
        const aNodes = comp.inputs.slice(0, 8).map((p) => p.nodes[0] ?? asNodeId(0));
        const bNodes = comp.inputs.slice(8, 16).map((p) => p.nodes[0] ?? asNodeId(0));
        const opNodes = comp.inputs.slice(16, 19).map((p) => p.nodes[0] ?? asNodeId(0));
        const outNodes = comp.outputs.slice(0, 8).map((p) => p.nodes[0] ?? asNodeId(0));
        const zeroNode = comp.outputs[8]?.nodes[0] ?? asNodeId(0);
        const carryNode = comp.outputs[9]?.nodes[0] ?? asNodeId(0);
        const negNode = comp.outputs[10]?.nodes[0] ?? asNodeId(0);
        const ovfNode = comp.outputs[11]?.nodes[0] ?? asNodeId(0);

        let currentOut = 0;
        let currentZero: LogicLevel = 0;
        let currentCarry: LogicLevel = 0;
        let currentNeg: LogicLevel = 0;
        let currentOvf: LogicLevel = 0;
        if (mode === 'preserveState' && sameType && prev.kind === 'alu8') {
          currentOut = prev.currentOut;
          currentZero = prev.currentZero;
          currentCarry = prev.currentCarry;
          currentNeg = prev.currentNeg;
          currentOvf = prev.currentOvf;
        }
        writeByte(nextNodeStates, outNodes, currentOut);
        nextNodeStates[zeroNode] = currentZero;
        nextNodeStates[carryNode] = currentCarry;
        nextNodeStates[negNode] = currentNeg;
        nextNodeStates[ovfNode] = currentOvf;

        const aluState: Extract<EvalUnitState, { readonly kind: 'alu8' }> = {
          kind: 'alu8',
          typeId: 'arith_alu_8',
          aNodes,
          bNodes,
          opNodes,
          outNodes,
          zeroNode,
          carryNode,
          negNode,
          ovfNode,
          currentOut,
          currentZero,
          currentCarry,
          currentNeg,
          currentOvf,
        };
        nextComponentStates.set(comp.id, aluState);
        nextEvalUnits.push(aluState);
      } else if (comp.typeId === 'mem_rw_64k') {
        const addrNodes = comp.inputs.slice(0, 16).map((p) => p.nodes[0] ?? asNodeId(0));
        const dinNodes = comp.inputs.slice(16, 24).map((p) => p.nodes[0] ?? asNodeId(0));
        const rwNode = comp.inputs[24]?.nodes[0] ?? asNodeId(0);
        const clkNode = comp.inputs[25]?.nodes[0] ?? asNodeId(0);
        const doutNodes = comp.outputs.slice(0, 8).map((p) => p.nodes[0] ?? asNodeId(0));
        const readOnly = comp.params.readOnly ?? false;

        let mem: Uint8Array;
        let prevClk: LogicLevel = 0;
        let doutCurrent = 0;
        if (mode === 'preserveState' && sameType && prev.kind === 'memRw64k') {
          mem = prev.mem;
          prevClk = prev.prevClk;
          doutCurrent = prev.doutCurrent;
        } else {
          mem = decodeMemoryChunks(comp.params.initialChunks);
        }
        writeByte(nextNodeStates, doutNodes, doutCurrent);

        const memState: Extract<EvalUnitState, { readonly kind: 'memRw64k' }> = {
          kind: 'memRw64k',
          typeId: 'mem_rw_64k',
          addrNodes,
          dinNodes,
          rwNode,
          clkNode,
          doutNodes,
          readOnly,
          mem,
          prevClk,
          doutCurrent,
        };
        nextComponentStates.set(comp.id, memState);
        nextEvalUnits.push(memState);
      } else if (comp.typeId === 'io_ascii_display') {
        const dNodes = comp.inputs.slice(0, 8).map((p) => p.nodes[0] ?? asNodeId(0));
        const clkNode = comp.inputs[8]?.nodes[0] ?? asNodeId(0);
        const rstNode = comp.inputs[9]?.nodes[0] ?? asNodeId(0);

        let buf: Uint8Array;
        let prevClk: LogicLevel = 0;
        if (mode === 'preserveState' && sameType && prev.kind === 'asciiDisplay') {
          buf = new Uint8Array(prev.buf);
          prevClk = prev.prevClk;
        } else {
          buf = new Uint8Array(25);
          buf.fill(0x20);
        }

        const asciiState: Extract<EvalUnitState, { readonly kind: 'asciiDisplay' }> = {
          kind: 'asciiDisplay',
          typeId: 'io_ascii_display',
          componentId: comp.id,
          dNodes,
          clkNode,
          rstNode,
          buf,
          prevClk,
          dirty: true,
        };
        nextComponentStates.set(comp.id, asciiState);
        nextEvalUnits.push(asciiState);
        nextVramRegions.push(asciiState);
      } else if (comp.typeId === 'io_dot_matrix_16') {
        const aNodes = comp.inputs.slice(0, 8).map((p) => p.nodes[0] ?? asNodeId(0));
        const valNode = comp.inputs[8]?.nodes[0] ?? asNodeId(0);
        const clkNode = comp.inputs[9]?.nodes[0] ?? asNodeId(0);
        const rstNode = comp.inputs[10]?.nodes[0] ?? asNodeId(0);

        let pixels: Uint8Array;
        let prevClk: LogicLevel = 0;
        if (mode === 'preserveState' && sameType && prev.kind === 'dotMatrix16') {
          pixels = new Uint8Array(prev.pixels);
          prevClk = prev.prevClk;
        } else {
          pixels = new Uint8Array(256);
        }

        const dmState: Extract<EvalUnitState, { readonly kind: 'dotMatrix16' }> = {
          kind: 'dotMatrix16',
          typeId: 'io_dot_matrix_16',
          componentId: comp.id,
          aNodes,
          valNode,
          clkNode,
          rstNode,
          pixels,
          prevClk,
          dirty: true,
        };
        nextComponentStates.set(comp.id, dmState);
        nextEvalUnits.push(dmState);
        nextVramRegions.push(dmState);
      } else if (comp.typeId === 'dec_2to4') {
        const sel0Node = comp.inputs[0]?.nodes[0] ?? asNodeId(0);
        const sel1Node = comp.inputs[1]?.nodes[0] ?? asNodeId(0);
        const enNode = comp.inputs[2]?.nodes[0] ?? asNodeId(0);
        const yNodes = comp.outputs.slice(0, 4).map((p) => p.nodes[0] ?? asNodeId(0));
        const outCurrent =
          mode === 'preserveState' && sameType && prev.kind === 'dec2to4' ? prev.outCurrent : 0;
        writeByte(nextNodeStates, yNodes, outCurrent);
        const state: Extract<EvalUnitState, { readonly kind: 'dec2to4' }> = {
          kind: 'dec2to4',
          typeId: 'dec_2to4',
          sel0Node,
          sel1Node,
          enNode,
          yNodes,
          outCurrent,
        };
        nextComponentStates.set(comp.id, state);
        nextEvalUnits.push(state);
      } else if (comp.typeId === 'dec_3to8') {
        const selNodes = comp.inputs.slice(0, 3).map((p) => p.nodes[0] ?? asNodeId(0));
        const enNode = comp.inputs[3]?.nodes[0] ?? asNodeId(0);
        const yNodes = comp.outputs.slice(0, 8).map((p) => p.nodes[0] ?? asNodeId(0));
        const outCurrent =
          mode === 'preserveState' && sameType && prev.kind === 'dec3to8' ? prev.outCurrent : 0;
        writeByte(nextNodeStates, yNodes, outCurrent);
        const state: Extract<EvalUnitState, { readonly kind: 'dec3to8' }> = {
          kind: 'dec3to8',
          typeId: 'dec_3to8',
          selNodes,
          enNode,
          yNodes,
          outCurrent,
        };
        nextComponentStates.set(comp.id, state);
        nextEvalUnits.push(state);
      } else if (comp.typeId === 'mux_4to1_8') {
        const aNodes = comp.inputs.slice(0, 8).map((p) => p.nodes[0] ?? asNodeId(0));
        const bNodes = comp.inputs.slice(8, 16).map((p) => p.nodes[0] ?? asNodeId(0));
        const cNodes = comp.inputs.slice(16, 24).map((p) => p.nodes[0] ?? asNodeId(0));
        const dNodes = comp.inputs.slice(24, 32).map((p) => p.nodes[0] ?? asNodeId(0));
        const sel0Node = comp.inputs[32]?.nodes[0] ?? asNodeId(0);
        const sel1Node = comp.inputs[33]?.nodes[0] ?? asNodeId(0);
        const outNodes = comp.outputs.slice(0, 8).map((p) => p.nodes[0] ?? asNodeId(0));
        const currentOutput =
          mode === 'preserveState' && sameType && prev.kind === 'mux4to1_8'
            ? prev.currentOutput
            : 0;
        writeByte(nextNodeStates, outNodes, currentOutput);
        const state: Extract<EvalUnitState, { readonly kind: 'mux4to1_8' }> = {
          kind: 'mux4to1_8',
          typeId: 'mux_4to1_8',
          aNodes,
          bNodes,
          cNodes,
          dNodes,
          sel0Node,
          sel1Node,
          outNodes,
          currentOutput,
        };
        nextComponentStates.set(comp.id, state);
        nextEvalUnits.push(state);
      } else if (comp.typeId === 'mux_8to1_1') {
        const inNodes = comp.inputs.slice(0, 8).map((p) => p.nodes[0] ?? asNodeId(0));
        const selNodes = comp.inputs.slice(8, 11).map((p) => p.nodes[0] ?? asNodeId(0));
        const outNode = comp.outputs[0]?.nodes[0] ?? asNodeId(0);
        const currentOutput: LogicLevel =
          mode === 'preserveState' && sameType && prev.kind === 'mux8to1_1'
            ? prev.currentOutput
            : 0;
        nextNodeStates[outNode] = currentOutput;
        const state: Extract<EvalUnitState, { readonly kind: 'mux8to1_1' }> = {
          kind: 'mux8to1_1',
          typeId: 'mux_8to1_1',
          inNodes,
          selNodes,
          outNode,
          currentOutput,
        };
        nextComponentStates.set(comp.id, state);
        nextEvalUnits.push(state);
      } else if (comp.typeId === 'seq_reg_8') {
        const dNodes = comp.inputs.slice(0, 8).map((p) => p.nodes[0] ?? asNodeId(0));
        const weNode = comp.inputs[8]?.nodes[0] ?? asNodeId(0);
        const clkNode = comp.inputs[9]?.nodes[0] ?? asNodeId(0);
        const rstNode = comp.inputs[10]?.nodes[0] ?? asNodeId(0);
        const qNodes = comp.outputs.slice(0, 8).map((p) => p.nodes[0] ?? asNodeId(0));
        let storedValue = 0;
        let prevClk: LogicLevel = 0;
        let outCurrent = 0;
        if (mode === 'preserveState' && sameType && prev.kind === 'seqReg8') {
          storedValue = prev.storedValue;
          prevClk = prev.prevClk;
          outCurrent = prev.outCurrent;
        }
        writeByte(nextNodeStates, qNodes, outCurrent);
        const state: Extract<EvalUnitState, { readonly kind: 'seqReg8' }> = {
          kind: 'seqReg8',
          typeId: 'seq_reg_8',
          dNodes,
          weNode,
          clkNode,
          rstNode,
          qNodes,
          storedValue,
          prevClk,
          outCurrent,
        };
        nextComponentStates.set(comp.id, state);
        nextEvalUnits.push(state);
      } else if (comp.typeId === 'seq_reg_4') {
        const dNodes = comp.inputs.slice(0, 4).map((p) => p.nodes[0] ?? asNodeId(0));
        const weNode = comp.inputs[4]?.nodes[0] ?? asNodeId(0);
        const clkNode = comp.inputs[5]?.nodes[0] ?? asNodeId(0);
        const rstNode = comp.inputs[6]?.nodes[0] ?? asNodeId(0);
        const qNodes = comp.outputs.slice(0, 4).map((p) => p.nodes[0] ?? asNodeId(0));
        let storedValue = 0;
        let prevClk: LogicLevel = 0;
        let outCurrent = 0;
        if (mode === 'preserveState' && sameType && prev.kind === 'seqReg4') {
          storedValue = prev.storedValue;
          prevClk = prev.prevClk;
          outCurrent = prev.outCurrent;
        }
        writeByte(nextNodeStates, qNodes, outCurrent);
        const state: Extract<EvalUnitState, { readonly kind: 'seqReg4' }> = {
          kind: 'seqReg4',
          typeId: 'seq_reg_4',
          dNodes,
          weNode,
          clkNode,
          rstNode,
          qNodes,
          storedValue,
          prevClk,
          outCurrent,
        };
        nextComponentStates.set(comp.id, state);
        nextEvalUnits.push(state);
      } else if (comp.typeId === 'seq_pc_8') {
        const dNodes = comp.inputs.slice(0, 8).map((p) => p.nodes[0] ?? asNodeId(0));
        const loadNode = comp.inputs[8]?.nodes[0] ?? asNodeId(0);
        const incNode = comp.inputs[9]?.nodes[0] ?? asNodeId(0);
        const clkNode = comp.inputs[10]?.nodes[0] ?? asNodeId(0);
        const rstNode = comp.inputs[11]?.nodes[0] ?? asNodeId(0);
        const qNodes = comp.outputs.slice(0, 8).map((p) => p.nodes[0] ?? asNodeId(0));
        const coutNode = comp.outputs[8]?.nodes[0] ?? asNodeId(0);
        let count = 0;
        let prevClk: LogicLevel = 0;
        let outCurrent = 0;
        let coutCurrent: LogicLevel = 0;
        if (mode === 'preserveState' && sameType && prev.kind === 'seqPc8') {
          count = prev.count;
          prevClk = prev.prevClk;
          outCurrent = prev.outCurrent;
          coutCurrent = prev.coutCurrent;
        }
        writeByte(nextNodeStates, qNodes, outCurrent);
        nextNodeStates[coutNode] = coutCurrent;
        const state: Extract<EvalUnitState, { readonly kind: 'seqPc8' }> = {
          kind: 'seqPc8',
          typeId: 'seq_pc_8',
          dNodes,
          loadNode,
          incNode,
          clkNode,
          rstNode,
          qNodes,
          coutNode,
          count,
          prevClk,
          outCurrent,
          coutCurrent,
        };
        nextComponentStates.set(comp.id, state);
        nextEvalUnits.push(state);
      } else if (comp.typeId === 'seq_regfile_4x8') {
        const dinNodes = comp.inputs.slice(0, 8).map((p) => p.nodes[0] ?? asNodeId(0));
        const waNodes = comp.inputs.slice(8, 10).map((p) => p.nodes[0] ?? asNodeId(0));
        const weNode = comp.inputs[10]?.nodes[0] ?? asNodeId(0);
        const raNodes = comp.inputs.slice(11, 13).map((p) => p.nodes[0] ?? asNodeId(0));
        const rbNodes = comp.inputs.slice(13, 15).map((p) => p.nodes[0] ?? asNodeId(0));
        const clkNode = comp.inputs[15]?.nodes[0] ?? asNodeId(0);
        const rstNode = comp.inputs[16]?.nodes[0] ?? asNodeId(0);
        const qaNodes = comp.outputs.slice(0, 8).map((p) => p.nodes[0] ?? asNodeId(0));
        const qbNodes = comp.outputs.slice(8, 16).map((p) => p.nodes[0] ?? asNodeId(0));
        let regs: [number, number, number, number] = [0, 0, 0, 0];
        let prevClk: LogicLevel = 0;
        let qaCurrent = 0;
        let qbCurrent = 0;
        if (mode === 'preserveState' && sameType && prev.kind === 'seqRegfile4x8') {
          regs = [prev.regs[0], prev.regs[1], prev.regs[2], prev.regs[3]];
          prevClk = prev.prevClk;
          qaCurrent = prev.qaCurrent;
          qbCurrent = prev.qbCurrent;
        }
        writeByte(nextNodeStates, qaNodes, qaCurrent);
        writeByte(nextNodeStates, qbNodes, qbCurrent);
        const state: Extract<EvalUnitState, { readonly kind: 'seqRegfile4x8' }> = {
          kind: 'seqRegfile4x8',
          typeId: 'seq_regfile_4x8',
          dinNodes,
          waNodes,
          weNode,
          raNodes,
          rbNodes,
          clkNode,
          rstNode,
          qaNodes,
          qbNodes,
          regs,
          prevClk,
          qaCurrent,
          qbCurrent,
        };
        nextComponentStates.set(comp.id, state);
        nextEvalUnits.push(state);
      } else if (comp.typeId === 'seq_ring_4') {
        const clkNode = comp.inputs[0]?.nodes[0] ?? asNodeId(0);
        const haltNode = comp.inputs[1]?.nodes[0] ?? asNodeId(0);
        const rstNode = comp.inputs[2]?.nodes[0] ?? asNodeId(0);
        const tNodes = comp.outputs.slice(0, 4).map((p) => p.nodes[0] ?? asNodeId(0));
        let step = 0;
        let prevClk: LogicLevel = 0;
        let outCurrent = 0;
        if (mode === 'preserveState' && sameType && prev.kind === 'seqRing4') {
          step = prev.step;
          prevClk = prev.prevClk;
          outCurrent = prev.outCurrent;
        }
        writeByte(nextNodeStates, tNodes, outCurrent);
        const state: Extract<EvalUnitState, { readonly kind: 'seqRing4' }> = {
          kind: 'seqRing4',
          typeId: 'seq_ring_4',
          clkNode,
          haltNode,
          rstNode,
          tNodes,
          step,
          prevClk,
          outCurrent,
        };
        nextComponentStates.set(comp.id, state);
        nextEvalUnits.push(state);
      } else if (comp.typeId === 'io_const_1') {
        const outNode = comp.outputs[0]?.nodes[0] ?? asNodeId(0);
        const currentOutput: LogicLevel =
          mode === 'preserveState' && sameType && prev.kind === 'constOne' ? prev.currentOutput : 0;
        nextNodeStates[outNode] = currentOutput;
        const state: Extract<EvalUnitState, { readonly kind: 'constOne' }> = {
          kind: 'constOne',
          typeId: 'io_const_1',
          outNode,
          currentOutput,
        };
        nextComponentStates.set(comp.id, state);
        nextEvalUnits.push(state);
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
    this.vramRegions = nextVramRegions;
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
        case 'muxBit':
          update.unit.currentOutput = update.nextOutput;
          this.nodeStates[update.unit.outNode] = update.nextOutput;
          break;
        case 'muxBus':
          update.unit.currentOutput = update.nextOutput;
          writeByte(this.nodeStates, update.unit.outNodes, update.nextOutput);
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
        case 'rollLatch8':
          update.unit.storedValue = update.nextVal;
          update.unit.storedCout = update.nextCout;
          update.unit.prevClk = update.nextPrevClk;
          update.unit.outCurrent = update.nextVal;
          update.unit.outCoutCurrent = update.nextCout;
          writeByte(this.nodeStates, update.unit.qNodes, update.nextVal);
          this.nodeStates[update.unit.coutNode] = update.nextCout;
          break;
        case 'adder8':
          update.unit.currentSum = update.nextSum;
          update.unit.currentCout = update.nextCout;
          writeByte(this.nodeStates, update.unit.sumNodes, update.nextSum);
          this.nodeStates[update.unit.coutNode] = update.nextCout;
          break;
        case 'alu8':
          update.unit.currentOut = update.nextOut;
          update.unit.currentZero = update.nextZero;
          update.unit.currentCarry = update.nextCarry;
          update.unit.currentNeg = update.nextNeg;
          update.unit.currentOvf = update.nextOvf;
          writeByte(this.nodeStates, update.unit.outNodes, update.nextOut);
          this.nodeStates[update.unit.zeroNode] = update.nextZero;
          this.nodeStates[update.unit.carryNode] = update.nextCarry;
          this.nodeStates[update.unit.negNode] = update.nextNeg;
          this.nodeStates[update.unit.ovfNode] = update.nextOvf;
          break;
        case 'memRw64k':
          update.unit.prevClk = update.nextPrevClk;
          if (update.write !== null) {
            update.unit.mem[update.write[0]] = update.write[1];
          }
          update.unit.doutCurrent = update.nextDout;
          writeByte(this.nodeStates, update.unit.doutNodes, update.nextDout);
          break;
        case 'asciiDisplay':
          update.unit.prevClk = update.nextPrevClk;
          if (update.action === 'clear') {
            if (update.unit.buf.some((b) => b !== 0x20)) {
              update.unit.buf.fill(0x20);
              update.unit.dirty = true;
            }
          } else if (update.action === 'push') {
            const ch = update.pushByte;
            let changed = false;
            for (let i = 0; i < 24; i++) {
              if ((update.unit.buf[i] ?? 0) !== (update.unit.buf[i + 1] ?? 0)) {
                changed = true;
                break;
              }
            }
            if (!changed && (update.unit.buf[24] ?? 0) !== ch) {
              changed = true;
            }
            update.unit.buf.copyWithin(0, 1, 25);
            update.unit.buf[24] = ch;
            if (changed) {
              update.unit.dirty = true;
            }
          }
          break;
        case 'dotMatrix16':
          update.unit.prevClk = update.nextPrevClk;
          if (update.action === 'clear') {
            if (update.unit.pixels.some((p) => p !== 0)) {
              update.unit.pixels.fill(0);
              update.unit.dirty = true;
            }
          } else if (update.action === 'setPixel') {
            if ((update.unit.pixels[update.addr] ?? 0) !== update.val) {
              update.unit.pixels[update.addr] = update.val;
              update.unit.dirty = true;
            }
          }
          break;
        case 'dec2to4':
        case 'dec3to8':
          update.unit.outCurrent = update.nextOut;
          writeByte(this.nodeStates, update.unit.yNodes, update.nextOut);
          break;
        case 'seqReg8':
        case 'seqReg4':
          update.unit.storedValue = update.nextVal;
          update.unit.prevClk = update.nextPrevClk;
          update.unit.outCurrent = update.nextVal;
          writeByte(this.nodeStates, update.unit.qNodes, update.nextVal);
          break;
        case 'seqPc8':
          update.unit.count = update.nextCount;
          update.unit.prevClk = update.nextPrevClk;
          update.unit.outCurrent = update.nextCount;
          update.unit.coutCurrent = update.nextCout;
          writeByte(this.nodeStates, update.unit.qNodes, update.nextCount);
          this.nodeStates[update.unit.coutNode] = update.nextCout;
          break;
        case 'seqRegfile4x8':
          update.unit.regs = update.nextRegs;
          update.unit.prevClk = update.nextPrevClk;
          update.unit.qaCurrent = update.nextQa;
          update.unit.qbCurrent = update.nextQb;
          writeByte(this.nodeStates, update.unit.qaNodes, update.nextQa);
          writeByte(this.nodeStates, update.unit.qbNodes, update.nextQb);
          break;
        case 'seqRing4':
          update.unit.step = update.nextStep;
          update.unit.prevClk = update.nextPrevClk;
          update.unit.outCurrent = update.nextOut;
          writeByte(this.nodeStates, update.unit.tNodes, update.nextOut);
          break;
        case 'constOne':
          update.unit.currentOutput = update.nextOutput;
          this.nodeStates[update.unit.outNode] = update.nextOutput;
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
