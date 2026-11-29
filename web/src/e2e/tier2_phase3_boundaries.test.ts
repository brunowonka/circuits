import { Container, type Graphics, type Text } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';
import {
  type CompilerDiagnostic,
  type ComponentId,
  ComponentIdAllocator,
  type CustomComponentTypeId,
  type GridPoint,
  LED_COLOR_TOKENS,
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
  asSubcircuitId,
  asWireId,
  buildManhattanPath,
  collectInternalWireIds,
  compileSchematic,
  computeJunctionPoints,
  computeRubberBandPlan,
  createCustomIcRegistry,
  createDuplicateComponentsCommand,
  createEmptyProject,
  createEmptySchematic,
  createMoveWithRubberBandCommand,
  getComponentDescriptor,
  getComponentPinWorldPositions,
  getDefaultParams,
  normalizeWireSegments,
  planWireSplitCommit,
  pointsToWireSegments,
} from '../core';
import mainTsRaw from '../main.ts?raw';
import {
  EMPTY_FIT_CAMERA,
  FIT_MAX_ZOOM,
  FIT_MIN_ZOOM,
  type InteractionContext,
  type PixiApplicationLike,
  PixiSchematicRenderer,
  RENDERER_ALPHAS,
  RENDERER_COLORS,
  RENDERER_LED_COLORS,
  RENDERER_METRICS,
  type SchematicRendererCallbacks,
  type SchematicRendererState,
  SchematicScene,
  UNIT_PX,
  clampZoom,
  computeFitCamera,
  computeGridLod,
  createCanvasInteractionController,
  createRendererAssets,
  destroyRendererAssets,
  getCameraLod,
  getComponentLabelAnchor,
  getComponentWorldBounds,
  getInnerActuatorBounds,
  getPinHitRadiusWorld,
  getViewportWorldBounds,
  getWireHitToleranceWorld,
  hitTestCanvasPoint,
  pointInActuatorZone,
  resolveWireSnapTarget,
  zoomAtPoint,
  zoomToPercent,
} from '../renderer';
import { buildHalfAdderSubcircuit } from './circuits';
import {
  assertAllWiresOrthogonal,
  createE2EWorkspaceHarness,
  snapshotSchematicTopology,
} from './harness';

function pt(x: number, y: number): GridPoint {
  return { x: asGridX(x), y: asGridY(y) };
}

function makeWireAlloc(prefix = 'w2'): () => WireId {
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

function wrapProject(
  schematic: SchematicDocument,
  customIcs: readonly SubcircuitDefinition[] = [],
): ProjectDocument {
  const base = createEmptyProject('proj-b-1', 'Boundary Project', '2026-01-01T00:00:00.000Z');
  return {
    ...base,
    schematic,
    customIcs,
  };
}

function createFakePixiApp(initPromise?: Promise<void>): {
  readonly app: PixiApplicationLike;
  readonly stage: Container;
  readonly canvasListeners: Map<string, Set<EventListener>>;
  readonly initSpy: ReturnType<typeof vi.fn>;
  readonly renderSpy: ReturnType<typeof vi.fn>;
  readonly resizeSpy: ReturnType<typeof vi.fn>;
  readonly destroySpy: ReturnType<typeof vi.fn>;
} {
  const stage = new Container();
  const canvasListeners = new Map<string, Set<EventListener>>();
  const canvas = {
    style: {} as CSSStyleDeclaration,
    addEventListener: vi.fn((type: string, listener: EventListener) => {
      let set = canvasListeners.get(type);
      if (set === undefined) {
        set = new Set();
        canvasListeners.set(type, set);
      }
      set.add(listener);
    }),
    removeEventListener: vi.fn((type: string, listener: EventListener) => {
      canvasListeners.get(type)?.delete(listener);
    }),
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

  const initSpy = vi.fn(async () => {
    if (initPromise !== undefined) {
      await initPromise;
    }
  });
  const renderSpy = vi.fn();
  const resizeSpy = vi.fn();
  const destroySpy = vi.fn();

  const app: PixiApplicationLike = {
    stage,
    canvas,
    renderer: { resize: resizeSpy },
    init: initSpy,
    render: renderSpy,
    destroy: destroySpy,
  };
  return { app, stage, canvasListeners, initSpy, renderSpy, resizeSpy, destroySpy };
}

function createMockHost(
  width = 1000,
  height = 700,
): {
  readonly el: HTMLElement;
  readonly appendChildSpy: ReturnType<typeof vi.fn>;
} {
  const appendChildSpy = vi.fn();
  const el = {
    clientWidth: width,
    clientHeight: height,
    appendChild: appendChildSpy,
  } as unknown as HTMLElement;
  return { el, appendChildSpy };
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

describe('Tier 2 — Phase 3 Boundaries, Edge Cases & Error Handling', () => {
  // =========================================================================
  // Feature #2: Interactive Manhattan Orthogonal Router
  // =========================================================================
  describe('Feature #2: Router Boundaries', () => {
    it('T2-P3-F02-01: coincident start === end with no waypoints produces [start] and zero segments', () => {
      const pts = buildManhattanPath(pt(4, 7), pt(4, 7));
      expect(pts).toEqual([pt(4, 7)]);
      expect(pointsToWireSegments(pts, makeWireAlloc('c'))).toEqual([]);
    });

    it('T2-P3-F02-02: duplicate consecutive waypoints and 180-degree backtrack U-turn prune zero-length segments', () => {
      const alloc = makeWireAlloc('ut');
      const pts = buildManhattanPath(pt(0, 0), pt(2, 0), [pt(5, 0), pt(5, 0)]);
      const segs = pointsToWireSegments(pts, alloc);
      assertAllWiresOrthogonal(segs);
      expect(segs.every((s) => !(s.x1 === s.x2 && s.y1 === s.y2))).toBe(true);
    });

    it('T2-P3-F02-03: handles negative coordinates and normalizes -0 to 0 cleanly', () => {
      const negZeroX = asGridX(-0);
      const negZeroY = asGridY(-0);
      expect(Object.is(negZeroX, 0)).toBe(true);
      expect(Object.is(negZeroY, 0)).toBe(true);

      const pts = buildManhattanPath(pt(-10, -5), { x: negZeroX, y: negZeroY });
      const segs = pointsToWireSegments(pts, makeWireAlloc('neg'));
      expect(segs).toHaveLength(2);
      assertAllWiresOrthogonal(segs);
    });

    it('T2-P3-F02-04: reversed direction (10,8) -> (2,3) preserves strict orthogonality for both preferences', () => {
      const hf = pointsToWireSegments(
        buildManhattanPath(pt(10, 8), pt(2, 3), [], 'horizontal-first'),
        makeWireAlloc('rh'),
      );
      const vf = pointsToWireSegments(
        buildManhattanPath(pt(10, 8), pt(2, 3), [], 'vertical-first'),
        makeWireAlloc('rv'),
      );
      expect(hf).toHaveLength(2);
      expect(vf).toHaveLength(2);
      assertAllWiresOrthogonal([...hf, ...vf]);
    });

    it('T2-P3-F02-05: non-integer, NaN, and Infinity coordinates throw RangeError via asGridX/asGridY', () => {
      expect(() => asGridX(1.5)).toThrow(RangeError);
      expect(() => asGridY(Number.NaN)).toThrow(RangeError);
      expect(() => asGridX(Number.POSITIVE_INFINITY)).toThrow(RangeError);
      expect(() => asGridY(Number.NEGATIVE_INFINITY)).toThrow(RangeError);
    });
  });

  // =========================================================================
  // Feature #3: Wire Splitting, Normalization & T-Junctions
  // =========================================================================
  describe('Feature #3: Splitting & Junction Boundaries', () => {
    it('T2-P3-F03-01: 4-way endpoint meeting emits 1 junction while L-corner emits 0 junctions', () => {
      const fourWay = [
        makeWire('n', 5, 5, 5, 2),
        makeWire('s', 5, 5, 5, 8),
        makeWire('w', 5, 5, 2, 5),
        makeWire('e', 5, 5, 8, 5),
      ];
      expect(computeJunctionPoints(fourWay)).toEqual([{ x: 5, y: 5 }]);

      const lCorner = [makeWire('a', 1, 1, 4, 1), makeWire('b', 4, 1, 4, 4)];
      expect(computeJunctionPoints(lCorner)).toEqual([]);
    });

    it('T2-P3-F03-02: collinear segments do NOT over-merge across a T-branch or pinPoint', () => {
      const alloc = makeWireAlloc('brk');
      const left = makeWire('l', 0, 2, 4, 2);
      const right = makeWire('r', 4, 2, 8, 2);
      const branch = makeWire('b', 4, 2, 4, 6);

      const withBranch = normalizeWireSegments([left, right, branch], alloc);
      expect(withBranch.filter((w) => w.y1 === 2 && w.y2 === 2)).toHaveLength(2);

      const withPin = normalizeWireSegments([makeWire('span', 0, 2, 8, 2)], alloc, {
        pinPoints: [pt(4, 2)],
      });
      expect(withPin).toHaveLength(2);
      expect(withPin.some((w) => w.x2 === 4 || w.x1 === 4)).toBe(true);
    });

    it('T2-P3-F03-03: dropping identical duplicate wire segment is idempotent (changed: false) with no phantom junction', () => {
      const existing = makeWire('e1', 2, 3, 7, 3);
      const dup = makeWire('dup', 2, 3, 7, 3);
      const plan = planWireSplitCommit([existing], [dup], makeWireAlloc('dup'));
      expect(plan.changed).toBe(false);
      expect(plan.nextWires).toEqual([existing]);
      expect(computeJunctionPoints(plan.nextWires)).toEqual([]);
    });

    it('T2-P3-F03-04: zero-length segments in input wires are stripped cleanly without phantom junctions', () => {
      const zero = makeWire('z1', 3, 3, 3, 3);
      const valid = makeWire('v1', 3, 3, 6, 3);
      const normalized = normalizeWireSegments([zero, valid], makeWireAlloc('nz'));
      expect(normalized).toHaveLength(1);
      expect(normalized[0]).toMatchObject({ x1: 3, y1: 3, x2: 6, y2: 3 });
      expect(computeJunctionPoints(normalized)).toEqual([]);
    });

    it('T2-P3-F03-05: route crossing 2 perpendicular wires and tapping a 3rd splits only the 3rd wire', () => {
      const cross1 = makeWire('cross1', 3, 0, 3, 8);
      const cross2 = makeWire('cross2', 6, 0, 6, 8);
      const tapTarget = makeWire('target', 9, 0, 9, 8);
      const route = makeWire('route', 0, 4, 9, 4);

      const plan = planWireSplitCommit([cross1, cross2, tapTarget], [route], makeWireAlloc('mc'));
      expect(plan.removedWireIds).toEqual([tapTarget.id]);
      expect(plan.nextWires.some((w) => w.id === cross1.id)).toBe(true);
      expect(plan.nextWires.some((w) => w.id === cross2.id)).toBe(true);
      expect(computeJunctionPoints(plan.nextWires)).toEqual([{ x: 9, y: 4 }]);
    });
  });

  // =========================================================================
  // Feature #4: Rubber-Banding Connected Wires
  // =========================================================================
  describe('Feature #4: Rubber-Banding Boundaries', () => {
    it('T2-P3-F04-01: zero delta (0,0) or empty movedIds returns unchanged components and wires with empty diffs', () => {
      const sw = makeComp(1, 'io_switch', 0, 0);
      const led = makeComp(2, 'io_led', 6, 0);
      const w = makeWire('w1', 2, 1, 6, 1);
      const doc: SchematicDocument = { components: [sw, led], wires: [w] };

      const zeroDelta = computeRubberBandPlan(doc, [sw.id], 0, 0, undefined, makeWireAlloc('z'));
      expect(zeroDelta.nextComponents).toBe(doc.components);
      expect(zeroDelta.nextWires).toBe(doc.wires);
      expect(zeroDelta.removedWireIds).toEqual([]);
      expect(zeroDelta.addedWires).toEqual([]);

      const emptyIds = computeRubberBandPlan(doc, [], 3, 2, undefined, makeWireAlloc('e'));
      expect(emptyIds.nextComponents).toBe(doc.components);
      expect(emptyIds.nextWires).toBe(doc.wires);
    });

    it('T2-P3-F04-02: non-integer or NaN dx/dy throws RangeError in computeRubberBandPlan and MoveWithRubberBandCommand', () => {
      const sw = makeComp(1, 'io_switch', 0, 0);
      const doc: SchematicDocument = { components: [sw], wires: [] };

      expect(() =>
        computeRubberBandPlan(doc, [sw.id], 1.5, 0, undefined, makeWireAlloc('err1')),
      ).toThrow(RangeError);
      expect(() =>
        createMoveWithRubberBandCommand(
          doc,
          [sw.id],
          0,
          Number.NaN,
          undefined,
          makeWireAlloc('err2'),
        ),
      ).toThrow(RangeError);
    });

    it('T2-P3-F04-03: component pin touching interior of bus wire splits bus first so stationary branches stay anchored', () => {
      const swA = makeComp(1, 'io_switch', 0, 0); // out (2, 1)
      const ledB = makeComp(2, 'io_led', 10, 0); // in (10, 1)
      // gate_not rotated 90 at (5, 1) puts `in` pin at (6, 1) on bus and `out` pin at (6, 3) off bus
      const movedNot = makeComp(3, 'gate_not', 5, 1, { rotation: 90 });
      const bus = makeWire('bus', 2, 1, 10, 1);
      const doc: SchematicDocument = { components: [swA, ledB, movedNot], wires: [bus] };

      const plan = computeRubberBandPlan(
        doc,
        [movedNot.id],
        0,
        3,
        undefined,
        makeWireAlloc('tbus'),
      );
      assertAllWiresOrthogonal(plan.nextWires);
      const movedDoc: SchematicDocument = {
        components: [...plan.nextComponents],
        wires: [...plan.nextWires],
      };
      const compiled = compileSchematic(movedDoc, { netlistGeneration: 1 });
      expect(compiled.ok).toBe(true);
      if (!compiled.ok) return;

      const swNode = compiled.componentNodes.get(swA.id)?.out;
      expect(compiled.componentNodes.get(ledB.id)?.in).toBe(swNode);
      expect(compiled.componentNodes.get(movedNot.id)?.in).toBe(swNode);
    });

    it('T2-P3-F04-04: moving component onto opposite pin collapses connecting wire to zero length while keeping abutment connected', () => {
      const sw = makeComp(1, 'io_switch', 0, 0);
      const led = makeComp(2, 'io_led', 5, 0);
      const w = makeWire('w_abut', 2, 1, 5, 1);
      const doc: SchematicDocument = { components: [sw, led], wires: [w] };

      const plan = computeRubberBandPlan(doc, [led.id], -3, 0, undefined, makeWireAlloc('abut'));
      expect(plan.nextWires).toEqual([]);
      const compiled = compileSchematic(
        { components: [...plan.nextComponents], wires: [...plan.nextWires] },
        { netlistGeneration: 1 },
      );
      expect(compiled.ok).toBe(true);
      if (!compiled.ok) return;
      expect(compiled.componentNodes.get(sw.id)?.out).toBe(compiled.componentNodes.get(led.id)?.in);
    });

    it('T2-P3-F04-05: moving 3-pin gate_and with perpendicular wires and nearby obstacle keeps all 3 nets connected without diagonals or shorts', () => {
      const swA = makeComp(1, 'io_switch', 0, 0);
      const swB = makeComp(2, 'io_switch', 0, 6);
      const gate = makeComp(3, 'gate_and', 8, 2);
      const led = makeComp(4, 'io_led', 16, 2);

      const wires: WireSegment[] = [
        makeWire('wa1', 2, 1, 5, 1),
        makeWire('wa2', 5, 1, 5, 2),
        makeWire('wa3', 5, 2, 8, 2),
        makeWire('wb1', 2, 7, 6, 7),
        makeWire('wb2', 6, 7, 6, 4),
        makeWire('wb3', 6, 4, 8, 4),
        makeWire('wo1', 11, 3, 16, 3),
      ];
      const doc: SchematicDocument = { components: [swA, swB, gate, led], wires };

      const plan = computeRubberBandPlan(doc, [gate.id], 2, 2, undefined, makeWireAlloc('and3'));
      assertAllWiresOrthogonal(plan.nextWires);
      const compiled = compileSchematic(
        { components: [...plan.nextComponents], wires: [...plan.nextWires] },
        { netlistGeneration: 1 },
      );
      expect(compiled.ok).toBe(true);
      if (!compiled.ok) return;

      const nodeA = compiled.componentNodes.get(swA.id)?.out;
      const nodeB = compiled.componentNodes.get(swB.id)?.out;
      const nodeOut = compiled.componentNodes.get(gate.id)?.out;
      expect(nodeA).toBeDefined();
      expect(nodeB).toBeDefined();
      expect(nodeOut).toBeDefined();
      expect(new Set([nodeA, nodeB, nodeOut]).size).toBe(3);
      expect(compiled.componentNodes.get(gate.id)?.a).toBe(nodeA);
      expect(compiled.componentNodes.get(gate.id)?.b).toBe(nodeB);
      expect(compiled.componentNodes.get(led.id)?.in).toBe(nodeOut);
    });
  });

  // =========================================================================
  // Feature #5: Compiler wireNodes & Shorted-Net Extraction
  // =========================================================================
  describe('Feature #5: Compiler wireNodes Boundaries', () => {
    it('T2-P3-F05-01: direct pin-to-pin output abutment with zero wires omits conflictedWireIds property completely', () => {
      const sw1 = makeComp(1, 'io_switch', 0, 0);
      const sw2 = makeComp(2, 'io_switch', 2, 0, { rotation: 180 });
      const res = compileSchematic({ components: [sw1, sw2], wires: [] }, { netlistGeneration: 1 });
      expect(res.ok).toBe(false);
      if (res.ok) return;

      const diag = res.diagnostics.find((d) => d.code === 'MULTI_DRIVER_CONTENTION');
      expect(diag).toBeDefined();
      if (!diag) return;
      expect('conflictedWireIds' in diag).toBe(false);
      expect(diag.conflictedWireIds).toBeUndefined();
    });

    it('T2-P3-F05-02: empty schematic yields ok: true, empty wireNodes, empty junctionPoints, and nodeCount 0', () => {
      const res = compileSchematic(createEmptySchematic(), { netlistGeneration: 1 });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.wireNodes.size).toBe(0);
      expect(res.junctionPoints).toEqual([]);
      expect(res.netlist.nodeCount).toBe(0);
    });

    it('T2-P3-F05-03: unbroken perpendicular crossing yields distinct wireNodes and excludes crossing point from junctionPoints', () => {
      const h = makeWire('h', 0, 4, 8, 4);
      const v = makeWire('v', 4, 0, 4, 8);
      const res = compileSchematic({ components: [], wires: [h, v] }, { netlistGeneration: 1 });
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.wireNodes.get(h.id)).not.toBe(res.wireNodes.get(v.id));
      expect(res.junctionPoints).toEqual([]);
    });

    it('T2-P3-F05-04: non-orthogonal diagonal wire fails compilation with NON_ORTHOGONAL_WIRE referencing wireId', () => {
      const diagWire = makeWire('w_diag', 1, 1, 4, 5);
      const res = compileSchematic({ components: [], wires: [diagWire] }, { netlistGeneration: 1 });
      expect(res.ok).toBe(false);
      if (res.ok) return;

      expect(res.diagnostics[0]).toMatchObject({
        code: 'NON_ORTHOGONAL_WIRE',
        wireId: diagWire.id,
      });
    });

    it('T2-P3-F05-05: 3-driver contention preserves WorkspaceLogic lastValidWireNodes and unblocks cleanly upon Undo', async () => {
      const h = await createE2EWorkspaceHarness();
      try {
        const sw1 = h.workspace.placeComponent('io_switch', { x: 0, y: 0 });
        const sw2 = h.workspace.placeComponent('io_switch', { x: 0, y: 4 });
        const sw3 = h.workspace.placeComponent('io_switch', { x: 0, y: 8 });
        const led = h.workspace.placeComponent('io_led', { x: 10, y: 0 });
        expect(sw1 && sw2 && sw3 && led).toBeTruthy();
        if (!sw1 || !sw2 || !sw3 || !led) return;

        h.workspace.commitWireRoute([pt(2, 1), pt(10, 1)]);
        expect(h.workspace.compileDiagnostics).toEqual([]);
        const validWireNodesBefore = new Map(h.workspace.lastValidWireNodes);
        expect(validWireNodesBefore.size).toBe(1);

        h.workspace.commitWireRoute([pt(2, 5), pt(6, 5), pt(6, 1)]);
        h.workspace.commitWireRoute([pt(2, 9), pt(6, 9), pt(6, 5)]);
        expect(
          h.workspace.compileDiagnostics.some((d) => d.code === 'MULTI_DRIVER_CONTENTION'),
        ).toBe(true);
        const contDiag = h.workspace.compileDiagnostics.find(
          (d) => d.code === 'MULTI_DRIVER_CONTENTION',
        );
        expect(contDiag?.conflictedWireIds?.length).toBeGreaterThanOrEqual(2);
        expect(h.workspace.lastValidWireNodes).toEqual(validWireNodesBefore);

        h.workspace.undo();
        h.workspace.undo();
        expect(h.workspace.compileDiagnostics).toEqual([]);
      } finally {
        h.dispose();
      }
    });
  });

  // =========================================================================
  // Feature #6: Duplicate with Internal Wires
  // =========================================================================
  describe('Feature #6: Duplicate Closure Boundaries', () => {
    it('T2-P3-F06-01: empty selection returns [] in collectInternalWireIds and pushes zero Undo entries in WorkspaceLogic', async () => {
      const h = await createE2EWorkspaceHarness();
      try {
        h.workspace.placeComponent('io_switch', { x: 0, y: 0 });
        expect(collectInternalWireIds(h.workspace.activeProject.schematic, [], [])).toEqual([]);

        h.workspace.clearSelection();
        const beforeSnap = snapshotSchematicTopology(h.workspace.activeProject.schematic);
        const res = h.workspace.duplicateSelected();
        expect(res).toEqual([]);
        expect(snapshotSchematicTopology(h.workspace.activeProject.schematic)).toEqual(beforeSnap);
      } finally {
        h.dispose();
      }
    });

    it('T2-P3-F06-02: unbroken perpendicular crossover excludes external crossed wire from collectInternalWireIds', () => {
      const sw = makeComp(1, 'io_switch', 0, 2);
      const led = makeComp(2, 'io_led', 8, 2);
      const internal = makeWire('w_int', 2, 3, 8, 3);
      const externalCross = makeWire('w_ext_cross', 5, 0, 5, 6);
      const doc: SchematicDocument = {
        components: [sw, led],
        wires: [internal, externalCross],
      };

      expect(collectInternalWireIds(doc, [sw.id, led.id])).toEqual([internal.id]);
    });

    it('T2-P3-F06-03: single selected component with dangling stub wire includes the stub wire in duplication', () => {
      const idAlloc = new ComponentIdAllocator();
      const sw = makeComp(idAlloc.allocate(), 'io_switch', 0, 0);
      const stub = makeWire('w_stub', 2, 1, 5, 1);
      const doc: SchematicDocument = { components: [sw], wires: [stub] };

      const collected = collectInternalWireIds(doc, [sw.id]);
      expect(collected).toEqual([stub.id]);

      const cmd = createDuplicateComponentsCommand(doc, [sw.id], idAlloc, makeWireAlloc('stub'), {
        offsetX: 2,
        offsetY: 2,
        wireIds: collected,
      });
      const next = cmd.execute(wrapProject(doc));
      expect(next.schematic.wires).toHaveLength(2);
      expect(next.schematic.wires[1]).toMatchObject({ x1: 4, y1: 3, x2: 7, y2: 3 });
    });

    it('T2-P3-F06-04: wire touching 0 selected pins and 2 unselected pins is excluded unless passed in explicitWireIds', () => {
      const sel = makeComp(1, 'io_switch', 0, 0);
      const u1 = makeComp(2, 'io_switch', 0, 6);
      const u2 = makeComp(3, 'io_led', 6, 6);
      const unrelatedWire = makeWire('w_unrel', 2, 7, 6, 7);
      const doc: SchematicDocument = { components: [sel, u1, u2], wires: [unrelatedWire] };

      expect(collectInternalWireIds(doc, [sel.id])).toEqual([]);
      expect(collectInternalWireIds(doc, [sel.id], [unrelatedWire.id])).toEqual([unrelatedWire.id]);
    });

    it('T2-P3-F06-05: non-integer offsetX/offsetY throws RangeError; valid duplicate preserves custom params, rotation, and label cleanly', () => {
      const idAlloc = new ComponentIdAllocator();
      const clk = makeComp(idAlloc.allocate(), 'io_clock', 2, 2, {
        rotation: 90,
        label: 'SYS_CLK',
        params: { halfPeriodTicks: 12 },
      });
      const doc: SchematicDocument = { components: [clk], wires: [] };

      expect(() =>
        createDuplicateComponentsCommand(doc, [clk.id], idAlloc, makeWireAlloc('bad'), {
          offsetX: 1.5,
          offsetY: 2,
        }),
      ).toThrow(RangeError);

      const cmd = createDuplicateComponentsCommand(doc, [clk.id], idAlloc, makeWireAlloc('ok'), {
        offsetX: 3,
        offsetY: 4,
      });
      const next = cmd.execute(wrapProject(doc));
      expect(next.schematic.components).toHaveLength(2);
      const clone = next.schematic.components[1];
      expect(clone).toMatchObject({
        typeId: 'io_clock',
        x: 5,
        y: 6,
        rotation: 90,
        label: 'SYS_CLK',
        params: { halfPeriodTicks: 12 },
      });
      expect(next.schematic.components[0]).toEqual(clk);
    });
  });

  // =========================================================================
  // Feature #7: Infinite Grid Camera, Pan, Zoom, Fit & Culling
  // =========================================================================
  describe('Feature #7: Camera, Fit & LOD Boundaries', () => {
    it('T2-P3-F07-01: zoom clamps strictly to [0.01, 4.0] and [1, 400] without NaN/Infinity pan corruption', () => {
      expect(clampZoom(0.005)).toBe(0.01);
      expect(clampZoom(0.01)).toBe(0.01);
      expect(clampZoom(-1)).toBe(0.01);
      expect(clampZoom(10)).toBe(4.0);
      expect(clampZoom(Number.NaN)).toBe(1.0);
      expect(clampZoom(Number.POSITIVE_INFINITY)).toBe(1.0);
      expect(zoomToPercent(0.001)).toBe(1);
      expect(zoomToPercent(0.01)).toBe(1);
      expect(zoomToPercent(10)).toBe(400);

      const cam = zoomAtPoint({ panX: 48, panY: 72, zoom: 1.0 }, Number.NaN, 400, 300);
      expect(Number.isFinite(cam.panX)).toBe(true);
      expect(Number.isFinite(cam.panY)).toBe(true);
      expect(cam.zoom).toBe(1.0);
    });

    it('T2-P3-F07-02: empty schematic computeFitCamera returns exact EMPTY_FIT_CAMERA { panX: 48, panY: 72, zoom: 1.0 }', () => {
      const fit = computeFitCamera(createEmptySchematic(), { width: 1280, height: 800 });
      expect(fit).toEqual(EMPTY_FIT_CAMERA);
      expect(fit).toEqual({ panX: 48, panY: 72, zoom: 1.0 });
    });

    it('T2-P3-F07-03: single tiny component Fit clamps at FIT_MAX_ZOOM (1.50); large circuits fit below 0.25 and huge schematics clamp at FIT_MIN_ZOOM (0.01)', () => {
      const tinyDoc: SchematicDocument = {
        components: [makeComp(1, 'gate_not', 2, 2)],
        wires: [],
      };
      const tinyFit = computeFitCamera(tinyDoc, { width: 1280, height: 800 });
      expect(tinyFit.zoom).toBe(FIT_MAX_ZOOM);

      const largeDoc: SchematicDocument = {
        components: [makeComp(1, 'io_switch', 0, 0), makeComp(2, 'io_led', 400, 200)],
        wires: [],
      };
      const largeFit = computeFitCamera(largeDoc, { width: 800, height: 600 });
      expect(largeFit.zoom).toBeLessThan(0.25);
      expect(largeFit.zoom).toBeGreaterThan(FIT_MIN_ZOOM);

      const hugeDoc: SchematicDocument = {
        components: [makeComp(1, 'io_switch', 0, 0), makeComp(2, 'io_led', 4500, 2500)],
        wires: [],
      };
      const hugeFit = computeFitCamera(hugeDoc, { width: 800, height: 600 });
      expect(hugeFit.zoom).toBe(FIT_MIN_ZOOM);
    });

    it('R2: computeGridLod transitions majorGridStepUnits (5u/25u/125u) and majorLineAlpha (0.85/0.55/0.40) at exact boundaries', () => {
      expect(computeGridLod(0.25, true)).toMatchObject({
        majorGridStepUnits: 5,
        majorLineAlpha: RENDERER_ALPHAS.gridMajorLine,
      });
      expect(computeGridLod(0.249, true)).toMatchObject({
        majorGridStepUnits: 5,
        majorLineAlpha: RENDERER_ALPHAS.gridMajorLineMid,
      });
      expect(computeGridLod(0.2, true)).toMatchObject({
        majorGridStepUnits: 5,
        majorLineAlpha: RENDERER_ALPHAS.gridMajorLineMid,
      });
      expect(computeGridLod(0.199, true)).toMatchObject({
        majorGridStepUnits: 25,
        majorLineAlpha: RENDERER_ALPHAS.gridMajorLineMid,
      });
      expect(computeGridLod(0.04, true)).toMatchObject({
        majorGridStepUnits: 25,
        majorLineAlpha: RENDERER_ALPHAS.gridMajorLineMid,
      });
      expect(computeGridLod(0.039, true)).toMatchObject({
        majorGridStepUnits: 125,
        majorLineAlpha: RENDERER_ALPHAS.gridMajorLineFar,
      });
      expect(computeGridLod(0.01, true)).toMatchObject({
        majorGridStepUnits: 125,
        majorLineAlpha: RENDERER_ALPHAS.gridMajorLineFar,
      });
      expect(computeGridLod(0.01, false)).toMatchObject({
        showMajorLines: false,
        majorLineAlpha: 0,
      });
    });

    it('T2-P3-F07-04: exact LOD boundary values match continuous inequality specification', () => {
      expect(getCameraLod(0.75)).toMatchObject({
        tier: 1,
        showMinorGridDots: true,
        minorGridAlpha: 0.75,
      });
      expect(getCameraLod(0.749)).toMatchObject({
        tier: 2,
        showMinorGridDots: true,
        minorGridAlpha: 0.35,
      });
      expect(getCameraLod(0.501)).toMatchObject({
        tier: 2,
        showMinorGridDots: true,
        showMicroLabels: true,
      });
      expect(getCameraLod(0.5)).toMatchObject({
        tier: 3,
        showMinorGridDots: false,
        showMicroLabels: true,
        showPinDots: true,
      });
      expect(getCameraLod(0.499)).toMatchObject({
        tier: 3,
        showMinorGridDots: false,
        showMicroLabels: false,
      });
      expect(getCameraLod(0.45).showPinDots).toBe(true);
      expect(getCameraLod(0.449).showPinDots).toBe(false);
      expect(getCameraLod(0.35)).toMatchObject({ tier: 3, showPrimaryLabels: true });
      expect(getCameraLod(0.349)).toMatchObject({ tier: 4, showPrimaryLabels: false });
    });

    it('T2-P3-F07-05: zero or negative viewport dimensions return safe finite Fit camera and world bounds without NaN', () => {
      const doc: SchematicDocument = {
        components: [makeComp(1, 'gate_and', 2, 2)],
        wires: [],
      };
      for (const vp of [
        { width: 0, height: 0 },
        { width: -100, height: 50 },
      ]) {
        const fit = computeFitCamera(doc, vp);
        expect(Number.isFinite(fit.panX)).toBe(true);
        expect(Number.isFinite(fit.panY)).toBe(true);
        expect(Number.isFinite(fit.zoom)).toBe(true);

        const bounds = getViewportWorldBounds(fit, vp);
        expect(Number.isFinite(bounds.minX)).toBe(true);
        expect(Number.isFinite(bounds.maxX)).toBe(true);
        expect(Number.isFinite(bounds.minY)).toBe(true);
        expect(Number.isFinite(bounds.maxY)).toBe(true);
      }
    });
  });

  // =========================================================================
  // Feature #8: Cached Geometry & 60fps Zero-Alloc .tint Pipeline
  // =========================================================================
  describe('Feature #8: Pipeline Boundaries & Token Parity', () => {
    it('T2-P3-F08-01: async destroy() race while app.init() is pending tears down cleanly upon resolve with no canvas append', async () => {
      let resolveInit!: () => void;
      const deferred = new Promise<void>((resolve) => {
        resolveInit = resolve;
      });
      const { app, destroySpy } = createFakePixiApp(deferred);
      const { el, appendChildSpy } = createMockHost();
      const renderer = new PixiSchematicRenderer(createRendererCallbacks(), {
        createApplication: () => app,
      });

      const initPromise = renderer.init(el);
      expect(renderer.getLifecycle()).toBe('initializing');

      renderer.destroy();
      expect(renderer.getLifecycle()).toBe('destroyed');

      resolveInit();
      await initPromise;

      expect(appendChildSpy).not.toHaveBeenCalled();
      expect(destroySpy).toHaveBeenCalledWith({ removeView: true }, { children: true });
    });

    it('T2-P3-F08-02: SAB 2x arena growth reallocation is handled seamlessly by PixiSchematicRenderer.updateLiveSignals', async () => {
      const { app, stage } = createFakePixiApp();
      const renderer = new PixiSchematicRenderer(createRendererCallbacks(), {
        createApplication: () => app,
      });
      try {
        await renderer.init(createMockHost().el);
        const wire = makeWire('w_grow', 1, 1, 4, 1);
        const smallArena = new Uint8Array(64);
        renderer.syncState(
          makeRendererState({
            wires: [wire],
            wireNodes: new Map([[wire.id, asNodeId(63)]]),
            nodeStates: smallArena,
            activeNodeCount: 64,
          }),
        );

        const grownArena = new Uint8Array(128);
        grownArena[90] = 1;
        renderer.syncState(
          makeRendererState({
            wires: [wire],
            wireNodes: new Map([[wire.id, asNodeId(90)]]),
            nodeStates: grownArena,
            activeNodeCount: 91,
          }),
        );
        renderer.updateLiveSignals({
          nodeStates: grownArena,
          activeNodeCount: 91,
          heldButtons: new Set(),
          getPendingSwitchLevel: () => undefined,
        });

        const wireCore = (stage.children[1] as Container).children[1]?.children[0]?.children[1];
        expect(wireCore?.tint).toBe(RENDERER_COLORS.signalHigh);
      } finally {
        renderer.destroy();
      }
    });

    it('T2-P3-F08-03: uncompiled schematic or nodeId >= activeNodeCount falls back gracefully to Low/Uncompiled colors', () => {
      const stage = new Container();
      const assets = createRendererAssets();
      const scene = new SchematicScene(stage, assets);
      try {
        const sw = makeComp(1, 'io_switch', 2, 2);
        const wire = makeWire('w_oob', 4, 3, 6, 3);
        scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 800, height: 600 });
        scene.syncState({
          components: [sw],
          wires: [wire],
          customIcs: createCustomIcRegistry(),
          selectedComponentIds: [],
          selectedWireIds: [],
          compileDiagnostics: [],
          componentNodes: new Map([[sw.id, { out: asNodeId(99) }]]),
          wireNodes: new Map([[wire.id, asNodeId(99)]]),
          junctionPoints: [],
          gridVisible: true,
        });

        scene.updateLiveSignals(new Uint8Array([1, 1]), 2, new Set(), () => undefined);
        const wireCore = scene.wireLayer.children[0]?.children[1];
        expect(wireCore?.tint).toBe(RENDERER_COLORS.signalLow);
      } finally {
        scene.destroy();
        destroyRendererAssets(assets);
      }
    });

    it('T2-P3-F08-04: repeated syncState, updateLiveSignals, resize, and destroy after destroyed are safe idempotent no-ops', async () => {
      const { app, renderSpy, resizeSpy, destroySpy } = createFakePixiApp();
      const renderer = new PixiSchematicRenderer(createRendererCallbacks(), {
        createApplication: () => app,
      });
      await renderer.init(createMockHost().el);
      renderer.destroy();
      const rendersBefore = renderSpy.mock.calls.length;
      const resizesBefore = resizeSpy.mock.calls.length;

      expect(() => {
        renderer.syncState(makeRendererState());
        renderer.updateLiveSignals({
          nodeStates: new Uint8Array([1]),
          activeNodeCount: 1,
          heldButtons: new Set(),
          getPendingSwitchLevel: () => undefined,
        });
        renderer.resize(500, 400);
        renderer.destroy();
      }).not.toThrow();

      expect(destroySpy).toHaveBeenCalledTimes(1);
      expect(renderSpy.mock.calls.length).toBe(rendersBefore);
      expect(resizeSpy.mock.calls.length).toBe(resizesBefore);
    });

    it('T2-P3-F08-05: theme.ts RENDERER_COLORS, alphas, metrics, and RENDERER_LED_COLORS match CAD spec and LED_COLOR_TOKENS 1:1', () => {
      expect(mainTsRaw).toContain("import './ui/styles/tokens.css'");
      expect(UNIT_PX).toBe(24);
      expect(RENDERER_METRICS.unitPx).toBe(24);

      expect(RENDERER_COLORS).toMatchObject({
        backdrop: 0x0d1117,
        bodyFill: 0x161b22,
        panelSubtle: 0x1c2128,
        recessWell: 0x21262d,
        ctrlHover: 0x30363d,
        ledBezel: 0x484f58,
        labelPrimary: 0xe6edf3,
        symbolStroke: 0xb1bac4,
        labelSecondary: 0x8b949e,
        signalLow: 0x6e7681,
        signalHigh: 0x3b82f6,
        accentPrimary: 0x2563eb,
        accentText: 0x93c5fd,
        dangerBase: 0xdc2626,
        dangerBright: 0xf85149,
        warningBase: 0xd97706,
        warningBright: 0xf59e0b,
        successBase: 0x16a34a,
        successBright: 0x22c55e,
      });

      for (const val of Object.values(RENDERER_ALPHAS)) {
        expect(val).toBeGreaterThanOrEqual(0);
        expect(val).toBeLessThanOrEqual(1);
      }

      for (const color of ['red', 'green', 'yellow', 'blue'] as const) {
        expect(RENDERER_LED_COLORS[color].lit).toBe(
          Number.parseInt(LED_COLOR_TOKENS[color].lit.slice(1), 16),
        );
        expect(RENDERER_LED_COLORS[color].unlit).toBe(
          Number.parseInt(LED_COLOR_TOKENS[color].unlit.slice(1), 16),
        );
      }
    });
  });

  // =========================================================================
  // Feature #9: Component, Port, Custom IC & Upright Label Visuals
  // =========================================================================
  describe('Feature #9: Visual Boundaries & Edge Cases', () => {
    it('T2-P3-F09-01: custom_* asymmetric port counts (5 in / 1 out -> 4x6u; 0 in / 0 out -> 4x2u min height)', () => {
      const asymDef: SubcircuitDefinition = {
        id: asSubcircuitId('ic_asym'),
        typeId: 'custom_asym' as CustomComponentTypeId,
        name: 'ASYM',
        inputs: [1, 2, 3, 4, 5].map((n) => ({
          name: `i${n}`,
          direction: 'input' as const,
          x: asGridX(0),
          y: asGridY(n),
          bitWidth: 1 as const,
        })),
        outputs: [{ name: 'y', direction: 'output', x: asGridX(4), y: asGridY(1), bitWidth: 1 }],
        schematic: createEmptySchematic(),
        updatedAt: '2026-01-01T00:00:00Z',
      };
      const emptyIcDef: SubcircuitDefinition = {
        id: asSubcircuitId('ic_empty'),
        typeId: 'custom_empty' as CustomComponentTypeId,
        name: 'EMPTY',
        inputs: [],
        outputs: [],
        schematic: createEmptySchematic(),
        updatedAt: '2026-01-01T00:00:00Z',
      };
      const reg = createCustomIcRegistry([asymDef, emptyIcDef]);

      expect(getComponentDescriptor(asymDef.typeId, reg)).toMatchObject({
        gridWidth: 4,
        gridHeight: 6,
      });
      expect(getComponentDescriptor(emptyIcDef.typeId, reg)).toMatchObject({
        gridWidth: 4,
        gridHeight: 2,
      });
    });

    it('T2-P3-F09-02: whitespace-only port label ("   ") triggers #f59e0b warning border and "! Needs label" badge', () => {
      const stage = new Container();
      const assets = createRendererAssets();
      const scene = new SchematicScene(stage, assets);
      try {
        const wsPort = makeComp(1, 'port_output', 4, 4, { label: '   ' });
        scene.syncState({
          components: [wsPort],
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

        const body = scene.componentLayer.children[0]?.children[0];
        expect(body?.children[1]?.tint).toBe(RENDERER_COLORS.warningBright);
        const labelChildren = scene.labelLayer.children[0]?.children ?? [];
        expect(
          labelChildren.some((ch) => 'text' in ch && (ch as Text).text === '! Needs label'),
        ).toBe(true);
      } finally {
        scene.destroy();
        destroyRendererAssets(assets);
      }
    });

    it('T2-P3-F09-03: missing custom_* IC definition in registry renders fallback cleanly without crashing', () => {
      const stage = new Container();
      const assets = createRendererAssets();
      const scene = new SchematicScene(stage, assets);
      try {
        const missingIc = makeComp(1, 'custom_missing_chip' as CustomComponentTypeId, 4, 4, {
          label: 'ORPHAN',
        });
        expect(() => {
          const bounds = getComponentWorldBounds(missingIc, createCustomIcRegistry());
          expect(bounds.maxX - bounds.minX).toBe(2 * UNIT_PX);
          scene.syncState({
            components: [missingIc],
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
        }).not.toThrow();
        expect(scene.getComponentCount()).toBe(1);
      } finally {
        scene.destroy();
        destroyRendererAssets(assets);
      }
    });

    it('T2-P3-F09-04: gate_and rotated 90 deg places pins on N/S faces and anchors upright label East-middle', () => {
      const and90 = makeComp(1, 'gate_and', 4, 4, { rotation: 90, label: 'U_AND' });
      const pins = getComponentPinWorldPositions(and90);
      expect(pins).toHaveLength(3);
      expect(pins[0]).toMatchObject({ name: 'a', direction: 'input', x: 6, y: 4 });
      expect(pins[1]).toMatchObject({ name: 'b', direction: 'input', x: 4, y: 4 });
      expect(pins[2]).toMatchObject({ name: 'out', direction: 'output', x: 5, y: 7 });

      const anchor = getComponentLabelAnchor(and90, false);
      expect(anchor).toEqual({
        x: 6 * UNIT_PX + 8,
        y: 4 * UNIT_PX + 36,
        anchorX: 0.0,
        anchorY: 0.5,
        rotation: 0,
      });
    });

    it('T2-P3-F09-05: contention pill hides at zoom 0.499 and shows at 0.50 while red lines & dots stay visible across [0.01, 4.0]', () => {
      const stage = new Container();
      const assets = createRendererAssets();
      const scene = new SchematicScene(stage, assets);
      try {
        const b1 = makeComp(1, 'io_button', 1, 1);
        const b2 = makeComp(2, 'io_button', 5, 1);
        const wire = makeWire('w_cont', 3, 2, 7, 2);
        const diag: CompilerDiagnostic = {
          code: 'MULTI_DRIVER_CONTENTION',
          message: 'Contention',
          componentId: b1.id,
          secondaryComponentId: b2.id,
          nodeId: asNodeId(0),
          conflictedWireIds: [wire.id],
        };
        scene.syncState({
          components: [b1, b2],
          wires: [wire],
          customIcs: createCustomIcRegistry(),
          selectedComponentIds: [],
          selectedWireIds: [],
          compileDiagnostics: [diag],
          componentNodes: new Map([
            [b1.id, { out: asNodeId(0) }],
            [b2.id, { out: asNodeId(0) }],
          ]),
          wireNodes: new Map([[wire.id, asNodeId(0)]]),
          junctionPoints: [{ x: 5, y: 2, nodeId: asNodeId(0) }],
          gridVisible: true,
        });

        const contentionContainer = scene.overlayLayer.children[0] as Container;
        const linesGfx = contentionContainer.children[0] as Graphics;
        const dotsGfx = contentionContainer.children[1] as Graphics;
        const pillsContainer = contentionContainer.children[2] as Container;

        scene.setCamera({ panX: 0, panY: 0, zoom: 0.01 }, { width: 800, height: 600 });
        expect(pillsContainer.visible).toBe(false);
        expect(linesGfx.visible).toBe(true);
        expect(dotsGfx.visible).toBe(true);

        scene.setCamera({ panX: 0, panY: 0, zoom: 0.499 }, { width: 800, height: 600 });
        expect(pillsContainer.visible).toBe(false);
        expect(linesGfx.visible).toBe(true);
        expect(dotsGfx.visible).toBe(true);

        scene.setCamera({ panX: 0, panY: 0, zoom: 0.5 }, { width: 800, height: 600 });
        expect(pillsContainer.visible).toBe(true);
        expect(linesGfx.visible).toBe(true);
        expect(dotsGfx.visible).toBe(true);
      } finally {
        scene.destroy();
        destroyRendererAssets(assets);
      }
    });
  });

  // =========================================================================
  // Feature #10: Pure Hit-Testing & Pointer Interaction Machine
  // =========================================================================
  describe('Feature #10: Hit-Testing & Interaction Boundaries', () => {
    it('T2-P3-F10-01: io_button releases cleanly on pointerupoutside, pointercancel, window.blur, and renderer.destroy()', async () => {
      const btn = makeComp(1, 'io_button', 1, 1);
      const schematic: SchematicDocument = { components: [btn], wires: [] };

      const c1 = createCanvasInteractionController(makeInteractionCtx({ schematic }));
      c1.handlePointerDown({ pointerId: 1, button: 0, screenX: 46, screenY: 48 });
      expect(
        c1.handlePointerUp({ pointerId: 1, button: 0, screenX: 999, screenY: 999 }, true),
      ).toEqual([{ type: 'release-button', componentId: btn.id }]);

      const c2 = createCanvasInteractionController(makeInteractionCtx({ schematic }));
      c2.handlePointerDown({ pointerId: 2, button: 0, screenX: 46, screenY: 48 });
      expect(c2.handlePointerCancel({ pointerId: 2, button: 0, screenX: 46, screenY: 48 })).toEqual(
        [{ type: 'release-button', componentId: btn.id }],
      );

      const c3 = createCanvasInteractionController(makeInteractionCtx({ schematic }));
      c3.handlePointerDown({ pointerId: 3, button: 0, screenX: 46, screenY: 48 });
      expect(c3.handleWindowBlur()).toEqual([{ type: 'release-button', componentId: btn.id }]);

      const winListeners = new Map<string, Set<EventListener>>();
      vi.stubGlobal('window', {
        addEventListener: vi.fn((type: string, fn: EventListener) => {
          let set = winListeners.get(type);
          if (set === undefined) {
            set = new Set();
            winListeners.set(type, set);
          }
          set.add(fn);
        }),
        removeEventListener: vi.fn((type: string, fn: EventListener) => {
          winListeners.get(type)?.delete(fn);
        }),
      });
      const callbacks = createRendererCallbacks();
      const { app, canvasListeners } = createFakePixiApp();
      const renderer = new PixiSchematicRenderer(callbacks, { createApplication: () => app });
      try {
        await renderer.init(createMockHost().el);
        renderer.setZoomPercent(100);
        const pdListeners = [...(canvasListeners.get('pointerdown') ?? [])];
        expect(pdListeners.length).toBeGreaterThan(0);
        renderer.syncState(makeRendererState({ components: [btn] }));
        const cam = renderer.getCamera();
        const sx = 46 * cam.zoom + cam.panX;
        const sy = 48 * cam.zoom + cam.panY;
        for (const fn of pdListeners) {
          fn({ pointerId: 7, button: 0, clientX: sx, clientY: sy } as unknown as Event);
        }
        expect(callbacks.onPressButton).toHaveBeenCalledWith(btn.id);

        for (const fn of winListeners.get('blur') ?? []) {
          fn({} as Event);
        }
        expect(callbacks.onReleaseButton).toHaveBeenCalledWith(btn.id);
        expect(callbacks.onReleaseAllButtons).toHaveBeenCalled();

        renderer.destroy();
        expect(callbacks.onReleaseAllButtons).toHaveBeenCalledTimes(2);
      } finally {
        renderer.destroy();
        vi.unstubAllGlobals();
      }
    });

    it('T2-P3-F10-02: 0.45u pin snap and 3px wire hit-tolerance boundaries across zoom 0.01, 0.25, 1.0, and 4.0', () => {
      const sw = makeComp(1, 'io_switch', 2, 2);
      const wire = makeWire('w_tol', 4, 3, 10, 3);
      const doc: SchematicDocument = { components: [sw], wires: [wire] };

      expect(getPinHitRadiusWorld(0.01)).toBe(1000);
      expect(resolveWireSnapTarget(96 + 900, 72, doc, 0.01)).toMatchObject({
        kind: 'pin',
        componentId: sw.id,
      });

      expect(getPinHitRadiusWorld(0.25)).toBe(40);
      expect(resolveWireSnapTarget(96 + 38, 72, doc, 0.25)).toMatchObject({
        kind: 'pin',
        componentId: sw.id,
      });

      expect(getPinHitRadiusWorld(1.0)).toBeCloseTo(
        RENDERER_METRICS.pinSnapRadiusUnits * UNIT_PX,
        6,
      );
      expect(resolveWireSnapTarget(96 + 0.44 * UNIT_PX, 72, doc, 1.0).kind).toBe('pin');
      expect(resolveWireSnapTarget(96 + 0.46 * UNIT_PX, 72, doc, 1.0).kind).toBe('wire');

      expect(getWireHitToleranceWorld(4.0)).toBe(3);
      expect(hitTestCanvasPoint(160, 72 + 2.9, doc, 4.0)?.kind).toBe('wire');
      expect(hitTestCanvasPoint(160, 72 + 3.1, doc, 4.0)).toBeNull();
    });

    it('T2-P3-F10-03: <= 4px screen micro-jitter on pointerdown -> pointerup acts as click, not drag or marquee', () => {
      const sw = makeComp(1, 'io_switch', 2, 2);
      const doc: SchematicDocument = { components: [sw], wires: [] };

      const ctrl = createCanvasInteractionController(makeInteractionCtx({ schematic: doc }));
      const downEff = ctrl.handlePointerDown({
        pointerId: 1,
        button: 0,
        screenX: 50,
        screenY: 50,
      });
      expect(downEff).toEqual([{ type: 'select', componentIds: [sw.id], wireIds: [] }]);
      ctrl.handlePointerMove({ pointerId: 1, button: 0, screenX: 53, screenY: 52 });
      expect(ctrl.getSnapshot().dragPreview).toBeNull();
      expect(ctrl.handlePointerUp({ pointerId: 1, button: 0, screenX: 53, screenY: 52 })).toEqual(
        [],
      );

      ctrl.updateContext(makeInteractionCtx({ schematic: doc, selectedComponentIds: [sw.id] }));
      ctrl.handlePointerDown({ pointerId: 1, button: 0, screenX: 10, screenY: 10 });
      ctrl.handlePointerMove({ pointerId: 1, button: 0, screenX: 14, screenY: 10 });
      expect(ctrl.getSnapshot().marqueeRect).toBeNull();
      expect(ctrl.handlePointerUp({ pointerId: 1, button: 0, screenX: 14, screenY: 10 })).toEqual([
        { type: 'clear-selection' },
      ]);
    });

    it('T2-P3-F10-04: Escape and right-click mid-wire-route, mid-drag, or mid-ghost cancel cleanly with zero committed effects', () => {
      const sw = makeComp(1, 'io_switch', 2, 2);
      const doc: SchematicDocument = { components: [sw], wires: [] };

      const wireCtrl = createCanvasInteractionController(
        makeInteractionCtx({ schematic: doc, toolMode: 'wire' }),
      );
      wireCtrl.handlePointerDown({ pointerId: 1, button: 0, screenX: 96, screenY: 72 });
      wireCtrl.handlePointerUp({ pointerId: 1, button: 0, screenX: 96, screenY: 72 });
      expect(wireCtrl.getSnapshot().mode).toBe('wiring');
      wireCtrl.handleKeyDown({ key: 'Escape' });
      expect(wireCtrl.getSnapshot().mode).toBe('idle');

      const dragCtrl = createCanvasInteractionController(
        makeInteractionCtx({ schematic: doc, selectedComponentIds: [sw.id] }),
      );
      dragCtrl.handlePointerDown({ pointerId: 2, button: 0, screenX: 50, screenY: 50 });
      dragCtrl.handlePointerMove({ pointerId: 2, button: 0, screenX: 100, screenY: 100 });
      expect(dragCtrl.getSnapshot().mode).toBe('dragging-components');
      expect(
        dragCtrl.handlePointerDown({ pointerId: 3, button: 2, screenX: 100, screenY: 100 }),
      ).toEqual([]);
      expect(dragCtrl.getSnapshot().mode).toBe('idle');
      expect(
        dragCtrl.handlePointerUp({ pointerId: 2, button: 0, screenX: 100, screenY: 100 }),
      ).toEqual([]);

      const ghostCtrl = createCanvasInteractionController(
        makeInteractionCtx({ armedComponentTypeId: 'gate_not' }),
      );
      expect(ghostCtrl.handleKeyDown({ key: 'Escape' })).toEqual([
        { type: 'cancel-armed-placement' },
      ]);
    });

    it('T2-P3-F10-05: rotated io_button and io_switch (90, 180, 270) inner actuator zones match rotated coordinates', () => {
      for (const rot of [90, 180, 270] as const) {
        const btn = makeComp(1, 'io_button', 2, 2, { rotation: rot });
        const sw = makeComp(2, 'io_switch', 6, 2, { rotation: rot });

        const btnZone = getInnerActuatorBounds(btn);
        const swZone = getInnerActuatorBounds(sw);
        expect(btnZone?.kind).toBe('circle');
        expect(swZone?.kind).toBe('rounded-rect');
        if (!btnZone || btnZone.kind !== 'circle' || !swZone || swZone.kind !== 'rounded-rect') {
          return;
        }

        expect(pointInActuatorZone(btnZone.cx, btnZone.cy, btnZone)).toBe(true);
        expect(
          hitTestCanvasPoint(btnZone.cx, btnZone.cy, { components: [btn], wires: [] }, 1.0)?.kind,
        ).toBe('inner-actuator');

        const swCx = (swZone.bounds.minX + swZone.bounds.maxX) / 2;
        const swCy = (swZone.bounds.minY + swZone.bounds.maxY) / 2;
        expect(pointInActuatorZone(swCx, swCy, swZone)).toBe(true);
        expect(hitTestCanvasPoint(swCx, swCy, { components: [sw], wires: [] }, 1.0)?.kind).toBe(
          'inner-actuator',
        );
      }
    });
  });

  // =========================================================================
  // Feature #11: <PixiCanvas> Viewport Swap & UI/Inspector Integration
  // =========================================================================
  describe('Feature #11: UI & Workspace Integration Boundaries', () => {
    it('T2-P3-F11-01: enterIcPeek with unknown/builtin typeId and exitIcPeek on empty stack are safe no-ops', async () => {
      const idAlloc = new ComponentIdAllocator();
      const { definition: halfAdder } = buildHalfAdderSubcircuit(idAlloc);
      const h = await createE2EWorkspaceHarness({
        initialProject: wrapProject(createEmptySchematic(), [halfAdder]),
      });
      try {
        h.workspace.exitIcPeek();
        expect(h.workspace.peekIcStack).toEqual([]);

        h.workspace.enterIcPeek('gate_and');
        expect(h.workspace.peekIcStack).toEqual([]);

        h.workspace.enterIcPeek('custom_nonexistent' as CustomComponentTypeId);
        expect(h.workspace.peekIcStack).toEqual([]);

        h.workspace.enterIcPeek(halfAdder.typeId);
        h.workspace.enterIcPeek(halfAdder.typeId);
        expect(h.workspace.peekIcStack).toEqual([halfAdder.typeId]);
      } finally {
        h.dispose();
      }
    });

    it('T2-P3-F11-02: loading/creating a new project while deep in peekIcStack clears peek, wireNodes, junctions, and heldButtons', async () => {
      const idAlloc = new ComponentIdAllocator();
      const { definition: halfAdder } = buildHalfAdderSubcircuit(idAlloc);
      const h = await createE2EWorkspaceHarness({
        initialProject: wrapProject(createEmptySchematic(), [halfAdder]),
      });
      try {
        const sw = h.workspace.placeComponent('io_switch', { x: 0, y: 0 });
        const btn = h.workspace.placeComponent('io_button', { x: 0, y: 4 });
        const led = h.workspace.placeComponent('io_led', { x: 8, y: 0 });
        expect(sw && btn && led).toBeTruthy();
        if (!sw || !btn || !led) return;

        h.workspace.commitWireRoute([pt(2, 1), pt(8, 1)]);
        h.workspace.commitWireRoute([pt(5, 1), pt(5, 5)]);
        expect(h.workspace.lastValidWireNodes.size).toBeGreaterThan(0);
        expect(h.workspace.lastValidJunctionPoints.length).toBeGreaterThan(0);

        h.workspace.pressButton(btn.id);
        h.workspace.enterIcPeek(halfAdder.typeId);
        expect(h.workspace.peekIcStack).toEqual([halfAdder.typeId]);
        expect(h.workspace.isButtonHeld(btn.id)).toBe(false);

        await h.workspace.requestNewBlankProject();
        await h.workspace.resolvePendingUnsavedAction('discard');
        expect(h.workspace.peekIcStack).toEqual([]);
        expect(h.workspace.activePeekIc).toBeNull();
        expect(h.workspace.lastValidWireNodes.size).toBe(0);
        expect(h.workspace.lastValidJunctionPoints).toEqual([]);
      } finally {
        h.dispose();
      }
    });

    it('T2-P3-F11-03: all schematic mutations and editing shortcuts are blocked while activePeekIc !== null', async () => {
      const idAlloc = new ComponentIdAllocator();
      const { definition: halfAdder } = buildHalfAdderSubcircuit(idAlloc);
      const h = await createE2EWorkspaceHarness({
        initialProject: wrapProject(createEmptySchematic(), [halfAdder]),
      });
      try {
        const sw = h.workspace.placeComponent('io_switch', { x: 0, y: 0 });
        const led = h.workspace.placeComponent('io_led', { x: 6, y: 0 });
        expect(sw && led).toBeTruthy();
        if (!sw || !led) return;

        h.workspace.commitWireRoute([pt(2, 1), pt(6, 1)]);
        const beforeSnap = snapshotSchematicTopology(h.workspace.activeProject.schematic);

        h.workspace.enterIcPeek(halfAdder.typeId);
        expect(h.workspace.activePeekIc).not.toBeNull();

        h.workspace.placeComponent('gate_not', { x: 10, y: 10 });
        h.workspace.moveComponentsWithRubberBand([sw.id], 2, 2);
        h.workspace.commitWireRoute([pt(10, 10), pt(12, 10)]);
        h.workspace.rotateSelectedOrGhost(90);
        h.workspace.duplicateSelected();
        h.workspace.deleteSelected();
        h.workspace.undo();
        h.workspace.redo();
        h.workspace.selectComponent(led.id);

        expect(h.dispatchKeydown({ key: 'w' }).handled).toBe(false);
        expect(h.dispatchKeydown({ key: 'r' }).handled).toBe(false);
        expect(h.dispatchKeydown({ key: 'Delete' }).handled).toBe(false);
        expect(h.dispatchKeydown({ key: 'z', ctrlKey: true }).handled).toBe(false);
        expect(h.dispatchKeydown({ key: 'd', ctrlKey: true }).handled).toBe(false);

        expect(snapshotSchematicTopology(h.workspace.activeProject.schematic)).toEqual(beforeSnap);
      } finally {
        h.dispose();
      }
    });

    it('T2-P3-F11-04: single selected wire sets inspectorMode="multi" cleanly; overlapping no-op commitWireRoute does not dirty Undo', async () => {
      const h = await createE2EWorkspaceHarness();
      try {
        h.workspace.commitWireRoute([pt(2, 2), pt(6, 2)]);
        expect(h.workspace.activeProject.schematic.wires).toHaveLength(1);
        const wId = h.workspace.activeProject.schematic.wires[0]?.id;
        expect(wId).toBeDefined();
        if (!wId) return;

        const canUndoBefore = h.workspace.canUndo;
        h.workspace.commitWireRoute([pt(2, 2), pt(6, 2)]);
        expect(h.workspace.activeProject.schematic.wires).toHaveLength(1);
        expect(h.workspace.canUndo).toBe(canUndoBefore);

        h.workspace.selectWire(wId);
        expect(h.workspace.inspectorMode).toBe('multi');
        h.workspace.duplicateSelected();
        expect(h.workspace.activeProject.schematic.wires).toHaveLength(2);
        h.workspace.deleteSelected();
        expect(h.workspace.activeProject.schematic.wires).toHaveLength(1);
      } finally {
        h.dispose();
      }
    });

    it('T2-P3-F11-05: unsubscribing registerFrameHook prevents future calls, and dispose() clears hooks and releases held buttons', async () => {
      const h = await createE2EWorkspaceHarness({ manualStepping: true });
      const btn = h.workspace.placeComponent('io_button', { x: 0, y: 0 });
      expect(btn).not.toBeNull();
      if (!btn) return;

      let calls = 0;
      const unreg = h.workspace.registerFrameHook(() => {
        calls += 1;
      });

      h.tickFrame(16);
      expect(calls).toBe(1);
      unreg();
      h.tickFrame(32);
      expect(calls).toBe(1);

      const callsAfterDispose: number[] = [];
      h.workspace.registerFrameHook(() => {
        callsAfterDispose.push(1);
      });
      h.workspace.pressButton(btn.id);
      expect(h.workspace.isButtonHeld(btn.id)).toBe(true);
      callsAfterDispose.length = 0;

      h.dispose();
      expect(h.workspace.isButtonHeld(btn.id)).toBe(false);
      h.workspace.pollTelemetryNow();
      h.tickFrame(48);
      expect(callsAfterDispose).toEqual([]);
    });
  });
});
