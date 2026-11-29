import { Container, Graphics, type Text } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';
import {
  CommandHistory,
  type CompilerDiagnostic,
  type ComponentId,
  ComponentIdAllocator,
  type CustomComponentTypeId,
  type CustomIcRegistry,
  type GridPoint,
  type NodeId,
  type PlacedComponent,
  type ProjectDocument,
  type RotationDeg,
  type SchematicDocument,
  type SubcircuitDefinition,
  type WireId,
  type WireSegment,
  asComponentId,
  asGridX,
  asGridY,
  asNodeId,
  asWireId,
  buildManhattanPath,
  collectInternalWireIds,
  compileSchematic,
  computeJunctionPoints,
  computeRubberBandPlan,
  createCommitWireRouteCommand,
  createCustomIcRegistry,
  createDuplicateComponentsCommand,
  createEmptyProject,
  createMoveWithRubberBandCommand,
  getComponentDescriptor,
  getComponentPinWorldPositions,
  getDefaultParams,
  normalizeWireSegments,
  planWireSplitCommit,
  pointsToWireSegments,
} from '../core';
import {
  FIT_MIN_ZOOM,
  type InteractionContext,
  type PixiApplicationLike,
  PixiSchematicRenderer,
  RENDERER_ALPHAS,
  RENDERER_COLORS,
  RENDERER_LED_COLORS,
  type SchematicRendererCallbacks,
  type SchematicRendererState,
  SchematicScene,
  UNIT_PX,
  computeFitCamera,
  computeGridLod,
  createCanvasInteractionController,
  createRendererAssets,
  destroyRendererAssets,
  getCameraLod,
  getClampedWireWorldWidth,
  getComponentLabelAnchor,
  getComponentWorldBounds,
  getRotatedFootprint,
  getViewportWorldBounds,
  hitTestCanvasPoint,
  marqueeSelect,
  rectsIntersect,
  resolveWireSnapTarget,
  screenToGrid,
  screenToWorld,
  worldToScreen,
  zoomAtPoint,
} from '../renderer';
import { ZOOM_STOPS, exportProjectBundle, importProjectBundle, stepZoomPercent } from '../storage';
import pixiCanvasSvelteRaw from '../ui/components/PixiCanvas.svelte?raw';
import propertyInspectorSvelteRaw from '../ui/components/PropertyInspector.svelte?raw';
import schematicViewportSvelteRaw from '../ui/components/SchematicViewport.svelte?raw';
import {
  buildDuplicateClosureCircuit,
  buildHalfAdderSubcircuit,
  buildNestedSubcircuitChain,
  buildRotatedCatalogShowcaseCircuit,
  buildRubberBandFixtureCircuit,
  buildTeeJunctionAndCrossoverCircuit,
} from './circuits';
import {
  assertAllWiresOrthogonal,
  createE2EWorkspaceHarness,
  readSabNodeLogicLevel,
  runWorkerTicksAndPoll,
  snapshotSchematicTopology,
} from './harness';

function pt(x: number, y: number): GridPoint {
  return { x: asGridX(x), y: asGridY(y) };
}

function makeWireAlloc(prefix = 'w'): () => WireId {
  let n = 1;
  return () => asWireId(`${prefix}_${n++}`);
}

function makeWire(id: string, x1: number, y1: number, x2: number, y2: number): WireSegment {
  return {
    id: asWireId(id),
    x1: asGridX(x1),
    y1: asGridY(y1),
    x2: asGridX(x2),
    y2: asGridY(y2),
    bitWidth: 1,
  };
}

function makeComp(
  id: number,
  typeId: PlacedComponent['typeId'],
  x: number,
  y: number,
  options: {
    readonly rotation?: RotationDeg;
    readonly label?: string;
    readonly params?: PlacedComponent['params'];
  } = {},
): PlacedComponent {
  return {
    id: asComponentId(id),
    typeId,
    x: asGridX(x),
    y: asGridY(y),
    rotation: options.rotation ?? 0,
    label: options.label ?? '',
    params: options.params ?? getDefaultParams(typeId),
  };
}

function wrapProject(schematic: SchematicDocument): ProjectDocument {
  const base = createEmptyProject('proj-test-1', 'Test Project', '2026-01-01T00:00:00.000Z');
  return {
    ...base,
    schematic,
  };
}

function toRegistry(subcircuits: ReadonlyMap<string, SubcircuitDefinition>): CustomIcRegistry {
  return createCustomIcRegistry([...subcircuits.values()]);
}

function createFakePixiApp(): {
  readonly app: PixiApplicationLike;
  readonly stage: Container;
  readonly renderSpy: ReturnType<typeof vi.fn>;
  readonly resizeSpy: ReturnType<typeof vi.fn>;
  readonly destroySpy: ReturnType<typeof vi.fn>;
} {
  const stage = new Container();
  const canvas = {
    style: {} as CSSStyleDeclaration,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width: 1000,
      height: 700,
      right: 1000,
      bottom: 700,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
  } as unknown as HTMLCanvasElement;

  const renderSpy = vi.fn();
  const resizeSpy = vi.fn();
  const destroySpy = vi.fn();
  const app: PixiApplicationLike = {
    stage,
    canvas,
    renderer: { resize: resizeSpy },
    init: vi.fn(async () => {}),
    render: renderSpy,
    destroy: destroySpy,
  };
  return { app, stage, renderSpy, resizeSpy, destroySpy };
}

function createMockHost(width = 1000, height = 700): HTMLElement {
  return {
    clientWidth: width,
    clientHeight: height,
    appendChild: vi.fn(),
  } as unknown as HTMLElement;
}

function createRendererCallbacks(): SchematicRendererCallbacks {
  return {
    onZoomPercentChange: vi.fn(),
    onCursorGridPos: vi.fn(),
    onSelect: vi.fn(),
    onClearSelection: vi.fn(),
    onPlaceArmedComponent: vi.fn(),
    onCancelArmedPlacement: vi.fn(),
    onMoveComponentsRubberBand: vi.fn(),
    onCommitWireRoute: vi.fn(),
    onPressButton: vi.fn(),
    onReleaseButton: vi.fn(),
    onReleaseAllButtons: vi.fn(),
    onToggleSwitch: vi.fn(),
  };
}

function makeRendererState(
  overrides: Partial<SchematicRendererState> = {},
): SchematicRendererState {
  return {
    components: [],
    wires: [],
    customIcs: createCustomIcRegistry(),
    selectedComponentIds: [],
    selectedWireIds: [],
    compileDiagnostics: [],
    componentNodes: new Map(),
    wireNodes: new Map(),
    junctionPoints: [],
    nodeStates: new Uint8Array(16),
    activeNodeCount: 0,
    heldButtons: new Set<ComponentId>(),
    getPendingSwitchLevel: () => undefined,
    toolMode: 'select',
    armedTypeId: null,
    ghostRotation: 0,
    gridVisible: true,
    snapToGrid: true,
    zoomPercent: 100,
    readOnly: false,
    ...overrides,
  };
}

function makeInteractionCtx(overrides: Partial<InteractionContext> = {}): InteractionContext {
  return {
    schematic: { components: [], wires: [] },
    toolMode: 'select',
    armedComponentTypeId: null,
    ghostRotation: 0,
    selectedComponentIds: [],
    selectedWireIds: [],
    snapToGrid: true,
    readOnly: false,
    camera: { panX: 0, panY: 0, zoom: 1.0 },
    viewport: { width: 1000, height: 700 },
    ...overrides,
  };
}

describe('Tier 1 — Phase 3 Features (#2-#11 Equivalence Classes)', () => {
  // =========================================================================
  // Feature #2: Interactive Manhattan Orthogonal Router (REQ-EDIT-004)
  // =========================================================================
  describe('Feature #2: Interactive Manhattan Orthogonal Router', () => {
    it('T1-P3-F02-01: routes collinear horizontal spans forward and backward into single orthogonal segments', () => {
      const alloc = makeWireAlloc('h');
      const forwardPts = buildManhattanPath(pt(2, 4), pt(9, 4));
      const backwardPts = buildManhattanPath(pt(9, 4), pt(2, 4));

      expect(forwardPts).toEqual([pt(2, 4), pt(9, 4)]);
      expect(backwardPts).toEqual([pt(9, 4), pt(2, 4)]);

      const forwardSegs = pointsToWireSegments(forwardPts, alloc);
      const backwardSegs = pointsToWireSegments(backwardPts, alloc);
      expect(forwardSegs).toHaveLength(1);
      expect(backwardSegs).toHaveLength(1);
      expect(forwardSegs[0]).toMatchObject({ x1: 2, y1: 4, x2: 9, y2: 4, bitWidth: 1 });
      expect(backwardSegs[0]).toMatchObject({ x1: 2, y1: 4, x2: 9, y2: 4, bitWidth: 1 });
      assertAllWiresOrthogonal([...forwardSegs, ...backwardSegs]);
    });

    it('T1-P3-F02-02: routes collinear vertical spans downward and upward into single orthogonal segments', () => {
      const alloc = makeWireAlloc('v');
      const downPts = buildManhattanPath(pt(5, 1), pt(5, 8));
      const upPts = buildManhattanPath(pt(5, 8), pt(5, 1));

      expect(downPts).toEqual([pt(5, 1), pt(5, 8)]);
      expect(upPts).toEqual([pt(5, 8), pt(5, 1)]);

      const downSegs = pointsToWireSegments(downPts, alloc);
      const upSegs = pointsToWireSegments(upPts, alloc);
      expect(downSegs).toHaveLength(1);
      expect(upSegs).toHaveLength(1);
      expect(downSegs[0]).toMatchObject({ x1: 5, y1: 1, x2: 5, y2: 8, bitWidth: 1 });
      expect(upSegs[0]).toMatchObject({ x1: 5, y1: 1, x2: 5, y2: 8, bitWidth: 1 });
      assertAllWiresOrthogonal([...downSegs, ...upSegs]);
    });

    it('T1-P3-F02-03: routes L-bend with horizontal-first orientation preference into 2 orthogonal segments', () => {
      const alloc = makeWireAlloc('hf');
      const pts = buildManhattanPath(pt(1, 2), pt(7, 6), [], 'horizontal-first');
      expect(pts).toEqual([pt(1, 2), pt(7, 2), pt(7, 6)]);

      const segs = pointsToWireSegments(pts, alloc);
      expect(segs).toHaveLength(2);
      expect(segs[0]).toMatchObject({ x1: 1, y1: 2, x2: 7, y2: 2, bitWidth: 1 });
      expect(segs[1]).toMatchObject({ x1: 7, y1: 2, x2: 7, y2: 6, bitWidth: 1 });
      assertAllWiresOrthogonal(segs);
    });

    it('T1-P3-F02-04: routes L-bend with vertical-first orientation preference into 2 orthogonal segments', () => {
      const alloc = makeWireAlloc('vf');
      const pts = buildManhattanPath(pt(1, 2), pt(7, 6), [], 'vertical-first');
      expect(pts).toEqual([pt(1, 2), pt(1, 6), pt(7, 6)]);

      const segs = pointsToWireSegments(pts, alloc);
      expect(segs).toHaveLength(2);
      expect(segs[0]).toMatchObject({ x1: 1, y1: 2, x2: 1, y2: 6, bitWidth: 1 });
      expect(segs[1]).toMatchObject({ x1: 1, y1: 6, x2: 7, y2: 6, bitWidth: 1 });
      assertAllWiresOrthogonal(segs);
    });

    it('T1-P3-F02-05: routes multi-waypoint path without diagonals and collapses monotonic collinear vertices', () => {
      const alloc = makeWireAlloc('mw');
      const pts = buildManhattanPath(pt(0, 0), pt(8, 5), [pt(3, 0), pt(5, 0), pt(5, 3)]);
      expect(pts).toEqual([pt(0, 0), pt(5, 0), pt(5, 3), pt(8, 3), pt(8, 5)]);

      const segs = pointsToWireSegments(pts, alloc);
      expect(segs).toHaveLength(4);
      assertAllWiresOrthogonal(segs);
    });
  });

  // =========================================================================
  // Feature #3: Wire Splitting, Collinear Normalization & T-Junctions
  // =========================================================================
  describe('Feature #3: Wire Splitting, Collinear Normalization & T-Junctions', () => {
    it('T1-P3-F03-01: splits existing wire when new segment terminates in its interior and emits T-junction', () => {
      const alloc = makeWireAlloc('sp');
      const trunk = makeWire('trunk', 2, 4, 10, 4);
      const tap = makeWire('tap', 6, 8, 6, 4);

      const plan = planWireSplitCommit([trunk], [tap], alloc);
      expect(plan.changed).toBe(true);
      expect(plan.removedWireIds).toContain(trunk.id);
      expect(plan.nextWires).toHaveLength(3);
      assertAllWiresOrthogonal(plan.nextWires);

      const junctions = computeJunctionPoints(plan.nextWires);
      expect(junctions).toEqual([{ x: 6, y: 4 }]);
    });

    it('T1-P3-F03-02: new wire starting from interior of existing wire splits trunk and compiles to one NodeId', () => {
      const idAlloc = new ComponentIdAllocator();
      const sw = makeComp(idAlloc.allocate(), 'io_switch', 0, 0); // out (2, 1)
      const not1 = makeComp(idAlloc.allocate(), 'gate_not', 8, 0); // in (8, 1)
      const led = makeComp(idAlloc.allocate(), 'io_led', 8, 4); // in (8, 5)

      const wireAlloc = makeWireAlloc('tj');
      const trunk = makeWire('w_trunk', 2, 1, 8, 1);
      const branchPts = buildManhattanPath(pt(5, 1), pt(8, 5), [], 'vertical-first');
      const branchSegs = pointsToWireSegments(branchPts, wireAlloc);

      const plan = planWireSplitCommit([trunk], branchSegs, wireAlloc, {
        pinPoints: [pt(2, 1), pt(8, 1), pt(8, 5)],
      });
      const compRes = compileSchematic(
        { components: [sw, not1, led], wires: [...plan.nextWires] },
        { netlistGeneration: 1 },
      );
      expect(compRes.ok).toBe(true);
      if (!compRes.ok) return;

      const swNode = compRes.componentNodes.get(sw.id)?.out;
      const notInNode = compRes.componentNodes.get(not1.id)?.in;
      const ledInNode = compRes.componentNodes.get(led.id)?.in;
      expect(swNode).toBeDefined();
      expect(notInNode).toBe(swNode);
      expect(ledInNode).toBe(swNode);
      expect(compRes.junctionPoints).toEqual([{ x: 5, y: 1, nodeId: swNode }]);
    });

    it('T1-P3-F03-03: unbroken perpendicular crossover neither splits segments nor emits crossover junction', () => {
      const idAlloc = new ComponentIdAllocator();
      const fixture = buildTeeJunctionAndCrossoverCircuit(idAlloc);
      const compiled = compileSchematic(fixture.schematic, { netlistGeneration: 1 });
      expect(compiled.ok).toBe(true);
      if (!compiled.ok) return;

      const coords = compiled.junctionPoints.map((j) => `${j.x},${j.y}`).sort();
      expect(coords).toEqual(['4,7', '6,1']);

      const swA = fixture.schematic.components.find((c) => c.label === 'SW_A');
      const swB = fixture.schematic.components.find((c) => c.label === 'SW_B');
      expect(swA).toBeDefined();
      expect(swB).toBeDefined();
      if (!swA || !swB) return;
      expect(compiled.componentNodes.get(swA.id)?.out).not.toBe(
        compiled.componentNodes.get(swB.id)?.out,
      );
    });

    it('T1-P3-F03-04: contiguous and overlapping collinear segments without branch merge into one minimal segment', () => {
      const alloc = makeWireAlloc('mg');
      const w1 = makeWire('w1', 1, 3, 5, 3);
      const w2 = makeWire('w2', 5, 3, 9, 3);
      const wOverlap = makeWire('w3', 3, 3, 7, 3);

      const normalized = normalizeWireSegments([w1, w2, wOverlap], alloc);
      expect(normalized).toHaveLength(1);
      expect(normalized[0]).toMatchObject({ x1: 1, y1: 3, x2: 9, y2: 3, bitWidth: 1 });
    });

    it('T1-P3-F03-05: CommitWireRouteCommand execute -> undo -> redo restores exact original WireIds and coordinates', () => {
      const alloc = makeWireAlloc('cmd');
      const baseWire = makeWire('orig_trunk', 0, 2, 10, 2);
      const initial = wrapProject({ components: [], wires: [baseWire] });

      const tap = makeWire('new_tap', 5, 2, 5, 6);
      const cmd = createCommitWireRouteCommand(initial.schematic, [tap], alloc);
      const history = new CommandHistory();

      const afterExec = history.execute(cmd, initial);
      expect(afterExec.schematic.wires).toHaveLength(3);
      expect(afterExec.schematic.wires.some((w) => w.id === baseWire.id)).toBe(false);

      const afterUndo = history.undo(afterExec);
      expect(afterUndo?.schematic.wires).toEqual([baseWire]);
      if (afterUndo === null) return;

      const afterRedo = history.redo(afterUndo);
      expect(afterRedo?.schematic.wires).toEqual(afterExec.schematic.wires);
    });
  });

  // =========================================================================
  // Feature #4: Rubber-Banding Connected Wires (REQ-EDIT-006, REQ-EDIT-008)
  // =========================================================================
  describe('Feature #4: Rubber-Banding Connected Wires', () => {
    it('T1-P3-F04-01: rigidly translates internal wires when moving a connected subgraph together', () => {
      const idAlloc = new ComponentIdAllocator();
      const fixture = buildRubberBandFixtureCircuit(idAlloc);
      const customIcs = toRegistry(fixture.subcircuits);
      const notCluster = fixture.schematic.components.find((c) => c.label === 'CLUSTER_NOT');
      const andCluster = fixture.schematic.components.find((c) => c.label === 'CLUSTER_AND');
      expect(notCluster && andCluster).toBeTruthy();
      if (!notCluster || !andCluster) return;

      const wireAlloc = makeWireAlloc('rb1');
      const plan = computeRubberBandPlan(
        fixture.schematic,
        [notCluster.id, andCluster.id],
        2,
        3,
        customIcs,
        wireAlloc,
      );

      assertAllWiresOrthogonal(plan.nextWires);
      const movedDoc: SchematicDocument = {
        components: [...plan.nextComponents],
        wires: [...plan.nextWires],
      };
      const compiled = compileSchematic(movedDoc, {
        netlistGeneration: 1,
        customIcs,
      });
      expect(compiled.ok).toBe(true);
      if (!compiled.ok) return;

      const movedNot = plan.nextComponents.find((c) => c.id === notCluster.id);
      const movedAnd = plan.nextComponents.find((c) => c.id === andCluster.id);
      expect(movedNot).toMatchObject({ x: notCluster.x + 2, y: notCluster.y + 3 });
      expect(movedAnd).toMatchObject({ x: andCluster.x + 2, y: andCluster.y + 3 });
      expect(compiled.componentNodes.get(notCluster.id)?.out).toBe(
        compiled.componentNodes.get(andCluster.id)?.b,
      );
    });

    it('T1-P3-F04-02: collinear horizontal shift stretches/contracts horizontal wire in place without extra bends', () => {
      const sw = makeComp(1, 'io_switch', 0, 2);
      const led = makeComp(2, 'io_led', 8, 2);
      const w = makeWire('w_h', 2, 3, 8, 3);
      const doc: SchematicDocument = { components: [sw, led], wires: [w] };

      const plan = computeRubberBandPlan(doc, [led.id], 4, 0, undefined, makeWireAlloc('col'));
      expect(plan.nextWires).toHaveLength(1);
      expect(plan.nextWires[0]).toMatchObject({ x1: 2, y1: 3, x2: 12, y2: 3 });
      assertAllWiresOrthogonal(plan.nextWires);
    });

    it('T1-P3-F04-03: perpendicular shift of horizontal wire creates 3-segment Z-dogleg at Math.trunc midpoint', () => {
      const sw = makeComp(1, 'io_switch', 0, 2);
      const led = makeComp(2, 'io_led', 9, 2);
      const w = makeWire('w_h', 2, 3, 9, 3);
      const doc: SchematicDocument = { components: [sw, led], wires: [w] };

      const plan = computeRubberBandPlan(doc, [led.id], 0, 4, undefined, makeWireAlloc('zh'));
      assertAllWiresOrthogonal(plan.nextWires);
      expect(plan.nextWires).toHaveLength(3);

      const midX = Math.trunc((9 + 2) / 2);
      const verticalSeg = plan.nextWires.find((seg) => seg.x1 === seg.x2);
      expect(verticalSeg).toBeDefined();
      expect(verticalSeg?.x1).toBe(midX);
      expect(Math.min(verticalSeg?.y1 ?? 0, verticalSeg?.y2 ?? 0)).toBe(3);
      expect(Math.max(verticalSeg?.y1 ?? 0, verticalSeg?.y2 ?? 0)).toBe(7);
    });

    it('T1-P3-F04-04: perpendicular shift of vertical wire creates 3-segment Z-dogleg at Math.trunc midY', () => {
      const sw = makeComp(1, 'io_switch', 3, 0, { rotation: 90 });
      const led = makeComp(2, 'io_led', 3, 9, { rotation: 90 });
      const w = makeWire('w_v', 4, 2, 4, 9);
      const doc: SchematicDocument = { components: [sw, led], wires: [w] };

      const plan = computeRubberBandPlan(doc, [led.id], 3, 0, undefined, makeWireAlloc('zv'));
      assertAllWiresOrthogonal(plan.nextWires);
      expect(plan.nextWires).toHaveLength(3);

      const midY = Math.trunc((9 + 2) / 2);
      const horizontalSeg = plan.nextWires.find((seg) => seg.y1 === seg.y2 && seg.y1 === midY);
      expect(horizontalSeg).toBeDefined();
      expect(Math.min(horizontalSeg?.x1 ?? 0, horizontalSeg?.x2 ?? 0)).toBe(4);
      expect(Math.max(horizontalSeg?.x1 ?? 0, horizontalSeg?.x2 ?? 0)).toBe(7);
    });

    it('T1-P3-F04-05: MoveWithRubberBandCommand execute -> undo -> redo restores exact pre-move components, WireIds, and NodeIds', () => {
      const idAlloc = new ComponentIdAllocator();
      const fixture = buildRubberBandFixtureCircuit(idAlloc);
      const customIcs = toRegistry(fixture.subcircuits);
      const notCluster = fixture.schematic.components.find((c) => c.label === 'CLUSTER_NOT');
      const andCluster = fixture.schematic.components.find((c) => c.label === 'CLUSTER_AND');
      expect(notCluster && andCluster).toBeTruthy();
      if (!notCluster || !andCluster) return;

      const beforeSnap = snapshotSchematicTopology(fixture.schematic);
      const cmd = createMoveWithRubberBandCommand(
        fixture.schematic,
        [notCluster.id, andCluster.id],
        2,
        2,
        customIcs,
        makeWireAlloc('rbcmd'),
      );
      const history = new CommandHistory();

      const afterMove = history.execute(cmd, wrapProject(fixture.schematic));
      assertAllWiresOrthogonal(afterMove.schematic.wires);
      const compiledMoved = compileSchematic(afterMove.schematic, { netlistGeneration: 1 });
      expect(compiledMoved.ok).toBe(true);

      const afterUndo = history.undo(afterMove);
      expect(afterUndo).not.toBeNull();
      if (afterUndo === null) return;
      expect(snapshotSchematicTopology(afterUndo.schematic)).toEqual(beforeSnap);

      const afterRedo = history.redo(afterUndo);
      expect(afterRedo).not.toBeNull();
      if (afterRedo === null) return;
      expect(snapshotSchematicTopology(afterRedo.schematic)).toEqual(
        snapshotSchematicTopology(afterMove.schematic),
      );
    });
  });

  // =========================================================================
  // Feature #5: Compiler wireNodes & Shorted-Net Extraction
  // =========================================================================
  describe('Feature #5: Compiler wireNodes & Shorted-Net Extraction', () => {
    it('T1-P3-F05-01: maps every multi-segment net wire to same NodeId as connected component pins', () => {
      const sw = makeComp(1, 'io_switch', 0, 0);
      const notGate = makeComp(2, 'gate_not', 6, 2);
      const led = makeComp(3, 'io_led', 12, 2);

      const w1a = makeWire('w1a', 2, 1, 4, 1);
      const w1b = makeWire('w1b', 4, 1, 4, 3);
      const w1c = makeWire('w1c', 4, 3, 6, 3);
      const w2 = makeWire('w2', 8, 3, 12, 3);

      const res = compileSchematic(
        { components: [sw, notGate, led], wires: [w1a, w1b, w1c, w2] },
        { netlistGeneration: 1 },
      );
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      const net1 = res.componentNodes.get(sw.id)?.out;
      const net2 = res.componentNodes.get(notGate.id)?.out;
      expect(net1).toBeDefined();
      expect(net2).toBeDefined();
      expect(net1).not.toBe(net2);

      expect(res.wireNodes.get(w1a.id)).toBe(net1);
      expect(res.wireNodes.get(w1b.id)).toBe(net1);
      expect(res.wireNodes.get(w1c.id)).toBe(net1);
      expect(res.wireNodes.get(w2.id)).toBe(net2);
    });

    it('T1-P3-F05-02: floating wire not attached to any component pin still receives a valid dense NodeId', () => {
      const floating = makeWire('w_float', 10, 10, 15, 10);
      const res = compileSchematic({ components: [], wires: [floating] }, { netlistGeneration: 1 });
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      const nodeId = res.wireNodes.get(floating.id);
      expect(nodeId).toBeDefined();
      expect(nodeId).toBeGreaterThanOrEqual(0);
      expect(nodeId).toBeLessThan(res.netlist.nodeCount);
    });

    it('T1-P3-F05-03: T-junction fanout emits CompiledJunctionPoint with NodeId matching branch wireNodes', () => {
      const idAlloc = new ComponentIdAllocator();
      const fixture = buildTeeJunctionAndCrossoverCircuit(idAlloc);
      const res = compileSchematic(fixture.schematic, { netlistGeneration: 1 });
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.junctionPoints.length).toBeGreaterThanOrEqual(2);
      for (const jp of res.junctionPoints) {
        const touching = fixture.schematic.wires.filter(
          (w) => (w.x1 === jp.x && w.y1 === jp.y) || (w.x2 === jp.x && w.y2 === jp.y),
        );
        expect(touching.length).toBeGreaterThanOrEqual(3);
        for (const w of touching) {
          expect(res.wireNodes.get(w.id)).toBe(jp.nodeId);
        }
      }
    });

    it('T1-P3-F05-04: shorted outputs emit MULTI_DRIVER_CONTENTION with exact shorted chain in conflictedWireIds', () => {
      const sw1 = makeComp(1, 'io_switch', 0, 0);
      const sw2 = makeComp(2, 'io_switch', 8, 2);
      const unrelatedBtn = makeComp(3, 'io_button', 0, 10);
      const unrelatedLed = makeComp(4, 'io_led', 6, 10);

      const s1 = makeWire('short_1', 2, 1, 10, 1);
      const s2 = makeWire('short_2', 10, 1, 10, 3);
      const okWire = makeWire('ok_wire', 2, 11, 6, 11);

      const res = compileSchematic(
        { components: [sw1, sw2, unrelatedBtn, unrelatedLed], wires: [s1, s2, okWire] },
        { netlistGeneration: 1 },
      );
      expect(res.ok).toBe(false);
      if (res.ok) return;

      const diag = res.diagnostics.find((d) => d.code === 'MULTI_DRIVER_CONTENTION');
      expect(diag).toBeDefined();
      expect(diag?.nodeId).toBeDefined();
      expect(diag?.conflictedWireIds).toBeDefined();
      expect(new Set(diag?.conflictedWireIds)).toEqual(new Set([s1.id, s2.id]));
      expect(diag?.conflictedWireIds).not.toContain(okWire.id);
    });

    it('T1-P3-F05-05: custom IC instance at root includes only root WireIds in wireNodes without leaking internal IC WireIds', () => {
      const idAlloc = new ComponentIdAllocator();
      const { definition: halfAdder } = buildHalfAdderSubcircuit(idAlloc);
      const customIcs = createCustomIcRegistry([halfAdder]);

      const swA = makeComp(idAlloc.allocate(), 'io_switch', 0, 0);
      const swB = makeComp(idAlloc.allocate(), 'io_switch', 0, 4);
      const ic = makeComp(idAlloc.allocate(), halfAdder.typeId, 8, 0);
      const ledSum = makeComp(idAlloc.allocate(), 'io_led', 16, 0);
      const ledCarry = makeComp(idAlloc.allocate(), 'io_led', 16, 4);

      const rootWires: WireSegment[] = [
        makeWire('root_a', 2, 1, 8, 1),
        makeWire('root_b1', 2, 5, 5, 5),
        makeWire('root_b2', 5, 5, 5, 2),
        makeWire('root_b3', 5, 2, 8, 2),
        makeWire('root_s', 12, 1, 16, 1),
        makeWire('root_c1', 12, 2, 14, 2),
        makeWire('root_c2', 14, 2, 14, 5),
        makeWire('root_c3', 14, 5, 16, 5),
      ];

      const res = compileSchematic(
        { components: [swA, swB, ic, ledSum, ledCarry], wires: rootWires },
        { netlistGeneration: 1, customIcs },
      );
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      const rootWireIds = new Set(rootWires.map((w) => w.id));
      expect(res.wireNodes.size).toBe(rootWires.length);
      for (const wid of res.wireNodes.keys()) {
        expect(rootWireIds.has(wid)).toBe(true);
      }
      for (const internalWire of halfAdder.schematic.wires) {
        expect(res.wireNodes.has(internalWire.id)).toBe(false);
      }
    });
  });

  // =========================================================================
  // Feature #6: Duplicate with Internal Wires (REQ-EDIT-003)
  // =========================================================================
  describe('Feature #6: Duplicate with Internal Wires', () => {
    it('T1-P3-F06-01: duplicates 2 connected components and their connecting wire (+2,+2) with isolated NodeIds', () => {
      const idAlloc = new ComponentIdAllocator();
      const sw = makeComp(idAlloc.allocate(), 'io_switch', 0, 0);
      const notGate = makeComp(idAlloc.allocate(), 'gate_not', 6, 0);
      const w = makeWire('w_conn', 2, 1, 6, 1);
      const doc: SchematicDocument = { components: [sw, notGate], wires: [w] };

      const internalIds = collectInternalWireIds(doc, [sw.id, notGate.id]);
      expect(internalIds).toEqual([w.id]);

      const cmd = createDuplicateComponentsCommand(
        doc,
        [sw.id, notGate.id],
        idAlloc,
        makeWireAlloc('dup'),
        { offsetX: 2, offsetY: 2, wireIds: internalIds },
      );
      const next = cmd.execute(wrapProject(doc));
      expect(next.schematic.components).toHaveLength(4);
      expect(next.schematic.wires).toHaveLength(2);

      const clonedWire = next.schematic.wires.find((seg) => seg.id !== w.id);
      expect(clonedWire).toMatchObject({ x1: 4, y1: 3, x2: 8, y2: 3 });

      const compiled = compileSchematic(next.schematic, { netlistGeneration: 1 });
      expect(compiled.ok).toBe(true);
      if (!compiled.ok || !clonedWire) return;
      expect(compiled.wireNodes.get(w.id)).not.toBe(compiled.wireNodes.get(clonedWire.id));
    });

    it('T1-P3-F06-02: duplicates multi-segment internal wire network connecting selected components', () => {
      const idAlloc = new ComponentIdAllocator();
      const fixture = buildDuplicateClosureCircuit(idAlloc);
      const customIcs = toRegistry(fixture.subcircuits);
      const swIn = fixture.schematic.components.find((c) => c.label === 'DUP_SW');
      const notIn = fixture.schematic.components.find((c) => c.label === 'DUP_NOT');
      expect(swIn && notIn).toBeTruthy();
      if (!swIn || !notIn) return;

      const collected = collectInternalWireIds(
        fixture.schematic,
        [swIn.id, notIn.id],
        [],
        customIcs,
      );
      expect(collected).toHaveLength(3);
      for (const wid of collected) {
        const w = fixture.schematic.wires.find((seg) => seg.id === wid);
        expect(w).toBeDefined();
      }
    });

    it('T1-P3-F06-03: duplicating subset [swIn, notIn] clones internal wires while excluding bridge to unselected component', () => {
      const idAlloc = new ComponentIdAllocator();
      const fixture = buildDuplicateClosureCircuit(idAlloc);
      const customIcs = toRegistry(fixture.subcircuits);
      const swIn = fixture.schematic.components.find((c) => c.label === 'DUP_SW');
      const notIn = fixture.schematic.components.find((c) => c.label === 'DUP_NOT');
      const notExt = fixture.schematic.components.find((c) => c.label === 'EXT_NOT');
      expect(swIn && notIn && notExt).toBeTruthy();
      if (!swIn || !notIn || !notExt) return;

      const collected = new Set(
        collectInternalWireIds(fixture.schematic, [swIn.id, notIn.id], [], customIcs),
      );
      const notInOut = getComponentPinWorldPositions(notIn)[1];
      expect(notInOut).toBeDefined();
      if (!notInOut) return;

      const externalBridge = fixture.schematic.wires.find(
        (w) =>
          (w.x1 === notInOut.x && w.y1 === notInOut.y) ||
          (w.x2 === notInOut.x && w.y2 === notInOut.y),
      );
      expect(externalBridge).toBeDefined();
      if (!externalBridge) return;
      expect(collected.has(externalBridge.id)).toBe(false);
    });

    it('T1-P3-F06-04: WorkspaceLogic.duplicateSelected duplicates pure-wire selection (+2,+2) and selects cloned WireIds', async () => {
      const h = await createE2EWorkspaceHarness();
      try {
        const w = makeWire('pure_w', 2, 2, 6, 2);
        h.workspace.addWires([w]);
        h.workspace.selectWire(w.id);

        const duplicatedComps = h.workspace.duplicateSelected();
        expect(duplicatedComps).toEqual([]);
        expect(h.workspace.activeProject.schematic.wires).toHaveLength(2);
        expect(h.workspace.selectedComponentIds).toEqual([]);
        expect(h.workspace.selectedWireIds).toHaveLength(1);

        const clonedId = h.workspace.selectedWireIds[0];
        expect(clonedId).toBeDefined();
        expect(clonedId).not.toBe(w.id);
        const clonedWire = h.workspace.activeProject.schematic.wires.find(
          (seg) => seg.id === clonedId,
        );
        expect(clonedWire).toMatchObject({ x1: 4, y1: 4, x2: 8, y2: 4 });
      } finally {
        h.dispose();
      }
    });

    it('T1-P3-F06-05: WorkspaceLogic duplicateSelected -> Ctrl/Cmd+Z Undo -> Ctrl/Cmd+Shift+Z Redo round-trip (R4 zero-connection clones)', async () => {
      const h = await createE2EWorkspaceHarness();
      try {
        const sw = h.workspace.placeComponent('io_switch', { x: 0, y: 0 });
        const led = h.workspace.placeComponent('io_led', { x: 6, y: 0 });
        expect(sw && led).toBeTruthy();
        if (!sw || !led) return;
        h.workspace.commitWireRoute([pt(2, 1), pt(6, 1)]);
        const beforeSnap = snapshotSchematicTopology(h.workspace.activeProject.schematic);

        h.workspace.selectComponents([sw.id, led.id]);
        h.dispatchKeydown({ key: 'd', ctrlKey: true });
        expect(h.workspace.activeProject.schematic.components).toHaveLength(4);
        expect(h.workspace.activeProject.schematic.wires).toHaveLength(1);
        expect(h.workspace.selectedComponentIds).toHaveLength(2);
        expect(h.workspace.selectedWireIds).toEqual([]);
        const [dupSwId, dupLedId] = h.workspace.selectedComponentIds;
        expect(dupSwId !== undefined && dupLedId !== undefined).toBe(true);
        if (dupSwId !== undefined && dupLedId !== undefined) {
          expect(h.workspace.getComponentPinNodes(dupSwId)?.out).not.toBe(
            h.workspace.getComponentPinNodes(dupLedId)?.in,
          );
          expect(h.workspace.getComponentPinNodes(dupSwId)?.out).not.toBe(
            h.workspace.getComponentPinNodes(sw.id)?.out,
          );
        }

        h.dispatchKeydown({ key: 'z', ctrlKey: true });
        expect(snapshotSchematicTopology(h.workspace.activeProject.schematic)).toEqual(beforeSnap);

        h.dispatchKeydown({ key: 'z', ctrlKey: true, shiftKey: true });
        expect(h.workspace.activeProject.schematic.components).toHaveLength(4);
        expect(h.workspace.activeProject.schematic.wires).toHaveLength(1);
      } finally {
        h.dispose();
      }
    });
  });

  // =========================================================================
  // Feature #7: Infinite Grid Camera, Pan, Cursor-Centered Zoom, Fit & Culling
  // =========================================================================
  describe('Feature #7: Infinite Grid Camera, Pan, Zoom, Fit & Culling', () => {
    it('T1-P3-F07-01: screenToWorld, worldToScreen, and screenToGrid round-trip across pan and zoom levels', () => {
      const cameras = [
        { panX: 48, panY: 72, zoom: 0.5 },
        { panX: -120, panY: 36, zoom: 1.0 },
        { panX: 250, panY: -80, zoom: 2.0 },
      ];
      for (const cam of cameras) {
        const world = { x: 7 * UNIT_PX, y: 11 * UNIT_PX };
        const screen = worldToScreen(world.x, world.y, cam);
        const back = screenToWorld(screen.x, screen.y, cam);
        expect(back.x).toBeCloseTo(world.x, 8);
        expect(back.y).toBeCloseTo(world.y, 8);
        expect(screenToGrid(screen.x, screen.y, cam)).toEqual({ x: 7, y: 11 });
      }
    });

    it('T1-P3-F07-02: zoomAtPoint preserves the exact world point under cursor across zoom-in and zoom-out', () => {
      const cam0 = { panX: 48, panY: 72, zoom: 1.0 };
      const anchorX = 420;
      const anchorY = 315;
      const worldBefore = screenToWorld(anchorX, anchorY, cam0);

      const zoomedIn = zoomAtPoint(cam0, 2.5, anchorX, anchorY);
      const worldAfterIn = screenToWorld(anchorX, anchorY, zoomedIn);
      expect(worldAfterIn.x).toBeCloseTo(worldBefore.x, 8);
      expect(worldAfterIn.y).toBeCloseTo(worldBefore.y, 8);

      const zoomedOut = zoomAtPoint(zoomedIn, 0.4, anchorX, anchorY);
      const worldAfterOut = screenToWorld(anchorX, anchorY, zoomedOut);
      expect(worldAfterOut.x).toBeCloseTo(worldBefore.x, 8);
      expect(worldAfterOut.y).toBeCloseTo(worldBefore.y, 8);
    });

    it('T1-P3-F07-03: computeFitCamera fits non-empty multi-component circuit within padded viewport and centers it', () => {
      const idAlloc = new ComponentIdAllocator();
      const fixture = buildRubberBandFixtureCircuit(idAlloc);
      const customIcs = toRegistry(fixture.subcircuits);
      const viewport = { width: 1000, height: 700 };

      const fitCam = computeFitCamera(fixture.schematic, viewport, customIcs);
      expect(fitCam.zoom).toBeGreaterThanOrEqual(FIT_MIN_ZOOM);
      expect(fitCam.zoom).toBeLessThanOrEqual(1.5);

      for (const comp of fixture.schematic.components) {
        const b = getComponentWorldBounds(comp, customIcs);
        const tl = worldToScreen(b.minX, b.minY, fitCam);
        const br = worldToScreen(b.maxX, b.maxY, fitCam);
        expect(tl.x).toBeGreaterThanOrEqual(48 - 0.5);
        expect(tl.y).toBeGreaterThanOrEqual(68 - 0.5);
        expect(br.x).toBeLessThanOrEqual(viewport.width - 48 + 0.5);
        expect(br.y).toBeLessThanOrEqual(viewport.height - 68 + 0.5);
      }
    });

    it('T1-P3-F07-04: getViewportWorldBounds and rectsIntersect distinguish visible vs off-screen components', () => {
      const nearComp = makeComp(1, 'gate_not', 4, 4);
      const farComp = makeComp(2, 'io_led', 120, 90);
      const cam = { panX: 0, panY: 0, zoom: 1.0 };
      const viewBounds = getViewportWorldBounds(cam, { width: 800, height: 600 }, 24);

      expect(rectsIntersect(getComponentWorldBounds(nearComp), viewBounds)).toBe(true);
      expect(rectsIntersect(getComponentWorldBounds(farComp), viewBounds)).toBe(false);
    });

    it('T1-P3-F07-05: 4-tier camera LOD transitions across 1.0, 0.65, 0.40, and 0.30 toggle grid, labels, pins, and wire width', () => {
      const lod1 = getCameraLod(1.0);
      expect(lod1).toMatchObject({
        tier: 1,
        showMinorGridDots: true,
        minorGridAlpha: RENDERER_ALPHAS.gridMinorFull,
        showMicroLabels: true,
        showPinDots: true,
        showPrimaryLabels: true,
      });

      const lod2 = getCameraLod(0.65);
      expect(lod2).toMatchObject({
        tier: 2,
        showMinorGridDots: true,
        minorGridAlpha: RENDERER_ALPHAS.gridMinorMid,
        showMicroLabels: true,
        showPinDots: true,
        showPrimaryLabels: true,
      });

      const lod3 = getCameraLod(0.4);
      expect(lod3).toMatchObject({
        tier: 3,
        showMinorGridDots: false,
        minorGridAlpha: 0,
        showMicroLabels: false,
        showPinDots: false,
        showPrimaryLabels: true,
      });

      const lod4 = getCameraLod(0.3);
      expect(lod4).toMatchObject({
        tier: 4,
        showMinorGridDots: false,
        showMicroLabels: false,
        showPinDots: false,
        showPrimaryLabels: false,
      });
      expect(getClampedWireWorldWidth(2, 0.3) * 0.3).toBeGreaterThanOrEqual(1.25 - 1e-9);
    });

    it('R2: adaptive ZOOM_STOPS stepping and O(1) deep-zoom grid LOD work end-to-end down to 1%', () => {
      expect(ZOOM_STOPS[0]).toBe(1);
      expect(ZOOM_STOPS[ZOOM_STOPS.length - 1]).toBe(400);
      expect(stepZoomPercent(25, -1)).toBe(20);
      expect(stepZoomPercent(30, -1)).toBe(25);
      expect(stepZoomPercent(13, 1)).toBe(15);

      const stage = new Container();
      const assets = createRendererAssets();
      const scene = new SchematicScene(stage, assets);
      const moveToSpy = vi.spyOn(Graphics.prototype, 'moveTo');
      try {
        expect(computeGridLod(0.01, true)).toMatchObject({
          majorGridStepUnits: 125,
          majorLineAlpha: RENDERER_ALPHAS.gridMajorLineFar,
        });
        moveToSpy.mockClear();
        scene.setCamera({ panX: 0, panY: 0, zoom: 0.01 }, { width: 1920, height: 1080 });
        expect(moveToSpy.mock.calls.length).toBeLessThanOrEqual(120);
      } finally {
        moveToSpy.mockRestore();
        scene.destroy();
        destroyRendererAssets(assets);
      }
    });
  });

  // =========================================================================
  // Feature #8: Cached Geometry & 60fps Zero-Alloc .tint Pipeline
  // =========================================================================
  describe('Feature #8: Cached Geometry & 60fps Zero-Alloc .tint Pipeline', () => {
    it('T1-P3-F08-01: SchematicScene updateLiveSignals mutates .tint/.alpha/.visible on signal flips with zero draw or addChild calls', () => {
      const stage = new Container();
      const assets = createRendererAssets();
      const scene = new SchematicScene(stage, assets);
      try {
        const sw = makeComp(1, 'io_switch', 2, 2);
        const led = makeComp(2, 'io_led', 6, 2, { params: { color: 'blue' } });
        const wire = makeWire('w_sig', 4, 3, 6, 3);
        scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 800, height: 600 });
        scene.syncState({
          components: [sw, led],
          wires: [wire],
          customIcs: createCustomIcRegistry(),
          selectedComponentIds: [],
          selectedWireIds: [],
          compileDiagnostics: [],
          componentNodes: new Map([
            [sw.id, { out: asNodeId(0) }],
            [led.id, { in: asNodeId(0) }],
          ]),
          wireNodes: new Map([[wire.id, asNodeId(0)]]),
          junctionPoints: [],
          gridVisible: true,
        });

        const clearSpy = vi.spyOn(Graphics.prototype, 'clear');
        const moveToSpy = vi.spyOn(Graphics.prototype, 'moveTo');
        const lineToSpy = vi.spyOn(Graphics.prototype, 'lineTo');
        const rectSpy = vi.spyOn(Graphics.prototype, 'rect');
        const strokeSpy = vi.spyOn(Graphics.prototype, 'stroke');
        const fillSpy = vi.spyOn(Graphics.prototype, 'fill');
        const addChildSpy = vi.spyOn(Container.prototype, 'addChild');

        const states = new Uint8Array([0]);
        scene.updateLiveSignals(states, 1, new Set(), () => undefined);
        const wireCore = scene.wireLayer.children[0]?.children[1];
        const ledBody = scene.componentLayer.children[1]?.children[0];
        expect(wireCore?.tint).toBe(RENDERER_COLORS.signalLow);
        expect(ledBody?.children[1]?.tint).toBe(RENDERER_LED_COLORS.blue.unlit);

        states[0] = 1;
        scene.updateLiveSignals(states, 1, new Set(), () => undefined);
        expect(wireCore?.tint).toBe(RENDERER_COLORS.signalHigh);
        expect(ledBody?.children[1]?.tint).toBe(RENDERER_LED_COLORS.blue.lit);
        expect(ledBody?.children[3]?.alpha).toBe(RENDERER_ALPHAS.ledHaloLit);

        states[0] = 0;
        scene.updateLiveSignals(states, 1, new Set(), () => undefined);
        expect(wireCore?.tint).toBe(RENDERER_COLORS.signalLow);
        expect(ledBody?.children[1]?.tint).toBe(RENDERER_LED_COLORS.blue.unlit);

        expect(clearSpy).not.toHaveBeenCalled();
        expect(moveToSpy).not.toHaveBeenCalled();
        expect(lineToSpy).not.toHaveBeenCalled();
        expect(rectSpy).not.toHaveBeenCalled();
        expect(strokeSpy).not.toHaveBeenCalled();
        expect(fillSpy).not.toHaveBeenCalled();
        expect(addChildSpy).not.toHaveBeenCalled();
      } finally {
        vi.restoreAllMocks();
        scene.destroy();
        destroyRendererAssets(assets);
      }
    });

    it('T1-P3-F08-02: applies optimistic io_switch and io_button visual overrides immediately before SAB publish', () => {
      const stage = new Container();
      const assets = createRendererAssets();
      const scene = new SchematicScene(stage, assets);
      try {
        const sw = makeComp(1, 'io_switch', 2, 2, { params: { defaultState: 0 } });
        const btn = makeComp(2, 'io_button', 6, 2);
        scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 800, height: 600 });
        scene.syncState({
          components: [sw, btn],
          wires: [],
          customIcs: createCustomIcRegistry(),
          selectedComponentIds: [],
          selectedWireIds: [],
          compileDiagnostics: [],
          componentNodes: new Map([
            [sw.id, { out: asNodeId(0) }],
            [btn.id, { out: asNodeId(1) }],
          ]),
          wireNodes: new Map(),
          junctionPoints: [],
          gridVisible: true,
        });

        const nodeStates = new Uint8Array([0, 0]);
        scene.updateLiveSignals(nodeStates, 2, new Set([btn.id]), (id) =>
          id === sw.id ? 1 : undefined,
        );

        const swBody = scene.componentLayer.children[0]?.children[0];
        const btnBody = scene.componentLayer.children[1]?.children[0];
        expect(swBody?.children[2]?.x).toBe(28);
        expect(swBody?.children[2]?.tint).toBe(RENDERER_COLORS.actuatorActiveStroke);
        expect(btnBody?.children[2]?.tint).toBe(RENDERER_COLORS.actuatorActiveStroke);

        scene.updateLiveSignals(nodeStates, 2, new Set(), () => undefined);
        expect(swBody?.children[2]?.x).toBe(16);
        expect(btnBody?.children[2]?.tint).toBe(RENDERER_COLORS.actuatorIdleStroke);
      } finally {
        scene.destroy();
        destroyRendererAssets(assets);
      }
    });

    it('T1-P3-F08-03: incremental scene diff removes deleted instances while preserving surviving instances and shared assets', () => {
      const stage = new Container();
      const assets = createRendererAssets();
      const scene = new SchematicScene(stage, assets);
      try {
        const sw = makeComp(1, 'io_switch', 2, 2);
        const led = makeComp(2, 'io_led', 6, 2, { params: { color: 'green' } });
        const w = makeWire('w_keep', 4, 3, 6, 3);
        scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 800, height: 600 });

        scene.syncState({
          components: [sw, led],
          wires: [w],
          customIcs: createCustomIcRegistry(),
          selectedComponentIds: [],
          selectedWireIds: [],
          compileDiagnostics: [],
          componentNodes: new Map(),
          wireNodes: new Map(),
          junctionPoints: [],
          gridVisible: true,
        });
        const survivingSwContainer = scene.componentLayer.children[0];
        const survivingWireContainer = scene.wireLayer.children[0];

        const gateNot = makeComp(3, 'gate_not', 10, 2);
        scene.syncState({
          components: [sw, gateNot],
          wires: [w],
          customIcs: createCustomIcRegistry(),
          selectedComponentIds: [],
          selectedWireIds: [],
          compileDiagnostics: [],
          componentNodes: new Map(),
          wireNodes: new Map(),
          junctionPoints: [],
          gridVisible: true,
        });

        expect(scene.getComponentCount()).toBe(2);
        expect(scene.componentLayer.children[0]).toBe(survivingSwContainer);
        expect(scene.wireLayer.children[0]).toBe(survivingWireContainer);
        expect(assets.ledHaloTexture.destroyed).toBe(false);
        expect(assets.unitWireContext.destroyed).toBe(false);
      } finally {
        scene.destroy();
        destroyRendererAssets(assets);
      }
    });

    it('T1-P3-F08-04: off-screen culling skips updates outside viewport bounds and refreshes immediately when revealed', async () => {
      const { app, stage } = createFakePixiApp();
      const renderer = new PixiSchematicRenderer(createRendererCallbacks(), {
        createApplication: () => app,
      });
      try {
        await renderer.init(createMockHost(400, 300));
        renderer.setZoomPercent(100);

        const farWire = makeWire('w_far', 30, 5, 34, 5);
        const nodeStates = new Uint8Array([0]);
        renderer.syncState(
          makeRendererState({
            wires: [farWire],
            wireNodes: new Map([[farWire.id, asNodeId(0)]]),
            nodeStates,
            activeNodeCount: 1,
          }),
        );

        const worldContainer = stage.children[1] as Container;
        const wireLayer = worldContainer.children[1] as Container;
        const farWireCore = wireLayer.children[0]?.children[1];
        expect(farWireCore?.tint).toBe(RENDERER_COLORS.signalLow);

        nodeStates[0] = 1;
        renderer.updateLiveSignals({
          nodeStates,
          activeNodeCount: 1,
          heldButtons: new Set(),
          getPendingSwitchLevel: () => undefined,
        });
        expect(farWireCore?.tint).toBe(RENDERER_COLORS.signalLow);

        renderer.resize(1400, 300);
        expect(farWireCore?.tint).toBe(RENDERER_COLORS.signalHigh);
      } finally {
        renderer.destroy();
      }
    });

    it('T1-P3-F08-05: WorkspaceLogic.registerFrameHook fires after SAB nodeStates drain in strict SAB -> Pixi order', async () => {
      const h = await createE2EWorkspaceHarness();
      const { app, stage } = createFakePixiApp();
      const renderer = new PixiSchematicRenderer(createRendererCallbacks(), {
        createApplication: () => app,
      });
      try {
        await renderer.init(createMockHost(1000, 700));
        const sw = h.workspace.placeComponent('io_switch', { x: 0, y: 0 });
        const led = h.workspace.placeComponent('io_led', { x: 6, y: 0 });
        expect(sw && led).toBeTruthy();
        if (!sw || !led) return;

        h.workspace.commitWireRoute([pt(2, 1), pt(6, 1)]);
        const wireId = h.workspace.activeProject.schematic.wires[0]?.id;
        expect(wireId).toBeDefined();
        if (!wireId) return;

        renderer.syncState(
          makeRendererState({
            components: h.workspace.activeProject.schematic.components,
            wires: h.workspace.activeProject.schematic.wires,
            customIcs: h.workspace.customIcRegistry,
            componentNodes: h.workspace.lastValidComponentNodes,
            wireNodes: h.workspace.lastValidWireNodes,
            junctionPoints: h.workspace.lastValidJunctionPoints,
            nodeStates: h.workspace.nodeStates,
            activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
            heldButtons: h.workspace.heldButtons,
            getPendingSwitchLevel: h.workspace.getPendingSwitchLevel,
          }),
        );

        let hookInvocations = 0;
        const unreg = h.workspace.registerFrameHook(() => {
          hookInvocations += 1;
          renderer.updateLiveSignals({
            nodeStates: h.workspace.nodeStates,
            activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
            heldButtons: h.workspace.heldButtons,
            getPendingSwitchLevel: h.workspace.getPendingSwitchLevel,
          });
        });

        await h.workspace.waitForWorkerSync();
        h.workspace.toggleSwitch(sw.id);
        await runWorkerTicksAndPoll(h, 2);
        expect(hookInvocations).toBeGreaterThan(0);

        const nodeId = h.workspace.lastValidWireNodes.get(wireId);
        expect(nodeId).toBeDefined();
        if (nodeId !== undefined) {
          expect(readSabNodeLogicLevel(h, nodeId)).toBe(1);
        }

        const wireCore = (stage.children[1] as Container).children[1]?.children[0]?.children[1];
        expect(wireCore?.tint).toBe(RENDERER_COLORS.signalHigh);
        expect(h.workspace.getComponentPinStates(led.id).in).toBe(1);
        unreg();
      } finally {
        renderer.destroy();
        h.dispose();
      }
    });
  });

  // =========================================================================
  // Feature #9: Component, Port, Custom IC & Upright Label Visuals
  // =========================================================================
  describe('Feature #9: Component, Port, Custom IC & Upright Label Visuals', () => {
    it('T1-P3-F09-01: renders all 10 COMP-001..010 built-ins + port markers + custom ICs with bounds matching descriptors', () => {
      const idAlloc = new ComponentIdAllocator();
      const fixture = buildRotatedCatalogShowcaseCircuit(idAlloc);
      const customIcs = toRegistry(fixture.subcircuits);
      const compiled = compileSchematic(fixture.schematic, {
        netlistGeneration: 1,
        customIcs,
      });
      expect(compiled.ok).toBe(true);
      if (!compiled.ok) return;

      const stage = new Container();
      const assets = createRendererAssets();
      const scene = new SchematicScene(stage, assets);
      try {
        scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 1800, height: 900 });
        scene.syncState({
          components: fixture.schematic.components,
          wires: fixture.schematic.wires,
          customIcs,
          selectedComponentIds: [],
          selectedWireIds: [],
          compileDiagnostics: [],
          componentNodes: compiled.componentNodes,
          wireNodes: compiled.wireNodes,
          junctionPoints: compiled.junctionPoints,
          gridVisible: true,
        });

        expect(scene.getComponentCount()).toBe(fixture.schematic.components.length);
        for (const comp of fixture.schematic.components) {
          const desc = getComponentDescriptor(comp.typeId, customIcs);
          expect(desc).toBeDefined();
          if (!desc) continue;
          const fp = getRotatedFootprint(desc, comp.rotation);
          const bounds = getComponentWorldBounds(comp, customIcs);
          expect(bounds.maxX - bounds.minX).toBe(fp.gridWidth * UNIT_PX);
          expect(bounds.maxY - bounds.minY).toBe(fp.gridHeight * UNIT_PX);
          const pins = getComponentPinWorldPositions(comp, customIcs);
          for (const pin of pins) {
            expect(pin.x * UNIT_PX).toBeGreaterThanOrEqual(bounds.minX);
            expect(pin.x * UNIT_PX).toBeLessThanOrEqual(bounds.maxX);
            expect(pin.y * UNIT_PX).toBeGreaterThanOrEqual(bounds.minY);
            expect(pin.y * UNIT_PX).toBeLessThanOrEqual(bounds.maxY);
          }
        }
      } finally {
        scene.destroy();
        destroyRendererAssets(assets);
      }
    });

    it('T1-P3-F09-02: all 4 rotations keep bodyContainer top-left aligned with [comp.x*24..maxX] x [comp.y*24..maxY]', () => {
      const idAlloc = new ComponentIdAllocator();
      const { definition: halfAdder } = buildHalfAdderSubcircuit(idAlloc);
      const customIcs = createCustomIcRegistry([halfAdder]);

      const rotations: readonly RotationDeg[] = [0, 90, 180, 270];
      const stage = new Container();
      const assets = createRendererAssets();
      const scene = new SchematicScene(stage, assets);
      try {
        const comps = rotations.map((rot, idx) =>
          makeComp(idx + 1, 'gate_and', idx * 6, 0, { rotation: rot, label: `G_${rot}` }),
        );
        const ics = rotations.map((rot, idx) =>
          makeComp(idx + 10, halfAdder.typeId, idx * 8, 6, { rotation: rot, label: `IC_${rot}` }),
        );
        scene.syncState({
          components: [...comps, ...ics],
          wires: [],
          customIcs,
          selectedComponentIds: [],
          selectedWireIds: [],
          compileDiagnostics: [],
          componentNodes: new Map(),
          wireNodes: new Map(),
          junctionPoints: [],
          gridVisible: true,
        });

        const all = [...comps, ...ics];
        all.forEach((comp, index) => {
          const outer = scene.componentLayer.children[index];
          const body = outer?.children[0];
          expect(outer?.x).toBe(comp.x * UNIT_PX);
          expect(outer?.y).toBe(comp.y * UNIT_PX);
          const desc = getComponentDescriptor(comp.typeId, customIcs);
          expect(desc).toBeDefined();
          if (!desc || !body) return;
          const bw = desc.gridWidth * UNIT_PX;
          const bh = desc.gridHeight * UNIT_PX;
          if (comp.rotation === 0) {
            expect(body.position.x).toBe(0);
            expect(body.position.y).toBe(0);
            expect(body.rotation).toBe(0);
          } else if (comp.rotation === 90) {
            expect(body.position.x).toBe(bh);
            expect(body.position.y).toBe(0);
            expect(body.rotation).toBeCloseTo(Math.PI / 2, 6);
          } else if (comp.rotation === 180) {
            expect(body.position.x).toBe(bw);
            expect(body.position.y).toBe(bh);
            expect(body.rotation).toBeCloseTo(Math.PI, 6);
          } else {
            expect(body.position.x).toBe(0);
            expect(body.position.y).toBe(bw);
            expect(body.rotation).toBeCloseTo(-Math.PI / 2, 6);
          }
        });
      } finally {
        scene.destroy();
        destroyRendererAssets(assets);
      }
    });

    it('T1-P3-F09-03: upright 0-deg labels apply exact anchor/margin rules (LED=14, selected=12, default=8) across rotations', () => {
      const gate0 = makeComp(1, 'gate_and', 2, 2, { rotation: 0, label: 'G0' });
      const gate90 = makeComp(2, 'gate_and', 8, 2, { rotation: 90, label: 'G90' });
      const gate180 = makeComp(3, 'gate_and', 14, 2, { rotation: 180, label: 'G180' });
      const led270 = makeComp(4, 'io_led', 20, 2, { rotation: 270, label: 'LED270' });

      expect(getComponentLabelAnchor(gate0, false)).toEqual({
        x: 2 * 24 + 36,
        y: 2 * 24 - 8,
        anchorX: 0.5,
        anchorY: 1.0,
        rotation: 0,
      });
      expect(getComponentLabelAnchor(gate90, true)).toEqual({
        x: 8 * 24 + 48 + 12,
        y: 2 * 24 + 36,
        anchorX: 0.0,
        anchorY: 0.5,
        rotation: 0,
      });
      expect(getComponentLabelAnchor(gate180, false)).toEqual({
        x: 14 * 24 + 36,
        y: 2 * 24 - 8,
        anchorX: 0.5,
        anchorY: 1.0,
        rotation: 0,
      });
      expect(getComponentLabelAnchor(led270, false)).toEqual({
        x: 20 * 24 + 48 + 14,
        y: 2 * 24 + 24,
        anchorX: 0.0,
        anchorY: 0.5,
        rotation: 0,
      });

      const stage = new Container();
      const assets = createRendererAssets();
      const scene = new SchematicScene(stage, assets);
      try {
        scene.syncState({
          components: [gate0, gate90, gate180, led270],
          wires: [],
          customIcs: createCustomIcRegistry(),
          selectedComponentIds: [gate90.id],
          selectedWireIds: [],
          compileDiagnostics: [],
          componentNodes: new Map(),
          wireNodes: new Map(),
          junctionPoints: [],
          gridVisible: true,
        });
        for (const labelContainer of scene.labelLayer.children) {
          expect(labelContainer.rotation).toBe(0);
          for (const child of labelContainer.children) {
            expect(child.rotation).toBe(0);
          }
        }
      } finally {
        scene.destroy();
        destroyRendererAssets(assets);
      }
    });

    it('T1-P3-F09-04: empty port_input/port_output triggers #f59e0b border tint and "! Needs label" warning pill; labeled clears it', () => {
      const stage = new Container();
      const assets = createRendererAssets();
      const scene = new SchematicScene(stage, assets);
      try {
        const emptyIn = makeComp(1, 'port_input', 2, 2, { label: '' });
        const labeledOut = makeComp(2, 'port_output', 8, 2, { label: 'SUM' });

        scene.syncState({
          components: [emptyIn, labeledOut],
          wires: [],
          customIcs: createCustomIcRegistry(),
          selectedComponentIds: [],
          selectedWireIds: [],
          compileDiagnostics: [],
          componentNodes: new Map(),
          wireNodes: new Map(),
          junctionPoints: [],
          gridVisible: true,
        });

        const emptyBody = scene.componentLayer.children[0]?.children[0];
        expect(emptyBody?.children[1]?.tint).toBe(RENDERER_COLORS.warningBright);
        const emptyLabels = scene.labelLayer.children[0]?.children ?? [];
        const hasWarningText = emptyLabels.some(
          (ch) => 'text' in ch && (ch as Text).text === '! Needs label',
        );
        expect(hasWarningText).toBe(true);

        const labeledBody = scene.componentLayer.children[1]?.children[0];
        expect(labeledBody?.children[1]?.tint).toBe(RENDERER_COLORS.symbolStroke);
        const okLabels = scene.labelLayer.children[1]?.children ?? [];
        expect(okLabels.some((ch) => 'text' in ch && (ch as Text).text === 'SUM')).toBe(true);
        expect(okLabels.some((ch) => 'text' in ch && (ch as Text).text === '! Needs label')).toBe(
          false,
        );
      } finally {
        scene.destroy();
        destroyRendererAssets(assets);
      }
    });

    it('T1-P3-F09-05: custom_* DIP height scaling, io_led 4 color tokens + additive halo, and io_clock Nt subtitle render accurately', () => {
      const idAlloc = new ComponentIdAllocator();
      const { definition: halfAdder } = buildHalfAdderSubcircuit(idAlloc);
      const customIcs = createCustomIcRegistry([halfAdder]);

      const ic = makeComp(10, halfAdder.typeId, 2, 2, { label: 'U_HA' });
      const clk = makeComp(11, 'io_clock', 8, 2, { params: { halfPeriodTicks: 7 } });
      const leds = (['red', 'green', 'yellow', 'blue'] as const).map((color, idx) =>
        makeComp(20 + idx, 'io_led', 2 + idx * 4, 8, { params: { color } }),
      );

      const stage = new Container();
      const assets = createRendererAssets();
      const scene = new SchematicScene(stage, assets);
      try {
        scene.syncState({
          components: [ic, clk, ...leds],
          wires: [],
          customIcs,
          selectedComponentIds: [],
          selectedWireIds: [],
          compileDiagnostics: [],
          componentNodes: new Map(
            leds.map((l, idx) => [l.id, { in: asNodeId(idx) } as Readonly<Record<string, NodeId>>]),
          ),
          wireNodes: new Map(),
          junctionPoints: [],
          gridVisible: true,
        });

        const icDesc = getComponentDescriptor(halfAdder.typeId, customIcs);
        expect(icDesc).toMatchObject({ gridWidth: 4, gridHeight: 3 });

        const clkLabels = scene.labelLayer.children[1]?.children ?? [];
        expect(clkLabels.some((ch) => 'text' in ch && (ch as Text).text === '7t')).toBe(true);

        scene.updateLiveSignals(new Uint8Array([1, 1, 1, 1]), 4, new Set(), () => undefined);
        const ledColors = ['red', 'green', 'yellow', 'blue'] as const;
        ledColors.forEach((color, idx) => {
          const ledBody = scene.componentLayer.children[2 + idx]?.children[0];
          expect(ledBody?.children[1]?.tint).toBe(RENDERER_LED_COLORS[color].lit);
          const halo = ledBody?.children[3];
          expect(halo?.tint).toBe(RENDERER_LED_COLORS[color].lit);
          expect(halo?.alpha).toBe(RENDERER_ALPHAS.ledHaloLit);
        });
      } finally {
        scene.destroy();
        destroyRendererAssets(assets);
      }
    });
  });

  // =========================================================================
  // Feature #10: Pure Hit-Testing & Pointer Interaction Machine
  // =========================================================================
  describe('Feature #10: Pure Hit-Testing & Pointer Interaction Machine', () => {
    it('T1-P3-F10-01: hitTestCanvasPoint enforces inner-actuator > pin > component > wire priority order', () => {
      const btn = makeComp(1, 'io_button', 1, 1); // [24..72, 24..72], actuator center (46,48), out pin (72,48)
      const wire = makeWire('w1', 1, 2, 5, 2); // crosses horizontally through y=48
      const doc: SchematicDocument = { components: [btn], wires: [wire] };

      const hitActuator = hitTestCanvasPoint(46, 48, doc, 1.0);
      expect(hitActuator).toMatchObject({ kind: 'inner-actuator' });
      if (hitActuator?.kind === 'inner-actuator') {
        expect(hitActuator.component.id).toBe(btn.id);
      }

      const hitPin = hitTestCanvasPoint(72, 48, doc, 1.0);
      expect(hitPin).toMatchObject({ kind: 'pin' });
      if (hitPin?.kind === 'pin') {
        expect(hitPin.component.id).toBe(btn.id);
        expect(hitPin.pin.name).toBe('out');
      }

      const hitComp = hitTestCanvasPoint(27, 27, doc, 1.0);
      expect(hitComp).toMatchObject({ kind: 'component' });
      if (hitComp?.kind === 'component') {
        expect(hitComp.component.id).toBe(btn.id);
      }

      const hitWire = hitTestCanvasPoint(100, 48, doc, 1.0);
      expect(hitWire).toMatchObject({ kind: 'wire' });
      if (hitWire?.kind === 'wire') {
        expect(hitWire.wire.id).toBe(wire.id);
      }

      expect(hitTestCanvasPoint(300, 300, doc, 1.0)).toBeNull();
    });

    it('T1-P3-F10-02: outer housing drag moves io_switch/io_button with rubber-band commit; inner actuator toggles/presses without drag', () => {
      const sw = makeComp(1, 'io_switch', 1, 1);
      const led = makeComp(2, 'io_led', 6, 1);
      const wire = makeWire('w1', 3, 2, 6, 2);
      const schematic: SchematicDocument = { components: [sw, led], wires: [wire] };

      const ctrl = createCanvasInteractionController(makeInteractionCtx({ schematic }));

      expect(ctrl.handlePointerDown({ pointerId: 1, button: 0, screenX: 46, screenY: 48 })).toEqual(
        [{ type: 'toggle-switch', componentId: sw.id }],
      );
      ctrl.handlePointerMove({ pointerId: 1, button: 0, screenX: 80, screenY: 80 });
      expect(ctrl.getSnapshot().dragPreview).toBeNull();
      expect(ctrl.handlePointerUp({ pointerId: 1, button: 0, screenX: 80, screenY: 80 })).toEqual(
        [],
      );

      ctrl.handlePointerDown({ pointerId: 2, button: 0, screenX: 27, screenY: 27 });
      ctrl.handlePointerMove({ pointerId: 2, button: 0, screenX: 27 + 48, screenY: 27 + 24 });
      expect(ctrl.getSnapshot().mode).toBe('dragging-components');
      expect(
        ctrl.handlePointerUp({ pointerId: 2, button: 0, screenX: 27 + 48, screenY: 27 + 24 }),
      ).toEqual([{ type: 'move-components-rubberband', componentIds: [sw.id], dx: 2, dy: 1 }]);
    });

    it('T1-P3-F10-03: Unified Intersecting marquee works in all 4 drag directions and Shift additive unions', () => {
      const c1 = makeComp(1, 'gate_not', 2, 2);
      const c2 = makeComp(2, 'io_led', 10, 2);
      const w1 = makeWire('w1', 4, 3, 6, 3);
      const schematic: SchematicDocument = { components: [c1, c2], wires: [w1] };

      const rects = [
        { minX: 40, minY: 40, maxX: 120, maxY: 100 },
        { minX: 120, minY: 100, maxX: 40, maxY: 40 },
        { minX: 120, minY: 40, maxX: 40, maxY: 100 },
        { minX: 40, minY: 100, maxX: 120, maxY: 40 },
      ];
      for (const r of rects) {
        expect(marqueeSelect(r, schematic)).toEqual({
          componentIds: [c1.id],
          wireIds: [w1.id],
        });
      }

      const ctrl = createCanvasInteractionController(
        makeInteractionCtx({ schematic, selectedComponentIds: [c2.id] }),
      );
      ctrl.handlePointerDown({
        pointerId: 1,
        button: 0,
        screenX: 120,
        screenY: 100,
        shiftKey: true,
      });
      ctrl.handlePointerMove({ pointerId: 1, button: 0, screenX: 40, screenY: 40, shiftKey: true });
      const effs = ctrl.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: 40,
        screenY: 40,
        shiftKey: true,
      });
      expect(effs).toEqual([{ type: 'select', componentIds: [c2.id, c1.id], wireIds: [w1.id] }]);
    });

    it('T1-P3-F10-04: Wire (W) multi-waypoint routing with 0.45u snap priority commits split-normalized route', () => {
      const src = makeComp(1, 'io_switch', 0, 0); // out (2, 1) -> (48, 24)
      const dst = makeComp(2, 'io_led', 8, 4); // in (8, 5) -> (192, 120)
      const busWire = makeWire('w_bus', 2, 6, 10, 6); // y=144, x=48..240
      const pinProximityWire = makeWire('w_near', 2, 1, 6, 1);
      const snapDoc: SchematicDocument = { components: [src, dst], wires: [pinProximityWire] };

      // Pin wins over wire within 0.45u
      expect(resolveWireSnapTarget(54, 24, snapDoc, 1.0)).toMatchObject({
        kind: 'pin',
        componentId: src.id,
        pinName: 'out',
      });
      // Wire wins over empty grid outside pin snap radius
      expect(resolveWireSnapTarget(120, 28, snapDoc, 1.0)).toMatchObject({
        kind: 'wire',
        wireId: pinProximityWire.id,
        gridPoint: { x: 5, y: 1 },
      });

      const routeDoc: SchematicDocument = { components: [src, dst], wires: [busWire] };
      const ctrl = createCanvasInteractionController(
        makeInteractionCtx({ schematic: routeDoc, toolMode: 'wire' }),
      );
      ctrl.handlePointerDown({ pointerId: 1, button: 0, screenX: 48, screenY: 24 });
      ctrl.handlePointerUp({ pointerId: 1, button: 0, screenX: 48, screenY: 24 });
      // Add intermediate waypoint on empty grid (5, 1) -> (120, 24)
      ctrl.handlePointerMove({ pointerId: 1, button: 0, screenX: 120, screenY: 24 });
      ctrl.handlePointerDown({ pointerId: 1, button: 0, screenX: 120, screenY: 24 });
      ctrl.handlePointerUp({ pointerId: 1, button: 0, screenX: 120, screenY: 24 });
      expect(ctrl.getSnapshot().wiringPreview?.waypoints).toEqual([pt(5, 1)]);

      // End at dst.in (8, 5) -> (192, 120)
      ctrl.handlePointerMove({ pointerId: 1, button: 0, screenX: 192, screenY: 120 });
      ctrl.handlePointerDown({ pointerId: 1, button: 0, screenX: 192, screenY: 120 });
      const effs = ctrl.handlePointerUp({ pointerId: 1, button: 0, screenX: 192, screenY: 120 });
      expect(effs[0]).toMatchObject({
        type: 'commit-wire-route',
      });
      if (effs[0]?.type === 'commit-wire-route') {
        expect(effs[0].points[0]).toEqual(pt(2, 1));
        expect(effs[0].points[effs[0].points.length - 1]).toEqual(pt(8, 5));
      }
    });

    it('T1-P3-F10-05: Snap 1u vs Snap OFF drag and ghost previews track quantized vs smooth offsets and commit integer grid coords', () => {
      const sw = makeComp(1, 'io_switch', 2, 2);
      const schematic: SchematicDocument = { components: [sw], wires: [] };

      const dragOff = createCanvasInteractionController(
        makeInteractionCtx({ schematic, snapToGrid: false, selectedComponentIds: [sw.id] }),
      );
      dragOff.handlePointerDown({ pointerId: 1, button: 0, screenX: 51, screenY: 51 });
      dragOff.handlePointerMove({ pointerId: 1, button: 0, screenX: 51 + 33, screenY: 51 + 19 });
      expect(dragOff.getSnapshot().dragPreview).toMatchObject({
        visualOffsetX: 33,
        visualOffsetY: 19,
        landingGridDx: 1,
        landingGridDy: 1,
        showLandingOutline: true,
      });
      expect(
        dragOff.handlePointerUp({ pointerId: 1, button: 0, screenX: 51 + 33, screenY: 51 + 19 }),
      ).toEqual([{ type: 'move-components-rubberband', componentIds: [sw.id], dx: 1, dy: 1 }]);

      // Ghost placement centers 2x2u gate_not on cursor (130, 105) -> top-left (106, 81) -> grid (4, 3)
      const ghostOn = createCanvasInteractionController(
        makeInteractionCtx({ armedComponentTypeId: 'gate_not', snapToGrid: true }),
      );
      ghostOn.handlePointerMove({ pointerId: 2, button: 0, screenX: 130, screenY: 105 });
      expect(ghostOn.getSnapshot().ghostPreview).toMatchObject({
        visualWorldX: 4 * UNIT_PX,
        visualWorldY: 3 * UNIT_PX,
        landingGridX: 4,
        landingGridY: 3,
        showLandingOutline: false,
      });
    });
  });

  // =========================================================================
  // Feature #11: <PixiCanvas> Viewport Swap & UI/Inspector Integration
  // =========================================================================
  describe('Feature #11: <PixiCanvas> Viewport Swap & UI/Inspector Integration', () => {
    it('T1-P3-F11-01: WorkspaceLogic commitWireRoute and moveComponentsWithRubberBand hot-reload netlist and Undo/Redo cleanly', async () => {
      const h = await createE2EWorkspaceHarness();
      try {
        const sw = h.workspace.placeComponent('io_switch', { x: 0, y: 0 });
        const led = h.workspace.placeComponent('io_led', { x: 8, y: 0 });
        expect(sw && led).toBeTruthy();
        if (!sw || !led) return;
        const genBefore = h.workspace.netlistGeneration;

        h.workspace.commitWireRoute([pt(2, 1), pt(8, 1)]);
        expect(h.workspace.netlistGeneration).toBeGreaterThan(genBefore);
        const wId = h.workspace.activeProject.schematic.wires[0]?.id;
        expect(wId).toBeDefined();
        if (!wId) return;
        expect(h.workspace.lastValidWireNodes.get(wId)).toBe(
          h.workspace.lastValidComponentNodes.get(sw.id)?.out,
        );

        h.workspace.moveComponentsWithRubberBand([led.id], 0, 3);
        expect(h.workspace.activeProject.schematic.wires).toHaveLength(3);
        assertAllWiresOrthogonal(h.workspace.activeProject.schematic.wires);
        expect(h.workspace.compileDiagnostics).toEqual([]);

        h.workspace.undo();
        expect(h.workspace.activeProject.schematic.wires).toHaveLength(1);
        h.workspace.redo();
        expect(h.workspace.activeProject.schematic.wires).toHaveLength(3);
      } finally {
        h.dispose();
      }
    });

    it('T1-P3-F11-02: WorkspaceLogic selectWire updates selectedWireIds and inspectorMode, and Delete removes selected wire', async () => {
      const h = await createE2EWorkspaceHarness();
      try {
        const sw = h.workspace.placeComponent('io_switch', { x: 0, y: 0 });
        expect(sw).not.toBeNull();
        if (!sw) return;
        h.workspace.commitWireRoute([pt(2, 1), pt(6, 1)]);
        const wId = h.workspace.activeProject.schematic.wires[0]?.id;
        expect(wId).toBeDefined();
        if (!wId) return;

        h.workspace.selectWire(wId);
        expect(h.workspace.selectedWireIds).toEqual([wId]);
        expect(h.workspace.selectedComponentIds).toEqual([]);
        expect(h.workspace.inspectorMode).toBe('multi');

        h.workspace.selectComponent(sw.id, true);
        expect(h.workspace.selectedComponentIds).toEqual([sw.id]);
        h.workspace.selectWire(wId, true);
        expect(h.workspace.selectedWireIds).toEqual([]);
        expect(h.workspace.inspectorMode).toBe('single');

        h.workspace.selectWire(wId);
        h.dispatchKeydown({ key: 'Delete' });
        expect(h.workspace.activeProject.schematic.wires).toHaveLength(0);
      } finally {
        h.dispose();
      }
    });

    it('T1-P3-F11-03: Mode A2 Inspect Internal Circuit manages nested peekIcStack, blocks edits, and keeps root simulation live', async () => {
      const idAlloc = new ComponentIdAllocator();
      const nested = buildNestedSubcircuitChain(idAlloc);
      const outerTypeId = 'custom_ic_outer' as CustomComponentTypeId;
      const innerTypeId = 'custom_ic_inner' as CustomComponentTypeId;
      const h = await createE2EWorkspaceHarness({
        initialProject: nested.project,
      });
      try {
        const clk = h.workspace.placeComponent('io_clock', { x: 0, y: 10 });
        expect(clk).not.toBeNull();
        if (!clk) return;
        const genBeforePeek = h.workspace.netlistGeneration;

        h.workspace.enterIcPeek(outerTypeId);
        expect(h.workspace.peekIcStack).toEqual([outerTypeId]);
        expect(h.workspace.activePeekIc?.typeId).toBe(outerTypeId);
        expect(h.workspace.selectedComponentIds).toEqual([]);

        h.workspace.enterIcPeek(innerTypeId);
        expect(h.workspace.peekIcStack).toEqual([outerTypeId, innerTypeId]);
        expect(h.workspace.activePeekIc?.typeId).toBe(innerTypeId);

        h.workspace.placeComponent('gate_not', { x: 20, y: 20 });
        expect(h.workspace.netlistGeneration).toBe(genBeforePeek);
        expect(h.dispatchKeydown({ key: 'f' }).handled).toBe(true);
        await runWorkerTicksAndPoll(h, 2);
        expect(h.workspace.telemetry.tick).toBeGreaterThanOrEqual(2n);
        expect(h.workspace.getComponentPinStates(clk.id).out).toBeDefined();

        expect(h.dispatchKeydown({ key: 'Escape' }).handled).toBe(true);
        expect(h.workspace.peekIcStack).toEqual([outerTypeId]);
        h.workspace.exitAllIcPeek();
        expect(h.workspace.peekIcStack).toEqual([]);
        expect(h.workspace.activePeekIc).toBeNull();
      } finally {
        h.dispose();
      }
    });

    it('T1-P3-F11-04: Mode A3 multi-selection inspector actions rotate, duplicate components without cloning wires (R4), and delete mixed items; Snap Group retired', async () => {
      const h = await createE2EWorkspaceHarness();
      try {
        expect(propertyInspectorSvelteRaw).not.toContain('Snap Group to Grid');
        expect(propertyInspectorSvelteRaw).toContain('Inspect Internal Circuit');

        const sw = h.workspace.placeComponent('io_switch', { x: 0, y: 0 });
        const notGate = h.workspace.placeComponent('gate_not', { x: 6, y: 0 });
        expect(sw && notGate).toBeTruthy();
        if (!sw || !notGate) return;
        h.workspace.commitWireRoute([pt(2, 1), pt(6, 1)]);
        const origWireId = h.workspace.activeProject.schematic.wires[0]?.id;
        expect(origWireId).toBeDefined();
        if (!origWireId) return;

        h.workspace.selectComponents([sw.id, notGate.id], [origWireId]);
        expect(h.workspace.inspectorMode).toBe('multi');

        h.workspace.rotateSelectedOrGhost(90);
        expect(h.workspace.activeProject.schematic.components.every((c) => c.rotation === 90)).toBe(
          true,
        );

        const clones = h.workspace.duplicateSelected();
        expect(clones).toHaveLength(2);
        expect(h.workspace.activeProject.schematic.components).toHaveLength(4);
        expect(h.workspace.activeProject.schematic.wires).toHaveLength(1);
        expect(h.workspace.selectedWireIds).toEqual([]);
        if (clones[0] && clones[1]) {
          expect(h.workspace.getComponentPinNodes(clones[0].id)?.out).not.toBe(
            h.workspace.getComponentPinNodes(clones[1].id)?.in,
          );
        }

        h.workspace.deleteSelected();
        expect(h.workspace.activeProject.schematic.components).toHaveLength(2);
        expect(h.workspace.activeProject.schematic.wires).toHaveLength(1);
      } finally {
        h.dispose();
      }
    });

    it('T1-P3-F11-05: SchematicViewport swaps CanvasPlaceholderList for PixiCanvas and tickFrame runs SAB -> frameHook order', async () => {
      expect(schematicViewportSvelteRaw).toContain('<PixiCanvas {workspace} />');
      expect(schematicViewportSvelteRaw).not.toContain('CanvasPlaceholderList');
      expect(pixiCanvasSvelteRaw).toContain('registerFrameHook');
      expect(pixiCanvasSvelteRaw).toContain('registerFitHandler');

      const h = await createE2EWorkspaceHarness({ manualStepping: true });
      try {
        const btn = h.workspace.placeComponent('io_button', { x: 0, y: 0 });
        const sw = h.workspace.placeComponent('io_switch', { x: 0, y: 4 });
        expect(btn && sw).toBeTruthy();
        if (!btn || !sw) return;

        const events: string[] = [];
        const unreg = h.workspace.registerFrameHook(() => {
          events.push(
            `hook:held=${String(h.workspace.isButtonHeld(btn.id))},pend=${String(h.workspace.getPendingSwitchLevel(sw.id))}`,
          );
        });

        h.workspace.pressButton(btn.id);
        h.workspace.toggleSwitch(sw.id);
        expect(h.workspace.isButtonHeld(btn.id)).toBe(true);
        expect(h.workspace.getPendingSwitchLevel(sw.id)).toBe(1);

        h.tickFrame(16);
        expect(events.some((e) => e.includes('held=true'))).toBe(true);
        unreg();
      } finally {
        h.dispose();
      }
    });
  });
});

describe('Phase 10 R4: Non-Connecting Canvas Drop & Duplicate', () => {
  it('T1-P10-R4-01: dropping built-in, IO, and Custom IC components onto existing wires/pins creates zero connections or junctions and persists across bundle/IndexedDB save-load', async () => {
    const h = await createE2EWorkspaceHarness();
    try {
      // Package a Custom IC first
      const pIn = h.workspace.placeComponent('port_input', { x: 0, y: 0 }, { label: 'a' });
      const pOut = h.workspace.placeComponent('port_output', { x: 6, y: 0 }, { label: 'y' });
      expect(pIn && pOut).toBeTruthy();
      if (!pIn || !pOut) return;
      h.workspace.commitWireRoute([pt(2, 1), pt(6, 1)]);
      h.workspace.openPackageIcModal();
      h.workspace.setPackageIcName('DropIsoBuf');
      expect(h.workspace.confirmPackageIc()).toBe(true);
      h.workspace.selectComponents(
        h.workspace.activeProject.schematic.components.map((c) => c.id),
        h.workspace.activeProject.schematic.wires.map((w) => w.id),
      );
      h.workspace.deleteSelected();

      // Build live wire: SW1 (0,0) [out=(2,1)] -> wire (2,1)->(14,1) -> LED1 (14,0) [in=(14,1)]
      const sw1 = h.workspace.placeComponent('io_switch', { x: 0, y: 0 });
      const led1 = h.workspace.placeComponent('io_led', { x: 14, y: 0 });
      expect(sw1 && led1).toBeTruthy();
      if (!sw1 || !led1) return;
      h.workspace.commitWireRoute([pt(2, 1), pt(14, 1)]);
      const liveNode = h.workspace.getComponentPinNodes(sw1.id)?.out;
      expect(liveNode).toBeDefined();

      // Drop gate_not directly onto wire (5,0) [in=(5,1), out=(8,1)]
      const droppedGate = h.workspace.placeComponent('gate_not', { x: 5, y: 0 });
      // Drop io_led overlapping SW1.out at (2,0) [in=(2,1)]
      const droppedLed = h.workspace.placeComponent('io_led', { x: 2, y: 0 });
      // Drop Custom IC overlapping wire at (9,0) [a=(9,1), y=(13,1)]
      const droppedIc = h.workspace.placeComponent('custom_dropisobuf' as CustomComponentTypeId, {
        x: 9,
        y: 0,
      });

      expect(droppedGate && droppedLed && droppedIc).toBeTruthy();
      if (!droppedGate || !droppedLed || !droppedIc) return;

      expect(droppedGate.isolatedPins).toEqual(['in', 'out']);
      expect(droppedLed.isolatedPins).toEqual(['in']);
      expect(droppedIc.isolatedPins).toEqual(['a', 'y']);
      expect(h.workspace.hasCompileErrors).toBe(false);
      expect(h.workspace.lastValidJunctionPoints).toHaveLength(0);
      expect(h.workspace.getComponentPinNodes(droppedGate.id)?.in).not.toBe(liveNode);
      expect(h.workspace.getComponentPinNodes(droppedGate.id)?.out).not.toBe(liveNode);
      expect(h.workspace.getComponentPinNodes(droppedLed.id)?.in).not.toBe(liveNode);
      expect(h.workspace.getComponentPinNodes(droppedIc.id)?.a).not.toBe(liveNode);
      expect(h.workspace.getComponentPinNodes(droppedIc.id)?.y).not.toBe(liveNode);

      // Persist via JSON bundle & IndexedDB save/load
      await h.workspace.saveActiveProject();
      const loaded = await h.storageService.loadProject(h.workspace.activeProject.id);
      expect(loaded).not.toBeNull();
      expect(
        loaded?.schematic.components.find((c) => c.id === droppedGate.id)?.isolatedPins,
      ).toEqual(['in', 'out']);

      const bundleJson = exportProjectBundle(h.workspace.activeProject, (typeId) =>
        h.workspace.customIcRegistry.get(typeId as CustomComponentTypeId),
      );
      const imported = importProjectBundle(bundleJson);
      expect(
        imported.schematic.components.find((c) => c.id === droppedIc.id)?.isolatedPins,
      ).toEqual(['a', 'y']);
    } finally {
      h.dispose();
    }
  });

  it('T1-P10-R4-02: Ctrl+D on wired components clones zero wires and isolates overlapping pins while pure-wire Ctrl+D still clones wires', async () => {
    const h = await createE2EWorkspaceHarness();
    try {
      const sw = h.workspace.placeComponent('io_switch', { x: 0, y: 0 });
      const led = h.workspace.placeComponent('io_led', { x: 6, y: 0 });
      const targetWireSw = h.workspace.placeComponent('io_switch', { x: 0, y: 2 });
      const targetWireLed = h.workspace.placeComponent('io_led', { x: 10, y: 2 });
      expect(sw && led && targetWireSw && targetWireLed).toBeTruthy();
      if (!sw || !led || !targetWireSw || !targetWireLed) return;

      h.workspace.commitWireRoute([pt(2, 1), pt(6, 1)]);
      h.workspace.commitWireRoute([pt(2, 3), pt(10, 3)]);
      const wireCountBefore = h.workspace.activeProject.schematic.wires.length;
      const lowerNetNode = h.workspace.getComponentPinNodes(targetWireSw.id)?.out;
      expect(lowerNetNode).toBeDefined();

      // Duplicate sw + led (+2,+2 -> sw.out=(4,3), led.in=(8,3) directly overlapping lower wire!)
      h.workspace.selectComponents([sw.id, led.id]);
      const dupRes = h.dispatchKeydown({ key: 'd', ctrlKey: true, targetTagName: 'BODY' });
      expect(dupRes.handled).toBe(true);
      expect(h.workspace.activeProject.schematic.wires).toHaveLength(wireCountBefore);
      expect(h.workspace.selectedWireIds).toEqual([]);
      expect(h.workspace.hasCompileErrors).toBe(false);

      const [dupSwId, dupLedId] = h.workspace.selectedComponentIds;
      expect(dupSwId !== undefined && dupLedId !== undefined).toBe(true);
      if (dupSwId === undefined || dupLedId === undefined) return;
      const dupSw = h.workspace.activeProject.schematic.components.find((c) => c.id === dupSwId);
      const dupLed = h.workspace.activeProject.schematic.components.find((c) => c.id === dupLedId);
      expect(dupSw?.isolatedPins).toEqual(['out']);
      expect(dupLed?.isolatedPins).toEqual(['in']);
      expect(h.workspace.getComponentPinNodes(dupSwId)?.out).not.toBe(lowerNetNode);
      expect(h.workspace.getComponentPinNodes(dupLedId)?.in).not.toBe(lowerNetNode);
      expect(h.workspace.getComponentPinNodes(dupSwId)?.out).not.toBe(
        h.workspace.getComponentPinNodes(dupLedId)?.in,
      );

      // Pure-wire duplicate still works when selectedComponentIds.length === 0
      const standaloneWireId = h.workspace.activeProject.schematic.wires[0]?.id;
      expect(standaloneWireId).toBeDefined();
      if (!standaloneWireId) return;
      h.workspace.selectWire(standaloneWireId);
      const pureRes = h.dispatchKeydown({ key: 'd', ctrlKey: true, targetTagName: 'BODY' });
      expect(pureRes.handled).toBe(true);
      expect(h.workspace.activeProject.schematic.wires).toHaveLength(wireCountBefore + 1);
      expect(h.workspace.selectedWireIds).toHaveLength(1);
    } finally {
      h.dispose();
    }
  });

  it('T1-P10-R4-03: dragging an isolated dropped component clears isolation, splits destination wire, auto-connects, and Ctrl+Z Undo restores isolation', async () => {
    const h = await createE2EWorkspaceHarness();
    try {
      const sw = h.workspace.placeComponent('io_switch', { x: 0, y: 0 });
      const led = h.workspace.placeComponent('io_led', { x: 10, y: 0 });
      expect(sw && led).toBeTruthy();
      if (!sw || !led) return;
      h.workspace.commitWireRoute([pt(2, 1), pt(10, 1)]);
      const netNode = h.workspace.getComponentPinNodes(sw.id)?.out;
      expect(netNode).toBeDefined();

      // Drop an LED overlapping the wire at (4,0) -> isolated
      const droppedLed = h.workspace.placeComponent('io_led', { x: 4, y: 0 });
      expect(droppedLed?.isolatedPins).toEqual(['in']);
      if (!droppedLed) return;
      expect(h.workspace.getComponentPinNodes(droppedLed.id)?.in).not.toBe(netNode);

      // Verify rubber-band drag preview clears isolatedPins & splits destination wire
      const preview = computeRubberBandPlan(
        h.workspace.activeProject.schematic,
        [droppedLed.id],
        2,
        0,
        h.workspace.customIcRegistry,
        () => asWireId('preview-w'),
      );
      expect(Object.hasOwn(preview.nextComponents[2] ?? {}, 'isolatedPins')).toBe(false);
      expect(preview.nextWires).toHaveLength(2);

      // Commit drag-move (2, 0) -> in=(6,1) on wire
      h.workspace.moveComponentsWithRubberBand([droppedLed.id], 2, 0);
      const movedLed = h.workspace.activeProject.schematic.components.find(
        (c) => c.id === droppedLed.id,
      );
      expect(Object.hasOwn(movedLed ?? {}, 'isolatedPins')).toBe(false);
      expect(h.workspace.getComponentPinNodes(droppedLed.id)?.in).toBe(netNode);
      expect(h.workspace.activeProject.schematic.wires).toHaveLength(2);

      // Undo restores isolatedPins and unsplit wire
      expect(h.dispatchKeydown({ key: 'z', ctrlKey: true, targetTagName: 'BODY' }).handled).toBe(
        true,
      );
      const undoneLed = h.workspace.activeProject.schematic.components.find(
        (c) => c.id === droppedLed.id,
      );
      expect(undoneLed?.isolatedPins).toEqual(['in']);
      expect(h.workspace.getComponentPinNodes(droppedLed.id)?.in).not.toBe(netNode);
      expect(h.workspace.activeProject.schematic.wires).toHaveLength(1);
    } finally {
      h.dispose();
    }
  });

  it('T1-P10-R4-04: explicit commitWireRoute ending on an isolated pin clears only that pin isolation, connects, and Undo restores it', async () => {
    const h = await createE2EWorkspaceHarness();
    try {
      const sw = h.workspace.placeComponent('io_switch', { x: 0, y: 0 }); // out=(2,1)
      const led = h.workspace.placeComponent('io_led', { x: 10, y: 0 }); // in=(10,1)
      expect(sw && led).toBeTruthy();
      if (!sw || !led) return;
      h.workspace.commitWireRoute([pt(2, 1), pt(10, 1)]);
      const netNode = h.workspace.getComponentPinNodes(sw.id)?.out;
      expect(netNode).toBeDefined();

      // Drop gate_not at (4,0) [in=(4,1), out=(7,1)] directly on wire -> both pins isolated
      const droppedNot = h.workspace.placeComponent('gate_not', { x: 4, y: 0 });
      expect(droppedNot?.isolatedPins).toEqual(['in', 'out']);
      if (!droppedNot) return;

      // Place tapLed at (4,4) [in=(4,5)] and explicitly wire (4,5)->(4,1) ending at droppedNot.in
      const tapLed = h.workspace.placeComponent('io_led', { x: 4, y: 4 });
      expect(tapLed).not.toBeNull();
      if (!tapLed) return;

      h.workspace.commitWireRoute([pt(4, 5), pt(4, 1)]);
      expect(h.workspace.hasCompileErrors).toBe(false);
      const afterRoute = h.workspace.activeProject.schematic.components.find(
        (c) => c.id === droppedNot.id,
      );
      expect(afterRoute?.isolatedPins).toEqual(['out']);
      expect(h.workspace.getComponentPinNodes(droppedNot.id)?.in).toBe(netNode);
      expect(h.workspace.getComponentPinNodes(droppedNot.id)?.out).not.toBe(netNode);

      // Ctrl+Z Undo restores ['in', 'out'] isolation and removes split
      expect(h.dispatchKeydown({ key: 'z', ctrlKey: true, targetTagName: 'BODY' }).handled).toBe(
        true,
      );
      const undoneNot = h.workspace.activeProject.schematic.components.find(
        (c) => c.id === droppedNot.id,
      );
      expect(undoneNot?.isolatedPins).toEqual(['in', 'out']);
      expect(h.workspace.getComponentPinNodes(droppedNot.id)?.in).not.toBe(netNode);
    } finally {
      h.dispose();
    }
  });

  it('T1-P10-R3-01: pins all 9 eligible IO types via workspaceLogic with Undo/Redo, FlattenedNetlist stripping, and IndexedDB persistence', async () => {
    const h = await createE2EWorkspaceHarness();
    try {
      const eligible = [
        'io_button',
        'io_switch',
        'io_input_8',
        'io_led',
        'io_7seg',
        'io_color_led',
        'io_scope_8',
        'io_ascii_display',
        'io_dot_matrix_16',
      ] as const;
      const placedIds: ComponentId[] = [];
      for (const [i, typeId] of eligible.entries()) {
        const comp = h.workspace.placeComponent(typeId, { x: i * 20, y: 0 });
        expect(comp).not.toBeNull();
        if (!comp) return;
        placedIds.push(comp.id);
        h.workspace.updateComponentProps(comp.id, { params: { pinned: true } });
        expect(
          h.workspace.activeProject.schematic.components.find((c) => c.id === comp.id)?.params
            .pinned,
        ).toBe(true);
      }

      // FlattenedNetlist omits pinned (ARCH-003)
      const compiled = compileSchematic(h.workspace.activeProject.schematic, {
        netlistGeneration: 1,
      });
      expect(compiled.ok).toBe(true);
      if (compiled.ok) {
        for (const netComp of compiled.netlist.components) {
          expect(Object.hasOwn(netComp.params, 'pinned')).toBe(false);
        }
      }

      // Save to IndexedDB and reload into a fresh workspace
      expect(await h.workspace.saveActiveProject()).toBe(true);
      const savedId = h.workspace.activeProject.id;
      const reloaded = await h.storageService.loadProject(savedId);
      expect(reloaded).not.toBeNull();
      for (const cid of placedIds) {
        expect(reloaded?.schematic.components.find((c) => c.id === cid)?.params.pinned).toBe(true);
      }

      // Unpin first switch and Undo/Redo
      const swId = placedIds[1];
      if (swId !== undefined) {
        h.workspace.updateComponentProps(swId, { params: { pinned: false } });
        expect(
          Object.hasOwn(
            h.workspace.activeProject.schematic.components.find((c) => c.id === swId)?.params ?? {},
            'pinned',
          ),
        ).toBe(false);
        expect(h.dispatchKeydown({ key: 'z', ctrlKey: true, targetTagName: 'BODY' }).handled).toBe(
          true,
        );
        expect(
          h.workspace.activeProject.schematic.components.find((c) => c.id === swId)?.params.pinned,
        ).toBe(true);
      }
    } finally {
      h.dispose();
    }
  });

  it('T1-P10-R3-02: corner-anchored SchematicScene.pinnedHudLayer + hitTestPinnedHudPoint stays 100% across zooms, keeps world components intact, and toggles with pinnedEnabled', () => {
    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);
    try {
      const sw: PlacedComponent = {
        id: asComponentId(1),
        typeId: 'io_switch',
        x: asGridX(10),
        y: asGridY(10),
        rotation: 90,
        label: 'SW_PIN',
        params: { defaultState: 0, pinned: true },
      };
      const led: PlacedComponent = {
        id: asComponentId(2),
        typeId: 'io_led',
        x: asGridX(20),
        y: asGridY(10),
        rotation: 0,
        label: 'LED_PIN',
        params: { color: 'blue', pinned: true },
      };
      const w = makeWire('w1', 11, 12, 20, 11);
      const doc: SchematicDocument = { components: [sw, led], wires: [w] };
      const viewport = { width: 1200, height: 800 };

      scene.setCamera({ panX: 0, panY: 0, zoom: 0.25 }, viewport);
      scene.syncState({
        components: doc.components,
        wires: doc.wires,
        customIcs: createCustomIcRegistry(),
        selectedComponentIds: [],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes: new Map(),
        wireNodes: new Map(),
        junctionPoints: [],
        gridVisible: true,
        pinnedEnabled: true,
      });

      expect(stage.children).toHaveLength(3);
      expect(scene.pinnedHudLayer.visible).toBe(true);
      expect(scene.pinnedHudLayer.children).toHaveLength(3); // trayGfx + 2 cards
      expect(scene.componentLayer.children).toHaveLength(2);
      expect(scene.componentLayer.children[0]?.children[0]?.rotation).toBeCloseTo(Math.PI / 2, 4);

      // Click HUD switch rocker via hitTestCanvasPoint(..., { hud })
      const hudCard = scene.pinnedHudLayer.children[1] as Container;
      const rockerWorldX = (hudCard.x + 8) / 0.25;
      const rockerWorldY = hudCard.y / 0.25;
      const hit = hitTestCanvasPoint(rockerWorldX, rockerWorldY, doc, 0.25, undefined, {
        hud: { camera: { panX: 0, panY: 0, zoom: 0.25 }, viewport, pinnedEnabled: true },
      });
      expect(hit).toMatchObject({ kind: 'inner-actuator', component: sw, actuatorId: 'switch' });

      // Pan far off-screen -> HUD stays pinned in corner at 100% scale and remains visible
      scene.setCamera({ panX: -5000, panY: -5000, zoom: 0.25 }, viewport);
      expect(scene.pinnedHudLayer.visible).toBe(true);
      expect(scene.pinnedHudLayer.children[1]?.visible).toBe(true);

      // Zoom to 100% -> HUD stays active; toggling pinnedEnabled: false hides HUD cleanly
      scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, viewport);
      expect(scene.pinnedHudLayer.visible).toBe(true);

      scene.syncState({
        components: doc.components,
        wires: doc.wires,
        customIcs: createCustomIcRegistry(),
        selectedComponentIds: [],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes: new Map(),
        wireNodes: new Map(),
        junctionPoints: [],
        gridVisible: true,
        pinnedEnabled: false,
      });
      expect(scene.pinnedHudLayer.visible).toBe(false);
    } finally {
      scene.destroy();
      destroyRendererAssets(assets);
    }
  });
});
