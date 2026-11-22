import type { ComponentId, LogicLevel, NodeId } from './ids';

/** Canonical built-in component `typeId`s (`COMPONENTS.md` COMP-001..COMP-010, `REQ-COMP-002`). */
export type BuiltinComponentTypeId =
  | 'gate_not'
  | 'gate_and'
  | 'gate_nand'
  | 'gate_or'
  | 'gate_nor'
  | 'gate_xor'
  | 'io_button'
  | 'io_switch'
  | 'io_clock'
  | 'io_led';

/** Bus-extensible pin connection (`REQ-NET-003`). `nodes.length` MUST equal `bitWidth` (v1: `1`). */
export interface NetlistPinBinding {
  readonly bitWidth: number;
  readonly nodes: readonly NodeId[];
}

export type PinBitRef = NetlistPinBinding;

export type EmptyParams = Readonly<Record<string, never>>;

export interface IoSwitchParams {
  readonly defaultState: LogicLevel;
}

export interface IoClockParams {
  /** Positive integer `>= 1` and `<= Number.MAX_SAFE_INTEGER`. */
  readonly halfPeriodTicks: number;
}

interface NetlistComponentBase<TType extends BuiltinComponentTypeId, TParams> {
  readonly id: ComponentId;
  readonly typeId: TType;
  readonly inputs: readonly NetlistPinBinding[];
  readonly outputs: readonly NetlistPinBinding[];
  readonly params: TParams;
}

export type NetlistComponent =
  | NetlistComponentBase<'gate_not', EmptyParams>
  | NetlistComponentBase<'gate_and', EmptyParams>
  | NetlistComponentBase<'gate_nand', EmptyParams>
  | NetlistComponentBase<'gate_or', EmptyParams>
  | NetlistComponentBase<'gate_nor', EmptyParams>
  | NetlistComponentBase<'gate_xor', EmptyParams>
  | NetlistComponentBase<'io_button', EmptyParams>
  | NetlistComponentBase<'io_switch', IoSwitchParams>
  | NetlistComponentBase<'io_clock', IoClockParams>
  | NetlistComponentBase<'io_led', EmptyParams>;

export interface FlattenedNetlist {
  readonly schemaVersion: 1;
  /** Monotonic unsigned 32-bit compiler revision (`1..0xFFFF_FFFF`), echoed into SAB telemetry on apply. */
  readonly netlistGeneration: number;
  /** Total dense 1-bit simulation nodes (`0 .. nodeCount - 1`). `0` is valid for an empty canvas. */
  readonly nodeCount: number;
  readonly components: readonly NetlistComponent[];
}
