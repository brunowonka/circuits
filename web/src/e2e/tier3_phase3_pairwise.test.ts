import { Container, type Graphics, type Text } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';
import {
  CommandHistory,
  type ComponentId,
  ComponentIdAllocator,
  type CustomComponentTypeId,
  type CustomIcRegistry,
  type GridPoint,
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
  compileSchematic,
  computeRubberBandPlan,
  createCommitWireRouteCommand,
  createCustomIcRegistry,
  createEmptyProject,
  getComponentDescriptor,
  getComponentPinWorldPositions,
  getDefaultParams,
  pointsToWireSegments,
} from '../core';
import {
  type PixiApplicationLike,
  PixiSchematicRenderer,
  RENDERER_ALPHAS,
  RENDERER_COLORS,
  RENDERER_LED_COLORS,
  type SchematicRendererCallbacks,
  SchematicScene,
  UNIT_PX,
  computeGridLod,
  createRendererAssets,
  destroyRendererAssets,
  getCameraLod,
  getComponentLabelAnchor,
  getInnerActuatorBounds,
  getPinHitRadiusWorld,
  marqueeSelect,
  resolveWireSnapTarget,
  screenToWorld,
  worldToScreen,
  zoomAtPoint,
} from '../renderer';
import schematicViewportSvelteRaw from '../ui/components/SchematicViewport.svelte?raw';
import { ArenaReader } from '../worker';
import { buildNandSrLatchCircuit, buildNestedSubcircuitChain } from './circuits';
import {
  type E2EWorkspaceHarness,
  assertAllWiresOrthogonal,
  createE2EWorkspaceHarness,
  runWorkerTicksAndPoll,
  snapshotSchematicTopology,
} from './harness';

function pt(x: number, y: number): GridPoint {
  return { x: asGridX(x), y: asGridY(y) };
}

function makeWireAlloc(prefix = 'pw'): () => WireId {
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
  const base = createEmptyProject('proj-p3-t3', 'Phase 3 Pairwise', '2026-01-01T00:00:00.000Z');
  return {
    ...base,
    schematic,
  };
}

interface FakePixiBundle {
  readonly app: PixiApplicationLike;
  readonly stage: Container;
  readonly canvasListeners: Map<string, Set<EventListener>>;
}

function createFakePixiApp(width = 1000, height = 700): FakePixiBundle {
  const stage = new Container();
  const canvasListeners = new Map<string, Set<EventListener>>();

  const canvas = {
    style: {} as CSSStyleDeclaration,
    addEventListener: vi.fn((type: string, fn: EventListener) => {
      let set = canvasListeners.get(type);
      if (set === undefined) {
        set = new Set();
        canvasListeners.set(type, set);
      }
      set.add(fn);
    }),
    removeEventListener: vi.fn((type: string, fn: EventListener) => {
      canvasListeners.get(type)?.delete(fn);
    }),
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width,
      height,
      right: width,
      bottom: height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
  } as unknown as HTMLCanvasElement;

  const app: PixiApplicationLike = {
    stage,
    canvas,
    renderer: { resize: vi.fn() },
    init: vi.fn(async () => {}),
    render: vi.fn(),
    destroy: vi.fn(),
  };
  return { app, stage, canvasListeners };
}

function createMockHost(width = 1000, height = 700): HTMLElement {
  return {
    clientWidth: width,
    clientHeight: height,
    appendChild: vi.fn(),
  } as unknown as HTMLElement;
}

function mountCoupledRenderer(
  h: E2EWorkspaceHarness,
  fake: FakePixiBundle,
): {
  readonly renderer: PixiSchematicRenderer;
  readonly callbacks: SchematicRendererCallbacks;
  readonly fitCalls: number[];
  readonly cleanup: () => void;
} {
  const fitCalls: number[] = [];
  const callbacks: SchematicRendererCallbacks = {
    onZoomPercentChange: (pct) => h.workspace.setZoomPercent(pct),
    onCursorGridPos: vi.fn(),
    onSelect: (cIds, wIds) => h.workspace.selectComponents(cIds, wIds),
    onClearSelection: () => h.workspace.clearSelection(),
    onPlaceArmedComponent: (typeId, x, y, rotation) => {
      h.workspace.placeComponent(typeId, { x, y }, { rotation });
    },
    onCancelArmedPlacement: () => h.workspace.armPlacement(null),
    onMoveComponentsRubberBand: (ids, dx, dy) =>
      h.workspace.moveComponentsWithRubberBand(ids, dx, dy),
    onCommitWireRoute: (points) => h.workspace.commitWireRoute(points),
    onPressButton: (id) => h.workspace.pressButton(id),
    onReleaseButton: (id) => h.workspace.releaseButton(id),
    onReleaseAllButtons: () => h.workspace.releaseAllButtons(),
    onToggleSwitch: (id) => h.workspace.toggleSwitch(id),
  };

  const renderer = new PixiSchematicRenderer(callbacks, { createApplication: () => fake.app });

  let prevPeekDepth = h.workspace.peekIcStack.length;
  let prevTopPeek = h.workspace.peekIcStack[h.workspace.peekIcStack.length - 1] ?? null;

  const syncFromWorkspace = (): void => {
    const peek = h.workspace.activePeekIc;
    const customIcs: CustomIcRegistry = createCustomIcRegistry(h.workspace.activeProject.customIcs);
    const activeTool =
      h.workspace.effectiveToolMode === 'pan'
        ? 'pan'
        : peek !== null
          ? 'select'
          : h.workspace.toolMode;

    if (peek !== null) {
      renderer.syncState({
        components: peek.schematic.components,
        wires: peek.schematic.wires,
        customIcs,
        selectedComponentIds: [],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes: new Map(),
        wireNodes: new Map(),
        junctionPoints: h.workspace.activePeekJunctionPoints,
        nodeStates: new Uint8Array(0),
        activeNodeCount: 0,
        heldButtons: new Set(),
        getPendingSwitchLevel: () => undefined,
        toolMode: activeTool,
        armedTypeId: null,
        ghostRotation: h.workspace.ghostRotation,
        gridVisible: h.workspace.preferences.gridVisible,
        snapToGrid: h.workspace.preferences.snapToGrid,
        zoomPercent: h.workspace.preferences.zoomPercent,
        readOnly: true,
      });
    } else {
      renderer.syncState({
        components: h.workspace.activeProject.schematic.components,
        wires: h.workspace.activeProject.schematic.wires,
        customIcs,
        selectedComponentIds: h.workspace.selectedComponentIds,
        selectedWireIds: h.workspace.selectedWireIds,
        compileDiagnostics: h.workspace.compileDiagnostics,
        componentNodes: h.workspace.lastValidComponentNodes,
        wireNodes: h.workspace.lastValidWireNodes,
        junctionPoints: h.workspace.lastValidJunctionPoints,
        nodeStates: h.workspace.nodeStates,
        activeNodeCount: h.workspace.telemetry.activeNodeCount,
        heldButtons: new Set(
          h.workspace.activeProject.schematic.components
            .filter((c) => h.workspace.isButtonHeld(c.id))
            .map((c) => c.id),
        ),
        getPendingSwitchLevel: (id) => h.workspace.getPendingSwitchLevel(id),
        toolMode: activeTool,
        armedTypeId: h.workspace.armedComponentTypeId,
        ghostRotation: h.workspace.ghostRotation,
        gridVisible: h.workspace.preferences.gridVisible,
        snapToGrid: h.workspace.preferences.snapToGrid,
        zoomPercent: h.workspace.preferences.zoomPercent,
        readOnly: false,
      });
    }

    const nextDepth = h.workspace.peekIcStack.length;
    const nextTop = h.workspace.peekIcStack[nextDepth - 1] ?? null;
    if (nextDepth !== prevPeekDepth || nextTop !== prevTopPeek) {
      prevPeekDepth = nextDepth;
      prevTopPeek = nextTop;
      renderer.fitToView();
      fitCalls.push(nextDepth);
    }
  };

  const unsub = h.workspace.subscribe(() => {
    syncFromWorkspace();
  });
  const unregFit = h.workspace.registerFitHandler(() => {
    renderer.fitToView();
    fitCalls.push(h.workspace.peekIcStack.length);
  });
  const unregFrame = h.workspace.registerFrameHook(() => {
    if (h.workspace.activePeekIc !== null) return;
    renderer.updateLiveSignals({
      nodeStates: h.workspace.nodeStates,
      activeNodeCount: h.workspace.telemetry.activeNodeCount,
      heldButtons: new Set(
        h.workspace.activeProject.schematic.components
          .filter((c) => h.workspace.isButtonHeld(c.id))
          .map((c) => c.id),
      ),
      getPendingSwitchLevel: (id) => h.workspace.getPendingSwitchLevel(id),
    });
  });

  syncFromWorkspace();

  return {
    renderer,
    callbacks,
    fitCalls,
    cleanup: () => {
      unsub();
      unregFit();
      unregFrame();
      renderer.destroy();
    },
  };
}

describe('Phase 3 E2E Tier 3: Pairwise Feature Interactions', () => {
  it('T3-P3-01: Router x Splitting/Junctions — multi-waypoint tap splits target, emits >=3 junction, preserves unbroken crossover, Undo restores WireIds', () => {
    const alloc = makeWireAlloc('p01');
    const swTrunk = makeComp(1, 'io_switch', 0, 2, { params: { defaultState: 1 } });
    const ledTrunk = makeComp(2, 'io_led', 12, 2);
    const swCross = makeComp(3, 'io_switch', 4, 8, { params: { defaultState: 0 } });
    const ledCross = makeComp(4, 'io_led', 8, 8);
    const ledTap = makeComp(5, 'io_led', 12, 6);

    const wTrunk = makeWire('w_trunk', 2, 3, 12, 3);
    const wCross = makeWire('w_cross', 6, 0, 6, 9);
    const wCrossSrc = makeWire('w_cross_src', 6, 9, 8, 9);

    const initialSchematic: SchematicDocument = {
      components: [swTrunk, ledTrunk, swCross, ledCross, ledTap],
      wires: [wTrunk, wCross, wCrossSrc],
    };
    const beforeTopology = snapshotSchematicTopology(initialSchematic);

    const points = buildManhattanPath(pt(4, 7), pt(8, 3), [pt(8, 7)], 'horizontal-first');
    const newSegs = pointsToWireSegments(points, alloc);
    expect(newSegs.length).toBeGreaterThanOrEqual(2);

    const pinPoints = initialSchematic.components.flatMap((c) =>
      getComponentPinWorldPositions(c).map((p) => ({ x: p.x, y: p.y })),
    );
    const cmd = createCommitWireRouteCommand(initialSchematic, newSegs, alloc, { pinPoints });
    const history = new CommandHistory();
    let project = wrapProject(initialSchematic);
    project = history.execute(cmd, project);

    assertAllWiresOrthogonal(project.schematic.wires);
    expect(
      project.schematic.wires.some((w) => w.id === wCross.id && w.y1 === 0 && w.y2 === 9),
    ).toBe(true);
    expect(project.schematic.wires.some((w) => w.id === wTrunk.id)).toBe(false);

    const compiled = compileSchematic(project.schematic, { netlistGeneration: 1 });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    const tapJunction = compiled.junctionPoints.find((j) => j.x === 8 && j.y === 3);
    expect(tapJunction).toBeDefined();
    expect(compiled.junctionPoints.some((j) => j.x === 6 && j.y === 7)).toBe(false);

    const trunkNode = compiled.componentNodes.get(swTrunk.id)?.out;
    expect(tapJunction?.nodeId).toBe(trunkNode);
    expect(compiled.wireNodes.get(wCross.id)).not.toBe(trunkNode);

    const undone = history.undo(project);
    expect(undone).not.toBeNull();
    if (!undone) return;
    project = undone;
    expect(snapshotSchematicTopology(project.schematic)).toEqual(beforeTopology);
  });

  it('T3-P3-02: Splitting x Rubber-Banding — T-tap onto stationary bus then moving component creates orthogonal Z-dogleg without shorting branches; Undo restores', async () => {
    const h = await createE2EWorkspaceHarness();
    try {
      const swA = h.workspace.placeComponent('io_switch', { x: 0, y: 2 });
      const notA = h.workspace.placeComponent('gate_not', { x: 12, y: 2 });
      const notB = h.workspace.placeComponent('gate_not', { x: 12, y: 8 });
      const swUnrelated = h.workspace.placeComponent('io_switch', { x: 0, y: 12 });
      const ledUnrelated = h.workspace.placeComponent('io_led', { x: 12, y: 12 });
      expect(swA && notA && notB && swUnrelated && ledUnrelated).toBeTruthy();
      if (!swA || !notA || !notB || !swUnrelated || !ledUnrelated) return;

      h.workspace.commitWireRoute([pt(2, 3), pt(12, 3)]);
      h.workspace.commitWireRoute([pt(2, 13), pt(12, 13)]);
      h.workspace.commitWireRoute([pt(6, 3), pt(6, 9), pt(12, 9)]);

      expect(h.workspace.lastValidJunctionPoints.some((j) => j.x === 6 && j.y === 3)).toBe(true);
      const preMoveSnap = snapshotSchematicTopology(h.workspace.activeProject.schematic);

      h.workspace.moveComponentsWithRubberBand([notB.id], 2, 3);
      assertAllWiresOrthogonal(h.workspace.activeProject.schematic.wires);
      expect(h.workspace.compileDiagnostics).toEqual([]);

      const swANode = h.workspace.lastValidComponentNodes.get(swA.id)?.out;
      expect(h.workspace.lastValidComponentNodes.get(notA.id)?.in).toBe(swANode);
      expect(h.workspace.lastValidComponentNodes.get(notB.id)?.in).toBe(swANode);
      expect(h.workspace.lastValidComponentNodes.get(swUnrelated.id)?.out).not.toBe(swANode);

      h.workspace.undo();
      expect(snapshotSchematicTopology(h.workspace.activeProject.schematic)).toEqual(preMoveSnap);
    } finally {
      h.dispose();
    }
  });

  it('T3-P3-03: Rubber-Banding x Compiler wireNodes — live move preserves SR-latch state, updates wireNodes, and flags contention if moved onto another driver', async () => {
    const idAlloc = new ComponentIdAllocator();
    const latch = buildNandSrLatchCircuit(idAlloc);
    const h = await createE2EWorkspaceHarness({
      initialProject: wrapProject(latch.schematic),
    });
    try {
      const swS = h.workspace.activeProject.schematic.components.find((c) => c.label === '~S');
      const ledQ = h.workspace.activeProject.schematic.components.find((c) => c.label === 'Q');
      const ledNQ = h.workspace.activeProject.schematic.components.find((c) => c.label === '~Q');
      const swExtra = h.workspace.placeComponent(
        'io_switch',
        { x: 24, y: 12 },
        { label: 'EXTRA_DRV' },
      );
      expect(swS && ledQ && ledNQ && swExtra).toBeTruthy();
      if (!swS || !ledQ || !ledNQ || !swExtra) return;

      h.workspace.toggleSwitch(swS.id);
      await h.workspace.stepTick();
      await h.workspace.stepTick();
      h.workspace.toggleSwitch(swS.id);
      await h.workspace.stepTick();
      await h.workspace.stepTick();
      expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
      expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);

      const genBefore = h.workspace.netlistGeneration;
      h.workspace.moveComponentsWithRubberBand([ledQ.id], 2, 0);
      await h.workspace.waitForWorkerSync();
      expect(h.workspace.netlistGeneration).toBeGreaterThan(genBefore);
      assertAllWiresOrthogonal(h.workspace.activeProject.schematic.wires);
      expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
      expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);
      for (const w of h.workspace.activeProject.schematic.wires) {
        expect(h.workspace.lastValidWireNodes.has(w.id)).toBe(true);
      }

      const movedLedQ = h.workspace.activeProject.schematic.components.find(
        (c) => c.id === ledQ.id,
      );
      expect(movedLedQ).toBeDefined();
      if (!movedLedQ) return;
      const ledQIn = getComponentPinWorldPositions(movedLedQ)[0];
      const swExtraOut = getComponentPinWorldPositions(swExtra)[0];
      expect(ledQIn && swExtraOut).toBeTruthy();
      if (!ledQIn || !swExtraOut) return;

      const validWireNodesBefore = new Map(h.workspace.lastValidWireNodes);
      h.workspace.moveComponentsWithRubberBand(
        [swExtra.id],
        ledQIn.x - swExtraOut.x,
        ledQIn.y - swExtraOut.y,
      );

      const contention = h.workspace.compileDiagnostics.find(
        (d) => d.code === 'MULTI_DRIVER_CONTENTION',
      );
      expect(contention).toBeDefined();
      expect(contention?.conflictedWireIds?.length ?? 0).toBeGreaterThan(0);
      expect(h.workspace.lastValidWireNodes).toEqual(validWireNodesBefore);

      h.workspace.undo();
      expect(h.workspace.compileDiagnostics).toEqual([]);
      expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
    } finally {
      h.dispose();
    }
  });

  it('T3-P3-04: Contention x Visual Overlay / Banner + Undo — output short blocks Worker upload, keeps nodeStates, hides pill <50% zoom, Undo recovers', async () => {
    const h = await createE2EWorkspaceHarness();
    const fake = createFakePixiApp();
    const coupled = mountCoupledRenderer(h, fake);
    try {
      await coupled.renderer.init(createMockHost());
      expect(schematicViewportSvelteRaw).toContain('compileDiagnostics');

      const sw1 = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 0 },
        { params: { defaultState: 1 } },
      );
      const sw2 = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 4 },
        { params: { defaultState: 0 } },
      );
      const led = h.workspace.placeComponent('io_led', { x: 8, y: 0 });
      expect(sw1 && sw2 && led).toBeTruthy();
      if (!sw1 || !sw2 || !led) return;

      h.workspace.commitWireRoute([pt(2, 1), pt(8, 1)]);
      await runWorkerTicksAndPoll(h, 1);
      const validGenBefore = h.simClient.readTelemetry().appliedNetlistGen;
      const ledPinNodeBefore = h.workspace.lastValidComponentNodes.get(led.id)?.in;
      expect(ledPinNodeBefore).toBeDefined();
      if (ledPinNodeBefore === undefined) return;
      expect(h.workspace.nodeStates[ledPinNodeBefore]).toBe(1);

      h.workspace.commitWireRoute([pt(2, 5), pt(5, 5), pt(5, 1)]);
      expect(h.workspace.compileDiagnostics.length).toBeGreaterThan(0);
      const diag = h.workspace.compileDiagnostics[0];
      expect(diag?.code).toBe('MULTI_DRIVER_CONTENTION');
      expect((diag?.conflictedWireIds ?? []).length).toBeGreaterThan(0);

      await h.workspace.waitForWorkerSync();
      expect(h.simClient.readTelemetry().appliedNetlistGen).toBe(validGenBefore);
      expect(h.workspace.nodeStates[ledPinNodeBefore]).toBe(1);

      const worldContainer = fake.stage.children[1] as Container;
      const overlayLayer = worldContainer.children[5] as Container;
      const contentionContainer = overlayLayer.children[0] as Container;
      const linesGfx = contentionContainer.children[0] as Graphics;
      const dotsGfx = contentionContainer.children[1] as Graphics;
      const pillsContainer = contentionContainer.children[2] as Container;

      coupled.renderer.setZoomPercent(100);
      expect(linesGfx.visible).toBe(true);
      expect(linesGfx.context.instructions.length).toBeGreaterThan(0);
      expect(dotsGfx.visible).toBe(true);
      expect(pillsContainer.visible).toBe(true);
      expect(pillsContainer.children.length).toBeGreaterThan(0);

      coupled.renderer.setZoomPercent(45);
      expect(linesGfx.visible).toBe(true);
      expect(dotsGfx.visible).toBe(true);
      expect(pillsContainer.visible).toBe(false);

      h.workspace.undo();
      expect(h.workspace.compileDiagnostics).toEqual([]);
      expect(pillsContainer.children).toHaveLength(0);
      expect(linesGfx.context.instructions).toHaveLength(0);
      expect(dotsGfx.context.instructions).toHaveLength(0);
    } finally {
      coupled.cleanup();
      h.dispose();
    }
  });

  it('T3-P3-05: Duplicate x Rubber-Banding — Ctrl/Cmd+D clones components (+2,+2) with zero wires (R4); explicitly wiring clones then dragging rubber-bands only cloned wires', async () => {
    const h = await createE2EWorkspaceHarness();
    try {
      const swIn = h.workspace.placeComponent('io_switch', { x: 0, y: 0 }, { label: 'DUP_SW' });
      const notIn = h.workspace.placeComponent('gate_not', { x: 6, y: 0 }, { label: 'DUP_NOT' });
      const notExt = h.workspace.placeComponent('gate_not', { x: 12, y: 0 }, { label: 'EXT_NOT' });
      const ledExt = h.workspace.placeComponent('io_led', { x: 18, y: 0 }, { label: 'EXT_LED' });
      expect(swIn && notIn && notExt && ledExt).toBeTruthy();
      if (!swIn || !notIn || !notExt || !ledExt) return;

      h.workspace.commitWireRoute([pt(2, 1), pt(6, 1)]);
      h.workspace.commitWireRoute([pt(8, 1), pt(12, 1)]);
      h.workspace.commitWireRoute([pt(14, 1), pt(18, 1)]);

      const origInternalWire = h.workspace.activeProject.schematic.wires.find(
        (w) => w.x1 === 2 && w.y1 === 1 && w.x2 === 6 && w.y2 === 1,
      );
      expect(origInternalWire).toBeDefined();
      if (!origInternalWire) return;
      const wiresBefore = h.workspace.activeProject.schematic.wires.length;

      h.workspace.selectComponents([swIn.id, notIn.id]);
      const res = h.dispatchKeydown({ key: 'd', ctrlKey: true, targetTagName: 'BODY' });
      expect(res.handled).toBe(true);

      const clonedIds = [...h.workspace.selectedComponentIds];
      expect(clonedIds).toHaveLength(2);
      expect(clonedIds).not.toContain(swIn.id);
      expect(clonedIds).not.toContain(notIn.id);
      expect(h.workspace.selectedWireIds).toEqual([]);
      expect(h.workspace.activeProject.schematic.wires).toHaveLength(wiresBefore);

      const [clonedSwId, clonedNotId] = clonedIds;
      expect(clonedSwId !== undefined && clonedNotId !== undefined).toBe(true);
      if (clonedSwId !== undefined && clonedNotId !== undefined) {
        expect(h.workspace.getComponentPinNodes(clonedSwId)?.out).not.toBe(
          h.workspace.getComponentPinNodes(clonedNotId)?.in,
        );
      }

      // Explicitly wire the cloned pair (+2,+2 -> sw out=(4,3), not in=(8,3)) and rubber-band move
      h.workspace.commitWireRoute([pt(4, 3), pt(8, 3)]);
      expect(h.workspace.activeProject.schematic.wires).toHaveLength(wiresBefore + 1);

      h.workspace.moveComponentsWithRubberBand(clonedIds, 4, 3);
      assertAllWiresOrthogonal(h.workspace.activeProject.schematic.wires);
      const movedClonedWire = h.workspace.activeProject.schematic.wires.find(
        (w) => w.x1 === 8 && w.y1 === 6 && w.x2 === 12 && w.y2 === 6,
      );
      expect(movedClonedWire).toBeDefined();

      for (const origComp of [swIn, notIn, notExt, ledExt]) {
        const cur = h.workspace.activeProject.schematic.components.find(
          (c) => c.id === origComp.id,
        );
        expect(cur).toEqual(origComp);
      }
      const curInternal = h.workspace.activeProject.schematic.wires.find(
        (w) => w.id === origInternalWire.id,
      );
      expect(curInternal).toEqual(origInternalWire);
    } finally {
      h.dispose();
    }
  });

  it('T3-P3-06: Camera/Zoom x Hit-Testing/Snap — zoomAtPoint anchors world point, pin snap enforces max(0.45u, 10/zoom), marqueeSelect accurate at 0.01, 0.25, and 4.0', () => {
    const cam0 = { panX: 120, panY: 80, zoom: 1.0 };
    const anchor = { x: 420, y: 310 };
    const worldBefore = screenToWorld(anchor.x, anchor.y, cam0);

    const camFloor = zoomAtPoint(cam0, 0.01, anchor.x, anchor.y);
    const camMin = zoomAtPoint(cam0, 0.25, anchor.x, anchor.y);
    const camMax = zoomAtPoint(cam0, 4.0, anchor.x, anchor.y);
    expect(camFloor.zoom).toBe(0.01);
    expect(camMin.zoom).toBe(0.25);
    expect(camMax.zoom).toBe(4.0);
    expect(screenToWorld(anchor.x, anchor.y, camFloor).x).toBeCloseTo(worldBefore.x, 6);
    expect(screenToWorld(anchor.x, anchor.y, camFloor).y).toBeCloseTo(worldBefore.y, 6);
    expect(screenToWorld(anchor.x, anchor.y, camMin).x).toBeCloseTo(worldBefore.x, 6);
    expect(screenToWorld(anchor.x, anchor.y, camMin).y).toBeCloseTo(worldBefore.y, 6);
    expect(screenToWorld(anchor.x, anchor.y, camMax).x).toBeCloseTo(worldBefore.x, 6);
    expect(screenToWorld(anchor.x, anchor.y, camMax).y).toBeCloseTo(worldBefore.y, 6);

    const sw = makeComp(1, 'io_switch', 4, 4);
    const andRot = makeComp(2, 'gate_and', 10, 4, { rotation: 90 });
    const w1 = makeWire('w_hit', 6, 5, 10, 5);
    const doc: SchematicDocument = { components: [sw, andRot], wires: [w1] };

    expect(getPinHitRadiusWorld(0.01)).toBe(1000);
    expect(getPinHitRadiusWorld(0.25)).toBe(40);
    expect(resolveWireSnapTarget(144 + 38, 120, doc, 0.25)).toMatchObject({
      kind: 'pin',
      componentId: sw.id,
      pinName: 'out',
    });

    expect(getPinHitRadiusWorld(4.0)).toBeCloseTo(10.8, 6);
    expect(resolveWireSnapTarget(144 + 10, 120, doc, 4.0).kind).toBe('pin');
    expect(resolveWireSnapTarget(144 + 12, 120, doc, 4.0).kind).toBe('wire');

    for (const cam of [camFloor, camMin, camMax]) {
      const sTopLeft = worldToScreen(235, 115, cam);
      const sBotRight = worldToScreen(285, 165, cam);
      const wTopLeft = screenToWorld(sTopLeft.x, sTopLeft.y, cam);
      const wBotRight = screenToWorld(sBotRight.x, sBotRight.y, cam);
      const selected = marqueeSelect(
        { minX: wTopLeft.x, minY: wTopLeft.y, maxX: wBotRight.x, maxY: wBotRight.y },
        doc,
      );
      expect(selected.componentIds).toEqual([andRot.id]);
      expect(selected.wireIds).toEqual([w1.id]);
    }
  });

  it('T3-P3-07: Camera Culling/LOD x 60fps .tint Pipeline — off-screen pan culls signal updates; pan-back + LOD sweep syncs .tint and halo alpha immediately', () => {
    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);
    try {
      const clk = makeComp(1, 'io_clock', 0, 0, { label: 'CLK', params: { halfPeriodTicks: 2 } });
      const led = makeComp(2, 'io_led', 6, 0, { label: 'OUT', params: { color: 'green' } });
      const wire = makeWire('w_clk', 2, 1, 6, 1);

      scene.syncState({
        components: [clk, led],
        wires: [wire],
        customIcs: createCustomIcRegistry(),
        selectedComponentIds: [],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes: new Map([
          [clk.id, { out: asNodeId(0) }],
          [led.id, { in: asNodeId(1) }],
        ]),
        wireNodes: new Map([[wire.id, asNodeId(1)]]),
        junctionPoints: [],
        gridVisible: true,
      });

      scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 800, height: 600 });
      scene.updateLiveSignals(new Uint8Array([0, 0]), 2, new Set(), () => undefined);
      const wireCore = scene.wireLayer.children[0]?.children[1];
      const ledBody = scene.componentLayer.children[1]?.children[0];
      const ledLens = ledBody?.children[1];
      const ledHalo = ledBody?.children[3];
      expect(wireCore?.tint).toBe(RENDERER_COLORS.signalLow);
      expect(ledLens?.tint).toBe(RENDERER_LED_COLORS.green.unlit);
      expect(ledHalo?.alpha).toBe(RENDERER_ALPHAS.ledHaloUnlit);

      scene.setCamera({ panX: -5000, panY: -5000, zoom: 1.0 }, { width: 800, height: 600 });
      scene.updateLiveSignals(new Uint8Array([1, 1]), 2, new Set(), () => undefined);
      expect(wireCore?.tint).toBe(RENDERER_COLORS.signalLow);
      expect(ledLens?.tint).toBe(RENDERER_LED_COLORS.green.unlit);

      const lodExpectations = [
        { zoom: 0.3, dots: false, pins: false, micro: false, primary: false },
        { zoom: 0.45, dots: false, pins: true, micro: false, primary: true },
        { zoom: 0.65, dots: true, pins: true, micro: true, primary: true },
        { zoom: 1.0, dots: true, pins: true, micro: true, primary: true },
      ] as const;

      for (const step of lodExpectations) {
        const lod = getCameraLod(step.zoom);
        expect(lod.showMinorGridDots).toBe(step.dots);
        expect(lod.showPinDots).toBe(step.pins);
        expect(lod.showMicroLabels).toBe(step.micro);
        expect(lod.showPrimaryLabels).toBe(step.primary);
        const gridLod = computeGridLod(step.zoom, true);
        expect(gridLod.showMinorDots).toBe(step.dots);

        scene.setCamera({ panX: 0, panY: 0, zoom: step.zoom }, { width: 800, height: 600 });
        const labelChildren = scene.labelLayer.children[0]?.children ?? [];
        const clkLabel = labelChildren.find((ch) => 'text' in ch && (ch as Text).text === 'CLK') as
          | Text
          | undefined;
        const clkMicro = labelChildren.find((ch) => 'text' in ch && (ch as Text).text === '2t') as
          | Text
          | undefined;
        expect(clkLabel?.visible).toBe(step.primary);
        expect(clkMicro?.visible).toBe(step.micro);
      }

      scene.updateLiveSignals(new Uint8Array([1, 1]), 2, new Set(), () => undefined);
      expect(wireCore?.tint).toBe(RENDERER_COLORS.signalHigh);
      expect(ledLens?.tint).toBe(RENDERER_LED_COLORS.green.lit);
      expect(ledHalo?.alpha).toBe(RENDERER_ALPHAS.ledHaloLit);
    } finally {
      scene.destroy();
      destroyRendererAssets(assets);
    }
  });

  it('T3-P3-08: Rotations x Rubber-Banding — rotated gate_and (90/180/270) wired on all 3 pins rubber-bands orthogonally with upright 0-deg labels', () => {
    for (const rot of [90, 180, 270] as const) {
      const alloc = makeWireAlloc(`r${rot}`);
      const swA = makeComp(1, 'io_switch', 0, 0, { params: { defaultState: 1 } });
      const swB = makeComp(2, 'io_switch', 0, 14, { params: { defaultState: 1 } });
      const gate = makeComp(3, 'gate_and', 8, 6, { rotation: rot, label: `G_${rot}` });
      const led = makeComp(4, 'io_led', 18, 6);

      const gatePins = getComponentPinWorldPositions(gate);
      const pA = gatePins.find((p) => p.name === 'a');
      const pB = gatePins.find((p) => p.name === 'b');
      const pOut = gatePins.find((p) => p.name === 'out');
      const swAOut = getComponentPinWorldPositions(swA)[0];
      const swBOut = getComponentPinWorldPositions(swB)[0];
      const ledIn = getComponentPinWorldPositions(led)[0];
      expect(pA && pB && pOut && swAOut && swBOut && ledIn).toBeTruthy();
      if (!pA || !pB || !pOut || !swAOut || !swBOut || !ledIn) continue;

      const aWaypoints = rot === 180 ? [pt(14, 1), pt(14, 8)] : [];
      const bWaypoints = rot === 270 ? [pt(10, 15)] : [];
      const wires: WireSegment[] = [
        ...pointsToWireSegments(
          buildManhattanPath(
            pt(swAOut.x, swAOut.y),
            pt(pA.x, pA.y),
            aWaypoints,
            'horizontal-first',
          ),
          alloc,
        ),
        ...pointsToWireSegments(
          buildManhattanPath(pt(swBOut.x, swBOut.y), pt(pB.x, pB.y), bWaypoints, 'vertical-first'),
          alloc,
        ),
        ...pointsToWireSegments(
          buildManhattanPath(pt(pOut.x, pOut.y), pt(ledIn.x, ledIn.y), [], 'horizontal-first'),
          alloc,
        ),
      ];

      const doc: SchematicDocument = { components: [swA, swB, gate, led], wires };
      expect(compileSchematic(doc, { netlistGeneration: 1 }).ok).toBe(true);
      const plan = computeRubberBandPlan(doc, [gate.id], 2, 3, undefined, alloc);
      assertAllWiresOrthogonal(plan.nextWires);

      const postMoveDoc: SchematicDocument = {
        components: plan.nextComponents,
        wires: plan.nextWires,
      };
      const compiled = compileSchematic(postMoveDoc, { netlistGeneration: 1 });
      expect(compiled.ok).toBe(true);
      if (!compiled.ok) continue;

      const movedGate = postMoveDoc.components.find((c) => c.id === gate.id);
      expect(movedGate).toBeDefined();
      if (!movedGate) continue;
      const gNodes = compiled.componentNodes.get(movedGate.id);
      expect(gNodes?.a).toBe(compiled.componentNodes.get(swA.id)?.out);
      expect(gNodes?.b).toBe(compiled.componentNodes.get(swB.id)?.out);
      expect(gNodes?.out).toBe(compiled.componentNodes.get(led.id)?.in);

      const labelAnchor = getComponentLabelAnchor(movedGate, false);
      expect(labelAnchor.rotation).toBe(0);
      if (rot === 90 || rot === 270) {
        expect(labelAnchor.anchorX).toBe(0.0);
        expect(labelAnchor.anchorY).toBe(0.5);
      } else {
        expect(labelAnchor.anchorX).toBe(0.5);
        expect(labelAnchor.anchorY).toBe(1.0);
      }
    }
  });

  it('T3-P3-09: Hybrid Actuator x Optimistic Signal + SAB Release Safety — rotated io_button plunger under zoom + 256-slot SPSC saturation + blur coalesces to 0', async () => {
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

    const h = await createE2EWorkspaceHarness({ manualStepping: true, ringCapacity: 256 });
    const fake = createFakePixiApp();
    const coupled = mountCoupledRenderer(h, fake);
    try {
      await coupled.renderer.init(createMockHost());
      const btn = h.workspace.placeComponent('io_button', { x: 2, y: 2 }, { rotation: 180 });
      const led = h.workspace.placeComponent('io_led', { x: 8, y: 2 });
      expect(btn && led).toBeTruthy();
      if (!btn || !led) return;

      const btnOut = getComponentPinWorldPositions(btn)[0];
      const ledIn = getComponentPinWorldPositions(led)[0];
      expect(btnOut && ledIn).toBeTruthy();
      if (!btnOut || !ledIn) return;
      h.workspace.commitWireRoute([pt(btnOut.x, btnOut.y), pt(ledIn.x, ledIn.y)]);
      await h.workspace.waitForWorkerSync();

      coupled.renderer.setZoomPercent(150);
      const cam = coupled.renderer.getCamera();
      const zone = getInnerActuatorBounds(btn);
      expect(zone?.kind).toBe('circle');
      if (!zone || zone.kind !== 'circle') return;

      const screenPt = worldToScreen(zone.cx, zone.cy, cam);
      const pdListeners = [...(fake.canvasListeners.get('pointerdown') ?? [])];
      for (const fn of pdListeners) {
        fn({
          pointerId: 10,
          button: 0,
          clientX: screenPt.x,
          clientY: screenPt.y,
        } as unknown as Event);
      }

      expect(h.workspace.isButtonHeld(btn.id)).toBe(true);
      h.tickFrame(16);

      for (let i = 0; i < 256; i++) {
        h.simClient.pokeInput(asComponentId(9000 + i), 'switch', 1);
      }
      for (const fn of winListeners.get('blur') ?? []) {
        fn({} as Event);
      }
      h.dispatchWindowBlur();

      expect(h.workspace.isButtonHeld(btn.id)).toBe(false);
      h.workerTransport.stepScheduledSlice(16);
      h.simClient.flushPendingPokes();
      await runWorkerTicksAndPoll(h, 1);

      expect(h.workspace.getComponentPinStates(btn.id).out).toBe(0);
      expect(h.workspace.getLedVisualState(led).level).toBe(0);
      const sab = h.getActiveSab();
      expect(sab).not.toBeNull();
      if (sab !== null) {
        expect(new ArenaReader(sab).getRingStats().coalescedOverflowCount).toBeGreaterThanOrEqual(
          1,
        );
      }
    } finally {
      coupled.cleanup();
      h.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('T3-P3-10: Mode A2 IC Peek x Camera/Fit & Custom IC Visuals — nested peek stack, working pan/zoom/Fit, read-only block, Esc x2 restores root', async () => {
    const idAlloc = new ComponentIdAllocator();
    const nested = buildNestedSubcircuitChain(idAlloc);
    const outerTypeId = 'custom_ic_outer' as CustomComponentTypeId;
    const innerTypeId = 'custom_ic_inner' as CustomComponentTypeId;

    const h = await createE2EWorkspaceHarness({ initialProject: nested.project });
    const fake = createFakePixiApp();
    const coupled = mountCoupledRenderer(h, fake);
    try {
      await coupled.renderer.init(createMockHost());
      const customIcs = createCustomIcRegistry(h.workspace.activeProject.customIcs);
      const outerDesc = getComponentDescriptor(outerTypeId, customIcs);
      expect(outerDesc).toBeDefined();
      expect(outerDesc?.gridWidth).toBe(4);
      const inCount = outerDesc?.inputs.length ?? 0;
      const outCount = outerDesc?.outputs.length ?? 0;
      expect(outerDesc?.gridHeight).toBe(Math.max(2, Math.max(inCount, outCount) + 1));

      const clk = h.workspace.placeComponent(
        'io_clock',
        { x: 0, y: 12 },
        { params: { halfPeriodTicks: 1 } },
      );
      expect(clk).not.toBeNull();
      if (!clk) return;
      const rootGen = h.workspace.netlistGeneration;

      h.workspace.enterIcPeek(outerTypeId);
      expect(h.workspace.peekIcStack).toEqual([outerTypeId]);
      expect(coupled.fitCalls.length).toBeGreaterThanOrEqual(1);

      h.workspace.setZoomPercent(200);
      expect(h.workspace.preferences.zoomPercent).toBe(200);
      expect(coupled.renderer.getCamera().zoom).toBe(2.0);
      expect(h.dispatchKeydown({ key: 'f', targetTagName: 'BODY' }).handled).toBe(true);
      expect(h.workspace.preferences.zoomPercent).toBeLessThanOrEqual(150);

      h.workspace.enterIcPeek(innerTypeId);
      expect(h.workspace.peekIcStack).toEqual([outerTypeId, innerTypeId]);

      h.workspace.placeComponent('gate_and', { x: 20, y: 20 });
      h.workspace.commitWireRoute([pt(0, 0), pt(4, 0)]);
      expect(h.dispatchKeydown({ key: 'w', targetTagName: 'BODY' }).handled).toBe(false);
      expect(h.dispatchKeydown({ key: 'Delete', targetTagName: 'BODY' }).handled).toBe(false);
      expect(h.workspace.netlistGeneration).toBe(rootGen);

      await runWorkerTicksAndPoll(h, 2);
      expect(h.workspace.telemetry.tick).toBeGreaterThanOrEqual(2n);

      expect(h.dispatchKeydown({ key: 'Escape', targetTagName: 'BODY' }).handled).toBe(true);
      expect(h.workspace.peekIcStack).toEqual([outerTypeId]);
      expect(h.dispatchKeydown({ key: 'Escape', targetTagName: 'BODY' }).handled).toBe(true);
      expect(h.workspace.peekIcStack).toEqual([]);
      expect(h.workspace.activePeekIc).toBeNull();
    } finally {
      coupled.cleanup();
      h.dispose();
    }
  });

  it('T3-P3-11: Snap OFF vs Snap 1u x Rubber-Banding — continuous preview + landing outline commits Math.round integer grid & orthogonal 1u doglegs', async () => {
    const h = await createE2EWorkspaceHarness();
    const fake = createFakePixiApp();
    const coupled = mountCoupledRenderer(h, fake);
    try {
      await coupled.renderer.init(createMockHost());
      const sw = h.workspace.placeComponent('io_switch', { x: 2, y: 2 });
      const led = h.workspace.placeComponent('io_led', { x: 8, y: 2 });
      expect(sw && led).toBeTruthy();
      if (!sw || !led) return;
      h.workspace.commitWireRoute([pt(4, 3), pt(8, 3)]);

      h.workspace.toggleSnapToGrid();
      expect(h.workspace.preferences.snapToGrid).toBe(false);
      coupled.renderer.setZoomPercent(100);
      const cam = coupled.renderer.getCamera();

      const startScreen = worldToScreen(51, 51, cam);
      const endScreen = { x: startScreen.x + 58, y: startScreen.y + 34 };
      const fire = (type: string, ev: Record<string, unknown>): void => {
        for (const fn of fake.canvasListeners.get(type) ?? []) {
          fn(ev as unknown as Event);
        }
      };

      fire('pointerdown', {
        pointerId: 1,
        button: 0,
        clientX: startScreen.x,
        clientY: startScreen.y,
      });
      fire('pointermove', { pointerId: 1, button: 0, clientX: endScreen.x, clientY: endScreen.y });
      fire('pointerup', { pointerId: 1, button: 0, clientX: endScreen.x, clientY: endScreen.y });

      const movedSw = h.workspace.activeProject.schematic.components.find((c) => c.id === sw.id);
      expect(movedSw).toBeDefined();
      if (!movedSw) return;
      expect(movedSw.x).toBe(4);
      expect(movedSw.y).toBe(3);
      expect(Number.isInteger(movedSw.x)).toBe(true);
      expect(Number.isInteger(movedSw.y)).toBe(true);
      assertAllWiresOrthogonal(h.workspace.activeProject.schematic.wires);
      expect(h.workspace.activeProject.schematic.wires.length).toBe(3);

      h.workspace.toggleSnapToGrid();
      expect(h.workspace.preferences.snapToGrid).toBe(true);
      const s2 = worldToScreen(4 * UNIT_PX + 3, 3 * UNIT_PX + 3, cam);
      fire('pointerdown', { pointerId: 2, button: 0, clientX: s2.x, clientY: s2.y });
      fire('pointermove', { pointerId: 2, button: 0, clientX: s2.x - 48, clientY: s2.y - 24 });
      fire('pointerup', { pointerId: 2, button: 0, clientX: s2.x - 48, clientY: s2.y - 24 });

      const movedBack = h.workspace.activeProject.schematic.components.find((c) => c.id === sw.id);
      expect(movedBack).toBeDefined();
      if (!movedBack) return;
      expect(movedBack.x).toBe(2);
      expect(movedBack.y).toBe(2);
      assertAllWiresOrthogonal(h.workspace.activeProject.schematic.wires);
    } finally {
      coupled.cleanup();
      h.dispose();
    }
  });
});
