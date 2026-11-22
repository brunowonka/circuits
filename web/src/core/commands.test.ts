import { describe, expect, it } from 'vitest';
import {
  AddWiresCommand,
  CommandHistory,
  DeleteComponentsCommand,
  MoveComponentsCommand,
  RenameProjectCommand,
  RotateComponentsCommand,
  SaveCustomIcCommand,
  UpdateComponentPropsCommand,
  createDuplicateComponentsCommand,
  createPlaceComponentCommand,
} from './commands';
import { ComponentIdAllocator, asGridX, asGridY, asSubcircuitId, asWireId } from './ids';
import {
  type ProjectDocument,
  type SubcircuitDefinition,
  createEmptyProject,
  createEmptySchematic,
} from './schematic';

describe('core commands & bounded CommandHistory', () => {
  it('preserves monotonic ComponentId across Place -> Undo -> Redo and Delete -> Undo', () => {
    const allocator = new ComponentIdAllocator();
    const history = new CommandHistory();
    let project = createEmptyProject('p1', 'Test', '2026-11-22T00:00:00Z');

    const place1 = createPlaceComponentCommand(allocator, {
      typeId: 'io_switch',
      x: asGridX(2),
      y: asGridY(4),
      params: { defaultState: 1 },
    });
    project = history.execute(place1, project);
    expect(project.schematic.components).toHaveLength(1);
    const id1 = project.schematic.components[0]?.id;
    expect(id1).toBe(1);

    const place2 = createPlaceComponentCommand(allocator, {
      typeId: 'io_led',
      x: asGridX(8),
      y: asGridY(4),
      params: { color: 'green' },
    });
    project = history.execute(place2, project);
    expect(project.schematic.components[1]?.id).toBe(2);

    // Undo place2, then redo -> exact same id (2), allocator does not regress
    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.components).toHaveLength(1);
    expect(allocator.peekNextRaw()).toBe(3);

    project = history.redo(project) as ProjectDocument;
    expect(project.schematic.components[1]?.id).toBe(2);

    // Delete both and undo -> exact original IDs restored
    if (id1 === undefined) throw new Error('expected id1');
    const del = new DeleteComponentsCommand([id1]);
    project = history.execute(del, project);
    expect(project.schematic.components.map((c) => c.id)).toEqual([2]);

    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.components.map((c) => c.id)).toEqual([1, 2]);
  });

  it('executes and undoes Move, Rotate, Duplicate, UpdateProps, AddWires, Rename, SaveCustomIc', () => {
    const allocator = new ComponentIdAllocator();
    const history = new CommandHistory();
    let wireSeq = 0;
    const nextWireId = () => asWireId(`w-${++wireSeq}`);

    let project = createEmptyProject('p1', 'Initial', '2026-11-22T00:00:00Z');
    const place = createPlaceComponentCommand(allocator, {
      typeId: 'gate_not',
      x: asGridX(4),
      y: asGridY(6),
      label: 'INV1',
    });
    project = history.execute(place, project);
    const compId = place.component.id;

    // Move
    project = history.execute(new MoveComponentsCommand([compId], 3, -2), project);
    expect(project.schematic.components[0]).toMatchObject({ x: 7, y: 4 });
    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.components[0]).toMatchObject({ x: 4, y: 6 });

    // Rotate
    project = history.execute(new RotateComponentsCommand([compId], 90), project);
    expect(project.schematic.components[0]?.rotation).toBe(90);
    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.components[0]?.rotation).toBe(0);

    // UpdateComponentProps
    project = history.execute(
      new UpdateComponentPropsCommand(compId, { label: 'INV_A', rotation: 180 }),
      project,
    );
    expect(project.schematic.components[0]).toMatchObject({ label: 'INV_A', rotation: 180 });
    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.components[0]).toMatchObject({ label: 'INV1', rotation: 0 });

    // AddWires
    const wire = {
      id: nextWireId(),
      x1: asGridX(6),
      y1: asGridY(7),
      x2: asGridX(10),
      y2: asGridY(7),
      bitWidth: 1 as const,
    };
    project = history.execute(new AddWiresCommand([wire]), project);
    expect(project.schematic.wires).toHaveLength(1);

    // Duplicate (component + wire)
    const dup = createDuplicateComponentsCommand(
      project.schematic,
      [compId],
      allocator,
      nextWireId,
      { offsetX: 2, offsetY: 2, wireIds: [wire.id] },
    );
    project = history.execute(dup, project);
    expect(project.schematic.components).toHaveLength(2);
    expect(project.schematic.components[1]?.id).toBe(2);
    expect(project.schematic.wires).toHaveLength(2);
    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.components).toHaveLength(1);
    expect(project.schematic.wires).toHaveLength(1);
    project = history.redo(project) as ProjectDocument;
    expect(project.schematic.components[1]?.id).toBe(2);

    // RenameProject
    project = history.execute(new RenameProjectCommand('Renamed'), project);
    expect(project.title).toBe('Renamed');
    project = history.undo(project) as ProjectDocument;
    expect(project.title).toBe('Initial');

    // SaveCustomIc
    const icDef: SubcircuitDefinition = {
      id: asSubcircuitId('ic-1'),
      typeId: 'custom_inv',
      name: 'Inv',
      inputs: [],
      outputs: [],
      schematic: createEmptySchematic(),
      updatedAt: '2026-11-22T00:00:00Z',
    };
    project = history.execute(new SaveCustomIcCommand(icDef), project);
    expect(project.customIcs).toHaveLength(1);
    project = history.undo(project) as ProjectDocument;
    expect(project.customIcs).toHaveLength(0);
  });

  it('evicts oldest entries at capacity and clears redo stack on new execute', () => {
    const history = new CommandHistory(2);
    let project = createEmptyProject('p1', 'T0', '2026-11-22T00:00:00Z');

    project = history.execute(new RenameProjectCommand('T1'), project);
    project = history.execute(new RenameProjectCommand('T2'), project);
    project = history.execute(new RenameProjectCommand('T3'), project);
    expect(history.undoDepth).toBe(2);

    project = history.undo(project) as ProjectDocument;
    expect(project.title).toBe('T2');
    expect(history.canRedo).toBe(true);

    // New command clears redo stack
    project = history.execute(new RenameProjectCommand('T4'), project);
    expect(history.canRedo).toBe(false);
    expect(history.redo(project)).toBeNull();
  });

  it('merges partial params in UpdateComponentPropsCommand without dropping sibling keys and restores on undo', () => {
    const allocator = new ComponentIdAllocator();
    const history = new CommandHistory();
    let project = createEmptyProject('p1', 'MergeTest', '2026-11-22T00:00:00Z');

    const place = createPlaceComponentCommand(allocator, {
      typeId: 'io_switch',
      x: asGridX(0),
      y: asGridY(0),
      params: { defaultState: 1, color: 'blue' },
    });
    project = history.execute(place, project);
    const id = place.component.id;

    project = history.execute(
      new UpdateComponentPropsCommand(id, {
        params: { color: 'green' },
      }),
      project,
    );
    expect(project.schematic.components[0]?.params).toEqual({
      defaultState: 1,
      color: 'green',
    });

    // Keys explicitly passed as undefined are omitted (exactOptionalPropertyTypes compliance)
    project = history.execute(
      new UpdateComponentPropsCommand(id, {
        params: { color: undefined as unknown as 'red' },
      }),
      project,
    );
    expect(project.schematic.components[0]?.params).toEqual({ defaultState: 1 });
    expect(Object.hasOwn(project.schematic.components[0]?.params ?? {}, 'color')).toBe(false);

    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.components[0]?.params).toEqual({
      defaultState: 1,
      color: 'green',
    });

    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.components[0]?.params).toEqual({
      defaultState: 1,
      color: 'blue',
    });

    project = history.redo(project) as ProjectDocument;
    expect(project.schematic.components[0]?.params).toEqual({
      defaultState: 1,
      color: 'green',
    });
  });

  it('tracks only newly added WireIds in AddWiresCommand so undo preserves pre-existing wires', () => {
    const history = new CommandHistory();
    let project = createEmptyProject('p1', 'WireTest', '2026-11-22T00:00:00Z');
    const existingWire = {
      id: asWireId('w-existing'),
      x1: asGridX(0),
      y1: asGridY(0),
      x2: asGridX(2),
      y2: asGridY(0),
      bitWidth: 1 as const,
    };
    const newWire = {
      id: asWireId('w-new'),
      x1: asGridX(2),
      y1: asGridY(0),
      x2: asGridX(4),
      y2: asGridY(0),
      bitWidth: 1 as const,
    };

    project = history.execute(new AddWiresCommand([existingWire]), project);
    expect(project.schematic.wires.map((w) => w.id)).toEqual(['w-existing']);

    // Passing a duplicate ID alongside a new wire only adds w-new
    project = history.execute(new AddWiresCommand([existingWire, newWire]), project);
    expect(project.schematic.wires.map((w) => w.id)).toEqual(['w-existing', 'w-new']);

    // Undo removes only w-new and leaves w-existing intact
    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.wires.map((w) => w.id)).toEqual(['w-existing']);

    // Redo re-adds w-new without duplicating w-existing
    project = history.redo(project) as ProjectDocument;
    expect(project.schematic.wires.map((w) => w.id)).toEqual(['w-existing', 'w-new']);
  });
});
