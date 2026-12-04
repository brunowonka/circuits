import type { ComponentId, GridX, GridY, LogicLevel, SubcircuitId, WireId } from './ids';
import type { BuiltinComponentTypeId, MemoryChunkDto } from './netlist';

export type PortMarkerTypeId = 'port_input' | 'port_output';

export type TunnelTypeId = 'anno_tunnel';

export type AnnotationTypeId = 'anno_box' | 'anno_label' | 'anno_note' | 'anno_inline_note';

export type AnnotationLineStyle = 'dashed' | 'solid';

export type AnnotationFontSize = 'sm' | 'md' | 'lg';

export type CustomComponentTypeId = `custom_${string}`;

export type ComponentTypeId =
  | BuiltinComponentTypeId
  | PortMarkerTypeId
  | TunnelTypeId
  | AnnotationTypeId
  | CustomComponentTypeId;

export type RotationDeg = 0 | 90 | 180 | 270;

export type LedColor = 'red' | 'green' | 'yellow' | 'blue';

export type DisplayRadix = 'bin' | 'dec' | 'hex';

export type Radix = DisplayRadix;

export interface ComponentParams {
  readonly defaultState?: LogicLevel;
  readonly halfPeriodTicks?: number;
  readonly color?: LedColor;
  readonly value?: number;
  readonly radix?: DisplayRadix;
  readonly signed?: boolean;
  readonly activeLow?: boolean;
  readonly readOnly?: boolean;
  readonly initialChunks?: readonly MemoryChunkDto[];
  readonly width?: number;
  readonly height?: number;
  readonly lineStyle?: AnnotationLineStyle;
  readonly fontSize?: AnnotationFontSize;
  readonly text?: string;
  readonly pinned?: boolean;
}

export interface PlacedComponent {
  readonly id: ComponentId;
  readonly typeId: ComponentTypeId;
  readonly x: GridX;
  readonly y: GridY;
  readonly rotation: RotationDeg;
  readonly label: string;
  readonly params: ComponentParams;
  readonly isolatedPins?: readonly string[];
}

export function withComponentIsolatedPins(
  comp: PlacedComponent,
  isolatedPins: readonly string[] | undefined,
): PlacedComponent {
  const unique =
    isolatedPins === undefined
      ? []
      : Array.from(new Set(isolatedPins.filter((name) => name.trim().length > 0)));
  if (unique.length === 0) {
    if (!('isolatedPins' in comp)) {
      return comp;
    }
    return {
      id: comp.id,
      typeId: comp.typeId,
      x: comp.x,
      y: comp.y,
      rotation: comp.rotation,
      label: comp.label,
      params: comp.params,
    };
  }
  return {
    ...comp,
    isolatedPins: unique,
  };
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

const BUILTIN_TYPE_MAP: Readonly<Record<BuiltinComponentTypeId, true>> = {
  gate_not: true,
  gate_and: true,
  gate_nand: true,
  gate_or: true,
  gate_nor: true,
  gate_xor: true,
  gate_and_4: true,
  gate_and_8: true,
  gate_nor_4: true,
  gate_nor_8: true,
  gate_xnor: true,
  mux_2to1_1: true,
  mux_2to1_4: true,
  mux_2to1_8: true,
  mux_4to1_1: true,
  mux_4to1_4: true,
  mux_4to1_8: true,
  mux_8to1_1: true,
  dec_2to4: true,
  dec_3to8: true,
  ff_d: true,
  ff_sr: true,
  ff_jk: true,
  ff_t: true,
  seq_latch_8: true,
  seq_counter_8: true,
  seq_roll_latch_8: true,
  seq_reg_8: true,
  seq_reg_4: true,
  seq_pc_8: true,
  seq_regfile_4x8: true,
  seq_ring_4: true,
  arith_adder_8: true,
  arith_alu_8: true,
  mem_rw_64k: true,
  io_button: true,
  io_switch: true,
  io_clock: true,
  io_input_8: true,
  io_ascii_input: true,
  io_const_1: true,
  io_led: true,
  io_7seg: true,
  io_color_led: true,
  io_scope_8: true,
  io_ascii_display: true,
  io_dot_matrix_16: true,
};

const BUILTIN_TYPE_SET: ReadonlySet<string> = new Set<BuiltinComponentTypeId>(
  Object.keys(BUILTIN_TYPE_MAP) as BuiltinComponentTypeId[],
);

export function isBuiltinComponentTypeId(typeId: string): typeId is BuiltinComponentTypeId {
  return BUILTIN_TYPE_SET.has(typeId);
}

export function isPortMarkerTypeId(typeId: string): typeId is PortMarkerTypeId {
  return typeId === 'port_input' || typeId === 'port_output';
}

export function isTunnelTypeId(typeId: string): typeId is TunnelTypeId {
  return typeId === 'anno_tunnel';
}

export const MAX_NOTE_TEXT_LENGTH = 16_384;

export function isAnnotationTypeId(typeId: string): typeId is AnnotationTypeId {
  return (
    typeId === 'anno_box' ||
    typeId === 'anno_label' ||
    typeId === 'anno_note' ||
    typeId === 'anno_inline_note'
  );
}

export function isNoteAnnotationTypeId(typeId: string): typeId is 'anno_note' | 'anno_inline_note' {
  return typeId === 'anno_note' || typeId === 'anno_inline_note';
}

export function isResizableAnnotationTypeId(
  typeId: string,
): typeId is 'anno_box' | 'anno_inline_note' {
  return typeId === 'anno_box' || typeId === 'anno_inline_note';
}

export function normalizeNoteText(raw: string): string {
  const lf = raw.replace(/\r\n?/g, '\n');
  let out = '';
  let start = 0;
  for (let i = 0; i < lf.length; i++) {
    const code = lf.charCodeAt(i);
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a) || code === 0x7f) {
      if (i > start) {
        out += lf.slice(start, i);
      }
      start = i + 1;
    }
  }
  if (start === 0) {
    return lf;
  }
  return start < lf.length ? out + lf.slice(start) : out;
}

export function isCustomComponentTypeId(typeId: string): typeId is CustomComponentTypeId {
  return typeId.startsWith('custom_') && typeId.length > 'custom_'.length;
}

export const PINNABLE_IO_TYPE_IDS: ReadonlySet<BuiltinComponentTypeId> =
  new Set<BuiltinComponentTypeId>([
    'io_button',
    'io_switch',
    'io_input_8',
    'io_ascii_input',
    'io_led',
    'io_7seg',
    'io_color_led',
    'io_scope_8',
    'io_ascii_display',
    'io_dot_matrix_16',
  ]);

export function isPinnableIoType(typeId: string): boolean {
  return PINNABLE_IO_TYPE_IDS.has(typeId as BuiltinComponentTypeId);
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
