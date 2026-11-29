import { Container, type Graphics, type Text } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';
import {
  ComponentIdAllocator,
  type CustomComponentTypeId,
  type CustomIcRegistry,
  type GridPoint,
  type ProjectDocument,
  type SchematicDocument,
  asComponentId,
  asGridX,
  asGridY,
  buildManhattanPath,
  compileSchematic,
  createCustomIcRegistry,
  createEmptyProject,
  getComponentDescriptor,
  getComponentPinWorldPositions,
} from '../core';
import {
  EMPTY_FIT_CAMERA,
  FIT_MIN_ZOOM,
  FIT_PADDING,
  type PixiApplicationLike,
  PixiSchematicRenderer,
  RENDERER_ALPHAS,
  RENDERER_COLORS,
  RENDERER_LED_COLORS,
  type SchematicRendererCallbacks,
  SchematicScene,
  UNIT_PX,
  computeFitCamera,
  computeGridLod,
  createRendererAssets,
  destroyRendererAssets,
  getCameraLod,
  getComponentLabelAnchor,
  getInnerActuatorBounds,
  getViewportWorldBounds,
  marqueeSelect,
  rectsIntersect,
  screenToWorld,
  worldToScreen,
  zoomAtPoint,
} from '../renderer';
import { ArenaReader, SIM_STATUS_RUNNING } from '../worker';
import { buildLargeViewportGridCircuit } from './circuits';
import {
  type E2EWorkspaceHarness,
  assertAllWiresOrthogonal,
  createE2EWorkspaceHarness,
  runWorkerTicksAndPoll,
  snapshotSchematicTopology,
} from './harness';
import { MemoryStorage } from './mocks';

function pt(x: number, y: number): GridPoint {
  return { x: asGridX(x), y: asGridY(y) };
}

interface FakePixiBundle {
  readonly app: PixiApplicationLike;
  readonly stage: Container;
  readonly canvasListeners: Map<string, Set<EventListener>>;
}

function createFakePixiApp(width = 1280, height = 800): FakePixiBundle {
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

function createMockHost(width = 1280, height = 800): HTMLElement {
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
  readonly cleanup: () => void;
} {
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
    }
  };

  const unsub = h.workspace.subscribe(() => {
    syncFromWorkspace();
  });
  const unregFit = h.workspace.registerFitHandler(() => {
    renderer.fitToView();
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
    cleanup: () => {
      unsub();
      unregFit();
      unregFrame();
      renderer.destroy();
    },
  };
}

function wrapProject(schematic: SchematicDocument): ProjectDocument {
  const base = createEmptyProject('proj-p3-t4', 'Phase 3 Scenarios', '2026-01-01T00:00:00.000Z');
  return {
    ...base,
    schematic,
  };
}

describe('Phase 3 E2E Tier 4: Real-World Application Scenarios', () => {
  it('T4-P3-01: Interactive Schematic Authoring — Place, Rotate, Wire with waypoints + T-split, Rubber-Band, Live Signals, and Full Undo/Redo Stack', async () => {
    const h = await createE2EWorkspaceHarness({ manualStepping: true });
    const fake = createFakePixiApp(1200, 800);
    const coupled = mountCoupledRenderer(h, fake);
    try {
      await coupled.renderer.init(createMockHost(1200, 800));
      h.workspace.fitToView();
      expect(coupled.renderer.getCamera()).toEqual(EMPTY_FIT_CAMERA);

      const sw = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 2 },
        { label: 'IN_SW', params: { defaultState: 0 } },
      );
      const notGate = h.workspace.placeComponent(
        'gate_not',
        { x: 6, y: 2 },
        { rotation: 90, label: 'INV_90' },
      );
      const ledBlue = h.workspace.placeComponent(
        'io_led',
        { x: 14, y: 6 },
        { label: 'LED_BLUE', params: { color: 'blue' } },
      );
      const ledGreen = h.workspace.placeComponent(
        'io_led',
        { x: 14, y: 12 },
        { label: 'LED_GREEN', params: { color: 'green' } },
      );
      expect(sw && notGate && ledBlue && ledGreen).toBeTruthy();
      if (!sw || !notGate || !ledBlue || !ledGreen) return;

      const swOut = getComponentPinWorldPositions(sw).find((p) => p.name === 'out');
      const notIn = getComponentPinWorldPositions(notGate).find((p) => p.name === 'in');
      const notOut = getComponentPinWorldPositions(notGate).find((p) => p.name === 'out');
      const blueIn = getComponentPinWorldPositions(ledBlue).find((p) => p.name === 'in');
      const greenIn = getComponentPinWorldPositions(ledGreen).find((p) => p.name === 'in');
      expect(swOut && notIn && notOut && blueIn && greenIn).toBeTruthy();
      if (!swOut || !notIn || !notOut || !blueIn || !greenIn) return;

      // Multi-waypoint Manhattan route from sw.out -> not90.in (above gate)
      const path1 = buildManhattanPath(
        pt(swOut.x, swOut.y),
        pt(notIn.x, notIn.y),
        [pt(4, 3), pt(4, 0), pt(7, 0)],
        'horizontal-first',
      );
      h.workspace.commitWireRoute(path1);

      // Route not90.out -> ledBlue.in
      const path2 = buildManhattanPath(
        pt(notOut.x, notOut.y),
        pt(blueIn.x, blueIn.y),
        [pt(7, 7)],
        'vertical-first',
      );
      h.workspace.commitWireRoute(path2);

      // T-junction tap from (10, 7) on path2 down to ledGreen.in (14, 13)
      h.workspace.commitWireRoute([pt(10, 7), pt(10, 13), pt(14, 13)]);
      expect(h.workspace.lastValidJunctionPoints.some((j) => j.x === 10 && j.y === 7)).toBe(true);

      // Drag rotated gate_not by (dx = 3, dy = 2) with rubber-banding
      h.workspace.moveComponentsWithRubberBand([notGate.id], 3, 2);
      assertAllWiresOrthogonal(h.workspace.activeProject.schematic.wires);

      const movedNot = h.workspace.activeProject.schematic.components.find(
        (c) => c.id === notGate.id,
      );
      expect(movedNot).toBeDefined();
      if (!movedNot) return;
      expect(movedNot.x).toBe(9);
      expect(movedNot.y).toBe(4);
      const labelAnchor = getComponentLabelAnchor(movedNot, false);
      expect(labelAnchor.rotation).toBe(0);
      expect(labelAnchor.anchorX).toBe(0.0);
      expect(labelAnchor.anchorY).toBe(0.5);

      const finalTopology = snapshotSchematicTopology(h.workspace.activeProject.schematic);
      const finalBlueNode = h.workspace.lastValidComponentNodes.get(ledBlue.id)?.in;
      const finalGreenNode = h.workspace.lastValidComponentNodes.get(ledGreen.id)?.in;
      expect(finalBlueNode).toBeDefined();
      expect(finalGreenNode).toBe(finalBlueNode);

      // Toggle switch while paused & step 2 ticks -> INV_90 outputs 0, then toggle back -> outputs 1
      await runWorkerTicksAndPoll(h, 2);
      h.tickFrame(16);
      expect(h.workspace.getLedVisualState(ledBlue).level).toBe(1);
      expect(h.workspace.getLedVisualState(ledGreen).level).toBe(1);

      const worldContainer = fake.stage.children[1] as Container;
      const wireLayer = worldContainer.children[1] as Container;
      const componentLayer = worldContainer.children[3] as Container;
      const blueLedContainer = componentLayer.children.find(
        (c) => c.x === ledBlue.x * UNIT_PX && c.y === ledBlue.y * UNIT_PX,
      );
      const blueLedLens = blueLedContainer?.children[0]?.children[1];
      const blueLedHalo = blueLedContainer?.children[0]?.children[3];
      expect(blueLedLens?.tint).toBe(RENDERER_LED_COLORS.blue.lit);
      expect(blueLedHalo?.alpha).toBe(RENDERER_ALPHAS.ledHaloLit);

      const outWire = h.workspace.activeProject.schematic.wires.find(
        (w) => h.workspace.lastValidWireNodes.get(w.id) === finalBlueNode,
      );
      expect(outWire).toBeDefined();
      if (!outWire) return;
      const outWireContainer = wireLayer.children.find(
        (c) =>
          c.x === ((outWire.x1 + outWire.x2) * UNIT_PX) / 2 &&
          c.y === ((outWire.y1 + outWire.y2) * UNIT_PX) / 2,
      );
      expect(outWireContainer?.children[1]?.tint).toBe(RENDERER_COLORS.signalHigh);

      // Toggle switch high -> inverter output drops to 0
      h.workspace.toggleSwitch(sw.id);
      await h.workspace.setRunState(false);
      await runWorkerTicksAndPoll(h, 2);
      h.tickFrame(32);
      expect(h.workspace.getLedVisualState(ledBlue).level).toBe(0);
      expect(h.workspace.getLedVisualState(ledGreen).level).toBe(0);
      expect(blueLedLens?.tint).toBe(RENDERER_LED_COLORS.blue.unlit);
      expect(blueLedHalo?.alpha).toBe(RENDERER_ALPHAS.ledHaloUnlit);
      expect(outWireContainer?.children[1]?.tint).toBe(RENDERER_COLORS.signalLow);

      // Undo entire stack back to empty, then Redo all the way back
      let undoSteps = 0;
      while (h.workspace.canUndo) {
        expect(h.workspace.undo()).toBe(true);
        undoSteps += 1;
      }
      expect(undoSteps).toBe(8);
      expect(h.workspace.activeProject.schematic.components).toHaveLength(0);
      expect(h.workspace.activeProject.schematic.wires).toHaveLength(0);

      let redoSteps = 0;
      while (h.workspace.canRedo) {
        expect(h.workspace.redo()).toBe(true);
        redoSteps += 1;
      }
      expect(redoSteps).toBe(8);
      expect(snapshotSchematicTopology(h.workspace.activeProject.schematic)).toEqual(finalTopology);
      expect(h.workspace.lastValidComponentNodes.get(ledBlue.id)?.in).toBe(finalBlueNode);
    } finally {
      coupled.cleanup();
      h.dispose();
    }
  });

  it('T4-P3-02: Live Running Hot-Reload — Marquee + Ctrl/Cmd+D Duplicate Clock Cluster Without Wire Cloning (R4) + Contention Recovery via Undo', async () => {
    const h = await createE2EWorkspaceHarness({ manualStepping: true });
    const fake = createFakePixiApp();
    const coupled = mountCoupledRenderer(h, fake);
    try {
      await coupled.renderer.init(createMockHost());
      const clk = h.workspace.placeComponent(
        'io_clock',
        { x: 0, y: 0 },
        { label: 'CLK_1', params: { halfPeriodTicks: 2 } },
      );
      const inv = h.workspace.placeComponent('gate_not', { x: 6, y: 0 }, { label: 'INV_1' });
      const led = h.workspace.placeComponent(
        'io_led',
        { x: 12, y: 0 },
        { label: 'LED_1', params: { color: 'green' } },
      );
      expect(clk && inv && led).toBeTruthy();
      if (!clk || !inv || !led) return;

      h.workspace.commitWireRoute([pt(2, 1), pt(6, 1)]);
      h.workspace.commitWireRoute([pt(8, 1), pt(12, 1)]);
      await h.workspace.waitForWorkerSync();

      await h.workspace.setTargetHz(60);
      await h.workspace.setRunState(true);
      expect(h.workspace.simStatus).toBe(SIM_STATUS_RUNNING);
      h.workerTransport.stepScheduledSlice(50);
      h.tickFrame(16);

      // Marquee select the entire cluster and Ctrl+D duplicate without cloning wires (R4)
      const selection = marqueeSelect(
        { minX: -10, minY: -10, maxX: 16 * UNIT_PX, maxY: 4 * UNIT_PX },
        h.workspace.activeProject.schematic,
      );
      expect(selection.componentIds).toHaveLength(3);
      expect(selection.wireIds).toHaveLength(2);
      h.workspace.selectComponents(selection.componentIds, selection.wireIds);

      const dupRes = h.dispatchKeydown({ key: 'd', ctrlKey: true, targetTagName: 'BODY' });
      expect(dupRes.handled).toBe(true);
      await h.workspace.waitForWorkerSync();

      expect(h.workspace.activeProject.schematic.components).toHaveLength(6);
      expect(h.workspace.activeProject.schematic.wires).toHaveLength(2);
      expect(h.workspace.selectedWireIds).toEqual([]);
      const clonedLed = h.workspace.activeProject.schematic.components.find(
        (c) => c.typeId === 'io_led' && c.id !== led.id,
      );
      const clonedInv = h.workspace.activeProject.schematic.components.find(
        (c) => c.typeId === 'gate_not' && c.id !== inv.id,
      );
      expect(clonedLed && clonedInv).toBeTruthy();
      if (!clonedLed || !clonedInv) return;
      expect(h.workspace.getComponentPinNodes(clonedLed.id)?.in).not.toBe(
        h.workspace.getComponentPinNodes(clonedInv.id)?.out,
      );

      // Original circuit keeps ticking live while cloned cluster stays unconnected
      const tickBefore = h.workspace.telemetry.tick;
      h.workerTransport.stepScheduledSlice(100);
      h.tickFrame(32);
      expect(h.workspace.telemetry.tick).toBeGreaterThan(tickBefore);
      expect(h.workspace.simStatus).toBe(SIM_STATUS_RUNNING);
      expect(h.workspace.lastValidWireNodes.size).toBe(2);

      // Short an extra io_switch output onto LED_1's driven net -> contention blocks upload while worker keeps running
      const validGenBeforeContention = h.simClient.readTelemetry().appliedNetlistGen;
      const badSw = h.workspace.placeComponent('io_switch', { x: 6, y: 6 }, { label: 'SHORT_SW' });
      expect(badSw).not.toBeNull();
      if (!badSw) return;
      await h.workspace.waitForWorkerSync();
      const validGenWithSw = h.simClient.readTelemetry().appliedNetlistGen;
      expect(validGenWithSw).toBeGreaterThanOrEqual(validGenBeforeContention);

      h.workspace.commitWireRoute([pt(8, 7), pt(10, 7), pt(10, 1)]);
      expect(h.workspace.hasCompileErrors).toBe(true);
      const diag = h.workspace.compileDiagnostics.find((d) => d.code === 'MULTI_DRIVER_CONTENTION');
      expect(diag).toBeDefined();
      expect((diag?.conflictedWireIds ?? []).length).toBeGreaterThan(0);

      await h.workspace.waitForWorkerSync();
      expect(h.simClient.readTelemetry().appliedNetlistGen).toBe(validGenWithSw);
      expect(h.workspace.simStatus).toBe(SIM_STATUS_RUNNING);

      // Ctrl+Z Undo clears contention and resumes live netlist upload
      expect(h.dispatchKeydown({ key: 'z', ctrlKey: true, targetTagName: 'BODY' }).handled).toBe(
        true,
      );
      await h.workspace.waitForWorkerSync();
      expect(h.workspace.hasCompileErrors).toBe(false);
      expect(h.simClient.readTelemetry().appliedNetlistGen).toBe(h.workspace.netlistGeneration);
    } finally {
      coupled.cleanup();
      h.dispose();
    }
  });

  it('T4-P3-03: Hybrid Actuation & Release Safety Under SAB Backpressure + 2x Arena Growth (>64 nodes)', async () => {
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

    const h = await createE2EWorkspaceHarness({
      manualStepping: true,
      ringCapacity: 256,
      initialMaxNodes: 64,
    });
    const fake = createFakePixiApp();
    const coupled = mountCoupledRenderer(h, fake);
    try {
      await coupled.renderer.init(createMockHost());

      const btn = h.workspace.placeComponent(
        'io_button',
        { x: 0, y: 0 },
        { rotation: 180, label: 'BTN_180' },
      );
      const btnLed = h.workspace.placeComponent('io_led', { x: 6, y: 0 }, { label: 'BTN_LED' });
      const sw = h.workspace.placeComponent('io_switch', { x: 0, y: 4 }, { label: 'OPT_SW' });
      const swLed = h.workspace.placeComponent('io_led', { x: 6, y: 4 }, { label: 'SW_LED' });
      expect(btn && btnLed && sw && swLed).toBeTruthy();
      if (!btn || !btnLed || !sw || !swLed) return;

      const btnOut = getComponentPinWorldPositions(btn)[0];
      const btnLedIn = getComponentPinWorldPositions(btnLed)[0];
      const swOut = getComponentPinWorldPositions(sw)[0];
      const swLedIn = getComponentPinWorldPositions(swLed)[0];
      expect(btnOut && btnLedIn && swOut && swLedIn).toBeTruthy();
      if (!btnOut || !btnLedIn || !swOut || !swLedIn) return;

      h.workspace.commitWireRoute([pt(btnOut.x, btnOut.y), pt(btnLedIn.x, btnLedIn.y)]);
      h.workspace.commitWireRoute([pt(swOut.x, swOut.y), pt(swLedIn.x, swLedIn.y)]);

      // Add 36 gate_nots (72 pins -> > 64 nodes) to force 2x SAB arena growth cutover
      for (let i = 0; i < 36; i++) {
        h.workspace.placeComponent('gate_not', { x: (i % 12) * 4, y: 10 + Math.floor(i / 12) * 4 });
      }
      await h.workspace.waitForWorkerSync();
      const sabGrown = h.getActiveSab();
      expect(sabGrown).not.toBeNull();
      if (sabGrown === null) return;
      expect(new ArenaReader(sabGrown).getMaxNodes()).toBeGreaterThanOrEqual(128);
      expect(h.workspace.telemetry.activeNodeCount).toBeGreaterThan(64);

      // Hold io_button inner plunger via pointerdown
      const cam = coupled.renderer.getCamera();
      const btnZone = getInnerActuatorBounds(btn);
      expect(btnZone?.kind).toBe('circle');
      if (!btnZone || btnZone.kind !== 'circle') return;
      const btnScreen = worldToScreen(btnZone.cx, btnZone.cy, cam);

      const fire = (type: string, ev: Record<string, unknown>): void => {
        for (const fn of fake.canvasListeners.get(type) ?? []) {
          fn(ev as unknown as Event);
        }
      };
      fire('pointerdown', {
        pointerId: 1,
        button: 0,
        clientX: btnScreen.x,
        clientY: btnScreen.y,
      });
      expect(h.workspace.isButtonHeld(btn.id)).toBe(true);

      // Toggle switch optimistically while manualStepping keeps worker un-drained
      h.workspace.toggleSwitch(sw.id);
      expect(h.workspace.getPendingSwitchLevel(sw.id)).toBe(1);

      // Saturate all 256 SPSC ring slots, hot-reload netlist (preserveState), and fire window.blur
      for (let i = 0; i < 256; i++) {
        h.simClient.pokeInput(asComponentId(8000 + i), 'switch', 1);
      }
      h.workspace.placeComponent('gate_not', { x: 52, y: 10 });
      await h.workspace.waitForWorkerSync();
      for (const fn of winListeners.get('blur') ?? []) {
        fn({} as Event);
      }
      h.dispatchWindowBlur();

      expect(h.workspace.isButtonHeld(btn.id)).toBe(false);

      // Drain worker slice -> flush pending pokes -> step tick -> verify overflow recorded, button=0, switch=1 reconciled
      h.workerTransport.stepScheduledSlice(16);
      h.simClient.flushPendingPokes();
      await runWorkerTicksAndPoll(h, 2);
      h.tickFrame(32);

      const sabAfter = h.getActiveSab();
      expect(sabAfter).not.toBeNull();
      if (sabAfter !== null) {
        expect(new ArenaReader(sabAfter).getRingStats().coalescedOverflowCount).toBeGreaterThan(0);
      }
      expect(h.workspace.getComponentPinStates(btn.id).out).toBe(0);
      expect(h.workspace.getLedVisualState(btnLed).level).toBe(0);
      expect(h.workspace.getPendingSwitchLevel(sw.id)).toBeUndefined();
      expect(h.workspace.getLedVisualState(swLed).level).toBe(1);

      // Outer frame drag moves rotated io_button with rubber-banding without actuating it
      const frameScreen = worldToScreen(btn.x * UNIT_PX + 2, btn.y * UNIT_PX + 2, cam);
      fire('pointerdown', {
        pointerId: 2,
        button: 0,
        clientX: frameScreen.x,
        clientY: frameScreen.y,
      });
      expect(h.workspace.isButtonHeld(btn.id)).toBe(false);
      fire('pointermove', {
        pointerId: 2,
        button: 0,
        clientX: frameScreen.x + 2 * UNIT_PX,
        clientY: frameScreen.y + 1 * UNIT_PX,
      });
      fire('pointerup', {
        pointerId: 2,
        button: 0,
        clientX: frameScreen.x + 2 * UNIT_PX,
        clientY: frameScreen.y + 1 * UNIT_PX,
      });
      const movedBtn = h.workspace.activeProject.schematic.components.find((c) => c.id === btn.id);
      expect(movedBtn?.x).toBe(2);
      expect(movedBtn?.y).toBe(1);
      assertAllWiresOrthogonal(h.workspace.activeProject.schematic.wires);
    } finally {
      coupled.cleanup();
      h.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('T4-P3-04: Custom IC Packaging, Port Warning, Nested Read-Only Peek & Bundle Round-Trip', async () => {
    const h1 = await createE2EWorkspaceHarness();
    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);
    try {
      // 1. Place blank port_input -> verify #f59e0b warning border & "! Needs label" pill
      const portA = h1.workspace.placeComponent('port_input', { x: 0, y: 2 }, { label: '' });
      const portB = h1.workspace.placeComponent('port_input', { x: 0, y: 6 }, { label: 'B' });
      const xorGate = h1.workspace.placeComponent('gate_xor', { x: 6, y: 2 });
      const andGate = h1.workspace.placeComponent('gate_and', { x: 6, y: 8 });
      const portSum = h1.workspace.placeComponent('port_output', { x: 14, y: 2 }, { label: 'SUM' });
      const portCout = h1.workspace.placeComponent(
        'port_output',
        { x: 14, y: 8 },
        { label: 'COUT' },
      );
      expect(portA && portB && xorGate && andGate && portSum && portCout).toBeTruthy();
      if (!portA || !portB || !xorGate || !andGate || !portSum || !portCout) return;

      scene.syncState({
        components: h1.workspace.activeProject.schematic.components,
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
      expect(scene.componentLayer.children[0]?.children[0]?.children[1]?.tint).toBe(
        RENDERER_COLORS.warningBright,
      );
      const blankLabels = scene.labelLayer.children[0]?.children ?? [];
      expect(blankLabels.some((ch) => 'text' in ch && (ch as Text).text === '! Needs label')).toBe(
        true,
      );

      // Label portA = 'A' -> amber warning clears
      h1.workspace.updateComponentProps(portA.id, { label: 'A' });
      scene.syncState({
        components: h1.workspace.activeProject.schematic.components,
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
      expect(scene.componentLayer.children[0]?.children[0]?.children[1]?.tint).toBe(
        RENDERER_COLORS.symbolStroke,
      );

      // Wire Half-Adder using authoritative pin world positions
      const pAOut = getComponentPinWorldPositions(portA)[0];
      const pBOut = getComponentPinWorldPositions(portB)[0];
      const xorPins = getComponentPinWorldPositions(xorGate);
      const xorA = xorPins.find((p) => p.name === 'a');
      const xorB = xorPins.find((p) => p.name === 'b');
      const xorOut = xorPins.find((p) => p.name === 'out');
      const andPins = getComponentPinWorldPositions(andGate);
      const andA = andPins.find((p) => p.name === 'a');
      const andB = andPins.find((p) => p.name === 'b');
      const andOut = andPins.find((p) => p.name === 'out');
      const sumIn = getComponentPinWorldPositions(portSum)[0];
      const coutIn = getComponentPinWorldPositions(portCout)[0];
      expect(
        pAOut && pBOut && xorA && xorB && xorOut && andA && andB && andOut && sumIn && coutIn,
      ).toBeTruthy();
      if (
        !pAOut ||
        !pBOut ||
        !xorA ||
        !xorB ||
        !xorOut ||
        !andA ||
        !andB ||
        !andOut ||
        !sumIn ||
        !coutIn
      ) {
        return;
      }

      h1.workspace.commitWireRoute(
        buildManhattanPath(
          pt(pAOut.x, pAOut.y),
          pt(xorA.x, xorA.y),
          [pt(4, pAOut.y)],
          'horizontal-first',
        ),
      );
      h1.workspace.commitWireRoute(
        buildManhattanPath(pt(4, pAOut.y), pt(andA.x, andA.y), [pt(4, andA.y)], 'vertical-first'),
      );
      h1.workspace.commitWireRoute(
        buildManhattanPath(
          pt(pBOut.x, pBOut.y),
          pt(xorB.x, xorB.y),
          [pt(5, pBOut.y)],
          'horizontal-first',
        ),
      );
      h1.workspace.commitWireRoute(
        buildManhattanPath(pt(5, pBOut.y), pt(andB.x, andB.y), [pt(5, andB.y)], 'vertical-first'),
      );
      h1.workspace.commitWireRoute(
        buildManhattanPath(pt(xorOut.x, xorOut.y), pt(sumIn.x, sumIn.y), [], 'horizontal-first'),
      );
      h1.workspace.commitWireRoute(
        buildManhattanPath(pt(andOut.x, andOut.y), pt(coutIn.x, coutIn.y), [], 'horizontal-first'),
      );

      // Package into custom_halfadder (4x3u)
      h1.workspace.openPackageIcModal();
      h1.workspace.setPackageIcName('HalfAdder');
      expect(h1.workspace.confirmPackageIc()).toBe(true);
      const haTypeId = 'custom_halfadder' as CustomComponentTypeId;
      const haReg = createCustomIcRegistry(h1.workspace.activeProject.customIcs);
      expect(getComponentDescriptor(haTypeId, haReg)).toMatchObject({
        gridWidth: 4,
        gridHeight: 3,
      });

      // Clear root schematic (both components & all wires) and compose a 2-level nested wrapper IC 'TopHalfAdder'
      h1.workspace.selectComponents(
        h1.workspace.activeProject.schematic.components.map((c) => c.id),
        h1.workspace.activeProject.schematic.wires.map((w) => w.id),
      );
      h1.workspace.deleteSelected();
      const pX = h1.workspace.placeComponent('port_input', { x: 0, y: 2 }, { label: 'X' });
      const pY = h1.workspace.placeComponent('port_input', { x: 0, y: 6 }, { label: 'Y' });
      const uHa = h1.workspace.placeComponent(haTypeId, { x: 6, y: 2 }, { label: 'U_HA' });
      const pS = h1.workspace.placeComponent('port_output', { x: 14, y: 2 }, { label: 'S' });
      const pC = h1.workspace.placeComponent('port_output', { x: 14, y: 6 }, { label: 'C' });
      expect(pX && pY && uHa && pS && pC).toBeTruthy();
      if (!pX || !pY || !uHa || !pS || !pC) return;

      const uHaPins = getComponentPinWorldPositions(uHa, haReg);
      const haInA = uHaPins.find((p) => p.name === 'A');
      const haInB = uHaPins.find((p) => p.name === 'B');
      const haOutS = uHaPins.find((p) => p.name === 'SUM');
      const haOutC = uHaPins.find((p) => p.name === 'COUT');
      expect(haInA && haInB && haOutS && haOutC).toBeTruthy();
      if (!haInA || !haInB || !haOutS || !haOutC) return;

      h1.workspace.commitWireRoute([pt(2, 3), pt(haInA.x, haInA.y)]);
      h1.workspace.commitWireRoute([pt(2, 7), pt(4, 7), pt(4, haInB.y), pt(haInB.x, haInB.y)]);
      h1.workspace.commitWireRoute([pt(haOutS.x, haOutS.y), pt(14, 3)]);
      h1.workspace.commitWireRoute([
        pt(haOutC.x, haOutC.y),
        pt(12, haOutC.y),
        pt(12, 7),
        pt(14, 7),
      ]);

      h1.workspace.openPackageIcModal();
      h1.workspace.setPackageIcName('TopHalfAdder');
      expect(h1.workspace.confirmPackageIc()).toBe(true);
      const topTypeId = 'custom_tophalfadder' as CustomComponentTypeId;

      // Clear root schematic (both components & all wires) and instantiate TopHalfAdder with switches and LEDs
      h1.workspace.selectComponents(
        h1.workspace.activeProject.schematic.components.map((c) => c.id),
        h1.workspace.activeProject.schematic.wires.map((w) => w.id),
      );
      h1.workspace.deleteSelected();
      const topReg = createCustomIcRegistry(h1.workspace.activeProject.customIcs);
      const swX = h1.workspace.placeComponent('io_switch', { x: 0, y: 2 }, { label: 'SW_X' });
      const swY = h1.workspace.placeComponent('io_switch', { x: 0, y: 6 }, { label: 'SW_Y' });
      const uTop = h1.workspace.placeComponent(topTypeId, { x: 6, y: 2 }, { label: 'U_TOP' });
      const ledS = h1.workspace.placeComponent('io_led', { x: 14, y: 2 }, { label: 'LED_S' });
      const ledC = h1.workspace.placeComponent('io_led', { x: 14, y: 6 }, { label: 'LED_C' });
      expect(swX && swY && uTop && ledS && ledC).toBeTruthy();
      if (!swX || !swY || !uTop || !ledS || !ledC) return;

      const uTopPins = getComponentPinWorldPositions(uTop, topReg);
      const tInX = uTopPins.find((p) => p.name === 'X');
      const tInY = uTopPins.find((p) => p.name === 'Y');
      const tOutS = uTopPins.find((p) => p.name === 'S');
      const tOutC = uTopPins.find((p) => p.name === 'C');
      expect(tInX && tInY && tOutS && tOutC).toBeTruthy();
      if (!tInX || !tInY || !tOutS || !tOutC) return;

      h1.workspace.commitWireRoute([pt(2, 3), pt(tInX.x, tInX.y)]);
      h1.workspace.commitWireRoute([pt(2, 7), pt(4, 7), pt(4, tInY.y), pt(tInY.x, tInY.y)]);
      h1.workspace.commitWireRoute([pt(tOutS.x, tOutS.y), pt(14, 3)]);
      h1.workspace.commitWireRoute([pt(tOutC.x, tOutC.y), pt(12, tOutC.y), pt(12, 7), pt(14, 7)]);

      // Nested Mode A2 peek: TopHalfAdder -> HalfAdder, mutations blocked, Esc pops
      h1.workspace.enterIcPeek(topTypeId);
      h1.workspace.enterIcPeek(haTypeId);
      expect(h1.workspace.peekIcStack).toEqual([topTypeId, haTypeId]);
      expect(h1.dispatchKeydown({ key: 'w', targetTagName: 'BODY' }).handled).toBe(false);
      expect(h1.dispatchKeydown({ key: 'f', targetTagName: 'BODY' }).handled).toBe(true);
      expect(h1.dispatchKeydown({ key: 'Escape', targetTagName: 'BODY' }).handled).toBe(true);
      expect(h1.workspace.peekIcStack).toEqual([topTypeId]);
      expect(h1.dispatchKeydown({ key: 'Escape', targetTagName: 'BODY' }).handled).toBe(true);
      expect(h1.workspace.peekIcStack).toEqual([]);

      const expectedWireNodes = new Map(h1.workspace.lastValidWireNodes);
      const expectedJunctions = [...h1.workspace.lastValidJunctionPoints];
      const bundle = await h1.workspace.exportProjectBundle();
      expect(bundle).not.toBeNull();
      if (!bundle) return;

      // Fresh workspace imports exported bundle and verifies wireNodes, junctions & Half-Adder truth table
      const h2 = await createE2EWorkspaceHarness();
      try {
        await h2.workspace.requestImportBundle(bundle.jsonText);
        await h2.workspace.waitForWorkerSync();
        expect(h2.workspace.hasCompileErrors).toBe(false);
        expect(h2.workspace.lastValidWireNodes).toEqual(expectedWireNodes);
        expect(h2.workspace.lastValidJunctionPoints).toEqual(expectedJunctions);

        const sw2X = h2.workspace.activeProject.schematic.components.find(
          (c) => c.label === 'SW_X',
        );
        const sw2Y = h2.workspace.activeProject.schematic.components.find(
          (c) => c.label === 'SW_Y',
        );
        const led2S = h2.workspace.activeProject.schematic.components.find(
          (c) => c.label === 'LED_S',
        );
        const led2C = h2.workspace.activeProject.schematic.components.find(
          (c) => c.label === 'LED_C',
        );
        expect(sw2X && sw2Y && led2S && led2C).toBeTruthy();
        if (!sw2X || !sw2Y || !led2S || !led2C) return;

        // (0, 0) -> (0, 0)
        await runWorkerTicksAndPoll(h2, 3);
        expect(h2.workspace.getLedVisualState(led2S).level).toBe(0);
        expect(h2.workspace.getLedVisualState(led2C).level).toBe(0);

        // (1, 0) -> (1, 0)
        h2.workspace.toggleSwitch(sw2X.id);
        await runWorkerTicksAndPoll(h2, 4);
        expect(h2.workspace.getLedVisualState(led2S).level).toBe(1);
        expect(h2.workspace.getLedVisualState(led2C).level).toBe(0);

        // (1, 1) -> (0, 1)
        h2.workspace.toggleSwitch(sw2Y.id);
        await runWorkerTicksAndPoll(h2, 4);
        expect(h2.workspace.getLedVisualState(led2S).level).toBe(0);
        expect(h2.workspace.getLedVisualState(led2C).level).toBe(1);

        // (0, 1) -> (1, 0)
        h2.workspace.toggleSwitch(sw2X.id);
        await runWorkerTicksAndPoll(h2, 4);
        expect(h2.workspace.getLedVisualState(led2S).level).toBe(1);
        expect(h2.workspace.getLedVisualState(led2C).level).toBe(0);
      } finally {
        h2.dispose();
      }
    } finally {
      scene.destroy();
      destroyRendererAssets(assets);
      h1.dispose();
    }
  });

  it('T4-P3-05: Large Schematic (400 components) Viewport Culling, Zoom LOD Sweep & Preferences Persistence (pan ephemeral)', async () => {
    const sharedStorage = new MemoryStorage();
    const idAlloc = new ComponentIdAllocator();
    const large = buildLargeViewportGridCircuit(idAlloc, 20, 20);
    expect(large.schematic.components).toHaveLength(400);

    const h1 = await createE2EWorkspaceHarness({
      sharedStorage,
      initialProject: wrapProject(large.schematic),
    });
    const fake = createFakePixiApp(1280, 800);
    const coupled = mountCoupledRenderer(h1, fake);
    try {
      await coupled.renderer.init(createMockHost(1280, 800));
      h1.workspace.fitToView();

      const fitCam = computeFitCamera(h1.workspace.activeProject.schematic, {
        width: 1280,
        height: 800,
      });
      expect(fitCam.zoom).toBeGreaterThanOrEqual(FIT_MIN_ZOOM);
      expect(fitCam.zoom).toBeLessThanOrEqual(1.5);
      // Top-left component at (0,0) maps within padded viewport
      const topLeftScreen = worldToScreen(0, 0, fitCam);
      expect(topLeftScreen.x).toBeGreaterThanOrEqual(FIT_PADDING.left - 1);
      expect(topLeftScreen.y).toBeGreaterThanOrEqual(FIT_PADDING.top - 1);

      // Sweep zoom across 0.01 -> 0.04 -> 0.20 -> 0.25 -> 0.35 -> 0.45 -> 0.50 -> 0.75 -> 4.0 keeping cursor anchor invariant
      const anchor = { x: 640, y: 400 };
      let cam = fitCam;
      const zoomSteps = [0.01, 0.04, 0.2, 0.25, 0.35, 0.45, 0.5, 0.75, 4.0] as const;
      for (const targetZoom of zoomSteps) {
        const beforeWorld = screenToWorld(anchor.x, anchor.y, cam);
        cam = zoomAtPoint(cam, targetZoom, anchor.x, anchor.y);
        const afterWorld = screenToWorld(anchor.x, anchor.y, cam);
        expect(afterWorld.x).toBeCloseTo(beforeWorld.x, 6);
        expect(afterWorld.y).toBeCloseTo(beforeWorld.y, 6);

        const lod = getCameraLod(targetZoom);
        expect(lod.showPrimaryLabels).toBe(targetZoom >= 0.35);
        expect(lod.showPinDots).toBe(targetZoom >= 0.45);
        expect(lod.showMicroLabels).toBe(targetZoom >= 0.5);
        expect(lod.showMinorGridDots).toBe(targetZoom > 0.5);

        const gridLod = computeGridLod(targetZoom, true);
        expect(gridLod.majorGridStepUnits).toBe(
          targetZoom >= 0.2 ? 5 : targetZoom >= 0.04 ? 25 : 125,
        );
      }

      // Exercise off-screen frustum culling on a zoomed-in top-left viewport
      const stage = new Container();
      const assets = createRendererAssets();
      const scene = new SchematicScene(stage, assets);
      try {
        const compiled = compileSchematic(large.schematic, { netlistGeneration: 1 });
        expect(compiled.ok).toBe(true);
        if (!compiled.ok) return;

        scene.syncState({
          components: large.schematic.components,
          wires: large.schematic.wires,
          customIcs: createCustomIcRegistry(),
          selectedComponentIds: [],
          selectedWireIds: [],
          compileDiagnostics: [],
          componentNodes: compiled.componentNodes,
          wireNodes: compiled.wireNodes,
          junctionPoints: compiled.junctionPoints,
          gridVisible: true,
        });

        const zoomCam = { panX: 0, panY: 0, zoom: 1.5 };
        scene.setCamera(zoomCam, { width: 1280, height: 800 });
        const bounds = getViewportWorldBounds(zoomCam, { width: 1280, height: 800 });

        const states = new Uint8Array(compiled.netlist.nodeCount);
        states.fill(1);
        scene.updateLiveSignals(states, compiled.netlist.nodeCount, new Set(), () => undefined);

        const firstWire = large.schematic.wires[0];
        const lastWire = large.schematic.wires[large.schematic.wires.length - 1];
        expect(firstWire && lastWire).toBeTruthy();
        if (!firstWire || !lastWire) return;

        const firstVisible = rectsIntersect(bounds, {
          minX: firstWire.x1 * UNIT_PX,
          minY: firstWire.y1 * UNIT_PX,
          maxX: firstWire.x2 * UNIT_PX,
          maxY: firstWire.y2 * UNIT_PX,
        });
        const lastVisible = rectsIntersect(bounds, {
          minX: lastWire.x1 * UNIT_PX,
          minY: lastWire.y1 * UNIT_PX,
          maxX: lastWire.x2 * UNIT_PX,
          maxY: lastWire.y2 * UNIT_PX,
        });
        expect(firstVisible).toBe(true);
        expect(lastVisible).toBe(false);

        const firstCore = scene.wireLayer.children[0]?.children[1] as Graphics | undefined;
        const lastCore = scene.wireLayer.children[large.schematic.wires.length - 1]?.children[1] as
          | Graphics
          | undefined;
        expect(firstCore?.tint).toBe(RENDERER_COLORS.signalHigh);
        expect(lastCore?.tint).toBe(RENDERER_COLORS.signalLow);
      } finally {
        scene.destroy();
        destroyRendererAssets(assets);
      }

      // Persist zoomPercent, gridVisible, snapToGrid to localStorage and verify reload
      h1.workspace.setZoomPercent(175);
      h1.workspace.toggleGridVisible();
      h1.workspace.toggleSnapToGrid();
      expect(h1.workspace.preferences).toMatchObject({
        zoomPercent: 175,
        gridVisible: false,
        snapToGrid: false,
      });
    } finally {
      coupled.cleanup();
      h1.dispose();
    }

    const h2 = await createE2EWorkspaceHarness({ sharedStorage });
    const fake2 = createFakePixiApp(1280, 800);
    const coupled2 = mountCoupledRenderer(h2, fake2);
    try {
      await coupled2.renderer.init(createMockHost(1280, 800));
      expect(h2.workspace.preferences).toMatchObject({
        zoomPercent: 175,
        gridVisible: false,
        snapToGrid: false,
      });
      // Camera panX/panY are ephemeral (starts at EMPTY_FIT_CAMERA, adjusted only by saved zoomPercent around default viewport center)
      const expectedFreshCam = zoomAtPoint(EMPTY_FIT_CAMERA, 1.75, 400, 300);
      expect(coupled2.renderer.getCamera().panX).toBeCloseTo(expectedFreshCam.panX, 6);
      expect(coupled2.renderer.getCamera().panY).toBeCloseTo(expectedFreshCam.panY, 6);
    } finally {
      coupled2.cleanup();
      h2.dispose();
    }
  });
});
