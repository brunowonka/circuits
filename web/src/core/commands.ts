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
import {
  type ComponentParams,
  type ComponentTypeId,
  type LedColor,
  type PlacedComponent,
  type ProjectDocument,
  type RotationDeg,
  type SchematicDocument,
  type SubcircuitDefinition,
  type WireSegment,
  rotateRotationDeg,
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
  const component: PlacedComponent = {
    id: allocator.allocate(),
    typeId: input.typeId,
    x: input.x,
    y: input.y,
    rotation: input.rotation ?? 0,
    label: input.label ?? '',
    params: input.params ? { ...input.params } : {},
  };
  return new PlaceComponentCommand(component);
}

export class MoveComponentsCommand implements SchematicCommand {
  readonly name = 'MoveComponents';
  private readonly ids: ReadonlySet<ComponentId>;
  private readonly dx: number;
  private readonly dy: number;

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
    return {
      ...project,
      schematic: {
        ...project.schematic,
        components: project.schematic.components.map((comp) =>
          this.ids.has(comp.id)
            ? {
                ...comp,
                x: asGridX(comp.x + this.dx),
                y: asGridY(comp.y + this.dy),
              }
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
            ? {
                ...comp,
                x: asGridX(comp.x - this.dx),
                y: asGridY(comp.y - this.dy),
              }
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
        if (this.ids.has(comp.id)) {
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
          this.ids.has(comp.id)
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
      clonedComponents.push({
        id: allocator.allocate(),
        typeId: comp.typeId,
        x: asGridX(comp.x + offsetX),
        y: asGridY(comp.y + offsetY),
        rotation: comp.rotation,
        label: comp.label,
        params: { ...comp.params },
      });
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
  readonly label?: string;
  readonly rotation?: RotationDeg;
  readonly params?: ComponentParams;
}

interface PreviousComponentProps {
  readonly label: string;
  readonly rotation: RotationDeg;
  readonly params: ComponentParams;
}

function mergeComponentParams(base: ComponentParams, patch: ComponentParams): ComponentParams {
  const combined: Record<string, unknown> = { ...base, ...patch };
  const merged: {
    defaultState?: LogicLevel;
    halfPeriodTicks?: number;
    color?: LedColor;
  } = {};
  for (const [key, value] of Object.entries(combined)) {
    if (value !== undefined) {
      (merged as Record<string, unknown>)[key] = value;
    }
  }
  return merged;
}

export class UpdateComponentPropsCommand implements SchematicCommand {
  readonly name = 'UpdateComponentProps';
  private readonly componentId: ComponentId;
  private readonly patch: ComponentPropsPatch;
  private previous: PreviousComponentProps | null = null;

  constructor(componentId: ComponentId, patch: ComponentPropsPatch) {
    this.componentId = componentId;
    this.patch = patch;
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
          label: comp.label,
          rotation: comp.rotation,
          params: { ...comp.params },
        };
      }
      const nextLabel = this.patch.label !== undefined ? this.patch.label : comp.label;
      const nextRotation = this.patch.rotation !== undefined ? this.patch.rotation : comp.rotation;
      const nextParams =
        this.patch.params !== undefined
          ? mergeComponentParams(comp.params, this.patch.params)
          : comp.params;
      return {
        ...comp,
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
                label: prev.label,
                rotation: prev.rotation,
                params: { ...prev.params },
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
  private addedIds: ReadonlySet<WireId> | null = null;

  constructor(wires: readonly WireSegment[]) {
    this.wires = wires;
  }

  execute(project: ProjectDocument): ProjectDocument {
    if (this.wires.length === 0) {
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
    if (toAdd.length === 0) {
      return project;
    }
    return {
      ...project,
      schematic: {
        ...project.schematic,
        wires: [...project.schematic.wires, ...toAdd],
      },
    };
  }

  undo(project: ProjectDocument): ProjectDocument {
    const addedIds = this.addedIds;
    if (addedIds === null || addedIds.size === 0) {
      return project;
    }
    return {
      ...project,
      schematic: {
        ...project.schematic,
        wires: project.schematic.wires.filter((w) => !addedIds.has(w.id)),
      },
    };
  }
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
