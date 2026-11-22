import { type GridX, type GridY, asGridX, asGridY } from './ids';
import type { BuiltinComponentTypeId } from './netlist';
import {
  type ComponentParams,
  type ComponentTypeId,
  type CustomComponentTypeId,
  type CustomIcRegistry,
  type LedColor,
  type PlacedComponent,
  type PortMarkerTypeId,
  type SubcircuitDefinition,
  isCustomComponentTypeId,
} from './schematic';

export type PaletteCategory =
  | 'Logic Gates'
  | 'Inputs & Sources'
  | 'Indicators & Displays'
  | 'Subcircuit Ports'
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
  readonly isCustom?: boolean;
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

const STATIC_CATALOG_BY_TYPE: ReadonlyMap<
  BuiltinComponentTypeId | PortMarkerTypeId,
  ComponentDescriptor
> = new Map(
  [...BUILTIN_CATALOG, ...PORT_MARKER_CATALOG].map((desc) => [
    desc.typeId as BuiltinComponentTypeId | PortMarkerTypeId,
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
  return [...BUILTIN_CATALOG, ...PORT_MARKER_CATALOG, ...customDescriptors];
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
