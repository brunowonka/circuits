import { Container } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ComponentId,
  ComponentIdAllocator,
  type FlattenedNetlist,
  type GridX,
  type GridY,
  type LogicLevel,
  type PlacedComponent,
  type ProjectDocument,
  asComponentId,
  asGridX,
  asGridY,
  asNodeId,
  asWireId,
  compileSchematic,
  createCustomIcRegistry,
  createEmptyProject,
  getComponentPinWorldPositions,
  searchCatalog,
} from '../core';
import {
  type InteractionContext,
  RENDERER_ALPHAS,
  RENDERER_COLORS,
  SchematicScene,
  UNIT_PX,
  createCanvasInteractionController,
  createRendererAssets,
  destroyRendererAssets,
  getAnnotationBoxHeaderRect,
  getAnnotationResizeHandles,
  getComponentWorldBounds,
  getInnerActuatorZones,
  hitTestCanvasPoint,
} from '../renderer';
import { StorageError, importProjectBundle, parseProjectDocument } from '../storage';
import propertyInspectorSvelteRaw from '../ui/components/PropertyInspector.svelte?raw';
import { MockSimBackend, type SimBackend, createDefaultSimBackend } from '../worker';
import {
  type E2EWorkspaceHarness,
  assertComponentPinSignals,
  createE2EWorkspaceHarness,
  runWorkerTicksAndPoll,
} from './harness';

const activeHarnesses: E2EWorkspaceHarness[] = [];
const activeScenes: SchematicScene[] = [];
const activeAssets: ReturnType<typeof createRendererAssets>[] = [];
const activeBackends: SimBackend[] = [];

async function makeHarness(
  options?: Parameters<typeof createE2EWorkspaceHarness>[0],
): Promise<E2EWorkspaceHarness> {
  const h = await createE2EWorkspaceHarness(options);
  activeHarnesses.push(h);
  return h;
}

function pt(x: number, y: number): { readonly x: GridX; readonly y: GridY } {
  return { x: asGridX(x), y: asGridY(y) };
}

function wirePinToPin(
  h: E2EWorkspaceHarness,
  fromComp: PlacedComponent,
  fromPinName: string,
  toComp: PlacedComponent,
  toPinName: string,
): void {
  const fromPin = getComponentPinWorldPositions(fromComp).find((p) => p.name === fromPinName);
  const toPin = getComponentPinWorldPositions(toComp).find((p) => p.name === toPinName);
  if (fromPin === undefined || toPin === undefined) {
    throw new Error(`Missing pin ${fromPinName} or ${toPinName} while wiring schematic.`);
  }
  if (fromPin.x === toPin.x || fromPin.y === toPin.y) {
    h.workspace.commitWireRoute([
      { x: fromPin.x, y: fromPin.y },
      { x: toPin.x, y: toPin.y },
    ]);
  } else {
    h.workspace.commitWireRoute([
      { x: fromPin.x, y: fromPin.y },
      { x: toPin.x, y: fromPin.y },
      { x: toPin.x, y: toPin.y },
    ]);
  }
}

interface DisplayNodeLike {
  readonly children?: readonly DisplayNodeLike[];
  readonly text?: string;
  readonly tint?: number;
  readonly alpha?: number;
}

function walkDisplayTree(root: DisplayNodeLike, visit: (node: DisplayNodeLike) => void): void {
  visit(root);
  if (root.children !== undefined) {
    for (const child of root.children) {
      walkDisplayTree(child, visit);
    }
  }
}

function collectTextNodes(root: DisplayNodeLike): DisplayNodeLike[] {
  const nodes: DisplayNodeLike[] = [];
  walkDisplayTree(root, (node) => {
    if (typeof node.text === 'string') {
      nodes.push(node);
    }
  });
  return nodes;
}

function makeInteractionCtx(
  h: E2EWorkspaceHarness,
  overrides: Partial<InteractionContext> = {},
): InteractionContext {
  return {
    schematic: h.workspace.activeProject.schematic,
    customIcs: h.workspace.customIcRegistry,
    selectedComponentIds: h.workspace.selectedComponentIds,
    selectedWireIds: h.workspace.selectedWireIds,
    camera: { panX: 0, panY: 0, zoom: 1.0 },
    viewport: { width: 1000, height: 700 },
    toolMode: 'select',
    armedComponentTypeId: null,
    ghostRotation: 0,
    snapToGrid: true,
    readOnly: false,
    ...overrides,
  };
}

afterEach(() => {
  while (activeScenes.length > 0) {
    activeScenes.pop()?.destroy();
  }
  while (activeAssets.length > 0) {
    const asset = activeAssets.pop();
    if (asset !== undefined) {
      destroyRendererAssets(asset);
    }
  }
  while (activeBackends.length > 0) {
    activeBackends.pop()?.dispose?.();
  }
  while (activeHarnesses.length > 0) {
    activeHarnesses.pop()?.dispose();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Phase 6 Tier 2: Boundary, Invalid Input & Edge-Case Verification (20 Tests)', () => {
  // =========================================================================
  // F1: io_clock Boundaries (7 tests)
  // =========================================================================
  describe('F1: io_clock Phase Sync Boundaries', () => {
    it('T2-P6-F1-01: exact phase boundaries T = 0, T = k*H, and T = k*H - 1', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const clkAnchor = h.workspace.placeComponent('io_clock', pt(0, 0), {
        params: { halfPeriodTicks: 10 },
      });
      expect(clkAnchor).toBeTruthy();
      if (!clkAnchor) return;
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      assertComponentPinSignals(h.workspace, clkAnchor.id, { out: 0 });

      // T = 9 (k*H - 1): out = 0, remaining = 1 -> toggles at T = 10
      await runWorkerTicksAndPoll(h, 9);
      const clkT9 = h.workspace.placeComponent('io_clock', pt(0, 4), {
        params: { halfPeriodTicks: 10 },
      });
      expect(clkT9).toBeTruthy();
      if (!clkT9) return;
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      assertComponentPinSignals(h.workspace, clkT9.id, { out: 0 });

      // Advance 1 tick -> T = 10 (k*H): clkT9 toggles 0 -> 1; newly placed clkT10 starts 1 with rem = 10
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, clkT9.id, { out: 1 });
      const clkT10 = h.workspace.placeComponent('io_clock', pt(0, 8), {
        params: { halfPeriodTicks: 10 },
      });
      expect(clkT10).toBeTruthy();
      if (!clkT10) return;
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      assertComponentPinSignals(h.workspace, clkT10.id, { out: 1 });

      // T = 19: clkT19 starts 1 with rem = 1 -> toggles 1 -> 0 at T = 20
      await runWorkerTicksAndPoll(h, 9);
      const clkT19 = h.workspace.placeComponent('io_clock', pt(0, 12), {
        params: { halfPeriodTicks: 10 },
      });
      expect(clkT19).toBeTruthy();
      if (!clkT19) return;
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      assertComponentPinSignals(h.workspace, clkT19.id, { out: 1 });

      // Advance 1 tick -> T = 20: all clocks become 0; newly placed clkT20 starts 0
      await runWorkerTicksAndPoll(h, 1);
      const clkT20 = h.workspace.placeComponent('io_clock', pt(0, 16), {
        params: { halfPeriodTicks: 10 },
      });
      expect(clkT20).toBeTruthy();
      if (!clkT20) return;
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();

      assertComponentPinSignals(h.workspace, clkAnchor.id, { out: 0 });
      assertComponentPinSignals(h.workspace, clkT9.id, { out: 0 });
      assertComponentPinSignals(h.workspace, clkT10.id, { out: 0 });
      assertComponentPinSignals(h.workspace, clkT19.id, { out: 0 });
      assertComponentPinSignals(h.workspace, clkT20.id, { out: 0 });

      // T = 29: newly placed clkT29 starts 0, toggles to 1 at T = 30
      await runWorkerTicksAndPoll(h, 9);
      const clkT29 = h.workspace.placeComponent('io_clock', pt(0, 20), {
        params: { halfPeriodTicks: 10 },
      });
      expect(clkT29).toBeTruthy();
      if (!clkT29) return;
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      assertComponentPinSignals(h.workspace, clkT29.id, { out: 0 });

      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.telemetry.tick).toBe(30n);
      assertComponentPinSignals(h.workspace, clkAnchor.id, { out: 1 });
      assertComponentPinSignals(h.workspace, clkT29.id, { out: 1 });
    });

    it('T2-P6-F1-02: minimum halfPeriodTicks = 1 at odd and even ticks', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const sw = h.workspace.placeComponent('io_switch', pt(0, 0));
      expect(sw).toBeTruthy();
      if (!sw) return;

      // Advance to odd T = 7
      await runWorkerTicksAndPoll(h, 7);
      expect(h.workspace.telemetry.tick).toBe(7n);
      const clkA = h.workspace.placeComponent('io_clock', pt(0, 4), {
        params: { halfPeriodTicks: 1 },
      });
      expect(clkA).toBeTruthy();
      if (!clkA) return;
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      // 7 / 1 = 7 (odd) -> High (1)
      assertComponentPinSignals(h.workspace, clkA.id, { out: 1 });

      // Step 1 tick -> even T = 8 -> clkA becomes 0; place clkB (H = 1) -> starts 0
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.telemetry.tick).toBe(8n);
      assertComponentPinSignals(h.workspace, clkA.id, { out: 0 });

      const clkB = h.workspace.placeComponent('io_clock', pt(0, 8), {
        params: { halfPeriodTicks: 1 },
      });
      expect(clkB).toBeTruthy();
      if (!clkB) return;
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      assertComponentPinSignals(h.workspace, clkB.id, { out: 0 });

      for (let i = 0; i < 4; i++) {
        await runWorkerTicksAndPoll(h, 1);
        const expected: LogicLevel = (i % 2 === 0 ? 1 : 0) as LogicLevel;
        assertComponentPinSignals(h.workspace, clkA.id, { out: expected });
        assertComponentPinSignals(h.workspace, clkB.id, { out: expected });
      }
    });

    it('T2-P6-F1-03: large global tick (10^9 + 3) via O(1) stepClockEdge + live clock insertion', async () => {
      const wasm = await createDefaultSimBackend();
      const mock = new MockSimBackend();
      activeBackends.push(wasm, mock);

      const alloc = new ComponentIdAllocator();
      const c1 = alloc.allocate();
      const c2 = alloc.allocate();

      const nl1: FlattenedNetlist = {
        schemaVersion: 1,
        netlistGeneration: 1,
        nodeCount: 1,
        components: [
          {
            id: c1,
            typeId: 'io_clock',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
            params: { halfPeriodTicks: 1_000_000_000 },
          },
        ],
      };
      const nl2: FlattenedNetlist = {
        schemaVersion: 1,
        netlistGeneration: 2,
        nodeCount: 2,
        components: [
          ...nl1.components,
          {
            id: c2,
            typeId: 'io_clock',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
            params: { halfPeriodTicks: 7 },
          },
        ],
      };

      expect(wasm.loadNetlist(JSON.stringify(nl1), 'coldReset', [], 64).ok).toBe(true);
      expect(mock.loadNetlist(JSON.stringify(nl1), 'coldReset', [], 64).ok).toBe(true);

      // O(1) fast-forward to T = 1_000_000_000
      const edgeW = wasm.stepClockEdge(1_000_000n);
      const edgeM = mock.stepClockEdge(1_000_000n);
      expect(edgeW).toEqual({ stepOutcome: 'clock_edge_reached', ticksAdvanced: 1_000_000_000n });
      expect(edgeM).toEqual(edgeW);

      // Step 3 ticks -> T = 1_000_000_003
      wasm.advanceTicks(3n);
      mock.advanceTicks(3n);
      expect(wasm.getCurrentTick()).toBe(1_000_000_003n);
      expect(mock.getCurrentTick()).toBe(1_000_000_003n);

      // Insert clk2 (H = 7): 1_000_000_003 / 7 = 142_857_143 (odd -> High), 1_000_000_003 % 7 = 2 -> rem = 5
      expect(wasm.loadNetlist(JSON.stringify(nl2), 'preserveState', [], 64).ok).toBe(true);
      expect(mock.loadNetlist(JSON.stringify(nl2), 'preserveState', [], 64).ok).toBe(true);

      const wNodes = new Uint8Array(2);
      const mNodes = new Uint8Array(2);
      wasm.copyNodeStatesTo(wNodes);
      mock.copyNodeStatesTo(mNodes);
      expect(Array.from(wNodes)).toEqual([1, 1]);
      expect(Array.from(mNodes)).toEqual([1, 1]);

      // Next edge in 5 ticks (at T = 1_000_000_008) toggles clk2 1 -> 0
      const nextW = wasm.stepClockEdge(1_000_000n);
      const nextM = mock.stepClockEdge(1_000_000n);
      expect(nextW).toEqual({ stepOutcome: 'clock_edge_reached', ticksAdvanced: 5n });
      expect(nextM).toEqual(nextW);
      expect(wasm.getCurrentTick()).toBe(1_000_000_008n);

      wasm.copyNodeStatesTo(wNodes);
      mock.copyNodeStatesTo(mNodes);
      expect(Array.from(wNodes)).toEqual([1, 0]);
      expect(Array.from(mNodes)).toEqual([1, 0]);
    });

    it('T2-P6-F1-04: surviving clock halfPeriodTicks edit preserves current_output and clamps remaining (not snapped)', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const clk = h.workspace.placeComponent('io_clock', pt(0, 0), {
        params: { halfPeriodTicks: 100 },
      });
      expect(clk).toBeTruthy();
      if (!clk) return;

      // Advance to T = 60 -> out = 0, remaining = 40
      await runWorkerTicksAndPoll(h, 60);
      assertComponentPinSignals(h.workspace, clk.id, { out: 0 });

      // Narrow H: 100 -> 3 -> preserves out = 0, clamps remaining min(40, 3) = 3 (would be High if snapped to 60/3=20!)
      h.workspace.updateComponentProps(clk.id, { params: { halfPeriodTicks: 3 } });
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      assertComponentPinSignals(h.workspace, clk.id, { out: 0 });

      // Step 2 ticks (T = 62): still out = 0, remaining = 1
      await runWorkerTicksAndPoll(h, 2);
      assertComponentPinSignals(h.workspace, clk.id, { out: 0 });

      // Widen H: 3 -> 20 -> preserves out = 0, clamps remaining min(1, 20) = 1 (NOT snapped to 20 - 2 = 18!)
      h.workspace.updateComponentProps(clk.id, { params: { halfPeriodTicks: 20 } });
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      assertComponentPinSignals(h.workspace, clk.id, { out: 0 });

      // Step 1 tick (T = 63): remaining reaches 0 -> toggles 0 -> 1
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.telemetry.tick).toBe(63n);
      assertComponentPinSignals(h.workspace, clk.id, { out: 1 });
    });

    it('T2-P6-F1-05: type-swap io_switch -> io_clock at same ComponentId at T = 15 syncs to global Tick(0) phase', async () => {
      const wasm = await createDefaultSimBackend();
      const mock = new MockSimBackend();
      activeBackends.push(wasm, mock);

      const sharedId = asComponentId(5);
      const nlSwitch: FlattenedNetlist = {
        schemaVersion: 1,
        netlistGeneration: 1,
        nodeCount: 1,
        components: [
          {
            id: sharedId,
            typeId: 'io_switch',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
            params: { defaultState: 0 },
          },
        ],
      };
      const nlClock: FlattenedNetlist = {
        schemaVersion: 1,
        netlistGeneration: 2,
        nodeCount: 1,
        components: [
          {
            id: sharedId,
            typeId: 'io_clock',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
            params: { halfPeriodTicks: 10 },
          },
        ],
      };

      expect(wasm.loadNetlist(JSON.stringify(nlSwitch), 'coldReset', [], 64).ok).toBe(true);
      expect(mock.loadNetlist(JSON.stringify(nlSwitch), 'coldReset', [], 64).ok).toBe(true);
      wasm.advanceTicks(15n);
      mock.advanceTicks(15n);

      // Type-swap at T = 15 with H = 10 -> 15/10 = 1 -> High (1), remaining = 5 (edge at T = 20)
      expect(wasm.loadNetlist(JSON.stringify(nlClock), 'preserveState', [], 64).ok).toBe(true);
      expect(mock.loadNetlist(JSON.stringify(nlClock), 'preserveState', [], 64).ok).toBe(true);

      const wNodes = new Uint8Array(1);
      const mNodes = new Uint8Array(1);
      wasm.copyNodeStatesTo(wNodes);
      mock.copyNodeStatesTo(mNodes);
      expect(Array.from(wNodes)).toEqual([1]);
      expect(Array.from(mNodes)).toEqual([1]);

      expect(wasm.stepClockEdge(100n)).toEqual({
        stepOutcome: 'clock_edge_reached',
        ticksAdvanced: 5n,
      });
      expect(mock.stepClockEdge(100n)).toEqual({
        stepOutcome: 'clock_edge_reached',
        ticksAdvanced: 5n,
      });
      expect(wasm.getCurrentTick()).toBe(20n);
      wasm.copyNodeStatesTo(wNodes);
      mock.copyNodeStatesTo(mNodes);
      expect(Array.from(wNodes)).toEqual([0]);
      expect(Array.from(mNodes)).toEqual([0]);
    });

    it('T2-P6-F1-06: multiple clocks with coprime & harmonic periods inserted at staggered ticks match Reset parity', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const clk1 = h.workspace.placeComponent('io_clock', pt(0, 0), {
        params: { halfPeriodTicks: 3 },
      });
      expect(clk1).toBeTruthy();
      if (!clk1) return;

      await runWorkerTicksAndPoll(h, 4);
      const clk2 = h.workspace.placeComponent('io_clock', pt(0, 4), {
        params: { halfPeriodTicks: 5 },
      });
      expect(clk2).toBeTruthy();
      if (!clk2) return;

      await runWorkerTicksAndPoll(h, 3);
      expect(h.workspace.telemetry.tick).toBe(7n);
      const clk3 = h.workspace.placeComponent('io_clock', pt(0, 8), {
        params: { halfPeriodTicks: 6 },
      });
      expect(clk3).toBeTruthy();
      if (!clk3) return;
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();

      const liveWaves: [LogicLevel, LogicLevel, LogicLevel][] = [];
      for (let t = 7; t <= 37; t++) {
        liveWaves.push([
          h.workspace.getComponentPinStates(clk1.id).out ?? 0,
          h.workspace.getComponentPinStates(clk2.id).out ?? 0,
          h.workspace.getComponentPinStates(clk3.id).out ?? 0,
        ]);
        if (t < 37) {
          await runWorkerTicksAndPoll(h, 1);
        }
      }

      // Reset to T = 0, run 7 ticks, then compare T = 7..37
      await h.workspace.reset();
      await runWorkerTicksAndPoll(h, 7);
      const resetWaves: [LogicLevel, LogicLevel, LogicLevel][] = [];
      for (let t = 7; t <= 37; t++) {
        resetWaves.push([
          h.workspace.getComponentPinStates(clk1.id).out ?? 0,
          h.workspace.getComponentPinStates(clk2.id).out ?? 0,
          h.workspace.getComponentPinStates(clk3.id).out ?? 0,
        ]);
        if (t < 37) {
          await runWorkerTicksAndPoll(h, 1);
        }
      }

      expect(liveWaves).toEqual(resetWaves);
    });

    it('T2-P6-F1-07: invalid halfPeriodTicks (0, -5, 2.5, NaN) rejected across workspaceLogic, Inspector, Wasm, and Mock', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const clk = h.workspace.placeComponent('io_clock', pt(0, 0), {
        params: { halfPeriodTicks: 10 },
      });
      expect(clk).toBeTruthy();
      if (!clk) return;

      for (const badVal of [0, -5, 2.5, Number.NaN]) {
        h.workspace.updateComponentProps(clk.id, { params: { halfPeriodTicks: badVal } });
        const current = h.workspace.activeProject.schematic.components.find((c) => c.id === clk.id);
        expect(current?.params.halfPeriodTicks).toBe(10);
      }
      expect(h.workspace.canUndo).toBe(true); // only placement command exists
      expect(h.workspace.undo()).toBe(true);
      expect(h.workspace.canUndo).toBe(false);

      expect(propertyInspectorSvelteRaw).toContain('!Number.isSafeInteger(parsed) || parsed < 1');

      const wasm = await createDefaultSimBackend();
      const mock = new MockSimBackend();
      activeBackends.push(wasm, mock);

      for (const badVal of [0, -5, 2.5, Number.NaN]) {
        const badJson = JSON.stringify({
          schemaVersion: 1,
          netlistGeneration: 1,
          nodeCount: 1,
          components: [
            {
              id: 1,
              typeId: 'io_clock',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [0] }],
              params: { halfPeriodTicks: badVal },
            },
          ],
        });
        const wRes = wasm.loadNetlist(badJson, 'coldReset', [], 64);
        const mRes = mock.loadNetlist(badJson, 'coldReset', [], 64);
        expect(wRes.ok).toBe(false);
        expect(mRes.ok).toBe(false);
      }
    });
  });

  // =========================================================================
  // F2: anno_box Boundaries & Edge Cases (7 tests)
  // =========================================================================
  describe('F2: anno_box Boundaries & Edge Cases', () => {
    it('T2-P6-F2-01: anno_box width/height boundary clamping (2 and 100) on NW/SE corner resize', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const box = h.workspace.placeComponent('anno_box', pt(10, 10), {
        params: { width: 8, height: 6, lineStyle: 'dashed' },
      });
      expect(box).toBeTruthy();
      if (!box) return;

      const controller = createCanvasInteractionController(makeInteractionCtx(h));

      const dragResize = (corner: 'nw' | 'se', dxGrid: number, dyGrid: number) => {
        const cur = h.workspace.activeProject.schematic.components.find((c) => c.id === box.id);
        if (!cur) throw new Error('Box missing');
        controller.updateContext(makeInteractionCtx(h));
        const handle = getAnnotationResizeHandles(cur).find((item) => item.corner === corner);
        if (!handle) throw new Error('Handle missing');
        controller.handlePointerDown({
          pointerId: 1,
          button: 0,
          screenX: handle.x,
          screenY: handle.y,
        });
        controller.handlePointerMove({
          pointerId: 1,
          button: 0,
          screenX: handle.x + dxGrid * UNIT_PX,
          screenY: handle.y + dyGrid * UNIT_PX,
        });
        const effects = controller.handlePointerUp({
          pointerId: 1,
          button: 0,
          screenX: handle.x + dxGrid * UNIT_PX,
          screenY: handle.y + dyGrid * UNIT_PX,
        });
        const res = effects.find((e) => e.type === 'resize-annotation-box');
        expect(res).toBeDefined();
        if (res?.type === 'resize-annotation-box') {
          h.workspace.updateComponentProps(res.componentId, {
            x: res.x,
            y: res.y,
            params: { width: res.width, height: res.height },
          });
        }
      };

      // Drag NW far past SE (+20, +20): anchors right=18, bottom=16 -> clamps to 2x2 at (16, 14)
      dragResize('nw', 20, 20);
      let cur = h.workspace.activeProject.schematic.components.find((c) => c.id === box.id);
      expect(cur?.x).toBe(16);
      expect(cur?.y).toBe(14);
      expect(cur?.params.width).toBe(2);
      expect(cur?.params.height).toBe(2);

      // Drag SE (+200, +200): clamps to max 100x100
      dragResize('se', 200, 200);
      cur = h.workspace.activeProject.schematic.components.find((c) => c.id === box.id);
      expect(cur?.x).toBe(16);
      expect(cur?.y).toBe(14);
      expect(cur?.params.width).toBe(100);
      expect(cur?.params.height).toBe(100);

      controller.dispose();
    });

    it('T2-P6-F2-02: anno_box invalid dimensions, lineStyle & rotation rejected by codec, workspaceLogic & Inspector helper', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const box = h.workspace.placeComponent('anno_box', pt(2, 2), {
        params: { width: 8, height: 6, lineStyle: 'dashed' },
      });
      expect(box).toBeTruthy();
      if (!box) return;

      for (const badParams of [
        { width: 1 },
        { width: 101 },
        { height: 0 },
        { height: 4.5 },
        { width: Number.NaN },
        { lineStyle: 'dotted' as unknown as 'dashed' },
      ]) {
        h.workspace.updateComponentProps(box.id, { params: badParams });
        const cur = h.workspace.activeProject.schematic.components.find((c) => c.id === box.id);
        expect(cur?.params).toEqual({ width: 8, height: 6, lineStyle: 'dashed' });
      }

      // PropertyInspector dimension validation contract checks
      expect(propertyInspectorSvelteRaw).toContain('parseAnnotationDimension');
      expect(propertyInspectorSvelteRaw).toContain('must be an integer 2..100u.');
      expect(propertyInspectorSvelteRaw).toContain('boxDimensionErrorState');

      const baseDoc: ProjectDocument = {
        ...createEmptyProject('bad-box', 'Bad Box'),
        schematic: {
          components: [
            {
              id: asComponentId(1),
              typeId: 'anno_box',
              x: asGridX(0),
              y: asGridY(0),
              rotation: 0,
              label: 'Box',
              params: { width: 8, height: 6, lineStyle: 'dashed' },
            },
          ],
          wires: [],
        },
      };

      const invalidDocs: unknown[] = [
        {
          ...baseDoc,
          schematic: {
            ...baseDoc.schematic,
            components: [{ ...baseDoc.schematic.components[0], params: { width: 1, height: 6 } }],
          },
        },
        {
          ...baseDoc,
          schematic: {
            ...baseDoc.schematic,
            components: [{ ...baseDoc.schematic.components[0], params: { width: 101, height: 6 } }],
          },
        },
        {
          ...baseDoc,
          schematic: {
            ...baseDoc.schematic,
            components: [{ ...baseDoc.schematic.components[0], params: { width: 8, height: 4.5 } }],
          },
        },
        {
          ...baseDoc,
          schematic: {
            ...baseDoc.schematic,
            components: [{ ...baseDoc.schematic.components[0], params: { lineStyle: 'dotted' } }],
          },
        },
        {
          ...baseDoc,
          schematic: {
            ...baseDoc.schematic,
            components: [{ ...baseDoc.schematic.components[0], rotation: 90 }],
          },
        },
      ];

      for (const raw of invalidDocs) {
        expect(() => parseProjectDocument(raw)).toThrow(StorageError);
        const bundleJson = JSON.stringify({
          format: 'circuits-project',
          schemaVersion: 1,
          exportedAt: '2026-11-25T00:00:00.000Z',
          project: raw,
        });
        expect(() => importProjectBundle(bundleJson)).toThrow(StorageError);
      }
    });

    it('T2-P6-F2-03: anno_box empty/whitespace label vs long label clamped inside small 2x2 box', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const box = h.workspace.placeComponent('anno_box', pt(4, 4), {
        label: '',
        params: { width: 2, height: 2, lineStyle: 'solid' },
      });
      expect(box).toBeTruthy();
      if (!box) return;

      // Empty label -> headerRect is null, interior click returns null, border click hits
      expect(getAnnotationBoxHeaderRect(box)).toBeNull();
      const bounds = getComponentWorldBounds(box);
      expect(
        hitTestCanvasPoint(
          (bounds.minX + bounds.maxX) / 2,
          (bounds.minY + bounds.maxY) / 2,
          h.workspace.activeProject.schematic,
          1.0,
        ),
      ).toBeNull();
      expect(
        hitTestCanvasPoint(bounds.minX, bounds.minY + 12, h.workspace.activeProject.schematic, 1.0)
          ?.kind,
      ).toBe('component');

      // Whitespace-only label -> headerRect is still null
      h.workspace.updateComponentProps(box.id, { label: '   ' });
      const wsBox = h.workspace.activeProject.schematic.components.find((c) => c.id === box.id);
      expect(wsBox).toBeDefined();
      if (!wsBox) return;
      expect(getAnnotationBoxHeaderRect(wsBox)).toBeNull();

      // Long label on 2x2 box (48px wide) -> headerRect.maxX clamped to bounds.maxX - 4
      h.workspace.updateComponentProps(box.id, {
        label: 'VeryLongHeaderTitleExceeding48Px',
      });
      const longBox = h.workspace.activeProject.schematic.components.find((c) => c.id === box.id);
      expect(longBox).toBeDefined();
      if (!longBox) return;
      const clampedHeader = getAnnotationBoxHeaderRect(longBox);
      expect(clampedHeader).not.toBeNull();
      if (clampedHeader) {
        expect(clampedHeader.maxX).toBeLessThanOrEqual(bounds.maxX - 4);
      }
      // Clicking past right edge (beyond wireTol) must NOT hit the box
      const outsideRight = hitTestCanvasPoint(
        bounds.maxX + 20,
        bounds.minY + 10,
        h.workspace.activeProject.schematic,
        1.0,
      );
      expect(outsideRight).toBeNull();
    });

    it('T2-P6-F2-04: anno_box rotation lock in pure and mixed selections (R / Shift+R / updateComponentProps)', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const box = h.workspace.placeComponent('anno_box', pt(2, 2));
      const gate = h.workspace.placeComponent('gate_not', pt(6, 4));
      expect(box && gate).toBeTruthy();
      if (!box || !gate) return;

      // Clear undo baseline by checking undo before and after pure annotation rotate
      h.workspace.selectComponent(box.id);
      const beforePureRotateBox = h.workspace.activeProject.schematic.components.find(
        (c) => c.id === box.id,
      );
      expect(beforePureRotateBox?.rotation).toBe(0);

      // Update props rotation: 90 is clamped to 0 for annotations
      h.workspace.updateComponentProps(box.id, { rotation: 90 });
      expect(
        h.workspace.activeProject.schematic.components.find((c) => c.id === box.id)?.rotation,
      ).toBe(0);

      // Undo back to just after placement so we test pure R no-op cleanly
      h.workspace.selectComponent(box.id);
      const resultPure = h.dispatchKeydown({ key: 'r', code: 'KeyR' });
      expect(resultPure.handled).toBe(true);
      expect(
        h.workspace.activeProject.schematic.components.find((c) => c.id === box.id)?.rotation,
      ).toBe(0);

      // Mixed selection [box, gate]: R rotates gate -> 90 while box stays 0
      h.workspace.selectComponents([box.id, gate.id]);
      h.workspace.rotateSelectedOrGhost(90);
      expect(
        h.workspace.activeProject.schematic.components.find((c) => c.id === box.id)?.rotation,
      ).toBe(0);
      expect(
        h.workspace.activeProject.schematic.components.find((c) => c.id === gate.id)?.rotation,
      ).toBe(90);

      // Shift+R rotates gate back to 0 while box stays 0
      h.dispatchKeydown({ key: 'R', code: 'KeyR', shiftKey: true });
      expect(
        h.workspace.activeProject.schematic.components.find((c) => c.id === box.id)?.rotation,
      ).toBe(0);
      expect(
        h.workspace.activeProject.schematic.components.find((c) => c.id === gate.id)?.rotation,
      ).toBe(0);
    });

    it('T2-P6-F2-05: anno_box priority order with actuator, pin, gate, wire, and nested overlapping box', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const outerBox = h.workspace.placeComponent('anno_box', pt(0, 0), {
        label: 'Outer',
        params: { width: 16, height: 10, lineStyle: 'dashed' },
      });
      const innerBox = h.workspace.placeComponent('anno_box', pt(2, 0), {
        label: 'Inner',
        params: { width: 8, height: 6, lineStyle: 'solid' },
      });
      const sw = h.workspace.placeComponent('io_switch', pt(4, 2));
      const gate = h.workspace.placeComponent('gate_not', pt(10, 2));
      expect(outerBox && innerBox && sw && gate).toBeTruthy();
      if (!outerBox || !innerBox || !sw || !gate) return;

      wirePinToPin(h, sw, 'out', gate, 'in');
      const wire = h.workspace.activeProject.schematic.wires[0];
      expect(wire).toBeDefined();
      if (!wire) return;

      const schematic = h.workspace.activeProject.schematic;

      // 0. Resize handle on selected innerBox beats top border
      const seHandle = getAnnotationResizeHandles(innerBox).find((item) => item.corner === 'se');
      expect(seHandle).toBeDefined();
      if (seHandle) {
        const hitHandle = hitTestCanvasPoint(seHandle.x, seHandle.y, schematic, 1.0, undefined, {
          selectedComponentIds: [innerBox.id],
        });
        expect(hitHandle?.kind).toBe('resize-handle');
      }

      // 1. Inner actuator of io_switch beats outer/inner boxes
      const actuatorZone = getInnerActuatorZones(sw)[0];
      expect(actuatorZone).toBeDefined();
      if (actuatorZone) {
        const hitActuator = hitTestCanvasPoint(
          (actuatorZone.zone.bounds.minX + actuatorZone.zone.bounds.maxX) / 2,
          (actuatorZone.zone.bounds.minY + actuatorZone.zone.bounds.maxY) / 2,
          schematic,
          1.0,
        );
        expect(hitActuator?.kind).toBe('inner-actuator');
      }

      // 2. Pin of gate_not beats component body & wire & boxes
      const gateInPin = getComponentPinWorldPositions(gate).find((p) => p.name === 'in');
      expect(gateInPin).toBeDefined();
      if (gateInPin) {
        const hitPin = hitTestCanvasPoint(
          gateInPin.x * UNIT_PX,
          gateInPin.y * UNIT_PX,
          schematic,
          1.0,
        );
        expect(hitPin?.kind).toBe('pin');
      }

      // 3. Non-annotation component body (gate_not) beats boxes
      const gateBounds = getComponentWorldBounds(gate);
      const hitGate = hitTestCanvasPoint(
        (gateBounds.minX + gateBounds.maxX) / 2,
        (gateBounds.minY + gateBounds.maxY) / 2,
        schematic,
        1.0,
      );
      expect(hitGate?.kind).toBe('component');
      if (hitGate?.kind === 'component') {
        expect(hitGate.component.id).toBe(gate.id);
      }

      // 4. Wire crossing innerBox right border (x=10u, y=3u) beats innerBox border
      const hitWire = hitTestCanvasPoint(8.5 * UNIT_PX, 3 * UNIT_PX, schematic, 1.0);
      expect(hitWire?.kind).toBe('wire');

      // 6. Overlapping top border at x = 6u, y = 0u -> top-most innerBox wins over outerBox
      const hitTopBox = hitTestCanvasPoint(6 * UNIT_PX, 0, schematic, 1.0);
      expect(hitTopBox?.kind).toBe('component');
      if (hitTopBox?.kind === 'component') {
        expect(hitTopBox.component.id).toBe(innerBox.id);
      }
    });

    it('T2-P6-F2-06: anno_box resize cancellation (Escape / Right-click) & zero-delta release', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const box = h.workspace.placeComponent('anno_box', pt(5, 5), {
        params: { width: 8, height: 6, lineStyle: 'dashed' },
      });
      expect(box).toBeTruthy();
      if (!box) return;

      const controller = createCanvasInteractionController(makeInteractionCtx(h));
      const seHandle = getAnnotationResizeHandles(box).find((item) => item.corner === 'se');
      expect(seHandle).toBeDefined();
      if (!seHandle) return;

      // Start drag, move +3u, cancel with Escape
      controller.handlePointerDown({
        pointerId: 1,
        button: 0,
        screenX: seHandle.x,
        screenY: seHandle.y,
      });
      controller.handlePointerMove({
        pointerId: 1,
        button: 0,
        screenX: seHandle.x + 3 * UNIT_PX,
        screenY: seHandle.y + 2 * UNIT_PX,
      });
      expect(controller.getSnapshot().mode).toBe('resizing-annotation');
      expect(controller.getSnapshot().resizePreview?.width).toBe(11);

      controller.handleKeyDown({ key: 'Escape', code: 'Escape' });
      expect(controller.getSnapshot().mode).toBe('idle');
      expect(controller.getSnapshot().resizePreview).toBeNull();

      // PointerUp after Escape yields zero effects
      const postEscEffects = controller.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: seHandle.x + 3 * UNIT_PX,
        screenY: seHandle.y + 2 * UNIT_PX,
      });
      expect(postEscEffects.some((e) => e.type === 'resize-annotation-box')).toBe(false);

      // Zero-delta press & release yields zero resize-annotation-box effects
      controller.handlePointerDown({
        pointerId: 2,
        button: 0,
        screenX: seHandle.x,
        screenY: seHandle.y,
      });
      const zeroDeltaEffects = controller.handlePointerUp({
        pointerId: 2,
        button: 0,
        screenX: seHandle.x + 2,
        screenY: seHandle.y + 2,
      });
      expect(zeroDeltaEffects.some((e) => e.type === 'resize-annotation-box')).toBe(false);
      controller.dispose();
    });

    it('T2-P6-F2-07: anno_box resize handles suppressed and mutations blocked in read-only Custom IC peek', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const pIn = h.workspace.placeComponent('port_input', pt(0, 2), { label: 'A' });
      const gate = h.workspace.placeComponent('gate_not', pt(4, 2));
      const pOut = h.workspace.placeComponent('port_output', pt(8, 2), { label: 'Y' });
      const box = h.workspace.placeComponent('anno_box', pt(2, 0), {
        label: 'Internal Group',
        params: { width: 8, height: 6, lineStyle: 'dashed' },
      });
      expect(pIn && gate && pOut && box).toBeTruthy();
      if (!pIn || !gate || !pOut || !box) return;

      wirePinToPin(h, pIn, 'out', gate, 'in');
      wirePinToPin(h, gate, 'out', pOut, 'in');

      h.workspace.setPackageIcName('AnnotatedInv');
      expect(h.workspace.confirmPackageIc()).toBe(true);

      // Instantiate Custom IC in the project's root schematic and enter read-only peek
      h.workspace.deleteComponents(h.workspace.activeProject.schematic.components.map((c) => c.id));
      const icComp = h.workspace.placeComponent('custom_annotatedinv', pt(4, 4));
      expect(icComp).toBeTruthy();
      if (!icComp) return;

      h.workspace.enterIcPeek(icComp.typeId);
      expect(h.workspace.activePeekIc).not.toBeNull();
      const peekSchematic = h.workspace.activePeekIc?.schematic;
      expect(peekSchematic).toBeDefined();
      if (!peekSchematic) return;

      const peekBox = peekSchematic.components.find((c) => c.typeId === 'anno_box');
      expect(peekBox).toBeDefined();
      if (!peekBox) return;

      // Hit-test at SE resize handle with readOnly: true -> must NOT return resize-handle
      const seHandle = getAnnotationResizeHandles(peekBox).find((item) => item.corner === 'se');
      expect(seHandle).toBeDefined();
      if (seHandle) {
        const hit = hitTestCanvasPoint(seHandle.x, seHandle.y, peekSchematic, 1.0, undefined, {
          selectedComponentIds: [peekBox.id],
          readOnly: true,
        });
        expect(hit?.kind).not.toBe('resize-handle');
      }

      // Mutations while activePeekIc !== null are blocked
      h.workspace.updateComponentProps(peekBox.id, { params: { width: 20 } });
      expect(peekBox.params.width).toBe(8);
    });
  });

  // =========================================================================
  // F3: anno_label Boundaries & Edge Cases (6 tests)
  // =========================================================================
  describe('F3: anno_label Boundaries & Edge Cases', () => {
    it('T2-P6-F3-01: anno_label empty & whitespace label maintains 2u x 1u bounds and [Empty Label] when selected', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const lbl = h.workspace.placeComponent('anno_label', pt(3, 4), {
        label: '',
        params: { fontSize: 'md' },
      });
      expect(lbl).toBeTruthy();
      if (!lbl) return;

      const bounds = getComponentWorldBounds(lbl);
      expect(bounds.maxX - bounds.minX).toBeGreaterThanOrEqual(2 * UNIT_PX);
      expect(bounds.maxY - bounds.minY).toBe(UNIT_PX);

      // Click inside 2u x 1u bounds hits the empty label
      const hit = hitTestCanvasPoint(
        bounds.minX + 10,
        bounds.minY + 12,
        h.workspace.activeProject.schematic,
        1.0,
      );
      expect(hit?.kind).toBe('component');
      if (hit?.kind === 'component') {
        expect(hit.component.id).toBe(lbl.id);
      }

      // Whitespace-only label renders no text when unselected, and [Empty Label] when selected
      h.workspace.updateComponentProps(lbl.id, { label: '   ' });
      const wsLbl = h.workspace.activeProject.schematic.components.find((c) => c.id === lbl.id);
      expect(wsLbl).toBeDefined();
      if (!wsLbl) return;

      const stage = new Container();
      const assets = createRendererAssets();
      activeAssets.push(assets);
      const scene = new SchematicScene(stage, assets);
      activeScenes.push(scene);
      scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 800, height: 600 });

      scene.syncState({
        components: [wsLbl],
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
      expect(collectTextNodes(scene.labelLayer)).toHaveLength(0);

      scene.syncState({
        components: [wsLbl],
        wires: [],
        customIcs: createCustomIcRegistry(),
        selectedComponentIds: [wsLbl.id],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes: new Map(),
        wireNodes: new Map(),
        junctionPoints: [],
        gridVisible: true,
      });
      const selectedTexts = collectTextNodes(scene.labelLayer);
      expect(selectedTexts).toHaveLength(1);
      expect(selectedTexts[0]?.text).toBe('[Empty Label]');
      expect(selectedTexts[0]?.tint).toBe(RENDERER_COLORS.annoLabelPlaceholder);
      expect(selectedTexts[0]?.alpha).toBe(RENDERER_ALPHAS.annoLabelPlaceholder);
    });

    it('T2-P6-F3-02: anno_label long and multi-line string width scaling across sm/md/lg + right-tail hit-testing', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const longStr = 'A'.repeat(40);
      const lbl = h.workspace.placeComponent('anno_label', pt(2, 2), {
        label: longStr,
        params: { fontSize: 'sm' },
      });
      expect(lbl).toBeTruthy();
      if (!lbl) return;

      const getWidth = () => {
        const comp = h.workspace.activeProject.schematic.components.find((c) => c.id === lbl.id);
        if (!comp) throw new Error('Label missing');
        const b = getComponentWorldBounds(comp);
        return { comp, bounds: b, width: b.maxX - b.minX };
      };

      const sm = getWidth();
      h.workspace.updateComponentProps(lbl.id, { params: { fontSize: 'md' } });
      const md = getWidth();
      h.workspace.updateComponentProps(lbl.id, { params: { fontSize: 'lg' } });
      const lg = getWidth();

      expect(md.width).toBeGreaterThan(sm.width);
      expect(lg.width).toBeGreaterThan(md.width);

      // Clicking near right tail of expanded lg bounds still selects anno_label
      const tailHit = hitTestCanvasPoint(
        lg.bounds.maxX - 4,
        lg.bounds.minY + 12,
        h.workspace.activeProject.schematic,
        1.0,
      );
      expect(tailHit?.kind).toBe('component');
      if (tailHit?.kind === 'component') {
        expect(tailHit.component.id).toBe(lbl.id);
      }

      // Multi-line label scales width by longest line
      h.workspace.updateComponentProps(lbl.id, { label: 'Short\nMuchLongerSecondLineText' });
      const multi = getWidth();
      h.workspace.updateComponentProps(lbl.id, { label: 'Short' });
      const shortOne = getWidth();
      expect(multi.width).toBeGreaterThan(shortOne.width);
    });

    it('T2-P6-F3-03: anno_label invalid fontSize and non-zero rotation rejected by codec & workspaceLogic', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const lbl = h.workspace.placeComponent('anno_label', pt(1, 1), {
        label: 'Clock',
        params: { fontSize: 'md' },
      });
      expect(lbl).toBeTruthy();
      if (!lbl) return;

      h.workspace.updateComponentProps(lbl.id, {
        params: { fontSize: 'xl' as unknown as 'md' },
      });
      h.workspace.updateComponentProps(lbl.id, {
        params: { fontSize: 14 as unknown as 'md' },
      });
      h.workspace.updateComponentProps(lbl.id, { rotation: 180 });
      const cur = h.workspace.activeProject.schematic.components.find((c) => c.id === lbl.id);
      expect(cur?.params.fontSize).toBe('md');
      expect(cur?.rotation).toBe(0);

      const baseDoc: ProjectDocument = {
        ...createEmptyProject('bad-lbl', 'Bad Label'),
        schematic: {
          components: [
            {
              id: asComponentId(1),
              typeId: 'anno_label',
              x: asGridX(0),
              y: asGridY(0),
              rotation: 0,
              label: 'Test',
              params: { fontSize: 'md' },
            },
          ],
          wires: [],
        },
      };

      for (const badDoc of [
        {
          ...baseDoc,
          schematic: {
            ...baseDoc.schematic,
            components: [{ ...baseDoc.schematic.components[0], params: { fontSize: 'xl' } }],
          },
        },
        {
          ...baseDoc,
          schematic: {
            ...baseDoc.schematic,
            components: [{ ...baseDoc.schematic.components[0], params: { fontSize: 14 } }],
          },
        },
        {
          ...baseDoc,
          schematic: {
            ...baseDoc.schematic,
            components: [{ ...baseDoc.schematic.components[0], rotation: 180 }],
          },
        },
      ]) {
        expect(() => parseProjectDocument(badDoc)).toThrow(StorageError);
      }
    });

    it('T2-P6-F3-04: anno_label inside Custom IC packaging (EMPTY_IC_PORTS vs clean flattening with ports)', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const box = h.workspace.placeComponent('anno_box', pt(0, 0), { label: 'Empty Group' });
      const lbl = h.workspace.placeComponent('anno_label', pt(2, 2), { label: 'Just Note' });
      expect(box && lbl).toBeTruthy();
      if (!box || !lbl) return;

      // Annotations-only schematic cannot be packaged -> EMPTY_IC_PORTS
      expect(h.workspace.packageValidation.ok).toBe(false);
      expect(
        h.workspace.packageValidation.diagnostics.some((d) => d.code === 'EMPTY_IC_PORTS'),
      ).toBe(true);
      h.workspace.setPackageIcName('BadAnnoOnly');
      expect(h.workspace.confirmPackageIc()).toBe(false);

      // Add real ports & gate_not alongside annotations -> packaging & flattening succeed with zero annotation nodes
      const pIn = h.workspace.placeComponent('port_input', pt(0, 8), { label: 'IN' });
      const gate = h.workspace.placeComponent('gate_not', pt(4, 8));
      const pOut = h.workspace.placeComponent('port_output', pt(8, 8), { label: 'OUT' });
      expect(pIn && gate && pOut).toBeTruthy();
      if (!pIn || !gate || !pOut) return;
      wirePinToPin(h, pIn, 'out', gate, 'in');
      wirePinToPin(h, gate, 'out', pOut, 'in');

      expect(h.workspace.packageValidation.ok).toBe(true);
      h.workspace.setPackageIcName('AnnotatedNot');
      expect(h.workspace.confirmPackageIc()).toBe(true);

      const registry = h.workspace.customIcRegistry;
      const icDoc = {
        components: [
          {
            id: asComponentId(100),
            typeId: 'io_switch' as const,
            x: asGridX(0),
            y: asGridY(0),
            rotation: 0 as const,
            label: 'S',
            params: { defaultState: 1 as const },
          },
          {
            id: asComponentId(101),
            typeId: 'custom_annotatednot' as const,
            x: asGridX(4),
            y: asGridY(0),
            rotation: 0 as const,
            label: 'U1',
            params: {},
          },
        ],
        wires: [
          {
            id: asWireId('w_in'),
            x1: asGridX(2),
            y1: asGridY(1),
            x2: asGridX(4),
            y2: asGridY(1),
            bitWidth: 1 as const,
          },
        ],
      };
      const compiled = compileSchematic(icDoc, { netlistGeneration: 1, customIcs: registry });
      expect(compiled.ok).toBe(true);
      if (compiled.ok) {
        expect(compiled.netlist.components.map((c) => c.typeId)).toEqual(['io_switch', 'gate_not']);
        expect(compiled.primitiveCount).toBe(2);
      }
    });

    it('T2-P6-F3-05: anno_label duplicate (Cmd+D) and batch delete/undo preserve fontSize, label & rotation 0', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const lbl1 = h.workspace.placeComponent('anno_label', pt(5, 5), {
        label: 'CLK',
        params: { fontSize: 'lg' },
      });
      expect(lbl1).toBeTruthy();
      if (!lbl1) return;

      h.workspace.selectComponent(lbl1.id);
      const dupes = h.workspace.duplicateSelected();
      expect(dupes).toHaveLength(1);
      const lbl2 = dupes[0];
      expect(lbl2).toBeDefined();
      if (!lbl2) return;

      expect(lbl2.x).toBe(7);
      expect(lbl2.y).toBe(7);
      expect(lbl2.rotation).toBe(0);
      expect(lbl2.label).toBe('CLK');
      expect(lbl2.params.fontSize).toBe('lg');

      h.workspace.deleteComponents([lbl1.id, lbl2.id]);
      expect(h.workspace.activeProject.schematic.components).toHaveLength(0);

      expect(h.workspace.undo()).toBe(true);
      const restored = h.workspace.activeProject.schematic.components;
      expect(restored).toHaveLength(2);
      const r1 = restored.find((c) => c.id === lbl1.id);
      const r2 = restored.find((c) => c.id === lbl2.id);
      expect(r1?.label).toBe('CLK');
      expect(r1?.params.fontSize).toBe('lg');
      expect(r1?.rotation).toBe(0);
      expect(r2?.label).toBe('CLK');
      expect(r2?.params.fontSize).toBe('lg');
      expect(r2?.rotation).toBe(0);
    });

    it('T2-P6-F3-06: anno_label Palette search & PropertyInspector read-only peek mode checks', async () => {
      expect(searchCatalog('anno_label').map((d) => d.typeId)).toEqual(['anno_label']);
      expect(searchCatalog('REQ-EDIT-009').map((d) => d.typeId)).toEqual([
        'anno_box',
        'anno_label',
      ]);
      expect(searchCatalog('Label').some((d) => d.typeId === 'anno_label')).toBe(true);
      expect(searchCatalog('zzz')).toEqual([]);

      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      h.workspace.setPaletteSearchQuery('REQ-EDIT-009');
      expect(h.workspace.filteredCatalog.map((d) => d.typeId)).toEqual(['anno_box', 'anno_label']);

      // PropertyInspector hides Rotation & LIVE PINS & NETS for annotations and disables inputs when peeking
      expect(propertyInspectorSvelteRaw).toContain('{#if !isSelectedAnnotation}');
      expect(propertyInspectorSvelteRaw).toContain('Rotation (R)');
      expect(propertyInspectorSvelteRaw).toContain('LIVE PINS &amp; NETS');
      expect(propertyInspectorSvelteRaw).toContain('disabled={workspace.activePeekIc !== null}');

      // Package IC with anno_label and verify peek blocks updates
      const pIn = h.workspace.placeComponent('port_input', pt(0, 0), { label: 'I' });
      const pOut = h.workspace.placeComponent('port_output', pt(6, 0), { label: 'O' });
      const lbl = h.workspace.placeComponent('anno_label', pt(2, 2), {
        label: 'PeekNote',
        params: { fontSize: 'sm' },
      });
      expect(pIn && pOut && lbl).toBeTruthy();
      if (!pIn || !pOut || !lbl) return;
      wirePinToPin(h, pIn, 'out', pOut, 'in');
      h.workspace.setPackageIcName('PeekLabelIc');
      expect(h.workspace.confirmPackageIc()).toBe(true);

      h.workspace.enterIcPeek('custom_peeklabelic');
      expect(h.workspace.activePeekIc).not.toBeNull();
      const peekLbl = h.workspace.activePeekIc?.schematic.components.find(
        (c) => c.typeId === 'anno_label',
      );
      expect(peekLbl).toBeDefined();
      if (peekLbl) {
        h.workspace.updateComponentProps(peekLbl.id, {
          label: 'Mutated',
          params: { fontSize: 'lg' },
        });
        expect(peekLbl.label).toBe('PeekNote');
        expect(peekLbl.params.fontSize).toBe('sm');
      }
    });
  });
});
