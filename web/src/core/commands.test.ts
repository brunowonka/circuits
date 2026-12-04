import { describe, expect, it } from 'vitest';
import {
  AddWiresCommand,
  CommandHistory,
  CommitWireRouteCommand,
  DeleteComponentsCommand,
  MoveComponentsCommand,
  RenameProjectCommand,
  RotateComponentsCommand,
  SaveCustomIcCommand,
  UpdateComponentPropsCommand,
  collectClearedIsolatedPinsForEndpoints,
  collectInternalWireIds,
  collectPinPointsForWireRoute,
  createCommitWireRouteCommand,
  createDuplicateComponentsCommand,
  createMoveWithRubberBandCommand,
  createPlaceComponentCommand,
  mergeComponentParams,
} from './commands';
import { compileSchematic } from './compiler';
import {
  ComponentIdAllocator,
  asComponentId,
  asGridX,
  asGridY,
  asSubcircuitId,
  asWireId,
} from './ids';
import {
  type ComponentParams,
  MAX_NOTE_TEXT_LENGTH,
  type ProjectDocument,
  type SubcircuitDefinition,
  type WireSegment,
  createCustomIcRegistry,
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

  it('commits wire splits/merges atomically via CommitWireRouteCommand and restores exact WireIds on Undo/Redo', () => {
    const history = new CommandHistory();
    let seq = 0;
    const nextWireId = () => asWireId(`cw-${++seq}`);

    let project = createEmptyProject('p1', 'RouteCmd', '2026-11-23T00:00:00Z');
    project = {
      ...project,
      schematic: {
        components: [
          {
            id: asComponentId(1),
            typeId: 'io_switch',
            x: asGridX(4),
            y: asGridY(0), // out at (6, 1)
            rotation: 0,
            label: '',
            params: {},
          },
        ],
        wires: [
          {
            id: asWireId('w-orig'),
            x1: asGridX(2),
            y1: asGridY(1),
            x2: asGridX(10),
            y2: asGridY(1),
            bitWidth: 1,
          },
        ],
      },
    };

    const branchSeg: WireSegment = {
      id: nextWireId(),
      x1: asGridX(8),
      y1: asGridY(1),
      x2: asGridX(8),
      y2: asGridY(5),
      bitWidth: 1,
    };

    const cmd = createCommitWireRouteCommand(project.schematic, [branchSeg], nextWireId);
    const seqAfterCreate = seq;
    project = history.execute(cmd, project);

    // w-orig splits at component pin (6,1) AND T-junction (8,1) -> 3 horizontal segments + branchSeg
    expect(project.schematic.wires).toHaveLength(4);
    expect(project.schematic.wires.some((w) => w.id === 'w-orig')).toBe(false);
    const postCommitWires = project.schematic.wires;

    // Undo restores exact original [w-orig]
    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.wires).toEqual([
      {
        id: asWireId('w-orig'),
        x1: asGridX(2),
        y1: asGridY(1),
        x2: asGridX(10),
        y2: asGridY(1),
        bitWidth: 1,
      },
    ]);

    // Redo restores identical postCommitWires without calling createWireId again
    project = history.redo(project) as ProjectDocument;
    expect(project.schematic.wires).toEqual(postCommitWires);
    expect(seq).toBe(seqAfterCreate);
  });

  it('executes MoveWithRubberBandCommand with exact Undo/Redo restoration and delta guards', () => {
    const history = new CommandHistory();
    let seq = 0;
    const nextWireId = () => asWireId(`rb-${++seq}`);

    const baseProject = createEmptyProject('p1', 'RubberCmd', '2026-11-23T00:00:00Z');
    const initialWires: WireSegment[] = [
      {
        id: asWireId('w_int'),
        x1: asGridX(2),
        y1: asGridY(1),
        x2: asGridX(6),
        y2: asGridY(1),
        bitWidth: 1,
      },
      {
        id: asWireId('w_ext'),
        x1: asGridX(8),
        y1: asGridY(1),
        x2: asGridX(12),
        y2: asGridY(1),
        bitWidth: 1,
      },
    ];
    let project: ProjectDocument = {
      ...baseProject,
      schematic: {
        components: [
          {
            id: asComponentId(1),
            typeId: 'io_switch',
            x: asGridX(0),
            y: asGridY(0), // out at (2, 1)
            rotation: 0,
            label: '',
            params: {},
          },
          {
            id: asComponentId(2),
            typeId: 'gate_not',
            x: asGridX(6),
            y: asGridY(0), // in (6,1), out (8,1)
            rotation: 0,
            label: '',
            params: {},
          },
          {
            id: asComponentId(3),
            typeId: 'io_led',
            x: asGridX(12),
            y: asGridY(0), // in (12,1)
            rotation: 0,
            label: '',
            params: {},
          },
        ],
        wires: initialWires,
      },
    };

    expect(() =>
      createMoveWithRubberBandCommand(
        project.schematic,
        [asComponentId(1)],
        1.5,
        0,
        undefined,
        nextWireId,
      ),
    ).toThrow(RangeError);

    const noopCmd = createMoveWithRubberBandCommand(
      project.schematic,
      [asComponentId(1)],
      0,
      0,
      undefined,
      nextWireId,
    );
    expect(history.execute(noopCmd, project)).toBe(project);

    const moveCmd = createMoveWithRubberBandCommand(
      project.schematic,
      [asComponentId(1), asComponentId(2)],
      0,
      3,
      undefined,
      nextWireId,
    );
    const seqAfterPlan = seq;
    project = history.execute(moveCmd, project);
    expect(project.schematic.components[0]).toMatchObject({ x: 0, y: 3 });
    expect(project.schematic.components[1]).toMatchObject({ x: 6, y: 3 });
    expect(project.schematic.components[2]).toMatchObject({ x: 12, y: 0 });
    expect(project.schematic.wires.some((w) => w.id === 'w_int' && w.y1 === 4 && w.y2 === 4)).toBe(
      true,
    );
    const movedWires = project.schematic.wires;

    // Undo restores exact pre-move components and original WireIds/coords
    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.components[0]).toMatchObject({ x: 0, y: 0 });
    expect(project.schematic.components[1]).toMatchObject({ x: 6, y: 0 });
    expect(project.schematic.wires).toEqual(initialWires);

    // Redo reproduces exact moved components and wires without allocating new WireIds
    project = history.redo(project) as ProjectDocument;
    expect(project.schematic.wires).toEqual(movedWires);
    expect(seq).toBe(seqAfterPlan);
  });

  it('collects internal wires safely for Duplicate without crossing or abutment leakage', () => {
    const customIc: SubcircuitDefinition = {
      id: asSubcircuitId('ic-1'),
      typeId: 'custom_buf',
      name: 'Buf',
      inputs: [{ name: 'a', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 }],
      outputs: [{ name: 'y', direction: 'output', x: asGridX(4), y: asGridY(0), bitWidth: 1 }],
      schematic: createEmptySchematic(),
      updatedAt: '2026-11-23T00:00:00Z',
    };
    const registry = createCustomIcRegistry([customIc]);

    const schematic = {
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_switch' as const,
          x: asGridX(0),
          y: asGridY(0), // out (2, 1) - selected
          rotation: 0 as const,
          label: '',
          params: {},
        },
        {
          id: asComponentId(2),
          typeId: 'custom_buf' as const,
          x: asGridX(6),
          y: asGridY(0), // in 'a' (6, 1), out 'y' (10, 1) - selected
          rotation: 0 as const,
          label: '',
          params: {},
        },
        {
          id: asComponentId(3),
          typeId: 'io_led' as const,
          x: asGridX(14),
          y: asGridY(0), // in (14, 1) - unselected
          rotation: 0 as const,
          label: '',
          params: {},
        },
        {
          id: asComponentId(4),
          typeId: 'io_switch' as const,
          x: asGridX(1),
          y: asGridY(3), // out (3, 4) - unselected
          rotation: 0 as const,
          label: '',
          params: {},
        },
        {
          id: asComponentId(5),
          typeId: 'io_led' as const,
          x: asGridX(3),
          y: asGridY(-2), // in (3, -1) - unselected
          rotation: 0 as const,
          label: '',
          params: {},
        },
      ],
      wires: [
        // Internal L-chain between selected comp 1 (2,1) and selected comp 2 (6,1)
        {
          id: asWireId('w_int1'),
          x1: asGridX(2),
          y1: asGridY(1),
          x2: asGridX(4),
          y2: asGridY(1),
          bitWidth: 1 as const,
        },
        {
          id: asWireId('w_int2'),
          x1: asGridX(4),
          y1: asGridY(1),
          x2: asGridX(6),
          y2: asGridY(1),
          bitWidth: 1 as const,
        },
        // Unbroken perpendicular crossover at x=3 between unselected comp 4 (3,4) and comp 5 (3,-1)
        {
          id: asWireId('w_cross'),
          x1: asGridX(3),
          y1: asGridY(-1),
          x2: asGridX(3),
          y2: asGridY(4),
          bitWidth: 1 as const,
        },
        // External wire between selected comp 2 out (10,1) and unselected comp 3 in (14,1)
        {
          id: asWireId('w_ext'),
          x1: asGridX(10),
          y1: asGridY(1),
          x2: asGridX(14),
          y2: asGridY(1),
          bitWidth: 1 as const,
        },
        // Floating wire
        {
          id: asWireId('w_float'),
          x1: asGridX(20),
          y1: asGridY(20),
          x2: asGridX(24),
          y2: asGridY(20),
          bitWidth: 1 as const,
        },
      ],
    };

    const internalIds = collectInternalWireIds(
      schematic,
      [asComponentId(1), asComponentId(2)],
      [],
      registry,
    );
    expect(internalIds).toEqual(['w_int1', 'w_int2']);

    // Explicit wire selection merges cleanly without duplicates
    const withExplicit = collectInternalWireIds(
      schematic,
      [asComponentId(1), asComponentId(2)],
      [asWireId('w_float'), asWireId('w_int1')],
      registry,
    );
    expect(withExplicit).toEqual(['w_int1', 'w_int2', 'w_float']);

    // Wire-only duplication (sourceIds = [])
    const allocator = new ComponentIdAllocator();
    allocator.advancePast(asComponentId(10));
    let wSeq = 0;
    const dupWireOnly = createDuplicateComponentsCommand(
      schematic,
      [],
      allocator,
      () => asWireId(`dup-${++wSeq}`),
      {
        offsetX: 2,
        offsetY: 2,
        wireIds: collectInternalWireIds(schematic, [], [asWireId('w_float')], registry),
      },
    );
    const history = new CommandHistory();
    let proj: ProjectDocument = {
      ...createEmptyProject('p1', 'Dup', '2026-11-23T00:00:00Z'),
      schematic,
    };
    proj = history.execute(dupWireOnly, proj);
    expect(proj.schematic.components).toHaveLength(5);
    expect(proj.schematic.wires).toHaveLength(6);
    expect(proj.schematic.wires[5]).toEqual({
      id: asWireId('dup-1'),
      x1: asGridX(22),
      y1: asGridY(22),
      x2: asGridX(26),
      y2: asGridY(22),
      bitWidth: 1,
    });
    proj = history.undo(proj) as ProjectDocument;
    expect(proj.schematic.wires).toHaveLength(5);

    // Pin-to-pin abutment between selected and unselected components excludes shared wire
    const abutSchematic = {
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_switch' as const,
          x: asGridX(0),
          y: asGridY(0), // out (2, 1) - selected
          rotation: 0 as const,
          label: '',
          params: {},
        },
        {
          id: asComponentId(2),
          typeId: 'io_led' as const,
          x: asGridX(2),
          y: asGridY(0), // in (2, 1) - unselected!
          rotation: 0 as const,
          label: '',
          params: {},
        },
        {
          id: asComponentId(3),
          typeId: 'io_led' as const,
          x: asGridX(6),
          y: asGridY(0), // in (6, 1) - selected
          rotation: 0 as const,
          label: '',
          params: {},
        },
      ],
      wires: [
        {
          id: asWireId('w_abut'),
          x1: asGridX(2),
          y1: asGridY(1),
          x2: asGridX(6),
          y2: asGridY(1),
          bitWidth: 1 as const,
        },
      ],
    };
    expect(collectInternalWireIds(abutSchematic, [asComponentId(1), asComponentId(3)])).toEqual([]);
  });

  it('MoveWithRubberBandCommand preserves net isolation for multi-input gates across execute, undo, and redo', () => {
    let proj = createEmptyProject('RubberBand Multi-Input Gate');
    const history = new CommandHistory();

    let wireSeq = 0;
    const nextWireId = () => asWireId(`cmd_rb_${++wireSeq}`);

    proj = {
      ...proj,
      schematic: {
        components: [
          {
            id: asComponentId(1),
            typeId: 'io_switch',
            x: asGridX(0),
            y: asGridY(9), // out (2, 10)
            rotation: 0,
            label: '',
            params: { defaultState: 0 },
          },
          {
            id: asComponentId(2),
            typeId: 'io_switch',
            x: asGridX(0),
            y: asGridY(11), // out (2, 12)
            rotation: 0,
            label: '',
            params: { defaultState: 1 },
          },
          {
            id: asComponentId(3),
            typeId: 'gate_and',
            x: asGridX(10),
            y: asGridY(10), // a=(10,10), b=(10,12), out=(13,11)
            rotation: 0,
            label: '',
            params: {},
          },
          {
            id: asComponentId(4),
            typeId: 'io_led',
            x: asGridX(16),
            y: asGridY(10), // in (16, 11)
            rotation: 0,
            label: '',
            params: {},
          },
        ],
        wires: [
          {
            id: asWireId('wa'),
            x1: asGridX(2),
            y1: asGridY(10),
            x2: asGridX(10),
            y2: asGridY(10),
            bitWidth: 1,
          },
          {
            id: asWireId('wb'),
            x1: asGridX(2),
            y1: asGridY(12),
            x2: asGridX(10),
            y2: asGridY(12),
            bitWidth: 1,
          },
          {
            id: asWireId('wo'),
            x1: asGridX(13),
            y1: asGridY(11),
            x2: asGridX(16),
            y2: asGridY(11),
            bitWidth: 1,
          },
        ],
      },
    };

    const beforeSnapshot = structuredClone(proj.schematic);
    const cmd = createMoveWithRubberBandCommand(
      proj.schematic,
      [asComponentId(3)],
      0,
      3,
      undefined,
      nextWireId,
    );
    proj = history.execute(cmd, proj);
    const afterExecuteSnapshot = structuredClone(proj.schematic);
    const seqAfterExecute = wireSeq;

    const compiledAfter = compileSchematic(proj.schematic, { netlistGeneration: 1 });
    expect(compiledAfter.ok).toBe(true);
    if (compiledAfter.ok) {
      const gatePins = compiledAfter.componentNodes.get(asComponentId(3));
      expect(gatePins?.a).not.toBe(gatePins?.b);
      expect(gatePins?.a).toBe(compiledAfter.componentNodes.get(asComponentId(1))?.out);
      expect(gatePins?.b).toBe(compiledAfter.componentNodes.get(asComponentId(2))?.out);
      expect(gatePins?.out).toBe(compiledAfter.componentNodes.get(asComponentId(4))?.in);
    }

    proj = history.undo(proj) as ProjectDocument;
    expect(proj.schematic).toEqual(beforeSnapshot);
    expect(wireSeq).toBe(seqAfterExecute);

    proj = history.redo(proj) as ProjectDocument;
    expect(proj.schematic).toEqual(afterExecuteSnapshot);
    expect(wireSeq).toBe(seqAfterExecute);
  });

  it('UpdateComponentPropsCommand merges, omits undefined, and undoes COMP-018..021 params', () => {
    const history = new CommandHistory();
    let proj: ProjectDocument = {
      ...createEmptyProject('PropsTest', 'Props', '2026-11-25T00:00:00Z'),
      schematic: {
        components: [
          {
            id: asComponentId(1),
            typeId: 'io_input_8',
            x: asGridX(0),
            y: asGridY(0),
            rotation: 0,
            label: 'IN',
            params: { value: 12, radix: 'dec' },
          },
          {
            id: asComponentId(2),
            typeId: 'io_7seg',
            x: asGridX(8),
            y: asGridY(0),
            rotation: 0,
            label: 'SEG',
            params: { color: 'red', activeLow: false },
          },
          {
            id: asComponentId(3),
            typeId: 'io_scope_8',
            x: asGridX(16),
            y: asGridY(0),
            rotation: 0,
            label: 'SC',
            params: { radix: 'dec', signed: false },
          },
        ],
        wires: [],
      },
    };

    proj = history.execute(
      new UpdateComponentPropsCommand(asComponentId(1), {
        params: { value: 255, radix: 'hex' },
      }),
      proj,
    );
    expect(proj.schematic.components[0]?.params).toEqual({ value: 255, radix: 'hex' });

    proj = history.execute(
      new UpdateComponentPropsCommand(asComponentId(2), {
        params: { activeLow: true },
      }),
      proj,
    );
    expect(proj.schematic.components[1]?.params).toEqual({ color: 'red', activeLow: true });

    proj = history.execute(
      new UpdateComponentPropsCommand(asComponentId(3), {
        params: { signed: true },
      }),
      proj,
    );
    expect(proj.schematic.components[2]?.params).toEqual({ radix: 'dec', signed: true });

    proj = history.undo(proj) as ProjectDocument;
    expect(proj.schematic.components[2]?.params).toEqual({ radix: 'dec', signed: false });
    proj = history.undo(proj) as ProjectDocument;
    expect(proj.schematic.components[1]?.params).toEqual({ color: 'red', activeLow: false });
    proj = history.undo(proj) as ProjectDocument;
    expect(proj.schematic.components[0]?.params).toEqual({ value: 12, radix: 'dec' });
  });

  it('places, moves, duplicates, deletes, keeps upright (0 deg), and resizes/updates anno_box and anno_label with full Undo/Redo', () => {
    const allocator = new ComponentIdAllocator();
    const history = new CommandHistory();
    let wireSeq = 0;
    const nextWireId = () => asWireId(`anno-w-${++wireSeq}`);

    let project = createEmptyProject('p-anno', 'Annotations', '2026-11-25T00:00:00Z');

    // Place anno_box with omitted label/params and non-zero rotation -> forces 0 deg, defaultLabel 'Group', defaultParams
    const placeBox = createPlaceComponentCommand(allocator, {
      typeId: 'anno_box',
      x: asGridX(4),
      y: asGridY(6),
      rotation: 90,
    });
    expect(placeBox.component).toMatchObject({
      typeId: 'anno_box',
      x: 4,
      y: 6,
      rotation: 0,
      label: 'Group',
      params: { width: 8, height: 6, lineStyle: 'dashed' },
    });
    project = history.execute(placeBox, project);

    // Place anno_label with omitted label/params and rotation 180 -> forces 0 deg, defaultLabel 'Label', defaultParams
    const placeLabel = createPlaceComponentCommand(allocator, {
      typeId: 'anno_label',
      x: asGridX(10),
      y: asGridY(2),
      rotation: 180,
    });
    expect(placeLabel.component).toMatchObject({
      typeId: 'anno_label',
      x: 10,
      y: 2,
      rotation: 0,
      label: 'Label',
      params: { fontSize: 'md' },
    });
    project = history.execute(placeLabel, project);

    // Place an active gate alongside annotations for mixed rotation & rubber-banding tests
    const placeGate = createPlaceComponentCommand(allocator, {
      typeId: 'gate_not',
      x: asGridX(20),
      y: asGridY(10),
    });
    project = history.execute(placeGate, project);

    const boxId = placeBox.component.id;
    const labelId = placeLabel.component.id;
    const gateId = placeGate.component.id;

    // Mixed RotateComponentsCommand: gate_not rotates 0 -> 90, annotations remain strictly at 0
    project = history.execute(new RotateComponentsCommand([gateId, boxId, labelId], 90), project);
    expect(project.schematic.components.find((c) => c.id === gateId)?.rotation).toBe(90);
    expect(project.schematic.components.find((c) => c.id === boxId)?.rotation).toBe(0);
    expect(project.schematic.components.find((c) => c.id === labelId)?.rotation).toBe(0);

    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.components.find((c) => c.id === gateId)?.rotation).toBe(0);
    expect(project.schematic.components.find((c) => c.id === boxId)?.rotation).toBe(0);
    expect(project.schematic.components.find((c) => c.id === labelId)?.rotation).toBe(0);

    // Annotation-only RotateComponentsCommand is a no-op
    project = history.execute(new RotateComponentsCommand([boxId, labelId], 90), project);
    expect(project.schematic.components.find((c) => c.id === boxId)?.rotation).toBe(0);
    expect(project.schematic.components.find((c) => c.id === labelId)?.rotation).toBe(0);
    project = history.undo(project) as ProjectDocument;

    // UpdateComponentPropsCommand: atomic corner resize (x, y, width, height) + lineStyle + rotation guard
    project = history.execute(
      new UpdateComponentPropsCommand(boxId, {
        x: asGridX(2),
        y: asGridY(4),
        label: 'ALU Block',
        rotation: 270,
        params: { width: 10, height: 8, lineStyle: 'solid' },
      }),
      project,
    );
    expect(project.schematic.components.find((c) => c.id === boxId)).toMatchObject({
      x: 2,
      y: 4,
      rotation: 0,
      label: 'ALU Block',
      params: { width: 10, height: 8, lineStyle: 'solid' },
    });

    // Undo restores original x, y, label, and params atomically
    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.components.find((c) => c.id === boxId)).toMatchObject({
      x: 4,
      y: 6,
      rotation: 0,
      label: 'Group',
      params: { width: 8, height: 6, lineStyle: 'dashed' },
    });

    // Redo re-applies resize & props
    project = history.redo(project) as ProjectDocument;
    expect(project.schematic.components.find((c) => c.id === boxId)).toMatchObject({
      x: 2,
      y: 4,
      label: 'ALU Block',
      params: { width: 10, height: 8, lineStyle: 'solid' },
    });

    // Update anno_label fontSize & undefined omission
    project = history.execute(
      new UpdateComponentPropsCommand(labelId, {
        label: 'Clock Domain',
        params: { fontSize: 'lg' },
      }),
      project,
    );
    expect(project.schematic.components.find((c) => c.id === labelId)).toMatchObject({
      label: 'Clock Domain',
      params: { fontSize: 'lg' },
    });

    const mergedClean = mergeComponentParams(
      { width: 8, height: 6, lineStyle: 'dashed' },
      { lineStyle: undefined as unknown as 'solid', fontSize: undefined as unknown as 'lg' },
    );
    expect(mergedClean).toEqual({ width: 8, height: 6 });
    expect(Object.hasOwn(mergedClean, 'lineStyle')).toBe(false);
    expect(Object.hasOwn(mergedClean, 'fontSize')).toBe(false);

    // MoveComponentsCommand & MoveWithRubberBandCommand with pinless annotations
    project = history.execute(new MoveComponentsCommand([boxId, labelId], 3, -1), project);
    expect(project.schematic.components.find((c) => c.id === boxId)).toMatchObject({ x: 5, y: 3 });
    expect(project.schematic.components.find((c) => c.id === labelId)).toMatchObject({
      x: 13,
      y: 1,
    });
    project = history.undo(project) as ProjectDocument;

    const rbMove = createMoveWithRubberBandCommand(
      project.schematic,
      [boxId, labelId],
      2,
      2,
      undefined,
      nextWireId,
    );
    project = history.execute(rbMove, project);
    expect(project.schematic.components.find((c) => c.id === boxId)).toMatchObject({ x: 4, y: 6 });
    expect(project.schematic.components.find((c) => c.id === labelId)).toMatchObject({
      x: 12,
      y: 4,
    });

    // DuplicateComponentsCommand clones params and keeps rotation 0
    const dupCmd = createDuplicateComponentsCommand(
      project.schematic,
      [boxId, labelId],
      allocator,
      nextWireId,
      { offsetX: 4, offsetY: 4 },
    );
    project = history.execute(dupCmd, project);
    expect(project.schematic.components).toHaveLength(5);
    const dupBox = project.schematic.components[3];
    const dupLabel = project.schematic.components[4];
    expect(dupBox).toMatchObject({
      typeId: 'anno_box',
      x: 8,
      y: 10,
      rotation: 0,
      label: 'ALU Block',
      params: { width: 10, height: 8, lineStyle: 'solid' },
    });
    expect(dupBox?.params).not.toBe(
      project.schematic.components.find((c) => c.id === boxId)?.params,
    );
    expect(dupLabel).toMatchObject({
      typeId: 'anno_label',
      x: 16,
      y: 8,
      rotation: 0,
      label: 'Clock Domain',
      params: { fontSize: 'lg' },
    });

    // DeleteComponentsCommand & undo
    if (dupBox === undefined || dupLabel === undefined)
      throw new Error('expected duplicated items');
    project = history.execute(new DeleteComponentsCommand([dupBox.id, dupLabel.id]), project);
    expect(project.schematic.components).toHaveLength(3);
    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.components).toHaveLength(5);
  });

  it('mergeComponentParams whitelists ComponentParams keys against __proto__/extra keys and createPlaceComponentCommand strips undefined param keys', () => {
    const jsonPatch = JSON.parse(
      '{"__proto__": {"polluted": true}, "extra": 1, "width": 10}',
    ) as ComponentParams;
    const mergedFromJson = mergeComponentParams({ width: 8 }, jsonPatch);
    expect(mergedFromJson).toEqual({ width: 10 });
    expect((mergedFromJson as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.hasOwn(mergedFromJson, 'extra')).toBe(false);
    expect(Object.hasOwn(mergedFromJson, '__proto__')).toBe(false);
    expect(() => structuredClone(mergedFromJson)).not.toThrow();

    const jsonBase = JSON.parse(
      '{"__proto__": {"pollutedBase": true}, "unknownBase": "x", "height": 6}',
    ) as ComponentParams;
    const mergedBase = mergeComponentParams(jsonBase, { width: 12 });
    expect(mergedBase).toEqual({ width: 12, height: 6 });
    expect((mergedBase as Record<string, unknown>).pollutedBase).toBeUndefined();
    expect(Object.hasOwn(mergedBase, 'unknownBase')).toBe(false);

    const allocator = new ComponentIdAllocator();
    const boxPartial = createPlaceComponentCommand(allocator, {
      typeId: 'anno_box',
      x: asGridX(5),
      y: asGridY(6),
      params: { width: 12, height: undefined as unknown as number },
    });
    expect(boxPartial.component.params).toEqual({ width: 12 });
    expect(Object.hasOwn(boxPartial.component.params, 'height')).toBe(false);

    const boxJsonParams = createPlaceComponentCommand(allocator, {
      typeId: 'anno_box',
      x: asGridX(7),
      y: asGridY(8),
      params: jsonPatch,
    });
    expect(boxJsonParams.component.params).toEqual({ width: 10 });
    expect((boxJsonParams.component.params as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.hasOwn(boxJsonParams.component.params, 'extra')).toBe(false);

    const boxOmitted = createPlaceComponentCommand(allocator, {
      typeId: 'anno_box',
      x: asGridX(1),
      y: asGridY(2),
    });
    expect(boxOmitted.component.params).toEqual({ width: 8, height: 6, lineStyle: 'dashed' });
  });

  it('deep-clones mem_rw_64k initialChunks across merge, place, duplicate, and UpdateComponentPropsCommand undo/redo', () => {
    const allocator = new ComponentIdAllocator();
    const history = new CommandHistory();
    let project = createEmptyProject('p-mem', 'Memory Isolation', '2026-11-26T00:00:00Z');

    const sourceChunks = [{ offset: 0, dataB64: 'SGVsbG8=' }];
    const placeMem = createPlaceComponentCommand(allocator, {
      typeId: 'mem_rw_64k',
      x: asGridX(0),
      y: asGridY(0),
      params: { readOnly: false, initialChunks: sourceChunks },
    });
    // Mutating caller source array/object after command creation must not affect placed component
    (sourceChunks as unknown as Array<{ offset: number; dataB64: string }>)[0] = {
      offset: 99,
      dataB64: 'AAAA',
    };
    expect(placeMem.component.params).toEqual({
      readOnly: false,
      initialChunks: [{ offset: 0, dataB64: 'SGVsbG8=' }],
    });
    project = history.execute(placeMem, project);
    const memId = placeMem.component.id;

    // Duplicate isolates initialChunks array & items from original
    const dupCmd = createDuplicateComponentsCommand(
      project.schematic,
      [memId],
      allocator,
      () => asWireId('unused'),
      { offsetX: 10, offsetY: 0 },
    );
    project = history.execute(dupCmd, project);
    const origComp = project.schematic.components[0];
    const dupComp = project.schematic.components[1];
    expect(dupComp?.params).toEqual(origComp?.params);
    expect(dupComp?.params.initialChunks).not.toBe(origComp?.params.initialChunks);
    expect(dupComp?.params.initialChunks?.[0]).not.toBe(origComp?.params.initialChunks?.[0]);

    // UpdateComponentPropsCommand isolates snapshots across execute -> undo -> redo
    const patchChunks = [{ offset: 16, dataB64: 'AQID' }];
    project = history.execute(
      new UpdateComponentPropsCommand(memId, {
        params: { readOnly: true, initialChunks: patchChunks },
      }),
      project,
    );
    (patchChunks[0] as { offset: number; dataB64: string }).offset = 1234;
    expect(project.schematic.components[0]?.params).toEqual({
      readOnly: true,
      initialChunks: [{ offset: 16, dataB64: 'AQID' }],
    });

    project = history.undo(project) as ProjectDocument;
    const afterUndoChunks = project.schematic.components[0]?.params.initialChunks;
    expect(afterUndoChunks).toEqual([{ offset: 0, dataB64: 'SGVsbG8=' }]);
    // Even if caller mutates afterUndoChunks, redoing and undoing again still yields clean original snapshot
    if (afterUndoChunks?.[0]) {
      (afterUndoChunks[0] as { offset: number; dataB64: string }).offset = 777;
    }
    project = history.redo(project) as ProjectDocument;
    expect(project.schematic.components[0]?.params).toEqual({
      readOnly: true,
      initialChunks: [{ offset: 16, dataB64: 'AQID' }],
    });
    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.components[0]?.params).toEqual({
      readOnly: false,
      initialChunks: [{ offset: 0, dataB64: 'SGVsbG8=' }],
    });

    // Empty [] or undefined initialChunks are omitted cleanly, and extra keys/__proto__ are stripped
    const emptyMerged = mergeComponentParams(
      { readOnly: true, initialChunks: [{ offset: 0, dataB64: 'AQ==' }] },
      { initialChunks: [] },
    );
    expect(emptyMerged).toEqual({ readOnly: true });
    expect(Object.hasOwn(emptyMerged, 'initialChunks')).toBe(false);

    const undefMerged = mergeComponentParams(
      { readOnly: false, initialChunks: [{ offset: 0, dataB64: 'AQ==' }] },
      { initialChunks: undefined as unknown as [] },
    );
    expect(undefMerged).toEqual({ readOnly: false });
    expect(Object.hasOwn(undefMerged, 'initialChunks')).toBe(false);

    const jsonDirtyChunk = JSON.parse(
      '{"readOnly": true, "initialChunks": [{"offset": -0, "dataB64": "AQ==", "__proto__": {"polluted": true}, "extra": 1}]}',
    ) as ComponentParams;
    const cleanMerged = mergeComponentParams({}, jsonDirtyChunk);
    expect(cleanMerged).toEqual({
      readOnly: true,
      initialChunks: [{ offset: 0, dataB64: 'AQ==' }],
    });
    expect(Object.is(cleanMerged.initialChunks?.[0]?.offset, 0)).toBe(true);
    expect(Object.hasOwn(cleanMerged.initialChunks?.[0] ?? {}, 'extra')).toBe(false);
    expect((cleanMerged.initialChunks?.[0] as Record<string, unknown> | undefined)?.polluted).toBe(
      undefined,
    );
    expect(() => structuredClone(cleanMerged)).not.toThrow();
  });

  it('supports isolatedPins in Place/Duplicate/Move/MoveWithRubberBand/CommitWireRoute commands with full Undo/Redo', () => {
    const allocator = new ComponentIdAllocator();
    const history = new CommandHistory();
    let wireSeq = 0;
    const nextWireId = () => asWireId(`iso-w-${++wireSeq}`);

    let project = createEmptyProject('p-iso', 'R4 Commands', '2026-11-28T00:00:00Z');

    // PlaceComponentCommand attaches non-empty isolatedPins and omits empty/annotation isolatedPins
    const placeNot = createPlaceComponentCommand(allocator, {
      typeId: 'gate_not',
      x: asGridX(4),
      y: asGridY(0),
      isolatedPins: ['in', 'in'],
    });
    expect(placeNot.component.isolatedPins).toEqual(['in']);

    const placeEmptyIso = createPlaceComponentCommand(allocator, {
      typeId: 'io_switch',
      x: asGridX(0),
      y: asGridY(0),
      isolatedPins: [],
    });
    expect(Object.hasOwn(placeEmptyIso.component, 'isolatedPins')).toBe(false);

    const placeAnnoIso = createPlaceComponentCommand(allocator, {
      typeId: 'anno_label',
      x: asGridX(0),
      y: asGridY(4),
      isolatedPins: ['fake'],
    });
    expect(Object.hasOwn(placeAnnoIso.component, 'isolatedPins')).toBe(false);

    project = history.execute(placeEmptyIso, project);
    project = history.execute(placeNot, project);

    // MoveComponentsCommand clears isolatedPins on non-zero move and restores on undo, preserves on (0,0)
    project = history.execute(new MoveComponentsCommand([placeNot.component.id], 0, 0), project);
    expect(project.schematic.components[1]?.isolatedPins).toEqual(['in']);

    project = history.execute(new MoveComponentsCommand([placeNot.component.id], 2, 0), project);
    expect(Object.hasOwn(project.schematic.components[1] ?? {}, 'isolatedPins')).toBe(false);
    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.components[1]?.isolatedPins).toEqual(['in']);
    project = history.redo(project) as ProjectDocument;
    expect(Object.hasOwn(project.schematic.components[1] ?? {}, 'isolatedPins')).toBe(false);
    project = history.undo(project) as ProjectDocument;

    // DuplicateComponentsCommand with isolateOverlappingPins isolates against schematic AND previously cloned siblings
    // Setup: SW1 at (0,0) [out=(2,1)], NOT1 at (4,0) [in=(4,1), out=(7,1)]
    // Wait: at (+2,+2): SW1 clone at (2,2) [out=(4,3)], NOT1 clone at (6,2) [in=(6,3)].
    // Add a wire at y=3 from (2,3)->(8,3) so BOTH clones overlap the wire; also test sibling overlap via (+3,0) offset.
    project = {
      ...project,
      schematic: {
        ...project.schematic,
        wires: [
          {
            id: asWireId('w-y3'),
            x1: asGridX(2),
            y1: asGridY(3),
            x2: asGridX(8),
            y2: asGridY(3),
            bitWidth: 1,
          },
        ],
      },
    };
    const dupCmd = createDuplicateComponentsCommand(
      project.schematic,
      [placeEmptyIso.component.id, placeNot.component.id],
      allocator,
      nextWireId,
      { offsetX: 2, offsetY: 2, wireIds: [], isolateOverlappingPins: true },
    );
    expect(dupCmd.duplicatedWires).toEqual([]);
    expect(dupCmd.duplicatedComponents[0]?.isolatedPins).toEqual(['out']);
    expect(dupCmd.duplicatedComponents[1]?.isolatedPins).toEqual(['in', 'out']);

    project = history.execute(dupCmd, project);
    const dupNot = dupCmd.duplicatedComponents[1];
    expect(dupNot).toBeDefined();
    if (!dupNot) return;

    // CommitWireRouteCommand with routeEndpoints ignores mid-segment pass-through and clears ONLY endpoint pin
    const passThroughSegs: WireSegment[] = [
      {
        id: asWireId('pass-1'),
        x1: asGridX(6),
        y1: asGridY(2),
        x2: asGridX(6),
        y2: asGridY(5),
        bitWidth: 1,
      },
    ];
    const passPinPts = collectPinPointsForWireRoute(project.schematic, [
      { x: asGridX(6), y: asGridY(2) },
      { x: asGridX(6), y: asGridY(5) },
    ]);
    expect(passPinPts.some((p) => p.x === 6 && p.y === 3)).toBe(false);
    expect(
      collectClearedIsolatedPinsForEndpoints(project.schematic, [
        { x: asGridX(6), y: asGridY(2) },
        { x: asGridX(6), y: asGridY(5) },
      ]).size,
    ).toBe(0);

    // Explicit route ending at dupNot.in (6,3) clears ONLY 'in', keeping 'out' isolated
    const attachCmd = createCommitWireRouteCommand(project.schematic, passThroughSegs, nextWireId, {
      routeEndpoints: [
        { x: asGridX(6), y: asGridY(2) },
        { x: asGridX(6), y: asGridY(3) },
      ],
    });
    project = history.execute(attachCmd, project);
    const dupNotAfterRoute = project.schematic.components.find((c) => c.id === dupNot.id);
    expect(dupNotAfterRoute?.isolatedPins).toEqual(['out']);

    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.components.find((c) => c.id === dupNot.id)?.isolatedPins).toEqual([
      'in',
      'out',
    ]);
    project = history.redo(project) as ProjectDocument;
    expect(project.schematic.components.find((c) => c.id === dupNot.id)?.isolatedPins).toEqual([
      'out',
    ]);

    // MoveWithRubberBandCommand clears remaining isolatedPins on drag and restores on undo
    const rbMove = createMoveWithRubberBandCommand(
      project.schematic,
      [dupNot.id],
      1,
      0,
      undefined,
      nextWireId,
    );
    project = history.execute(rbMove, project);
    expect(
      Object.hasOwn(
        project.schematic.components.find((c) => c.id === dupNot.id) ?? {},
        'isolatedPins',
      ),
    ).toBe(false);
    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.components.find((c) => c.id === dupNot.id)?.isolatedPins).toEqual([
      'out',
    ]);

    // AddWiresCommand with clearedPinsByComponent clears remaining 'out' isolation and supports Undo/Redo
    const addWireCmd = new AddWiresCommand(
      [
        {
          id: asWireId('add-out-1'),
          x1: asGridX(8),
          y1: asGridY(3),
          x2: asGridX(10),
          y2: asGridY(3),
          bitWidth: 1,
        },
      ],
      collectClearedIsolatedPinsForEndpoints(project.schematic, [
        { x: asGridX(8), y: asGridY(3) },
        { x: asGridX(10), y: asGridY(3) },
      ]),
    );
    project = history.execute(addWireCmd, project);
    expect(
      Object.hasOwn(
        project.schematic.components.find((c) => c.id === dupNot.id) ?? {},
        'isolatedPins',
      ),
    ).toBe(false);
    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.components.find((c) => c.id === dupNot.id)?.isolatedPins).toEqual([
      'out',
    ]);
    project = history.redo(project) as ProjectDocument;
    expect(
      Object.hasOwn(
        project.schematic.components.find((c) => c.id === dupNot.id) ?? {},
        'isolatedPins',
      ),
    ).toBe(false);
    expect(CommitWireRouteCommand).toBeDefined();
  });

  it('merges, strips, duplicates, and undoes ComponentParams.pinned canonically across pinnable and non-pinnable types', () => {
    const mergedTrue = mergeComponentParams({ color: 'red' }, { pinned: true });
    expect(mergedTrue).toEqual({ color: 'red', pinned: true });

    const mergedPartial = mergeComponentParams(mergedTrue, { color: 'green' });
    expect(mergedPartial).toEqual({ color: 'green', pinned: true });

    const mergedFalse = mergeComponentParams(mergedTrue, { pinned: false });
    expect(mergedFalse).toEqual({ color: 'red' });
    expect(Object.hasOwn(mergedFalse, 'pinned')).toBe(false);

    const mergedUndef = mergeComponentParams(mergedTrue, {
      pinned: undefined as unknown as boolean,
    });
    expect(mergedUndef).toEqual({ color: 'red' });
    expect(Object.hasOwn(mergedUndef, 'pinned')).toBe(false);

    const allocator = new ComponentIdAllocator();
    const history = new CommandHistory();
    let project = createEmptyProject('p-pin', 'Pin Commands', '2026-11-28T00:00:00Z');

    // Non-pinnable placements strip pinned: true cleanly
    for (const nonPinnable of [
      'io_clock',
      'gate_not',
      'mem_rw_64k',
      'anno_box',
      'port_input',
      'custom_alu',
    ] as const) {
      const cmd = createPlaceComponentCommand(allocator, {
        typeId: nonPinnable,
        x: asGridX(0),
        y: asGridY(0),
        params: { pinned: true },
      });
      expect(Object.hasOwn(cmd.component.params, 'pinned')).toBe(false);
    }

    // Eligible IO type keeps pinned: true, duplicates with pinned: true, and supports UpdateComponentPropsCommand Undo/Redo
    const placeLed = createPlaceComponentCommand(allocator, {
      typeId: 'io_led',
      x: asGridX(2),
      y: asGridY(2),
      params: { color: 'blue', pinned: true },
    });
    expect(placeLed.component.params).toEqual({ color: 'blue', pinned: true });
    project = history.execute(placeLed, project);

    const dupCmd = createDuplicateComponentsCommand(
      project.schematic,
      [placeLed.component.id],
      allocator,
      () => asWireId('unused'),
      { offsetX: 4, offsetY: 0 },
    );
    expect(dupCmd.duplicatedComponents[0]?.params).toEqual({ color: 'blue', pinned: true });

    project = history.execute(
      new UpdateComponentPropsCommand(placeLed.component.id, { params: { pinned: false } }),
      project,
    );
    const unpinnedLed = project.schematic.components.find((c) => c.id === placeLed.component.id);
    expect(unpinnedLed?.params).toEqual({ color: 'blue' });
    expect(Object.hasOwn(unpinnedLed?.params ?? {}, 'pinned')).toBe(false);

    project = history.undo(project) as ProjectDocument;
    expect(
      project.schematic.components.find((c) => c.id === placeLed.component.id)?.params,
    ).toEqual({ color: 'blue', pinned: true });
    project = history.redo(project) as ProjectDocument;
    expect(
      Object.hasOwn(
        project.schematic.components.find((c) => c.id === placeLed.component.id)?.params ?? {},
        'pinned',
      ),
    ).toBe(false);
  });

  it('places, normalizes, caps, duplicates, deletes, resizes, and keeps upright (0 deg) anno_note and anno_inline_note with Undo/Redo', () => {
    const allocator = new ComponentIdAllocator();
    const history = new CommandHistory();
    let wireSeq = 0;
    const nextWireId = () => asWireId(`note-w-${++wireSeq}`);
    let project = createEmptyProject('p-notes', 'Multiline Notes', '2026-11-29T00:00:00Z');

    // Place anno_note and anno_inline_note with non-zero rotation, pinned: true, isolatedPins -> stripped & 0 deg
    const placeNote = createPlaceComponentCommand(allocator, {
      typeId: 'anno_note',
      x: asGridX(2),
      y: asGridY(3),
      rotation: 90,
      isolatedPins: ['fake'],
    });
    expect(placeNote.component).toMatchObject({
      typeId: 'anno_note',
      x: 2,
      y: 3,
      rotation: 0,
      label: 'Note',
      params: { text: '' },
    });
    expect(Object.hasOwn(placeNote.component, 'isolatedPins')).toBe(false);

    const placeInlineNote = createPlaceComponentCommand(allocator, {
      typeId: 'anno_inline_note',
      x: asGridX(10),
      y: asGridY(4),
      rotation: 270,
    });
    expect(placeInlineNote.component).toMatchObject({
      typeId: 'anno_inline_note',
      x: 10,
      y: 4,
      rotation: 0,
      label: 'Inline Note',
      params: { width: 10, height: 6, lineStyle: 'dashed', fontSize: 'sm', text: '' },
    });

    const placePinnedNote = createPlaceComponentCommand(allocator, {
      typeId: 'anno_note',
      x: asGridX(0),
      y: asGridY(0),
      params: { text: 'hello\r\nworld', pinned: true },
    });
    expect(placePinnedNote.component.params).toEqual({ text: 'hello\nworld' });
    expect(Object.hasOwn(placePinnedNote.component.params, 'pinned')).toBe(false);

    const placeGate = createPlaceComponentCommand(allocator, {
      typeId: 'gate_not',
      x: asGridX(25),
      y: asGridY(5),
    });

    project = history.execute(placeNote, project);
    project = history.execute(placeInlineNote, project);
    project = history.execute(placeGate, project);

    const noteId = placeNote.component.id;
    const inlineId = placeInlineNote.component.id;
    const gateId = placeGate.component.id;

    // Mixed rotation: gate rotates 90, notes stay 0
    project = history.execute(new RotateComponentsCommand([gateId, noteId, inlineId], 90), project);
    expect(project.schematic.components.find((c) => c.id === gateId)?.rotation).toBe(90);
    expect(project.schematic.components.find((c) => c.id === noteId)?.rotation).toBe(0);
    expect(project.schematic.components.find((c) => c.id === inlineId)?.rotation).toBe(0);

    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.components.find((c) => c.id === gateId)?.rotation).toBe(0);

    // Update anno_note text with normalization, control-char stripping, and Undo/Redo
    project = history.execute(
      new UpdateComponentPropsCommand(noteId, {
        label: 'Design Rationale',
        rotation: 180,
        params: { text: 'Line 1\r\n\tIndented\rLine 3\u0000\u0007\u001f\u007f!' },
      }),
      project,
    );
    expect(project.schematic.components.find((c) => c.id === noteId)).toMatchObject({
      rotation: 0,
      label: 'Design Rationale',
      params: { text: 'Line 1\n\tIndented\nLine 3!' },
    });

    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.components.find((c) => c.id === noteId)).toMatchObject({
      label: 'Note',
      params: { text: '' },
    });

    project = history.redo(project) as ProjectDocument;
    expect(project.schematic.components.find((c) => c.id === noteId)).toMatchObject({
      label: 'Design Rationale',
      params: { text: 'Line 1\n\tIndented\nLine 3!' },
    });

    // Update anno_inline_note atomically (resize + style + fontSize + multiline text) & Undo/Redo
    project = history.execute(
      new UpdateComponentPropsCommand(inlineId, {
        x: asGridX(8),
        y: asGridY(2),
        label: 'Opcode Reference',
        params: {
          width: 18,
          height: 10,
          lineStyle: 'solid',
          fontSize: 'lg',
          text: '000 ADD\r\n001 SUB',
        },
      }),
      project,
    );
    expect(project.schematic.components.find((c) => c.id === inlineId)).toMatchObject({
      x: 8,
      y: 2,
      rotation: 0,
      label: 'Opcode Reference',
      params: {
        width: 18,
        height: 10,
        lineStyle: 'solid',
        fontSize: 'lg',
        text: '000 ADD\n001 SUB',
      },
    });

    // Updating to empty text preserves '' while setting undefined omits key
    project = history.execute(
      new UpdateComponentPropsCommand(noteId, { params: { text: '' } }),
      project,
    );
    const clearedNote = project.schematic.components.find((c) => c.id === noteId);
    expect(clearedNote?.params).toEqual({ text: '' });
    expect(Object.hasOwn(clearedNote?.params ?? {}, 'text')).toBe(true);
    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.components.find((c) => c.id === noteId)?.params).toEqual({
      text: 'Line 1\n\tIndented\nLine 3!',
    });

    // mergeComponentParams: caps at MAX_NOTE_TEXT_LENGTH, omits undefined, ignores non-string
    const overlong = `${'x'.repeat(MAX_NOTE_TEXT_LENGTH)}EXTRA`;
    const capped = mergeComponentParams({}, { text: overlong });
    expect(capped.text).toHaveLength(MAX_NOTE_TEXT_LENGTH);
    expect(capped.text?.endsWith('x')).toBe(true);

    const omittedText = mergeComponentParams(
      { text: 'keep' },
      { text: undefined as unknown as string },
    );
    expect(omittedText).toEqual({});
    expect(Object.hasOwn(omittedText, 'text')).toBe(false);

    const ignoredNonString = mergeComponentParams({}, { text: 123 as unknown as string });
    expect(Object.hasOwn(ignoredNonString, 'text')).toBe(false);

    // UTF-16 surrogate-pair boundary safety when truncating at MAX_NOTE_TEXT_LENGTH
    const hasWellFormedUtf16 = (value: string): boolean => {
      for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
          const next = value.charCodeAt(i + 1);
          if (Number.isNaN(next) || next < 0xdc00 || next > 0xdfff) {
            return false;
          }
          i += 1;
        } else if (code >= 0xdc00 && code <= 0xdfff) {
          return false;
        }
      }
      return true;
    };

    const straddling = `${'a'.repeat(MAX_NOTE_TEXT_LENGTH - 1)}😀`;
    expect(straddling).toHaveLength(MAX_NOTE_TEXT_LENGTH + 1);
    const truncatedStraddling = mergeComponentParams({}, { text: straddling });
    expect(truncatedStraddling.text).toBe('a'.repeat(MAX_NOTE_TEXT_LENGTH - 1));
    expect(truncatedStraddling.text).toHaveLength(MAX_NOTE_TEXT_LENGTH - 1);
    expect(truncatedStraddling.text?.charCodeAt(MAX_NOTE_TEXT_LENGTH - 2)).toBe(0x61);
    expect(hasWellFormedUtf16(truncatedStraddling.text ?? '')).toBe(true);
    expect(() => encodeURIComponent(truncatedStraddling.text ?? '')).not.toThrow();
    expect(new TextDecoder().decode(new TextEncoder().encode(truncatedStraddling.text ?? ''))).toBe(
      truncatedStraddling.text,
    );

    const exactSurrogateFit = `${'a'.repeat(MAX_NOTE_TEXT_LENGTH - 2)}😀`;
    expect(exactSurrogateFit).toHaveLength(MAX_NOTE_TEXT_LENGTH);
    const keptExactFit = mergeComponentParams({}, { text: exactSurrogateFit });
    expect(keptExactFit.text).toBe(exactSurrogateFit);
    expect(keptExactFit.text).toHaveLength(MAX_NOTE_TEXT_LENGTH);
    expect(hasWellFormedUtf16(keptExactFit.text ?? '')).toBe(true);

    const twoTrailingSurrogates = `${'a'.repeat(MAX_NOTE_TEXT_LENGTH - 2)}😀😀`;
    expect(twoTrailingSurrogates).toHaveLength(MAX_NOTE_TEXT_LENGTH + 2);
    const truncatedSecondPair = mergeComponentParams({}, { text: twoTrailingSurrogates });
    expect(truncatedSecondPair.text).toBe(exactSurrogateFit);
    expect(truncatedSecondPair.text).toHaveLength(MAX_NOTE_TEXT_LENGTH);
    expect(hasWellFormedUtf16(truncatedSecondPair.text ?? '')).toBe(true);
    expect(() => encodeURIComponent(truncatedSecondPair.text ?? '')).not.toThrow();

    // UpdateComponentPropsCommand uses mergeComponentParams and preserves well-formed UTF-16 on execute & undo
    project = history.execute(
      new UpdateComponentPropsCommand(noteId, { params: { text: straddling } }),
      project,
    );
    expect(project.schematic.components.find((c) => c.id === noteId)?.params.text).toBe(
      'a'.repeat(MAX_NOTE_TEXT_LENGTH - 1),
    );
    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.components.find((c) => c.id === noteId)?.params.text).toBe(
      'Line 1\n\tIndented\nLine 3!',
    );

    // DuplicateComponentsCommand clones note text and resets rotation to 0
    const dupCmd = createDuplicateComponentsCommand(
      project.schematic,
      [noteId, inlineId],
      allocator,
      nextWireId,
      { offsetX: 3, offsetY: 5 },
    );
    project = history.execute(dupCmd, project);
    expect(project.schematic.components).toHaveLength(5);
    const dupNote = project.schematic.components[3];
    const dupInline = project.schematic.components[4];
    expect(dupNote).toMatchObject({
      typeId: 'anno_note',
      x: 5,
      y: 8,
      rotation: 0,
      label: 'Design Rationale',
      params: { text: 'Line 1\n\tIndented\nLine 3!' },
    });
    expect(dupInline).toMatchObject({
      typeId: 'anno_inline_note',
      x: 11,
      y: 7,
      rotation: 0,
      label: 'Opcode Reference',
      params: {
        width: 18,
        height: 10,
        lineStyle: 'solid',
        fontSize: 'lg',
        text: '000 ADD\n001 SUB',
      },
    });
    expect(dupInline?.params).not.toBe(
      project.schematic.components.find((c) => c.id === inlineId)?.params,
    );

    // DeleteComponentsCommand & Undo
    if (dupNote === undefined || dupInline === undefined) {
      throw new Error('expected duplicated notes');
    }
    project = history.execute(new DeleteComponentsCommand([dupNote.id, dupInline.id]), project);
    expect(project.schematic.components).toHaveLength(3);
    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.components).toHaveLength(5);
  });

  it('supports rotation (0/90/180/270), isolatedPins, duplicate, rubber-banding, and pinned rules for anno_tunnel, io_ascii_input, and io_const_1', () => {
    const allocator = new ComponentIdAllocator();
    const history = new CommandHistory();
    let wireSeq = 0;
    const nextWireId = () => asWireId(`tun-w-${++wireSeq}`);
    let project = createEmptyProject('p-tunnel', 'Tunnel & IO', '2026-12-01T00:00:00Z');

    // io_ascii_input retains pinned: true, while io_const_1 and anno_tunnel strip pinned: true
    const placeAscii = createPlaceComponentCommand(allocator, {
      typeId: 'io_ascii_input',
      x: asGridX(0),
      y: asGridY(0),
      params: { value: 65, pinned: true },
    });
    expect(placeAscii.component.params).toEqual({ value: 65, pinned: true });

    const placeConst1 = createPlaceComponentCommand(allocator, {
      typeId: 'io_const_1',
      x: asGridX(8),
      y: asGridY(0),
      params: { pinned: true },
    });
    expect(Object.hasOwn(placeConst1.component.params, 'pinned')).toBe(false);

    const placeTunnel = createPlaceComponentCommand(allocator, {
      typeId: 'anno_tunnel',
      x: asGridX(14),
      y: asGridY(0),
      rotation: 90,
      label: 'CLK',
      params: { pinned: true },
    });
    expect(placeTunnel.component).toMatchObject({
      typeId: 'anno_tunnel',
      x: 14,
      y: 0,
      rotation: 90,
      label: 'CLK',
      params: {},
    });
    expect(Object.hasOwn(placeTunnel.component.params, 'pinned')).toBe(false);

    project = history.execute(placeAscii, project);
    project = history.execute(placeConst1, project);
    project = history.execute(placeTunnel, project);
    const tunnelId = placeTunnel.component.id;

    // Rotate anno_tunnel 90 -> 180 -> 270 -> 0 with Undo/Redo
    project = history.execute(new RotateComponentsCommand([tunnelId], 90), project);
    expect(project.schematic.components.find((c) => c.id === tunnelId)?.rotation).toBe(180);
    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.components.find((c) => c.id === tunnelId)?.rotation).toBe(90);

    project = history.execute(
      new UpdateComponentPropsCommand(tunnelId, { rotation: 270, label: 'MEM_WE' }),
      project,
    );
    expect(project.schematic.components.find((c) => c.id === tunnelId)).toMatchObject({
      rotation: 270,
      label: 'MEM_WE',
    });
    project = history.undo(project) as ProjectDocument;
    expect(project.schematic.components.find((c) => c.id === tunnelId)).toMatchObject({
      rotation: 90,
      label: 'CLK',
    });

    // Reset tunnel to rotation 0 (io at (14, 1)), wire from io_const_1.out (10,1) -> tunnel.io (14,1)
    project = history.execute(new RotateComponentsCommand([tunnelId], -90), project);
    expect(project.schematic.components.find((c) => c.id === tunnelId)?.rotation).toBe(0);
    project = history.execute(
      new AddWiresCommand([
        {
          id: asWireId('w-c-t'),
          x1: asGridX(10),
          y1: asGridY(1),
          x2: asGridX(14),
          y2: asGridY(1),
          bitWidth: 1,
        },
      ]),
      project,
    );

    // MoveWithRubberBandCommand stretches/doglegs wire attached to anno_tunnel.io cleanly
    project = history.execute(
      createMoveWithRubberBandCommand(project.schematic, [tunnelId], 2, 3, undefined, nextWireId),
      project,
    );
    expect(project.schematic.components.find((c) => c.id === tunnelId)).toMatchObject({
      x: 16,
      y: 3,
    });
    const compiledAfterRb = compileSchematic(project.schematic, { netlistGeneration: 1 });
    expect(compiledAfterRb.ok).toBe(true);
    if (compiledAfterRb.ok) {
      expect(compiledAfterRb.componentNodes.get(placeConst1.component.id)?.out).toBe(
        compiledAfterRb.componentNodes.get(tunnelId)?.io,
      );
    }
    project = history.undo(project) as ProjectDocument;

    // Duplicate anno_tunnel onto wire (offset -2, 0 -> io at (12,1) overlapping w-c-t) isolates 'io' and keeps rotation
    project = history.execute(new RotateComponentsCommand([tunnelId], 180), project);
    const dupTunnel = createDuplicateComponentsCommand(
      project.schematic,
      [tunnelId],
      allocator,
      nextWireId,
      { offsetX: -4, offsetY: 0, wireIds: [], isolateOverlappingPins: true },
    );
    expect(dupTunnel.duplicatedComponents[0]?.rotation).toBe(180);
    expect(dupTunnel.duplicatedComponents[0]?.isolatedPins).toEqual(['io']);
  });
});
