import { type GridX, type GridY, asGridX, asGridY } from './ids';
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
  type SubcircuitDefinition,
  isCustomComponentTypeId,
} from './schematic';

export type PaletteCategory =
  | 'Logic Gates'
  | 'Sequential'
  | 'Arithmetic'
  | 'Inputs & Sources'
  | 'Indicators & Displays'
  | 'Subcircuit Ports'
  | 'Annotations'
  | 'Custom ICs';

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
): readonly PinDescriptor[] {
  return names.map((name, index) => ({
    name,
    direction,
    index,
    bitWidth: 1,
    localX,
    localY: startY + index,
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
];

const STATIC_CATALOG_BY_TYPE: ReadonlyMap<
  BuiltinComponentTypeId | PortMarkerTypeId | AnnotationTypeId,
  ComponentDescriptor
> = new Map(
  [...BUILTIN_CATALOG, ...PORT_MARKER_CATALOG, ...ANNOTATION_CATALOG].map((desc) => [
    desc.typeId as BuiltinComponentTypeId | PortMarkerTypeId | AnnotationTypeId,
    desc,
  ]),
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
  return [...BUILTIN_CATALOG, ...PORT_MARKER_CATALOG, ...ANNOTATION_CATALOG, ...customDescriptors];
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
