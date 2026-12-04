import { type GridX, type GridY, asGridX, asGridY } from './ids';
import { cloneMemoryChunks } from './memory';
import type { BuiltinComponentTypeId } from './netlist';
import {
  type AnnotationTypeId,
  type ComponentParams,
  type ComponentTypeId,
  type CustomComponentTypeId,
  type CustomIcRegistry,
  type DisplayRadix,
  type LedColor,
  type PlacedComponent,
  type PortMarkerTypeId,
  type SchematicDocument,
  type SubcircuitDefinition,
  type TunnelTypeId,
  isCustomComponentTypeId,
} from './schematic';

export type PaletteCategory =
  | 'Logic Gates'
  | 'Multiplexers'
  | 'Sequential'
  | 'Memory'
  | 'Arithmetic'
  | 'Inputs & Sources'
  | 'Indicators & Displays'
  | 'Subcircuit Ports'
  | 'Annotations'
  | 'Custom ICs';

export const PALETTE_CATEGORY_ORDER: readonly PaletteCategory[] = [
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

export interface PinDescriptor {
  readonly name: string;
  readonly direction: 'input' | 'output';
  readonly index: number;
  readonly bitWidth: 1;
  /** Pin offset on the component bounding box at 0 deg rotation (integer grid units). */
  readonly localX: number;
  readonly localY: number;
}

export interface ResolvedPinPosition {
  readonly name: string;
  readonly direction: 'input' | 'output';
  readonly index: number;
  readonly bitWidth: 1;
  readonly x: GridX;
  readonly y: GridY;
}

export interface ComponentDescriptor {
  readonly typeId: ComponentTypeId;
  readonly reqId?: string;
  readonly name: string;
  readonly category: PaletteCategory;
  readonly description?: string;
  readonly gridWidth: number;
  readonly gridHeight: number;
  readonly inputs: readonly PinDescriptor[];
  readonly outputs: readonly PinDescriptor[];
  readonly hasInnerActuator: boolean;
  readonly isPortMarker?: boolean;
  readonly isAnnotation?: true;
  readonly isCustom?: boolean;
  readonly defaultLabel?: string;
  readonly defaultParams: ComponentParams;
}

export interface AluOpcodeSpec {
  readonly op: number;
  readonly bits: string;
  readonly mnemonic: string;
  readonly operation: string;
  readonly carryRule: string;
  readonly overflowRule: string;
}

export const ALU_OPCODE_TABLE: readonly AluOpcodeSpec[] = [
  {
    op: 0,
    bits: '000',
    mnemonic: 'ADD',
    operation: '(A + B) & 0xFF',
    carryRule: '1 if A + B > 255 else 0',
    overflowRule: '((!(A ^ B)) & (A ^ out) & 0x80) != 0',
  },
  {
    op: 1,
    bits: '001',
    mnemonic: 'SUB',
    operation: '(A - B) & 0xFF',
    carryRule: '1 if A < B (unsigned borrow) else 0',
    overflowRule: '((A ^ B) & (A ^ out) & 0x80) != 0',
  },
  {
    op: 2,
    bits: '010',
    mnemonic: 'ROL',
    operation: '((A << 1) | (A >> 7)) & 0xFF (B ignored)',
    carryRule: '(A >> 7) & 1',
    overflowRule: '0',
  },
  {
    op: 3,
    bits: '011',
    mnemonic: 'ROR',
    operation: '((A >> 1) | (A << 7)) & 0xFF (B ignored)',
    carryRule: 'A & 1',
    overflowRule: '0',
  },
  {
    op: 4,
    bits: '100',
    mnemonic: 'AND',
    operation: 'A & B',
    carryRule: '0',
    overflowRule: '0',
  },
  {
    op: 5,
    bits: '101',
    mnemonic: 'OR',
    operation: 'A | B',
    carryRule: '0',
    overflowRule: '0',
  },
  {
    op: 6,
    bits: '110',
    mnemonic: 'XOR',
    operation: 'A ^ B (~A via B = 0xFF)',
    carryRule: '0',
    overflowRule: '0',
  },
  {
    op: 7,
    bits: '111',
    mnemonic: 'NEG',
    operation: '(!A + 1) & 0xFF (2s complement of A, B ignored)',
    carryRule: '1 if A != 0 else 0',
    overflowRule: '1 if A == 0x80 else 0',
  },
];

const ALU_DESCRIPTION = [
  'Purely combinatorial 8-bit ALU (1 simulation tick propagation delay; zero clocks, zero latches).',
  'Opcodes op = (op2 << 2) | (op1 << 1) | op0:',
  ...ALU_OPCODE_TABLE.map(
    (row) =>
      `${row.bits} (${row.op}) ${row.mnemonic}: out = ${row.operation}; C = ${row.carryRule}; V = ${row.overflowRule}`,
  ),
  'Universal flags: zero (Z) = 1 iff out == 0x00; neg (N) = (out >> 7) & 1.',
].join('\n');

export interface LedColorTokenPair {
  readonly lit: string;
  readonly unlit: string;
}

export const LED_COLOR_TOKENS: Readonly<Record<LedColor, LedColorTokenPair>> = {
  red: { lit: '#FF2E4C', unlit: '#3D1018' },
  green: { lit: '#22FF66', unlit: '#0E3B1D' },
  yellow: { lit: '#FFD426', unlit: '#3D330D' },
  blue: { lit: '#2EA8FF', unlit: '#0E2A40' },
};

export interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export function formatByteValue(byte: number, radix: DisplayRadix = 'dec', signed = false): string {
  const b = byte & 0xff;
  switch (radix) {
    case 'bin':
      return b.toString(2).padStart(8, '0');
    case 'hex':
      return `0x${b.toString(16).toUpperCase().padStart(2, '0')}`;
    case 'dec':
      return signed && b >= 128 ? String(b - 256) : String(b);
  }
}

export function rgb332ToRgb(byte: number): RgbColor {
  const v = byte & 0xff;
  const r3 = (v >>> 5) & 0x07;
  const g3 = (v >>> 2) & 0x07;
  const b2 = v & 0x03;
  return {
    r: (r3 << 5) | (r3 << 2) | (r3 >>> 1),
    g: (g3 << 5) | (g3 << 2) | (g3 >>> 1),
    b: b2 * 85,
  };
}

export function rgb332ToColor(byte: number): number {
  const { r, g, b } = rgb332ToRgb(byte);
  return ((r << 16) | (g << 8) | b) >>> 0;
}

function makeBitPins(
  prefix: string,
  direction: 'input' | 'output',
  localX: number,
  startY: number,
  indexOffset = 0,
  count = 8,
): readonly PinDescriptor[] {
  const pins: PinDescriptor[] = [];
  for (let i = 0; i < count; i++) {
    pins.push({
      name: `${prefix}${i}`,
      direction,
      index: indexOffset + i,
      bitWidth: 1,
      localX,
      localY: startY + i,
    });
  }
  return pins;
}

function makeNamedPins(
  names: readonly string[],
  direction: 'input' | 'output',
  localX: number,
  startY: number,
  indexOffset = 0,
): readonly PinDescriptor[] {
  return names.map((name, idx) => ({
    name,
    direction,
    index: indexOffset + idx,
    bitWidth: 1,
    localX,
    localY: startY + idx,
  }));
}

const TWO_INPUT_GATE_PINS: readonly PinDescriptor[] = [
  { name: 'a', direction: 'input', index: 0, bitWidth: 1, localX: 0, localY: 0 },
  { name: 'b', direction: 'input', index: 1, bitWidth: 1, localX: 0, localY: 2 },
];

const SINGLE_OUTPUT_3X2: readonly PinDescriptor[] = [
  { name: 'out', direction: 'output', index: 0, bitWidth: 1, localX: 3, localY: 1 },
];

const SINGLE_OUTPUT_2X2: readonly PinDescriptor[] = [
  { name: 'out', direction: 'output', index: 0, bitWidth: 1, localX: 2, localY: 1 },
];

const SINGLE_INPUT_2X2: readonly PinDescriptor[] = [
  { name: 'in', direction: 'input', index: 0, bitWidth: 1, localX: 0, localY: 1 },
];

const FF_OUT_3X3: readonly PinDescriptor[] = [
  { name: 'q', direction: 'output', index: 0, bitWidth: 1, localX: 3, localY: 1 },
  { name: 'q_bar', direction: 'output', index: 1, bitWidth: 1, localX: 3, localY: 2 },
];

const FF_OUT_3X4: readonly PinDescriptor[] = [
  { name: 'q', direction: 'output', index: 0, bitWidth: 1, localX: 3, localY: 1 },
  { name: 'q_bar', direction: 'output', index: 1, bitWidth: 1, localX: 3, localY: 3 },
];

export const BUILTIN_CATALOG: readonly ComponentDescriptor[] = [
  {
    typeId: 'gate_not',
    reqId: 'COMP-001',
    name: 'NOT Gate',
    category: 'Logic Gates',
    gridWidth: 2,
    gridHeight: 2,
    inputs: SINGLE_INPUT_2X2,
    outputs: SINGLE_OUTPUT_2X2,
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'gate_and',
    reqId: 'COMP-002',
    name: 'AND Gate',
    category: 'Logic Gates',
    gridWidth: 3,
    gridHeight: 2,
    inputs: TWO_INPUT_GATE_PINS,
    outputs: SINGLE_OUTPUT_3X2,
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'gate_nand',
    reqId: 'COMP-003',
    name: 'NAND Gate',
    category: 'Logic Gates',
    gridWidth: 3,
    gridHeight: 2,
    inputs: TWO_INPUT_GATE_PINS,
    outputs: SINGLE_OUTPUT_3X2,
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'gate_or',
    reqId: 'COMP-004',
    name: 'OR Gate',
    category: 'Logic Gates',
    gridWidth: 3,
    gridHeight: 2,
    inputs: TWO_INPUT_GATE_PINS,
    outputs: SINGLE_OUTPUT_3X2,
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'gate_nor',
    reqId: 'COMP-005',
    name: 'NOR Gate',
    category: 'Logic Gates',
    gridWidth: 3,
    gridHeight: 2,
    inputs: TWO_INPUT_GATE_PINS,
    outputs: SINGLE_OUTPUT_3X2,
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'gate_xor',
    reqId: 'COMP-006',
    name: 'XOR Gate',
    category: 'Logic Gates',
    gridWidth: 3,
    gridHeight: 2,
    inputs: TWO_INPUT_GATE_PINS,
    outputs: SINGLE_OUTPUT_3X2,
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'gate_and_4',
    reqId: 'COMP-028',
    name: '4-Input AND Gate',
    category: 'Logic Gates',
    description: '4-input wide AND reduction gate (out = in0 & in1 & in2 & in3, 1 tick delay).',
    gridWidth: 3,
    gridHeight: 5,
    inputs: makeBitPins('in', 'input', 0, 1, 0, 4),
    outputs: [{ name: 'out', direction: 'output', index: 0, bitWidth: 1, localX: 3, localY: 2 }],
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'gate_and_8',
    reqId: 'COMP-029',
    name: '8-Input AND Gate',
    category: 'Logic Gates',
    description: '8-input wide AND reduction gate (out = 1 iff all 8 inputs are 1, i.e., 0xFF).',
    gridWidth: 3,
    gridHeight: 9,
    inputs: makeBitPins('in', 'input', 0, 1, 0, 8),
    outputs: [{ name: 'out', direction: 'output', index: 0, bitWidth: 1, localX: 3, localY: 4 }],
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'gate_nor_4',
    reqId: 'COMP-030',
    name: '4-Input NOR Gate',
    category: 'Logic Gates',
    description: '4-input wide NOR reduction gate (out = 1 iff all 4 inputs are 0, 1 tick delay).',
    gridWidth: 3,
    gridHeight: 5,
    inputs: makeBitPins('in', 'input', 0, 1, 0, 4),
    outputs: [{ name: 'out', direction: 'output', index: 0, bitWidth: 1, localX: 3, localY: 2 }],
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'gate_nor_8',
    reqId: 'COMP-031',
    name: '8-Input NOR Gate',
    category: 'Logic Gates',
    description: '8-input wide NOR reduction gate (out = 1 iff all 8 inputs are 0, i.e., 0x00).',
    gridWidth: 3,
    gridHeight: 9,
    inputs: makeBitPins('in', 'input', 0, 1, 0, 8),
    outputs: [{ name: 'out', direction: 'output', index: 0, bitWidth: 1, localX: 3, localY: 4 }],
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'gate_xnor',
    reqId: 'COMP-032',
    name: 'XNOR Gate',
    category: 'Logic Gates',
    description: '2-input XNOR equivalence gate (out = !(a ^ b), 1 tick delay).',
    gridWidth: 3,
    gridHeight: 2,
    inputs: TWO_INPUT_GATE_PINS,
    outputs: SINGLE_OUTPUT_3X2,
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'mux_2to1_1',
    reqId: 'COMP-023',
    name: '2:1 MUX (1-Bit)',
    category: 'Multiplexers',
    description: 'Combinational 2:1 1-bit multiplexer (sel = 0 -> a, sel = 1 -> b, 1 tick delay).',
    gridWidth: 3,
    gridHeight: 5,
    inputs: [
      { name: 'a', direction: 'input', index: 0, bitWidth: 1, localX: 0, localY: 1 },
      { name: 'b', direction: 'input', index: 1, bitWidth: 1, localX: 0, localY: 2 },
      { name: 'sel', direction: 'input', index: 2, bitWidth: 1, localX: 0, localY: 4 },
    ],
    outputs: [{ name: 'out', direction: 'output', index: 0, bitWidth: 1, localX: 3, localY: 2 }],
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'mux_2to1_4',
    reqId: 'COMP-024',
    name: '2:1 MUX (4-Bit)',
    category: 'Multiplexers',
    description:
      'Combinational 2:1 4-bit multiplexer (sel = 0 -> a0..a3, sel = 1 -> b0..b3, 1 tick delay).',
    gridWidth: 4,
    gridHeight: 12,
    inputs: [
      ...makeBitPins('a', 'input', 0, 1, 0, 4),
      ...makeBitPins('b', 'input', 0, 6, 4, 4),
      { name: 'sel', direction: 'input', index: 8, bitWidth: 1, localX: 0, localY: 11 },
    ],
    outputs: makeBitPins('out', 'output', 4, 4, 0, 4),
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'mux_2to1_8',
    reqId: 'COMP-025',
    name: '2:1 MUX (8-Bit)',
    category: 'Multiplexers',
    description:
      'Combinational 2:1 8-bit multiplexer (sel = 0 -> a0..a7, sel = 1 -> b0..b7, 1 tick delay).',
    gridWidth: 4,
    gridHeight: 20,
    inputs: [
      ...makeBitPins('a', 'input', 0, 1, 0, 8),
      ...makeBitPins('b', 'input', 0, 10, 8, 8),
      { name: 'sel', direction: 'input', index: 16, bitWidth: 1, localX: 0, localY: 19 },
    ],
    outputs: makeBitPins('out', 'output', 4, 6, 0, 8),
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'mux_4to1_1',
    reqId: 'COMP-026',
    name: '4:1 MUX (1-Bit)',
    category: 'Multiplexers',
    description:
      'Combinational 4:1 1-bit multiplexer (s = (sel1 << 1) | sel0 selects a/b/c/d, 1 tick delay).',
    gridWidth: 3,
    gridHeight: 8,
    inputs: [
      ...makeNamedPins(['a', 'b', 'c', 'd'], 'input', 0, 1, 0),
      ...makeNamedPins(['sel0', 'sel1'], 'input', 0, 6, 4),
    ],
    outputs: [{ name: 'out', direction: 'output', index: 0, bitWidth: 1, localX: 3, localY: 4 }],
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'mux_4to1_4',
    reqId: 'COMP-027',
    name: '4:1 MUX (4-Bit)',
    category: 'Multiplexers',
    description:
      'Combinational 4:1 4-bit multiplexer (s = (sel1 << 1) | sel0 selects a/b/c/d 4-bit channel, 1 tick delay).',
    gridWidth: 4,
    gridHeight: 23,
    inputs: [
      ...makeBitPins('a', 'input', 0, 1, 0, 4),
      ...makeBitPins('b', 'input', 0, 6, 4, 4),
      ...makeBitPins('c', 'input', 0, 11, 8, 4),
      ...makeBitPins('d', 'input', 0, 16, 12, 4),
      ...makeNamedPins(['sel0', 'sel1'], 'input', 0, 21, 16),
    ],
    outputs: makeBitPins('out', 'output', 4, 9, 0, 4),
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'mux_4to1_8',
    reqId: 'COMP-044',
    name: '4:1 MUX (8-Bit)',
    category: 'Multiplexers',
    description:
      'Combinational 4:1 8-bit multiplexer (s = (sel1 << 1) | sel0 selects a/b/c/d 8-bit channel, 1 tick delay).',
    gridWidth: 5,
    gridHeight: 39,
    inputs: [
      ...makeBitPins('a', 'input', 0, 1, 0, 8),
      ...makeBitPins('b', 'input', 0, 10, 8, 8),
      ...makeBitPins('c', 'input', 0, 19, 16, 8),
      ...makeBitPins('d', 'input', 0, 28, 24, 8),
      ...makeNamedPins(['sel0', 'sel1'], 'input', 0, 37, 32),
    ],
    outputs: makeBitPins('out', 'output', 5, 15, 0, 8),
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'mux_8to1_1',
    reqId: 'COMP-045',
    name: '8:1 MUX (1-Bit)',
    category: 'Multiplexers',
    description:
      'Combinational 8:1 1-bit multiplexer (s = (sel2 << 2) | (sel1 << 1) | sel0 selects in0..in7, 1 tick delay).',
    gridWidth: 4,
    gridHeight: 13,
    inputs: [
      ...makeBitPins('in', 'input', 0, 1, 0, 8),
      ...makeNamedPins(['sel0', 'sel1', 'sel2'], 'input', 0, 10, 8),
    ],
    outputs: [{ name: 'out', direction: 'output', index: 0, bitWidth: 1, localX: 4, localY: 5 }],
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'dec_2to4',
    reqId: 'COMP-042',
    name: '2:4 Decoder',
    category: 'Multiplexers',
    description:
      'Combinational 2-to-4 binary decoder (when en = 1, drives y[(sel1 << 1) | sel0] = 1, 1 tick delay).',
    gridWidth: 4,
    gridHeight: 6,
    inputs: [
      { name: 'sel0', direction: 'input', index: 0, bitWidth: 1, localX: 0, localY: 2 },
      { name: 'sel1', direction: 'input', index: 1, bitWidth: 1, localX: 0, localY: 3 },
      { name: 'en', direction: 'input', index: 2, bitWidth: 1, localX: 0, localY: 5 },
    ],
    outputs: makeBitPins('y', 'output', 4, 1, 0, 4),
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'dec_3to8',
    reqId: 'COMP-043',
    name: '3:8 Decoder',
    category: 'Multiplexers',
    description:
      'Combinational 3-to-8 binary decoder (when en = 1, drives y[(sel2 << 2) | (sel1 << 1) | sel0] = 1, 1 tick delay).',
    gridWidth: 4,
    gridHeight: 10,
    inputs: [
      ...makeNamedPins(['sel0', 'sel1', 'sel2'], 'input', 0, 3, 0),
      { name: 'en', direction: 'input', index: 3, bitWidth: 1, localX: 0, localY: 8 },
    ],
    outputs: makeBitPins('y', 'output', 4, 1, 0, 8),
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'ff_d',
    reqId: 'COMP-011',
    name: 'D Flip-Flop',
    category: 'Sequential',
    gridWidth: 3,
    gridHeight: 3,
    inputs: [
      { name: 'd', direction: 'input', index: 0, bitWidth: 1, localX: 0, localY: 1 },
      { name: 'clk', direction: 'input', index: 1, bitWidth: 1, localX: 0, localY: 2 },
    ],
    outputs: FF_OUT_3X3,
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'ff_sr',
    reqId: 'COMP-012',
    name: 'SR Flip-Flop',
    category: 'Sequential',
    gridWidth: 3,
    gridHeight: 4,
    inputs: [
      { name: 's', direction: 'input', index: 0, bitWidth: 1, localX: 0, localY: 1 },
      { name: 'clk', direction: 'input', index: 1, bitWidth: 1, localX: 0, localY: 2 },
      { name: 'r', direction: 'input', index: 2, bitWidth: 1, localX: 0, localY: 3 },
    ],
    outputs: FF_OUT_3X4,
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'ff_jk',
    reqId: 'COMP-013',
    name: 'JK Flip-Flop',
    category: 'Sequential',
    gridWidth: 3,
    gridHeight: 4,
    inputs: [
      { name: 'j', direction: 'input', index: 0, bitWidth: 1, localX: 0, localY: 1 },
      { name: 'clk', direction: 'input', index: 1, bitWidth: 1, localX: 0, localY: 2 },
      { name: 'k', direction: 'input', index: 2, bitWidth: 1, localX: 0, localY: 3 },
    ],
    outputs: FF_OUT_3X4,
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'ff_t',
    reqId: 'COMP-014',
    name: 'T Flip-Flop',
    category: 'Sequential',
    gridWidth: 3,
    gridHeight: 3,
    inputs: [
      { name: 't', direction: 'input', index: 0, bitWidth: 1, localX: 0, localY: 1 },
      { name: 'clk', direction: 'input', index: 1, bitWidth: 1, localX: 0, localY: 2 },
    ],
    outputs: FF_OUT_3X3,
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'seq_latch_8',
    reqId: 'COMP-015',
    name: '8-Bit Latch',
    category: 'Sequential',
    gridWidth: 4,
    gridHeight: 11,
    inputs: [
      ...makeBitPins('d', 'input', 0, 1, 0, 8),
      { name: 'en', direction: 'input', index: 8, bitWidth: 1, localX: 0, localY: 10 },
    ],
    outputs: makeBitPins('q', 'output', 4, 1, 0, 8),
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'seq_counter_8',
    reqId: 'COMP-016',
    name: '8-Bit Counter',
    category: 'Sequential',
    gridWidth: 4,
    gridHeight: 9,
    inputs: [
      { name: 'clk', direction: 'input', index: 0, bitWidth: 1, localX: 0, localY: 3 },
      { name: 'rst', direction: 'input', index: 1, bitWidth: 1, localX: 0, localY: 5 },
    ],
    outputs: makeBitPins('q', 'output', 4, 1, 0, 8),
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'seq_roll_latch_8',
    reqId: 'COMP-022',
    name: 'Rolling 8-Bit Latch',
    category: 'Sequential',
    description:
      'Rising-edge 8-bit rolling latch with async rst, parallel load, dir (0=left, 1=right), and thru_c (0=circular, 1=9-bit via cin/cout).',
    gridWidth: 5,
    gridHeight: 16,
    inputs: [
      ...makeBitPins('d', 'input', 0, 1, 0, 8),
      ...makeNamedPins(['load', 'dir', 'cin', 'thru_c', 'clk', 'rst'], 'input', 0, 10, 8),
    ],
    outputs: [
      ...makeBitPins('q', 'output', 5, 1, 0, 8),
      { name: 'cout', direction: 'output', index: 8, bitWidth: 1, localX: 5, localY: 10 },
    ],
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'seq_reg_8',
    reqId: 'COMP-037',
    name: '8-Bit Register',
    category: 'Sequential',
    description:
      'Rising-edge 8-bit register with synchronous write-enable (we) and async active-high reset (rst).',
    gridWidth: 5,
    gridHeight: 13,
    inputs: [
      ...makeBitPins('d', 'input', 0, 1, 0, 8),
      ...makeNamedPins(['we', 'clk', 'rst'], 'input', 0, 10, 8),
    ],
    outputs: makeBitPins('q', 'output', 5, 1, 0, 8),
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'seq_reg_4',
    reqId: 'COMP-038',
    name: '4-Bit Register',
    category: 'Sequential',
    description:
      'Rising-edge 4-bit register with synchronous write-enable (we) and async active-high reset (rst).',
    gridWidth: 5,
    gridHeight: 9,
    inputs: [
      ...makeBitPins('d', 'input', 0, 1, 0, 4),
      ...makeNamedPins(['we', 'clk', 'rst'], 'input', 0, 6, 4),
    ],
    outputs: makeBitPins('q', 'output', 5, 1, 0, 4),
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'seq_pc_8',
    reqId: 'COMP-039',
    name: '8-Bit Program Counter',
    category: 'Sequential',
    description:
      'Rising-edge 8-bit program counter with async rst, parallel load, inc, and combinatorial cout (rst == 0 && load == 0 && inc == 1 && q == 0xFF).',
    gridWidth: 5,
    gridHeight: 14,
    inputs: [
      ...makeBitPins('d', 'input', 0, 1, 0, 8),
      ...makeNamedPins(['load', 'inc', 'clk', 'rst'], 'input', 0, 10, 8),
    ],
    outputs: [
      ...makeBitPins('q', 'output', 5, 1, 0, 8),
      { name: 'cout', direction: 'output', index: 8, bitWidth: 1, localX: 5, localY: 11 },
    ],
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'seq_regfile_4x8',
    reqId: 'COMP-040',
    name: '4x8 Register File',
    category: 'Sequential',
    description:
      '4x8-bit register file with 1 rising-edge write port (din0..7, wa0..1, we), async rst, and 2 combinatorial read ports (ra0..1 -> qa0..7, rb0..1 -> qb0..7).',
    gridWidth: 7,
    gridHeight: 22,
    inputs: [
      ...makeBitPins('din', 'input', 0, 1, 0, 8),
      ...makeBitPins('wa', 'input', 0, 10, 8, 2),
      { name: 'we', direction: 'input', index: 10, bitWidth: 1, localX: 0, localY: 12 },
      ...makeBitPins('ra', 'input', 0, 14, 11, 2),
      ...makeBitPins('rb', 'input', 0, 17, 13, 2),
      ...makeNamedPins(['clk', 'rst'], 'input', 0, 20, 15),
    ],
    outputs: [
      ...makeBitPins('qa', 'output', 7, 1, 0, 8),
      ...makeBitPins('qb', 'output', 7, 10, 8, 8),
    ],
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'seq_ring_4',
    reqId: 'COMP-041',
    name: '4-Phase Ring Counter',
    category: 'Sequential',
    description:
      '4-phase one-hot ring counter (t0..t3, initializes t0 = 1, advances on rising clk when halt = 0, async rst resets to t0 = 1).',
    gridWidth: 4,
    gridHeight: 6,
    inputs: [
      { name: 'clk', direction: 'input', index: 0, bitWidth: 1, localX: 0, localY: 1 },
      { name: 'halt', direction: 'input', index: 1, bitWidth: 1, localX: 0, localY: 3 },
      { name: 'rst', direction: 'input', index: 2, bitWidth: 1, localX: 0, localY: 4 },
    ],
    outputs: makeBitPins('t', 'output', 4, 1, 0, 4),
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'mem_rw_64k',
    reqId: 'COMP-035',
    name: '64 KiB R/W Memory',
    category: 'Memory',
    description:
      '64 KiB asynchronous-read / synchronous-write RAM/ROM (combinatorial read mem[a0..15] -> dout0..7 in 1 tick; rising clk with rw = 1 writes din0..7 with write-through unless readOnly).',
    gridWidth: 7,
    gridHeight: 30,
    inputs: [
      ...makeBitPins('a', 'input', 0, 1, 0, 16),
      ...makeBitPins('din', 'input', 0, 18, 16, 8),
      ...makeNamedPins(['rw', 'clk'], 'input', 0, 27, 24),
    ],
    outputs: makeBitPins('dout', 'output', 7, 10, 0, 8),
    hasInnerActuator: false,
    defaultParams: { readOnly: false },
  },
  {
    typeId: 'arith_adder_8',
    reqId: 'COMP-017',
    name: '8-Bit Adder',
    category: 'Arithmetic',
    gridWidth: 5,
    gridHeight: 20,
    inputs: [
      ...makeBitPins('a', 'input', 0, 1, 0, 8),
      ...makeBitPins('b', 'input', 0, 10, 8, 8),
      { name: 'cin', direction: 'input', index: 16, bitWidth: 1, localX: 0, localY: 19 },
    ],
    outputs: [
      ...makeBitPins('sum', 'output', 5, 6, 0, 8),
      { name: 'cout', direction: 'output', index: 8, bitWidth: 1, localX: 5, localY: 15 },
    ],
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'arith_alu_8',
    reqId: 'COMP-033',
    name: '8-Bit ALU',
    category: 'Arithmetic',
    description: ALU_DESCRIPTION,
    gridWidth: 6,
    gridHeight: 22,
    inputs: [
      ...makeBitPins('a', 'input', 0, 1, 0, 8),
      ...makeBitPins('b', 'input', 0, 10, 8, 8),
      ...makeBitPins('op', 'input', 0, 19, 16, 3),
    ],
    outputs: [
      ...makeBitPins('out', 'output', 6, 5, 0, 8),
      ...makeNamedPins(['zero', 'carry', 'neg', 'ovf'], 'output', 6, 14, 8),
    ],
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'io_button',
    reqId: 'COMP-007',
    name: 'Push Button',
    category: 'Inputs & Sources',
    gridWidth: 2,
    gridHeight: 2,
    inputs: [],
    outputs: SINGLE_OUTPUT_2X2,
    hasInnerActuator: true,
    defaultParams: {},
  },
  {
    typeId: 'io_switch',
    reqId: 'COMP-008',
    name: 'Toggle Switch',
    category: 'Inputs & Sources',
    gridWidth: 2,
    gridHeight: 2,
    inputs: [],
    outputs: SINGLE_OUTPUT_2X2,
    hasInnerActuator: true,
    defaultParams: { defaultState: 0 },
  },
  {
    typeId: 'io_clock',
    reqId: 'COMP-009',
    name: 'Clock Source',
    category: 'Inputs & Sources',
    gridWidth: 2,
    gridHeight: 2,
    inputs: [],
    outputs: SINGLE_OUTPUT_2X2,
    hasInnerActuator: false,
    defaultParams: { halfPeriodTicks: 10 },
  },
  {
    typeId: 'io_input_8',
    reqId: 'COMP-018',
    name: '8-Bit Input Config',
    category: 'Inputs & Sources',
    gridWidth: 5,
    gridHeight: 9,
    inputs: [],
    outputs: makeBitPins('out', 'output', 5, 1, 0, 8),
    hasInnerActuator: true,
    defaultParams: { value: 0, radix: 'dec' },
  },
  {
    typeId: 'io_ascii_input',
    reqId: 'COMP-046',
    name: 'ASCII Key Input',
    category: 'Inputs & Sources',
    description:
      'Interactive 8-bit ASCII keyboard input source (default 65 / 0x41 "A"; click keycap to capture keyboard presses onto out0..out7).',
    gridWidth: 5,
    gridHeight: 9,
    inputs: [],
    outputs: makeBitPins('out', 'output', 5, 1, 0, 8),
    hasInnerActuator: true,
    defaultParams: { value: 65 },
  },
  {
    typeId: 'io_const_1',
    reqId: 'COMP-047',
    name: 'Constant HIGH (1)',
    category: 'Inputs & Sources',
    description: 'Constant logic HIGH (1) tie-off rail.',
    gridWidth: 2,
    gridHeight: 2,
    inputs: [],
    outputs: SINGLE_OUTPUT_2X2,
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'io_led',
    reqId: 'COMP-010',
    name: 'LED',
    category: 'Indicators & Displays',
    gridWidth: 2,
    gridHeight: 2,
    inputs: SINGLE_INPUT_2X2,
    outputs: [],
    hasInnerActuator: false,
    defaultParams: { color: 'red' },
  },
  {
    typeId: 'io_7seg',
    reqId: 'COMP-019',
    name: '7-Segment Display',
    category: 'Indicators & Displays',
    gridWidth: 5,
    gridHeight: 9,
    inputs: makeNamedPins(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'dp'], 'input', 0, 1),
    outputs: [],
    hasInnerActuator: false,
    defaultParams: { color: 'red', activeLow: false },
  },
  {
    typeId: 'io_color_led',
    reqId: 'COMP-020',
    name: '8-Bit Color LED',
    category: 'Indicators & Displays',
    gridWidth: 4,
    gridHeight: 9,
    inputs: makeNamedPins(['b0', 'b1', 'g0', 'g1', 'g2', 'r0', 'r1', 'r2'], 'input', 0, 1),
    outputs: [],
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'io_scope_8',
    reqId: 'COMP-021',
    name: '8-Bit Scope',
    category: 'Indicators & Displays',
    gridWidth: 5,
    gridHeight: 9,
    inputs: makeBitPins('in', 'input', 0, 1, 0, 8),
    outputs: [],
    hasInnerActuator: false,
    defaultParams: { radix: 'dec', signed: false },
  },
  {
    typeId: 'io_ascii_display',
    reqId: 'COMP-034',
    name: 'ASCII Rolling Display',
    category: 'Indicators & Displays',
    description:
      '25-character rolling ASCII marquee (rising clk reads d0..d7: 0x00 = no-op, 0xFF = clear, printable 0x20..0x7E scrolls left; async rst clears).',
    gridWidth: 15,
    gridHeight: 12,
    inputs: [
      ...makeBitPins('d', 'input', 0, 1, 0, 8),
      ...makeNamedPins(['clk', 'rst'], 'input', 0, 10, 8),
    ],
    outputs: [],
    hasInnerActuator: false,
    defaultParams: {},
  },
  {
    typeId: 'io_dot_matrix_16',
    reqId: 'COMP-036',
    name: '16×16 Dot Matrix',
    category: 'Indicators & Displays',
    description:
      '256-pixel 16x16 raster LED display (rising clk writes val to row = a7:4, col = a3:0; async rst clears all pixels).',
    gridWidth: 14,
    gridHeight: 14,
    inputs: [
      ...makeBitPins('a', 'input', 0, 1, 0, 8),
      ...makeNamedPins(['val', 'clk', 'rst'], 'input', 0, 10, 8),
    ],
    outputs: [],
    hasInnerActuator: false,
    defaultParams: { color: 'red' },
  },
];

export const PORT_MARKER_CATALOG: readonly ComponentDescriptor[] = [
  {
    typeId: 'port_input',
    name: 'Input Port',
    category: 'Subcircuit Ports',
    gridWidth: 2,
    gridHeight: 2,
    inputs: [],
    outputs: SINGLE_OUTPUT_2X2,
    hasInnerActuator: false,
    isPortMarker: true,
    defaultParams: {},
  },
  {
    typeId: 'port_output',
    name: 'Output Port',
    category: 'Subcircuit Ports',
    gridWidth: 2,
    gridHeight: 2,
    inputs: SINGLE_INPUT_2X2,
    outputs: [],
    hasInnerActuator: false,
    isPortMarker: true,
    defaultParams: {},
  },
];

export const TUNNEL_CATALOG: readonly ComponentDescriptor[] = [
  {
    typeId: 'anno_tunnel',
    reqId: 'REQ-NET-008',
    name: 'Net Tunnel',
    category: 'Subcircuit Ports',
    description:
      'Named wire portal that electrically aliases all tunnels with matching trimmed case-sensitive label within the same schematic scope.',
    gridWidth: 2,
    gridHeight: 2,
    inputs: [{ name: 'io', direction: 'input', index: 0, bitWidth: 1, localX: 0, localY: 1 }],
    outputs: [],
    hasInnerActuator: false,
    defaultLabel: '',
    defaultParams: {},
  },
];

export const ANNOTATION_CATALOG: readonly ComponentDescriptor[] = [
  {
    typeId: 'anno_box',
    reqId: 'REQ-EDIT-009',
    name: 'Box',
    category: 'Annotations',
    gridWidth: 8,
    gridHeight: 6,
    inputs: [],
    outputs: [],
    hasInnerActuator: false,
    isAnnotation: true,
    defaultLabel: 'Group',
    defaultParams: { width: 8, height: 6, lineStyle: 'dashed' },
  },
  {
    typeId: 'anno_label',
    reqId: 'REQ-EDIT-009',
    name: 'Label',
    category: 'Annotations',
    gridWidth: 4,
    gridHeight: 1,
    inputs: [],
    outputs: [],
    hasInnerActuator: false,
    isAnnotation: true,
    defaultLabel: 'Label',
    defaultParams: { fontSize: 'md' },
  },
  {
    typeId: 'anno_note',
    reqId: 'REQ-EDIT-010',
    name: 'Note',
    category: 'Annotations',
    gridWidth: 2,
    gridHeight: 2,
    inputs: [],
    outputs: [],
    hasInnerActuator: false,
    isAnnotation: true,
    defaultLabel: 'Note',
    defaultParams: { text: '' },
  },
  {
    typeId: 'anno_inline_note',
    reqId: 'REQ-EDIT-010',
    name: 'Inline Note',
    category: 'Annotations',
    gridWidth: 10,
    gridHeight: 6,
    inputs: [],
    outputs: [],
    hasInnerActuator: false,
    isAnnotation: true,
    defaultLabel: 'Inline Note',
    defaultParams: { width: 10, height: 6, lineStyle: 'dashed', fontSize: 'sm', text: '' },
  },
];

const STATIC_CATALOG_BY_TYPE: ReadonlyMap<
  BuiltinComponentTypeId | PortMarkerTypeId | TunnelTypeId | AnnotationTypeId,
  ComponentDescriptor
> = new Map(
  [...BUILTIN_CATALOG, ...PORT_MARKER_CATALOG, ...TUNNEL_CATALOG, ...ANNOTATION_CATALOG].map(
    (desc) => [
      desc.typeId as BuiltinComponentTypeId | PortMarkerTypeId | TunnelTypeId | AnnotationTypeId,
      desc,
    ],
  ),
);

export function buildCustomIcDescriptor(def: SubcircuitDefinition): ComponentDescriptor {
  const maxPins = Math.max(def.inputs.length, def.outputs.length);
  const gridHeight = Math.max(2, maxPins + 1);

  const inputs: PinDescriptor[] = def.inputs.map((port, index) => ({
    name: port.name,
    direction: 'input',
    index,
    bitWidth: 1,
    localX: 0,
    localY: index + 1,
  }));

  const outputs: PinDescriptor[] = def.outputs.map((port, index) => ({
    name: port.name,
    direction: 'output',
    index,
    bitWidth: 1,
    localX: 4,
    localY: index + 1,
  }));

  return {
    typeId: def.typeId,
    reqId: 'REQ-NET-004',
    name: def.name,
    category: 'Custom ICs',
    gridWidth: 4,
    gridHeight,
    inputs,
    outputs,
    hasInnerActuator: false,
    isCustom: true,
    defaultParams: {},
  };
}

export function getComponentDescriptor(
  typeId: ComponentTypeId,
  customIcs?: CustomIcRegistry,
): ComponentDescriptor | undefined {
  if (isCustomComponentTypeId(typeId)) {
    const def = customIcs?.get(typeId);
    return def === undefined ? undefined : buildCustomIcDescriptor(def);
  }
  return STATIC_CATALOG_BY_TYPE.get(typeId);
}

export function getDefaultParams(typeId: ComponentTypeId): ComponentParams {
  if (isCustomComponentTypeId(typeId)) {
    return {};
  }
  const desc = STATIC_CATALOG_BY_TYPE.get(typeId);
  if (desc === undefined) {
    return {};
  }
  if (desc.defaultParams.initialChunks !== undefined) {
    return {
      ...desc.defaultParams,
      initialChunks: cloneMemoryChunks(desc.defaultParams.initialChunks),
    };
  }
  return { ...desc.defaultParams };
}

export function getDefaultLabel(typeId: ComponentTypeId): string {
  if (isCustomComponentTypeId(typeId)) {
    return '';
  }
  return STATIC_CATALOG_BY_TYPE.get(typeId)?.defaultLabel ?? '';
}

export function getComponentPinWorldPositions(
  comp: PlacedComponent,
  customIcs?: CustomIcRegistry,
): readonly ResolvedPinPosition[] {
  const desc = getComponentDescriptor(comp.typeId, customIcs);
  if (desc === undefined) {
    return [];
  }

  const w = desc.gridWidth;
  const h = desc.gridHeight;
  const allPins = [...desc.inputs, ...desc.outputs];

  return allPins.map((pin) => {
    let rx: number;
    let ry: number;
    switch (comp.rotation) {
      case 0:
        rx = pin.localX;
        ry = pin.localY;
        break;
      case 90:
        rx = h - pin.localY;
        ry = pin.localX;
        break;
      case 180:
        rx = w - pin.localX;
        ry = h - pin.localY;
        break;
      case 270:
        rx = pin.localY;
        ry = w - pin.localX;
        break;
    }
    return {
      name: pin.name,
      direction: pin.direction,
      index: pin.index,
      bitWidth: pin.bitWidth,
      x: asGridX(comp.x + rx),
      y: asGridY(comp.y + ry),
    };
  });
}

export function findOverlappingPinNames(
  schematic: SchematicDocument,
  comp: PlacedComponent,
  customIcs?: CustomIcRegistry,
  extraComponents: readonly PlacedComponent[] = [],
): readonly string[] {
  const pins = getComponentPinWorldPositions(comp, customIcs);
  if (pins.length === 0) {
    return [];
  }

  const otherPinCoords = new Set<string>();
  for (const other of schematic.components) {
    if (other.id === comp.id) {
      continue;
    }
    for (const otherPin of getComponentPinWorldPositions(other, customIcs)) {
      otherPinCoords.add(`${otherPin.x},${otherPin.y}`);
    }
  }
  for (const other of extraComponents) {
    if (other.id === comp.id) {
      continue;
    }
    for (const otherPin of getComponentPinWorldPositions(other, customIcs)) {
      otherPinCoords.add(`${otherPin.x},${otherPin.y}`);
    }
  }

  const overlapping = new Set<string>();
  for (const pin of pins) {
    if (otherPinCoords.has(`${pin.x},${pin.y}`)) {
      overlapping.add(pin.name);
      continue;
    }
    for (const wire of schematic.wires) {
      const hitsWire =
        wire.x1 === wire.x2 || wire.y1 === wire.y2
          ? pin.x >= Math.min(wire.x1, wire.x2) &&
            pin.x <= Math.max(wire.x1, wire.x2) &&
            pin.y >= Math.min(wire.y1, wire.y2) &&
            pin.y <= Math.max(wire.y1, wire.y2)
          : (pin.x === wire.x1 && pin.y === wire.y1) || (pin.x === wire.x2 && pin.y === wire.y2);
      if (hitsWire) {
        overlapping.add(pin.name);
        break;
      }
    }
  }

  return Array.from(overlapping);
}

export function normalizeCustomIcTypeId(displayName: string): CustomComponentTypeId {
  const slug = displayName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug.length === 0 ? 'custom_ic' : `custom_${slug}`;
}

export function getAllCatalogDescriptors(
  customIcs?: CustomIcRegistry,
): readonly ComponentDescriptor[] {
  const customDescriptors: ComponentDescriptor[] = [];
  if (customIcs !== undefined) {
    for (const def of customIcs.values()) {
      customDescriptors.push(buildCustomIcDescriptor(def));
    }
  }
  return [
    ...BUILTIN_CATALOG,
    ...PORT_MARKER_CATALOG,
    ...TUNNEL_CATALOG,
    ...ANNOTATION_CATALOG,
    ...customDescriptors,
  ];
}

export function searchCatalog(
  query: string,
  customIcs?: CustomIcRegistry,
): readonly ComponentDescriptor[] {
  const all = getAllCatalogDescriptors(customIcs);
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) {
    return all;
  }
  return all.filter(
    (desc) =>
      desc.name.toLowerCase().includes(needle) ||
      desc.category.toLowerCase().includes(needle) ||
      desc.typeId.toLowerCase().includes(needle) ||
      desc.reqId?.toLowerCase().includes(needle) === true,
  );
}
