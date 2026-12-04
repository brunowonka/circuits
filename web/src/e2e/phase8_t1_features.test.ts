import { Container } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ALU_OPCODE_TABLE,
  type ComponentId,
  ComponentIdAllocator,
  type FlattenedNetlist,
  type GridX,
  type GridY,
  LED_COLOR_TOKENS,
  type LedColor,
  type LogicLevel,
  type MemoryChunkDto,
  type NetlistComponent,
  PALETTE_CATEGORY_ORDER,
  type PlacedComponent,
  type RotationDeg,
  asComponentId,
  asGridX,
  asGridY,
  asNodeId,
  compileSchematic,
  createCustomIcRegistry,
  createEmptyProject,
  decodeMemoryChunks,
  encodeBase64,
  encodeMemoryChunks,
  getAllCatalogDescriptors,
  getComponentDescriptor,
  getComponentPinWorldPositions,
  searchCatalog,
} from '../core';
import {
  type PixiSchematicRenderer,
  RENDERER_COLORS,
  RENDERER_LED_COLORS,
  type SchematicRendererState,
  SchematicScene,
  createRendererAssets,
  destroyRendererAssets,
  getComponentWorldBounds,
} from '../renderer';
import pixiSchematicRendererRaw from '../renderer/PixiSchematicRenderer.ts?raw';
import schematicSceneRaw from '../renderer/SchematicScene.ts?raw';
import { exportProjectBundle, importProjectBundle, parseProjectDocument } from '../storage';
import partsPaletteSvelteRaw from '../ui/components/PartsPalette.svelte?raw';
import pixiCanvasSvelteRaw from '../ui/components/PixiCanvas.svelte?raw';
import propertyInspectorSvelteRaw from '../ui/components/PropertyInspector.svelte?raw';
import memoryDetailModalSvelteRaw from '../ui/modals/MemoryDetailModal.svelte?raw';
import {
  DEFAULT_VRAM_DIR_ENTRIES,
  type MainToWorkerMessage,
  MockSimBackend,
  type SimBackend,
  U32_ACTIVE_VRAM_COUNT,
  U32_VRAM_DIR_MAX_ENTRIES,
  U32_VRAM_DIR_OFFSET,
  U32_VRAM_POOL_BYTE_LENGTH,
  U32_VRAM_POOL_OFFSET,
  type WorkerToMainMessage,
  alignUp64,
  allocateArena,
  createDefaultSimBackend,
} from '../worker';
import {
  type E2EWorkspaceHarness,
  assertComponentPinSignals,
  createE2EWorkspaceHarness,
  runWorkerTicksAndPoll,
} from './harness';
import { InMemoryWorkerTransport } from './mocks';
import {
  buildRendererStateFromWorkspace,
  collectDisplayTexts,
  createFakePixiApp,
  createMockHost,
  createSampleRenderer,
  getWorldLayers,
  readScopeByte,
  walkDisplayTree,
} from './sampleFixtures';

type ReadMemoryRpc = {
  readonly type: 'ReadMemory';
  readonly requestId: number;
  readonly componentId: ComponentId;
  readonly offset: number;
  readonly length: number;
};

type WriteMemoryRpc = {
  readonly type: 'WriteMemory';
  readonly requestId: number;
  readonly componentId: ComponentId;
  readonly offset: number;
  readonly data: Uint8Array;
};

type MemoryDataRpc = {
  readonly type: 'MemoryData';
  readonly requestId: number;
  readonly componentId: ComponentId;
  readonly offset: number;
  readonly data: Uint8Array;
  readonly tick: bigint;
  readonly arenaGeneration: number;
  readonly netlistGeneration: number;
};

type ExtendedMainToWorkerMessage = MainToWorkerMessage | ReadMemoryRpc | WriteMemoryRpc;
type ExtendedWorkerToMainMessage = WorkerToMainMessage | MemoryDataRpc;

const activeHarnesses: E2EWorkspaceHarness[] = [];
const activeRenderers: PixiSchematicRenderer[] = [];
const activeScenes: SchematicScene[] = [];
const activeAssets: ReturnType<typeof createRendererAssets>[] = [];
const activeBackends: SimBackend[] = [];
const activeTransports: InMemoryWorkerTransport[] = [];

async function makeHarness(
  options: Parameters<typeof createE2EWorkspaceHarness>[0] = {},
): Promise<E2EWorkspaceHarness> {
  const h = await createE2EWorkspaceHarness({
    manualStepping: true,
    autoStartPolling: false,
    ...options,
  });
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
  midOffsetX?: number,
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
    return;
  }
  const midX = asGridX(
    midOffsetX !== undefined ? fromPin.x + midOffsetX : Math.trunc((fromPin.x + toPin.x) / 2),
  );
  if (midX === fromPin.x || midX === toPin.x) {
    h.workspace.commitWireRoute([
      { x: fromPin.x, y: fromPin.y },
      { x: toPin.x, y: fromPin.y },
      { x: toPin.x, y: toPin.y },
    ]);
    return;
  }
  h.workspace.commitWireRoute([
    { x: fromPin.x, y: fromPin.y },
    { x: midX, y: fromPin.y },
    { x: midX, y: toPin.y },
    { x: toPin.x, y: toPin.y },
  ]);
}

function collectSchematicPinXColumns(h: E2EWorkspaceHarness): ReadonlySet<number> {
  const cols = new Set<number>();
  for (const comp of h.workspace.activeProject.schematic.components) {
    for (const pin of getComponentPinWorldPositions(comp, h.workspace.customIcRegistry)) {
      cols.add(pin.x);
    }
  }
  return cols;
}

function wireBitBus(
  h: E2EWorkspaceHarness,
  fromComp: PlacedComponent,
  fromPrefix: string,
  toComp: PlacedComponent,
  toPrefix: string,
  width: number,
  fromStart = 0,
  toStart = 0,
  laneBaseOffsetX = 1,
): void {
  const fromPins = getComponentPinWorldPositions(fromComp, h.workspace.customIcRegistry);
  const toPins = getComponentPinWorldPositions(toComp, h.workspace.customIcRegistry);
  const fromPin0 = fromPins.find((p) => p.name === `${fromPrefix}${fromStart}`);
  const toPin0 = toPins.find((p) => p.name === `${toPrefix}${toStart}`);
  if (fromPin0 === undefined || toPin0 === undefined) {
    throw new Error(`Missing bus start pin ${fromPrefix}${fromStart} or ${toPrefix}${toStart}.`);
  }
  const descending = toPin0.y > fromPin0.y;
  const dirSign = toPin0.x >= fromPin0.x ? 1 : -1;
  const pinCols = collectSchematicPinXColumns(h);
  const laneOffsets: number[] = [];
  let offset = laneBaseOffsetX;
  while (laneOffsets.length < width) {
    const candidateX = fromPin0.x + dirSign * offset;
    if (!pinCols.has(candidateX)) {
      laneOffsets.push(dirSign * offset);
    }
    offset += 1;
  }
  for (let i = 0; i < width; i++) {
    const laneIdx = descending ? width - 1 - i : i;
    wirePinToPin(
      h,
      fromComp,
      `${fromPrefix}${fromStart + i}`,
      toComp,
      `${toPrefix}${toStart + i}`,
      laneOffsets[laneIdx],
    );
  }
}

async function pulseClockSwitch(
  h: E2EWorkspaceHarness,
  clkSwitchId: ComponentId,
  ticksOnHigh = 1,
  ticksOnLow = 1,
): Promise<void> {
  h.workspace.toggleSwitch(clkSwitchId);
  await runWorkerTicksAndPoll(h, ticksOnHigh);
  h.workspace.toggleSwitch(clkSwitchId);
  await runWorkerTicksAndPoll(h, ticksOnLow);
}

function readPinByte(
  h: E2EWorkspaceHarness,
  compId: ComponentId,
  prefix: string,
  width = 8,
): number {
  const states = h.workspace.getComponentPinStates(compId);
  let value = 0;
  for (let i = 0; i < width; i++) {
    if ((states[`${prefix}${i}`] ?? 0) === 1) {
      value |= 1 << i;
    }
  }
  return value;
}

interface SabVramDescriptor {
  readonly componentId: number;
  readonly byteOffset: number;
  readonly byteLength: number;
  readonly width: number;
  readonly height: number;
  readonly pixelFormat: number;
  readonly strideBytes: number;
  readonly dirtyGeneration: number;
  readonly reserved: number;
}

function readSabVramHeader(sab: SharedArrayBuffer): {
  readonly vramDirOffset: number;
  readonly vramDirMaxEntries: number;
  readonly vramPoolOffset: number;
  readonly vramPoolByteLength: number;
  readonly activeVramCount: number;
} {
  const u32 = new Uint32Array(sab);
  return {
    vramDirOffset: u32[U32_VRAM_DIR_OFFSET] ?? 0,
    vramDirMaxEntries: u32[U32_VRAM_DIR_MAX_ENTRIES] ?? 0,
    vramPoolOffset: u32[U32_VRAM_POOL_OFFSET] ?? 0,
    vramPoolByteLength: u32[U32_VRAM_POOL_BYTE_LENGTH] ?? 0,
    activeVramCount: Atomics.load(u32, U32_ACTIVE_VRAM_COUNT),
  };
}

function readSabVramEntry(sab: SharedArrayBuffer, slot: number): SabVramDescriptor {
  const u32 = new Uint32Array(sab);
  const vramDirOffset = u32[U32_VRAM_DIR_OFFSET] ?? 0;
  const base = vramDirOffset + slot * 32;
  const dv = new DataView(sab);
  return {
    componentId: Number(dv.getBigUint64(base + 0x00, true)),
    byteOffset: dv.getUint32(base + 0x08, true),
    byteLength: dv.getUint32(base + 0x0c, true),
    width: dv.getUint16(base + 0x10, true),
    height: dv.getUint16(base + 0x12, true),
    pixelFormat: dv.getUint16(base + 0x14, true),
    strideBytes: dv.getUint16(base + 0x16, true),
    dirtyGeneration: Atomics.load(u32, (base + 0x18) >>> 2),
    reserved: dv.getUint32(base + 0x1c, true),
  };
}

function readSabVramBytes(sab: SharedArrayBuffer, slot: number): Uint8Array {
  const desc = readSabVramEntry(sab, slot);
  return new Uint8Array(sab, desc.byteOffset, desc.byteLength).slice();
}

function createRawTransportSession(manualStepping = false): {
  readonly transport: InMemoryWorkerTransport;
  sendAndWait(msg: ExtendedMainToWorkerMessage): Promise<ExtendedWorkerToMainMessage>;
  waitForReady(): Promise<ExtendedWorkerToMainMessage>;
} {
  const received: ExtendedWorkerToMainMessage[] = [];
  const waiters: Array<{
    readonly match: (msg: ExtendedWorkerToMainMessage) => boolean;
    readonly resolve: (msg: ExtendedWorkerToMainMessage) => void;
  }> = [];

  const transport = new InMemoryWorkerTransport({
    manualStepping,
    onWorkerToMain: (msg) => {
      const extMsg = msg as ExtendedWorkerToMainMessage;
      received.push(extMsg);
      for (let i = 0; i < waiters.length; i++) {
        const w = waiters[i];
        if (w?.match(extMsg)) {
          waiters.splice(i, 1);
          w.resolve(extMsg);
          return;
        }
      }
    },
  });
  activeTransports.push(transport);

  const waitForMatch = (
    match: (msg: ExtendedWorkerToMainMessage) => boolean,
  ): Promise<ExtendedWorkerToMainMessage> => {
    const existingIdx = received.findIndex(match);
    if (existingIdx >= 0) {
      const found = received[existingIdx];
      if (found !== undefined) {
        return Promise.resolve(found);
      }
    }
    return new Promise((resolve) => {
      waiters.push({ match, resolve });
    });
  };

  return {
    transport,
    waitForReady: () => waitForMatch((msg) => msg.type === 'WorkerReady'),
    sendAndWait: (msg) => {
      const p = waitForMatch(
        (res) =>
          (res.type === 'CommandAck' || res.type === 'CommandError' || res.type === 'MemoryData') &&
          res.requestId === msg.requestId,
      );
      (transport as unknown as { postMessage(m: ExtendedMainToWorkerMessage): void }).postMessage(
        msg,
      );
      return p;
    },
  };
}

function makeRawNetlist(
  components: readonly NetlistComponent[],
  nodeCount: number,
  netlistGeneration = 1,
): FlattenedNetlist {
  return {
    schemaVersion: 1,
    netlistGeneration,
    nodeCount,
    components,
  };
}

function makePin(nodeId: number): {
  readonly bitWidth: 1;
  readonly nodes: readonly [ReturnType<typeof asNodeId>];
} {
  return { bitWidth: 1, nodes: [asNodeId(nodeId)] };
}

function makeSceneInput(
  components: readonly PlacedComponent[],
  overrides: Partial<Parameters<SchematicScene['syncState']>[0]> = {},
) {
  return {
    components,
    wires: [],
    customIcs: createCustomIcRegistry(),
    selectedComponentIds: [],
    selectedWireIds: [],
    compileDiagnostics: [],
    componentNodes: new Map(),
    wireNodes: new Map(),
    junctionPoints: [],
    gridVisible: true,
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
    const a = activeAssets.pop();
    if (a !== undefined) {
      destroyRendererAssets(a);
    }
  }
  while (activeHarnesses.length > 0) {
    activeHarnesses.pop()?.dispose();
  }
  while (activeTransports.length > 0) {
    activeTransports.pop()?.terminate();
  }
  while (activeBackends.length > 0) {
    activeBackends.pop()?.dispose?.();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Phase 8 Tier 1: Component Library Expansion Feature Coverage (96 Tests)', () => {
  // =========================================================================
  // 1. COMP-022: seq_roll_latch_8 (5 tests)
  // =========================================================================
  describe('F1 (COMP-022): seq_roll_latch_8', () => {
    it('T1-P8-F01-01: catalog descriptor defines 5x16 footprint, 14 inputs, 9 outputs, and 4 rotations', () => {
      const desc = getComponentDescriptor('seq_roll_latch_8');
      expect(desc).toBeDefined();
      expect(desc?.category).toBe('Sequential');
      expect(desc?.gridWidth).toBe(5);
      expect(desc?.gridHeight).toBe(16);
      expect(desc?.inputs.map((p) => p.name)).toEqual([
        'd0',
        'd1',
        'd2',
        'd3',
        'd4',
        'd5',
        'd6',
        'd7',
        'load',
        'dir',
        'cin',
        'thru_c',
        'clk',
        'rst',
      ]);
      expect(desc?.outputs.map((p) => p.name)).toEqual([
        'q0',
        'q1',
        'q2',
        'q3',
        'q4',
        'q5',
        'q6',
        'q7',
        'cout',
      ]);
      const rotations: readonly RotationDeg[] = [0, 90, 180, 270];
      for (const rotation of rotations) {
        const comp: PlacedComponent = {
          id: asComponentId(1),
          typeId: 'seq_roll_latch_8',
          x: asGridX(10),
          y: asGridY(10),
          rotation,
          label: 'RL',
          params: {},
        };
        const pins = getComponentPinWorldPositions(comp);
        expect(pins).toHaveLength(23);
      }
    });

    it('T1-P8-F01-02: parallel load captures d0..d7 on rising clk and clears cout to 0', async () => {
      const h = await makeHarness();
      const dIn = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0xa5 } });
      const loadSw = h.workspace.placeComponent('io_switch', pt(4, 10), {
        params: { defaultState: 1 },
      });
      const clkSw = h.workspace.placeComponent('io_switch', pt(4, 14), {
        params: { defaultState: 0 },
      });
      const latch = h.workspace.placeComponent('seq_roll_latch_8', pt(16, 0));
      expect(dIn && loadSw && clkSw && latch).toBeTruthy();
      if (!dIn || !loadSw || !clkSw || !latch) return;

      wireBitBus(h, dIn, 'out', latch, 'd', 8);
      wirePinToPin(h, loadSw, 'out', latch, 'load');
      wirePinToPin(h, clkSw, 'out', latch, 'clk');
      expect(h.workspace.compileDiagnostics).toEqual([]);

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, latch.id, 'q')).toBe(0x00);

      await pulseClockSwitch(h, clkSw.id);
      expect(readPinByte(h, latch.id, 'q')).toBe(0xa5);
      assertComponentPinSignals(h.workspace, latch.id, { cout: 0 });
    });

    it('T1-P8-F01-03: circular Roll Left (dir=0, thru_c=0) rotates MSB to LSB and outputs cout', async () => {
      const h = await makeHarness();
      const dIn = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x81 } });
      const loadSw = h.workspace.placeComponent('io_switch', pt(4, 10), {
        params: { defaultState: 1 },
      });
      const clkSw = h.workspace.placeComponent('io_switch', pt(4, 14), {
        params: { defaultState: 0 },
      });
      const latch = h.workspace.placeComponent('seq_roll_latch_8', pt(16, 0));
      expect(dIn && loadSw && clkSw && latch).toBeTruthy();
      if (!dIn || !loadSw || !clkSw || !latch) return;

      wireBitBus(h, dIn, 'out', latch, 'd', 8);
      wirePinToPin(h, loadSw, 'out', latch, 'load');
      wirePinToPin(h, clkSw, 'out', latch, 'clk');
      expect(h.workspace.compileDiagnostics).toEqual([]);

      await pulseClockSwitch(h, clkSw.id);
      expect(readPinByte(h, latch.id, 'q')).toBe(0x81);

      h.workspace.toggleSwitch(loadSw.id);
      await pulseClockSwitch(h, clkSw.id);
      expect(readPinByte(h, latch.id, 'q')).toBe(0x03);
      assertComponentPinSignals(h.workspace, latch.id, { cout: 1 });

      await pulseClockSwitch(h, clkSw.id);
      expect(readPinByte(h, latch.id, 'q')).toBe(0x06);
      assertComponentPinSignals(h.workspace, latch.id, { cout: 0 });
    });

    it('T1-P8-F01-04: circular Roll Right (dir=1, thru_c=0) rotates LSB to MSB and outputs cout', async () => {
      const h = await makeHarness();
      const dIn = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x81 } });
      const loadSw = h.workspace.placeComponent('io_switch', pt(4, 10), {
        params: { defaultState: 1 },
      });
      const dirSw = h.workspace.placeComponent('io_switch', pt(8, 11), {
        params: { defaultState: 1 },
      });
      const clkSw = h.workspace.placeComponent('io_switch', pt(4, 14), {
        params: { defaultState: 0 },
      });
      const latch = h.workspace.placeComponent('seq_roll_latch_8', pt(16, 0));
      expect(dIn && loadSw && dirSw && clkSw && latch).toBeTruthy();
      if (!dIn || !loadSw || !dirSw || !clkSw || !latch) return;

      wireBitBus(h, dIn, 'out', latch, 'd', 8);
      wirePinToPin(h, loadSw, 'out', latch, 'load');
      wirePinToPin(h, dirSw, 'out', latch, 'dir');
      wirePinToPin(h, clkSw, 'out', latch, 'clk');
      expect(h.workspace.compileDiagnostics).toEqual([]);

      await pulseClockSwitch(h, clkSw.id);
      expect(readPinByte(h, latch.id, 'q')).toBe(0x81);

      h.workspace.toggleSwitch(loadSw.id);
      await pulseClockSwitch(h, clkSw.id);
      expect(readPinByte(h, latch.id, 'q')).toBe(0xc0);
      assertComponentPinSignals(h.workspace, latch.id, { cout: 1 });

      await pulseClockSwitch(h, clkSw.id);
      expect(readPinByte(h, latch.id, 'q')).toBe(0x60);
      assertComponentPinSignals(h.workspace, latch.id, { cout: 0 });
    });

    it('T1-P8-F01-05: 9-bit roll through carry (thru_c=1) uses cin and async rst clears q and cout', async () => {
      const h = await makeHarness();
      const dIn = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x80 } });
      const loadSw = h.workspace.placeComponent('io_switch', pt(2, 9), {
        params: { defaultState: 1 },
      });
      const dirSw = h.workspace.placeComponent('io_switch', pt(2, 12), {
        params: { defaultState: 0 },
      });
      const cinSw = h.workspace.placeComponent('io_switch', pt(2, 15), {
        params: { defaultState: 1 },
      });
      const thruSw = h.workspace.placeComponent('io_switch', pt(2, 18), {
        params: { defaultState: 1 },
      });
      const clkSw = h.workspace.placeComponent('io_switch', pt(2, 21), {
        params: { defaultState: 0 },
      });
      const rstSw = h.workspace.placeComponent('io_switch', pt(2, 24), {
        params: { defaultState: 0 },
      });
      const latch = h.workspace.placeComponent('seq_roll_latch_8', pt(16, 0));
      expect(dIn && loadSw && dirSw && cinSw && thruSw && clkSw && rstSw && latch).toBeTruthy();
      if (!dIn || !loadSw || !dirSw || !cinSw || !thruSw || !clkSw || !rstSw || !latch) return;

      wireBitBus(h, dIn, 'out', latch, 'd', 8);
      wirePinToPin(h, loadSw, 'out', latch, 'load', 1);
      wirePinToPin(h, dirSw, 'out', latch, 'dir', 2);
      wirePinToPin(h, cinSw, 'out', latch, 'cin', 3);
      wirePinToPin(h, thruSw, 'out', latch, 'thru_c', 4);
      wirePinToPin(h, clkSw, 'out', latch, 'clk', 5);
      wirePinToPin(h, rstSw, 'out', latch, 'rst', 6);
      expect(h.workspace.compileDiagnostics).toEqual([]);

      await pulseClockSwitch(h, clkSw.id);
      expect(readPinByte(h, latch.id, 'q')).toBe(0x80);

      h.workspace.toggleSwitch(loadSw.id);
      await pulseClockSwitch(h, clkSw.id);
      expect(readPinByte(h, latch.id, 'q')).toBe(0x01);
      assertComponentPinSignals(h.workspace, latch.id, { cout: 1 });

      h.workspace.toggleSwitch(dirSw.id);
      h.workspace.toggleSwitch(cinSw.id);
      await pulseClockSwitch(h, clkSw.id);
      expect(readPinByte(h, latch.id, 'q')).toBe(0x00);
      assertComponentPinSignals(h.workspace, latch.id, { cout: 1 });

      h.workspace.toggleSwitch(cinSw.id);
      await pulseClockSwitch(h, clkSw.id);
      expect(readPinByte(h, latch.id, 'q')).toBe(0x80);
      assertComponentPinSignals(h.workspace, latch.id, { cout: 0 });

      h.workspace.toggleSwitch(rstSw.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, latch.id, 'q')).toBe(0x00);
      assertComponentPinSignals(h.workspace, latch.id, { cout: 0 });
    });
  });

  // =========================================================================
  // 2. COMP-023: mux_2to1_1 (5 tests)
  // =========================================================================
  describe('F2 (COMP-023): mux_2to1_1', () => {
    it('T1-P8-F02-01: catalog descriptor defines 3x5 Multiplexers component with a, b, sel -> out', () => {
      const desc = getComponentDescriptor('mux_2to1_1');
      expect(desc?.category).toBe('Multiplexers');
      expect(desc?.gridWidth).toBe(3);
      expect(desc?.gridHeight).toBe(5);
      expect(desc?.inputs.map((p) => p.name)).toEqual(['a', 'b', 'sel']);
      expect(desc?.outputs.map((p) => p.name)).toEqual(['out']);
    });

    it('T1-P8-F02-02: sel=0 routes input a to out across both logic levels', async () => {
      const h = await makeHarness();
      const swA = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 1 },
      });
      const swB = h.workspace.placeComponent('io_switch', pt(0, 3), {
        params: { defaultState: 0 },
      });
      const swSel = h.workspace.placeComponent('io_switch', pt(0, 6), {
        params: { defaultState: 0 },
      });
      const mux = h.workspace.placeComponent('mux_2to1_1', pt(10, 1));
      expect(swA && swB && swSel && mux).toBeTruthy();
      if (!swA || !swB || !swSel || !mux) return;

      wirePinToPin(h, swA, 'out', mux, 'a', 2);
      wirePinToPin(h, swB, 'out', mux, 'b', 3);
      wirePinToPin(h, swSel, 'out', mux, 'sel', 4);
      expect(h.workspace.compileDiagnostics).toEqual([]);

      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, mux.id, { out: 1 });

      h.workspace.toggleSwitch(swA.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, mux.id, { out: 0 });
    });

    it('T1-P8-F02-03: sel=1 routes input b to out across both logic levels', async () => {
      const h = await makeHarness();
      const swA = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 0 },
      });
      const swB = h.workspace.placeComponent('io_switch', pt(0, 3), {
        params: { defaultState: 1 },
      });
      const swSel = h.workspace.placeComponent('io_switch', pt(0, 6), {
        params: { defaultState: 1 },
      });
      const mux = h.workspace.placeComponent('mux_2to1_1', pt(10, 1));
      expect(swA && swB && swSel && mux).toBeTruthy();
      if (!swA || !swB || !swSel || !mux) return;

      wirePinToPin(h, swA, 'out', mux, 'a', 2);
      wirePinToPin(h, swB, 'out', mux, 'b', 3);
      wirePinToPin(h, swSel, 'out', mux, 'sel', 4);

      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, mux.id, { out: 1 });

      h.workspace.toggleSwitch(swB.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, mux.id, { out: 0 });
    });

    it('T1-P8-F02-04: toggling sel dynamically switches output between a and b in 1 tick', async () => {
      const h = await makeHarness();
      const swA = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 1 },
      });
      const swB = h.workspace.placeComponent('io_switch', pt(0, 3), {
        params: { defaultState: 0 },
      });
      const swSel = h.workspace.placeComponent('io_switch', pt(0, 6), {
        params: { defaultState: 0 },
      });
      const mux = h.workspace.placeComponent('mux_2to1_1', pt(10, 1));
      expect(swA && swB && swSel && mux).toBeTruthy();
      if (!swA || !swB || !swSel || !mux) return;

      wirePinToPin(h, swA, 'out', mux, 'a', 2);
      wirePinToPin(h, swB, 'out', mux, 'b', 3);
      wirePinToPin(h, swSel, 'out', mux, 'sel', 4);

      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, mux.id, { out: 1 });

      h.workspace.toggleSwitch(swSel.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, mux.id, { out: 0 });

      h.workspace.toggleSwitch(swSel.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, mux.id, { out: 1 });
    });

    it('T1-P8-F02-05: rotated mux_2to1_1 (90, 180, 270 deg) routes wires and simulates accurately', async () => {
      for (const rotation of [90, 180, 270] as const) {
        const h = await makeHarness();
        const baseSwY = rotation === 90 ? 0 : 12;
        const swA = h.workspace.placeComponent('io_switch', pt(0, baseSwY), {
          params: { defaultState: 0 },
        });
        const swB = h.workspace.placeComponent('io_switch', pt(0, baseSwY + 2), {
          params: { defaultState: 1 },
        });
        const swSel = h.workspace.placeComponent('io_switch', pt(0, baseSwY + 4), {
          params: { defaultState: 1 },
        });
        const mux = h.workspace.placeComponent('mux_2to1_1', pt(12, 6), { rotation });
        expect(swA && swB && swSel && mux).toBeTruthy();
        if (!swA || !swB || !swSel || !mux) return;

        const muxPins = getComponentPinWorldPositions(mux);
        const aPin = muxPins.find((p) => p.name === 'a');
        const bPin = muxPins.find((p) => p.name === 'b');
        const selPin = muxPins.find((p) => p.name === 'sel');
        const aOut = getComponentPinWorldPositions(swA).find((p) => p.name === 'out');
        const bOut = getComponentPinWorldPositions(swB).find((p) => p.name === 'out');
        const selOut = getComponentPinWorldPositions(swSel).find((p) => p.name === 'out');
        expect(aPin && bPin && selPin && aOut && bOut && selOut).toBeTruthy();
        if (!aPin || !bPin || !selPin || !aOut || !bOut || !selOut) return;

        if (rotation === 180) {
          h.workspace.commitWireRoute([
            { x: aOut.x, y: aOut.y },
            { x: asGridX(19), y: aOut.y },
            { x: asGridX(19), y: aPin.y },
            { x: aPin.x, y: aPin.y },
          ]);
          h.workspace.commitWireRoute([
            { x: bOut.x, y: bOut.y },
            { x: asGridX(18), y: bOut.y },
            { x: asGridX(18), y: bPin.y },
            { x: bPin.x, y: bPin.y },
          ]);
          h.workspace.commitWireRoute([
            { x: selOut.x, y: selOut.y },
            { x: asGridX(17), y: selOut.y },
            { x: asGridX(17), y: selPin.y },
            { x: selPin.x, y: selPin.y },
          ]);
        } else {
          h.workspace.commitWireRoute([
            { x: aOut.x, y: aOut.y },
            { x: aPin.x, y: aOut.y },
            { x: aPin.x, y: aPin.y },
          ]);
          h.workspace.commitWireRoute([
            { x: bOut.x, y: bOut.y },
            { x: bPin.x, y: bOut.y },
            { x: bPin.x, y: bPin.y },
          ]);
          h.workspace.commitWireRoute([
            { x: selOut.x, y: selOut.y },
            { x: selPin.x, y: selOut.y },
            { x: selPin.x, y: selPin.y },
          ]);
        }
        expect(h.workspace.compileDiagnostics).toEqual([]);

        await runWorkerTicksAndPoll(h, 1);
        assertComponentPinSignals(h.workspace, mux.id, { out: 1 });
      }
    });
  });

  // =========================================================================
  // 3. COMP-024: mux_2to1_4 (5 tests)
  // =========================================================================
  describe('F3 (COMP-024): mux_2to1_4', () => {
    it('T1-P8-F03-01: catalog descriptor defines 4x12 Multiplexers component with 9 inputs and 4 outputs', () => {
      const desc = getComponentDescriptor('mux_2to1_4');
      expect(desc?.category).toBe('Multiplexers');
      expect(desc?.gridWidth).toBe(4);
      expect(desc?.gridHeight).toBe(12);
      expect(desc?.inputs.map((p) => p.name)).toEqual([
        'a0',
        'a1',
        'a2',
        'a3',
        'b0',
        'b1',
        'b2',
        'b3',
        'sel',
      ]);
      expect(desc?.outputs.map((p) => p.name)).toEqual(['out0', 'out1', 'out2', 'out3']);
    });

    it('T1-P8-F03-02: sel=0 forwards 4-bit nibble a0..a3 (0x9) while b0..b3 is 0x6', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x09 } });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 10), { params: { value: 0x06 } });
      const selSw = h.workspace.placeComponent('io_switch', pt(8, 12), {
        params: { defaultState: 0 },
      });
      const mux = h.workspace.placeComponent('mux_2to1_4', pt(16, 0));
      expect(inA && inB && selSw && mux).toBeTruthy();
      if (!inA || !inB || !selSw || !mux) return;

      wireBitBus(h, inA, 'out', mux, 'a', 4);
      wireBitBus(h, inB, 'out', mux, 'b', 4);
      wirePinToPin(h, selSw, 'out', mux, 'sel');
      expect(h.workspace.compileDiagnostics).toEqual([]);

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mux.id, 'out', 4)).toBe(0x9);
    });

    it('T1-P8-F03-03: sel=1 forwards 4-bit nibble b0..b3 (0x6) while a0..a3 is 0x9', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x09 } });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 10), { params: { value: 0x06 } });
      const selSw = h.workspace.placeComponent('io_switch', pt(8, 12), {
        params: { defaultState: 1 },
      });
      const mux = h.workspace.placeComponent('mux_2to1_4', pt(16, 0));
      expect(inA && inB && selSw && mux).toBeTruthy();
      if (!inA || !inB || !selSw || !mux) return;

      wireBitBus(h, inA, 'out', mux, 'a', 4);
      wireBitBus(h, inB, 'out', mux, 'b', 4);
      wirePinToPin(h, selSw, 'out', mux, 'sel');

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mux.id, 'out', 4)).toBe(0x6);
    });

    it('T1-P8-F03-04: sweeps all 16 nibble values (0x0..0xF) through selected channel', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0 } });
      const mux = h.workspace.placeComponent('mux_2to1_4', pt(14, 0));
      expect(inA && mux).toBeTruthy();
      if (!inA || !mux) return;

      wireBitBus(h, inA, 'out', mux, 'a', 4);
      for (let nibble = 0; nibble < 16; nibble++) {
        h.workspace.pokeByteInput(inA.id, nibble);
        await runWorkerTicksAndPoll(h, 1);
        expect(readPinByte(h, mux.id, 'out', 4)).toBe(nibble);
      }
    });

    it('T1-P8-F03-05: enforces strict 1-tick combinational propagation delay on sel change', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x03 } });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 10), { params: { value: 0x0c } });
      const selSw = h.workspace.placeComponent('io_switch', pt(8, 12), {
        params: { defaultState: 0 },
      });
      const mux = h.workspace.placeComponent('mux_2to1_4', pt(16, 0));
      expect(inA && inB && selSw && mux).toBeTruthy();
      if (!inA || !inB || !selSw || !mux) return;

      wireBitBus(h, inA, 'out', mux, 'a', 4);
      wireBitBus(h, inB, 'out', mux, 'b', 4);
      wirePinToPin(h, selSw, 'out', mux, 'sel');

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mux.id, 'out', 4)).toBe(0x3);

      h.workspace.toggleSwitch(selSw.id);
      h.workspace.pollTelemetryNow();
      expect(readPinByte(h, mux.id, 'out', 4)).toBe(0x3);

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mux.id, 'out', 4)).toBe(0xc);
    });
  });

  // =========================================================================
  // 4. COMP-025: mux_2to1_8 (5 tests)
  // =========================================================================
  describe('F4 (COMP-025): mux_2to1_8', () => {
    it('T1-P8-F04-01: catalog descriptor defines 4x20 Multiplexers component with 17 inputs and 8 outputs', () => {
      const desc = getComponentDescriptor('mux_2to1_8');
      expect(desc?.category).toBe('Multiplexers');
      expect(desc?.gridWidth).toBe(4);
      expect(desc?.gridHeight).toBe(20);
      expect(desc?.inputs).toHaveLength(17);
      expect(desc?.inputs[16]?.name).toBe('sel');
      expect(desc?.outputs.map((p) => p.name)).toEqual([
        'out0',
        'out1',
        'out2',
        'out3',
        'out4',
        'out5',
        'out6',
        'out7',
      ]);
    });

    it('T1-P8-F04-02: sel=0 selects 8-bit channel A (0x5A vs 0xA5)', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x5a } });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 9), { params: { value: 0xa5 } });
      const selSw = h.workspace.placeComponent('io_switch', pt(8, 19), {
        params: { defaultState: 0 },
      });
      const mux = h.workspace.placeComponent('mux_2to1_8', pt(14, 0));
      expect(inA && inB && selSw && mux).toBeTruthy();
      if (!inA || !inB || !selSw || !mux) return;

      wireBitBus(h, inA, 'out', mux, 'a', 8);
      wireBitBus(h, inB, 'out', mux, 'b', 8);
      wirePinToPin(h, selSw, 'out', mux, 'sel');
      expect(h.workspace.compileDiagnostics).toEqual([]);

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mux.id, 'out')).toBe(0x5a);
    });

    it('T1-P8-F04-03: sel=1 selects 8-bit channel B (0xA5 vs 0x5A)', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x5a } });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 9), { params: { value: 0xa5 } });
      const selSw = h.workspace.placeComponent('io_switch', pt(8, 19), {
        params: { defaultState: 1 },
      });
      const mux = h.workspace.placeComponent('mux_2to1_8', pt(14, 0));
      expect(inA && inB && selSw && mux).toBeTruthy();
      if (!inA || !inB || !selSw || !mux) return;

      wireBitBus(h, inA, 'out', mux, 'a', 8);
      wireBitBus(h, inB, 'out', mux, 'b', 8);
      wirePinToPin(h, selSw, 'out', mux, 'sel');

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mux.id, 'out')).toBe(0xa5);
    });

    it('T1-P8-F04-04: dynamic sel switching updates 8-bit output between 0x3C and 0xC3', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x3c } });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 9), { params: { value: 0xc3 } });
      const selSw = h.workspace.placeComponent('io_switch', pt(8, 19), {
        params: { defaultState: 0 },
      });
      const mux = h.workspace.placeComponent('mux_2to1_8', pt(14, 0));
      expect(inA && inB && selSw && mux).toBeTruthy();
      if (!inA || !inB || !selSw || !mux) return;

      wireBitBus(h, inA, 'out', mux, 'a', 8);
      wireBitBus(h, inB, 'out', mux, 'b', 8);
      wirePinToPin(h, selSw, 'out', mux, 'sel');

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mux.id, 'out')).toBe(0x3c);

      h.workspace.toggleSwitch(selSw.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mux.id, 'out')).toBe(0xc3);
    });

    it('T1-P8-F04-05: drives io_scope_8 cleanly with 1-tick combinational settle', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x7e } });
      const mux = h.workspace.placeComponent('mux_2to1_8', pt(14, 0));
      const scope = h.workspace.placeComponent('io_scope_8', pt(24, 5));
      expect(inA && mux && scope).toBeTruthy();
      if (!inA || !mux || !scope) return;

      wireBitBus(h, inA, 'out', mux, 'a', 8);
      wireBitBus(h, mux, 'out', scope, 'in', 8);
      expect(h.workspace.compileDiagnostics).toEqual([]);

      await runWorkerTicksAndPoll(h, 1);
      expect(readScopeByte(h.workspace, scope.id)).toBe(0x7e);

      h.workspace.pokeByteInput(inA.id, 0x91);
      await runWorkerTicksAndPoll(h, 1);
      expect(readScopeByte(h.workspace, scope.id)).toBe(0x91);
    });
  });

  // =========================================================================
  // 5. COMP-026: mux_4to1_1 (5 tests)
  // =========================================================================
  describe('F5 (COMP-026): mux_4to1_1', () => {
    it('T1-P8-F05-01: catalog descriptor defines 3x8 Multiplexers component with a,b,c,d,sel0,sel1 -> out', () => {
      const desc = getComponentDescriptor('mux_4to1_1');
      expect(desc?.category).toBe('Multiplexers');
      expect(desc?.gridWidth).toBe(3);
      expect(desc?.gridHeight).toBe(8);
      expect(desc?.inputs.map((p) => p.name)).toEqual(['a', 'b', 'c', 'd', 'sel0', 'sel1']);
      expect(desc?.outputs.map((p) => p.name)).toEqual(['out']);
    });

    it('T1-P8-F05-02: sel1=0, sel0=0 selects channel a', async () => {
      const h = await makeHarness();
      const ch = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0b0001 } });
      const sel = h.workspace.placeComponent('io_input_8', pt(0, 10), { params: { value: 0 } });
      const mux = h.workspace.placeComponent('mux_4to1_1', pt(16, 0));
      expect(ch && sel && mux).toBeTruthy();
      if (!ch || !sel || !mux) return;

      wirePinToPin(h, ch, 'out0', mux, 'a', 2);
      wirePinToPin(h, ch, 'out1', mux, 'b', 3);
      wirePinToPin(h, ch, 'out2', mux, 'c', 4);
      wirePinToPin(h, ch, 'out3', mux, 'd', 5);
      wirePinToPin(h, sel, 'out0', mux, 'sel0', 6);
      wirePinToPin(h, sel, 'out1', mux, 'sel1', 7);

      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, mux.id, { out: 1 });
    });

    it('T1-P8-F05-03: sel1=0, sel0=1 selects channel b', async () => {
      const h = await makeHarness();
      const ch = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0b0010 } });
      const sel = h.workspace.placeComponent('io_input_8', pt(0, 10), { params: { value: 1 } });
      const mux = h.workspace.placeComponent('mux_4to1_1', pt(16, 0));
      expect(ch && sel && mux).toBeTruthy();
      if (!ch || !sel || !mux) return;

      wirePinToPin(h, ch, 'out0', mux, 'a', 2);
      wirePinToPin(h, ch, 'out1', mux, 'b', 3);
      wirePinToPin(h, ch, 'out2', mux, 'c', 4);
      wirePinToPin(h, ch, 'out3', mux, 'd', 5);
      wirePinToPin(h, sel, 'out0', mux, 'sel0', 6);
      wirePinToPin(h, sel, 'out1', mux, 'sel1', 7);

      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, mux.id, { out: 1 });
    });

    it('T1-P8-F05-04: sel1=1, sel0=0 selects channel c', async () => {
      const h = await makeHarness();
      const ch = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0b0100 } });
      const sel = h.workspace.placeComponent('io_input_8', pt(0, 10), { params: { value: 2 } });
      const mux = h.workspace.placeComponent('mux_4to1_1', pt(16, 0));
      expect(ch && sel && mux).toBeTruthy();
      if (!ch || !sel || !mux) return;

      wirePinToPin(h, ch, 'out0', mux, 'a', 2);
      wirePinToPin(h, ch, 'out1', mux, 'b', 3);
      wirePinToPin(h, ch, 'out2', mux, 'c', 4);
      wirePinToPin(h, ch, 'out3', mux, 'd', 5);
      wirePinToPin(h, sel, 'out0', mux, 'sel0', 6);
      wirePinToPin(h, sel, 'out1', mux, 'sel1', 7);

      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, mux.id, { out: 1 });
    });

    it('T1-P8-F05-05: sel1=1, sel0=1 selects channel d', async () => {
      const h = await makeHarness();
      const ch = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0b1000 } });
      const sel = h.workspace.placeComponent('io_input_8', pt(0, 10), { params: { value: 3 } });
      const mux = h.workspace.placeComponent('mux_4to1_1', pt(16, 0));
      expect(ch && sel && mux).toBeTruthy();
      if (!ch || !sel || !mux) return;

      wirePinToPin(h, ch, 'out0', mux, 'a', 2);
      wirePinToPin(h, ch, 'out1', mux, 'b', 3);
      wirePinToPin(h, ch, 'out2', mux, 'c', 4);
      wirePinToPin(h, ch, 'out3', mux, 'd', 5);
      wirePinToPin(h, sel, 'out0', mux, 'sel0', 6);
      wirePinToPin(h, sel, 'out1', mux, 'sel1', 7);

      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, mux.id, { out: 1 });
    });
  });

  // =========================================================================
  // 6. COMP-027: mux_4to1_4 (5 tests)
  // =========================================================================
  describe('F6 (COMP-027): mux_4to1_4', () => {
    it('T1-P8-F06-01: catalog descriptor defines 4x23 Multiplexers component with 18 inputs and 4 outputs', () => {
      const desc = getComponentDescriptor('mux_4to1_4');
      expect(desc?.category).toBe('Multiplexers');
      expect(desc?.gridWidth).toBe(4);
      expect(desc?.gridHeight).toBe(23);
      expect(desc?.inputs).toHaveLength(18);
      expect(desc?.outputs.map((p) => p.name)).toEqual(['out0', 'out1', 'out2', 'out3']);
    });

    it('T1-P8-F06-02: sel=00 selects 4-bit channel a0..a3 (0x3)', async () => {
      const h = await makeHarness();
      const inAB = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x63 } });
      const inCD = h.workspace.placeComponent('io_input_8', pt(0, 10), { params: { value: 0xc9 } });
      const sel = h.workspace.placeComponent('io_input_8', pt(0, 20), { params: { value: 0 } });
      const mux = h.workspace.placeComponent('mux_4to1_4', pt(20, 0));
      expect(inAB && inCD && sel && mux).toBeTruthy();
      if (!inAB || !inCD || !sel || !mux) return;

      wireBitBus(h, inAB, 'out', mux, 'a', 4, 0, 0);
      wireBitBus(h, inAB, 'out', mux, 'b', 4, 4, 0);
      wireBitBus(h, inCD, 'out', mux, 'c', 4, 0, 0);
      wireBitBus(h, inCD, 'out', mux, 'd', 4, 4, 0);
      wirePinToPin(h, sel, 'out0', mux, 'sel0', 10);
      wirePinToPin(h, sel, 'out1', mux, 'sel1', 11);

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mux.id, 'out', 4)).toBe(0x3);
    });

    it('T1-P8-F06-03: sel=01 selects 4-bit channel b0..b3 (0x6)', async () => {
      const h = await makeHarness();
      const inAB = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x63 } });
      const inCD = h.workspace.placeComponent('io_input_8', pt(0, 10), { params: { value: 0xc9 } });
      const sel = h.workspace.placeComponent('io_input_8', pt(0, 20), { params: { value: 1 } });
      const mux = h.workspace.placeComponent('mux_4to1_4', pt(20, 0));
      expect(inAB && inCD && sel && mux).toBeTruthy();
      if (!inAB || !inCD || !sel || !mux) return;

      wireBitBus(h, inAB, 'out', mux, 'a', 4, 0, 0);
      wireBitBus(h, inAB, 'out', mux, 'b', 4, 4, 0);
      wireBitBus(h, inCD, 'out', mux, 'c', 4, 0, 0);
      wireBitBus(h, inCD, 'out', mux, 'd', 4, 4, 0);
      wirePinToPin(h, sel, 'out0', mux, 'sel0', 10);
      wirePinToPin(h, sel, 'out1', mux, 'sel1', 11);

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mux.id, 'out', 4)).toBe(0x6);
    });

    it('T1-P8-F06-04: sel=10 selects 4-bit channel c0..c3 (0x9)', async () => {
      const h = await makeHarness();
      const inAB = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x63 } });
      const inCD = h.workspace.placeComponent('io_input_8', pt(0, 10), { params: { value: 0xc9 } });
      const sel = h.workspace.placeComponent('io_input_8', pt(0, 20), { params: { value: 2 } });
      const mux = h.workspace.placeComponent('mux_4to1_4', pt(20, 0));
      expect(inAB && inCD && sel && mux).toBeTruthy();
      if (!inAB || !inCD || !sel || !mux) return;

      wireBitBus(h, inAB, 'out', mux, 'a', 4, 0, 0);
      wireBitBus(h, inAB, 'out', mux, 'b', 4, 4, 0);
      wireBitBus(h, inCD, 'out', mux, 'c', 4, 0, 0);
      wireBitBus(h, inCD, 'out', mux, 'd', 4, 4, 0);
      wirePinToPin(h, sel, 'out0', mux, 'sel0', 10);
      wirePinToPin(h, sel, 'out1', mux, 'sel1', 11);

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mux.id, 'out', 4)).toBe(0x9);
    });

    it('T1-P8-F06-05: sel=11 selects 4-bit channel d0..d3 (0xC)', async () => {
      const h = await makeHarness();
      const inAB = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x63 } });
      const inCD = h.workspace.placeComponent('io_input_8', pt(0, 10), { params: { value: 0xc9 } });
      const sel = h.workspace.placeComponent('io_input_8', pt(0, 20), { params: { value: 3 } });
      const mux = h.workspace.placeComponent('mux_4to1_4', pt(20, 0));
      expect(inAB && inCD && sel && mux).toBeTruthy();
      if (!inAB || !inCD || !sel || !mux) return;

      wireBitBus(h, inAB, 'out', mux, 'a', 4, 0, 0);
      wireBitBus(h, inAB, 'out', mux, 'b', 4, 4, 0);
      wireBitBus(h, inCD, 'out', mux, 'c', 4, 0, 0);
      wireBitBus(h, inCD, 'out', mux, 'd', 4, 4, 0);
      wirePinToPin(h, sel, 'out0', mux, 'sel0', 10);
      wirePinToPin(h, sel, 'out1', mux, 'sel1', 11);

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mux.id, 'out', 4)).toBe(0xc);
    });
  });

  // =========================================================================
  // 7. COMP-028: gate_and_4 (5 tests)
  // =========================================================================
  describe('F7 (COMP-028): gate_and_4', () => {
    it('T1-P8-F07-01: catalog descriptor defines 3x5 Logic Gates component with in0..in3 -> out', () => {
      const desc = getComponentDescriptor('gate_and_4');
      expect(desc?.category).toBe('Logic Gates');
      expect(desc?.gridWidth).toBe(3);
      expect(desc?.gridHeight).toBe(5);
      expect(desc?.inputs.map((p) => p.name)).toEqual(['in0', 'in1', 'in2', 'in3']);
      expect(desc?.outputs.map((p) => p.name)).toEqual(['out']);
    });

    it('T1-P8-F07-02: outputs 1 when all 4 inputs are high (0xF)', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x0f } });
      const gate = h.workspace.placeComponent('gate_and_4', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 4);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 1 });
    });

    it('T1-P8-F07-03: outputs 0 when all 4 inputs are low (0x0)', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x00 } });
      const gate = h.workspace.placeComponent('gate_and_4', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 4);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 0 });
    });

    it('T1-P8-F07-04: outputs 0 if any single input bit (in0..in3) is low', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x0f } });
      const gate = h.workspace.placeComponent('gate_and_4', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 4);
      for (const mask of [0b1110, 0b1101, 0b1011, 0b0111]) {
        h.workspace.pokeByteInput(inp.id, mask);
        await runWorkerTicksAndPoll(h, 1);
        assertComponentPinSignals(h.workspace, gate.id, { out: 0 });
      }
    });

    it('T1-P8-F07-05: 0x7 -> 0xF transition propagates to out=1 in 1 tick', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x07 } });
      const gate = h.workspace.placeComponent('gate_and_4', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 4);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 0 });

      h.workspace.pokeByteInput(inp.id, 0x0f);
      h.workspace.pollTelemetryNow();
      assertComponentPinSignals(h.workspace, gate.id, { out: 0 });

      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 1 });
    });
  });

  // =========================================================================
  // 8. COMP-029: gate_and_8 (5 tests)
  // =========================================================================
  describe('F8 (COMP-029): gate_and_8', () => {
    it('T1-P8-F08-01: catalog descriptor defines 3x9 Logic Gates component with in0..in7 -> out', () => {
      const desc = getComponentDescriptor('gate_and_8');
      expect(desc?.category).toBe('Logic Gates');
      expect(desc?.gridWidth).toBe(3);
      expect(desc?.gridHeight).toBe(9);
      expect(desc?.inputs.map((p) => p.name)).toEqual([
        'in0',
        'in1',
        'in2',
        'in3',
        'in4',
        'in5',
        'in6',
        'in7',
      ]);
      expect(desc?.outputs.map((p) => p.name)).toEqual(['out']);
    });

    it('T1-P8-F08-02: outputs 1 when all 8 inputs equal 0xFF', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0xff } });
      const gate = h.workspace.placeComponent('gate_and_8', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 8);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 1 });
    });

    it('T1-P8-F08-03: outputs 0 when all 8 inputs equal 0x00', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x00 } });
      const gate = h.workspace.placeComponent('gate_and_8', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 8);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 0 });
    });

    it('T1-P8-F08-04: acts as exact 0xFF sentinel detector against 0xFE, 0x7F, and 0x55', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0xfe } });
      const gate = h.workspace.placeComponent('gate_and_8', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 8);
      for (const byte of [0xfe, 0x7f, 0x55]) {
        h.workspace.pokeByteInput(inp.id, byte);
        await runWorkerTicksAndPoll(h, 1);
        assertComponentPinSignals(h.workspace, gate.id, { out: 0 });
      }
      h.workspace.pokeByteInput(inp.id, 0xff);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 1 });
    });

    it('T1-P8-F08-05: 0xFE -> 0xFF transition settles in exactly 1 tick', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0xfe } });
      const gate = h.workspace.placeComponent('gate_and_8', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 8);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 0 });

      h.workspace.pokeByteInput(inp.id, 0xff);
      h.workspace.pollTelemetryNow();
      assertComponentPinSignals(h.workspace, gate.id, { out: 0 });

      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 1 });
    });
  });

  // =========================================================================
  // 9. COMP-030: gate_nor_4 (5 tests)
  // =========================================================================
  describe('F9 (COMP-030): gate_nor_4', () => {
    it('T1-P8-F09-01: catalog descriptor defines 3x5 Logic Gates component with in0..in3 -> out', () => {
      const desc = getComponentDescriptor('gate_nor_4');
      expect(desc?.category).toBe('Logic Gates');
      expect(desc?.gridWidth).toBe(3);
      expect(desc?.gridHeight).toBe(5);
      expect(desc?.inputs.map((p) => p.name)).toEqual(['in0', 'in1', 'in2', 'in3']);
      expect(desc?.outputs.map((p) => p.name)).toEqual(['out']);
    });

    it('T1-P8-F09-02: outputs 1 when all 4 inputs are 0', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x00 } });
      const gate = h.workspace.placeComponent('gate_nor_4', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 4);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 1 });
    });

    it('T1-P8-F09-03: outputs 0 when all 4 inputs are 1', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x0f } });
      const gate = h.workspace.placeComponent('gate_nor_4', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 4);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 0 });
    });

    it('T1-P8-F09-04: outputs 0 when any single bit in0..in3 is high', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x00 } });
      const gate = h.workspace.placeComponent('gate_nor_4', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 4);
      for (const mask of [0b0001, 0b0010, 0b0100, 0b1000]) {
        h.workspace.pokeByteInput(inp.id, mask);
        await runWorkerTicksAndPoll(h, 1);
        assertComponentPinSignals(h.workspace, gate.id, { out: 0 });
      }
    });

    it('T1-P8-F09-05: deasserting last active input transitions out 0 -> 1 in 1 tick', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x08 } });
      const gate = h.workspace.placeComponent('gate_nor_4', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 4);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 0 });

      h.workspace.pokeByteInput(inp.id, 0x00);
      h.workspace.pollTelemetryNow();
      assertComponentPinSignals(h.workspace, gate.id, { out: 0 });

      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 1 });
    });
  });

  // =========================================================================
  // 10. COMP-031: gate_nor_8 (5 tests)
  // =========================================================================
  describe('F10 (COMP-031): gate_nor_8', () => {
    it('T1-P8-F10-01: catalog descriptor defines 3x9 Logic Gates component with in0..in7 -> out', () => {
      const desc = getComponentDescriptor('gate_nor_8');
      expect(desc?.category).toBe('Logic Gates');
      expect(desc?.gridWidth).toBe(3);
      expect(desc?.gridHeight).toBe(9);
      expect(desc?.inputs).toHaveLength(8);
      expect(desc?.outputs.map((p) => p.name)).toEqual(['out']);
    });

    it('T1-P8-F10-02: acts as zero-byte detector (0x00 -> out=1)', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x00 } });
      const gate = h.workspace.placeComponent('gate_nor_8', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 8);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 1 });
    });

    it('T1-P8-F10-03: outputs 0 when all 8 inputs are high (0xFF)', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0xff } });
      const gate = h.workspace.placeComponent('gate_nor_8', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 8);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 0 });
    });

    it('T1-P8-F10-04: outputs 0 for non-zero bytes 0x01, 0x10, and 0x80', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x01 } });
      const gate = h.workspace.placeComponent('gate_nor_8', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 8);
      for (const byte of [0x01, 0x10, 0x80]) {
        h.workspace.pokeByteInput(inp.id, byte);
        await runWorkerTicksAndPoll(h, 1);
        assertComponentPinSignals(h.workspace, gate.id, { out: 0 });
      }
    });

    it('T1-P8-F10-05: 0x01 -> 0x00 transition asserts out=1 in exactly 1 tick', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x01 } });
      const gate = h.workspace.placeComponent('gate_nor_8', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 8);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 0 });

      h.workspace.pokeByteInput(inp.id, 0x00);
      h.workspace.pollTelemetryNow();
      assertComponentPinSignals(h.workspace, gate.id, { out: 0 });

      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 1 });
    });
  });

  // =========================================================================
  // 11. COMP-032: gate_xnor (5 tests)
  // =========================================================================
  describe('F11 (COMP-032): gate_xnor', () => {
    it('T1-P8-F11-01: catalog descriptor defines 3x2 Logic Gates component with a @(0,0), b @(0,2) -> out @(3,1)', () => {
      const desc = getComponentDescriptor('gate_xnor');
      expect(desc?.category).toBe('Logic Gates');
      expect(desc?.gridWidth).toBe(3);
      expect(desc?.gridHeight).toBe(2);
      expect(desc?.inputs).toEqual([
        { name: 'a', direction: 'input', index: 0, bitWidth: 1, localX: 0, localY: 0 },
        { name: 'b', direction: 'input', index: 1, bitWidth: 1, localX: 0, localY: 2 },
      ]);
      expect(desc?.outputs).toEqual([
        { name: 'out', direction: 'output', index: 0, bitWidth: 1, localX: 3, localY: 1 },
      ]);
    });

    it('T1-P8-F11-02: truth table (0, 0) produces out=1', async () => {
      const h = await makeHarness();
      const swA = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 0 },
      });
      const swB = h.workspace.placeComponent('io_switch', pt(0, 3), {
        params: { defaultState: 0 },
      });
      const xnor = h.workspace.placeComponent('gate_xnor', pt(10, 1));
      expect(swA && swB && xnor).toBeTruthy();
      if (!swA || !swB || !xnor) return;

      wirePinToPin(h, swA, 'out', xnor, 'a', 2);
      wirePinToPin(h, swB, 'out', xnor, 'b', 3);

      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, xnor.id, { out: 1 });
    });

    it('T1-P8-F11-03: truth table (1, 0) and (0, 1) produce out=0', async () => {
      const h = await makeHarness();
      const swA = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 1 },
      });
      const swB = h.workspace.placeComponent('io_switch', pt(0, 3), {
        params: { defaultState: 0 },
      });
      const xnor = h.workspace.placeComponent('gate_xnor', pt(10, 1));
      expect(swA && swB && xnor).toBeTruthy();
      if (!swA || !swB || !xnor) return;

      wirePinToPin(h, swA, 'out', xnor, 'a', 2);
      wirePinToPin(h, swB, 'out', xnor, 'b', 3);

      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, xnor.id, { out: 0 });

      h.workspace.toggleSwitch(swA.id);
      h.workspace.toggleSwitch(swB.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, xnor.id, { out: 0 });
    });

    it('T1-P8-F11-04: truth table (1, 1) produces out=1', async () => {
      const h = await makeHarness();
      const swA = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 1 },
      });
      const swB = h.workspace.placeComponent('io_switch', pt(0, 3), {
        params: { defaultState: 1 },
      });
      const xnor = h.workspace.placeComponent('gate_xnor', pt(10, 1));
      expect(swA && swB && xnor).toBeTruthy();
      if (!swA || !swB || !xnor) return;

      wirePinToPin(h, swA, 'out', xnor, 'a', 2);
      wirePinToPin(h, swB, 'out', xnor, 'b', 3);

      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, xnor.id, { out: 1 });
    });

    it('T1-P8-F11-05: toggling a from (0,0) -> (1,0) propagates in 1 tick', async () => {
      const h = await makeHarness();
      const swA = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 0 },
      });
      const swB = h.workspace.placeComponent('io_switch', pt(0, 3), {
        params: { defaultState: 0 },
      });
      const xnor = h.workspace.placeComponent('gate_xnor', pt(10, 1));
      expect(swA && swB && xnor).toBeTruthy();
      if (!swA || !swB || !xnor) return;

      wirePinToPin(h, swA, 'out', xnor, 'a', 2);
      wirePinToPin(h, swB, 'out', xnor, 'b', 3);

      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, xnor.id, { out: 1 });

      h.workspace.toggleSwitch(swA.id);
      h.workspace.pollTelemetryNow();
      assertComponentPinSignals(h.workspace, xnor.id, { out: 1 });

      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, xnor.id, { out: 0 });
    });
  });

  // =========================================================================
  // 12. COMP-033: arith_alu_8 (6 tests)
  // =========================================================================
  describe('F12 (COMP-033): arith_alu_8', () => {
    it('T1-P8-F12-01: catalog descriptor defines 6x22 Arithmetic ALU, 19 inputs, 12 outputs, and opcode description', () => {
      const desc = getComponentDescriptor('arith_alu_8');
      expect(desc?.category).toBe('Arithmetic');
      expect(desc?.gridWidth).toBe(6);
      expect(desc?.gridHeight).toBe(22);
      expect(desc?.inputs).toHaveLength(19);
      expect(desc?.outputs).toHaveLength(12);
      expect(desc?.outputs.slice(8).map((p) => p.name)).toEqual(['zero', 'carry', 'neg', 'ovf']);
      expect(ALU_OPCODE_TABLE.map((entry) => entry.mnemonic)).toEqual([
        'ADD',
        'SUB',
        'ROL',
        'ROR',
        'AND',
        'OR',
        'XOR',
        'NEG',
      ]);
      for (const entry of ALU_OPCODE_TABLE) {
        expect(desc?.description).toContain(entry.mnemonic);
      }
    });

    it('T1-P8-F12-02: executes ADD (000) and SUB (001) with accurate zero/carry/neg/ovf flags', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 5 } });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 9), { params: { value: 3 } });
      const inOp = h.workspace.placeComponent('io_input_8', pt(0, 18), { params: { value: 0 } });
      const alu = h.workspace.placeComponent('arith_alu_8', pt(16, 0));
      expect(inA && inB && inOp && alu).toBeTruthy();
      if (!inA || !inB || !inOp || !alu) return;

      wireBitBus(h, inA, 'out', alu, 'a', 8);
      wireBitBus(h, inB, 'out', alu, 'b', 8);
      wireBitBus(h, inOp, 'out', alu, 'op', 3);
      expect(h.workspace.compileDiagnostics).toEqual([]);

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, alu.id, 'out')).toBe(8);
      assertComponentPinSignals(h.workspace, alu.id, { zero: 0, carry: 0, neg: 0, ovf: 0 });

      h.workspace.pokeByteInput(inOp.id, 1);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, alu.id, 'out')).toBe(2);
      assertComponentPinSignals(h.workspace, alu.id, { zero: 0, carry: 0, neg: 0, ovf: 0 });

      h.workspace.pokeByteInput(inB.id, 5);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, alu.id, 'out')).toBe(0);
      assertComponentPinSignals(h.workspace, alu.id, { zero: 1, carry: 0, neg: 0, ovf: 0 });
    });

    it('T1-P8-F12-03: executes ROL (010) and ROR (011) bit rolling with carry output', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x81 } });
      const inOp = h.workspace.placeComponent('io_input_8', pt(0, 18), { params: { value: 2 } });
      const alu = h.workspace.placeComponent('arith_alu_8', pt(16, 0));
      expect(inA && inOp && alu).toBeTruthy();
      if (!inA || !inOp || !alu) return;

      wireBitBus(h, inA, 'out', alu, 'a', 8);
      wireBitBus(h, inOp, 'out', alu, 'op', 3);

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, alu.id, 'out')).toBe(0x03);
      assertComponentPinSignals(h.workspace, alu.id, { zero: 0, carry: 1, neg: 0, ovf: 0 });

      h.workspace.pokeByteInput(inOp.id, 3);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, alu.id, 'out')).toBe(0xc0);
      assertComponentPinSignals(h.workspace, alu.id, { zero: 0, carry: 1, neg: 1, ovf: 0 });
    });

    it('T1-P8-F12-04: executes AND (100), OR (101), and XOR (110) bitwise ops with C=0, V=0', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), {
        params: { value: 0b1100_1010 },
      });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 9), {
        params: { value: 0b1010_0110 },
      });
      const inOp = h.workspace.placeComponent('io_input_8', pt(0, 18), { params: { value: 4 } });
      const alu = h.workspace.placeComponent('arith_alu_8', pt(16, 0));
      expect(inA && inB && inOp && alu).toBeTruthy();
      if (!inA || !inB || !inOp || !alu) return;

      wireBitBus(h, inA, 'out', alu, 'a', 8);
      wireBitBus(h, inB, 'out', alu, 'b', 8);
      wireBitBus(h, inOp, 'out', alu, 'op', 3);

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, alu.id, 'out')).toBe(0b1000_0010);
      assertComponentPinSignals(h.workspace, alu.id, { zero: 0, carry: 0, neg: 1, ovf: 0 });

      h.workspace.pokeByteInput(inOp.id, 5);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, alu.id, 'out')).toBe(0b1110_1110);
      assertComponentPinSignals(h.workspace, alu.id, { zero: 0, carry: 0, neg: 1, ovf: 0 });

      h.workspace.pokeByteInput(inOp.id, 6);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, alu.id, 'out')).toBe(0b0110_1100);
      assertComponentPinSignals(h.workspace, alu.id, { zero: 0, carry: 0, neg: 0, ovf: 0 });

      h.workspace.pokeByteInput(inB.id, 0xff);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, alu.id, 'out')).toBe(0b0011_0101);
    });

    it('T1-P8-F12-05: executes NEG (111) 2s complement for positive and negative bytes', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 1 } });
      const inOp = h.workspace.placeComponent('io_input_8', pt(0, 18), { params: { value: 7 } });
      const alu = h.workspace.placeComponent('arith_alu_8', pt(16, 0));
      expect(inA && inOp && alu).toBeTruthy();
      if (!inA || !inOp || !alu) return;

      wireBitBus(h, inA, 'out', alu, 'a', 8);
      wireBitBus(h, inOp, 'out', alu, 'op', 3);

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, alu.id, 'out')).toBe(0xff);
      assertComponentPinSignals(h.workspace, alu.id, { zero: 0, carry: 1, neg: 1, ovf: 0 });

      h.workspace.pokeByteInput(inA.id, 0xff);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, alu.id, 'out')).toBe(0x01);
      assertComponentPinSignals(h.workspace, alu.id, { zero: 0, carry: 1, neg: 0, ovf: 0 });
    });

    it('T1-P8-F12-06: strictly combinatorial ALU updates within 1 tick with no clock/latch pins', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 10 } });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 9), { params: { value: 20 } });
      const alu = h.workspace.placeComponent('arith_alu_8', pt(16, 0));
      expect(inA && inB && alu).toBeTruthy();
      if (!inA || !inB || !alu) return;

      wireBitBus(h, inA, 'out', alu, 'a', 8);
      wireBitBus(h, inB, 'out', alu, 'b', 8);

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, alu.id, 'out')).toBe(30);

      const edgeRes = await h.workspace.stepClockEdge();
      expect(edgeRes.stepOutcome).toBe('no_clocks');

      h.workspace.pokeByteInput(inA.id, 40);
      h.workspace.pollTelemetryNow();
      expect(readPinByte(h, alu.id, 'out')).toBe(30);

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, alu.id, 'out')).toBe(60);
    });
  });

  // =========================================================================
  // 13. COMP-034: io_ascii_display (5 tests)
  // =========================================================================
  describe('F13 (COMP-034): io_ascii_display', () => {
    it('T1-P8-F13-01: catalog descriptor defines 15x12 Indicators & Displays sink with d0..d7, clk, rst', () => {
      const desc = getComponentDescriptor('io_ascii_display');
      expect(desc?.category).toBe('Indicators & Displays');
      expect(desc?.gridWidth).toBe(15);
      expect(desc?.gridHeight).toBe(12);
      expect(desc?.inputs.map((p) => p.name)).toEqual([
        'd0',
        'd1',
        'd2',
        'd3',
        'd4',
        'd5',
        'd6',
        'd7',
        'clk',
        'rst',
      ]);
      expect(desc?.outputs).toEqual([]);
    });

    it('T1-P8-F13-02: initializes 25x1 R8_UNORM SAB VRAM to 25 ASCII space (0x20) bytes', async () => {
      const h = await makeHarness();
      const disp = h.workspace.placeComponent('io_ascii_display', pt(10, 0));
      expect(disp).toBeTruthy();
      if (!disp) return;

      await h.workspace.waitForWorkerSync();
      const sab = h.getActiveSab();
      expect(sab).not.toBeNull();
      if (sab === null) return;

      const hdr = readSabVramHeader(sab);
      expect(hdr.activeVramCount).toBe(1);
      const entry = readSabVramEntry(sab, 0);
      expect(entry.componentId).toBe(disp.id);
      expect(entry.width).toBe(25);
      expect(entry.height).toBe(1);
      expect(entry.pixelFormat).toBe(1);
      expect(entry.strideBytes).toBe(25);
      expect(entry.byteLength).toBe(25);
      const bytes = readSabVramBytes(sab, 0);
      expect(Array.from(bytes)).toEqual(new Array<number>(25).fill(0x20));
    });

    it('T1-P8-F13-03: shifts printable ASCII bytes left on rising clk edges', async () => {
      const h = await makeHarness();
      const dIn = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x41 } });
      const clkSw = h.workspace.placeComponent('io_switch', pt(4, 10), {
        params: { defaultState: 0 },
      });
      const disp = h.workspace.placeComponent('io_ascii_display', pt(12, 0));
      expect(dIn && clkSw && disp).toBeTruthy();
      if (!dIn || !clkSw || !disp) return;

      wireBitBus(h, dIn, 'out', disp, 'd', 8);
      wirePinToPin(h, clkSw, 'out', disp, 'clk');
      expect(h.workspace.compileDiagnostics).toEqual([]);

      for (const ch of ['A', 'B', 'C']) {
        h.workspace.pokeByteInput(dIn.id, ch.charCodeAt(0));
        await pulseClockSwitch(h, clkSw.id);
      }

      const sab = h.getActiveSab();
      expect(sab).not.toBeNull();
      if (sab === null) return;
      const text = new TextDecoder().decode(readSabVramBytes(sab, 0));
      expect(text).toBe('                      ABC');
    });

    it('T1-P8-F13-04: writing 0xFF on rising clk clears all 25 slots to spaces', async () => {
      const h = await makeHarness();
      const dIn = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x48 } });
      const clkSw = h.workspace.placeComponent('io_switch', pt(4, 10), {
        params: { defaultState: 0 },
      });
      const disp = h.workspace.placeComponent('io_ascii_display', pt(12, 0));
      expect(dIn && clkSw && disp).toBeTruthy();
      if (!dIn || !clkSw || !disp) return;

      wireBitBus(h, dIn, 'out', disp, 'd', 8);
      wirePinToPin(h, clkSw, 'out', disp, 'clk');

      for (const ch of ['H', 'I']) {
        h.workspace.pokeByteInput(dIn.id, ch.charCodeAt(0));
        await pulseClockSwitch(h, clkSw.id);
      }

      h.workspace.pokeByteInput(dIn.id, 0xff);
      await pulseClockSwitch(h, clkSw.id);

      const sab = h.getActiveSab();
      expect(sab).not.toBeNull();
      if (sab === null) return;
      expect(Array.from(readSabVramBytes(sab, 0))).toEqual(new Array<number>(25).fill(0x20));
    });

    it('T1-P8-F13-05: 25-character marquee fills completely and scrolls oldest char off on 26th char', async () => {
      const h = await makeHarness();
      const dIn = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x41 } });
      const clkSw = h.workspace.placeComponent('io_switch', pt(4, 10), {
        params: { defaultState: 0 },
      });
      const disp = h.workspace.placeComponent('io_ascii_display', pt(12, 0));
      expect(dIn && clkSw && disp).toBeTruthy();
      if (!dIn || !clkSw || !disp) return;

      wireBitBus(h, dIn, 'out', disp, 'd', 8);
      wirePinToPin(h, clkSw, 'out', disp, 'clk');

      for (let i = 0; i < 25; i++) {
        h.workspace.pokeByteInput(dIn.id, 0x41 + i);
        await pulseClockSwitch(h, clkSw.id);
      }
      const sab = h.getActiveSab();
      expect(sab).not.toBeNull();
      if (sab === null) return;
      expect(new TextDecoder().decode(readSabVramBytes(sab, 0))).toBe('ABCDEFGHIJKLMNOPQRSTUVWXY');

      h.workspace.pokeByteInput(dIn.id, 0x5a);
      await pulseClockSwitch(h, clkSw.id);
      expect(new TextDecoder().decode(readSabVramBytes(sab, 0))).toBe('BCDEFGHIJKLMNOPQRSTUVWXYZ');
    });
  });

  // =========================================================================
  // 14. COMP-035: mem_rw_64k (5 tests)
  // =========================================================================
  describe('F14 (COMP-035): mem_rw_64k', () => {
    it('T1-P8-F14-01: catalog descriptor defines 7x30 Memory component with 26 inputs, 8 outputs, and readOnly=false default', () => {
      const desc = getComponentDescriptor('mem_rw_64k');
      expect(desc?.category).toBe('Memory');
      expect(desc?.gridWidth).toBe(7);
      expect(desc?.gridHeight).toBe(30);
      expect(desc?.inputs).toHaveLength(26);
      expect(desc?.outputs.map((p) => p.name)).toEqual([
        'dout0',
        'dout1',
        'dout2',
        'dout3',
        'dout4',
        'dout5',
        'dout6',
        'dout7',
      ]);
      expect(desc?.defaultParams).toEqual({ readOnly: false });
    });

    it('T1-P8-F14-02: RAM writes din0..7 on rw=1 rising clk and reads back on rw=0 rising clk', async () => {
      const h = await makeHarness();
      const addrLo = h.workspace.placeComponent('io_input_8', pt(0, 0), {
        params: { value: 0x2a },
      });
      const addrHi = h.workspace.placeComponent('io_input_8', pt(0, 8), {
        params: { value: 0x10 },
      });
      const din = h.workspace.placeComponent('io_input_8', pt(0, 17), { params: { value: 0x5c } });
      const rwSw = h.workspace.placeComponent('io_switch', pt(8, 26), {
        params: { defaultState: 1 },
      });
      const clkSw = h.workspace.placeComponent('io_switch', pt(8, 29), {
        params: { defaultState: 0 },
      });
      const mem = h.workspace.placeComponent('mem_rw_64k', pt(16, 0));
      expect(addrLo && addrHi && din && rwSw && clkSw && mem).toBeTruthy();
      if (!addrLo || !addrHi || !din || !rwSw || !clkSw || !mem) return;

      wireBitBus(h, addrLo, 'out', mem, 'a', 8, 0, 0);
      wireBitBus(h, addrHi, 'out', mem, 'a', 8, 0, 8);
      wireBitBus(h, din, 'out', mem, 'din', 8);
      wirePinToPin(h, rwSw, 'out', mem, 'rw');
      wirePinToPin(h, clkSw, 'out', mem, 'clk');
      expect(h.workspace.compileDiagnostics).toEqual([]);

      await pulseClockSwitch(h, clkSw.id);

      h.workspace.pokeByteInput(addrLo.id, 0x2b);
      h.workspace.pokeByteInput(din.id, 0x99);
      await pulseClockSwitch(h, clkSw.id);

      h.workspace.toggleSwitch(rwSw.id);
      h.workspace.pokeByteInput(addrLo.id, 0x2a);
      await pulseClockSwitch(h, clkSw.id);
      expect(readPinByte(h, mem.id, 'dout')).toBe(0x5c);

      h.workspace.pokeByteInput(addrLo.id, 0x2b);
      await pulseClockSwitch(h, clkSw.id);
      expect(readPinByte(h, mem.id, 'dout')).toBe(0x99);
    });

    it('T1-P8-F14-03: initialChunks prefills RAM on cold load and Reset restores initial image', async () => {
      const h = await makeHarness();
      const addrLo = h.workspace.placeComponent('io_input_8', pt(0, 0), {
        params: { value: 0x04 },
      });
      const din = h.workspace.placeComponent('io_input_8', pt(0, 17), { params: { value: 0x00 } });
      const rwSw = h.workspace.placeComponent('io_switch', pt(8, 26), {
        params: { defaultState: 0 },
      });
      const clkSw = h.workspace.placeComponent('io_switch', pt(8, 29), {
        params: { defaultState: 0 },
      });
      const chunks: readonly MemoryChunkDto[] = [
        { offset: 0, dataB64: encodeBase64(new Uint8Array([0x11, 0x22, 0x33, 0x44, 0x55])) },
      ];
      const mem = h.workspace.placeComponent('mem_rw_64k', pt(16, 0), {
        params: { readOnly: false, initialChunks: chunks },
      });
      expect(addrLo && din && rwSw && clkSw && mem).toBeTruthy();
      if (!addrLo || !din || !rwSw || !clkSw || !mem) return;

      wireBitBus(h, addrLo, 'out', mem, 'a', 8);
      wireBitBus(h, din, 'out', mem, 'din', 8);
      wirePinToPin(h, rwSw, 'out', mem, 'rw');
      wirePinToPin(h, clkSw, 'out', mem, 'clk');

      await pulseClockSwitch(h, clkSw.id);
      expect(readPinByte(h, mem.id, 'dout')).toBe(0x55);

      h.workspace.toggleSwitch(rwSw.id);
      h.workspace.pokeByteInput(din.id, 0xee);
      await pulseClockSwitch(h, clkSw.id);

      h.workspace.toggleSwitch(rwSw.id);
      await pulseClockSwitch(h, clkSw.id);
      expect(readPinByte(h, mem.id, 'dout')).toBe(0xee);

      await h.workspace.reset();
      await h.workspace.waitForWorkerSync();
      h.workspace.pokeByteInput(addrLo.id, 0x04);
      await pulseClockSwitch(h, clkSw.id);
      expect(readPinByte(h, mem.id, 'dout')).toBe(0x55);
    });

    it('T1-P8-F14-04: ROM mode (readOnly: true) serves preloaded initialChunks on read clock edges', async () => {
      const h = await makeHarness();
      const addrLo = h.workspace.placeComponent('io_input_8', pt(0, 0), {
        params: { value: 0x00 },
      });
      const clkSw = h.workspace.placeComponent('io_switch', pt(8, 28), {
        params: { defaultState: 0 },
      });
      const mem = h.workspace.placeComponent('mem_rw_64k', pt(16, 0), {
        params: {
          readOnly: true,
          initialChunks: [{ offset: 0, dataB64: 'SGVsbG8=' }],
        },
      });
      expect(addrLo && clkSw && mem).toBeTruthy();
      if (!addrLo || !clkSw || !mem) return;

      wireBitBus(h, addrLo, 'out', mem, 'a', 8);
      wirePinToPin(h, clkSw, 'out', mem, 'clk');

      const expected = ['H', 'e', 'l', 'l', 'o'];
      for (let i = 0; i < expected.length; i++) {
        h.workspace.pokeByteInput(addrLo.id, i);
        await pulseClockSwitch(h, clkSw.id);
        expect(readPinByte(h, mem.id, 'dout')).toBe(expected[i]?.charCodeAt(0));
      }
    });

    it('T1-P8-F14-05: unwired rw defaults to Read (0) and combinatorial read settles dout to mem[addr] in 1 tick without clk', async () => {
      const h = await makeHarness();
      const addrLo = h.workspace.placeComponent('io_input_8', pt(0, 0), {
        params: { value: 0x01 },
      });
      const clkSw = h.workspace.placeComponent('io_switch', pt(8, 28), {
        params: { defaultState: 0 },
      });
      const mem = h.workspace.placeComponent('mem_rw_64k', pt(16, 0), {
        params: {
          initialChunks: [{ offset: 0, dataB64: encodeBase64(new Uint8Array([0x10, 0xab])) }],
        },
      });
      expect(addrLo && clkSw && mem).toBeTruthy();
      if (!addrLo || !clkSw || !mem) return;

      wireBitBus(h, addrLo, 'out', mem, 'a', 8);
      wirePinToPin(h, clkSw, 'out', mem, 'clk');

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mem.id, 'dout')).toBe(0xab);

      h.workspace.pokeByteInput(addrLo.id, 0x00);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mem.id, 'dout')).toBe(0x10);
    });
  });

  // =========================================================================
  // 15. COMP-036: io_dot_matrix_16 (5 tests)
  // =========================================================================
  describe('F15 (COMP-036): io_dot_matrix_16', () => {
    it('T1-P8-F15-01: catalog descriptor defines 14x14 sink with a0..a7, val, clk, rst and color=red default', () => {
      const desc = getComponentDescriptor('io_dot_matrix_16');
      expect(desc?.category).toBe('Indicators & Displays');
      expect(desc?.gridWidth).toBe(14);
      expect(desc?.gridHeight).toBe(14);
      expect(desc?.inputs.map((p) => p.name)).toEqual([
        'a0',
        'a1',
        'a2',
        'a3',
        'a4',
        'a5',
        'a6',
        'a7',
        'val',
        'clk',
        'rst',
      ]);
      expect(desc?.outputs).toEqual([]);
      expect(desc?.defaultParams).toEqual({ color: 'red' });
    });

    it('T1-P8-F15-02: initializes 16x16 R8_UNORM SAB VRAM to 256 zero bytes', async () => {
      const h = await makeHarness();
      const matrix = h.workspace.placeComponent('io_dot_matrix_16', pt(10, 0));
      expect(matrix).toBeTruthy();
      if (!matrix) return;

      await h.workspace.waitForWorkerSync();
      const sab = h.getActiveSab();
      expect(sab).not.toBeNull();
      if (sab === null) return;

      const hdr = readSabVramHeader(sab);
      expect(hdr.activeVramCount).toBe(1);
      const entry = readSabVramEntry(sab, 0);
      expect(entry.componentId).toBe(matrix.id);
      expect(entry.width).toBe(16);
      expect(entry.height).toBe(16);
      expect(entry.pixelFormat).toBe(1);
      expect(entry.strideBytes).toBe(16);
      expect(entry.byteLength).toBe(256);
      expect(Array.from(readSabVramBytes(sab, 0))).toEqual(new Array<number>(256).fill(0x00));
    });

    it('T1-P8-F15-03: row=addr[7:4], col=addr[3:0] lights pixel (2, 5) at index 0x25 to 0xFF', async () => {
      const h = await makeHarness();
      const addrIn = h.workspace.placeComponent('io_input_8', pt(0, 0), {
        params: { value: 0x25 },
      });
      const valSw = h.workspace.placeComponent('io_switch', pt(8, 9), {
        params: { defaultState: 1 },
      });
      const clkSw = h.workspace.placeComponent('io_switch', pt(8, 12), {
        params: { defaultState: 0 },
      });
      const matrix = h.workspace.placeComponent('io_dot_matrix_16', pt(16, 0));
      expect(addrIn && valSw && clkSw && matrix).toBeTruthy();
      if (!addrIn || !valSw || !clkSw || !matrix) return;

      wireBitBus(h, addrIn, 'out', matrix, 'a', 8);
      wirePinToPin(h, valSw, 'out', matrix, 'val');
      wirePinToPin(h, clkSw, 'out', matrix, 'clk');
      expect(h.workspace.compileDiagnostics).toEqual([]);

      await pulseClockSwitch(h, clkSw.id);
      const sab = h.getActiveSab();
      expect(sab).not.toBeNull();
      if (sab === null) return;

      const pixels = readSabVramBytes(sab, 0);
      expect(pixels[2 * 16 + 5]).toBe(0xff);
      expect(pixels.filter((b) => b === 0xff)).toHaveLength(1);
    });

    it('T1-P8-F15-04: committing val=0 on a lit pixel clears it back to 0x00', async () => {
      const h = await makeHarness();
      const addrIn = h.workspace.placeComponent('io_input_8', pt(0, 0), {
        params: { value: 0x47 },
      });
      const valSw = h.workspace.placeComponent('io_switch', pt(8, 9), {
        params: { defaultState: 1 },
      });
      const clkSw = h.workspace.placeComponent('io_switch', pt(8, 12), {
        params: { defaultState: 0 },
      });
      const matrix = h.workspace.placeComponent('io_dot_matrix_16', pt(16, 0));
      expect(addrIn && valSw && clkSw && matrix).toBeTruthy();
      if (!addrIn || !valSw || !clkSw || !matrix) return;

      wireBitBus(h, addrIn, 'out', matrix, 'a', 8);
      wirePinToPin(h, valSw, 'out', matrix, 'val');
      wirePinToPin(h, clkSw, 'out', matrix, 'clk');

      await pulseClockSwitch(h, clkSw.id);
      const sab = h.getActiveSab();
      expect(sab).not.toBeNull();
      if (sab === null) return;
      expect(readSabVramBytes(sab, 0)[0x47]).toBe(0xff);

      h.workspace.toggleSwitch(valSw.id);
      await pulseClockSwitch(h, clkSw.id);
      expect(readSabVramBytes(sab, 0)[0x47]).toBe(0x00);
    });

    it('T1-P8-F15-05: supports LedColor options (red, green, yellow, blue) via updateComponentProps and export/import', async () => {
      const h = await makeHarness();
      const matrix = h.workspace.placeComponent('io_dot_matrix_16', pt(4, 4), {
        params: { color: 'green' },
      });
      expect(matrix).toBeTruthy();
      if (!matrix) return;

      for (const color of [
        'red',
        'green',
        'yellow',
        'blue',
      ] as const satisfies readonly LedColor[]) {
        h.workspace.updateComponentProps(matrix.id, { params: { color } });
        const found = h.workspace.activeProject.schematic.components.find(
          (c) => c.id === matrix.id,
        );
        expect(found?.params.color).toBe(color);
        expect(LED_COLOR_TOKENS[color].lit).toBeTruthy();
      }

      const bundle = await h.workspace.exportProjectBundle();
      expect(bundle).not.toBeNull();
      if (!bundle) return;
      const imported = importProjectBundle(bundle.jsonText, { preserveId: false });
      expect(imported.schematic.components[0]?.params.color).toBe('blue');
    });
  });

  // =========================================================================
  // 16. IPC-004: SAB VRAM Descriptors & ReadMemory/WriteMemory RPCs (5 tests)
  // =========================================================================
  describe('F16 (IPC-004): SAB VRAM 32B Descriptors & ReadMemory/WriteMemory RPCs', () => {
    it('T1-P8-F16-01: SAB arena layout satisfies 64B alignment and 32B VRAM_DIR descriptor specification', async () => {
      const alloc = allocateArena({
        maxNodes: 100,
        vramDirMaxEntries: DEFAULT_VRAM_DIR_ENTRIES,
        vramPoolByteLength: 320,
        arenaGeneration: 1,
      });
      const hdr = readSabVramHeader(alloc.sab);
      expect(hdr.vramDirOffset % 64).toBe(0);
      expect(hdr.vramPoolOffset % 64).toBe(0);
      expect(hdr.vramDirMaxEntries).toBe(DEFAULT_VRAM_DIR_ENTRIES);
      expect(hdr.vramPoolByteLength).toBe(320);

      const h = await makeHarness();
      const ascii = h.workspace.placeComponent('io_ascii_display', pt(0, 0));
      const matrix = h.workspace.placeComponent('io_dot_matrix_16', pt(20, 0));
      expect(ascii && matrix).toBeTruthy();
      if (!ascii || !matrix) return;

      await h.workspace.waitForWorkerSync();
      const sab = h.getActiveSab();
      expect(sab).not.toBeNull();
      if (sab === null) return;

      const activeHdr = readSabVramHeader(sab);
      expect(activeHdr.activeVramCount).toBe(2);
      const d0 = readSabVramEntry(sab, 0);
      const d1 = readSabVramEntry(sab, 1);
      expect(d0.byteOffset % 64).toBe(0);
      expect(d1.byteOffset % 64).toBe(0);
      expect(d0.reserved).toBe(0);
      expect(d1.reserved).toBe(0);
    });

    it('T1-P8-F16-02: deterministic netlist-order VRAM slot allocation separates multiple peripherals by alignUp64', async () => {
      const h = await makeHarness();
      const a1 = h.workspace.placeComponent('io_ascii_display', pt(0, 0));
      const m1 = h.workspace.placeComponent('io_dot_matrix_16', pt(20, 0));
      const a2 = h.workspace.placeComponent('io_ascii_display', pt(0, 16));
      expect(a1 && m1 && a2).toBeTruthy();
      if (!a1 || !m1 || !a2) return;

      await h.workspace.waitForWorkerSync();
      const sab = h.getActiveSab();
      expect(sab).not.toBeNull();
      if (sab === null) return;

      const hdr = readSabVramHeader(sab);
      expect(hdr.activeVramCount).toBe(3);
      const e0 = readSabVramEntry(sab, 0);
      const e1 = readSabVramEntry(sab, 1);
      const e2 = readSabVramEntry(sab, 2);

      expect(e0.componentId).toBe(a1.id);
      expect(e1.componentId).toBe(m1.id);
      expect(e2.componentId).toBe(a2.id);

      expect(e0.byteOffset).toBe(hdr.vramPoolOffset);
      expect(e1.byteOffset).toBe(e0.byteOffset + alignUp64(25));
      expect(e2.byteOffset).toBe(e1.byteOffset + alignUp64(256));
    });

    it('T1-P8-F16-03: DIRTY_GENERATION increments on VRAM byte changes and remains steady across idle ticks', async () => {
      const h = await makeHarness();
      const dIn = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x4d } });
      const clkSw = h.workspace.placeComponent('io_switch', pt(4, 10), {
        params: { defaultState: 0 },
      });
      const disp = h.workspace.placeComponent('io_ascii_display', pt(12, 0));
      expect(dIn && clkSw && disp).toBeTruthy();
      if (!dIn || !clkSw || !disp) return;

      wireBitBus(h, dIn, 'out', disp, 'd', 8);
      wirePinToPin(h, clkSw, 'out', disp, 'clk');
      await h.workspace.waitForWorkerSync();

      const sab = h.getActiveSab();
      expect(sab).not.toBeNull();
      if (sab === null) return;
      const genBefore = readSabVramEntry(sab, 0).dirtyGeneration;

      await runWorkerTicksAndPoll(h, 3);
      expect(readSabVramEntry(sab, 0).dirtyGeneration).toBe(genBefore);

      await pulseClockSwitch(h, clkSw.id);
      const genAfterWrite = readSabVramEntry(sab, 0).dirtyGeneration;
      expect(genAfterWrite).toBeGreaterThan(genBefore);

      await runWorkerTicksAndPoll(h, 2);
      expect(readSabVramEntry(sab, 0).dirtyGeneration).toBe(genAfterWrite);
    });

    it('T1-P8-F16-04: ReadMemory RPC returns MemoryData with exact prefilled slice, offset, tick, and generations', async () => {
      const session = createRawTransportSession();
      await session.waitForReady();

      const alloc = allocateArena({ arenaGeneration: 1, maxNodes: 64 });
      const initAck = await session.sendAndWait({
        type: 'InitArena',
        requestId: 1,
        sab: alloc.sab,
        arenaGeneration: 1,
      });
      expect(initAck.type).toBe('CommandAck');

      const memId = asComponentId(10);
      const memComp: NetlistComponent = {
        id: memId,
        typeId: 'mem_rw_64k',
        inputs: Array.from({ length: 26 }, (_, i) => makePin(i)),
        outputs: Array.from({ length: 8 }, (_, i) => makePin(26 + i)),
        params: {
          readOnly: true,
          initialChunks: [{ offset: 16, dataB64: 'SGVsbG8=' }],
        },
      };
      const loadAck = await session.sendAndWait({
        type: 'LoadNetlist',
        requestId: 2,
        netlistJson: JSON.stringify(makeRawNetlist([memComp], 34, 5)),
        mode: 'coldReset',
        ringWriteIdxAtSend: 0,
      });
      expect(loadAck.type).toBe('CommandAck');

      const readRes = await session.sendAndWait({
        type: 'ReadMemory',
        requestId: 3,
        componentId: memId,
        offset: 16,
        length: 5,
      });
      expect(readRes.type).toBe('MemoryData');
      if (readRes.type !== 'MemoryData') return;
      expect(readRes.componentId).toBe(memId);
      expect(readRes.offset).toBe(16);
      expect(new TextDecoder().decode(readRes.data)).toBe('Hello');
      expect(readRes.tick).toBe(0n);
      expect(readRes.arenaGeneration).toBe(1);
      expect(readRes.netlistGeneration).toBe(5);
    });

    it('T1-P8-F16-05: WriteMemory RPC updates live memory immediately and returns CommandAck', async () => {
      const session = createRawTransportSession();
      await session.waitForReady();

      const alloc = allocateArena({ arenaGeneration: 1, maxNodes: 64 });
      await session.sendAndWait({
        type: 'InitArena',
        requestId: 1,
        sab: alloc.sab,
        arenaGeneration: 1,
      });

      const memId = asComponentId(11);
      const memComp: NetlistComponent = {
        id: memId,
        typeId: 'mem_rw_64k',
        inputs: Array.from({ length: 26 }, (_, i) => makePin(i)),
        outputs: Array.from({ length: 8 }, (_, i) => makePin(26 + i)),
        params: { readOnly: false },
      };
      await session.sendAndWait({
        type: 'LoadNetlist',
        requestId: 2,
        netlistJson: JSON.stringify(makeRawNetlist([memComp], 34, 1)),
        mode: 'coldReset',
        ringWriteIdxAtSend: 0,
      });

      const payload = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
      const writeAck = await session.sendAndWait({
        type: 'WriteMemory',
        requestId: 3,
        componentId: memId,
        offset: 0x0100,
        data: payload,
      });
      expect(writeAck.type).toBe('CommandAck');
      if (writeAck.type === 'CommandAck') {
        expect(writeAck.command).toBe('WriteMemory');
      }

      const readRes = await session.sendAndWait({
        type: 'ReadMemory',
        requestId: 4,
        componentId: memId,
        offset: 0x0100,
        length: 4,
      });
      expect(readRes.type).toBe('MemoryData');
      if (readRes.type !== 'MemoryData') return;
      expect(Array.from(readRes.data)).toEqual([0xde, 0xad, 0xbe, 0xef]);
    });
  });

  // =========================================================================
  // 17. REQ-REND-004: Nearest-Neighbor Scaling & Phase 8 Renderers (5 tests)
  // =========================================================================
  describe('F17 (REQ-REND-004): Nearest-Neighbor Scaling & Phase 8 Canvas Renderers', () => {
    it('T1-P8-F17-01: io_dot_matrix_16 uses BufferImageSource with scaleMode nearest and reusable staging buffer', async () => {
      expect(schematicSceneRaw).toContain('BufferImageSource');
      expect(schematicSceneRaw).toMatch(/scaleMode:\s*['"]nearest['"]/);
      expect(schematicSceneRaw).toContain('Uint8Array');

      const h = await makeHarness();
      const matrix = h.workspace.placeComponent('io_dot_matrix_16', pt(4, 4), {
        label: 'FB',
        params: { color: 'blue' },
      });
      expect(matrix).toBeTruthy();
      if (!matrix) return;

      const { renderer, stage } = await createSampleRenderer(h.workspace);
      activeRenderers.push(renderer);
      renderer.syncState(buildRendererStateFromWorkspace(h.workspace));
      const layers = getWorldLayers(stage);
      expect(layers.componentLayer?.children?.length).toBeGreaterThan(0);
    });

    it('T1-P8-F17-02: arith_alu_8 canvas mnemonic pill updates in place across all 8 opcodes', async () => {
      const h = await makeHarness();
      const inOp = h.workspace.placeComponent('io_input_8', pt(0, 18), { params: { value: 0 } });
      const alu = h.workspace.placeComponent('arith_alu_8', pt(12, 0), { label: 'ALU0' });
      expect(inOp && alu).toBeTruthy();
      if (!inOp || !alu) return;

      wireBitBus(h, inOp, 'out', alu, 'op', 3);
      const { renderer, stage } = await createSampleRenderer(h.workspace);
      activeRenderers.push(renderer);

      for (const spec of ALU_OPCODE_TABLE) {
        h.workspace.pokeByteInput(inOp.id, spec.op);
        await runWorkerTicksAndPoll(h, 1);
        renderer.syncState(buildRendererStateFromWorkspace(h.workspace));
        const texts = collectDisplayTexts(stage);
        expect(texts).toContain(spec.mnemonic);
      }
    });

    it('T1-P8-F17-03: all 5 multiplexers render with 2:1 / 4:1 badges and upright labels at 0/90/180/270 deg', () => {
      const stage = new Container();
      const assets = createRendererAssets();
      activeAssets.push(assets);
      const scene = new SchematicScene(stage, assets);
      activeScenes.push(scene);
      scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 1400, height: 900 });

      const comps: PlacedComponent[] = [
        {
          id: asComponentId(1),
          typeId: 'mux_2to1_1',
          x: asGridX(2),
          y: asGridY(2),
          rotation: 0,
          label: 'M21',
          params: {},
        },
        {
          id: asComponentId(2),
          typeId: 'mux_2to1_4',
          x: asGridX(8),
          y: asGridY(2),
          rotation: 90,
          label: 'M24',
          params: {},
        },
        {
          id: asComponentId(3),
          typeId: 'mux_2to1_8',
          x: asGridX(16),
          y: asGridY(2),
          rotation: 180,
          label: 'M28',
          params: {},
        },
        {
          id: asComponentId(4),
          typeId: 'mux_4to1_1',
          x: asGridX(24),
          y: asGridY(2),
          rotation: 270,
          label: 'M41',
          params: {},
        },
        {
          id: asComponentId(5),
          typeId: 'mux_4to1_4',
          x: asGridX(32),
          y: asGridY(2),
          rotation: 0,
          label: 'M44',
          params: {},
        },
      ];

      scene.syncState(makeSceneInput(comps));
      const texts = collectDisplayTexts(scene.componentLayer);
      expect(texts).toContain('2:1');
      expect(texts).toContain('4:1');
      expect(scene.componentLayer.children).toHaveLength(5);
      walkDisplayTree(scene.labelLayer, (node) => {
        if (typeof node.text === 'string' && 'rotation' in node) {
          expect((node as { readonly rotation?: number }).rotation ?? 0).toBe(0);
        }
      });
    });

    it('T1-P8-F17-04: mem_rw_64k displays RAM (R/W) or ROM (RO) canvas badge when readOnly toggles', () => {
      const stage = new Container();
      const assets = createRendererAssets();
      activeAssets.push(assets);
      const scene = new SchematicScene(stage, assets);
      activeScenes.push(scene);
      scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 1200, height: 900 });

      const ramComp: PlacedComponent = {
        id: asComponentId(1),
        typeId: 'mem_rw_64k',
        x: asGridX(4),
        y: asGridY(2),
        rotation: 0,
        label: 'MEM0',
        params: { readOnly: false },
      };
      scene.syncState(makeSceneInput([ramComp]));
      expect(collectDisplayTexts(scene.componentLayer).join(' ')).toContain('RAM');

      const romComp: PlacedComponent = {
        ...ramComp,
        params: { readOnly: true },
      };
      scene.syncState(makeSceneInput([romComp]));
      expect(collectDisplayTexts(scene.componentLayer).join(' ')).toContain('ROM');
    });

    it('T1-P8-F17-05: io_ascii_display renders inside OLED well and PixiCanvas wires mem_rw_64k double-click', () => {
      const stage = new Container();
      const assets = createRendererAssets();
      activeAssets.push(assets);
      const scene = new SchematicScene(stage, assets);
      activeScenes.push(scene);
      scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 1200, height: 900 });

      const asciiComp: PlacedComponent = {
        id: asComponentId(1),
        typeId: 'io_ascii_display',
        x: asGridX(2),
        y: asGridY(2),
        rotation: 0,
        label: 'OLED',
        params: {},
      };
      scene.syncState(makeSceneInput([asciiComp]));
      expect(scene.componentLayer.children).toHaveLength(1);
      expect(RENDERER_COLORS.oledWellFill).toBe(0x0d1117);
      const canvasAndRenderer = `${pixiSchematicRendererRaw}\n${pixiCanvasSvelteRaw}`;
      expect(canvasAndRenderer).toContain('mem_rw_64k');
      expect(canvasAndRenderer).toMatch(/dblclick/i);
      expect(pixiCanvasSvelteRaw).toContain('activePeekIc');
      expect(canvasAndRenderer).toMatch(/select/i);
    });
  });

  // =========================================================================
  // 18. REQ-UI-006: MemoryDetailModal (Modal D) & 10-Cat Palette/Inspector (5 tests)
  // =========================================================================
  describe('F18 (REQ-UI-006): MemoryDetailModal & 10-Category Palette / Inspector', () => {
    it('T1-P8-F18-01: PALETTE_CATEGORY_ORDER defines exact 10 categories with Multiplexers #2 and Memory #4', () => {
      expect(PALETTE_CATEGORY_ORDER).toEqual([
        'Logic Gates',
        'Multiplexers',
        'Sequential',
        'Memory',
        'Arithmetic',
        'Inputs & Sources',
        'Indicators & Displays',
        'Subcircuit Ports',
        'Annotations',
        'Custom ICs',
      ]);
      expect(PALETTE_CATEGORY_ORDER).toHaveLength(10);
      expect(
        partsPaletteSvelteRaw.includes('PALETTE_CATEGORY_ORDER') ||
          (partsPaletteSvelteRaw.includes("'Multiplexers'") &&
            partsPaletteSvelteRaw.includes("'Memory'")),
      ).toBe(true);
      expect(partsPaletteSvelteRaw).not.toContain('W×H');
    });

    it('T1-P8-F18-02: searchCatalog matches all Phase 8 & 12 primitives by name, typeId, and category', () => {
      const muxHits = searchCatalog('Multiplexers').map((d) => d.typeId);
      expect(muxHits).toEqual([
        'mux_2to1_1',
        'mux_2to1_4',
        'mux_2to1_8',
        'mux_4to1_1',
        'mux_4to1_4',
        'mux_4to1_8',
        'mux_8to1_1',
        'dec_2to4',
        'dec_3to8',
      ]);
      expect(searchCatalog('Memory').map((d) => d.typeId)).toEqual(['mem_rw_64k']);
      expect(searchCatalog('alu').map((d) => d.typeId)).toContain('arith_alu_8');
      expect(searchCatalog('ascii').map((d) => d.typeId)).toEqual([
        'io_ascii_input',
        'io_ascii_display',
      ]);
      expect(searchCatalog('matrix').map((d) => d.typeId)).toEqual(['io_dot_matrix_16']);
      expect(searchCatalog('seq_roll_latch_8').map((d) => d.typeId)).toEqual(['seq_roll_latch_8']);
      expect(searchCatalog('xnor').map((d) => d.typeId)).toEqual(['gate_xnor']);

      const logicGateCount = getAllCatalogDescriptors().filter(
        (d) => d.category === 'Logic Gates',
      ).length;
      expect(logicGateCount).toBe(11);
    });

    it('T1-P8-F18-03: PropertyInspector exposes contextual panels for ALU, Memory, ASCII, Dot Matrix, Roll Latch, MUXes, and Wide Gates', () => {
      expect(propertyInspectorSvelteRaw).toContain('arith_alu_8');
      expect(propertyInspectorSvelteRaw).toContain('ALU_OPCODE_TABLE');
      expect(propertyInspectorSvelteRaw).toContain('mem_rw_64k');
      expect(propertyInspectorSvelteRaw).toContain('Inspect / Edit Memory...');
      expect(propertyInspectorSvelteRaw).toContain('io_ascii_display');
      expect(propertyInspectorSvelteRaw).toContain('io_dot_matrix_16');
      expect(propertyInspectorSvelteRaw).toContain('seq_roll_latch_8');
      expect(propertyInspectorSvelteRaw).toContain('gate_xnor');
    });

    it('T1-P8-F18-04: MemoryDetailModal implements dialog accessibility, 4096 virtual rows, BE/LE, and RPC actions', () => {
      expect(memoryDetailModalSvelteRaw).toContain('role="dialog"');
      expect(memoryDetailModalSvelteRaw).toContain('aria-modal="true"');
      expect(memoryDetailModalSvelteRaw).toContain('setupModalFocus');
      expect(memoryDetailModalSvelteRaw).toContain('trapModalTabKey');
      expect(memoryDetailModalSvelteRaw).toContain('4096');
      expect(memoryDetailModalSvelteRaw).toContain('36');
      expect(memoryDetailModalSvelteRaw).toContain('ReadMemory');
      expect(memoryDetailModalSvelteRaw).toContain('WriteMemory');
      expect(memoryDetailModalSvelteRaw).toContain('Save edits to Initial Image');
      expect(memoryDetailModalSvelteRaw).toContain('Clear Memory...');
      expect(memoryDetailModalSvelteRaw).toContain('Restore Initial');
      expect(memoryDetailModalSvelteRaw).toContain('Refresh Live');
    });

    it('T1-P8-F18-05: workspace updateComponentProps toggles mem_rw_64k readOnly and initialChunks with Undo/Redo', async () => {
      const h = await makeHarness();
      const mem = h.workspace.placeComponent('mem_rw_64k', pt(4, 4), { label: 'PROG' });
      expect(mem).toBeTruthy();
      if (!mem) return;

      const chunks: readonly MemoryChunkDto[] = [{ offset: 0, dataB64: 'SGVsbG8=' }];
      h.workspace.updateComponentProps(mem.id, {
        params: { readOnly: true, initialChunks: chunks },
      });
      const updated = h.workspace.activeProject.schematic.components.find((c) => c.id === mem.id);
      expect(updated?.params.readOnly).toBe(true);
      expect(updated?.params.initialChunks).toEqual(chunks);

      expect(h.workspace.undo()).toBe(true);
      const undone = h.workspace.activeProject.schematic.components.find((c) => c.id === mem.id);
      expect(undone?.params.readOnly).toBe(false);
      expect(undone?.params.initialChunks).toBeUndefined();

      expect(h.workspace.redo()).toBe(true);
      const redone = h.workspace.activeProject.schematic.components.find((c) => c.id === mem.id);
      expect(redone?.params.readOnly).toBe(true);
      expect(redone?.params.initialChunks).toEqual(chunks);
    });
  });

  // =========================================================================
  // 19. REQ-STOR-007: Compact Memory Persistence (5 tests)
  // =========================================================================
  describe('F19 (REQ-STOR-007): Compact Memory Image Persistence', () => {
    it('T1-P8-F19-01: encodeMemoryChunks and decodeMemoryChunks round-trip Hello World FF marker cleanly', () => {
      const img = new Uint8Array(65_536);
      const hello = 'Hello World     ';
      for (let i = 0; i < hello.length; i++) {
        img[i] = hello.charCodeAt(i);
      }
      img[16] = 0xff;
      img[0x2000] = 0xab;
      img[0x2001] = 0xcd;

      const chunks = encodeMemoryChunks(img);
      expect(chunks).toEqual([
        { offset: 0, dataB64: 'SGVsbG8gV29ybGQgICAgIP8=' },
        { offset: 0x2000, dataB64: 'q80=' },
      ]);
      const decoded = decodeMemoryChunks(chunks);
      expect(Array.from(decoded)).toEqual(Array.from(img));
    });

    it('T1-P8-F19-02: exportProjectBundle and importProjectBundle round-trip readOnly and sparse initialChunks', () => {
      const alloc = new ComponentIdAllocator();
      const base = createEmptyProject('Mem Roundtrip');
      const memId = alloc.allocate();
      const chunks: readonly MemoryChunkDto[] = [
        { offset: 0, dataB64: 'SGVsbG8gV29ybGQgICAgIP8=' },
        { offset: 65_530, dataB64: 'AQID' },
      ];
      const project = {
        ...base,
        schematic: {
          ...base.schematic,
          components: [
            {
              id: memId,
              typeId: 'mem_rw_64k' as const,
              x: asGridX(2),
              y: asGridY(2),
              rotation: 0 as const,
              label: 'ROM0',
              params: { readOnly: true, initialChunks: chunks },
            },
          ],
        },
      };

      const bundleJson = exportProjectBundle(project, () => undefined);
      const imported = importProjectBundle(bundleJson, { preserveId: false });
      const comp = imported.schematic.components[0];
      expect(comp?.typeId).toBe('mem_rw_64k');
      expect(comp?.params.readOnly).toBe(true);
      expect(comp?.params.initialChunks).toEqual(chunks);
    });

    it('T1-P8-F19-03: parseProjectDocument preserves mem_rw_64k params inside Custom IC definitions', () => {
      const rawDoc = {
        schemaVersion: 1,
        id: 'proj-ic-mem',
        title: 'IC Mem',
        createdAt: '2026-11-26T00:00:00.000Z',
        updatedAt: '2026-11-26T00:00:00.000Z',
        schematic: { components: [], wires: [] },
        customIcs: [
          {
            id: 'sub-mem',
            typeId: 'custom_rom_wrap',
            name: 'ROM Wrap',
            inputs: [],
            outputs: [],
            updatedAt: '2026-11-26T00:00:00.000Z',
            schematic: {
              components: [
                {
                  id: 1,
                  typeId: 'mem_rw_64k',
                  x: 0,
                  y: 0,
                  rotation: 0,
                  label: 'INNER_ROM',
                  params: {
                    readOnly: true,
                    initialChunks: [{ offset: 4, dataB64: 'QUI=' }],
                  },
                },
              ],
              wires: [],
            },
          },
        ],
      };

      const parsed = parseProjectDocument(rawDoc);
      const inner = parsed.customIcs[0]?.schematic.components[0];
      expect(inner?.params.readOnly).toBe(true);
      expect(inner?.params.initialChunks).toEqual([{ offset: 4, dataB64: 'QUI=' }]);
    });

    it('T1-P8-F19-04: updateComponentProps clones initialChunks without mutating caller arrays across Undo/Redo', async () => {
      const h = await makeHarness();
      const mem = h.workspace.placeComponent('mem_rw_64k', pt(4, 4));
      expect(mem).toBeTruthy();
      if (!mem) return;

      const mutableChunks: Array<{ offset: number; dataB64: string }> = [
        { offset: 8, dataB64: 'AQIDBA==' },
      ];
      h.workspace.updateComponentProps(mem.id, { params: { initialChunks: mutableChunks } });
      mutableChunks[0] = { offset: 99, dataB64: 'AAAA' };

      const stored = h.workspace.activeProject.schematic.components.find((c) => c.id === mem.id);
      expect(stored?.params.initialChunks).toEqual([{ offset: 8, dataB64: 'AQIDBA==' }]);
    });

    it('T1-P8-F19-05: compileSchematic preserves MemRw64kParams on wire netlist while stripping visual params', () => {
      const alloc = new ComponentIdAllocator();
      const memId = alloc.allocate();
      const dotId = alloc.allocate();
      const chunks: readonly MemoryChunkDto[] = [{ offset: 0, dataB64: 'QUI=' }];

      const compiled = compileSchematic(
        {
          components: [
            {
              id: memId,
              typeId: 'mem_rw_64k',
              x: asGridX(0),
              y: asGridY(0),
              rotation: 0,
              label: 'MEM',
              params: { readOnly: true, initialChunks: chunks },
            },
            {
              id: dotId,
              typeId: 'io_dot_matrix_16',
              x: asGridX(12),
              y: asGridY(0),
              rotation: 0,
              label: 'DOT',
              params: { color: 'yellow' },
            },
          ],
          wires: [],
        },
        {
          netlistGeneration: 1,
          customIcs: createCustomIcRegistry(),
        },
      );
      expect(compiled.ok).toBe(true);
      if (!compiled.ok) return;

      const wireMem = compiled.netlist.components.find((c) => c.id === memId);
      const wireDot = compiled.netlist.components.find((c) => c.id === dotId);
      expect(wireMem?.params).toEqual({ readOnly: true, initialChunks: chunks });
      expect(wireDot?.params).toEqual({});
    });
  });
});
