import type { ComponentId, GridX, GridY, LogicLevel, SubcircuitId, WireId } from './ids';
import type { BuiltinComponentTypeId } from './netlist';

export type PortMarkerTypeId = 'port_input' | 'port_output';

export type CustomComponentTypeId = `custom_${string}`;

export type ComponentTypeId = BuiltinComponentTypeId | PortMarkerTypeId | CustomComponentTypeId;

export type RotationDeg = 0 | 90 | 180 | 270;

export type LedColor = 'red' | 'green' | 'yellow' | 'blue';

export interface ComponentParams {
  readonly defaultState?: LogicLevel;
  readonly halfPeriodTicks?: number;
  readonly color?: LedColor;
}

export interface PlacedComponent {
  readonly id: ComponentId;
  readonly typeId: ComponentTypeId;
  readonly x: GridX;
  readonly y: GridY;
  readonly rotation: RotationDeg;
  readonly label: string;
  readonly params: ComponentParams;
}

export interface WireSegment {
  readonly id: WireId;
  readonly x1: GridX;
  readonly y1: GridY;
  readonly x2: GridX;
  readonly y2: GridY;
  readonly bitWidth: 1;
}

export interface SchematicDocument {
  readonly components: readonly PlacedComponent[];
  readonly wires: readonly WireSegment[];
}

export interface PortDescriptor {
  readonly name: string;
  readonly direction: 'input' | 'output';
  readonly x: GridX;
  readonly y: GridY;
  readonly bitWidth: 1;
}

export interface SubcircuitDefinition {
  readonly id: SubcircuitId;
  readonly typeId: CustomComponentTypeId;
  readonly name: string;
  readonly inputs: readonly PortDescriptor[];
  readonly outputs: readonly PortDescriptor[];
  readonly schematic: SchematicDocument;
  readonly updatedAt: string;
}

export type CustomIcRegistry = ReadonlyMap<CustomComponentTypeId, SubcircuitDefinition>;

export interface ProjectDocument {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly title: string;
  readonly schematic: SchematicDocument;
  readonly customIcs: readonly SubcircuitDefinition[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

const BUILTIN_TYPE_SET: ReadonlySet<string> = new Set<BuiltinComponentTypeId>([
  'gate_not',
  'gate_and',
  'gate_nand',
  'gate_or',
  'gate_nor',
  'gate_xor',
  'io_button',
  'io_switch',
  'io_clock',
  'io_led',
]);

export function isBuiltinComponentTypeId(typeId: string): typeId is BuiltinComponentTypeId {
  return BUILTIN_TYPE_SET.has(typeId);
}

export function isPortMarkerTypeId(typeId: string): typeId is PortMarkerTypeId {
  return typeId === 'port_input' || typeId === 'port_output';
}

export function isCustomComponentTypeId(typeId: string): typeId is CustomComponentTypeId {
  return typeId.startsWith('custom_') && typeId.length > 'custom_'.length;
}

export function createEmptySchematic(): SchematicDocument {
  return {
    components: [],
    wires: [],
  };
}

export function createEmptyProject(
  id: string,
  title = 'Untitled Circuit',
  nowIso: string = new Date().toISOString(),
): ProjectDocument {
  return {
    schemaVersion: 1,
    id,
    title,
    schematic: createEmptySchematic(),
    customIcs: [],
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export function createCustomIcRegistry(
  defs: Iterable<SubcircuitDefinition> = [],
): CustomIcRegistry {
  const map = new Map<CustomComponentTypeId, SubcircuitDefinition>();
  for (const def of defs) {
    map.set(def.typeId, def);
  }
  return map;
}

export function getMaxComponentId(
  schematic: SchematicDocument,
  customIcs: Iterable<SubcircuitDefinition> = [],
): ComponentId | null {
  let maxId: ComponentId | null = null;
  for (const comp of schematic.components) {
    if (maxId === null || comp.id > maxId) {
      maxId = comp.id;
    }
  }
  for (const ic of customIcs) {
    for (const comp of ic.schematic.components) {
      if (maxId === null || comp.id > maxId) {
        maxId = comp.id;
      }
    }
  }
  return maxId;
}

export function rotateRotationDeg(current: RotationDeg, delta: 90 | -90 | 180 | 270): RotationDeg {
  const normalized = (((current + delta) % 360) + 360) % 360;
  if (normalized === 0 || normalized === 90 || normalized === 180 || normalized === 270) {
    return normalized;
  }
  return 0;
}
