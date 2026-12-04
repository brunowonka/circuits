import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_CATALOG,
  type ComponentId,
  ComponentIdAllocator,
  type ComponentParams,
  type DisplayRadix,
  type FlattenedNetlist,
  type GridX,
  type GridY,
  LED_COLOR_TOKENS,
  type LedColor,
  type LogicLevel,
  type PlacedComponent,
  type SchematicDocument,
  asComponentId,
  asGridX,
  asGridY,
  asNodeId,
  compileSchematic,
  createEmptyProject,
  formatByteValue,
  getAllCatalogDescriptors,
  getComponentDescriptor,
  getComponentPinWorldPositions,
  getDefaultParams,
  rgb332ToColor,
  rgb332ToRgb,
  searchCatalog,
} from '../core';
import {
  type PixiApplicationLike,
  PixiSchematicRenderer,
  RENDERER_ALPHAS,
  RENDERER_LED_COLORS,
  type SchematicRendererCallbacks,
  type SchematicRendererState,
  UNIT_PX,
  createCanvasInteractionController,
  hitTestCanvasPoint,
} from '../renderer';
import partsPaletteSvelteRaw from '../ui/components/PartsPalette.svelte?raw';
import propertyInspectorSvelteRaw from '../ui/components/PropertyInspector.svelte?raw';
import {
  INPUT_KIND_BYTE_SET,
  type MainToWorkerMessage,
  SimulationClient,
  type WorkerToMainMessage,
} from '../worker';
import {
  type E2EWorkspaceHarness,
  assertComponentPinSignals,
  createE2EWorkspaceHarness,
  readSabNodeLogicLevel,
  runWorkerTicksAndPoll,
} from './harness';
import { InMemoryWorkerTransport } from './mocks';

const activeHarnesses: E2EWorkspaceHarness[] = [];
const activeClients: SimulationClient[] = [];
const activeTransports: InMemoryWorkerTransport[] = [];
const activeRenderers: PixiSchematicRenderer[] = [];

async function makeHarness(
  options?: Parameters<typeof createE2EWorkspaceHarness>[0],
): Promise<E2EWorkspaceHarness> {
  const h = await createE2EWorkspaceHarness(options);
  activeHarnesses.push(h);
  return h;
}

async function makeClient(
  options: {
    readonly initialMaxNodes?: number;
    readonly ringCapacity?: number;
    readonly manualStepping?: boolean;
    readonly onMainToWorker?: (msg: MainToWorkerMessage) => void;
    readonly onWorkerToMain?: (msg: WorkerToMainMessage) => void;
  } = {},
): Promise<{
  readonly client: SimulationClient;
  readonly transport: InMemoryWorkerTransport;
}> {
  vi.stubGlobal('crossOriginIsolated', true);
  vi.stubGlobal('isSecureContext', true);
  const transport = new InMemoryWorkerTransport({
    manualStepping: options.manualStepping ?? false,
    ...(options.onMainToWorker !== undefined ? { onMainToWorker: options.onMainToWorker } : {}),
    ...(options.onWorkerToMain !== undefined ? { onWorkerToMain: options.onWorkerToMain } : {}),
  });
  activeTransports.push(transport);
  const client = new SimulationClient({
    workerFactory: () => transport,
    strictIsolation: true,
    ...(options.initialMaxNodes !== undefined ? { initialMaxNodes: options.initialMaxNodes } : {}),
    ...(options.ringCapacity !== undefined ? { ringCapacity: options.ringCapacity } : {}),
  });
  activeClients.push(client);
  await client.init();
  return { client, transport };
}

function pt(x: number, y: number): { readonly x: GridX; readonly y: GridY } {
  return { x: asGridX(x), y: asGridY(y) };
}

function makeComp(
  id: number,
  typeId: PlacedComponent['typeId'],
  x: number,
  y: number,
  options: {
    readonly label?: string;
    readonly params?: ComponentParams;
  } = {},
): PlacedComponent {
  return {
    id: asComponentId(id),
    typeId,
    x: asGridX(x),
    y: asGridY(y),
    rotation: 0,
    label: options.label ?? '',
    params: options.params ?? getDefaultParams(typeId),
  };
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

function wireBusPins(
  h: E2EWorkspaceHarness,
  fromComp: PlacedComponent,
  fromPinNames: readonly string[],
  toComp: PlacedComponent,
  toPinNames: readonly string[],
): void {
  if (fromPinNames.length !== toPinNames.length) {
    throw new Error('Pin bus lengths must match.');
  }
  for (let i = 0; i < fromPinNames.length; i++) {
    const fromName = fromPinNames[i];
    const toName = toPinNames[i];
    if (fromName !== undefined && toName !== undefined) {
      wirePinToPin(h, fromComp, fromName, toComp, toName);
    }
  }
}

function readByteFromPins(
  h: E2EWorkspaceHarness,
  componentId: ComponentId,
  pinNames: readonly string[],
): number {
  const states = h.workspace.getComponentPinStates(componentId);
  let byte = 0;
  for (let i = 0; i < pinNames.length; i++) {
    const name = pinNames[i];
    if (name === undefined) continue;
    const level = states[name];
    if (level === undefined) {
      throw new Error(`Missing pin "${name}" on component #${componentId}.`);
    }
    byte |= level << i;
  }
  return byte;
}

const OUT8_PINS = ['out0', 'out1', 'out2', 'out3', 'out4', 'out5', 'out6', 'out7'] as const;
const D8_PINS = ['d0', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7'] as const;
const Q8_PINS = ['q0', 'q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7'] as const;
const A8_PINS = ['a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7'] as const;
const B8_PINS = ['b0', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7'] as const;
const SUM8_PINS = ['sum0', 'sum1', 'sum2', 'sum3', 'sum4', 'sum5', 'sum6', 'sum7'] as const;
const SEG7_PINS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'dp'] as const;
const CLED_PINS = ['b0', 'b1', 'g0', 'g1', 'g2', 'r0', 'r1', 'r2'] as const;
const SCOPE8_PINS = ['in0', 'in1', 'in2', 'in3', 'in4', 'in5', 'in6', 'in7'] as const;

interface DisplayNodeLike {
  readonly children?: readonly DisplayNodeLike[];
  readonly text?: string;
  readonly tint?: number;
  readonly alpha?: number;
  readonly visible?: boolean;
  readonly blendMode?: string;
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
    onStepByteInput: vi.fn(),
  };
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

async function createTestRenderer(): Promise<{
  readonly renderer: PixiSchematicRenderer;
  readonly stage: DisplayNodeLike;
}> {
  const { app, stage } = createFakePixiApp();
  const renderer = new PixiSchematicRenderer(createRendererCallbacks(), {
    createApplication: () => app,
  });
  activeRenderers.push(renderer);
  await renderer.init(createMockHost(1000, 700));
  renderer.setZoomPercent(100);
  return { renderer, stage };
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

function getComponentLayerNodes(stage: DisplayNodeLike): readonly DisplayNodeLike[] {
  const worldContainer = stage.children?.[1];
  // SchematicScene layers inside worldContainer: annotationBack (0), wires (1), junctions (2), components (3), labels (4)
  const componentLayer = worldContainer?.children?.[3];
  return componentLayer?.children ?? [];
}

function getLabelLayerNodes(stage: DisplayNodeLike): readonly DisplayNodeLike[] {
  const worldContainer = stage.children?.[1];
  const labelLayer = worldContainer?.children?.[4];
  return labelLayer?.children ?? [];
}

function collectComponentTexts(stage: DisplayNodeLike, index: number): string[] {
  const texts: string[] = [];
  const compNode = getComponentLayerNodes(stage)[index];
  if (compNode) texts.push(...collectTexts(compNode));
  const labelNode = getLabelLayerNodes(stage)[index];
  if (labelNode) texts.push(...collectTexts(labelNode));
  return texts;
}

afterEach(() => {
  while (activeRenderers.length > 0) {
    activeRenderers.pop()?.destroy();
  }
  while (activeHarnesses.length > 0) {
    activeHarnesses.pop()?.dispose();
  }
  while (activeClients.length > 0) {
    activeClients.pop()?.dispose();
  }
  while (activeTransports.length > 0) {
    activeTransports.pop()?.terminate();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Phase 5 Tier 1: COMP-011..COMP-021 Feature Coverage (56 Tests)', () => {
  // =========================================================================
  // COMP-011: ff_d (5 tests)
  // =========================================================================
  describe('COMP-011: ff_d (D Flip-Flop)', () => {
    it('T1-P5-FFD-01: catalog & pin contract matches Sequential 3x3 spec and palette order', () => {
      const desc = getComponentDescriptor('ff_d');
      expect(desc).toBeDefined();
      expect(desc?.category).toBe('Sequential');
      expect(desc?.gridWidth).toBe(3);
      expect(desc?.gridHeight).toBe(3);
      expect(desc?.defaultParams).toEqual({});
      expect(desc?.inputs).toEqual([
        { name: 'd', direction: 'input', index: 0, bitWidth: 1, localX: 0, localY: 1 },
        { name: 'clk', direction: 'input', index: 1, bitWidth: 1, localX: 0, localY: 2 },
      ]);
      expect(desc?.outputs).toEqual([
        { name: 'q', direction: 'output', index: 0, bitWidth: 1, localX: 3, localY: 1 },
        { name: 'q_bar', direction: 'output', index: 1, bitWidth: 1, localX: 3, localY: 2 },
      ]);

      const sequentialIds = getAllCatalogDescriptors()
        .filter((d) => d.category === 'Sequential')
        .map((d) => d.typeId);
      expect(sequentialIds).toEqual([
        'ff_d',
        'ff_sr',
        'ff_jk',
        'ff_t',
        'seq_latch_8',
        'seq_counter_8',
        'seq_roll_latch_8',
        'seq_reg_8',
        'seq_reg_4',
        'seq_pc_8',
        'seq_regfile_4x8',
        'seq_ring_4',
      ]);
      expect(searchCatalog('D Flip-Flop').some((d) => d.typeId === 'ff_d')).toBe(true);
      expect(partsPaletteSvelteRaw).toContain('Sequential');
    });

    it('T1-P5-FFD-02: Tick(0) -> Tick(1) settles to q=0, q_bar=1 when clk=0', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const swD = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 0 },
      });
      const swClk = h.workspace.placeComponent('io_switch', pt(0, 4), {
        params: { defaultState: 0 },
      });
      const ffd = h.workspace.placeComponent('ff_d', pt(6, 1));
      expect(swD && swClk && ffd).toBeTruthy();
      if (!swD || !swClk || !ffd) return;

      wirePinToPin(h, swD, 'out', ffd, 'd');
      wirePinToPin(h, swClk, 'out', ffd, 'clk');
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();

      expect(h.workspace.telemetry.tick).toBe(0n);
      assertComponentPinSignals(h.workspace, ffd.id, { q: 0, q_bar: 0 });

      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.telemetry.tick).toBe(1n);
      assertComponentPinSignals(h.workspace, ffd.id, { q: 0, q_bar: 1 });
    });

    it('T1-P5-FFD-03: rising clk edge latches d=1 -> q=1, q_bar=0 in 1 tick', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const swD = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 0 },
      });
      const swClk = h.workspace.placeComponent('io_switch', pt(0, 4), {
        params: { defaultState: 0 },
      });
      const ffd = h.workspace.placeComponent('ff_d', pt(6, 1));
      expect(swD && swClk && ffd).toBeTruthy();
      if (!swD || !swClk || !ffd) return;

      wirePinToPin(h, swD, 'out', ffd, 'd');
      wirePinToPin(h, swClk, 'out', ffd, 'clk');
      await runWorkerTicksAndPoll(h, 1);

      h.workspace.toggleSwitch(swD.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffd.id, { d: 1, clk: 0, q: 0, q_bar: 1 });

      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffd.id, { d: 1, clk: 1, q: 1, q_bar: 0 });
    });

    it('T1-P5-FFD-04: rising clk edge latches d=0 -> q=0, q_bar=1 in 1 tick', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const swD = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 1 },
      });
      const swClk = h.workspace.placeComponent('io_switch', pt(0, 4), {
        params: { defaultState: 0 },
      });
      const ffd = h.workspace.placeComponent('ff_d', pt(6, 1));
      expect(swD && swClk && ffd).toBeTruthy();
      if (!swD || !swClk || !ffd) return;

      wirePinToPin(h, swD, 'out', ffd, 'd');
      wirePinToPin(h, swClk, 'out', ffd, 'clk');
      await runWorkerTicksAndPoll(h, 1);

      // Latch d=1
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffd.id, { q: 1, q_bar: 0 });

      // Return clk=0, set d=0, then rising edge latches d=0
      h.workspace.toggleSwitch(swClk.id);
      h.workspace.toggleSwitch(swD.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffd.id, { q: 1, q_bar: 0 });

      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffd.id, { d: 0, clk: 1, q: 0, q_bar: 1 });
    });

    it('T1-P5-FFD-05: holds q when clk stays 1 or 0 while d changes', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const swD = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 1 },
      });
      const swClk = h.workspace.placeComponent('io_switch', pt(0, 4), {
        params: { defaultState: 0 },
      });
      const ffd = h.workspace.placeComponent('ff_d', pt(6, 1));
      expect(swD && swClk && ffd).toBeTruthy();
      if (!swD || !swClk || !ffd) return;

      wirePinToPin(h, swD, 'out', ffd, 'd');
      wirePinToPin(h, swClk, 'out', ffd, 'clk');
      await runWorkerTicksAndPoll(h, 1);

      // Capture d=1
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffd.id, { q: 1, q_bar: 0 });

      // Toggle d while clk stays 1
      h.workspace.toggleSwitch(swD.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffd.id, { d: 0, clk: 1, q: 1, q_bar: 0 });

      h.workspace.toggleSwitch(swD.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffd.id, { d: 1, clk: 1, q: 1, q_bar: 0 });

      // Fall clk=0, toggle d while clk stays 0
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      h.workspace.toggleSwitch(swD.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffd.id, { d: 0, clk: 0, q: 1, q_bar: 0 });
    });
  });

  // =========================================================================
  // COMP-012: ff_sr (5 tests)
  // =========================================================================
  describe('COMP-012: ff_sr (SR Flip-Flop)', () => {
    it('T1-P5-FFSR-01: catalog & pin contract matches Sequential 3x4 spec', () => {
      const desc = getComponentDescriptor('ff_sr');
      expect(desc).toBeDefined();
      expect(desc?.category).toBe('Sequential');
      expect(desc?.gridWidth).toBe(3);
      expect(desc?.gridHeight).toBe(4);
      expect(desc?.defaultParams).toEqual({});
      expect(desc?.inputs).toEqual([
        { name: 's', direction: 'input', index: 0, bitWidth: 1, localX: 0, localY: 1 },
        { name: 'clk', direction: 'input', index: 1, bitWidth: 1, localX: 0, localY: 2 },
        { name: 'r', direction: 'input', index: 2, bitWidth: 1, localX: 0, localY: 3 },
      ]);
      expect(desc?.outputs).toEqual([
        { name: 'q', direction: 'output', index: 0, bitWidth: 1, localX: 3, localY: 1 },
        { name: 'q_bar', direction: 'output', index: 1, bitWidth: 1, localX: 3, localY: 3 },
      ]);
    });

    it('T1-P5-FFSR-02: Tick(1) settles q=0, q_bar=1 and rising edge with S=0,R=0 holds state', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const swS = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 0 },
      });
      const swClk = h.workspace.placeComponent('io_switch', pt(0, 3), {
        params: { defaultState: 0 },
      });
      const swR = h.workspace.placeComponent('io_switch', pt(0, 6), {
        params: { defaultState: 0 },
      });
      const ffsr = h.workspace.placeComponent('ff_sr', pt(6, 2));
      expect(swS && swClk && swR && ffsr).toBeTruthy();
      if (!swS || !swClk || !swR || !ffsr) return;

      wirePinToPin(h, swS, 'out', ffsr, 's');
      wirePinToPin(h, swClk, 'out', ffsr, 'clk');
      wirePinToPin(h, swR, 'out', ffsr, 'r');
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffsr.id, { q: 0, q_bar: 1 });

      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffsr.id, { q: 0, q_bar: 1 });
    });

    it('T1-P5-FFSR-03: rising edge S=1, R=0 sets q=1, q_bar=0 in 1 tick', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const swS = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 1 },
      });
      const swClk = h.workspace.placeComponent('io_switch', pt(0, 3), {
        params: { defaultState: 0 },
      });
      const swR = h.workspace.placeComponent('io_switch', pt(0, 6), {
        params: { defaultState: 0 },
      });
      const ffsr = h.workspace.placeComponent('ff_sr', pt(6, 2));
      expect(swS && swClk && swR && ffsr).toBeTruthy();
      if (!swS || !swClk || !swR || !ffsr) return;

      wirePinToPin(h, swS, 'out', ffsr, 's');
      wirePinToPin(h, swClk, 'out', ffsr, 'clk');
      wirePinToPin(h, swR, 'out', ffsr, 'r');
      await runWorkerTicksAndPoll(h, 1);

      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffsr.id, { s: 1, r: 0, q: 1, q_bar: 0 });
    });

    it('T1-P5-FFSR-04: rising edge S=0, R=1 resets q=0, q_bar=1 in 1 tick', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const swS = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 1 },
      });
      const swClk = h.workspace.placeComponent('io_switch', pt(0, 3), {
        params: { defaultState: 0 },
      });
      const swR = h.workspace.placeComponent('io_switch', pt(0, 6), {
        params: { defaultState: 0 },
      });
      const ffsr = h.workspace.placeComponent('ff_sr', pt(6, 2));
      expect(swS && swClk && swR && ffsr).toBeTruthy();
      if (!swS || !swClk || !swR || !ffsr) return;

      wirePinToPin(h, swS, 'out', ffsr, 's');
      wirePinToPin(h, swClk, 'out', ffsr, 'clk');
      wirePinToPin(h, swR, 'out', ffsr, 'r');
      await runWorkerTicksAndPoll(h, 1);

      // Set first
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffsr.id, { q: 1, q_bar: 0 });

      // Reset S=0, R=1
      h.workspace.toggleSwitch(swClk.id);
      h.workspace.toggleSwitch(swS.id);
      h.workspace.toggleSwitch(swR.id);
      await runWorkerTicksAndPoll(h, 1);
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffsr.id, { s: 0, r: 1, q: 0, q_bar: 1 });
    });

    it('T1-P5-FFSR-05: Set -> Hold (0,0) -> Reset -> Hold (0,0) sequence preserves complementary q_bar = !q', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const swS = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 1 },
      });
      const swClk = h.workspace.placeComponent('io_switch', pt(0, 3), {
        params: { defaultState: 0 },
      });
      const swR = h.workspace.placeComponent('io_switch', pt(0, 6), {
        params: { defaultState: 0 },
      });
      const ffsr = h.workspace.placeComponent('ff_sr', pt(6, 2));
      expect(swS && swClk && swR && ffsr).toBeTruthy();
      if (!swS || !swClk || !swR || !ffsr) return;

      wirePinToPin(h, swS, 'out', ffsr, 's');
      wirePinToPin(h, swClk, 'out', ffsr, 'clk');
      wirePinToPin(h, swR, 'out', ffsr, 'r');
      await runWorkerTicksAndPoll(h, 1);

      // Cycle 1: Set (1,0)
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffsr.id, { q: 1, q_bar: 0 });

      // Cycle 2: Hold (0,0) keeps q=1
      h.workspace.toggleSwitch(swClk.id);
      h.workspace.toggleSwitch(swS.id);
      await runWorkerTicksAndPoll(h, 1);
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffsr.id, { q: 1, q_bar: 0 });

      // Cycle 3: Reset (0,1)
      h.workspace.toggleSwitch(swClk.id);
      h.workspace.toggleSwitch(swR.id);
      await runWorkerTicksAndPoll(h, 1);
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffsr.id, { q: 0, q_bar: 1 });

      // Cycle 4: Hold (0,0) keeps q=0
      h.workspace.toggleSwitch(swClk.id);
      h.workspace.toggleSwitch(swR.id);
      await runWorkerTicksAndPoll(h, 1);
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffsr.id, { q: 0, q_bar: 1 });
    });
  });

  // =========================================================================
  // COMP-013: ff_jk (5 tests)
  // =========================================================================
  describe('COMP-013: ff_jk (JK Flip-Flop)', () => {
    it('T1-P5-FFJK-01: catalog & pin contract matches Sequential 3x4 spec', () => {
      const desc = getComponentDescriptor('ff_jk');
      expect(desc).toBeDefined();
      expect(desc?.category).toBe('Sequential');
      expect(desc?.gridWidth).toBe(3);
      expect(desc?.gridHeight).toBe(4);
      expect(desc?.defaultParams).toEqual({});
      expect(desc?.inputs).toEqual([
        { name: 'j', direction: 'input', index: 0, bitWidth: 1, localX: 0, localY: 1 },
        { name: 'clk', direction: 'input', index: 1, bitWidth: 1, localX: 0, localY: 2 },
        { name: 'k', direction: 'input', index: 2, bitWidth: 1, localX: 0, localY: 3 },
      ]);
      expect(desc?.outputs).toEqual([
        { name: 'q', direction: 'output', index: 0, bitWidth: 1, localX: 3, localY: 1 },
        { name: 'q_bar', direction: 'output', index: 1, bitWidth: 1, localX: 3, localY: 3 },
      ]);
    });

    it('T1-P5-FFJK-02: rising edge J=0, K=0 holds both 0 and 1 states', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const swJ = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 0 },
      });
      const swClk = h.workspace.placeComponent('io_switch', pt(0, 3), {
        params: { defaultState: 0 },
      });
      const swK = h.workspace.placeComponent('io_switch', pt(0, 6), {
        params: { defaultState: 0 },
      });
      const ffjk = h.workspace.placeComponent('ff_jk', pt(6, 2));
      expect(swJ && swClk && swK && ffjk).toBeTruthy();
      if (!swJ || !swClk || !swK || !ffjk) return;

      wirePinToPin(h, swJ, 'out', ffjk, 'j');
      wirePinToPin(h, swClk, 'out', ffjk, 'clk');
      wirePinToPin(h, swK, 'out', ffjk, 'k');
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffjk.id, { q: 0, q_bar: 1 });

      // Hold 0 -> 0
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffjk.id, { q: 0, q_bar: 1 });

      // Set q=1 via J=1, K=0
      h.workspace.toggleSwitch(swClk.id);
      h.workspace.toggleSwitch(swJ.id);
      await runWorkerTicksAndPoll(h, 1);
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffjk.id, { q: 1, q_bar: 0 });

      // Hold 1 -> 1 via J=0, K=0
      h.workspace.toggleSwitch(swClk.id);
      h.workspace.toggleSwitch(swJ.id);
      await runWorkerTicksAndPoll(h, 1);
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffjk.id, { q: 1, q_bar: 0 });
    });

    it('T1-P5-FFJK-03: rising edge J=1, K=0 sets q=1, q_bar=0', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const swJ = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 1 },
      });
      const swClk = h.workspace.placeComponent('io_switch', pt(0, 3), {
        params: { defaultState: 0 },
      });
      const swK = h.workspace.placeComponent('io_switch', pt(0, 6), {
        params: { defaultState: 0 },
      });
      const ffjk = h.workspace.placeComponent('ff_jk', pt(6, 2));
      expect(swJ && swClk && swK && ffjk).toBeTruthy();
      if (!swJ || !swClk || !swK || !ffjk) return;

      wirePinToPin(h, swJ, 'out', ffjk, 'j');
      wirePinToPin(h, swClk, 'out', ffjk, 'clk');
      wirePinToPin(h, swK, 'out', ffjk, 'k');
      await runWorkerTicksAndPoll(h, 1);

      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffjk.id, { j: 1, k: 0, q: 1, q_bar: 0 });
    });

    it('T1-P5-FFJK-04: rising edge J=0, K=1 resets q=0, q_bar=1', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const swJ = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 1 },
      });
      const swClk = h.workspace.placeComponent('io_switch', pt(0, 3), {
        params: { defaultState: 0 },
      });
      const swK = h.workspace.placeComponent('io_switch', pt(0, 6), {
        params: { defaultState: 0 },
      });
      const ffjk = h.workspace.placeComponent('ff_jk', pt(6, 2));
      expect(swJ && swClk && swK && ffjk).toBeTruthy();
      if (!swJ || !swClk || !swK || !ffjk) return;

      wirePinToPin(h, swJ, 'out', ffjk, 'j');
      wirePinToPin(h, swClk, 'out', ffjk, 'clk');
      wirePinToPin(h, swK, 'out', ffjk, 'k');
      await runWorkerTicksAndPoll(h, 1);

      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffjk.id, { q: 1, q_bar: 0 });

      h.workspace.toggleSwitch(swClk.id);
      h.workspace.toggleSwitch(swJ.id);
      h.workspace.toggleSwitch(swK.id);
      await runWorkerTicksAndPoll(h, 1);
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffjk.id, { j: 0, k: 1, q: 0, q_bar: 1 });
    });

    it('T1-P5-FFJK-05: rising edge J=1, K=1 toggles 0 -> 1 -> 0 across two rising edges', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const swJ = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 1 },
      });
      const swClk = h.workspace.placeComponent('io_switch', pt(0, 3), {
        params: { defaultState: 0 },
      });
      const swK = h.workspace.placeComponent('io_switch', pt(0, 6), {
        params: { defaultState: 1 },
      });
      const ffjk = h.workspace.placeComponent('ff_jk', pt(6, 2));
      expect(swJ && swClk && swK && ffjk).toBeTruthy();
      if (!swJ || !swClk || !swK || !ffjk) return;

      wirePinToPin(h, swJ, 'out', ffjk, 'j');
      wirePinToPin(h, swClk, 'out', ffjk, 'clk');
      wirePinToPin(h, swK, 'out', ffjk, 'k');
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffjk.id, { q: 0, q_bar: 1 });

      // Edge 1: 0 -> 1
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffjk.id, { q: 1, q_bar: 0 });

      // Falling edge: stays 1
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffjk.id, { q: 1, q_bar: 0 });

      // Edge 2: 1 -> 0
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, ffjk.id, { q: 0, q_bar: 1 });
    });
  });

  // =========================================================================
  // COMP-014: ff_t (5 tests)
  // =========================================================================
  describe('COMP-014: ff_t (T Flip-Flop)', () => {
    it('T1-P5-FFT-01: catalog & pin contract matches Sequential 3x3 spec', () => {
      const desc = getComponentDescriptor('ff_t');
      expect(desc).toBeDefined();
      expect(desc?.category).toBe('Sequential');
      expect(desc?.gridWidth).toBe(3);
      expect(desc?.gridHeight).toBe(3);
      expect(desc?.defaultParams).toEqual({});
      expect(desc?.inputs).toEqual([
        { name: 't', direction: 'input', index: 0, bitWidth: 1, localX: 0, localY: 1 },
        { name: 'clk', direction: 'input', index: 1, bitWidth: 1, localX: 0, localY: 2 },
      ]);
      expect(desc?.outputs).toEqual([
        { name: 'q', direction: 'output', index: 0, bitWidth: 1, localX: 3, localY: 1 },
        { name: 'q_bar', direction: 'output', index: 1, bitWidth: 1, localX: 3, localY: 2 },
      ]);
    });

    it('T1-P5-FFT-02: Tick(1) settles to q=0, q_bar=1', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const fft = h.workspace.placeComponent('ff_t', pt(6, 1));
      expect(fft).toBeTruthy();
      if (!fft) return;

      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      assertComponentPinSignals(h.workspace, fft.id, { q: 0, q_bar: 0 });

      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, fft.id, { q: 0, q_bar: 1 });
    });

    it('T1-P5-FFT-03: rising edge T=0 holds q at both 0 and 1', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const swT = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 0 },
      });
      const swClk = h.workspace.placeComponent('io_switch', pt(0, 4), {
        params: { defaultState: 0 },
      });
      const fft = h.workspace.placeComponent('ff_t', pt(6, 1));
      expect(swT && swClk && fft).toBeTruthy();
      if (!swT || !swClk || !fft) return;

      wirePinToPin(h, swT, 'out', fft, 't');
      wirePinToPin(h, swClk, 'out', fft, 'clk');
      await runWorkerTicksAndPoll(h, 1);

      // Hold at 0
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, fft.id, { q: 0, q_bar: 1 });

      // Toggle to 1 with T=1
      h.workspace.toggleSwitch(swClk.id);
      h.workspace.toggleSwitch(swT.id);
      await runWorkerTicksAndPoll(h, 1);
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, fft.id, { q: 1, q_bar: 0 });

      // Hold at 1 with T=0
      h.workspace.toggleSwitch(swClk.id);
      h.workspace.toggleSwitch(swT.id);
      await runWorkerTicksAndPoll(h, 1);
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, fft.id, { q: 1, q_bar: 0 });
    });

    it('T1-P5-FFT-04: rising edge T=1 toggles 0 -> 1 in 1 tick', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const swT = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 1 },
      });
      const swClk = h.workspace.placeComponent('io_switch', pt(0, 4), {
        params: { defaultState: 0 },
      });
      const fft = h.workspace.placeComponent('ff_t', pt(6, 1));
      expect(swT && swClk && fft).toBeTruthy();
      if (!swT || !swClk || !fft) return;

      wirePinToPin(h, swT, 'out', fft, 't');
      wirePinToPin(h, swClk, 'out', fft, 'clk');
      await runWorkerTicksAndPoll(h, 1);

      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, fft.id, { q: 1, q_bar: 0 });
    });

    it('T1-P5-FFT-05: consecutive rising edges with T=1 toggle 0 -> 1 -> 0 -> 1', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const swT = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 1 },
      });
      const swClk = h.workspace.placeComponent('io_switch', pt(0, 4), {
        params: { defaultState: 0 },
      });
      const fft = h.workspace.placeComponent('ff_t', pt(6, 1));
      expect(swT && swClk && fft).toBeTruthy();
      if (!swT || !swClk || !fft) return;

      wirePinToPin(h, swT, 'out', fft, 't');
      wirePinToPin(h, swClk, 'out', fft, 'clk');
      await runWorkerTicksAndPoll(h, 1);

      const expectedSequence: readonly LogicLevel[] = [1, 0, 1];
      for (const expectedQ of expectedSequence) {
        h.workspace.toggleSwitch(swClk.id); // rising
        await runWorkerTicksAndPoll(h, 1);
        assertComponentPinSignals(h.workspace, fft.id, {
          q: expectedQ,
          q_bar: expectedQ === 1 ? 0 : 1,
        });
        h.workspace.toggleSwitch(swClk.id); // falling
        await runWorkerTicksAndPoll(h, 1);
      }
    });
  });

  // =========================================================================
  // COMP-015: seq_latch_8 (5 tests)
  // =========================================================================
  describe('COMP-015: seq_latch_8 (8-Bit Latch)', () => {
    it('T1-P5-LATCH8-01: catalog & LSB-first pin contract matches Sequential 4x11 spec', () => {
      const desc = getComponentDescriptor('seq_latch_8');
      expect(desc).toBeDefined();
      expect(desc?.category).toBe('Sequential');
      expect(desc?.gridWidth).toBe(4);
      expect(desc?.gridHeight).toBe(11);
      expect(desc?.defaultParams).toEqual({});
      expect(desc?.inputs).toEqual([
        ...D8_PINS.map((name, i) => ({
          name,
          direction: 'input' as const,
          index: i,
          bitWidth: 1 as const,
          localX: 0,
          localY: i + 1,
        })),
        { name: 'en', direction: 'input', index: 8, bitWidth: 1, localX: 0, localY: 10 },
      ]);
      expect(desc?.outputs).toEqual(
        Q8_PINS.map((name, i) => ({
          name,
          direction: 'output' as const,
          index: i,
          bitWidth: 1 as const,
          localX: 4,
          localY: i + 1,
        })),
      );
    });

    it('T1-P5-LATCH8-02: transparent capture when en=1 transfers 0x5A to q0..q7 in 1 tick', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const in8 = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x5a } });
      const swEn = h.workspace.placeComponent('io_switch', pt(0, 9), {
        params: { defaultState: 1 },
      });
      const latch = h.workspace.placeComponent('seq_latch_8', pt(8, 0));
      expect(in8 && swEn && latch).toBeTruthy();
      if (!in8 || !swEn || !latch) return;

      wireBusPins(h, in8, OUT8_PINS, latch, D8_PINS);
      wirePinToPin(h, swEn, 'out', latch, 'en');
      await runWorkerTicksAndPoll(h, 1);

      expect(readByteFromPins(h, latch.id, Q8_PINS)).toBe(0x5a);
      // 0x5A = 0b01011010 -> LSB-first: q0=0, q1=1, q2=0, q3=1, q4=1, q5=0, q6=1, q7=0
      assertComponentPinSignals(h.workspace, latch.id, {
        q0: 0,
        q1: 1,
        q2: 0,
        q3: 1,
        q4: 1,
        q5: 0,
        q6: 1,
        q7: 0,
      });
    });

    it('T1-P5-LATCH8-03: transparent tracking while en=1 updates q0..q7 from 0x5A to 0xA5 per tick', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const in8 = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x5a } });
      const swEn = h.workspace.placeComponent('io_switch', pt(0, 9), {
        params: { defaultState: 1 },
      });
      const latch = h.workspace.placeComponent('seq_latch_8', pt(8, 0));
      expect(in8 && swEn && latch).toBeTruthy();
      if (!in8 || !swEn || !latch) return;

      wireBusPins(h, in8, OUT8_PINS, latch, D8_PINS);
      wirePinToPin(h, swEn, 'out', latch, 'en');
      await runWorkerTicksAndPoll(h, 1);
      expect(readByteFromPins(h, latch.id, Q8_PINS)).toBe(0x5a);

      h.workspace.pokeByteInput(in8.id, 0xa5);
      await runWorkerTicksAndPoll(h, 1);
      expect(readByteFromPins(h, latch.id, Q8_PINS)).toBe(0xa5);
    });

    it('T1-P5-LATCH8-04: hold when en=0 leaves q0..q7 at 0xA5 when d changes to 0xFF', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const in8 = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0xa5 } });
      const swEn = h.workspace.placeComponent('io_switch', pt(0, 9), {
        params: { defaultState: 1 },
      });
      const latch = h.workspace.placeComponent('seq_latch_8', pt(8, 0));
      expect(in8 && swEn && latch).toBeTruthy();
      if (!in8 || !swEn || !latch) return;

      wireBusPins(h, in8, OUT8_PINS, latch, D8_PINS);
      wirePinToPin(h, swEn, 'out', latch, 'en');
      await runWorkerTicksAndPoll(h, 1);
      expect(readByteFromPins(h, latch.id, Q8_PINS)).toBe(0xa5);

      h.workspace.toggleSwitch(swEn.id);
      await runWorkerTicksAndPoll(h, 1);

      h.workspace.pokeByteInput(in8.id, 0xff);
      await runWorkerTicksAndPoll(h, 2);
      expect(readByteFromPins(h, latch.id, Q8_PINS)).toBe(0xa5);
    });

    it('T1-P5-LATCH8-05: re-enabling en=1 captures new byte 0x3C', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const in8 = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0xa5 } });
      const swEn = h.workspace.placeComponent('io_switch', pt(0, 9), {
        params: { defaultState: 1 },
      });
      const latch = h.workspace.placeComponent('seq_latch_8', pt(8, 0));
      expect(in8 && swEn && latch).toBeTruthy();
      if (!in8 || !swEn || !latch) return;

      wireBusPins(h, in8, OUT8_PINS, latch, D8_PINS);
      wirePinToPin(h, swEn, 'out', latch, 'en');
      await runWorkerTicksAndPoll(h, 1);

      h.workspace.toggleSwitch(swEn.id);
      await runWorkerTicksAndPoll(h, 1);
      h.workspace.pokeByteInput(in8.id, 0x3c);
      await runWorkerTicksAndPoll(h, 1);
      expect(readByteFromPins(h, latch.id, Q8_PINS)).toBe(0xa5);

      h.workspace.toggleSwitch(swEn.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(readByteFromPins(h, latch.id, Q8_PINS)).toBe(0x3c);
    });
  });

  // =========================================================================
  // COMP-016: seq_counter_8 (5 tests)
  // =========================================================================
  describe('COMP-016: seq_counter_8 (8-Bit Counter)', () => {
    it('T1-P5-CTR8-01: catalog & pin contract matches Sequential 4x9 spec', () => {
      const desc = getComponentDescriptor('seq_counter_8');
      expect(desc).toBeDefined();
      expect(desc?.category).toBe('Sequential');
      expect(desc?.gridWidth).toBe(4);
      expect(desc?.gridHeight).toBe(9);
      expect(desc?.defaultParams).toEqual({});
      expect(desc?.inputs).toEqual([
        { name: 'clk', direction: 'input', index: 0, bitWidth: 1, localX: 0, localY: 3 },
        { name: 'rst', direction: 'input', index: 1, bitWidth: 1, localX: 0, localY: 5 },
      ]);
      expect(desc?.outputs).toEqual(
        Q8_PINS.map((name, i) => ({
          name,
          direction: 'output' as const,
          index: i,
          bitWidth: 1 as const,
          localX: 4,
          localY: i + 1,
        })),
      );
    });

    it('T1-P5-CTR8-02: initial state 0x00 and 1-tick increment per rising clk edge (0 -> 1 -> 2 -> 3)', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const swClk = h.workspace.placeComponent('io_switch', pt(0, 2), {
        params: { defaultState: 0 },
      });
      const swRst = h.workspace.placeComponent('io_switch', pt(0, 4), {
        params: { defaultState: 0 },
      });
      const ctr = h.workspace.placeComponent('seq_counter_8', pt(6, 0));
      expect(swClk && swRst && ctr).toBeTruthy();
      if (!swClk || !swRst || !ctr) return;

      wirePinToPin(h, swClk, 'out', ctr, 'clk');
      wirePinToPin(h, swRst, 'out', ctr, 'rst');
      await runWorkerTicksAndPoll(h, 1);
      expect(readByteFromPins(h, ctr.id, Q8_PINS)).toBe(0);

      for (const expected of [1, 2, 3]) {
        h.workspace.toggleSwitch(swClk.id); // rising
        await runWorkerTicksAndPoll(h, 1);
        expect(readByteFromPins(h, ctr.id, Q8_PINS)).toBe(expected);
        h.workspace.toggleSwitch(swClk.id); // falling
        await runWorkerTicksAndPoll(h, 1);
      }
    });

    it('T1-P5-CTR8-03: holds count on sustained clk=1 and falling clk (1 -> 0)', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const swClk = h.workspace.placeComponent('io_switch', pt(0, 2), {
        params: { defaultState: 0 },
      });
      const ctr = h.workspace.placeComponent('seq_counter_8', pt(6, 0));
      expect(swClk && ctr).toBeTruthy();
      if (!swClk || !ctr) return;

      wirePinToPin(h, swClk, 'out', ctr, 'clk');
      await runWorkerTicksAndPoll(h, 1);

      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(readByteFromPins(h, ctr.id, Q8_PINS)).toBe(1);

      // Sustained clk=1
      await runWorkerTicksAndPoll(h, 3);
      expect(readByteFromPins(h, ctr.id, Q8_PINS)).toBe(1);

      // Falling edge 1 -> 0
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 2);
      expect(readByteFromPins(h, ctr.id, Q8_PINS)).toBe(1);
    });

    it('T1-P5-CTR8-04: active-high rst=1 clears non-zero count to 0x00 in 1 tick', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const swClk = h.workspace.placeComponent('io_switch', pt(0, 2), {
        params: { defaultState: 0 },
      });
      const swRst = h.workspace.placeComponent('io_switch', pt(0, 4), {
        params: { defaultState: 0 },
      });
      const ctr = h.workspace.placeComponent('seq_counter_8', pt(6, 0));
      expect(swClk && swRst && ctr).toBeTruthy();
      if (!swClk || !swRst || !ctr) return;

      wirePinToPin(h, swClk, 'out', ctr, 'clk');
      wirePinToPin(h, swRst, 'out', ctr, 'rst');
      await runWorkerTicksAndPoll(h, 1);

      // Count to 2
      for (let i = 0; i < 2; i++) {
        h.workspace.toggleSwitch(swClk.id);
        await runWorkerTicksAndPoll(h, 1);
        h.workspace.toggleSwitch(swClk.id);
        await runWorkerTicksAndPoll(h, 1);
      }
      expect(readByteFromPins(h, ctr.id, Q8_PINS)).toBe(2);

      // Assert rst=1 -> clears in 1 tick
      h.workspace.toggleSwitch(swRst.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(readByteFromPins(h, ctr.id, Q8_PINS)).toBe(0);
    });

    it('T1-P5-CTR8-05: resumes counting from 0 -> 1 after rst returns to 0', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const swClk = h.workspace.placeComponent('io_switch', pt(0, 2), {
        params: { defaultState: 0 },
      });
      const swRst = h.workspace.placeComponent('io_switch', pt(0, 4), {
        params: { defaultState: 0 },
      });
      const ctr = h.workspace.placeComponent('seq_counter_8', pt(6, 0));
      expect(swClk && swRst && ctr).toBeTruthy();
      if (!swClk || !swRst || !ctr) return;

      wirePinToPin(h, swClk, 'out', ctr, 'clk');
      wirePinToPin(h, swRst, 'out', ctr, 'rst');
      await runWorkerTicksAndPoll(h, 1);

      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(readByteFromPins(h, ctr.id, Q8_PINS)).toBe(1);

      h.workspace.toggleSwitch(swRst.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(readByteFromPins(h, ctr.id, Q8_PINS)).toBe(0);

      h.workspace.toggleSwitch(swRst.id);
      await runWorkerTicksAndPoll(h, 1);
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(readByteFromPins(h, ctr.id, Q8_PINS)).toBe(1);
    });
  });

  // =========================================================================
  // COMP-017: arith_adder_8 (5 tests)
  // =========================================================================
  describe('COMP-017: arith_adder_8 (8-Bit Adder)', () => {
    it('T1-P5-ADD8-01: catalog & pin contract matches Arithmetic 5x20 spec', () => {
      const desc = getComponentDescriptor('arith_adder_8');
      expect(desc).toBeDefined();
      expect(desc?.category).toBe('Arithmetic');
      expect(desc?.gridWidth).toBe(5);
      expect(desc?.gridHeight).toBe(20);
      expect(desc?.defaultParams).toEqual({});
      expect(desc?.inputs).toEqual([
        ...A8_PINS.map((name, i) => ({
          name,
          direction: 'input' as const,
          index: i,
          bitWidth: 1 as const,
          localX: 0,
          localY: i + 1,
        })),
        ...B8_PINS.map((name, i) => ({
          name,
          direction: 'input' as const,
          index: i + 8,
          bitWidth: 1 as const,
          localX: 0,
          localY: i + 10,
        })),
        { name: 'cin', direction: 'input', index: 16, bitWidth: 1, localX: 0, localY: 19 },
      ]);
      expect(desc?.outputs).toEqual([
        ...SUM8_PINS.map((name, i) => ({
          name,
          direction: 'output' as const,
          index: i,
          bitWidth: 1 as const,
          localX: 5,
          localY: i + 6,
        })),
        { name: 'cout', direction: 'output', index: 8, bitWidth: 1, localX: 5, localY: 15 },
      ]);
      expect(partsPaletteSvelteRaw).toContain('Arithmetic');
    });

    it('T1-P5-ADD8-02: basic addition 0x15 + 0x27 + 0 = 0x3C, cout=0 in 1 tick', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x15 } });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 9), { params: { value: 0x27 } });
      const swCin = h.workspace.placeComponent('io_switch', pt(0, 18), {
        params: { defaultState: 0 },
      });
      const adder = h.workspace.placeComponent('arith_adder_8', pt(10, 0));
      expect(inA && inB && swCin && adder).toBeTruthy();
      if (!inA || !inB || !swCin || !adder) return;

      wireBusPins(h, inA, OUT8_PINS, adder, A8_PINS);
      wireBusPins(h, inB, OUT8_PINS, adder, B8_PINS);
      wirePinToPin(h, swCin, 'out', adder, 'cin');
      await runWorkerTicksAndPoll(h, 1);

      expect(readByteFromPins(h, adder.id, SUM8_PINS)).toBe(0x3c);
      assertComponentPinSignals(h.workspace, adder.id, { cout: 0 });
    });

    it('T1-P5-ADD8-03: carry-in propagation 0x0A + 0x05 + 1 = 0x10, cout=0', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x0a } });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 9), { params: { value: 0x05 } });
      const swCin = h.workspace.placeComponent('io_switch', pt(0, 18), {
        params: { defaultState: 1 },
      });
      const adder = h.workspace.placeComponent('arith_adder_8', pt(10, 0));
      expect(inA && inB && swCin && adder).toBeTruthy();
      if (!inA || !inB || !swCin || !adder) return;

      wireBusPins(h, inA, OUT8_PINS, adder, A8_PINS);
      wireBusPins(h, inB, OUT8_PINS, adder, B8_PINS);
      wirePinToPin(h, swCin, 'out', adder, 'cin');
      await runWorkerTicksAndPoll(h, 1);

      expect(readByteFromPins(h, adder.id, SUM8_PINS)).toBe(0x10);
      assertComponentPinSignals(h.workspace, adder.id, { cout: 0 });
    });

    it('T1-P5-ADD8-04: bitwise carry chain 0x55 + 0xAA + 0 = 0xFF (cout=0) and +1 = 0x00 (cout=1)', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x55 } });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 9), { params: { value: 0xaa } });
      const swCin = h.workspace.placeComponent('io_switch', pt(0, 18), {
        params: { defaultState: 0 },
      });
      const adder = h.workspace.placeComponent('arith_adder_8', pt(10, 0));
      expect(inA && inB && swCin && adder).toBeTruthy();
      if (!inA || !inB || !swCin || !adder) return;

      wireBusPins(h, inA, OUT8_PINS, adder, A8_PINS);
      wireBusPins(h, inB, OUT8_PINS, adder, B8_PINS);
      wirePinToPin(h, swCin, 'out', adder, 'cin');
      await runWorkerTicksAndPoll(h, 1);

      expect(readByteFromPins(h, adder.id, SUM8_PINS)).toBe(0xff);
      assertComponentPinSignals(h.workspace, adder.id, { cout: 0 });

      h.workspace.toggleSwitch(swCin.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(readByteFromPins(h, adder.id, SUM8_PINS)).toBe(0x00);
      assertComponentPinSignals(h.workspace, adder.id, { cout: 1 });
    });

    it('T1-P5-ADD8-05: combinational re-evaluation updates sum and cout in 1 tick when A, B, or cin changes', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 10 } });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 9), { params: { value: 20 } });
      const swCin = h.workspace.placeComponent('io_switch', pt(0, 18), {
        params: { defaultState: 0 },
      });
      const adder = h.workspace.placeComponent('arith_adder_8', pt(10, 0));
      expect(inA && inB && swCin && adder).toBeTruthy();
      if (!inA || !inB || !swCin || !adder) return;

      wireBusPins(h, inA, OUT8_PINS, adder, A8_PINS);
      wireBusPins(h, inB, OUT8_PINS, adder, B8_PINS);
      wirePinToPin(h, swCin, 'out', adder, 'cin');
      await runWorkerTicksAndPoll(h, 1);
      expect(readByteFromPins(h, adder.id, SUM8_PINS)).toBe(30);

      // Change A
      h.workspace.pokeByteInput(inA.id, 200);
      await runWorkerTicksAndPoll(h, 1);
      expect(readByteFromPins(h, adder.id, SUM8_PINS)).toBe(220);
      assertComponentPinSignals(h.workspace, adder.id, { cout: 0 });

      // Change B -> overflow
      h.workspace.pokeByteInput(inB.id, 100);
      await runWorkerTicksAndPoll(h, 1);
      expect(readByteFromPins(h, adder.id, SUM8_PINS)).toBe(44); // 300 & 0xFF = 44
      assertComponentPinSignals(h.workspace, adder.id, { cout: 1 });

      // Change cin
      h.workspace.toggleSwitch(swCin.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(readByteFromPins(h, adder.id, SUM8_PINS)).toBe(45);
      assertComponentPinSignals(h.workspace, adder.id, { cout: 1 });
    });
  });

  // =========================================================================
  // COMP-018: io_input_8 (6 tests)
  // =========================================================================
  describe('COMP-018: io_input_8 (8-Bit Input Config)', () => {
    it('T1-P5-IN8-01: catalog & pin contract matches Inputs & Sources 5x9 spec', () => {
      const desc = getComponentDescriptor('io_input_8');
      expect(desc).toBeDefined();
      expect(desc?.category).toBe('Inputs & Sources');
      expect(desc?.gridWidth).toBe(5);
      expect(desc?.gridHeight).toBe(9);
      expect(desc?.defaultParams).toEqual({ value: 0, radix: 'dec' });
      expect(desc?.inputs).toEqual([]);
      expect(desc?.outputs).toEqual(
        OUT8_PINS.map((name, i) => ({
          name,
          direction: 'output' as const,
          index: i,
          bitWidth: 1 as const,
          localX: 5,
          localY: i + 1,
        })),
      );
      expect(BUILTIN_CATALOG).toContain(desc);
    });

    it('T1-P5-IN8-02: cold load with params.value=172 (0xAC) drives LSB-first out0..out7 at Tick(0)', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const in8 = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 172 } });
      expect(in8).toBeTruthy();
      if (!in8) return;

      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.tick).toBe(0n);
      expect(readByteFromPins(h, in8.id, OUT8_PINS)).toBe(0xac);
      assertComponentPinSignals(h.workspace, in8.id, {
        out0: 0,
        out1: 0,
        out2: 1,
        out3: 1,
        out4: 0,
        out5: 1,
        out6: 0,
        out7: 1,
      });
    });

    it('T1-P5-IN8-03: live ByteSet poke updates out0..out7 at 0-delay without advancing tick or mutating params.value', async () => {
      const { client, transport } = await makeClient({ manualStepping: true });
      const netlist: FlattenedNetlist = {
        schemaVersion: 1,
        netlistGeneration: 1,
        nodeCount: 8,
        components: [
          {
            id: asComponentId(1),
            typeId: 'io_input_8',
            inputs: [],
            outputs: OUT8_PINS.map((pinName, i) => ({
              pinIndex: i,
              pinName,
              bitWidth: 1,
              nodes: [asNodeId(i)],
            })),
            params: { value: 5 },
          },
        ],
      };
      await client.loadNetlist(netlist, 'coldReset');
      expect(client.readTelemetry().tick).toBe(0n);
      expect(INPUT_KIND_BYTE_SET).toBe(3);

      client.pokeByteInput(asComponentId(1), 0xac);
      await client.flushPendingPokes();
      transport.stepScheduledSlice(16);
      // 0-delay: tick stays 0n, outputs reflect 0xAC immediately
      expect(client.readTelemetry().tick).toBe(0n);
      let actual = 0;
      for (let i = 0; i < 8; i++) {
        actual |= client.readNodeState(asNodeId(i)) << i;
      }
      expect(actual).toBe(0xac);

      // Workspace level: pokeByteInput preserves params.value
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const in8 = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 5 } });
      expect(in8).toBeTruthy();
      if (!in8) return;
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();

      h.workspace.pokeByteInput(in8.id, 0xac);
      h.workerTransport.stepScheduledSlice(16);
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.tick).toBe(0n);
      expect(readByteFromPins(h, in8.id, OUT8_PINS)).toBe(0xac);
      expect(h.workspace.activeProject.schematic.components[0]?.params.value).toBe(5);
      const out0Node = h.workspace.getComponentPinNodes(in8.id)?.out0;
      const out2Node = h.workspace.getComponentPinNodes(in8.id)?.out2;
      if (out0Node !== undefined && out2Node !== undefined) {
        expect(readSabNodeLogicLevel(h, out0Node)).toBe(0);
        expect(readSabNodeLogicLevel(h, out2Node)).toBe(1);
      }
    });

    it('T1-P5-IN8-04: Reset restores out0..out7 back to configured params.value after live pokes', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const in8 = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 42 } });
      expect(in8).toBeTruthy();
      if (!in8) return;

      await h.workspace.waitForWorkerSync();
      h.workspace.pokeByteInput(in8.id, 200);
      await runWorkerTicksAndPoll(h, 2);
      expect(readByteFromPins(h, in8.id, OUT8_PINS)).toBe(200);

      await h.workspace.reset();
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.tick).toBe(0n);
      expect(readByteFromPins(h, in8.id, OUT8_PINS)).toBe(42);
    });

    it('T1-P5-IN8-05: updateComponentProps updates value & radix (bin/dec/hex) and visual text formatting', async () => {
      expect(formatByteValue(0xac, 'bin')).toBe('10101100');
      expect(formatByteValue(0xac, 'dec')).toBe('172');
      expect(formatByteValue(0xac, 'hex')).toBe('0xAC');

      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const in8 = h.workspace.placeComponent('io_input_8', pt(2, 2), {
        params: { value: 0, radix: 'dec' },
      });
      expect(in8).toBeTruthy();
      if (!in8) return;

      const { renderer, stage } = await createTestRenderer();
      const cases: readonly (readonly [DisplayRadix, string, string])[] = [
        ['bin', '10101100', 'BIN'],
        ['hex', '0xAC', 'HEX'],
        ['dec', '172', 'DEC'],
      ];

      for (const [radix, expectedValueText, expectedBadge] of cases) {
        h.workspace.updateComponentProps(in8.id, { params: { value: 0xac, radix } });
        await h.workspace.waitForWorkerSync();
        h.workspace.pollTelemetryNow();

        expect(readByteFromPins(h, in8.id, OUT8_PINS)).toBe(0xac);
        renderer.syncState(
          makeRendererState({
            components: h.workspace.activeProject.schematic.components,
            componentNodes: h.workspace.lastValidComponentNodes,
            nodeStates: h.workspace.nodeStates,
            activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
          }),
        );
        renderer.updateLiveSignals({
          nodeStates: h.workspace.nodeStates,
          activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
          heldButtons: h.workspace.heldButtons,
          getPendingSwitchLevel: h.workspace.getPendingSwitchLevel,
          getPendingByteInput: h.workspace.getPendingByteInput,
        });

        const texts = collectComponentTexts(stage, 0);
        expect(texts).toContain(expectedValueText);
        expect(texts).toContain(expectedBadge);
      }

      // Live 60fps update path without re-calling renderer.syncState:
      // 1) Optimistic pendingByte via getPendingByteInput before worker slice steps
      h.workspace.pokeByteInput(in8.id, 173);
      expect(h.workspace.getPendingByteInput(in8.id)).toBe(173);
      renderer.updateLiveSignals({
        nodeStates: h.workspace.nodeStates,
        activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
        heldButtons: h.workspace.heldButtons,
        getPendingSwitchLevel: h.workspace.getPendingSwitchLevel,
        getPendingByteInput: h.workspace.getPendingByteInput,
      });
      const pendingTexts = collectComponentTexts(stage, 0);
      expect(pendingTexts).toContain('173');
      expect(pendingTexts).not.toContain('172');
      expect(pendingTexts).toContain('DEC');

      // 2) Settled live SAB readout after worker executes without getPendingByteInput override
      h.workerTransport.stepScheduledSlice(16);
      h.workspace.pollTelemetryNow();
      expect(h.workspace.getPendingByteInput(in8.id)).toBeUndefined();
      h.workspace.pokeByteInput(in8.id, 174);
      h.workerTransport.stepScheduledSlice(16);
      h.workspace.pollTelemetryNow();
      expect(h.workspace.getPendingByteInput(in8.id)).toBeUndefined();
      renderer.updateLiveSignals({
        nodeStates: h.workspace.nodeStates,
        activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
        heldButtons: h.workspace.heldButtons,
        getPendingSwitchLevel: h.workspace.getPendingSwitchLevel,
        getPendingByteInput: h.workspace.getPendingByteInput,
      });
      const settledTexts = collectComponentTexts(stage, 0);
      expect(settledTexts).toContain('174');
      expect(settledTexts).not.toContain('173');
      expect(settledTexts).toContain('DEC');

      expect(propertyInspectorSvelteRaw).toContain('Display Radix');
      expect(propertyInspectorSvelteRaw).toContain('Initial / Reset Value');
    });

    it('T1-P5-IN8-06: hit-test zones input8-inc/input8-dec step byte without selecting/dragging; center well selects', () => {
      const in8 = makeComp(1, 'io_input_8', 2, 2, { params: { value: 10, radix: 'dec' } });
      const doc: SchematicDocument = { components: [in8], wires: [] };

      // Independent spec coordinates inside 5x9 (120x216px) body offset by world origin (2*UNIT_PX, 2*UNIT_PX):
      // ▲ increment button center at (52, 43); ▼ decrement button center at (52, 173).
      const originX = 2 * UNIT_PX;
      const originY = 2 * UNIT_PX;
      const incCenterX = originX + 52;
      const incCenterY = originY + 43;
      const decCenterX = originX + 52;
      const decCenterY = originY + 173;

      const incHit = hitTestCanvasPoint(incCenterX, incCenterY, doc, 1.0);
      expect(incHit).toMatchObject({
        kind: 'inner-actuator',
        component: { id: in8.id },
        actuatorId: 'input8-inc',
      });
      const decHit = hitTestCanvasPoint(decCenterX, decCenterY, doc, 1.0);
      expect(decHit).toMatchObject({
        kind: 'inner-actuator',
        component: { id: in8.id },
        actuatorId: 'input8-dec',
      });

      // Center well between inc and dec selects component instead of triggering actuator
      const centerX = (2 + 2.5) * UNIT_PX;
      const centerY = (2 + 4.5) * UNIT_PX;
      const centerHit = hitTestCanvasPoint(centerX, centerY, doc, 1.0);
      expect(centerHit).toMatchObject({ kind: 'component' });

      const ctrl = createCanvasInteractionController({
        schematic: doc,
        toolMode: 'select',
        armedComponentTypeId: null,
        ghostRotation: 0,
        selectedComponentIds: [],
        selectedWireIds: [],
        snapToGrid: true,
        readOnly: false,
        camera: { panX: 0, panY: 0, zoom: 1.0 },
        viewport: { width: 1000, height: 700 },
      });

      const incEffs = ctrl.handlePointerDown({
        pointerId: 1,
        button: 0,
        screenX: incCenterX,
        screenY: incCenterY,
      });
      expect(incEffs).toEqual([{ type: 'step-byte-input', componentId: in8.id, delta: 1 }]);
      ctrl.handlePointerMove({
        pointerId: 1,
        button: 0,
        screenX: incCenterX + 40,
        screenY: incCenterY + 40,
      });
      expect(ctrl.getSnapshot().dragPreview).toBeNull();
      ctrl.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: incCenterX + 40,
        screenY: incCenterY + 40,
      });

      const decEffs = ctrl.handlePointerDown({
        pointerId: 2,
        button: 0,
        screenX: decCenterX,
        screenY: decCenterY,
      });
      expect(decEffs).toEqual([{ type: 'step-byte-input', componentId: in8.id, delta: -1 }]);
      ctrl.handlePointerUp({
        pointerId: 2,
        button: 0,
        screenX: decCenterX,
        screenY: decCenterY,
      });

      const selEffs = ctrl.handlePointerDown({
        pointerId: 3,
        button: 0,
        screenX: centerX,
        screenY: centerY,
      });
      expect(selEffs).toEqual([{ type: 'select', componentIds: [in8.id], wireIds: [] }]);
    });
  });

  // =========================================================================
  // COMP-019: io_7seg (5 tests)
  // =========================================================================
  describe('COMP-019: io_7seg (7-Segment Display)', () => {
    it('T1-P5-7SEG-01: catalog & pin contract matches Indicators & Displays 5x9 spec', () => {
      const desc = getComponentDescriptor('io_7seg');
      expect(desc).toBeDefined();
      expect(desc?.category).toBe('Indicators & Displays');
      expect(desc?.gridWidth).toBe(5);
      expect(desc?.gridHeight).toBe(9);
      expect(desc?.defaultParams).toEqual({ color: 'red', activeLow: false });
      expect(desc?.inputs).toEqual(
        SEG7_PINS.map((name, i) => ({
          name,
          direction: 'input' as const,
          index: i,
          bitWidth: 1 as const,
          localX: 0,
          localY: i + 1,
        })),
      );
      expect(desc?.outputs).toEqual([]);
    });

    it('T1-P5-7SEG-02: direct 1:1 pin-to-segment illumination a..g, dp without BCD decoding', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const in8 = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0 } });
      const seg = h.workspace.placeComponent('io_7seg', pt(8, 0), {
        params: { color: 'red', activeLow: false },
      });
      expect(in8 && seg).toBeTruthy();
      if (!in8 || !seg) return;

      wireBusPins(h, in8, OUT8_PINS, seg, SEG7_PINS);
      await h.workspace.waitForWorkerSync();
      const { renderer, stage } = await createTestRenderer();
      renderer.syncState(
        makeRendererState({
          components: h.workspace.activeProject.schematic.components,
          componentNodes: h.workspace.lastValidComponentNodes,
          nodeStates: h.workspace.nodeStates,
          activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
        }),
      );

      const canonicalSegmentCenters: readonly (readonly [number, number])[] = [
        [64, 32], // a
        [84, 68], // b
        [84, 140], // c
        [64, 176], // d
        [44, 140], // e
        [44, 68], // f
        [64, 104], // g
        [97, 178], // dp
      ];

      for (let bit = 0; bit < 8; bit++) {
        const pattern = 1 << bit;
        h.workspace.pokeByteInput(in8.id, pattern);
        h.workerTransport.stepScheduledSlice(16);
        h.workspace.pollTelemetryNow();

        const states = h.workspace.getComponentPinStates(seg.id);
        for (let j = 0; j < 8; j++) {
          const pin = SEG7_PINS[j];
          if (pin !== undefined) {
            expect(states[pin]).toBe(j === bit ? 1 : 0);
          }
        }

        renderer.updateLiveSignals({
          nodeStates: h.workspace.nodeStates,
          activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
          heldButtons: h.workspace.heldButtons,
          getPendingSwitchLevel: h.workspace.getPendingSwitchLevel,
        });

        const segNode = getComponentLayerNodes(stage)[1];
        expect(segNode).toBeDefined();
        if (segNode) {
          let litCount = 0;
          let unlitCount = 0;
          const litPositions: (readonly [number | undefined, number | undefined])[] = [];
          walkDisplayTree(segNode, (node) => {
            if (node.blendMode === 'add') return;
            if (node.tint === RENDERER_LED_COLORS.red.lit) {
              litCount += 1;
              litPositions.push([node.x, node.y]);
            }
            if (node.tint === RENDERER_LED_COLORS.red.unlit) unlitCount += 1;
          });
          expect(litCount).toBe(1);
          expect(unlitCount).toBe(7);
          expect(litPositions).toEqual([canonicalSegmentCenters[bit]]);
        }
      }
    });

    it('T1-P5-7SEG-03: unwired inputs (0) leave all 8 segments unlit when activeLow is false', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const seg = h.workspace.placeComponent('io_7seg', pt(4, 2), {
        params: { color: 'green', activeLow: false },
      });
      expect(seg).toBeTruthy();
      if (!seg) return;
      await runWorkerTicksAndPoll(h, 1);

      assertComponentPinSignals(h.workspace, seg.id, {
        a: 0,
        b: 0,
        c: 0,
        d: 0,
        e: 0,
        f: 0,
        g: 0,
        dp: 0,
      });

      const { renderer, stage } = await createTestRenderer();
      renderer.syncState(
        makeRendererState({
          components: h.workspace.activeProject.schematic.components,
          componentNodes: h.workspace.lastValidComponentNodes,
          nodeStates: h.workspace.nodeStates,
          activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
        }),
      );
      renderer.updateLiveSignals({
        nodeStates: h.workspace.nodeStates,
        activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
        heldButtons: h.workspace.heldButtons,
        getPendingSwitchLevel: h.workspace.getPendingSwitchLevel,
      });

      const segNode = getComponentLayerNodes(stage)[0];
      expect(segNode).toBeDefined();
      if (segNode) {
        let litCount = 0;
        let unlitCount = 0;
        walkDisplayTree(segNode, (node) => {
          if (node.blendMode === 'add') return;
          if (node.tint === RENDERER_LED_COLORS.green.lit) litCount += 1;
          if (node.tint === RENDERER_LED_COLORS.green.unlit) unlitCount += 1;
        });
        expect(litCount).toBe(0);
        expect(unlitCount).toBe(8);
      }
    });

    it('T1-P5-7SEG-04: color tokens red/green/yellow/blue map to LED_COLOR_TOKENS and render in PixiSchematicRenderer', async () => {
      const colors: readonly LedColor[] = ['red', 'green', 'yellow', 'blue'];
      expect(LED_COLOR_TOKENS).toEqual({
        red: { lit: '#FF2E4C', unlit: '#3D1018' },
        green: { lit: '#22FF66', unlit: '#0E3B1D' },
        yellow: { lit: '#FFD426', unlit: '#3D330D' },
        blue: { lit: '#2EA8FF', unlit: '#0E2A40' },
      });
      const expectedLitHex: Readonly<Record<LedColor, number>> = {
        red: 0xff2e4c,
        green: 0x22ff66,
        yellow: 0xffd426,
        blue: 0x2ea8ff,
      };
      for (const color of colors) {
        expect(RENDERER_LED_COLORS[color].lit).toBe(expectedLitHex[color]);
      }

      const { renderer, stage } = await createTestRenderer();
      const comps = colors.map((color, idx) =>
        makeComp(idx + 1, 'io_7seg', 2 + idx * 7, 2, { params: { color, activeLow: true } }),
      );
      renderer.syncState(
        makeRendererState({
          components: comps,
          nodeStates: new Uint8Array(8),
          activeNodeCount: 0,
        }),
      );
      renderer.updateLiveSignals({
        nodeStates: new Uint8Array(8),
        activeNodeCount: 0,
        heldButtons: new Set(),
        getPendingSwitchLevel: () => undefined,
      });

      const layerNodes = getComponentLayerNodes(stage);
      expect(layerNodes).toHaveLength(4);
      colors.forEach((color, idx) => {
        const node = layerNodes[idx];
        expect(node).toBeDefined();
        if (node) {
          let litMatches = 0;
          walkDisplayTree(node, (ch) => {
            if (ch.blendMode !== 'add' && ch.tint === expectedLitHex[color]) {
              litMatches += 1;
            }
          });
          expect(litMatches).toBe(8);
        }
      });
    });

    it('T1-P5-7SEG-05: visual-only params (color, activeLow) are preserved on schematic and stripped from FlattenedNetlist', () => {
      const alloc = new ComponentIdAllocator();
      const seg: PlacedComponent = {
        id: alloc.allocate(),
        typeId: 'io_7seg',
        ...pt(4, 2),
        rotation: 0,
        label: 'SEG0',
        params: { color: 'blue', activeLow: true },
      };
      const compiled = compileSchematic({ components: [seg], wires: [] }, { netlistGeneration: 1 });
      expect(compiled.ok).toBe(true);
      if (!compiled.ok) return;

      const netComp = compiled.netlist.components.find((c) => c.id === seg.id);
      expect(netComp).toBeDefined();
      expect(netComp?.params).toEqual({});
      expect(seg.params).toEqual({ color: 'blue', activeLow: true });
    });
  });

  // =========================================================================
  // COMP-020: io_color_led (5 tests)
  // =========================================================================
  describe('COMP-020: io_color_led (8-Bit Color LED)', () => {
    it('T1-P5-CLED-01: catalog & pin contract matches Indicators & Displays 4x9 spec', () => {
      const desc = getComponentDescriptor('io_color_led');
      expect(desc).toBeDefined();
      expect(desc?.category).toBe('Indicators & Displays');
      expect(desc?.gridWidth).toBe(4);
      expect(desc?.gridHeight).toBe(9);
      expect(desc?.defaultParams).toEqual({});
      expect(desc?.inputs).toEqual(
        CLED_PINS.map((name, i) => ({
          name,
          direction: 'input' as const,
          index: i,
          bitWidth: 1 as const,
          localX: 0,
          localY: i + 1,
        })),
      );
      expect(desc?.outputs).toEqual([]);
    });

    it('T1-P5-CLED-02: primary RGB332 channels 0xE0 (#FF0000), 0x1C (#00FF00), 0x03 (#0000FF)', async () => {
      expect(rgb332ToRgb(0xe0)).toEqual({ r: 255, g: 0, b: 0 });
      expect(rgb332ToRgb(0x1c)).toEqual({ r: 0, g: 255, b: 0 });
      expect(rgb332ToRgb(0x03)).toEqual({ r: 0, g: 0, b: 255 });
      expect(rgb332ToColor(0xe0)).toBe(0xff0000);
      expect(rgb332ToColor(0x1c)).toBe(0x00ff00);
      expect(rgb332ToColor(0x03)).toBe(0x0000ff);

      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const in8 = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0xe0 } });
      const cled = h.workspace.placeComponent('io_color_led', pt(8, 0));
      expect(in8 && cled).toBeTruthy();
      if (!in8 || !cled) return;

      wireBusPins(h, in8, OUT8_PINS, cled, CLED_PINS);
      await h.workspace.waitForWorkerSync();
      const { renderer, stage } = await createTestRenderer();
      renderer.syncState(
        makeRendererState({
          components: h.workspace.activeProject.schematic.components,
          componentNodes: h.workspace.lastValidComponentNodes,
          nodeStates: h.workspace.nodeStates,
          activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
        }),
      );

      for (const [byteVal, expectedTint] of [
        [0xe0, 0xff0000],
        [0x1c, 0x00ff00],
        [0x03, 0x0000ff],
      ] as const) {
        h.workspace.pokeByteInput(in8.id, byteVal);
        h.workerTransport.stepScheduledSlice(16);
        h.workspace.pollTelemetryNow();
        renderer.updateLiveSignals({
          nodeStates: h.workspace.nodeStates,
          activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
          heldButtons: h.workspace.heldButtons,
          getPendingSwitchLevel: h.workspace.getPendingSwitchLevel,
        });

        const cledNode = getComponentLayerNodes(stage)[1];
        expect(cledNode).toBeDefined();
        if (cledNode) {
          const tints: number[] = [];
          walkDisplayTree(cledNode, (n) => {
            if (typeof n.tint === 'number') tints.push(n.tint);
          });
          expect(tints).toContain(expectedTint);
        }
      }
    });

    it('T1-P5-CLED-03: secondary mixed RGB332 colors Magenta 0xE3, Yellow 0xFC, Cyan 0x1F', () => {
      expect(rgb332ToRgb(0xe3)).toEqual({ r: 255, g: 0, b: 255 });
      expect(rgb332ToColor(0xe3)).toBe(0xff00ff);

      expect(rgb332ToRgb(0xfc)).toEqual({ r: 255, g: 255, b: 0 });
      expect(rgb332ToColor(0xfc)).toBe(0xffff00);

      expect(rgb332ToRgb(0x1f)).toEqual({ r: 0, g: 255, b: 255 });
      expect(rgb332ToColor(0x1f)).toBe(0x00ffff);
    });

    it('T1-P5-CLED-04: intermediate 3-bit and 2-bit RGB332 quantization tables match bit-replication formula', () => {
      const expected3Bit = [0, 36, 73, 109, 146, 182, 219, 255] as const;
      const expected2Bit = [0, 85, 170, 255] as const;

      for (let r3 = 0; r3 < 8; r3++) {
        const rgb = rgb332ToRgb(r3 << 5);
        expect(rgb.r).toBe(expected3Bit[r3]);
        expect(rgb.g).toBe(0);
        expect(rgb.b).toBe(0);
      }
      for (let g3 = 0; g3 < 8; g3++) {
        const rgb = rgb332ToRgb(g3 << 2);
        expect(rgb.r).toBe(0);
        expect(rgb.g).toBe(expected3Bit[g3]);
        expect(rgb.b).toBe(0);
      }
      for (let b2 = 0; b2 < 4; b2++) {
        const rgb = rgb332ToRgb(b2);
        expect(rgb.r).toBe(0);
        expect(rgb.g).toBe(0);
        expect(rgb.b).toBe(expected2Bit[b2]);
      }
    });

    it('T1-P5-CLED-05: renderer updates lens tint and halo visibility across live SAB byte changes (0x00 -> 0xE3)', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const in8 = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x00 } });
      const cled = h.workspace.placeComponent('io_color_led', pt(8, 0));
      expect(in8 && cled).toBeTruthy();
      if (!in8 || !cled) return;

      wireBusPins(h, in8, OUT8_PINS, cled, CLED_PINS);
      await h.workspace.waitForWorkerSync();
      const { renderer, stage } = await createTestRenderer();
      renderer.syncState(
        makeRendererState({
          components: h.workspace.activeProject.schematic.components,
          componentNodes: h.workspace.lastValidComponentNodes,
          nodeStates: h.workspace.nodeStates,
          activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
        }),
      );

      // 0x00 unlit: dark lens + halo hidden/alpha=0
      renderer.updateLiveSignals({
        nodeStates: h.workspace.nodeStates,
        activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
        heldButtons: h.workspace.heldButtons,
        getPendingSwitchLevel: h.workspace.getPendingSwitchLevel,
      });
      const cledNode = getComponentLayerNodes(stage)[1];
      expect(cledNode).toBeDefined();
      if (!cledNode) return;

      const unlitTints: number[] = [];
      const unlitHalos: DisplayNodeLike[] = [];
      walkDisplayTree(cledNode, (n) => {
        if (typeof n.tint === 'number') unlitTints.push(n.tint);
        if (n.blendMode === 'add') unlitHalos.push(n);
      });
      expect(unlitTints.some((t) => t === 0x1e2430 || t === 0x1a1f26)).toBe(true);
      expect(unlitHalos.length).toBeGreaterThan(0);
      for (const halo of unlitHalos) {
        expect(halo.visible === false || halo.alpha === 0).toBe(true);
      }

      // Live change to 0xE3 (#FF00FF): lit lens + halo visible
      h.workspace.pokeByteInput(in8.id, 0xe3);
      h.workerTransport.stepScheduledSlice(16);
      h.workspace.pollTelemetryNow();
      renderer.updateLiveSignals({
        nodeStates: h.workspace.nodeStates,
        activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
        heldButtons: h.workspace.heldButtons,
        getPendingSwitchLevel: h.workspace.getPendingSwitchLevel,
      });

      const litTints: number[] = [];
      const litHalos: DisplayNodeLike[] = [];
      walkDisplayTree(cledNode, (n) => {
        if (typeof n.tint === 'number') litTints.push(n.tint);
        if (n.blendMode === 'add') litHalos.push(n);
      });
      expect(litTints).toContain(0xff00ff);
      expect(
        litHalos.some(
          (halo) =>
            halo.visible !== false &&
            (halo.alpha ?? 0) >= RENDERER_ALPHAS.ledHaloLit - 1e-6 &&
            halo.tint === 0xff00ff,
        ),
      ).toBe(true);
    });
  });

  // =========================================================================
  // COMP-021: io_scope_8 (5 tests)
  // =========================================================================
  describe('COMP-021: io_scope_8 (8-Bit Scope)', () => {
    it('T1-P5-SCOPE8-01: catalog & pin contract matches Indicators & Displays 5x9 spec', () => {
      const desc = getComponentDescriptor('io_scope_8');
      expect(desc).toBeDefined();
      expect(desc?.category).toBe('Indicators & Displays');
      expect(desc?.gridWidth).toBe(5);
      expect(desc?.gridHeight).toBe(9);
      expect(desc?.defaultParams).toEqual({ radix: 'dec', signed: false });
      expect(desc?.inputs).toEqual(
        SCOPE8_PINS.map((name, i) => ({
          name,
          direction: 'input' as const,
          index: i,
          bitWidth: 1 as const,
          localX: 0,
          localY: i + 1,
        })),
      );
      expect(desc?.outputs).toEqual([]);
    });

    it('T1-P5-SCOPE8-02: unsigned decimal formatting (0xAC -> "172", DEC badge)', async () => {
      expect(formatByteValue(0xac, 'dec', false)).toBe('172');

      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const in8 = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0xac } });
      const scope = h.workspace.placeComponent('io_scope_8', pt(8, 0), {
        params: { radix: 'dec', signed: false },
      });
      expect(in8 && scope).toBeTruthy();
      if (!in8 || !scope) return;

      wireBusPins(h, in8, OUT8_PINS, scope, SCOPE8_PINS);
      await h.workspace.waitForWorkerSync();
      const { renderer, stage } = await createTestRenderer();
      renderer.syncState(
        makeRendererState({
          components: h.workspace.activeProject.schematic.components,
          componentNodes: h.workspace.lastValidComponentNodes,
          nodeStates: h.workspace.nodeStates,
          activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
        }),
      );
      renderer.updateLiveSignals({
        nodeStates: h.workspace.nodeStates,
        activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
        heldButtons: h.workspace.heldButtons,
        getPendingSwitchLevel: h.workspace.getPendingSwitchLevel,
      });

      const texts = collectComponentTexts(stage, 1);
      expect(texts).toContain('172');
      expect(texts).toContain('DEC');
    });

    it('T1-P5-SCOPE8-03: 8-char zero-padded binary formatting (0x05 -> "00000101", 0xAC -> "10101100", BIN badge)', async () => {
      expect(formatByteValue(0x05, 'bin')).toBe('00000101');
      expect(formatByteValue(0xac, 'bin')).toBe('10101100');

      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const in8 = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x05 } });
      const scope = h.workspace.placeComponent('io_scope_8', pt(8, 0), {
        params: { radix: 'bin', signed: false },
      });
      expect(in8 && scope).toBeTruthy();
      if (!in8 || !scope) return;

      wireBusPins(h, in8, OUT8_PINS, scope, SCOPE8_PINS);
      await h.workspace.waitForWorkerSync();
      const { renderer, stage } = await createTestRenderer();
      renderer.syncState(
        makeRendererState({
          components: h.workspace.activeProject.schematic.components,
          componentNodes: h.workspace.lastValidComponentNodes,
          nodeStates: h.workspace.nodeStates,
          activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
        }),
      );

      for (const [val, expectedText] of [
        [0x05, '00000101'],
        [0xac, '10101100'],
      ] as const) {
        h.workspace.pokeByteInput(in8.id, val);
        h.workerTransport.stepScheduledSlice(16);
        h.workspace.pollTelemetryNow();
        renderer.updateLiveSignals({
          nodeStates: h.workspace.nodeStates,
          activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
          heldButtons: h.workspace.heldButtons,
          getPendingSwitchLevel: h.workspace.getPendingSwitchLevel,
        });

        const texts = collectComponentTexts(stage, 1);
        expect(texts).toContain(expectedText);
        expect(texts).toContain('BIN');
      }
    });

    it('T1-P5-SCOPE8-04: uppercase 2-digit hex formatting (0x0A -> "0x0A", 0xAC -> "0xAC", HEX badge)', async () => {
      expect(formatByteValue(0x0a, 'hex')).toBe('0x0A');
      expect(formatByteValue(0xac, 'hex')).toBe('0xAC');

      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const in8 = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x0a } });
      const scope = h.workspace.placeComponent('io_scope_8', pt(8, 0), {
        params: { radix: 'hex', signed: false },
      });
      expect(in8 && scope).toBeTruthy();
      if (!in8 || !scope) return;

      wireBusPins(h, in8, OUT8_PINS, scope, SCOPE8_PINS);
      await h.workspace.waitForWorkerSync();
      const { renderer, stage } = await createTestRenderer();
      renderer.syncState(
        makeRendererState({
          components: h.workspace.activeProject.schematic.components,
          componentNodes: h.workspace.lastValidComponentNodes,
          nodeStates: h.workspace.nodeStates,
          activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
        }),
      );

      for (const [val, expectedText] of [
        [0x0a, '0x0A'],
        [0xac, '0xAC'],
      ] as const) {
        h.workspace.pokeByteInput(in8.id, val);
        h.workerTransport.stepScheduledSlice(16);
        h.workspace.pollTelemetryNow();
        renderer.updateLiveSignals({
          nodeStates: h.workspace.nodeStates,
          activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
          heldButtons: h.workspace.heldButtons,
          getPendingSwitchLevel: h.workspace.getPendingSwitchLevel,
        });

        const texts = collectComponentTexts(stage, 1);
        expect(texts).toContain(expectedText);
        expect(texts).toContain('HEX');
      }
    });

    it('T1-P5-SCOPE8-05: 8-pip bit bar matches in7..in0 (MSB left to LSB right) and visual params are stripped from FlattenedNetlist', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      // 0xA3 = 0b10100011 -> MSB in7..in0 = [1, 0, 1, 0, 0, 0, 1, 1]
      const in8 = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0xa3 } });
      const scope = h.workspace.placeComponent('io_scope_8', pt(8, 0), {
        params: { radix: 'dec', signed: true },
      });
      expect(in8 && scope).toBeTruthy();
      if (!in8 || !scope) return;

      wireBusPins(h, in8, OUT8_PINS, scope, SCOPE8_PINS);
      await h.workspace.waitForWorkerSync();

      // Visual params stripped from FlattenedNetlist
      const compiled = compileSchematic(h.workspace.activeProject.schematic, {
        netlistGeneration: 1,
      });
      expect(compiled.ok).toBe(true);
      if (compiled.ok) {
        const netScope = compiled.netlist.components.find((c) => c.id === scope.id);
        expect(netScope?.params).toEqual({});
      }

      const { renderer, stage } = await createTestRenderer();
      renderer.syncState(
        makeRendererState({
          components: h.workspace.activeProject.schematic.components,
          componentNodes: h.workspace.lastValidComponentNodes,
          nodeStates: h.workspace.nodeStates,
          activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
        }),
      );
      renderer.updateLiveSignals({
        nodeStates: h.workspace.nodeStates,
        activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
        heldButtons: h.workspace.heldButtons,
        getPendingSwitchLevel: h.workspace.getPendingSwitchLevel,
      });

      const scopeNode = getComponentLayerNodes(stage)[1];
      expect(scopeNode).toBeDefined();
      if (scopeNode) {
        // Signed 0xA3 = 163 - 256 = -93
        const texts = collectComponentTexts(stage, 1);
        expect(texts).toContain('-93');

        // 8-pip bit-bar tints (MSB in7 left to LSB in0 right): 0xA3 = 0b10100011 -> [1,0,1,0,0,0,1,1]
        const bodyChildren = scopeNode.children?.[0]?.children ?? [];
        const pipNodes = bodyChildren.filter(
          (c) => (c.children?.length ?? 0) === 0 && c.y === 174 && (c.x ?? 0) >= 30,
        );
        expect(pipNodes).toHaveLength(8);
        const orderedPips = [...pipNodes].sort((a, b) => (a.x ?? 0) - (b.x ?? 0));
        const pipXs = orderedPips.map((p) => p.x);
        const hasDistinctX = new Set(pipXs).size === 8;
        expect(hasDistinctX).toBe(true);
        expect(pipXs).toEqual([37, 46, 55, 64, 73, 82, 91, 100]);
        const pipTints = orderedPips.map((p) => p.tint);
        expect(pipTints).toEqual([
          0x3b82f6, 0x484f58, 0x3b82f6, 0x484f58, 0x484f58, 0x484f58, 0x3b82f6, 0x3b82f6,
        ]);
      }
    });
  });
});
