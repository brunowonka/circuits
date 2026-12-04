import type { ComponentId, LogicLevel, NodeId } from './ids';

/** Canonical built-in component `typeId`s (`COMPONENTS.md` COMP-001..COMP-047, `REQ-COMP-002`). */
export type BuiltinComponentTypeId =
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
  | 'gate_xnor'
  | 'mux_2to1_1'
  | 'mux_2to1_4'
  | 'mux_2to1_8'
  | 'mux_4to1_1'
  | 'mux_4to1_4'
  | 'mux_4to1_8'
  | 'mux_8to1_1'
  | 'dec_2to4'
  | 'dec_3to8'
  | 'ff_d'
  | 'ff_sr'
  | 'ff_jk'
  | 'ff_t'
  | 'seq_latch_8'
  | 'seq_counter_8'
  | 'seq_roll_latch_8'
  | 'seq_reg_8'
  | 'seq_reg_4'
  | 'seq_pc_8'
  | 'seq_regfile_4x8'
  | 'seq_ring_4'
  | 'arith_adder_8'
  | 'arith_alu_8'
  | 'mem_rw_64k'
  | 'io_button'
  | 'io_switch'
  | 'io_clock'
  | 'io_input_8'
  | 'io_ascii_input'
  | 'io_const_1'
  | 'io_led'
  | 'io_7seg'
  | 'io_color_led'
  | 'io_scope_8'
  | 'io_ascii_display'
  | 'io_dot_matrix_16';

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

export interface IoInput8Params {
  /** Optional integer `0..255` (default `0`). */
  readonly value?: number;
}

export interface MemoryChunkDto {
  /** Starting byte offset in `0..65535`. */
  readonly offset: number;
  /** Standard RFC 4648 base64 payload decoding to `1..=65536` bytes (`offset + len <= 65536`). */
  readonly dataB64: string;
}

export interface MemRw64kParams {
  /** When `true`, behaves as ROM (writes on `rw == 1` clock edges are ignored). Default `false`. */
  readonly readOnly?: boolean;
  /** Sparse non-zero initial memory chunks applied on cold load / Reset (unmentioned bytes are `0x00`). */
  readonly initialChunks?: readonly MemoryChunkDto[];
}

/** Alias for wire-level `mem_rw_64k` params (`IPC_PROTOCOL.md §3.1`). */
export type MemRw64kWireParams = MemRw64kParams;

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
  | NetlistComponentBase<'gate_and_4', EmptyParams>
  | NetlistComponentBase<'gate_and_8', EmptyParams>
  | NetlistComponentBase<'gate_nor_4', EmptyParams>
  | NetlistComponentBase<'gate_nor_8', EmptyParams>
  | NetlistComponentBase<'gate_xnor', EmptyParams>
  | NetlistComponentBase<'mux_2to1_1', EmptyParams>
  | NetlistComponentBase<'mux_2to1_4', EmptyParams>
  | NetlistComponentBase<'mux_2to1_8', EmptyParams>
  | NetlistComponentBase<'mux_4to1_1', EmptyParams>
  | NetlistComponentBase<'mux_4to1_4', EmptyParams>
  | NetlistComponentBase<'mux_4to1_8', EmptyParams>
  | NetlistComponentBase<'mux_8to1_1', EmptyParams>
  | NetlistComponentBase<'dec_2to4', EmptyParams>
  | NetlistComponentBase<'dec_3to8', EmptyParams>
  | NetlistComponentBase<'ff_d', EmptyParams>
  | NetlistComponentBase<'ff_sr', EmptyParams>
  | NetlistComponentBase<'ff_jk', EmptyParams>
  | NetlistComponentBase<'ff_t', EmptyParams>
  | NetlistComponentBase<'seq_latch_8', EmptyParams>
  | NetlistComponentBase<'seq_counter_8', EmptyParams>
  | NetlistComponentBase<'seq_roll_latch_8', EmptyParams>
  | NetlistComponentBase<'seq_reg_8', EmptyParams>
  | NetlistComponentBase<'seq_reg_4', EmptyParams>
  | NetlistComponentBase<'seq_pc_8', EmptyParams>
  | NetlistComponentBase<'seq_regfile_4x8', EmptyParams>
  | NetlistComponentBase<'seq_ring_4', EmptyParams>
  | NetlistComponentBase<'arith_adder_8', EmptyParams>
  | NetlistComponentBase<'arith_alu_8', EmptyParams>
  | NetlistComponentBase<'mem_rw_64k', MemRw64kParams>
  | NetlistComponentBase<'io_button', EmptyParams>
  | NetlistComponentBase<'io_switch', IoSwitchParams>
  | NetlistComponentBase<'io_clock', IoClockParams>
  | NetlistComponentBase<'io_input_8', IoInput8Params>
  | NetlistComponentBase<'io_ascii_input', IoInput8Params>
  | NetlistComponentBase<'io_const_1', EmptyParams>
  | NetlistComponentBase<'io_led', EmptyParams>
  | NetlistComponentBase<'io_7seg', EmptyParams>
  | NetlistComponentBase<'io_color_led', EmptyParams>
  | NetlistComponentBase<'io_scope_8', EmptyParams>
  | NetlistComponentBase<'io_ascii_display', EmptyParams>
  | NetlistComponentBase<'io_dot_matrix_16', EmptyParams>;

export interface FlattenedNetlist {
  readonly schemaVersion: 1;
  /** Monotonic unsigned 32-bit compiler revision (`1..0xFFFF_FFFF`), echoed into SAB telemetry on apply. */
  readonly netlistGeneration: number;
  /** Total dense 1-bit simulation nodes (`0 .. nodeCount - 1`). `0` is valid for an empty canvas. */
  readonly nodeCount: number;
  readonly components: readonly NetlistComponent[];
}
