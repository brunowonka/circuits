import { Container } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ANNOTATION_CATALOG,
  type ComponentId,
  ComponentIdAllocator,
  type FlattenedNetlist,
  type GridX,
  type GridY,
  type LogicLevel,
  type PlacedComponent,
  asComponentId,
  asGridX,
  asGridY,
  asNodeId,
  asWireId,
  compileSchematic,
  createCustomIcRegistry,
  createEmptyProject,
  getAllCatalogDescriptors,
  getComponentDescriptor,
  getComponentPinWorldPositions,
  searchCatalog,
} from '../core';
import {
  type InteractionContext,
  type PixiApplicationLike,
  PixiSchematicRenderer,
  RENDERER_COLORS,
  type SchematicRendererCallbacks,
  type SchematicRendererState,
  SchematicScene,
  UNIT_PX,
  createCanvasInteractionController,
  createRendererAssets,
  destroyRendererAssets,
  getAnnotationBoxHeaderRect,
  getAnnotationResizeHandles,
  getComponentWorldBounds,
  hitTestCanvasPoint,
  marqueeSelect,
} from '../renderer';
import partsPaletteSvelteRaw from '../ui/components/PartsPalette.svelte?raw';
import pixiCanvasSvelteRaw from '../ui/components/PixiCanvas.svelte?raw';
import propertyInspectorSvelteRaw from '../ui/components/PropertyInspector.svelte?raw';
import { MockSimBackend, type SimBackend, createDefaultSimBackend } from '../worker';
import {
  type E2EWorkspaceHarness,
  assertComponentPinSignals,
  createE2EWorkspaceHarness,
  runWorkerTicksAndPoll,
} from './harness';

const activeHarnesses: E2EWorkspaceHarness[] = [];
const activeRenderers: PixiSchematicRenderer[] = [];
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
  readonly visible?: boolean;
  readonly rotation?: number;
  readonly x?: number;
  readonly y?: number;
}

function createFakePixiApp(): {
  readonly app: PixiApplicationLike;
  readonly stage: DisplayNodeLike;
} {
  const stageChildren: DisplayNodeLike[] = [];
  const stageObj = {
    children: stageChildren,
    addChild: (...items: DisplayNodeLike[]) => {
      stageChildren.push(...items);
      return items[0];
    },
    removeChild: (...items: DisplayNodeLike[]) => {
      for (const item of items) {
        const idx = stageChildren.indexOf(item);
        if (idx >= 0) stageChildren.splice(idx, 1);
      }
      return items[0];
    },
  };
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

  const app: PixiApplicationLike = {
    stage: stageObj as unknown as PixiApplicationLike['stage'],
    canvas,
    renderer: { resize: vi.fn() },
    init: vi.fn(async () => {}),
    render: vi.fn(),
    destroy: vi.fn(),
  };
  return { app, stage: stageObj };
}

function createMockHost(width = 1000, height = 700): HTMLElement {
  return {
    clientWidth: width,
    clientHeight: height,
    appendChild: vi.fn(),
  } as unknown as HTMLElement;
}

function makeRendererState(
  overrides: Partial<SchematicRendererState> = {},
): SchematicRendererState {
  return {
    components: [],
    wires: [],
    customIcs: new Map(),
    selectedComponentIds: [],
    selectedWireIds: [],
    compileDiagnostics: [],
    componentNodes: new Map(),
    wireNodes: new Map(),
    junctionPoints: [],
    nodeStates: new Uint8Array(64),
    activeNodeCount: 0,
    heldButtons: new Set<ComponentId>(),
    getPendingSwitchLevel: () => undefined,
    getPendingByteInput: () => undefined,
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

function walkDisplayTree(root: DisplayNodeLike, visit: (node: DisplayNodeLike) => void): void {
  visit(root);
  if (root.children !== undefined) {
    for (const child of root.children) {
      walkDisplayTree(child, visit);
    }
  }
}

function collectTexts(root: DisplayNodeLike): string[] {
  const texts: string[] = [];
  walkDisplayTree(root, (node) => {
    if (typeof node.text === 'string') {
      texts.push(node.text);
    }
  });
  return texts;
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

function makeBaseInteractionContext(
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
  while (activeRenderers.length > 0) {
    activeRenderers.pop()?.destroy();
  }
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

describe('Phase 6 Tier 1: Clock Sync & Visual Annotations Feature Coverage (18 Tests)', () => {
  // =========================================================================
  // F1: io_clock Global Tick(0) Phase Synchronization (6 tests)
  // =========================================================================
  describe('F1: io_clock Global Tick(0) Phase Synchronization', () => {
    it('T1-P6-F1-01: live io_clock creation at T > 0 syncs to Tick(0) phase across Low and High half-cycles', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const clk1 = h.workspace.placeComponent('io_clock', pt(0, 0), {
        params: { halfPeriodTicks: 10 },
      });
      const led1 = h.workspace.placeComponent('io_led', pt(6, 0));
      expect(clk1 && led1).toBeTruthy();
      if (!clk1 || !led1) return;

      wirePinToPin(h, clk1, 'out', led1, 'in');
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.tick).toBe(0n);
      assertComponentPinSignals(h.workspace, clk1.id, { out: 0 });

      // Advance to T = 15 (15/10 = 1 -> High half-cycle, 5 ticks remaining until edge at T = 20)
      await runWorkerTicksAndPoll(h, 15);
      expect(h.workspace.telemetry.tick).toBe(15n);
      assertComponentPinSignals(h.workspace, clk1.id, { out: 1 });

      // Live-place clk2 with identical H = 10 at T = 15
      const clk2 = h.workspace.placeComponent('io_clock', pt(0, 5), {
        params: { halfPeriodTicks: 10 },
      });
      const led2 = h.workspace.placeComponent('io_led', pt(6, 5));
      expect(clk2 && led2).toBeTruthy();
      if (!clk2 || !led2) return;

      wirePinToPin(h, clk2, 'out', led2, 'in');
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.tick).toBe(15n);
      assertComponentPinSignals(h.workspace, clk1.id, { out: 1 });
      assertComponentPinSignals(h.workspace, clk2.id, { out: 1 });

      // Step 5 ticks -> T = 20: both toggle 1 -> 0 simultaneously
      await runWorkerTicksAndPoll(h, 4);
      assertComponentPinSignals(h.workspace, clk1.id, { out: 1 });
      assertComponentPinSignals(h.workspace, clk2.id, { out: 1 });

      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.telemetry.tick).toBe(20n);
      assertComponentPinSignals(h.workspace, clk1.id, { out: 0 });
      assertComponentPinSignals(h.workspace, clk2.id, { out: 0 });

      // Live-place clk3 (H = 10) during Low half-cycle at T = 23 -> initializes Low, toggles at T = 30
      await runWorkerTicksAndPoll(h, 3);
      expect(h.workspace.telemetry.tick).toBe(23n);
      const clk3 = h.workspace.placeComponent('io_clock', pt(0, 10), {
        params: { halfPeriodTicks: 10 },
      });
      expect(clk3).toBeTruthy();
      if (!clk3) return;
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      assertComponentPinSignals(h.workspace, clk3.id, { out: 0 });

      await runWorkerTicksAndPoll(h, 7);
      expect(h.workspace.telemetry.tick).toBe(30n);
      assertComponentPinSignals(h.workspace, clk1.id, { out: 1 });
      assertComponentPinSignals(h.workspace, clk2.id, { out: 1 });
      assertComponentPinSignals(h.workspace, clk3.id, { out: 1 });
    });

    it('T1-P6-F1-02: running-simulation live creation matches post-Reset waveform tick-for-tick', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const clk1 = h.workspace.placeComponent('io_clock', pt(0, 0), {
        params: { halfPeriodTicks: 6 },
      });
      const led1 = h.workspace.placeComponent('io_led', pt(6, 0));
      expect(clk1 && led1).toBeTruthy();
      if (!clk1 || !led1) return;
      wirePinToPin(h, clk1, 'out', led1, 'in');
      await h.workspace.waitForWorkerSync();

      // Run actively at 1000 Hz (1 tick/ms) to T = 14 (14/6 = 2 -> Low, remaining = 4)
      await h.workspace.setTargetHz(1000);
      await h.workspace.setRunState(true);
      h.workerTransport.stepScheduledSlice(14);
      h.workspace.pollTelemetryNow();
      expect(h.workspace.isRunning).toBe(true);
      expect(h.workspace.telemetry.tick).toBe(14n);
      assertComponentPinSignals(h.workspace, clk1.id, { out: 0 });

      // Place clk2 -> led2 while simulation is actively running
      const clk2 = h.workspace.placeComponent('io_clock', pt(0, 5), {
        params: { halfPeriodTicks: 6 },
      });
      const led2 = h.workspace.placeComponent('io_led', pt(6, 5));
      expect(clk2 && led2).toBeTruthy();
      if (!clk2 || !led2) return;
      wirePinToPin(h, clk2, 'out', led2, 'in');
      await h.workspace.waitForWorkerSync();
      expect(h.workspace.isRunning).toBe(true);

      const liveWave1: LogicLevel[] = [];
      const liveWave2: LogicLevel[] = [];
      h.workspace.pollTelemetryNow();
      liveWave1.push(h.workspace.getComponentPinStates(clk1.id).out ?? 0);
      liveWave2.push(h.workspace.getComponentPinStates(clk2.id).out ?? 0);

      for (let step = 1; step <= 18; step++) {
        h.workerTransport.stepScheduledSlice(14 + step);
        h.workspace.pollTelemetryNow();
        const o1 = h.workspace.getComponentPinStates(clk1.id).out ?? 0;
        const o2 = h.workspace.getComponentPinStates(clk2.id).out ?? 0;
        liveWave1.push(o1);
        liveWave2.push(o2);
        expect(o2).toBe(o1);
      }

      // Reset to T = 0 and step the exact same 14 + 18 ticks to verify parity
      await h.workspace.reset();
      await runWorkerTicksAndPoll(h, 14);
      const resetWave1: LogicLevel[] = [];
      const resetWave2: LogicLevel[] = [];
      resetWave1.push(h.workspace.getComponentPinStates(clk1.id).out ?? 0);
      resetWave2.push(h.workspace.getComponentPinStates(clk2.id).out ?? 0);
      for (let step = 1; step <= 18; step++) {
        await runWorkerTicksAndPoll(h, 1);
        resetWave1.push(h.workspace.getComponentPinStates(clk1.id).out ?? 0);
        resetWave2.push(h.workspace.getComponentPinStates(clk2.id).out ?? 0);
      }

      expect(liveWave1).toEqual(resetWave1);
      expect(liveWave2).toEqual(resetWave2);
    });

    it('T1-P6-F1-03: duplicated (Cmd+D) io_clock syncs to global Tick(0) phase', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const clk1 = h.workspace.placeComponent('io_clock', pt(2, 2), {
        params: { halfPeriodTicks: 8 },
      });
      expect(clk1).toBeTruthy();
      if (!clk1) return;

      // Advance to T = 11 (11/8 = 1 -> High, remaining = 5)
      await runWorkerTicksAndPoll(h, 11);
      expect(h.workspace.telemetry.tick).toBe(11n);
      assertComponentPinSignals(h.workspace, clk1.id, { out: 1 });

      h.workspace.selectComponent(clk1.id);
      const duplicated = h.workspace.duplicateSelected();
      expect(duplicated).toHaveLength(1);
      const clk2 = duplicated[0];
      expect(clk2).toBeDefined();
      if (!clk2) return;

      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      assertComponentPinSignals(h.workspace, clk2.id, { out: 1 });

      // Step 5 ticks -> T = 16: both toggle 1 -> 0 simultaneously
      await runWorkerTicksAndPoll(h, 4);
      assertComponentPinSignals(h.workspace, clk1.id, { out: 1 });
      assertComponentPinSignals(h.workspace, clk2.id, { out: 1 });

      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.telemetry.tick).toBe(16n);
      assertComponentPinSignals(h.workspace, clk1.id, { out: 0 });
      assertComponentPinSignals(h.workspace, clk2.id, { out: 0 });
    });

    it('T1-P6-F1-04: undo-restored io_clock after tick advance re-syncs to current global tick', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const clk1 = h.workspace.placeComponent('io_clock', pt(0, 0), {
        params: { halfPeriodTicks: 10 },
      });
      expect(clk1).toBeTruthy();
      if (!clk1) return;

      // Advance 4 ticks -> T = 4 (Low)
      await runWorkerTicksAndPoll(h, 4);
      expect(h.workspace.telemetry.tick).toBe(4n);
      assertComponentPinSignals(h.workspace, clk1.id, { out: 0 });

      // Delete clock, advance 12 ticks to T = 16 (High half-cycle, remaining = 4 until T = 20)
      h.workspace.deleteComponents([clk1.id]);
      await runWorkerTicksAndPoll(h, 12);
      expect(h.workspace.telemetry.tick).toBe(16n);

      // Undo deletion -> restored component keeps original ComponentId, must re-sync to T = 16 (High)
      expect(h.workspace.undo()).toBe(true);
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.tick).toBe(16n);
      assertComponentPinSignals(h.workspace, clk1.id, { out: 1 });

      // Next edge at T = 20 (4 ticks later)
      await runWorkerTicksAndPoll(h, 3);
      assertComponentPinSignals(h.workspace, clk1.id, { out: 1 });
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.telemetry.tick).toBe(20n);
      assertComponentPinSignals(h.workspace, clk1.id, { out: 0 });
    });

    it('T1-P6-F1-05: downstream combinational and sequential propagation from High-synced clock on T and T+1', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const gateNot = h.workspace.placeComponent('gate_not', pt(10, 0));
      const ledNot = h.workspace.placeComponent('io_led', pt(16, 0));
      const swHigh = h.workspace.placeComponent('io_switch', pt(0, 10), {
        params: { defaultState: 1 },
      });
      const gateAnd = h.workspace.placeComponent('gate_and', pt(10, 10));
      const ledAnd = h.workspace.placeComponent('io_led', pt(16, 10));
      const ffD = h.workspace.placeComponent('ff_d', pt(10, 15));
      expect(swHigh && gateNot && ledNot && gateAnd && ledAnd && ffD).toBeTruthy();
      if (!swHigh || !gateNot || !ledNot || !gateAnd || !ledAnd || !ffD) return;

      wirePinToPin(h, gateNot, 'out', ledNot, 'in');
      // swHigh.out at (2, 11) -> gateAnd.a at (10, 11) (straight line, avoids gateAnd.b at (10, 12))
      wirePinToPin(h, swHigh, 'out', gateAnd, 'a');
      // Route swHigh.out -> ffD.d at (10, 16) via x = 4 so it never touches gateAnd.b at (10, 12)
      h.workspace.commitWireRoute([pt(2, 11), pt(4, 11), pt(4, 16), pt(10, 16)]);
      wirePinToPin(h, gateAnd, 'out', ledAnd, 'in');

      // Advance to T = 13: gateNot (floating in=0) settled to out=1; gateAnd (b=0) = 0; ffD q=0, q_bar=1
      await runWorkerTicksAndPoll(h, 13);
      expect(h.workspace.telemetry.tick).toBe(13n);
      assertComponentPinSignals(h.workspace, gateNot.id, { out: 1 });
      assertComponentPinSignals(h.workspace, gateAnd.id, { out: 0 });
      assertComponentPinSignals(h.workspace, ffD.id, { q: 0, q_bar: 1 });

      // Live-place clk (H = 10) at T = 13 -> 13/10 = 1 -> High (1), remaining = 7
      const clk = h.workspace.placeComponent('io_clock', pt(0, 4), {
        params: { halfPeriodTicks: 10 },
      });
      expect(clk).toBeTruthy();
      if (!clk) return;

      // clk.out at (2, 5) -> gateNot.in (10, 1), gateAnd.b (10, 12), ffD.clk (10, 17) via x = 6
      h.workspace.commitWireRoute([pt(2, 5), pt(6, 5), pt(6, 1), pt(10, 1)]);
      h.workspace.commitWireRoute([pt(6, 5), pt(6, 12), pt(10, 12)]);
      h.workspace.commitWireRoute([pt(6, 12), pt(6, 17), pt(10, 17)]);
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();

      // Immediately at T = 13 (before next tick): clk.out is High (1); downstream units have not evaluated yet
      expect(h.workspace.telemetry.tick).toBe(13n);
      assertComponentPinSignals(h.workspace, clk.id, { out: 1 });
      assertComponentPinSignals(h.workspace, gateNot.id, { in: 1, out: 1 });
      assertComponentPinSignals(h.workspace, gateAnd.id, { a: 1, b: 1, out: 0 });
      assertComponentPinSignals(h.workspace, ffD.id, { d: 1, clk: 1, q: 0, q_bar: 1 });

      // At T + 1 (T = 14): unit-delay propagation updates gateNot (1->0), gateAnd (0->1), and ffD (0->1 rising edge)
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.telemetry.tick).toBe(14n);
      assertComponentPinSignals(h.workspace, gateNot.id, { out: 0 });
      assertComponentPinSignals(h.workspace, gateAnd.id, { out: 1 });
      assertComponentPinSignals(h.workspace, ffD.id, { q: 1, q_bar: 0 });
    });

    it('T1-P6-F1-06: WasmSimBackend vs MockSimBackend bit-for-bit parity across live clock edits & Reset', async () => {
      const wasm = await createDefaultSimBackend();
      const mock = new MockSimBackend();
      activeBackends.push(wasm, mock);

      const alloc = new ComponentIdAllocator();
      const c1 = alloc.allocate();
      const c2 = alloc.allocate();
      const notId = alloc.allocate();
      const andId = alloc.allocate();

      const buildNetlist = (gen: number, h1: number, includeClk2: boolean): FlattenedNetlist => {
        const components: FlattenedNetlist['components'][number][] = [
          {
            id: c1,
            typeId: 'io_clock',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
            params: { halfPeriodTicks: h1 },
          },
          {
            id: notId,
            typeId: 'gate_not',
            inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
            params: {},
          },
        ];
        if (includeClk2) {
          components.push(
            {
              id: c2,
              typeId: 'io_clock',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
              params: { halfPeriodTicks: 5 },
            },
            {
              id: andId,
              typeId: 'gate_and',
              inputs: [
                { bitWidth: 1, nodes: [asNodeId(1)] },
                { bitWidth: 1, nodes: [asNodeId(2)] },
              ],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(3)] }],
              params: {},
            },
          );
        }
        return {
          schemaVersion: 1,
          netlistGeneration: gen,
          nodeCount: includeClk2 ? 4 : 2,
          components,
        };
      };

      const assertParity = (label: string): void => {
        expect(wasm.getCurrentTick(), `${label}: tick`).toBe(mock.getCurrentTick());
        expect(wasm.getNodeCount(), `${label}: nodeCount`).toBe(mock.getNodeCount());
        const count = wasm.getNodeCount();
        const wasmNodes = new Uint8Array(count);
        const mockNodes = new Uint8Array(count);
        wasm.copyNodeStatesTo(wasmNodes);
        mock.copyNodeStatesTo(mockNodes);
        expect(Array.from(wasmNodes), `${label}: nodeStates`).toEqual(Array.from(mockNodes));
      };

      const nl1 = JSON.stringify(buildNetlist(1, 5, false));
      expect(wasm.loadNetlist(nl1, 'coldReset', [], 64).ok).toBe(true);
      expect(mock.loadNetlist(nl1, 'coldReset', [], 64).ok).toBe(true);
      assertParity('initial');

      wasm.advanceTicks(7n);
      mock.advanceTicks(7n);
      assertParity('after 7 ticks');

      // Add clk2 (H=5) at T=7 (7/5=1 -> High, rem=3)
      const nl2 = JSON.stringify(buildNetlist(2, 5, true));
      expect(wasm.loadNetlist(nl2, 'preserveState', [], 64).ok).toBe(true);
      expect(mock.loadNetlist(nl2, 'preserveState', [], 64).ok).toBe(true);
      assertParity('add clk2 at T=7');

      const edgeWasm = wasm.stepClockEdge(1000n);
      const edgeMock = mock.stepClockEdge(1000n);
      expect(edgeWasm).toEqual(edgeMock);
      assertParity('after stepClockEdge');

      // Edit surviving clk1 H=5 -> 12
      const nl3 = JSON.stringify(buildNetlist(3, 12, true));
      expect(wasm.loadNetlist(nl3, 'preserveState', [], 64).ok).toBe(true);
      expect(mock.loadNetlist(nl3, 'preserveState', [], 64).ok).toBe(true);
      assertParity('edit clk1 H=12');

      for (let t = 0; t < 15; t++) {
        wasm.stepSingleTick();
        mock.stepSingleTick();
        assertParity(`step ${t + 1}`);
      }

      expect(wasm.reset([]).ok).toBe(true);
      expect(mock.reset([]).ok).toBe(true);
      assertParity('after reset');
    });
  });

  // =========================================================================
  // F2: anno_box Organizational Box (6 tests)
  // =========================================================================
  describe('F2: anno_box Visual Organizational Box', () => {
    it('T1-P6-F2-01: palette discovery, search & default placement contract', async () => {
      const descriptors = getAllCatalogDescriptors();
      const categories = descriptors.map((d) => d.category);
      const subcircuitIdx = categories.lastIndexOf('Subcircuit Ports');
      const annoIdx = categories.indexOf('Annotations');
      expect(annoIdx).toBeGreaterThan(subcircuitIdx);

      const boxDesc = getComponentDescriptor('anno_box');
      expect(boxDesc).toBeDefined();
      expect(boxDesc?.category).toBe('Annotations');
      expect(boxDesc?.name).toBe('Box');
      expect(boxDesc?.isAnnotation).toBe(true);
      expect(boxDesc?.inputs).toEqual([]);
      expect(boxDesc?.outputs).toEqual([]);
      expect(boxDesc?.defaultParams).toEqual({ width: 8, height: 6, lineStyle: 'dashed' });
      expect(ANNOTATION_CATALOG.find((d) => d.typeId === 'anno_box')?.reqId).toBe('REQ-EDIT-009');

      expect(searchCatalog('box').some((d) => d.typeId === 'anno_box')).toBe(true);
      expect(searchCatalog('annotations').some((d) => d.typeId === 'anno_box')).toBe(true);
      expect(partsPaletteSvelteRaw).toContain("'Annotations'");
      expect(partsPaletteSvelteRaw).toContain("item.typeId === 'anno_box'");

      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const box = h.workspace.placeComponent('anno_box', pt(4, 4));
      expect(box).toBeTruthy();
      if (!box) return;
      expect(box.typeId).toBe('anno_box');
      expect(box.rotation).toBe(0);
      expect(box.label).toBe('Group');
      expect(box.params).toEqual({ width: 8, height: 6, lineStyle: 'dashed' });
      expect(getComponentPinWorldPositions(box)).toEqual([]);
    });

    it('T1-P6-F2-02: anno_box has zero simulation effect in FlattenedNetlist and runtime', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const sw = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 0 },
      });
      const gate = h.workspace.placeComponent('gate_not', pt(6, 0));
      const led = h.workspace.placeComponent('io_led', pt(12, 0));
      expect(sw && gate && led).toBeTruthy();
      if (!sw || !gate || !led) return;
      wirePinToPin(h, sw, 'out', gate, 'in');
      wirePinToPin(h, gate, 'out', led, 'in');
      await h.workspace.waitForWorkerSync();

      const baselineNetlist = h.workspace.lastValidNetlist;
      const baselinePrimCount = h.workspace.lastValidPrimitiveCount;
      expect(baselineNetlist).not.toBeNull();
      if (!baselineNetlist) return;

      // Place multiple anno_box components overlapping the gates and wires
      const box1 = h.workspace.placeComponent('anno_box', pt(-1, -1), {
        label: 'Domain A',
        params: { width: 16, height: 6, lineStyle: 'dashed' },
      });
      const box2 = h.workspace.placeComponent('anno_box', pt(4, -2), {
        label: 'Overlay',
        params: { width: 10, height: 8, lineStyle: 'solid' },
      });
      expect(box1 && box2).toBeTruthy();
      if (!box1 || !box2) return;
      await h.workspace.waitForWorkerSync();

      const afterNetlist = h.workspace.lastValidNetlist;
      expect(afterNetlist).not.toBeNull();
      if (!afterNetlist) return;

      expect(afterNetlist.nodeCount).toBe(baselineNetlist.nodeCount);
      expect(afterNetlist.components).toEqual(baselineNetlist.components);
      expect(h.workspace.lastValidPrimitiveCount).toBe(baselinePrimCount);
      expect(h.workspace.getComponentPinNodes(box1.id)).toBeUndefined();
      expect(h.workspace.getComponentPinNodes(box2.id)).toBeUndefined();

      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, led.id, { in: 1 });
      h.workspace.toggleSwitch(sw.id);
      await runWorkerTicksAndPoll(h, 2);
      assertComponentPinSignals(h.workspace, led.id, { in: 0 });
    });

    it('T1-P6-F2-03: anno_box always renders in annotationBackLayer behind wires, junctions, components, labels', async () => {
      const stage = new Container();
      const assets = createRendererAssets();
      activeAssets.push(assets);
      const scene = new SchematicScene(stage, assets);
      activeScenes.push(scene);

      const box: PlacedComponent = {
        id: asComponentId(1),
        typeId: 'anno_box',
        x: asGridX(1),
        y: asGridY(1),
        rotation: 0,
        label: 'Control',
        params: { width: 10, height: 6, lineStyle: 'dashed' },
      };
      const gate: PlacedComponent = {
        id: asComponentId(2),
        typeId: 'gate_not',
        x: asGridX(3),
        y: asGridY(2),
        rotation: 0,
        label: 'INV',
        params: {},
      };
      const lbl: PlacedComponent = {
        id: asComponentId(3),
        typeId: 'anno_label',
        x: asGridX(3),
        y: asGridY(5),
        rotation: 0,
        label: 'Note',
        params: { fontSize: 'md' },
      };
      const wire = {
        id: asWireId('w1'),
        x1: asGridX(2),
        y1: asGridY(3),
        x2: asGridX(9),
        y2: asGridY(3),
        bitWidth: 1 as const,
      };

      scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 1000, height: 700 });
      scene.syncState({
        components: [box, gate, lbl],
        wires: [wire],
        customIcs: createCustomIcRegistry(),
        selectedComponentIds: [],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes: new Map(),
        wireNodes: new Map([[wire.id, asNodeId(0)]]),
        junctionPoints: [{ x: asGridX(3), y: asGridY(3), nodeId: asNodeId(0) }],
        gridVisible: true,
      });

      expect(scene.worldContainer.children).toEqual([
        scene.annotationBackLayer,
        scene.wireLayer,
        scene.junctionLayer,
        scene.componentLayer,
        scene.labelLayer,
        scene.overlayLayer,
      ]);
      expect(scene.annotationBackLayer.children).toHaveLength(1);
      expect(scene.wireLayer.children).toHaveLength(1);
      expect(scene.junctionLayer.children).toHaveLength(1);
      expect(scene.componentLayer.children).toHaveLength(1);

      const boxTexts = collectTexts(scene.annotationBackLayer);
      expect(boxTexts).toContain('Control');
      expect(collectTexts(scene.labelLayer)).toContain('Note');
    });

    it('T1-P6-F2-04: anno_box hollow-interior click pass-through and marquee border selection', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const box = h.workspace.placeComponent('anno_box', pt(2, 2), {
        label: 'Group',
        params: { width: 8, height: 6, lineStyle: 'dashed' },
      });
      const gate = h.workspace.placeComponent('gate_and', pt(5, 4));
      expect(box && gate).toBeTruthy();
      if (!box || !gate) return;

      const wirePtStart = pt(4, 7);
      const wirePtEnd = pt(8, 7);
      h.workspace.commitWireRoute([wirePtStart, wirePtEnd]);
      const wire = h.workspace.activeProject.schematic.wires[0];
      expect(wire).toBeDefined();
      if (!wire) return;

      const schematic = h.workspace.activeProject.schematic;
      const bounds = getComponentWorldBounds(box);
      const header = getAnnotationBoxHeaderRect(box);
      expect(header).not.toBeNull();

      // Click empty hollow interior at (9u, 3.5u) -> outside header and far from borders -> null
      const interiorHit = hitTestCanvasPoint(9 * UNIT_PX, 3.5 * UNIT_PX, schematic, 1.0);
      expect(interiorHit).toBeNull();

      // Click enclosed gate -> selects gate, not box
      const gateBounds = getComponentWorldBounds(gate);
      const gateHit = hitTestCanvasPoint(
        (gateBounds.minX + gateBounds.maxX) / 2,
        (gateBounds.minY + gateBounds.maxY) / 2,
        schematic,
        1.0,
      );
      expect(gateHit?.kind).toBe('component');
      if (gateHit?.kind === 'component') {
        expect(gateHit.component.id).toBe(gate.id);
      }

      // Marquee strictly inside empty interior covering gate & wire -> does NOT select anno_box
      const innerMarquee = marqueeSelect(
        {
          minX: bounds.minX + 48,
          minY: bounds.minY + 40,
          maxX: bounds.maxX - 10,
          maxY: bounds.maxY - 10,
        },
        schematic,
      );
      expect(innerMarquee.componentIds).toContain(gate.id);
      expect(innerMarquee.componentIds).not.toContain(box.id);
      expect(innerMarquee.wireIds).toContain(wire.id);

      // Click right border edge -> selects anno_box
      const borderHit = hitTestCanvasPoint(bounds.maxX, bounds.minY + 60, schematic, 1.0);
      expect(borderHit?.kind).toBe('component');
      if (borderHit?.kind === 'component') {
        expect(borderHit.component.id).toBe(box.id);
      }

      // Click top-left header label -> selects anno_box
      if (header !== null) {
        const headerHit = hitTestCanvasPoint(
          (header.minX + header.maxX) / 2,
          (header.minY + header.maxY) / 2,
          schematic,
          1.0,
        );
        expect(headerHit?.kind).toBe('component');
        if (headerHit?.kind === 'component') {
          expect(headerHit.component.id).toBe(box.id);
        }
      }

      // Marquee crossing right border edge -> selects anno_box
      const borderMarquee = marqueeSelect(
        {
          minX: bounds.maxX - 8,
          minY: bounds.minY + 40,
          maxX: bounds.maxX + 20,
          maxY: bounds.minY + 80,
        },
        schematic,
      );
      expect(borderMarquee.componentIds).toContain(box.id);
    });

    it('T1-P6-F2-05: anno_box 4-corner resize (SE, NW, NE, SW) commits atomic Undo/Redo steps', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const box = h.workspace.placeComponent('anno_box', pt(10, 10), {
        params: { width: 8, height: 6, lineStyle: 'dashed' },
      });
      expect(box).toBeTruthy();
      if (!box) return;

      const controller = createCanvasInteractionController(makeBaseInteractionContext(h));
      expect(pixiCanvasSvelteRaw).toContain('onResizeAnnotationBox');

      const dragCorner = (
        corner: 'nw' | 'ne' | 'sw' | 'se',
        dxGrid: number,
        dyGrid: number,
      ): void => {
        const currentBox = h.workspace.activeProject.schematic.components.find(
          (c) => c.id === box.id,
        );
        if (!currentBox) throw new Error('Box missing');
        controller.updateContext(makeBaseInteractionContext(h));
        const handles = getAnnotationResizeHandles(currentBox);
        const handle = handles.find((item) => item.corner === corner);
        if (!handle) throw new Error(`Missing handle ${corner}`);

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
        const resizeEffect = effects.find((e) => e.type === 'resize-annotation-box');
        expect(resizeEffect).toBeDefined();
        if (resizeEffect?.type === 'resize-annotation-box') {
          h.workspace.updateComponentProps(resizeEffect.componentId, {
            x: resizeEffect.x,
            y: resizeEffect.y,
            params: { width: resizeEffect.width, height: resizeEffect.height },
          });
        }
      };

      const getBoxGeom = () => {
        const current = h.workspace.activeProject.schematic.components.find((c) => c.id === box.id);
        return current
          ? {
              x: current.x,
              y: current.y,
              w: current.params.width,
              h: current.params.height,
            }
          : null;
      };

      // SE (+2, +3): (10,10,8,6) -> (10,10,10,9)
      dragCorner('se', 2, 3);
      expect(getBoxGeom()).toEqual({ x: 10, y: 10, w: 10, h: 9 });

      // NW (-1, -2): (10,10,10,9) -> (9,8,11,11)
      dragCorner('nw', -1, -2);
      expect(getBoxGeom()).toEqual({ x: 9, y: 8, w: 11, h: 11 });

      // NE (+1, +1): (9,8,11,11) -> (9,9,12,10)
      dragCorner('ne', 1, 1);
      expect(getBoxGeom()).toEqual({ x: 9, y: 9, w: 12, h: 10 });

      // SW (+1, -1): (9,9,12,10) -> (10,9,11,9)
      dragCorner('sw', 1, -1);
      expect(getBoxGeom()).toEqual({ x: 10, y: 9, w: 11, h: 9 });

      expect(h.workspace.undo()).toBe(true);
      expect(getBoxGeom()).toEqual({ x: 9, y: 9, w: 12, h: 10 });
      expect(h.workspace.undo()).toBe(true);
      expect(getBoxGeom()).toEqual({ x: 9, y: 8, w: 11, h: 11 });
      expect(h.workspace.undo()).toBe(true);
      expect(getBoxGeom()).toEqual({ x: 10, y: 10, w: 10, h: 9 });
      expect(h.workspace.undo()).toBe(true);
      expect(getBoxGeom()).toEqual({ x: 10, y: 10, w: 8, h: 6 });

      expect(h.workspace.redo()).toBe(true);
      expect(getBoxGeom()).toEqual({ x: 10, y: 10, w: 10, h: 9 });
      controller.dispose();
    });

    it('T1-P6-F2-06: anno_box lineStyle (dashed/solid), label edit & schemaVersion 1 persistence round-trip', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const box = h.workspace.placeComponent('anno_box', pt(3, 5), {
        label: 'Initial',
        params: { width: 8, height: 6, lineStyle: 'dashed' },
      });
      expect(box).toBeTruthy();
      if (!box) return;

      expect(propertyInspectorSvelteRaw).toContain('Line Style');
      expect(propertyInspectorSvelteRaw).toContain("value: 'solid'");
      expect(propertyInspectorSvelteRaw).toContain("value: 'dashed'");

      h.workspace.updateComponentProps(box.id, {
        label: 'ALU Stage',
        params: { width: 12, height: 8, lineStyle: 'solid' },
      });
      const updated = h.workspace.activeProject.schematic.components.find((c) => c.id === box.id);
      expect(updated?.label).toBe('ALU Stage');
      expect(updated?.params).toEqual({ width: 12, height: 8, lineStyle: 'solid' });

      expect(await h.workspace.saveActiveProject('indexeddb')).toBe(true);
      const bundle = await h.workspace.exportProjectBundle();
      expect(bundle).not.toBeNull();
      if (!bundle) return;

      const h2 = await makeHarness({ manualStepping: true, autoStartPolling: false });
      await h2.workspace.requestImportBundle(bundle.jsonText, 'localstorage');
      const restored = h2.workspace.activeProject.schematic.components.find(
        (c) => c.typeId === 'anno_box',
      );
      expect(restored).toBeDefined();
      expect(restored?.x).toBe(3);
      expect(restored?.y).toBe(5);
      expect(restored?.rotation).toBe(0);
      expect(restored?.label).toBe('ALU Stage');
      expect(restored?.params).toEqual({ width: 12, height: 8, lineStyle: 'solid' });
      expect(h2.workspace.activeProject.schemaVersion).toBe(1);
    });
  });

  // =========================================================================
  // F3: anno_label Floating Label (6 tests)
  // =========================================================================
  describe('F3: anno_label Floating Label', () => {
    it('T1-P6-F3-01: palette discovery, search & default placement contract', async () => {
      const labelDesc = getComponentDescriptor('anno_label');
      expect(labelDesc).toBeDefined();
      expect(labelDesc?.category).toBe('Annotations');
      expect(labelDesc?.name).toBe('Label');
      expect(labelDesc?.gridWidth).toBe(4);
      expect(labelDesc?.gridHeight).toBe(1);
      expect(labelDesc?.isAnnotation).toBe(true);
      expect(labelDesc?.inputs).toEqual([]);
      expect(labelDesc?.outputs).toEqual([]);
      expect(labelDesc?.defaultParams).toEqual({ fontSize: 'md' });
      expect(ANNOTATION_CATALOG.find((d) => d.typeId === 'anno_label')?.reqId).toBe('REQ-EDIT-009');

      expect(searchCatalog('label').some((d) => d.typeId === 'anno_label')).toBe(true);
      expect(searchCatalog('annotations').some((d) => d.typeId === 'anno_label')).toBe(true);
      expect(partsPaletteSvelteRaw).toContain("item.typeId === 'anno_label'");

      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const lbl = h.workspace.placeComponent('anno_label', pt(6, 3));
      expect(lbl).toBeTruthy();
      if (!lbl) return;
      expect(lbl.rotation).toBe(0);
      expect(lbl.label).toBe('Label');
      expect(lbl.params).toEqual({ fontSize: 'md' });
      expect(getComponentPinWorldPositions(lbl)).toEqual([]);
    });

    it('T1-P6-F3-02: anno_label has zero simulation effect during live simulation', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const clk = h.workspace.placeComponent('io_clock', pt(0, 0), {
        params: { halfPeriodTicks: 3 },
      });
      const led = h.workspace.placeComponent('io_led', pt(6, 0));
      expect(clk && led).toBeTruthy();
      if (!clk || !led) return;
      wirePinToPin(h, clk, 'out', led, 'in');
      await h.workspace.waitForWorkerSync();

      const beforeNetlist = h.workspace.lastValidNetlist;
      expect(beforeNetlist).not.toBeNull();
      if (!beforeNetlist) return;

      const lbl = h.workspace.placeComponent('anno_label', pt(2, 0), {
        label: 'CLK_NET',
        params: { fontSize: 'lg' },
      });
      expect(lbl).toBeTruthy();
      if (!lbl) return;
      await h.workspace.waitForWorkerSync();

      const afterNetlist = h.workspace.lastValidNetlist;
      expect(afterNetlist?.nodeCount).toBe(beforeNetlist.nodeCount);
      expect(afterNetlist?.components).toEqual(beforeNetlist.components);
      expect(h.workspace.getComponentPinNodes(lbl.id)).toBeUndefined();

      await runWorkerTicksAndPoll(h, 3);
      assertComponentPinSignals(h.workspace, clk.id, { out: 1 });
      assertComponentPinSignals(h.workspace, led.id, { in: 1 });
    });

    it('T1-P6-F3-03: anno_label renders in labelLayer above annotationBackLayer & wireLayer at 0deg', async () => {
      const { app, stage } = createFakePixiApp();
      const callbacks: SchematicRendererCallbacks = {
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
        onStepByteInput: vi.fn(),
      };
      const renderer = new PixiSchematicRenderer(callbacks, {
        createApplication: () => app,
      });
      activeRenderers.push(renderer);
      await renderer.init(createMockHost(1000, 700));
      renderer.setZoomPercent(100);

      const box: PlacedComponent = {
        id: asComponentId(1),
        typeId: 'anno_box',
        x: asGridX(1),
        y: asGridY(1),
        rotation: 0,
        label: 'Section',
        params: { width: 10, height: 6, lineStyle: 'dashed' },
      };
      const lbl: PlacedComponent = {
        id: asComponentId(2),
        typeId: 'anno_label',
        x: asGridX(3),
        y: asGridY(3),
        rotation: 0,
        label: 'Clock Bus',
        params: { fontSize: 'lg' },
      };
      const wire = {
        id: asWireId('w_bus'),
        x1: asGridX(2),
        y1: asGridY(3),
        x2: asGridX(12),
        y2: asGridY(3),
        bitWidth: 1 as const,
      };

      renderer.syncState(
        makeRendererState({
          components: [box, lbl],
          wires: [wire],
          selectedComponentIds: [lbl.id],
          wireNodes: new Map([[wire.id, asNodeId(0)]]),
        }),
      );

      const worldContainer = stage.children?.[1];
      const annoBack = worldContainer?.children?.[0];
      const wireLayer = worldContainer?.children?.[1];
      const labelLayer = worldContainer?.children?.[4];
      expect(annoBack?.children).toHaveLength(1);
      expect(wireLayer?.children).toHaveLength(1);
      expect(labelLayer?.children).toHaveLength(2);

      const labelNode = labelLayer?.children?.[1];
      expect(labelNode).toBeDefined();
      if (labelNode) {
        const textNodes = collectTextNodes(labelNode);
        expect(textNodes.map((n) => n.text)).toContain('Clock Bus');
        expect(textNodes[0]?.tint).toBe(RENDERER_COLORS.annoLabelSelected);
        expect(textNodes[0]?.rotation ?? 0).toBe(0);
      }
    });

    it('T1-P6-F3-04: anno_label fontSize (sm/md/lg) & Text Inspector edits + Undo/Redo + bounds scaling', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const lbl = h.workspace.placeComponent('anno_label', pt(4, 4));
      expect(lbl).toBeTruthy();
      if (!lbl) return;

      expect(propertyInspectorSvelteRaw).toContain('Text Size');
      expect(propertyInspectorSvelteRaw).toContain("value: 'sm'");
      expect(propertyInspectorSvelteRaw).toContain("value: 'md'");
      expect(propertyInspectorSvelteRaw).toContain("value: 'lg'");

      h.workspace.updateComponentProps(lbl.id, {
        label: 'Control Path',
        params: { fontSize: 'sm' },
      });
      const smComp = h.workspace.activeProject.schematic.components.find((c) => c.id === lbl.id);
      expect(smComp).toBeDefined();
      if (!smComp) return;
      const smBounds = getComponentWorldBounds(smComp);

      h.workspace.updateComponentProps(lbl.id, {
        params: { fontSize: 'lg' },
      });
      const lgComp = h.workspace.activeProject.schematic.components.find((c) => c.id === lbl.id);
      expect(lgComp).toBeDefined();
      if (!lgComp) return;
      const lgBounds = getComponentWorldBounds(lgComp);

      expect(lgBounds.maxX - lgBounds.minX).toBeGreaterThan(smBounds.maxX - smBounds.minX);
      expect(lgComp.label).toBe('Control Path');
      expect(lgComp.params.fontSize).toBe('lg');

      expect(h.workspace.undo()).toBe(true);
      const undo1 = h.workspace.activeProject.schematic.components.find((c) => c.id === lbl.id);
      expect(undo1?.params.fontSize).toBe('sm');

      expect(h.workspace.undo()).toBe(true);
      const undo2 = h.workspace.activeProject.schematic.components.find((c) => c.id === lbl.id);
      expect(undo2?.label).toBe('Label');
      expect(undo2?.params.fontSize).toBe('md');

      expect(h.workspace.redo()).toBe(true);
      expect(h.workspace.redo()).toBe(true);
      const redone = h.workspace.activeProject.schematic.components.find((c) => c.id === lbl.id);
      expect(redone?.label).toBe('Control Path');
      expect(redone?.params.fontSize).toBe('lg');
    });

    it('T1-P6-F3-05: anno_label hit-testing priority (wire > anno_label > anno_box) & marquee selection', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const box = h.workspace.placeComponent('anno_box', pt(2, 2), {
        label: 'HeaderOverlap',
        params: { width: 10, height: 6, lineStyle: 'dashed' },
      });
      const lbl = h.workspace.placeComponent('anno_label', pt(2, 2), {
        label: 'TopLabel',
        params: { fontSize: 'md' },
      });
      expect(box && lbl).toBeTruthy();
      if (!box || !lbl) return;

      // Wire passing through (2, 2.5? no, grid integer y=2 from x=5..10) overlapping anno_label top edge
      h.workspace.commitWireRoute([pt(5, 2), pt(10, 2)]);
      const wire = h.workspace.activeProject.schematic.wires[0];
      expect(wire).toBeDefined();
      if (!wire) return;

      const schematic = h.workspace.activeProject.schematic;
      // At (5.5u, 2u): wire overlaps anno_label -> wire wins
      const wireHit = hitTestCanvasPoint(5.5 * UNIT_PX, 2 * UNIT_PX, schematic, 1.0);
      expect(wireHit?.kind).toBe('wire');
      if (wireHit?.kind === 'wire') {
        expect(wireHit.wire.id).toBe(wire.id);
      }

      // At (2.5u, 2.5u): overlaps both anno_label and anno_box header -> anno_label wins
      const labelHit = hitTestCanvasPoint(2.5 * UNIT_PX, 2.5 * UNIT_PX, schematic, 1.0);
      expect(labelHit?.kind).toBe('component');
      if (labelHit?.kind === 'component') {
        expect(labelHit.component.id).toBe(lbl.id);
      }

      // Marquee strictly inside anno_label bounds near (3u, 2.5u) where box interior is hollow -> selects anno_label
      const lblBounds = getComponentWorldBounds(lbl);
      const marquee = marqueeSelect(
        {
          minX: lblBounds.minX + 30,
          minY: lblBounds.minY + 10,
          maxX: lblBounds.minX + 60,
          maxY: lblBounds.minY + 20,
        },
        schematic,
      );
      expect(marquee.componentIds).toContain(lbl.id);
    });

    it('T1-P6-F3-06: anno_label 0deg rotation lock & schemaVersion 1 persistence round-trip', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const lbl = h.workspace.placeComponent('anno_label', pt(7, 9), {
        label: 'Reset Domain',
        params: { fontSize: 'sm' },
      });
      expect(lbl).toBeTruthy();
      if (!lbl) return;

      h.workspace.selectComponent(lbl.id);
      const undoCountBeforeRotate = h.workspace.canUndo;
      h.workspace.rotateSelectedOrGhost(90);
      const afterRotate = h.workspace.activeProject.schematic.components.find(
        (c) => c.id === lbl.id,
      );
      expect(afterRotate?.rotation).toBe(0);
      expect(h.workspace.canUndo).toBe(undoCountBeforeRotate);

      // Update label so we can save & export
      h.workspace.updateComponentProps(lbl.id, {
        label: 'Clock Domain B',
        params: { fontSize: 'lg' },
      });
      const bundle = await h.workspace.exportProjectBundle();
      expect(bundle).not.toBeNull();
      if (!bundle) return;

      const h2 = await makeHarness({ manualStepping: true, autoStartPolling: false });
      await h2.workspace.requestImportBundle(bundle.jsonText, 'indexeddb');
      const restored = h2.workspace.activeProject.schematic.components.find(
        (c) => c.typeId === 'anno_label',
      );
      expect(restored).toBeDefined();
      expect(restored?.x).toBe(7);
      expect(restored?.y).toBe(9);
      expect(restored?.rotation).toBe(0);
      expect(restored?.label).toBe('Clock Domain B');
      expect(restored?.params).toEqual({ fontSize: 'lg' });
      expect(h2.workspace.activeProject.schemaVersion).toBe(1);
    });
  });
});
