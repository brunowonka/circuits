import {
  findOverlappingPinNames,
  getComponentPinWorldPositions,
  getDefaultLabel,
  getDefaultParams,
} from './catalog';
import {
  type ComponentId,
  type ComponentIdAllocator,
  type GridX,
  type GridY,
  type LogicLevel,
  type WireId,
  asGridX,
  asGridY,
} from './ids';
import { cloneMemoryChunks } from './memory';
import type { MemoryChunkDto } from './netlist';
import { type GridPoint, planWireSplitCommit } from './routing';
import { computeRubberBandPlan } from './rubberband';
import {
  type AnnotationFontSize,
  type AnnotationLineStyle,
  type ComponentParams,
  type ComponentTypeId,
  type CustomIcRegistry,
  type DisplayRadix,
  type LedColor,
  MAX_NOTE_TEXT_LENGTH,
  type PlacedComponent,
  type ProjectDocument,
  type RotationDeg,
  type SchematicDocument,
  type SubcircuitDefinition,
  type WireSegment,
  isAnnotationTypeId,
  isPinnableIoType,
  normalizeNoteText,
  rotateRotationDeg,
  withComponentIsolatedPins,
} from './schematic';

export interface SchematicCommand {
  readonly name: string;
  execute(project: ProjectDocument): ProjectDocument;
  undo(project: ProjectDocument): ProjectDocument;
}

export interface PlaceComponentInput {
  readonly typeId: ComponentTypeId;
  readonly x: GridX;
  readonly y: GridY;
  readonly rotation?: RotationDeg;
  readonly label?: string;
  readonly params?: ComponentParams;
  readonly isolatedPins?: readonly string[];
}

export class PlaceComponentCommand implements SchematicCommand {
  readonly name = 'PlaceComponent';
  readonly component: PlacedComponent;

  constructor(component: PlacedComponent) {
    this.component = component;
  }

  execute(project: ProjectDocument): ProjectDocument {
    return {
      ...project,
      schematic: {
        ...project.schematic,
        components: [...project.schematic.components, this.component],
      },
    };
  }

  undo(project: ProjectDocument): ProjectDocument {
    return {
      ...project,
      schematic: {
        ...project.schematic,
        components: project.schematic.components.filter((c) => c.id !== this.component.id),
      },
    };
  }
}

export function createPlaceComponentCommand(
  allocator: ComponentIdAllocator,
  input: PlaceComponentInput,
): PlaceComponentCommand {
  const isAnnotation = isAnnotationTypeId(input.typeId);
  let params = input.params
    ? mergeComponentParams({}, input.params)
    : isAnnotation
      ? getDefaultParams(input.typeId)
      : {};
  if (params.pinned === true && !isPinnableIoType(input.typeId)) {
    const { pinned: _omitPinned, ...rest } = params;
    params = rest;
  }
  const baseComponent: PlacedComponent = {
    id: allocator.allocate(),
    typeId: input.typeId,
    x: input.x,
    y: input.y,
    rotation: isAnnotation ? 0 : (input.rotation ?? 0),
    label: input.label ?? getDefaultLabel(input.typeId),
    params,
  };
  const component = isAnnotation
    ? baseComponent
    : withComponentIsolatedPins(baseComponent, input.isolatedPins);
  return new PlaceComponentCommand(component);
}

export class MoveComponentsCommand implements SchematicCommand {
  readonly name = 'MoveComponents';
  private readonly ids: ReadonlySet<ComponentId>;
  private readonly dx: number;
  private readonly dy: number;
  private previousIsolatedPins: Map<ComponentId, readonly string[] | undefined> | null = null;

  constructor(ids: readonly ComponentId[], dx: number, dy: number) {
    if (!Number.isSafeInteger(dx) || !Number.isSafeInteger(dy)) {
      throw new RangeError(`MoveComponentsCommand requires integer deltas, got (${dx}, ${dy})`);
    }
    this.ids = new Set(ids);
    this.dx = dx;
    this.dy = dy;
  }

  execute(project: ProjectDocument): ProjectDocument {
    if (this.ids.size === 0 || (this.dx === 0 && this.dy === 0)) {
      return project;
    }
    if (this.previousIsolatedPins === null) {
      const snapshot = new Map<ComponentId, readonly string[] | undefined>();
      for (const comp of project.schematic.components) {
        if (this.ids.has(comp.id)) {
          snapshot.set(
            comp.id,
            comp.isolatedPins !== undefined ? [...comp.isolatedPins] : undefined,
          );
        }
      }
      this.previousIsolatedPins = snapshot;
    }
    return {
      ...project,
      schematic: {
        ...project.schematic,
        components: project.schematic.components.map((comp) =>
          this.ids.has(comp.id)
            ? withComponentIsolatedPins(
                {
                  ...comp,
                  x: asGridX(comp.x + this.dx),
                  y: asGridY(comp.y + this.dy),
                },
                undefined,
              )
            : comp,
        ),
      },
    };
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.ids.size === 0 || (this.dx === 0 && this.dy === 0)) {
      return project;
    }
    return {
      ...project,
      schematic: {
        ...project.schematic,
        components: project.schematic.components.map((comp) =>
          this.ids.has(comp.id)
            ? withComponentIsolatedPins(
                {
                  ...comp,
                  x: asGridX(comp.x - this.dx),
                  y: asGridY(comp.y - this.dy),
                },
                this.previousIsolatedPins?.get(comp.id),
              )
            : comp,
        ),
      },
    };
  }
}

export class RotateComponentsCommand implements SchematicCommand {
  readonly name = 'RotateComponents';
  private readonly ids: ReadonlySet<ComponentId>;
  private readonly deltaDeg: 90 | -90 | 180 | 270;
  private previousRotations: Map<ComponentId, RotationDeg> | null = null;

  constructor(ids: readonly ComponentId[], deltaDeg: 90 | -90 | 180 | 270 = 90) {
    this.ids = new Set(ids);
    this.deltaDeg = deltaDeg;
  }

  execute(project: ProjectDocument): ProjectDocument {
    if (this.ids.size === 0) {
      return project;
    }
    if (this.previousRotations === null) {
      const snapshot = new Map<ComponentId, RotationDeg>();
      for (const comp of project.schematic.components) {
        if (this.ids.has(comp.id) && !isAnnotationTypeId(comp.typeId)) {
          snapshot.set(comp.id, comp.rotation);
        }
      }
      this.previousRotations = snapshot;
    }
    return {
      ...project,
      schematic: {
        ...project.schematic,
        components: project.schematic.components.map((comp) =>
          this.ids.has(comp.id) && !isAnnotationTypeId(comp.typeId)
            ? {
                ...comp,
                rotation: rotateRotationDeg(comp.rotation, this.deltaDeg),
              }
            : comp,
        ),
      },
    };
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.previousRotations === null || this.previousRotations.size === 0) {
      return project;
    }
    const prev = this.previousRotations;
    return {
      ...project,
      schematic: {
        ...project.schematic,
        components: project.schematic.components.map((comp) => {
          const oldRot = prev.get(comp.id);
          return oldRot !== undefined ? { ...comp, rotation: oldRot } : comp;
        }),
      },
    };
  }
}

export class DuplicateComponentsCommand implements SchematicCommand {
  readonly name = 'DuplicateComponents';
  readonly duplicatedComponents: readonly PlacedComponent[];
  readonly duplicatedWires: readonly WireSegment[];

  constructor(
    duplicatedComponents: readonly PlacedComponent[],
    duplicatedWires: readonly WireSegment[] = [],
  ) {
    this.duplicatedComponents = duplicatedComponents;
    this.duplicatedWires = duplicatedWires;
  }

  execute(project: ProjectDocument): ProjectDocument {
    if (this.duplicatedComponents.length === 0 && this.duplicatedWires.length === 0) {
      return project;
    }
    return {
      ...project,
      schematic: {
        components: [...project.schematic.components, ...this.duplicatedComponents],
        wires: [...project.schematic.wires, ...this.duplicatedWires],
      },
    };
  }

  undo(project: ProjectDocument): ProjectDocument {
    const compIds = new Set(this.duplicatedComponents.map((c) => c.id));
    const wireIds = new Set(this.duplicatedWires.map((w) => w.id));
    return {
      ...project,
      schematic: {
        components: project.schematic.components.filter((c) => !compIds.has(c.id)),
        wires: project.schematic.wires.filter((w) => !wireIds.has(w.id)),
      },
    };
  }
}

export interface DuplicateComponentsOptions {
  readonly offsetX?: number;
  readonly offsetY?: number;
  readonly wireIds?: readonly WireId[];
  readonly isolateOverlappingPins?: boolean;
  readonly customIcs?: CustomIcRegistry;
}

export function createDuplicateComponentsCommand(
  schematic: SchematicDocument,
  sourceIds: readonly ComponentId[],
  allocator: ComponentIdAllocator,
  createWireId: () => WireId,
  options: DuplicateComponentsOptions = {},
): DuplicateComponentsCommand {
  const offsetX = options.offsetX ?? 2;
  const offsetY = options.offsetY ?? 2;
  if (!Number.isSafeInteger(offsetX) || !Number.isSafeInteger(offsetY)) {
    throw new RangeError(
      `createDuplicateComponentsCommand requires integer offsets, got (${offsetX}, ${offsetY})`,
    );
  }
  const idSet = new Set(sourceIds);
  const clonedComponents: PlacedComponent[] = [];
  for (const comp of schematic.components) {
    if (idSet.has(comp.id)) {
      const baseComp: PlacedComponent = {
        id: allocator.allocate(),
        typeId: comp.typeId,
        x: asGridX(comp.x + offsetX),
        y: asGridY(comp.y + offsetY),
        rotation: isAnnotationTypeId(comp.typeId) ? 0 : comp.rotation,
        label: comp.label,
        params: mergeComponentParams({}, comp.params),
      };
      if (options.isolateOverlappingPins === true && !isAnnotationTypeId(baseComp.typeId)) {
        const isolatedPins = findOverlappingPinNames(
          schematic,
          baseComp,
          options.customIcs,
          clonedComponents,
        );
        clonedComponents.push(withComponentIsolatedPins(baseComp, isolatedPins));
      } else {
        clonedComponents.push(baseComp);
      }
    }
  }

  const clonedWires: WireSegment[] = [];
  if (options.wireIds !== undefined && options.wireIds.length > 0) {
    const wireIdSet = new Set(options.wireIds);
    for (const wire of schematic.wires) {
      if (wireIdSet.has(wire.id)) {
        clonedWires.push({
          id: createWireId(),
          x1: asGridX(wire.x1 + offsetX),
          y1: asGridY(wire.y1 + offsetY),
          x2: asGridX(wire.x2 + offsetX),
          y2: asGridY(wire.y2 + offsetY),
          bitWidth: 1,
        });
      }
    }
  }

  return new DuplicateComponentsCommand(clonedComponents, clonedWires);
}

interface IndexedSnapshot<T> {
  readonly index: number;
  readonly item: T;
}

function restoreIndexedItems<T>(
  current: readonly T[],
  removed: readonly IndexedSnapshot<T>[],
): T[] {
  const result = [...current];
  const sorted = [...removed].sort((a, b) => a.index - b.index);
  for (const entry of sorted) {
    const idx = Math.min(Math.max(0, entry.index), result.length);
    result.splice(idx, 0, entry.item);
  }
  return result;
}

export class DeleteComponentsCommand implements SchematicCommand {
  readonly name = 'DeleteComponents';
  private readonly componentIds: ReadonlySet<ComponentId>;
  private readonly wireIds: ReadonlySet<WireId>;
  private deletedComponents: IndexedSnapshot<PlacedComponent>[] | null = null;
  private deletedWires: IndexedSnapshot<WireSegment>[] | null = null;

  constructor(componentIds: readonly ComponentId[], wireIds: readonly WireId[] = []) {
    this.componentIds = new Set(componentIds);
    this.wireIds = new Set(wireIds);
  }

  execute(project: ProjectDocument): ProjectDocument {
    if (this.deletedComponents === null) {
      this.deletedComponents = [];
      project.schematic.components.forEach((comp, index) => {
        if (this.componentIds.has(comp.id)) {
          this.deletedComponents?.push({ index, item: comp });
        }
      });
    }
    if (this.deletedWires === null) {
      this.deletedWires = [];
      project.schematic.wires.forEach((wire, index) => {
        if (this.wireIds.has(wire.id)) {
          this.deletedWires?.push({ index, item: wire });
        }
      });
    }

    return {
      ...project,
      schematic: {
        components: project.schematic.components.filter((c) => !this.componentIds.has(c.id)),
        wires: project.schematic.wires.filter((w) => !this.wireIds.has(w.id)),
      },
    };
  }

  undo(project: ProjectDocument): ProjectDocument {
    return {
      ...project,
      schematic: {
        components:
          this.deletedComponents === null
            ? project.schematic.components
            : restoreIndexedItems(project.schematic.components, this.deletedComponents),
        wires:
          this.deletedWires === null
            ? project.schematic.wires
            : restoreIndexedItems(project.schematic.wires, this.deletedWires),
      },
    };
  }
}

export interface ComponentPropsPatch {
  readonly x?: GridX;
  readonly y?: GridY;
  readonly label?: string;
  readonly rotation?: RotationDeg;
  readonly params?: ComponentParams;
}

interface PreviousComponentProps {
  readonly x: GridX;
  readonly y: GridY;
  readonly label: string;
  readonly rotation: RotationDeg;
  readonly params: ComponentParams;
}

export function mergeComponentParams(
  base: ComponentParams,
  patch: ComponentParams,
): ComponentParams {
  const merged: {
    defaultState?: LogicLevel;
    halfPeriodTicks?: number;
    color?: LedColor;
    value?: number;
    radix?: DisplayRadix;
    signed?: boolean;
    activeLow?: boolean;
    readOnly?: boolean;
    initialChunks?: readonly MemoryChunkDto[];
    width?: number;
    height?: number;
    lineStyle?: AnnotationLineStyle;
    fontSize?: AnnotationFontSize;
    text?: string;
    pinned?: boolean;
  } = {};

  const defaultState = Object.hasOwn(patch, 'defaultState')
    ? patch.defaultState
    : base.defaultState;
  if (defaultState !== undefined) merged.defaultState = defaultState;

  const halfPeriodTicks = Object.hasOwn(patch, 'halfPeriodTicks')
    ? patch.halfPeriodTicks
    : base.halfPeriodTicks;
  if (halfPeriodTicks !== undefined) merged.halfPeriodTicks = halfPeriodTicks;

  const color = Object.hasOwn(patch, 'color') ? patch.color : base.color;
  if (color !== undefined) merged.color = color;

  const value = Object.hasOwn(patch, 'value') ? patch.value : base.value;
  if (value !== undefined) merged.value = value;

  const radix = Object.hasOwn(patch, 'radix') ? patch.radix : base.radix;
  if (radix !== undefined) merged.radix = radix;

  const signed = Object.hasOwn(patch, 'signed') ? patch.signed : base.signed;
  if (signed !== undefined) merged.signed = signed;

  const activeLow = Object.hasOwn(patch, 'activeLow') ? patch.activeLow : base.activeLow;
  if (activeLow !== undefined) merged.activeLow = activeLow;

  const readOnly = Object.hasOwn(patch, 'readOnly') ? patch.readOnly : base.readOnly;
  if (readOnly !== undefined) merged.readOnly = readOnly;

  const initialChunks = Object.hasOwn(patch, 'initialChunks')
    ? patch.initialChunks
    : base.initialChunks;
  if (initialChunks !== undefined && initialChunks.length > 0) {
    merged.initialChunks = cloneMemoryChunks(initialChunks);
  }

  const width = Object.hasOwn(patch, 'width') ? patch.width : base.width;
  if (width !== undefined) merged.width = width;

  const height = Object.hasOwn(patch, 'height') ? patch.height : base.height;
  if (height !== undefined) merged.height = height;

  const lineStyle = Object.hasOwn(patch, 'lineStyle') ? patch.lineStyle : base.lineStyle;
  if (lineStyle !== undefined) merged.lineStyle = lineStyle;

  const fontSize = Object.hasOwn(patch, 'fontSize') ? patch.fontSize : base.fontSize;
  if (fontSize !== undefined) merged.fontSize = fontSize;

  const text = Object.hasOwn(patch, 'text') ? patch.text : base.text;
  if (typeof text === 'string') {
    const normalized = normalizeNoteText(text);
    if (normalized.length > MAX_NOTE_TEXT_LENGTH) {
      const high = normalized.charCodeAt(MAX_NOTE_TEXT_LENGTH - 1);
      const low = normalized.charCodeAt(MAX_NOTE_TEXT_LENGTH);
      const cut =
        high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff
          ? MAX_NOTE_TEXT_LENGTH - 1
          : MAX_NOTE_TEXT_LENGTH;
      merged.text = normalized.slice(0, cut);
    } else {
      merged.text = normalized;
    }
  }

  const pinned = Object.hasOwn(patch, 'pinned') ? patch.pinned : base.pinned;
  if (pinned === true) merged.pinned = true;

  return merged;
}

function cloneParamsPatch(params: ComponentParams): ComponentParams {
  return params.initialChunks !== undefined
    ? { ...params, initialChunks: cloneMemoryChunks(params.initialChunks) }
    : { ...params };
}

export class UpdateComponentPropsCommand implements SchematicCommand {
  readonly name = 'UpdateComponentProps';
  private readonly componentId: ComponentId;
  private readonly patch: ComponentPropsPatch;
  private previous: PreviousComponentProps | null = null;

  constructor(componentId: ComponentId, patch: ComponentPropsPatch) {
    this.componentId = componentId;
    this.patch =
      patch.params !== undefined ? { ...patch, params: cloneParamsPatch(patch.params) } : patch;
  }

  execute(project: ProjectDocument): ProjectDocument {
    let found = false;
    const components = project.schematic.components.map((comp) => {
      if (comp.id !== this.componentId) {
        return comp;
      }
      found = true;
      if (this.previous === null) {
        this.previous = {
          x: comp.x,
          y: comp.y,
          label: comp.label,
          rotation: comp.rotation,
          params: mergeComponentParams({}, comp.params),
        };
      }
      const nextX = this.patch.x !== undefined ? asGridX(this.patch.x) : comp.x;
      const nextY = this.patch.y !== undefined ? asGridY(this.patch.y) : comp.y;
      const nextLabel = this.patch.label !== undefined ? this.patch.label : comp.label;
      const nextRotation = isAnnotationTypeId(comp.typeId)
        ? 0
        : this.patch.rotation !== undefined
          ? this.patch.rotation
          : comp.rotation;
      const nextParams =
        this.patch.params !== undefined
          ? mergeComponentParams(comp.params, this.patch.params)
          : comp.params;
      return {
        ...comp,
        x: nextX,
        y: nextY,
        label: nextLabel,
        rotation: nextRotation,
        params: nextParams,
      };
    });

    if (!found) {
      return project;
    }
    return {
      ...project,
      schematic: {
        ...project.schematic,
        components,
      },
    };
  }

  undo(project: ProjectDocument): ProjectDocument {
    const prev = this.previous;
    if (prev === null) {
      return project;
    }
    return {
      ...project,
      schematic: {
        ...project.schematic,
        components: project.schematic.components.map((comp) =>
          comp.id === this.componentId
            ? {
                ...comp,
                x: prev.x,
                y: prev.y,
                label: prev.label,
                rotation: prev.rotation,
                params: mergeComponentParams({}, prev.params),
              }
            : comp,
        ),
      },
    };
  }
}

export class AddWiresCommand implements SchematicCommand {
  readonly name = 'AddWires';
  private readonly wires: readonly WireSegment[];
  private readonly clearedPinsByComponent: ReadonlyMap<ComponentId, readonly string[]>;
  private addedIds: ReadonlySet<WireId> | null = null;
  private previousIsolatedPins: Map<ComponentId, readonly string[] | undefined> | null = null;

  constructor(
    wires: readonly WireSegment[],
    clearedPinsByComponent: ReadonlyMap<ComponentId, readonly string[]> = new Map(),
  ) {
    this.wires = wires;
    this.clearedPinsByComponent = clearedPinsByComponent;
  }

  execute(project: ProjectDocument): ProjectDocument {
    if (this.wires.length === 0 && this.clearedPinsByComponent.size === 0) {
      if (this.addedIds === null) {
        this.addedIds = new Set();
      }
      return project;
    }
    const existingIds = new Set(project.schematic.wires.map((w) => w.id));
    const toAdd: WireSegment[] = [];
    for (const wire of this.wires) {
      if (this.addedIds !== null && !this.addedIds.has(wire.id)) {
        continue;
      }
      if (!existingIds.has(wire.id)) {
        existingIds.add(wire.id);
        toAdd.push(wire);
      }
    }
    if (this.addedIds === null) {
      this.addedIds = new Set(toAdd.map((w) => w.id));
    }
    if (toAdd.length === 0 && this.clearedPinsByComponent.size === 0) {
      return project;
    }
    if (this.previousIsolatedPins === null && this.clearedPinsByComponent.size > 0) {
      const snapshot = new Map<ComponentId, readonly string[] | undefined>();
      for (const comp of project.schematic.components) {
        if (this.clearedPinsByComponent.has(comp.id)) {
          snapshot.set(
            comp.id,
            comp.isolatedPins !== undefined ? [...comp.isolatedPins] : undefined,
          );
        }
      }
      this.previousIsolatedPins = snapshot;
    }
    const nextComponents =
      this.clearedPinsByComponent.size === 0
        ? project.schematic.components
        : project.schematic.components.map((comp) => {
            const pinsToClear = this.clearedPinsByComponent.get(comp.id);
            if (pinsToClear === undefined || comp.isolatedPins === undefined) {
              return comp;
            }
            const clearSet = new Set(pinsToClear);
            const remaining = comp.isolatedPins.filter((name) => !clearSet.has(name));
            return withComponentIsolatedPins(comp, remaining);
          });
    return {
      ...project,
      schematic: {
        ...project.schematic,
        components: nextComponents,
        wires:
          toAdd.length === 0 ? project.schematic.wires : [...project.schematic.wires, ...toAdd],
      },
    };
  }

  undo(project: ProjectDocument): ProjectDocument {
    const addedIds = this.addedIds;
    const hasCleared = this.previousIsolatedPins !== null && this.previousIsolatedPins.size > 0;
    if ((addedIds === null || addedIds.size === 0) && !hasCleared) {
      return project;
    }
    const restoredComponents = !hasCleared
      ? project.schematic.components
      : project.schematic.components.map((comp) => {
          if (!this.previousIsolatedPins?.has(comp.id)) {
            return comp;
          }
          return withComponentIsolatedPins(comp, this.previousIsolatedPins.get(comp.id));
        });
    return {
      ...project,
      schematic: {
        ...project.schematic,
        components: restoredComponents,
        wires:
          addedIds === null || addedIds.size === 0
            ? project.schematic.wires
            : project.schematic.wires.filter((w) => !addedIds.has(w.id)),
      },
    };
  }
}

export interface CommitWireRouteOptions {
  readonly customIcs?: CustomIcRegistry;
  readonly pinPoints?: readonly GridPoint[];
  readonly routeEndpoints?: readonly GridPoint[];
}

function buildEndpointKeySet(endpoints: readonly GridPoint[]): Set<string> {
  const keys = new Set<string>();
  for (const pt of endpoints) {
    keys.add(`${pt.x},${pt.y}`);
  }
  return keys;
}

export function collectPinPointsForWireRoute(
  schematic: SchematicDocument,
  endpoints: readonly GridPoint[],
  customIcs?: CustomIcRegistry,
): readonly GridPoint[] {
  const endpointKeys = buildEndpointKeySet(endpoints);
  const pinPoints: GridPoint[] = [];
  for (const comp of schematic.components) {
    const isolatedSet =
      comp.isolatedPins !== undefined && comp.isolatedPins.length > 0
        ? new Set(comp.isolatedPins)
        : null;
    for (const pin of getComponentPinWorldPositions(comp, customIcs)) {
      if (
        isolatedSet === null ||
        !isolatedSet.has(pin.name) ||
        endpointKeys.has(`${pin.x},${pin.y}`)
      ) {
        pinPoints.push({ x: pin.x, y: pin.y });
      }
    }
  }
  return pinPoints;
}

export function collectClearedIsolatedPinsForEndpoints(
  schematic: SchematicDocument,
  endpoints: readonly GridPoint[],
  customIcs?: CustomIcRegistry,
): ReadonlyMap<ComponentId, readonly string[]> {
  const cleared = new Map<ComponentId, readonly string[]>();
  if (endpoints.length === 0) {
    return cleared;
  }
  const endpointKeys = buildEndpointKeySet(endpoints);
  for (const comp of schematic.components) {
    if (comp.isolatedPins === undefined || comp.isolatedPins.length === 0) {
      continue;
    }
    const isolatedSet = new Set(comp.isolatedPins);
    const pinsToClear: string[] = [];
    for (const pin of getComponentPinWorldPositions(comp, customIcs)) {
      if (isolatedSet.has(pin.name) && endpointKeys.has(`${pin.x},${pin.y}`)) {
        pinsToClear.push(pin.name);
      }
    }
    if (pinsToClear.length > 0) {
      cleared.set(comp.id, Array.from(new Set(pinsToClear)));
    }
  }
  return cleared;
}

export class CommitWireRouteCommand implements SchematicCommand {
  readonly name = 'CommitWireRoute';
  private readonly nextWires: readonly WireSegment[];
  private readonly clearedPinsByComponent: ReadonlyMap<ComponentId, readonly string[]>;
  private previousWires: readonly WireSegment[] | null = null;
  private previousIsolatedPins: Map<ComponentId, readonly string[] | undefined> | null = null;

  constructor(
    nextWires: readonly WireSegment[],
    clearedPinsByComponent: ReadonlyMap<ComponentId, readonly string[]> = new Map(),
  ) {
    this.nextWires = nextWires;
    this.clearedPinsByComponent = clearedPinsByComponent;
  }

  execute(project: ProjectDocument): ProjectDocument {
    if (this.previousWires === null) {
      this.previousWires = project.schematic.wires;
    }
    if (this.previousIsolatedPins === null && this.clearedPinsByComponent.size > 0) {
      const snapshot = new Map<ComponentId, readonly string[] | undefined>();
      for (const comp of project.schematic.components) {
        if (this.clearedPinsByComponent.has(comp.id)) {
          snapshot.set(
            comp.id,
            comp.isolatedPins !== undefined ? [...comp.isolatedPins] : undefined,
          );
        }
      }
      this.previousIsolatedPins = snapshot;
    }
    const nextComponents =
      this.clearedPinsByComponent.size === 0
        ? project.schematic.components
        : project.schematic.components.map((comp) => {
            const pinsToClear = this.clearedPinsByComponent.get(comp.id);
            if (pinsToClear === undefined || comp.isolatedPins === undefined) {
              return comp;
            }
            const clearSet = new Set(pinsToClear);
            const remaining = comp.isolatedPins.filter((name) => !clearSet.has(name));
            return withComponentIsolatedPins(comp, remaining);
          });
    return {
      ...project,
      schematic: {
        ...project.schematic,
        components: nextComponents,
        wires: [...this.nextWires],
      },
    };
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.previousWires === null) {
      return project;
    }
    const restoredComponents =
      this.previousIsolatedPins === null || this.previousIsolatedPins.size === 0
        ? project.schematic.components
        : project.schematic.components.map((comp) => {
            if (!this.previousIsolatedPins?.has(comp.id)) {
              return comp;
            }
            return withComponentIsolatedPins(comp, this.previousIsolatedPins.get(comp.id));
          });
    return {
      ...project,
      schematic: {
        ...project.schematic,
        components: restoredComponents,
        wires: [...this.previousWires],
      },
    };
  }
}

export function createCommitWireRouteCommand(
  schematic: SchematicDocument,
  newSegments: readonly WireSegment[],
  createWireId: () => WireId,
  options: CommitWireRouteOptions = {},
): CommitWireRouteCommand {
  const routeEndpoints = options.routeEndpoints;
  const pinPoints: readonly GridPoint[] =
    options.pinPoints !== undefined
      ? options.pinPoints
      : routeEndpoints !== undefined
        ? collectPinPointsForWireRoute(schematic, routeEndpoints, options.customIcs)
        : schematic.components.flatMap((comp) =>
            getComponentPinWorldPositions(comp, options.customIcs).map((pin) => ({
              x: pin.x,
              y: pin.y,
            })),
          );
  const clearedPinsByComponent =
    routeEndpoints !== undefined
      ? collectClearedIsolatedPinsForEndpoints(schematic, routeEndpoints, options.customIcs)
      : new Map<ComponentId, readonly string[]>();
  const plan = planWireSplitCommit(schematic.wires, newSegments, createWireId, { pinPoints });
  return new CommitWireRouteCommand(plan.nextWires, clearedPinsByComponent);
}

export class MoveWithRubberBandCommand implements SchematicCommand {
  readonly name = 'MoveWithRubberBand';
  private readonly ids: ReadonlySet<ComponentId>;
  private readonly dx: number;
  private readonly dy: number;
  private readonly nextWires: readonly WireSegment[];
  private previousWires: readonly WireSegment[] | null = null;
  private previousIsolatedPins: Map<ComponentId, readonly string[] | undefined> | null = null;

  constructor(
    ids: readonly ComponentId[],
    dx: number,
    dy: number,
    nextWires: readonly WireSegment[],
  ) {
    if (!Number.isSafeInteger(dx) || !Number.isSafeInteger(dy)) {
      throw new RangeError(`MoveWithRubberBandCommand requires integer deltas, got (${dx}, ${dy})`);
    }
    this.ids = new Set(ids);
    this.dx = dx;
    this.dy = dy;
    this.nextWires = nextWires;
  }

  execute(project: ProjectDocument): ProjectDocument {
    if (this.ids.size === 0 || (this.dx === 0 && this.dy === 0)) {
      return project;
    }
    if (this.previousWires === null) {
      this.previousWires = project.schematic.wires;
    }
    if (this.previousIsolatedPins === null) {
      const snapshot = new Map<ComponentId, readonly string[] | undefined>();
      for (const comp of project.schematic.components) {
        if (this.ids.has(comp.id)) {
          snapshot.set(
            comp.id,
            comp.isolatedPins !== undefined ? [...comp.isolatedPins] : undefined,
          );
        }
      }
      this.previousIsolatedPins = snapshot;
    }
    return {
      ...project,
      schematic: {
        components: project.schematic.components.map((comp) =>
          this.ids.has(comp.id)
            ? withComponentIsolatedPins(
                {
                  ...comp,
                  x: asGridX(comp.x + this.dx),
                  y: asGridY(comp.y + this.dy),
                },
                undefined,
              )
            : comp,
        ),
        wires: [...this.nextWires],
      },
    };
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.ids.size === 0 || (this.dx === 0 && this.dy === 0) || this.previousWires === null) {
      return project;
    }
    return {
      ...project,
      schematic: {
        components: project.schematic.components.map((comp) =>
          this.ids.has(comp.id)
            ? withComponentIsolatedPins(
                {
                  ...comp,
                  x: asGridX(comp.x - this.dx),
                  y: asGridY(comp.y - this.dy),
                },
                this.previousIsolatedPins?.get(comp.id),
              )
            : comp,
        ),
        wires: [...this.previousWires],
      },
    };
  }
}

export function createMoveWithRubberBandCommand(
  schematic: SchematicDocument,
  ids: readonly ComponentId[],
  dx: number,
  dy: number,
  customIcs: CustomIcRegistry | undefined,
  createWireId: () => WireId,
): MoveWithRubberBandCommand {
  if (!Number.isSafeInteger(dx) || !Number.isSafeInteger(dy)) {
    throw new RangeError(
      `createMoveWithRubberBandCommand requires integer deltas, got (${dx}, ${dy})`,
    );
  }
  if (ids.length === 0 || (dx === 0 && dy === 0)) {
    return new MoveWithRubberBandCommand(ids, dx, dy, schematic.wires);
  }
  const plan = computeRubberBandPlan(schematic, ids, dx, dy, customIcs, createWireId);
  return new MoveWithRubberBandCommand(ids, dx, dy, plan.nextWires);
}

function isPointOnSegmentForSelection(px: number, py: number, seg: WireSegment): boolean {
  if (seg.x1 === seg.x2 || seg.y1 === seg.y2) {
    const minX = Math.min(seg.x1, seg.x2);
    const maxX = Math.max(seg.x1, seg.x2);
    const minY = Math.min(seg.y1, seg.y2);
    const maxY = Math.max(seg.y1, seg.y2);
    return px >= minX && px <= maxX && py >= minY && py <= maxY;
  }
  return (px === seg.x1 && py === seg.y1) || (px === seg.x2 && py === seg.y2);
}

function segmentsConnectForSelection(a: WireSegment, b: WireSegment): boolean {
  const aOrth = a.x1 === a.x2 || a.y1 === a.y2;
  const bOrth = b.x1 === b.x2 || b.y1 === b.y2;
  if (aOrth && bOrth) {
    return (
      isPointOnSegmentForSelection(a.x1, a.y1, b) ||
      isPointOnSegmentForSelection(a.x2, a.y2, b) ||
      isPointOnSegmentForSelection(b.x1, b.y1, a) ||
      isPointOnSegmentForSelection(b.x2, b.y2, a)
    );
  }
  return (
    (a.x1 === b.x1 && a.y1 === b.y1) ||
    (a.x1 === b.x2 && a.y1 === b.y2) ||
    (a.x2 === b.x1 && a.y2 === b.y1) ||
    (a.x2 === b.x2 && a.y2 === b.y2)
  );
}

/**
 * Collects wire IDs wholly internal to `componentIds` (connected wire clusters touching >= 1
 * selected component pin and 0 unselected component pins), unioned with `explicitWireIds`.
 * Unbroken perpendicular crossovers never bridge clusters.
 */
export function collectInternalWireIds(
  schematic: SchematicDocument,
  componentIds: readonly ComponentId[],
  explicitWireIds: readonly WireId[] = [],
  customIcs?: CustomIcRegistry,
): readonly WireId[] {
  const selectedCompSet = new Set(componentIds);
  const explicitSet = new Set(explicitWireIds);

  const selectedPins: GridPoint[] = [];
  const selectedPinKeys = new Set<string>();
  const unselectedPins: GridPoint[] = [];
  const unselectedPinKeys = new Set<string>();

  for (const comp of schematic.components) {
    const pins = getComponentPinWorldPositions(comp, customIcs);
    const isSelected = selectedCompSet.has(comp.id);
    for (const pin of pins) {
      const key = `${pin.x},${pin.y}`;
      if (isSelected) {
        if (!selectedPinKeys.has(key)) {
          selectedPinKeys.add(key);
          selectedPins.push({ x: pin.x, y: pin.y });
        }
      } else if (!unselectedPinKeys.has(key)) {
        unselectedPinKeys.add(key);
        unselectedPins.push({ x: pin.x, y: pin.y });
      }
    }
  }

  const wires = schematic.wires;
  const parent = wires.map((_, idx) => idx);
  const find = (x: number): number => {
    let curr = x;
    while (true) {
      const p = parent[curr];
      if (p === undefined || p === curr) break;
      const gp = parent[p];
      if (gp !== undefined) parent[curr] = gp;
      curr = p;
    }
    return curr;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  for (let i = 0; i < wires.length; i++) {
    const a = wires[i];
    if (a === undefined) continue;
    for (let j = i + 1; j < wires.length; j++) {
      const b = wires[j];
      if (b === undefined) continue;
      if (segmentsConnectForSelection(a, b)) {
        union(i, j);
      }
    }
  }

  const clusterFlags = new Map<number, { hasSelectedPin: boolean; hasUnselectedPin: boolean }>();
  for (let i = 0; i < wires.length; i++) {
    const w = wires[i];
    if (w === undefined) continue;
    const root = find(i);
    let flags = clusterFlags.get(root);
    if (flags === undefined) {
      flags = { hasSelectedPin: false, hasUnselectedPin: false };
      clusterFlags.set(root, flags);
    }
    if (!flags.hasSelectedPin) {
      for (const pin of selectedPins) {
        if (isPointOnSegmentForSelection(pin.x, pin.y, w)) {
          flags.hasSelectedPin = true;
          break;
        }
      }
    }
    if (!flags.hasUnselectedPin) {
      for (const pin of unselectedPins) {
        if (isPointOnSegmentForSelection(pin.x, pin.y, w)) {
          flags.hasUnselectedPin = true;
          break;
        }
      }
    }
  }

  const result: WireId[] = [];
  const seen = new Set<WireId>();
  for (let i = 0; i < wires.length; i++) {
    const w = wires[i];
    if (w === undefined || seen.has(w.id)) continue;
    const flags = clusterFlags.get(find(i));
    const isInternal = Boolean(flags?.hasSelectedPin && !flags.hasUnselectedPin);
    if (explicitSet.has(w.id) || isInternal) {
      seen.add(w.id);
      result.push(w.id);
    }
  }

  return result;
}

export class RenameProjectCommand implements SchematicCommand {
  readonly name = 'RenameProject';
  private readonly newTitle: string;
  private previousTitle: string | null = null;

  constructor(title: string) {
    this.newTitle = title;
  }

  execute(project: ProjectDocument): ProjectDocument {
    if (this.previousTitle === null) {
      this.previousTitle = project.title;
    }
    return {
      ...project,
      title: this.newTitle,
    };
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.previousTitle === null) {
      return project;
    }
    return {
      ...project,
      title: this.previousTitle,
    };
  }
}

export class SaveCustomIcCommand implements SchematicCommand {
  readonly name = 'SaveCustomIc';
  private readonly definition: SubcircuitDefinition;
  private previousEntry: IndexedSnapshot<SubcircuitDefinition> | null | undefined = undefined;

  constructor(definition: SubcircuitDefinition) {
    this.definition = definition;
  }

  execute(project: ProjectDocument): ProjectDocument {
    const existingIdx = project.customIcs.findIndex((ic) => ic.typeId === this.definition.typeId);
    if (this.previousEntry === undefined) {
      if (existingIdx >= 0) {
        const existing = project.customIcs[existingIdx];
        this.previousEntry = existing !== undefined ? { index: existingIdx, item: existing } : null;
      } else {
        this.previousEntry = null;
      }
    }

    const nextCustomIcs =
      existingIdx >= 0
        ? project.customIcs.map((ic, idx) => (idx === existingIdx ? this.definition : ic))
        : [...project.customIcs, this.definition];

    return {
      ...project,
      customIcs: nextCustomIcs,
    };
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.previousEntry === undefined) {
      return project;
    }
    if (this.previousEntry === null) {
      return {
        ...project,
        customIcs: project.customIcs.filter((ic) => ic.typeId !== this.definition.typeId),
      };
    }
    const prev = this.previousEntry;
    return {
      ...project,
      customIcs: project.customIcs.map((ic) =>
        ic.typeId === this.definition.typeId ? prev.item : ic,
      ),
    };
  }
}

export class CommandHistory {
  private readonly maxEntries: number;
  private readonly past: SchematicCommand[] = [];
  private readonly future: SchematicCommand[] = [];

  constructor(maxEntries = 100) {
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new RangeError(`CommandHistory maxEntries must be integer >= 1, got ${maxEntries}`);
    }
    this.maxEntries = maxEntries;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  get undoDepth(): number {
    return this.past.length;
  }

  get redoDepth(): number {
    return this.future.length;
  }

  execute(command: SchematicCommand, project: ProjectDocument): ProjectDocument {
    const nextProject = command.execute(project);
    this.past.push(command);
    if (this.past.length > this.maxEntries) {
      this.past.shift();
    }
    this.future.length = 0;
    return nextProject;
  }

  undo(project: ProjectDocument): ProjectDocument | null {
    const command = this.past.pop();
    if (command === undefined) {
      return null;
    }
    const prevProject = command.undo(project);
    this.future.push(command);
    return prevProject;
  }

  redo(project: ProjectDocument): ProjectDocument | null {
    const command = this.future.pop();
    if (command === undefined) {
      return null;
    }
    const nextProject = command.execute(project);
    this.past.push(command);
    if (this.past.length > this.maxEntries) {
      this.past.shift();
    }
    return nextProject;
  }

  clear(): void {
    this.past.length = 0;
    this.future.length = 0;
  }
}
