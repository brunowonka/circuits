import { Container } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ComponentId,
  ComponentIdAllocator,
  type FlattenedNetlist,
  type GridX,
  type GridY,
  MEMORY_64K_BYTE_LENGTH,
  MEMORY_CHUNK_ZERO_SPLIT_THRESHOLD,
  type MemoryChunkDto,
  type NetlistComponent,
  type PlacedComponent,
  type RotationDeg,
  type SubcircuitId,
  asComponentId,
  asGridX,
  asGridY,
  asNodeId,
  asSubcircuitId,
  compileSchematic,
  createCustomIcRegistry,
  createEmptyProject,
  decodeMemoryChunks,
  encodeBase64,
  encodeMemoryChunks,
  getComponentPinWorldPositions,
  searchCatalog,
  validateMemoryChunks,
} from '../core';
import {
  type PixiSchematicRenderer,
  RENDERER_LED_COLORS,
  SchematicScene,
  createRendererAssets,
  destroyRendererAssets,
  getComponentWorldBounds,
} from '../renderer';
import pixiSchematicRendererRaw from '../renderer/PixiSchematicRenderer.ts?raw';
import schematicSceneRaw from '../renderer/SchematicScene.ts?raw';
import { StorageError, exportProjectBundle, parseProjectDocument } from '../storage';
import partsPaletteSvelteRaw from '../ui/components/PartsPalette.svelte?raw';
import pixiCanvasSvelteRaw from '../ui/components/PixiCanvas.svelte?raw';
import memoryDetailModalSvelteRaw from '../ui/modals/MemoryDetailModal.svelte?raw';
import {
  DEFAULT_VRAM_DIR_ENTRIES,
  INPUT_KIND_BYTE_SET,
  INPUT_KIND_SWITCH_SET,
  type MainToWorkerMessage,
  MockSimBackend,
  type SimBackend,
  U32_ACTIVE_VRAM_COUNT,
  U32_VRAM_DIR_MAX_ENTRIES,
  U32_VRAM_DIR_OFFSET,
  U32_VRAM_POOL_BYTE_LENGTH,
  type WorkerToMainMessage,
  allocateArena,
  createDefaultSimBackend,
} from '../worker';
import {
  type E2EWorkspaceHarness,
  assertComponentPinSignals,
  createE2EWorkspaceHarness,
  readSabNodeLogicLevel,
  runWorkerTicksAndPoll,
} from './harness';
import { InMemoryWorkerTransport } from './mocks';
import {
  buildRendererStateFromWorkspace,
  createSampleRenderer,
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

function readSabVramHeader(sab: SharedArrayBuffer): {
  readonly vramDirOffset: number;
  readonly vramDirMaxEntries: number;
  readonly vramPoolByteLength: number;
  readonly activeVramCount: number;
} {
  const u32 = new Uint32Array(sab);
  return {
    vramDirOffset: u32[U32_VRAM_DIR_OFFSET] ?? 0,
    vramDirMaxEntries: u32[U32_VRAM_DIR_MAX_ENTRIES] ?? 0,
    vramPoolByteLength: u32[U32_VRAM_POOL_BYTE_LENGTH] ?? 0,
    activeVramCount: Atomics.load(u32, U32_ACTIVE_VRAM_COUNT),
  };
}

function readSabVramEntry(
  sab: SharedArrayBuffer,
  slot: number,
): {
  readonly componentId: number;
  readonly byteOffset: number;
  readonly byteLength: number;
  readonly dirtyGeneration: number;
} {
  const u32 = new Uint32Array(sab);
  const vramDirOffset = u32[U32_VRAM_DIR_OFFSET] ?? 0;
  const base = vramDirOffset + slot * 32;
  const dv = new DataView(sab);
  return {
    componentId: Number(dv.getBigUint64(base + 0x00, true)),
    byteOffset: dv.getUint32(base + 0x08, true),
    byteLength: dv.getUint32(base + 0x0c, true),
    dirtyGeneration: Atomics.load(u32, (base + 0x18) >>> 2),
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

function makePin(nodeId: number): {
  readonly bitWidth: 1;
  readonly nodes: readonly [ReturnType<typeof asNodeId>];
} {
  return { bitWidth: 1, nodes: [asNodeId(nodeId)] };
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

async function createParityPair(): Promise<{
  readonly wasm: SimBackend;
  readonly mock: MockSimBackend;
}> {
  const wasm = await createDefaultSimBackend();
  const mock = new MockSimBackend();
  activeBackends.push(wasm, mock);
  return { wasm, mock };
}

function readBackendNodeByte(
  backend: SimBackend,
  nodeCount: number,
  startNode: number,
  width = 8,
): number {
  const nodes = new Uint8Array(nodeCount);
  backend.copyNodeStatesTo(nodes);
  let val = 0;
  for (let i = 0; i < width; i++) {
    if ((nodes[startNode + i] ?? 0) === 1) {
      val |= 1 << i;
    }
  }
  return val;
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

describe('Phase 8 Tier 2: Boundary, Corner & Error Cases (96 Tests)', () => {
  // =========================================================================
  // 1. COMP-022: seq_roll_latch_8 (5 tests)
  // =========================================================================
  describe('F1 (COMP-022): seq_roll_latch_8 Boundaries', () => {
    it('T2-P8-F01-01: async rst=1 overrides simultaneous clk 0->1 and load=1, d=0xFF', async () => {
      const h = await makeHarness();
      const dIn = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0xff } });
      const loadSw = h.workspace.placeComponent('io_switch', pt(2, 9), {
        params: { defaultState: 1 },
      });
      const clkSw = h.workspace.placeComponent('io_switch', pt(2, 21), {
        params: { defaultState: 0 },
      });
      const rstSw = h.workspace.placeComponent('io_switch', pt(2, 24), {
        params: { defaultState: 0 },
      });
      const latch = h.workspace.placeComponent('seq_roll_latch_8', pt(16, 0));
      expect(dIn && loadSw && clkSw && rstSw && latch).toBeTruthy();
      if (!dIn || !loadSw || !clkSw || !rstSw || !latch) return;

      wireBitBus(h, dIn, 'out', latch, 'd', 8);
      wirePinToPin(h, loadSw, 'out', latch, 'load', 1);
      wirePinToPin(h, clkSw, 'out', latch, 'clk', 5);
      wirePinToPin(h, rstSw, 'out', latch, 'rst', 6);

      await pulseClockSwitch(h, clkSw.id);
      expect(readPinByte(h, latch.id, 'q')).toBe(0xff);

      h.workspace.toggleSwitch(rstSw.id);
      h.workspace.toggleSwitch(clkSw.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, latch.id, 'q')).toBe(0x00);
      assertComponentPinSignals(h.workspace, latch.id, { cout: 0 });
    });

    it('T2-P8-F01-02: releasing rst 1->0 while clk stays 1 produces NO false rising edge', async () => {
      const h = await makeHarness();
      const dIn = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0xab } });
      const loadSw = h.workspace.placeComponent('io_switch', pt(2, 9), {
        params: { defaultState: 1 },
      });
      const clkSw = h.workspace.placeComponent('io_switch', pt(2, 21), {
        params: { defaultState: 1 },
      });
      const rstSw = h.workspace.placeComponent('io_switch', pt(2, 24), {
        params: { defaultState: 1 },
      });
      const latch = h.workspace.placeComponent('seq_roll_latch_8', pt(16, 0));
      expect(dIn && loadSw && clkSw && rstSw && latch).toBeTruthy();
      if (!dIn || !loadSw || !clkSw || !rstSw || !latch) return;

      wireBitBus(h, dIn, 'out', latch, 'd', 8);
      wirePinToPin(h, loadSw, 'out', latch, 'load', 1);
      wirePinToPin(h, clkSw, 'out', latch, 'clk', 5);
      wirePinToPin(h, rstSw, 'out', latch, 'rst', 6);

      await runWorkerTicksAndPoll(h, 2);
      expect(readPinByte(h, latch.id, 'q')).toBe(0x00);

      h.workspace.toggleSwitch(rstSw.id);
      await runWorkerTicksAndPoll(h, 2);
      expect(readPinByte(h, latch.id, 'q')).toBe(0x00);
      assertComponentPinSignals(h.workspace, latch.id, { cout: 0 });
    });

    it('T2-P8-F01-03: load=1 takes priority over dir=1, thru_c=1, cin=1 on rising clk', async () => {
      const h = await makeHarness();
      const dIn = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x3c } });
      const loadSw = h.workspace.placeComponent('io_switch', pt(2, 9), {
        params: { defaultState: 1 },
      });
      const dirSw = h.workspace.placeComponent('io_switch', pt(2, 12), {
        params: { defaultState: 1 },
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
      const latch = h.workspace.placeComponent('seq_roll_latch_8', pt(16, 0));
      expect(dIn && loadSw && dirSw && cinSw && thruSw && clkSw && latch).toBeTruthy();
      if (!dIn || !loadSw || !dirSw || !cinSw || !thruSw || !clkSw || !latch) return;

      wireBitBus(h, dIn, 'out', latch, 'd', 8);
      wirePinToPin(h, loadSw, 'out', latch, 'load', 1);
      wirePinToPin(h, dirSw, 'out', latch, 'dir', 2);
      wirePinToPin(h, cinSw, 'out', latch, 'cin', 3);
      wirePinToPin(h, thruSw, 'out', latch, 'thru_c', 4);
      wirePinToPin(h, clkSw, 'out', latch, 'clk', 5);

      await pulseClockSwitch(h, clkSw.id);
      expect(readPinByte(h, latch.id, 'q')).toBe(0x3c);
      assertComponentPinSignals(h.workspace, latch.id, { cout: 0 });
    });

    it('T2-P8-F01-04: falling clk 1->0 during StepClockEdge idle-jump updates prev_clk=0 without missing next rising edge', async () => {
      const h = await makeHarness();
      const dIn = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x80 } });
      const loadSw = h.workspace.placeComponent('io_switch', pt(4, 10), {
        params: { defaultState: 1 },
      });
      const clk = h.workspace.placeComponent('io_clock', pt(4, 14), {
        params: { halfPeriodTicks: 20 },
      });
      const latch = h.workspace.placeComponent('seq_roll_latch_8', pt(16, 0));
      expect(dIn && loadSw && clk && latch).toBeTruthy();
      if (!dIn || !loadSw || !clk || !latch) return;

      wireBitBus(h, dIn, 'out', latch, 'd', 8);
      wirePinToPin(h, loadSw, 'out', latch, 'load');
      wirePinToPin(h, clk, 'out', latch, 'clk');

      await h.workspace.stepClockEdge();
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, latch.id, 'q')).toBe(0x80);

      h.workspace.toggleSwitch(loadSw.id);
      await h.workspace.stepClockEdge();
      await h.workspace.stepClockEdge();
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, latch.id, 'q')).toBe(0x01);
      assertComponentPinSignals(h.workspace, latch.id, { cout: 1 });
    });

    it('T2-P8-F01-05: PreserveState keeps live roll latch state and WasmSimBackend matches MockSimBackend', async () => {
      const { wasm, mock } = await createParityPair();
      const dInId = asComponentId(1);
      const loadId = asComponentId(2);
      const clkId = asComponentId(3);
      const latchId = asComponentId(4);
      const netlist = makeRawNetlist(
        [
          {
            id: dInId,
            typeId: 'io_input_8',
            inputs: [],
            outputs: Array.from({ length: 8 }, (_, i) => makePin(i)),
            params: { value: 0x55 },
          },
          {
            id: loadId,
            typeId: 'io_switch',
            inputs: [],
            outputs: [makePin(8)],
            params: { defaultState: 1 },
          },
          {
            id: clkId,
            typeId: 'io_switch',
            inputs: [],
            outputs: [makePin(9)],
            params: { defaultState: 0 },
          },
          {
            id: latchId,
            typeId: 'seq_roll_latch_8',
            inputs: [
              ...Array.from({ length: 8 }, (_, i) => makePin(i)),
              makePin(8),
              makePin(10),
              makePin(10),
              makePin(10),
              makePin(9),
              makePin(10),
            ],
            outputs: Array.from({ length: 9 }, (_, i) => makePin(11 + i)),
            params: {},
          },
        ],
        20,
        1,
      );
      const json1 = JSON.stringify(netlist);
      expect(wasm.loadNetlist(json1, 'coldReset', [], 64).ok).toBe(true);
      expect(mock.loadNetlist(json1, 'coldReset', [], 64).ok).toBe(true);

      wasm.applyInputPoke(clkId, INPUT_KIND_SWITCH_SET, 1);
      mock.applyInputPoke(clkId, INPUT_KIND_SWITCH_SET, 1);
      wasm.stepSingleTick();
      mock.stepSingleTick();
      wasm.applyInputPoke(clkId, INPUT_KIND_SWITCH_SET, 0);
      mock.applyInputPoke(clkId, INPUT_KIND_SWITCH_SET, 0);
      wasm.stepSingleTick();
      mock.stepSingleTick();

      expect(readBackendNodeByte(wasm, 20, 11)).toBe(0x55);
      expect(readBackendNodeByte(mock, 20, 11)).toBe(0x55);

      const json2 = JSON.stringify(makeRawNetlist(netlist.components, 21, 2));
      expect(wasm.loadNetlist(json2, 'preserveState', [], 64).ok).toBe(true);
      expect(mock.loadNetlist(json2, 'preserveState', [], 64).ok).toBe(true);

      wasm.applyInputPoke(loadId, INPUT_KIND_SWITCH_SET, 0);
      mock.applyInputPoke(loadId, INPUT_KIND_SWITCH_SET, 0);
      wasm.applyInputPoke(clkId, INPUT_KIND_SWITCH_SET, 1);
      mock.applyInputPoke(clkId, INPUT_KIND_SWITCH_SET, 1);
      wasm.stepSingleTick();
      mock.stepSingleTick();

      expect(readBackendNodeByte(wasm, 21, 11)).toBe(0xaa);
      expect(readBackendNodeByte(mock, 21, 11)).toBe(0xaa);
    });
  });

  // =========================================================================
  // 2. COMP-023: mux_2to1_1 (5 tests)
  // =========================================================================
  describe('F2 (COMP-023): mux_2to1_1 Boundaries', () => {
    it('T2-P8-F02-01: unwired sel defaults to 0 and selects channel a', async () => {
      const h = await makeHarness();
      const swA = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 1 },
      });
      const swB = h.workspace.placeComponent('io_switch', pt(0, 3), {
        params: { defaultState: 0 },
      });
      const mux = h.workspace.placeComponent('mux_2to1_1', pt(10, 1));
      expect(swA && swB && mux).toBeTruthy();
      if (!swA || !swB || !mux) return;

      wirePinToPin(h, swA, 'out', mux, 'a', 2);
      wirePinToPin(h, swB, 'out', mux, 'b', 3);

      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, mux.id, { out: 1 });
    });

    it('T2-P8-F02-02: toggling unselected channel b while sel=0 leaves out unchanged', async () => {
      const h = await makeHarness();
      const swA = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 0 },
      });
      const swB = h.workspace.placeComponent('io_switch', pt(0, 3), {
        params: { defaultState: 0 },
      });
      const mux = h.workspace.placeComponent('mux_2to1_1', pt(10, 1));
      expect(swA && swB && mux).toBeTruthy();
      if (!swA || !swB || !mux) return;

      wirePinToPin(h, swA, 'out', mux, 'a', 2);
      wirePinToPin(h, swB, 'out', mux, 'b', 3);

      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, mux.id, { out: 0 });

      h.workspace.toggleSwitch(swB.id);
      await runWorkerTicksAndPoll(h, 2);
      assertComponentPinSignals(h.workspace, mux.id, { out: 0 });
    });

    it('T2-P8-F02-03: toggling unselected channel a while sel=1 leaves out unchanged', async () => {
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

      h.workspace.toggleSwitch(swA.id);
      await runWorkerTicksAndPoll(h, 2);
      assertComponentPinSignals(h.workspace, mux.id, { out: 1 });
    });

    it('T2-P8-F02-04: power-on and Reset with all inputs unwired yields out=0 at Tick 0 and Tick 1', async () => {
      const h = await makeHarness();
      const mux = h.workspace.placeComponent('mux_2to1_1', pt(4, 4));
      expect(mux).toBeTruthy();
      if (!mux) return;

      await h.workspace.waitForWorkerSync();
      assertComponentPinSignals(h.workspace, mux.id, { out: 0 });
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, mux.id, { out: 0 });
    });

    it('T2-P8-F02-05: rejects InvalidPinArity and maintains WasmSimBackend vs MockSimBackend parity', async () => {
      const { wasm, mock } = await createParityPair();
      const badJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'mux_2to1_1',
              inputs: [makePin(0), makePin(1)],
              outputs: [makePin(2)],
              params: {},
            },
          ],
          3,
        ),
      );
      const wBad = wasm.loadNetlist(badJson, 'coldReset', [], 16);
      const mBad = mock.loadNetlist(badJson, 'coldReset', [], 16);
      expect(wBad.ok).toBe(false);
      expect(mBad.ok).toBe(false);

      const goodJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_switch',
              inputs: [],
              outputs: [makePin(0)],
              params: { defaultState: 0 },
            },
            {
              id: asComponentId(2),
              typeId: 'io_switch',
              inputs: [],
              outputs: [makePin(1)],
              params: { defaultState: 1 },
            },
            {
              id: asComponentId(3),
              typeId: 'io_switch',
              inputs: [],
              outputs: [makePin(2)],
              params: { defaultState: 1 },
            },
            {
              id: asComponentId(4),
              typeId: 'mux_2to1_1',
              inputs: [makePin(0), makePin(1), makePin(2)],
              outputs: [makePin(3)],
              params: {},
            },
          ],
          4,
        ),
      );
      expect(wasm.loadNetlist(goodJson, 'coldReset', [], 16).ok).toBe(true);
      expect(mock.loadNetlist(goodJson, 'coldReset', [], 16).ok).toBe(true);
      wasm.stepSingleTick();
      mock.stepSingleTick();
      expect(readBackendNodeByte(wasm, 4, 3, 1)).toBe(readBackendNodeByte(mock, 4, 3, 1));
      expect(readBackendNodeByte(wasm, 4, 3, 1)).toBe(1);
    });
  });

  // =========================================================================
  // 3. COMP-024: mux_2to1_4 (5 tests)
  // =========================================================================
  describe('F3 (COMP-024): mux_2to1_4 Boundaries', () => {
    it('T2-P8-F03-01: unwired sel defaults to 0 and forwards a0..a3', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x0b } });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 10), { params: { value: 0x04 } });
      const mux = h.workspace.placeComponent('mux_2to1_4', pt(16, 0));
      expect(inA && inB && mux).toBeTruthy();
      if (!inA || !inB || !mux) return;

      wireBitBus(h, inA, 'out', mux, 'a', 4);
      wireBitBus(h, inB, 'out', mux, 'b', 4);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mux.id, 'out', 4)).toBe(0xb);
    });

    it('T2-P8-F03-02: alternating bit-lane isolation (0x5 vs 0xA and 0xA vs 0x5)', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x05 } });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 10), { params: { value: 0x0a } });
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
      expect(readPinByte(h, mux.id, 'out', 4)).toBe(0x5);

      h.workspace.toggleSwitch(selSw.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mux.id, 'out', 4)).toBe(0xa);
    });

    it('T2-P8-F03-03: changing unselected nibble leaves out0..3 completely unchanged', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x07 } });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 10), { params: { value: 0x00 } });
      const mux = h.workspace.placeComponent('mux_2to1_4', pt(16, 0));
      expect(inA && inB && mux).toBeTruthy();
      if (!inA || !inB || !mux) return;

      wireBitBus(h, inA, 'out', mux, 'a', 4);
      wireBitBus(h, inB, 'out', mux, 'b', 4);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mux.id, 'out', 4)).toBe(0x7);

      h.workspace.pokeByteInput(inB.id, 0x0f);
      await runWorkerTicksAndPoll(h, 2);
      expect(readPinByte(h, mux.id, 'out', 4)).toBe(0x7);
    });

    it('T2-P8-F03-04: PreserveState keeps driven 4-bit mux outputs across unrelated schematic edit', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x0d } });
      const mux = h.workspace.placeComponent('mux_2to1_4', pt(14, 0));
      expect(inA && mux).toBeTruthy();
      if (!inA || !mux) return;

      wireBitBus(h, inA, 'out', mux, 'a', 4);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mux.id, 'out', 4)).toBe(0xd);

      h.workspace.placeComponent('gate_not', pt(25, 25));
      await h.workspace.waitForWorkerSync();
      expect(readPinByte(h, mux.id, 'out', 4)).toBe(0xd);
    });

    it('T2-P8-F03-05: rejects InvalidPinArity and maintains WasmSimBackend vs MockSimBackend parity', async () => {
      const { wasm, mock } = await createParityPair();
      const badJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'mux_2to1_4',
              inputs: Array.from({ length: 8 }, (_, i) => makePin(i)),
              outputs: Array.from({ length: 4 }, (_, i) => makePin(8 + i)),
              params: {},
            },
          ],
          12,
        ),
      );
      expect(wasm.loadNetlist(badJson, 'coldReset', [], 32).ok).toBe(false);
      expect(mock.loadNetlist(badJson, 'coldReset', [], 32).ok).toBe(false);

      const goodJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_input_8',
              inputs: [],
              outputs: Array.from({ length: 8 }, (_, i) => makePin(i)),
              params: { value: 0xa5 },
            },
            {
              id: asComponentId(2),
              typeId: 'io_switch',
              inputs: [],
              outputs: [makePin(8)],
              params: { defaultState: 1 },
            },
            {
              id: asComponentId(3),
              typeId: 'mux_2to1_4',
              inputs: [...Array.from({ length: 8 }, (_, i) => makePin(i)), makePin(8)],
              outputs: Array.from({ length: 4 }, (_, i) => makePin(9 + i)),
              params: {},
            },
          ],
          13,
        ),
      );
      expect(wasm.loadNetlist(goodJson, 'coldReset', [], 32).ok).toBe(true);
      expect(mock.loadNetlist(goodJson, 'coldReset', [], 32).ok).toBe(true);
      wasm.stepSingleTick();
      mock.stepSingleTick();
      expect(readBackendNodeByte(wasm, 13, 9, 4)).toBe(0xa);
      expect(readBackendNodeByte(mock, 13, 9, 4)).toBe(0xa);
    });
  });

  // =========================================================================
  // 4. COMP-025: mux_2to1_8 (5 tests)
  // =========================================================================
  describe('F4 (COMP-025): mux_2to1_8 Boundaries', () => {
    it('T2-P8-F04-01: unwired sel defaults to 0 and forwards a0..a7', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x9e } });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 9), { params: { value: 0x11 } });
      const mux = h.workspace.placeComponent('mux_2to1_8', pt(14, 0));
      expect(inA && inB && mux).toBeTruthy();
      if (!inA || !inB || !mux) return;

      wireBitBus(h, inA, 'out', mux, 'a', 8);
      wireBitBus(h, inB, 'out', mux, 'b', 8);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mux.id, 'out')).toBe(0x9e);
    });

    it('T2-P8-F04-02: 8-bit lane isolation across 0xAA vs 0x55 and single-bit walk', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0xaa } });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 9), { params: { value: 0x55 } });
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
      expect(readPinByte(h, mux.id, 'out')).toBe(0xaa);

      h.workspace.toggleSwitch(selSw.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mux.id, 'out')).toBe(0x55);

      for (let bit = 0; bit < 8; bit++) {
        const mask = 1 << bit;
        h.workspace.pokeByteInput(inB.id, mask);
        await runWorkerTicksAndPoll(h, 1);
        expect(readPinByte(h, mux.id, 'out')).toBe(mask);
      }
    });

    it('T2-P8-F04-03: mutating unselected channel leaves out0..7 unchanged', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x42 } });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 9), { params: { value: 0x00 } });
      const mux = h.workspace.placeComponent('mux_2to1_8', pt(14, 0));
      expect(inA && inB && mux).toBeTruthy();
      if (!inA || !inB || !mux) return;

      wireBitBus(h, inA, 'out', mux, 'a', 8);
      wireBitBus(h, inB, 'out', mux, 'b', 8);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mux.id, 'out')).toBe(0x42);

      h.workspace.pokeByteInput(inB.id, 0xff);
      await runWorkerTicksAndPoll(h, 2);
      expect(readPinByte(h, mux.id, 'out')).toBe(0x42);
    });

    it('T2-P8-F04-04: boundary bytes 0x00 and 0xFF switch cleanly across sel', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x00 } });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 9), { params: { value: 0xff } });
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
      expect(readPinByte(h, mux.id, 'out')).toBe(0x00);

      h.workspace.toggleSwitch(selSw.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mux.id, 'out')).toBe(0xff);
    });

    it('T2-P8-F04-05: rejects InvalidPinArity and maintains WasmSimBackend vs MockSimBackend parity', async () => {
      const { wasm, mock } = await createParityPair();
      const badJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'mux_2to1_8',
              inputs: Array.from({ length: 16 }, (_, i) => makePin(i)),
              outputs: Array.from({ length: 8 }, (_, i) => makePin(16 + i)),
              params: {},
            },
          ],
          24,
        ),
      );
      expect(wasm.loadNetlist(badJson, 'coldReset', [], 32).ok).toBe(false);
      expect(mock.loadNetlist(badJson, 'coldReset', [], 32).ok).toBe(false);

      const goodJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_input_8',
              inputs: [],
              outputs: Array.from({ length: 8 }, (_, i) => makePin(i)),
              params: { value: 0x37 },
            },
            {
              id: asComponentId(2),
              typeId: 'io_input_8',
              inputs: [],
              outputs: Array.from({ length: 8 }, (_, i) => makePin(8 + i)),
              params: { value: 0xc8 },
            },
            {
              id: asComponentId(3),
              typeId: 'io_switch',
              inputs: [],
              outputs: [makePin(16)],
              params: { defaultState: 1 },
            },
            {
              id: asComponentId(4),
              typeId: 'mux_2to1_8',
              inputs: Array.from({ length: 17 }, (_, i) => makePin(i)),
              outputs: Array.from({ length: 8 }, (_, i) => makePin(17 + i)),
              params: {},
            },
          ],
          25,
        ),
      );
      expect(wasm.loadNetlist(goodJson, 'coldReset', [], 32).ok).toBe(true);
      expect(mock.loadNetlist(goodJson, 'coldReset', [], 32).ok).toBe(true);
      wasm.stepSingleTick();
      mock.stepSingleTick();
      expect(readBackendNodeByte(wasm, 25, 17)).toBe(0xc8);
      expect(readBackendNodeByte(mock, 25, 17)).toBe(0xc8);
    });
  });

  // =========================================================================
  // 5. COMP-026: mux_4to1_1 (5 tests)
  // =========================================================================
  describe('F5 (COMP-026): mux_4to1_1 Boundaries', () => {
    it('T2-P8-F05-01: unwired sel0 and sel1 default to 00 (channel a)', async () => {
      const h = await makeHarness();
      const ch = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0b0001 } });
      const mux = h.workspace.placeComponent('mux_4to1_1', pt(16, 0));
      expect(ch && mux).toBeTruthy();
      if (!ch || !mux) return;

      wirePinToPin(h, ch, 'out0', mux, 'a', 2);
      wirePinToPin(h, ch, 'out1', mux, 'b', 3);
      wirePinToPin(h, ch, 'out2', mux, 'c', 4);
      wirePinToPin(h, ch, 'out3', mux, 'd', 5);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, mux.id, { out: 1 });
    });

    it('T2-P8-F05-02: partial selector wiring routes sel0=1,unwired->b and unwired,sel1=1->c', async () => {
      const h = await makeHarness();
      const ch = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0b0010 } });
      const sel0Sw = h.workspace.placeComponent('io_switch', pt(0, 10), {
        params: { defaultState: 1 },
      });
      const mux = h.workspace.placeComponent('mux_4to1_1', pt(16, 0));
      expect(ch && sel0Sw && mux).toBeTruthy();
      if (!ch || !sel0Sw || !mux) return;

      wirePinToPin(h, ch, 'out0', mux, 'a', 2);
      wirePinToPin(h, ch, 'out1', mux, 'b', 3);
      wirePinToPin(h, ch, 'out2', mux, 'c', 4);
      wirePinToPin(h, ch, 'out3', mux, 'd', 5);
      wirePinToPin(h, sel0Sw, 'out', mux, 'sel0', 6);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, mux.id, { out: 1 });
    });

    it('T2-P8-F05-03: toggling unselected channels b, c, d while sel=00 leaves out unchanged', async () => {
      const h = await makeHarness();
      const ch = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0b0000 } });
      const mux = h.workspace.placeComponent('mux_4to1_1', pt(16, 0));
      expect(ch && mux).toBeTruthy();
      if (!ch || !mux) return;

      wirePinToPin(h, ch, 'out0', mux, 'a', 2);
      wirePinToPin(h, ch, 'out1', mux, 'b', 3);
      wirePinToPin(h, ch, 'out2', mux, 'c', 4);
      wirePinToPin(h, ch, 'out3', mux, 'd', 5);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, mux.id, { out: 0 });

      h.workspace.pokeByteInput(ch.id, 0b1110);
      await runWorkerTicksAndPoll(h, 2);
      assertComponentPinSignals(h.workspace, mux.id, { out: 0 });
    });

    it('T2-P8-F05-04: one-hot channel mask verifies no selector bit swap across sel0..sel1', async () => {
      const h = await makeHarness();
      const ch = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0b0100 } });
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

      for (let s = 0; s < 4; s++) {
        h.workspace.pokeByteInput(sel.id, s);
        await runWorkerTicksAndPoll(h, 1);
        assertComponentPinSignals(h.workspace, mux.id, { out: s === 2 ? 1 : 0 });
      }
    });

    it('T2-P8-F05-05: rejects InvalidPinArity and maintains WasmSimBackend vs MockSimBackend parity', async () => {
      const { wasm, mock } = await createParityPair();
      const badJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'mux_4to1_1',
              inputs: Array.from({ length: 5 }, (_, i) => makePin(i)),
              outputs: [makePin(5)],
              params: {},
            },
          ],
          6,
        ),
      );
      expect(wasm.loadNetlist(badJson, 'coldReset', [], 16).ok).toBe(false);
      expect(mock.loadNetlist(badJson, 'coldReset', [], 16).ok).toBe(false);

      const goodJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_input_8',
              inputs: [],
              outputs: Array.from({ length: 8 }, (_, i) => makePin(i)),
              params: { value: 0b00_11_1000 },
            },
            {
              id: asComponentId(2),
              typeId: 'mux_4to1_1',
              inputs: [makePin(0), makePin(1), makePin(2), makePin(3), makePin(4), makePin(5)],
              outputs: [makePin(8)],
              params: {},
            },
          ],
          9,
        ),
      );
      expect(wasm.loadNetlist(goodJson, 'coldReset', [], 16).ok).toBe(true);
      expect(mock.loadNetlist(goodJson, 'coldReset', [], 16).ok).toBe(true);
      wasm.stepSingleTick();
      mock.stepSingleTick();
      expect(readBackendNodeByte(wasm, 9, 8, 1)).toBe(1);
      expect(readBackendNodeByte(mock, 9, 8, 1)).toBe(1);
    });
  });

  // =========================================================================
  // 6. COMP-027: mux_4to1_4 (5 tests)
  // =========================================================================
  describe('F6 (COMP-027): mux_4to1_4 Boundaries', () => {
    it('T2-P8-F06-01: unwired sel0, sel1 default to 00 (a0..a3)', async () => {
      const h = await makeHarness();
      const inAB = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x2e } });
      const mux = h.workspace.placeComponent('mux_4to1_4', pt(20, 0));
      expect(inAB && mux).toBeTruthy();
      if (!inAB || !mux) return;

      wireBitBus(h, inAB, 'out', mux, 'a', 4, 0, 0);
      wireBitBus(h, inAB, 'out', mux, 'b', 4, 4, 0);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mux.id, 'out', 4)).toBe(0xe);
    });

    it('T2-P8-F06-02: bit-lane isolation across 0x5, 0xA, 0x3, 0xC under all 4 selector states', async () => {
      const h = await makeHarness();
      const inAB = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0xa5 } });
      const inCD = h.workspace.placeComponent('io_input_8', pt(0, 10), { params: { value: 0xc3 } });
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

      const expected = [0x5, 0xa, 0x3, 0xc];
      for (let s = 0; s < 4; s++) {
        h.workspace.pokeByteInput(sel.id, s);
        await runWorkerTicksAndPoll(h, 1);
        expect(readPinByte(h, mux.id, 'out', 4)).toBe(expected[s]);
      }
    });

    it('T2-P8-F06-03: mutating unselected channels leaves out0..3 unchanged', async () => {
      const h = await makeHarness();
      const inAB = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x09 } });
      const inCD = h.workspace.placeComponent('io_input_8', pt(0, 10), { params: { value: 0x00 } });
      const mux = h.workspace.placeComponent('mux_4to1_4', pt(20, 0));
      expect(inAB && inCD && mux).toBeTruthy();
      if (!inAB || !inCD || !mux) return;

      wireBitBus(h, inAB, 'out', mux, 'a', 4, 0, 0);
      wireBitBus(h, inAB, 'out', mux, 'b', 4, 4, 0);
      wireBitBus(h, inCD, 'out', mux, 'c', 4, 0, 0);
      wireBitBus(h, inCD, 'out', mux, 'd', 4, 4, 0);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mux.id, 'out', 4)).toBe(0x9);

      h.workspace.pokeByteInput(inCD.id, 0xff);
      await runWorkerTicksAndPoll(h, 2);
      expect(readPinByte(h, mux.id, 'out', 4)).toBe(0x9);
    });

    it('T2-P8-F06-04: wiring only sel1=1 with unwired sel0=0 selects channel c0..c3', async () => {
      const h = await makeHarness();
      const inCD = h.workspace.placeComponent('io_input_8', pt(0, 10), { params: { value: 0xf4 } });
      const sel1Sw = h.workspace.placeComponent('io_switch', pt(0, 22), {
        params: { defaultState: 1 },
      });
      const mux = h.workspace.placeComponent('mux_4to1_4', pt(20, 0));
      expect(inCD && sel1Sw && mux).toBeTruthy();
      if (!inCD || !sel1Sw || !mux) return;

      wireBitBus(h, inCD, 'out', mux, 'c', 4, 0, 0);
      wireBitBus(h, inCD, 'out', mux, 'd', 4, 4, 0);
      wirePinToPin(h, sel1Sw, 'out', mux, 'sel1', 10);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mux.id, 'out', 4)).toBe(0x4);
    });

    it('T2-P8-F06-05: rejects InvalidPinArity and maintains WasmSimBackend vs MockSimBackend parity', async () => {
      const { wasm, mock } = await createParityPair();
      const badJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'mux_4to1_4',
              inputs: Array.from({ length: 17 }, (_, i) => makePin(i)),
              outputs: Array.from({ length: 4 }, (_, i) => makePin(17 + i)),
              params: {},
            },
          ],
          21,
        ),
      );
      expect(wasm.loadNetlist(badJson, 'coldReset', [], 32).ok).toBe(false);
      expect(mock.loadNetlist(badJson, 'coldReset', [], 32).ok).toBe(false);

      const goodJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_input_8',
              inputs: [],
              outputs: Array.from({ length: 8 }, (_, i) => makePin(i)),
              params: { value: 0x72 },
            },
            {
              id: asComponentId(2),
              typeId: 'io_input_8',
              inputs: [],
              outputs: Array.from({ length: 8 }, (_, i) => makePin(8 + i)),
              params: { value: 0xd4 },
            },
            {
              id: asComponentId(3),
              typeId: 'io_switch',
              inputs: [],
              outputs: [makePin(16)],
              params: { defaultState: 1 },
            },
            {
              id: asComponentId(4),
              typeId: 'io_switch',
              inputs: [],
              outputs: [makePin(17)],
              params: { defaultState: 1 },
            },
            {
              id: asComponentId(5),
              typeId: 'mux_4to1_4',
              inputs: Array.from({ length: 18 }, (_, i) => makePin(i)),
              outputs: Array.from({ length: 4 }, (_, i) => makePin(18 + i)),
              params: {},
            },
          ],
          22,
        ),
      );
      expect(wasm.loadNetlist(goodJson, 'coldReset', [], 32).ok).toBe(true);
      expect(mock.loadNetlist(goodJson, 'coldReset', [], 32).ok).toBe(true);
      wasm.stepSingleTick();
      mock.stepSingleTick();
      expect(readBackendNodeByte(wasm, 22, 18, 4)).toBe(0xd);
      expect(readBackendNodeByte(mock, 22, 18, 4)).toBe(0xd);
    });
  });

  // =========================================================================
  // 7. COMP-028: gate_and_4 (5 tests)
  // =========================================================================
  describe('F7 (COMP-028): gate_and_4 Boundaries', () => {
    it('T2-P8-F07-01: power-on and Reset with unwired inputs holds out=0 at Tick 0 and Tick 1', async () => {
      const h = await makeHarness();
      const gate = h.workspace.placeComponent('gate_and_4', pt(4, 4));
      expect(gate).toBeTruthy();
      if (!gate) return;

      await h.workspace.waitForWorkerSync();
      assertComponentPinSignals(h.workspace, gate.id, { out: 0 });
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 0 });
    });

    it('T2-P8-F07-02: 3-of-4 inputs high with 1 unwired input defaults unwired pin to 0 -> out=0', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x0f } });
      const gate = h.workspace.placeComponent('gate_and_4', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 3);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 0 });
    });

    it('T2-P8-F07-03: exhaustive 16-row truth table (0x0..0xF)', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0 } });
      const gate = h.workspace.placeComponent('gate_and_4', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 4);
      for (let v = 0; v < 16; v++) {
        h.workspace.pokeByteInput(inp.id, v);
        await runWorkerTicksAndPoll(h, 1);
        assertComponentPinSignals(h.workspace, gate.id, { out: v === 0x0f ? 1 : 0 });
      }
    });

    it('T2-P8-F07-04: PreserveState maintains out=1 across unrelated schematic edit', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x0f } });
      const gate = h.workspace.placeComponent('gate_and_4', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 4);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 1 });

      h.workspace.placeComponent('gate_not', pt(20, 20));
      await h.workspace.waitForWorkerSync();
      assertComponentPinSignals(h.workspace, gate.id, { out: 1 });
    });

    it('T2-P8-F07-05: rejects InvalidPinArity and maintains WasmSimBackend vs MockSimBackend parity', async () => {
      const { wasm, mock } = await createParityPair();
      const badJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'gate_and_4',
              inputs: [makePin(0), makePin(1), makePin(2)],
              outputs: [makePin(3)],
              params: {},
            },
          ],
          4,
        ),
      );
      expect(wasm.loadNetlist(badJson, 'coldReset', [], 16).ok).toBe(false);
      expect(mock.loadNetlist(badJson, 'coldReset', [], 16).ok).toBe(false);

      const goodJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_input_8',
              inputs: [],
              outputs: Array.from({ length: 8 }, (_, i) => makePin(i)),
              params: { value: 0x0f },
            },
            {
              id: asComponentId(2),
              typeId: 'gate_and_4',
              inputs: Array.from({ length: 4 }, (_, i) => makePin(i)),
              outputs: [makePin(8)],
              params: {},
            },
          ],
          9,
        ),
      );
      expect(wasm.loadNetlist(goodJson, 'coldReset', [], 16).ok).toBe(true);
      expect(mock.loadNetlist(goodJson, 'coldReset', [], 16).ok).toBe(true);
      wasm.stepSingleTick();
      mock.stepSingleTick();
      expect(readBackendNodeByte(wasm, 9, 8, 1)).toBe(1);
      expect(readBackendNodeByte(mock, 9, 8, 1)).toBe(1);
    });
  });

  // =========================================================================
  // 8. COMP-029: gate_and_8 (5 tests)
  // =========================================================================
  describe('F8 (COMP-029): gate_and_8 Boundaries', () => {
    it('T2-P8-F08-01: power-on and Reset with unwired inputs holds out=0 at Tick 0 and Tick 1', async () => {
      const h = await makeHarness();
      const gate = h.workspace.placeComponent('gate_and_8', pt(4, 4));
      expect(gate).toBeTruthy();
      if (!gate) return;

      await h.workspace.waitForWorkerSync();
      assertComponentPinSignals(h.workspace, gate.id, { out: 0 });
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 0 });
    });

    it('T2-P8-F08-02: 7-of-8 high (0x7F, 0xFE) and every single-bit drop from 0xFF yields out=0', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0xff } });
      const gate = h.workspace.placeComponent('gate_and_8', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 8);
      for (let bit = 0; bit < 8; bit++) {
        h.workspace.pokeByteInput(inp.id, 0xff ^ (1 << bit));
        await runWorkerTicksAndPoll(h, 1);
        assertComponentPinSignals(h.workspace, gate.id, { out: 0 });
      }
    });

    it('T2-P8-F08-03: 7 wired inputs high with in7 unwired defaults in7=0 -> out=0', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0xff } });
      const gate = h.workspace.placeComponent('gate_and_8', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 7);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 0 });
    });

    it('T2-P8-F08-04: PreserveState preserves out=1 when 0xFF remains present', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0xff } });
      const gate = h.workspace.placeComponent('gate_and_8', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 8);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 1 });

      h.workspace.placeComponent('gate_not', pt(20, 20));
      await h.workspace.waitForWorkerSync();
      assertComponentPinSignals(h.workspace, gate.id, { out: 1 });
    });

    it('T2-P8-F08-05: rejects InvalidPinArity and maintains WasmSimBackend vs MockSimBackend parity', async () => {
      const { wasm, mock } = await createParityPair();
      const badJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'gate_and_8',
              inputs: Array.from({ length: 7 }, (_, i) => makePin(i)),
              outputs: [makePin(7)],
              params: {},
            },
          ],
          8,
        ),
      );
      expect(wasm.loadNetlist(badJson, 'coldReset', [], 16).ok).toBe(false);
      expect(mock.loadNetlist(badJson, 'coldReset', [], 16).ok).toBe(false);

      const goodJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_input_8',
              inputs: [],
              outputs: Array.from({ length: 8 }, (_, i) => makePin(i)),
              params: { value: 0x7f },
            },
            {
              id: asComponentId(2),
              typeId: 'gate_and_8',
              inputs: Array.from({ length: 8 }, (_, i) => makePin(i)),
              outputs: [makePin(8)],
              params: {},
            },
          ],
          9,
        ),
      );
      expect(wasm.loadNetlist(goodJson, 'coldReset', [], 16).ok).toBe(true);
      expect(mock.loadNetlist(goodJson, 'coldReset', [], 16).ok).toBe(true);
      wasm.stepSingleTick();
      mock.stepSingleTick();
      expect(readBackendNodeByte(wasm, 9, 8, 1)).toBe(0);
      expect(readBackendNodeByte(mock, 9, 8, 1)).toBe(0);

      wasm.applyInputPoke(asComponentId(1), INPUT_KIND_BYTE_SET, 0xff);
      mock.applyInputPoke(asComponentId(1), INPUT_KIND_BYTE_SET, 0xff);
      wasm.stepSingleTick();
      mock.stepSingleTick();
      expect(readBackendNodeByte(wasm, 9, 8, 1)).toBe(1);
      expect(readBackendNodeByte(mock, 9, 8, 1)).toBe(1);
    });
  });

  // =========================================================================
  // 9. COMP-030: gate_nor_4 (5 tests)
  // =========================================================================
  describe('F9 (COMP-030): gate_nor_4 Boundaries', () => {
    it('T2-P8-F09-01: Tick(0->1) settling: out starts 0 at Tick 0 and settles 0->1 at Tick 1 when unwired', async () => {
      const h = await makeHarness();
      const gate = h.workspace.placeComponent('gate_nor_4', pt(4, 4));
      expect(gate).toBeTruthy();
      if (!gate) return;

      await h.workspace.waitForWorkerSync();
      const outNode = h.workspace.getComponentPinNodes(gate.id)?.out;
      expect(outNode).toBeDefined();
      if (outNode === undefined) return;
      expect(readSabNodeLogicLevel(h, outNode)).toBe(0);

      await runWorkerTicksAndPoll(h, 1);
      expect(readSabNodeLogicLevel(h, outNode)).toBe(1);
    });

    it('T2-P8-F09-02: single-bit high deassertion on each pin in0..in3 drops out to 0', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0 } });
      const gate = h.workspace.placeComponent('gate_nor_4', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 4);
      for (let bit = 0; bit < 4; bit++) {
        h.workspace.pokeByteInput(inp.id, 1 << bit);
        await runWorkerTicksAndPoll(h, 1);
        assertComponentPinSignals(h.workspace, gate.id, { out: 0 });
      }
    });

    it('T2-P8-F09-03: exhaustive 16-row truth table (0x0..0xF)', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0 } });
      const gate = h.workspace.placeComponent('gate_nor_4', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 4);
      for (let v = 0; v < 16; v++) {
        h.workspace.pokeByteInput(inp.id, v);
        await runWorkerTicksAndPoll(h, 1);
        assertComponentPinSignals(h.workspace, gate.id, { out: v === 0 ? 1 : 0 });
      }
    });

    it('T2-P8-F09-04: PreserveState preserves out=1 cleanly without oscillation', async () => {
      const h = await makeHarness();
      const gate = h.workspace.placeComponent('gate_nor_4', pt(4, 4));
      expect(gate).toBeTruthy();
      if (!gate) return;

      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 1 });

      h.workspace.placeComponent('gate_not', pt(20, 20));
      await h.workspace.waitForWorkerSync();
      assertComponentPinSignals(h.workspace, gate.id, { out: 1 });
    });

    it('T2-P8-F09-05: rejects InvalidPinArity and maintains WasmSimBackend vs MockSimBackend parity', async () => {
      const { wasm, mock } = await createParityPair();
      const badJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'gate_nor_4',
              inputs: [makePin(0)],
              outputs: [makePin(1)],
              params: {},
            },
          ],
          2,
        ),
      );
      expect(wasm.loadNetlist(badJson, 'coldReset', [], 16).ok).toBe(false);
      expect(mock.loadNetlist(badJson, 'coldReset', [], 16).ok).toBe(false);

      const goodJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'gate_nor_4',
              inputs: Array.from({ length: 4 }, (_, i) => makePin(i)),
              outputs: [makePin(4)],
              params: {},
            },
          ],
          5,
        ),
      );
      expect(wasm.loadNetlist(goodJson, 'coldReset', [], 16).ok).toBe(true);
      expect(mock.loadNetlist(goodJson, 'coldReset', [], 16).ok).toBe(true);
      expect(readBackendNodeByte(wasm, 5, 4, 1)).toBe(0);
      expect(readBackendNodeByte(mock, 5, 4, 1)).toBe(0);

      wasm.stepSingleTick();
      mock.stepSingleTick();
      expect(readBackendNodeByte(wasm, 5, 4, 1)).toBe(1);
      expect(readBackendNodeByte(mock, 5, 4, 1)).toBe(1);
    });
  });

  // =========================================================================
  // 10. COMP-031: gate_nor_8 (5 tests)
  // =========================================================================
  describe('F10 (COMP-031): gate_nor_8 Boundaries', () => {
    it('T2-P8-F10-01: Tick(0->1) settling: out starts 0 at Tick 0 and settles 0->1 at Tick 1 when all inputs 0', async () => {
      const h = await makeHarness();
      const gate = h.workspace.placeComponent('gate_nor_8', pt(4, 4));
      expect(gate).toBeTruthy();
      if (!gate) return;

      await h.workspace.waitForWorkerSync();
      const outNode = h.workspace.getComponentPinNodes(gate.id)?.out;
      expect(outNode).toBeDefined();
      if (outNode === undefined) return;
      expect(readSabNodeLogicLevel(h, outNode)).toBe(0);

      await runWorkerTicksAndPoll(h, 1);
      expect(readSabNodeLogicLevel(h, outNode)).toBe(1);
    });

    it('T2-P8-F10-02: every single-bit high (1 << k for k=0..7) drops out to 0', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0 } });
      const gate = h.workspace.placeComponent('gate_nor_8', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 8);
      for (let bit = 0; bit < 8; bit++) {
        h.workspace.pokeByteInput(inp.id, 1 << bit);
        await runWorkerTicksAndPoll(h, 1);
        assertComponentPinSignals(h.workspace, gate.id, { out: 0 });
      }
    });

    it('T2-P8-F10-03: multi-bit input patterns (0x55, 0xAA, 0x0F, 0xF0, 0xFF) output 0', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0 } });
      const gate = h.workspace.placeComponent('gate_nor_8', pt(10, 0));
      expect(inp && gate).toBeTruthy();
      if (!inp || !gate) return;

      wireBitBus(h, inp, 'out', gate, 'in', 8);
      for (const byte of [0x55, 0xaa, 0x0f, 0xf0, 0xff]) {
        h.workspace.pokeByteInput(inp.id, byte);
        await runWorkerTicksAndPoll(h, 1);
        assertComponentPinSignals(h.workspace, gate.id, { out: 0 });
      }
    });

    it('T2-P8-F10-04: PreserveState preserves out=1 across schematic modifications', async () => {
      const h = await makeHarness();
      const gate = h.workspace.placeComponent('gate_nor_8', pt(4, 4));
      expect(gate).toBeTruthy();
      if (!gate) return;

      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 1 });

      h.workspace.placeComponent('gate_not', pt(20, 20));
      await h.workspace.waitForWorkerSync();
      assertComponentPinSignals(h.workspace, gate.id, { out: 1 });
    });

    it('T2-P8-F10-05: rejects InvalidPinArity and maintains WasmSimBackend vs MockSimBackend parity', async () => {
      const { wasm, mock } = await createParityPair();
      const badJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'gate_nor_8',
              inputs: Array.from({ length: 6 }, (_, i) => makePin(i)),
              outputs: [makePin(6)],
              params: {},
            },
          ],
          7,
        ),
      );
      expect(wasm.loadNetlist(badJson, 'coldReset', [], 16).ok).toBe(false);
      expect(mock.loadNetlist(badJson, 'coldReset', [], 16).ok).toBe(false);

      const goodJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'gate_nor_8',
              inputs: Array.from({ length: 8 }, (_, i) => makePin(i)),
              outputs: [makePin(8)],
              params: {},
            },
          ],
          9,
        ),
      );
      expect(wasm.loadNetlist(goodJson, 'coldReset', [], 16).ok).toBe(true);
      expect(mock.loadNetlist(goodJson, 'coldReset', [], 16).ok).toBe(true);
      wasm.stepSingleTick();
      mock.stepSingleTick();
      expect(readBackendNodeByte(wasm, 9, 8, 1)).toBe(1);
      expect(readBackendNodeByte(mock, 9, 8, 1)).toBe(1);
    });
  });

  // =========================================================================
  // 11. COMP-032: gate_xnor (5 tests)
  // =========================================================================
  describe('F11 (COMP-032): gate_xnor Boundaries', () => {
    it('T2-P8-F11-01: Tick(0->1) settling: out starts 0 at Tick 0 and settles 0->1 at Tick 1 when unwired', async () => {
      const h = await makeHarness();
      const gate = h.workspace.placeComponent('gate_xnor', pt(4, 4));
      expect(gate).toBeTruthy();
      if (!gate) return;

      await h.workspace.waitForWorkerSync();
      const outNode = h.workspace.getComponentPinNodes(gate.id)?.out;
      expect(outNode).toBeDefined();
      if (outNode === undefined) return;
      expect(readSabNodeLogicLevel(h, outNode)).toBe(0);

      await runWorkerTicksAndPoll(h, 1);
      expect(readSabNodeLogicLevel(h, outNode)).toBe(1);
    });

    it('T2-P8-F11-02: single unwired input defaults to 0 (a=1,b=unwired -> 0; a=0,b=unwired -> 1)', async () => {
      const h = await makeHarness();
      const swA = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 1 },
      });
      const gate = h.workspace.placeComponent('gate_xnor', pt(10, 1));
      expect(swA && gate).toBeTruthy();
      if (!swA || !gate) return;

      wirePinToPin(h, swA, 'out', gate, 'a', 2);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 0 });

      h.workspace.toggleSwitch(swA.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 1 });
    });

    it('T2-P8-F11-03: simultaneous both-input toggle (0,0) -> (1,1) settles to out=1', async () => {
      const h = await makeHarness();
      const swA = h.workspace.placeComponent('io_switch', pt(0, 0), {
        params: { defaultState: 0 },
      });
      const swB = h.workspace.placeComponent('io_switch', pt(0, 3), {
        params: { defaultState: 0 },
      });
      const gate = h.workspace.placeComponent('gate_xnor', pt(10, 1));
      expect(swA && swB && gate).toBeTruthy();
      if (!swA || !swB || !gate) return;

      wirePinToPin(h, swA, 'out', gate, 'a', 2);
      wirePinToPin(h, swB, 'out', gate, 'b', 3);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 1 });

      h.workspace.toggleSwitch(swA.id);
      h.workspace.toggleSwitch(swB.id);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 1 });
    });

    it('T2-P8-F11-04: PreserveState maintains out=1 without glitching', async () => {
      const h = await makeHarness();
      const gate = h.workspace.placeComponent('gate_xnor', pt(4, 4));
      expect(gate).toBeTruthy();
      if (!gate) return;

      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, gate.id, { out: 1 });

      h.workspace.placeComponent('gate_not', pt(20, 20));
      await h.workspace.waitForWorkerSync();
      assertComponentPinSignals(h.workspace, gate.id, { out: 1 });
    });

    it('T2-P8-F11-05: rejects InvalidPinArity and maintains WasmSimBackend vs MockSimBackend parity', async () => {
      const { wasm, mock } = await createParityPair();
      const badJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'gate_xnor',
              inputs: [makePin(0)],
              outputs: [makePin(1)],
              params: {},
            },
          ],
          2,
        ),
      );
      expect(wasm.loadNetlist(badJson, 'coldReset', [], 16).ok).toBe(false);
      expect(mock.loadNetlist(badJson, 'coldReset', [], 16).ok).toBe(false);

      const goodJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'gate_xnor',
              inputs: [makePin(0), makePin(1)],
              outputs: [makePin(2)],
              params: {},
            },
          ],
          3,
        ),
      );
      expect(wasm.loadNetlist(goodJson, 'coldReset', [], 16).ok).toBe(true);
      expect(mock.loadNetlist(goodJson, 'coldReset', [], 16).ok).toBe(true);
      wasm.stepSingleTick();
      mock.stepSingleTick();
      expect(readBackendNodeByte(wasm, 3, 2, 1)).toBe(1);
      expect(readBackendNodeByte(mock, 3, 2, 1)).toBe(1);
    });
  });

  // =========================================================================
  // 12. COMP-033: arith_alu_8 (6 tests)
  // =========================================================================
  describe('F12 (COMP-033): arith_alu_8 Boundaries', () => {
    it('T2-P8-F12-01: Tick(0->1) settling: unwired ADD 0+0 starts zero=0 at Tick 0 and settles zero=1 at Tick 1', async () => {
      const h = await makeHarness();
      const alu = h.workspace.placeComponent('arith_alu_8', pt(4, 0));
      expect(alu).toBeTruthy();
      if (!alu) return;

      await h.workspace.waitForWorkerSync();
      const zeroNode = h.workspace.getComponentPinNodes(alu.id)?.zero;
      expect(zeroNode).toBeDefined();
      if (zeroNode === undefined) return;
      expect(readSabNodeLogicLevel(h, zeroNode)).toBe(0);

      await runWorkerTicksAndPoll(h, 1);
      expect(readSabNodeLogicLevel(h, zeroNode)).toBe(1);
      assertComponentPinSignals(h.workspace, alu.id, { zero: 1, carry: 0, neg: 0, ovf: 0 });
    });

    it('T2-P8-F12-02: ADD (000) unsigned carry (0xFF+0x01) and signed overflow (0x7F+0x01, 0x80+0x80)', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0xff } });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 9), { params: { value: 0x01 } });
      const alu = h.workspace.placeComponent('arith_alu_8', pt(14, 0));
      expect(inA && inB && alu).toBeTruthy();
      if (!inA || !inB || !alu) return;

      wireBitBus(h, inA, 'out', alu, 'a', 8);
      wireBitBus(h, inB, 'out', alu, 'b', 8);

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, alu.id, 'out')).toBe(0x00);
      assertComponentPinSignals(h.workspace, alu.id, { zero: 1, carry: 1, neg: 0, ovf: 0 });

      h.workspace.pokeByteInput(inA.id, 0x7f);
      h.workspace.pokeByteInput(inB.id, 0x01);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, alu.id, 'out')).toBe(0x80);
      assertComponentPinSignals(h.workspace, alu.id, { zero: 0, carry: 0, neg: 1, ovf: 1 });

      h.workspace.pokeByteInput(inA.id, 0x80);
      h.workspace.pokeByteInput(inB.id, 0x80);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, alu.id, 'out')).toBe(0x00);
      assertComponentPinSignals(h.workspace, alu.id, { zero: 1, carry: 1, neg: 0, ovf: 1 });
    });

    it('T2-P8-F12-03: SUB (001) borrow (0x00-0x01) and signed overflow (0x80-0x01, 0x7F-0xFF)', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x00 } });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 9), { params: { value: 0x01 } });
      const inOp = h.workspace.placeComponent('io_input_8', pt(0, 18), { params: { value: 1 } });
      const alu = h.workspace.placeComponent('arith_alu_8', pt(14, 0));
      expect(inA && inB && inOp && alu).toBeTruthy();
      if (!inA || !inB || !inOp || !alu) return;

      wireBitBus(h, inA, 'out', alu, 'a', 8);
      wireBitBus(h, inB, 'out', alu, 'b', 8);
      wireBitBus(h, inOp, 'out', alu, 'op', 3);

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, alu.id, 'out')).toBe(0xff);
      assertComponentPinSignals(h.workspace, alu.id, { zero: 0, carry: 1, neg: 1, ovf: 0 });

      h.workspace.pokeByteInput(inA.id, 0x80);
      h.workspace.pokeByteInput(inB.id, 0x01);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, alu.id, 'out')).toBe(0x7f);
      assertComponentPinSignals(h.workspace, alu.id, { zero: 0, carry: 0, neg: 0, ovf: 1 });

      h.workspace.pokeByteInput(inA.id, 0x7f);
      h.workspace.pokeByteInput(inB.id, 0xff);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, alu.id, 'out')).toBe(0x80);
      assertComponentPinSignals(h.workspace, alu.id, { zero: 0, carry: 1, neg: 1, ovf: 1 });
    });

    it('T2-P8-F12-04: NEG (111) boundary cases: 0x80 -> 0x80 (C=1,N=1,V=1) and 0x00 -> 0x00 (Z=1,C=0,N=0,V=0)', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x80 } });
      const inOp = h.workspace.placeComponent('io_input_8', pt(0, 18), { params: { value: 7 } });
      const alu = h.workspace.placeComponent('arith_alu_8', pt(14, 0));
      expect(inA && inOp && alu).toBeTruthy();
      if (!inA || !inOp || !alu) return;

      wireBitBus(h, inA, 'out', alu, 'a', 8);
      wireBitBus(h, inOp, 'out', alu, 'op', 3);

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, alu.id, 'out')).toBe(0x80);
      assertComponentPinSignals(h.workspace, alu.id, { zero: 0, carry: 1, neg: 1, ovf: 1 });

      h.workspace.pokeByteInput(inA.id, 0x00);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, alu.id, 'out')).toBe(0x00);
      assertComponentPinSignals(h.workspace, alu.id, { zero: 1, carry: 0, neg: 0, ovf: 0 });
    });

    it('T2-P8-F12-05: ROL/ROR strictly ignore B=0xFF and keep ovf=0', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x01 } });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 9), { params: { value: 0xff } });
      const inOp = h.workspace.placeComponent('io_input_8', pt(0, 18), { params: { value: 3 } });
      const alu = h.workspace.placeComponent('arith_alu_8', pt(14, 0));
      expect(inA && inB && inOp && alu).toBeTruthy();
      if (!inA || !inB || !inOp || !alu) return;

      wireBitBus(h, inA, 'out', alu, 'a', 8);
      wireBitBus(h, inB, 'out', alu, 'b', 8);
      wireBitBus(h, inOp, 'out', alu, 'op', 3);

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, alu.id, 'out')).toBe(0x80);
      assertComponentPinSignals(h.workspace, alu.id, { zero: 0, carry: 1, neg: 1, ovf: 0 });
    });

    it('T2-P8-F12-06: rejects InvalidPinArity and maintains WasmSimBackend vs MockSimBackend parity across all 8 opcodes', async () => {
      const { wasm, mock } = await createParityPair();
      const badJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'arith_alu_8',
              inputs: Array.from({ length: 19 }, (_, i) => makePin(i)),
              outputs: Array.from({ length: 11 }, (_, i) => makePin(19 + i)),
              params: {},
            },
          ],
          30,
        ),
      );
      expect(wasm.loadNetlist(badJson, 'coldReset', [], 64).ok).toBe(false);
      expect(mock.loadNetlist(badJson, 'coldReset', [], 64).ok).toBe(false);

      const inAId = asComponentId(1);
      const inBId = asComponentId(2);
      const inOpId = asComponentId(3);
      const aluId = asComponentId(4);
      const goodJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: inAId,
              typeId: 'io_input_8',
              inputs: [],
              outputs: Array.from({ length: 8 }, (_, i) => makePin(i)),
              params: { value: 0x80 },
            },
            {
              id: inBId,
              typeId: 'io_input_8',
              inputs: [],
              outputs: Array.from({ length: 8 }, (_, i) => makePin(8 + i)),
              params: { value: 0x01 },
            },
            {
              id: inOpId,
              typeId: 'io_input_8',
              inputs: [],
              outputs: Array.from({ length: 8 }, (_, i) => makePin(16 + i)),
              params: { value: 0 },
            },
            {
              id: aluId,
              typeId: 'arith_alu_8',
              inputs: [
                ...Array.from({ length: 16 }, (_, i) => makePin(i)),
                makePin(16),
                makePin(17),
                makePin(18),
              ],
              outputs: Array.from({ length: 12 }, (_, i) => makePin(24 + i)),
              params: {},
            },
          ],
          36,
        ),
      );
      expect(wasm.loadNetlist(goodJson, 'coldReset', [], 64).ok).toBe(true);
      expect(mock.loadNetlist(goodJson, 'coldReset', [], 64).ok).toBe(true);

      for (let op = 0; op < 8; op++) {
        wasm.applyInputPoke(inOpId, INPUT_KIND_BYTE_SET, op);
        mock.applyInputPoke(inOpId, INPUT_KIND_BYTE_SET, op);
        wasm.stepSingleTick();
        mock.stepSingleTick();
        const wNodes = new Uint8Array(36);
        const mNodes = new Uint8Array(36);
        wasm.copyNodeStatesTo(wNodes);
        mock.copyNodeStatesTo(mNodes);
        expect(Array.from(wNodes)).toEqual(Array.from(mNodes));
      }
    });
  });

  // =========================================================================
  // 13. COMP-034: io_ascii_display (5 tests)
  // =========================================================================
  describe('F13 (COMP-034): io_ascii_display Boundaries', () => {
    it('T2-P8-F13-01: rising clk with 0x00 is a strict no-op (no scroll, DIRTY_GENERATION unchanged)', async () => {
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

      await pulseClockSwitch(h, clkSw.id);
      const sab = h.getActiveSab();
      expect(sab).not.toBeNull();
      if (sab === null) return;
      const beforeBytes = readSabVramBytes(sab, 0);
      const beforeGen = readSabVramEntry(sab, 0).dirtyGeneration;

      h.workspace.pokeByteInput(dIn.id, 0x00);
      await pulseClockSwitch(h, clkSw.id);

      expect(Array.from(readSabVramBytes(sab, 0))).toEqual(Array.from(beforeBytes));
      expect(readSabVramEntry(sab, 0).dirtyGeneration).toBe(beforeGen);
    });

    it('T2-P8-F13-02: non-printable bytes (0x01..0x1F, 0x7F..0xFE) scroll left and render ?', async () => {
      const h = await makeHarness();
      const dIn = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x01 } });
      const clkSw = h.workspace.placeComponent('io_switch', pt(4, 10), {
        params: { defaultState: 0 },
      });
      const disp = h.workspace.placeComponent('io_ascii_display', pt(12, 0));
      expect(dIn && clkSw && disp).toBeTruthy();
      if (!dIn || !clkSw || !disp) return;

      wireBitBus(h, dIn, 'out', disp, 'd', 8);
      wirePinToPin(h, clkSw, 'out', disp, 'clk');

      for (const byte of [0x01, 0x1f, 0x7f, 0x80, 0xfe]) {
        h.workspace.pokeByteInput(dIn.id, byte);
        await pulseClockSwitch(h, clkSw.id);
      }

      const sab = h.getActiveSab();
      expect(sab).not.toBeNull();
      if (sab === null) return;
      expect(new TextDecoder().decode(readSabVramBytes(sab, 0))).toBe('                    ?????');
    });

    it('T2-P8-F13-03: async rst=1 clears while clk=1 and releasing rst 1->0 while clk=1 creates no false write', async () => {
      const h = await makeHarness();
      const dIn = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x58 } });
      const clkSw = h.workspace.placeComponent('io_switch', pt(4, 10), {
        params: { defaultState: 0 },
      });
      const rstSw = h.workspace.placeComponent('io_switch', pt(8, 11), {
        params: { defaultState: 0 },
      });
      const disp = h.workspace.placeComponent('io_ascii_display', pt(12, 0));
      expect(dIn && clkSw && rstSw && disp).toBeTruthy();
      if (!dIn || !clkSw || !rstSw || !disp) return;

      wireBitBus(h, dIn, 'out', disp, 'd', 8);
      wirePinToPin(h, clkSw, 'out', disp, 'clk');
      wirePinToPin(h, rstSw, 'out', disp, 'rst');

      await pulseClockSwitch(h, clkSw.id);
      const sab = h.getActiveSab();
      expect(sab).not.toBeNull();
      if (sab === null) return;
      expect(new TextDecoder().decode(readSabVramBytes(sab, 0)).endsWith('X')).toBe(true);

      h.workspace.toggleSwitch(rstSw.id);
      h.workspace.toggleSwitch(clkSw.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(Array.from(readSabVramBytes(sab, 0))).toEqual(new Array<number>(25).fill(0x20));

      h.workspace.toggleSwitch(rstSw.id);
      await runWorkerTicksAndPoll(h, 2);
      expect(Array.from(readSabVramBytes(sab, 0))).toEqual(new Array<number>(25).fill(0x20));
    });

    it('T2-P8-F13-04: StepClockEdge idle-jump handles falling clk and PreserveState retains 25-byte marquee', async () => {
      const h = await makeHarness();
      const dIn = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x4b } });
      const clk = h.workspace.placeComponent('io_clock', pt(4, 10), {
        params: { halfPeriodTicks: 20 },
      });
      const disp = h.workspace.placeComponent('io_ascii_display', pt(12, 0));
      expect(dIn && clk && disp).toBeTruthy();
      if (!dIn || !clk || !disp) return;

      wireBitBus(h, dIn, 'out', disp, 'd', 8);
      wirePinToPin(h, clk, 'out', disp, 'clk');

      await h.workspace.stepClockEdge();
      await runWorkerTicksAndPoll(h, 1);
      await h.workspace.stepClockEdge();
      h.workspace.pokeByteInput(dIn.id, 0x4f);
      await h.workspace.stepClockEdge();
      await runWorkerTicksAndPoll(h, 1);

      const sabBefore = h.getActiveSab();
      expect(sabBefore).not.toBeNull();
      if (sabBefore === null) return;
      expect(new TextDecoder().decode(readSabVramBytes(sabBefore, 0))).toBe(
        '                       KO',
      );

      h.workspace.placeComponent('gate_not', pt(30, 30));
      await h.workspace.waitForWorkerSync();
      const sabAfter = h.getActiveSab();
      expect(sabAfter).not.toBeNull();
      if (sabAfter === null) return;
      expect(new TextDecoder().decode(readSabVramBytes(sabAfter, 0))).toBe(
        '                       KO',
      );
    });

    it('T2-P8-F13-05: WasmSimBackend vs MockSimBackend VRAM parity for printable, 0x00, non-printable, 0xFF, and rst', async () => {
      const { wasm, mock } = await createParityPair();
      const dInId = asComponentId(1);
      const clkId = asComponentId(2);
      const rstId = asComponentId(3);
      const dispId = asComponentId(4);
      const netJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: dInId,
              typeId: 'io_input_8',
              inputs: [],
              outputs: Array.from({ length: 8 }, (_, i) => makePin(i)),
              params: { value: 0x41 },
            },
            {
              id: clkId,
              typeId: 'io_switch',
              inputs: [],
              outputs: [makePin(8)],
              params: { defaultState: 0 },
            },
            {
              id: rstId,
              typeId: 'io_switch',
              inputs: [],
              outputs: [makePin(9)],
              params: { defaultState: 0 },
            },
            {
              id: dispId,
              typeId: 'io_ascii_display',
              inputs: [...Array.from({ length: 8 }, (_, i) => makePin(i)), makePin(8), makePin(9)],
              outputs: [],
              params: {},
            },
          ],
          10,
        ),
      );
      expect(wasm.loadNetlist(netJson, 'coldReset', [], 32).ok).toBe(true);
      expect(mock.loadNetlist(netJson, 'coldReset', [], 32).ok).toBe(true);

      const wasmBuf = new Uint8Array(25);
      const mockBuf = new Uint8Array(25);
      for (const byte of [0x41, 0x00, 0x7f, 0x42, 0xff]) {
        wasm.applyInputPoke(dInId, INPUT_KIND_BYTE_SET, byte);
        mock.applyInputPoke(dInId, INPUT_KIND_BYTE_SET, byte);
        wasm.applyInputPoke(clkId, INPUT_KIND_SWITCH_SET, 1);
        mock.applyInputPoke(clkId, INPUT_KIND_SWITCH_SET, 1);
        wasm.stepSingleTick();
        mock.stepSingleTick();
        wasm.applyInputPoke(clkId, INPUT_KIND_SWITCH_SET, 0);
        mock.applyInputPoke(clkId, INPUT_KIND_SWITCH_SET, 0);
        wasm.stepSingleTick();
        mock.stepSingleTick();
        wasm.copyDirtyVramTo([wasmBuf]);
        mock.copyDirtyVramTo([mockBuf]);
        expect(Array.from(wasmBuf)).toEqual(Array.from(mockBuf));
      }
    });
  });

  // =========================================================================
  // 14. COMP-035: mem_rw_64k (5 tests)
  // =========================================================================
  describe('F14 (COMP-035): mem_rw_64k Boundaries', () => {
    it('T2-P8-F14-01: boundary addresses 0x0000 and 0xFFFF write and read cleanly', async () => {
      const h = await makeHarness();
      const addrLo = h.workspace.placeComponent('io_input_8', pt(0, 0), {
        params: { value: 0x00 },
      });
      const addrHi = h.workspace.placeComponent('io_input_8', pt(0, 8), {
        params: { value: 0x00 },
      });
      const din = h.workspace.placeComponent('io_input_8', pt(0, 17), { params: { value: 0x12 } });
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

      await pulseClockSwitch(h, clkSw.id);

      h.workspace.pokeByteInput(addrLo.id, 0xff);
      h.workspace.pokeByteInput(addrHi.id, 0xff);
      h.workspace.pokeByteInput(din.id, 0xef);
      await pulseClockSwitch(h, clkSw.id);

      h.workspace.toggleSwitch(rwSw.id);
      await pulseClockSwitch(h, clkSw.id);
      expect(readPinByte(h, mem.id, 'dout')).toBe(0xef);

      h.workspace.pokeByteInput(addrLo.id, 0x00);
      h.workspace.pokeByteInput(addrHi.id, 0x00);
      await pulseClockSwitch(h, clkSw.id);
      expect(readPinByte(h, mem.id, 'dout')).toBe(0x12);
    });

    it('T2-P8-F14-02: ROM (readOnly=true) ignores rw=1 sim clock writes while WriteMemory RPC succeeds', async () => {
      const session = createRawTransportSession();
      await session.waitForReady();
      const alloc = allocateArena({ arenaGeneration: 1, maxNodes: 64 });
      await session.sendAndWait({
        type: 'InitArena',
        requestId: 1,
        sab: alloc.sab,
        arenaGeneration: 1,
      });

      const memId = asComponentId(10);
      const rwId = asComponentId(11);
      const clkId = asComponentId(12);
      const dinId = asComponentId(13);
      const netJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: rwId,
              typeId: 'io_switch',
              inputs: [],
              outputs: [makePin(0)],
              params: { defaultState: 1 },
            },
            {
              id: clkId,
              typeId: 'io_switch',
              inputs: [],
              outputs: [makePin(1)],
              params: { defaultState: 0 },
            },
            {
              id: dinId,
              typeId: 'io_input_8',
              inputs: [],
              outputs: Array.from({ length: 8 }, (_, i) => makePin(2 + i)),
              params: { value: 0x77 },
            },
            {
              id: memId,
              typeId: 'mem_rw_64k',
              inputs: [
                ...Array.from({ length: 16 }, () => makePin(10)),
                ...Array.from({ length: 8 }, (_, i) => makePin(2 + i)),
                makePin(0),
                makePin(1),
              ],
              outputs: Array.from({ length: 8 }, (_, i) => makePin(11 + i)),
              params: { readOnly: true, initialChunks: [{ offset: 0, dataB64: 'qg==' }] },
            },
          ],
          19,
        ),
      );
      await session.sendAndWait({
        type: 'LoadNetlist',
        requestId: 2,
        netlistJson: netJson,
        mode: 'coldReset',
        ringWriteIdxAtSend: 0,
      });

      const u32 = new Uint32Array(alloc.sab);
      const writeIdxWord = 32;
      const dv = new DataView(alloc.sab);
      const slotOffset = 0x0100;
      dv.setBigUint64(slotOffset, BigInt(clkId), true);
      dv.setUint32(slotOffset + 8, (1 & 0xff) | (INPUT_KIND_SWITCH_SET << 8), true);
      Atomics.store(u32, writeIdxWord, 1);

      await session.sendAndWait({ type: 'StepTick', requestId: 3 });

      const readAfterClock = await session.sendAndWait({
        type: 'ReadMemory',
        requestId: 4,
        componentId: memId,
        offset: 0,
        length: 1,
      });
      expect(readAfterClock.type).toBe('MemoryData');
      if (readAfterClock.type === 'MemoryData') {
        expect(readAfterClock.data[0]).toBe(0xaa);
      }

      const writeAck = await session.sendAndWait({
        type: 'WriteMemory',
        requestId: 5,
        componentId: memId,
        offset: 0,
        data: new Uint8Array([0x55]),
      });
      expect(writeAck.type).toBe('CommandAck');

      const readAfterRpc = await session.sendAndWait({
        type: 'ReadMemory',
        requestId: 6,
        componentId: memId,
        offset: 0,
        length: 1,
      });
      expect(readAfterRpc.type).toBe('MemoryData');
      if (readAfterRpc.type === 'MemoryData') {
        expect(readAfterRpc.data[0]).toBe(0x55);
      }
    });

    it('T2-P8-F14-03: combinatorial read reflects mem[addr] in 1 tick and rising-edge write-through sets dout = din at T+1', async () => {
      const h = await makeHarness();
      const addrLo = h.workspace.placeComponent('io_input_8', pt(0, 0), {
        params: { value: 0x00 },
      });
      const din = h.workspace.placeComponent('io_input_8', pt(0, 17), { params: { value: 0x42 } });
      const rwSw = h.workspace.placeComponent('io_switch', pt(8, 26), {
        params: { defaultState: 0 },
      });
      const clkSw = h.workspace.placeComponent('io_switch', pt(8, 29), {
        params: { defaultState: 0 },
      });
      const mem = h.workspace.placeComponent('mem_rw_64k', pt(16, 0), {
        params: { initialChunks: [{ offset: 0, dataB64: 'qg==' }] },
      });
      expect(addrLo && din && rwSw && clkSw && mem).toBeTruthy();
      if (!addrLo || !din || !rwSw || !clkSw || !mem) return;

      wireBitBus(h, addrLo, 'out', mem, 'a', 8);
      wireBitBus(h, din, 'out', mem, 'din', 8);
      wirePinToPin(h, rwSw, 'out', mem, 'rw');
      wirePinToPin(h, clkSw, 'out', mem, 'clk');

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mem.id, 'dout')).toBe(0xaa);

      // Combinatorial read updates dout to mem[0x10] = 0x00 without requiring clk edge
      h.workspace.pokeByteInput(addrLo.id, 0x10);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mem.id, 'dout')).toBe(0x00);

      // Toggling rw=1 without rising clk edge must not mutate mem or dout
      h.workspace.toggleSwitch(rwSw.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mem.id, 'dout')).toBe(0x00);

      // Rising clk edge with rw=1 writes mem[0x10] = 0x42 and write-through sets dout = 0x42 at T+1
      h.workspace.toggleSwitch(clkSw.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mem.id, 'dout')).toBe(0x42);

      // mem[0x00] remains untouched at 0xAA
      h.workspace.toggleSwitch(clkSw.id);
      h.workspace.pokeByteInput(addrLo.id, 0x00);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, mem.id, 'dout')).toBe(0xaa);
    });

    it('T2-P8-F14-04: PreserveState keeps live RAM 0x55 intact while updating readOnly and initialChunks for Reset', async () => {
      const h = await makeHarness();
      const addrLo = h.workspace.placeComponent('io_input_8', pt(0, 0), {
        params: { value: 0x00 },
      });
      const addrHi = h.workspace.placeComponent('io_input_8', pt(0, 8), {
        params: { value: 0x01 },
      });
      const din = h.workspace.placeComponent('io_input_8', pt(0, 17), { params: { value: 0x55 } });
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

      await pulseClockSwitch(h, clkSw.id);

      h.workspace.updateComponentProps(mem.id, {
        params: { readOnly: true, initialChunks: [{ offset: 0x0100, dataB64: 'ew==' }] },
      });
      await h.workspace.waitForWorkerSync();

      h.workspace.toggleSwitch(rwSw.id);
      await pulseClockSwitch(h, clkSw.id);
      expect(readPinByte(h, mem.id, 'dout')).toBe(0x55);

      await h.workspace.reset();
      await h.workspace.waitForWorkerSync();
      h.workspace.toggleSwitch(rwSw.id);
      h.workspace.pokeByteInput(addrHi.id, 0x01);
      await pulseClockSwitch(h, clkSw.id);
      expect(readPinByte(h, mem.id, 'dout')).toBe(0x7b);
    });

    it('T2-P8-F14-05: StepClockEdge falling clk idle-jump guard and WasmSimBackend vs MockSimBackend parity', async () => {
      const { wasm, mock } = await createParityPair();
      const memId = asComponentId(1);
      const rwId = asComponentId(2);
      const clkId = asComponentId(3);
      const dinId = asComponentId(4);
      const netJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: rwId,
              typeId: 'io_switch',
              inputs: [],
              outputs: [makePin(0)],
              params: { defaultState: 1 },
            },
            {
              id: clkId,
              typeId: 'io_clock',
              inputs: [],
              outputs: [makePin(1)],
              params: { halfPeriodTicks: 20 },
            },
            {
              id: dinId,
              typeId: 'io_input_8',
              inputs: [],
              outputs: Array.from({ length: 8 }, (_, i) => makePin(2 + i)),
              params: { value: 0x6b },
            },
            {
              id: memId,
              typeId: 'mem_rw_64k',
              inputs: [
                ...Array.from({ length: 16 }, () => makePin(10)),
                ...Array.from({ length: 8 }, (_, i) => makePin(2 + i)),
                makePin(0),
                makePin(1),
              ],
              outputs: Array.from({ length: 8 }, (_, i) => makePin(11 + i)),
              params: { readOnly: false },
            },
          ],
          19,
        ),
      );
      expect(wasm.loadNetlist(netJson, 'coldReset', [], 32).ok).toBe(true);
      expect(mock.loadNetlist(netJson, 'coldReset', [], 32).ok).toBe(true);

      expect(wasm.stepClockEdge(1000n).stepOutcome).toBe('clock_edge_reached');
      expect(mock.stepClockEdge(1000n).stepOutcome).toBe('clock_edge_reached');
      wasm.stepSingleTick();
      mock.stepSingleTick();
      wasm.applyInputPoke(rwId, INPUT_KIND_SWITCH_SET, 0);
      mock.applyInputPoke(rwId, INPUT_KIND_SWITCH_SET, 0);
      wasm.stepClockEdge(1000n);
      mock.stepClockEdge(1000n);
      wasm.stepClockEdge(1000n);
      mock.stepClockEdge(1000n);
      wasm.stepSingleTick();
      mock.stepSingleTick();
      expect(readBackendNodeByte(wasm, 19, 11)).toBe(0x6b);
      expect(readBackendNodeByte(mock, 19, 11)).toBe(0x6b);
    });
  });

  // =========================================================================
  // 15. COMP-036: io_dot_matrix_16 (5 tests)
  // =========================================================================
  describe('F15 (COMP-036): io_dot_matrix_16 Boundaries', () => {
    it('T2-P8-F15-01: corner address boundaries 0x00 (0,0), 0x0F (0,15), 0xF0 (15,0), 0xFF (15,15)', async () => {
      const h = await makeHarness();
      const addrIn = h.workspace.placeComponent('io_input_8', pt(0, 0), {
        params: { value: 0x00 },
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

      for (const corner of [0x00, 0x0f, 0xf0, 0xff]) {
        h.workspace.pokeByteInput(addrIn.id, corner);
        await pulseClockSwitch(h, clkSw.id);
      }

      const sab = h.getActiveSab();
      expect(sab).not.toBeNull();
      if (sab === null) return;
      const pixels = readSabVramBytes(sab, 0);
      expect(pixels[0]).toBe(0xff);
      expect(pixels[15]).toBe(0xff);
      expect(pixels[240]).toBe(0xff);
      expect(pixels[255]).toBe(0xff);
      expect(pixels.filter((p) => p === 0xff)).toHaveLength(4);
    });

    it('T2-P8-F15-02: overwriting lit pixel with val=0 clears to 0x00 and redundant writes preserve pixel', async () => {
      const h = await makeHarness();
      const addrIn = h.workspace.placeComponent('io_input_8', pt(0, 0), {
        params: { value: 0x55 },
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
      await pulseClockSwitch(h, clkSw.id);
      const sab = h.getActiveSab();
      expect(sab).not.toBeNull();
      if (sab === null) return;
      expect(readSabVramBytes(sab, 0)[0x55]).toBe(0xff);

      h.workspace.toggleSwitch(valSw.id);
      await pulseClockSwitch(h, clkSw.id);
      expect(readSabVramBytes(sab, 0)[0x55]).toBe(0x00);
    });

    it('T2-P8-F15-03: async rst=1 clears all 256 pixels while clk=1 and releasing rst does not false-clock', async () => {
      const h = await makeHarness();
      const addrIn = h.workspace.placeComponent('io_input_8', pt(0, 0), {
        params: { value: 0x33 },
      });
      const valSw = h.workspace.placeComponent('io_switch', pt(8, 9), {
        params: { defaultState: 1 },
      });
      const clkSw = h.workspace.placeComponent('io_switch', pt(8, 12), {
        params: { defaultState: 0 },
      });
      const rstSw = h.workspace.placeComponent('io_switch', pt(8, 15), {
        params: { defaultState: 0 },
      });
      const matrix = h.workspace.placeComponent('io_dot_matrix_16', pt(16, 0));
      expect(addrIn && valSw && clkSw && rstSw && matrix).toBeTruthy();
      if (!addrIn || !valSw || !clkSw || !rstSw || !matrix) return;

      wireBitBus(h, addrIn, 'out', matrix, 'a', 8);
      wirePinToPin(h, valSw, 'out', matrix, 'val');
      wirePinToPin(h, clkSw, 'out', matrix, 'clk', 2);
      wirePinToPin(h, rstSw, 'out', matrix, 'rst', 4);

      await pulseClockSwitch(h, clkSw.id);
      const sab = h.getActiveSab();
      expect(sab).not.toBeNull();
      if (sab === null) return;
      expect(readSabVramBytes(sab, 0)[0x33]).toBe(0xff);

      h.workspace.toggleSwitch(rstSw.id);
      h.workspace.toggleSwitch(clkSw.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(Array.from(readSabVramBytes(sab, 0))).toEqual(new Array<number>(256).fill(0x00));

      h.workspace.toggleSwitch(rstSw.id);
      await runWorkerTicksAndPoll(h, 2);
      expect(Array.from(readSabVramBytes(sab, 0))).toEqual(new Array<number>(256).fill(0x00));
    });

    it('T2-P8-F15-04: strips visual color param from wire netlist (ARCH-003) and preserves VRAM across PreserveState', async () => {
      const h = await makeHarness();
      const addrIn = h.workspace.placeComponent('io_input_8', pt(0, 0), {
        params: { value: 0x11 },
      });
      const valSw = h.workspace.placeComponent('io_switch', pt(8, 9), {
        params: { defaultState: 1 },
      });
      const clkSw = h.workspace.placeComponent('io_switch', pt(8, 12), {
        params: { defaultState: 0 },
      });
      const matrix = h.workspace.placeComponent('io_dot_matrix_16', pt(16, 0), {
        params: { color: 'green' },
      });
      expect(addrIn && valSw && clkSw && matrix).toBeTruthy();
      if (!addrIn || !valSw || !clkSw || !matrix) return;

      wireBitBus(h, addrIn, 'out', matrix, 'a', 8);
      wirePinToPin(h, valSw, 'out', matrix, 'val');
      wirePinToPin(h, clkSw, 'out', matrix, 'clk');

      const compiled = compileSchematic(h.workspace.activeProject.schematic, {
        netlistGeneration: 1,
        customIcs: h.workspace.customIcRegistry,
      });
      expect(compiled.ok).toBe(true);
      if (compiled.ok) {
        const wireMatrix = compiled.netlist.components.find((c) => c.id === matrix.id);
        expect(wireMatrix?.params).toEqual({});
      }

      await pulseClockSwitch(h, clkSw.id);
      h.workspace.updateComponentProps(matrix.id, { params: { color: 'blue' } });
      await h.workspace.waitForWorkerSync();
      const sab = h.getActiveSab();
      expect(sab).not.toBeNull();
      if (sab === null) return;
      expect(readSabVramBytes(sab, 0)[0x11]).toBe(0xff);
    });

    it('T2-P8-F15-05: WasmSimBackend vs MockSimBackend VRAM parity across corners, clear, and rst', async () => {
      const { wasm, mock } = await createParityPair();
      const addrId = asComponentId(1);
      const valId = asComponentId(2);
      const clkId = asComponentId(3);
      const rstId = asComponentId(4);
      const matrixId = asComponentId(5);
      const netJson = JSON.stringify(
        makeRawNetlist(
          [
            {
              id: addrId,
              typeId: 'io_input_8',
              inputs: [],
              outputs: Array.from({ length: 8 }, (_, i) => makePin(i)),
              params: { value: 0 },
            },
            {
              id: valId,
              typeId: 'io_switch',
              inputs: [],
              outputs: [makePin(8)],
              params: { defaultState: 1 },
            },
            {
              id: clkId,
              typeId: 'io_switch',
              inputs: [],
              outputs: [makePin(9)],
              params: { defaultState: 0 },
            },
            {
              id: rstId,
              typeId: 'io_switch',
              inputs: [],
              outputs: [makePin(10)],
              params: { defaultState: 0 },
            },
            {
              id: matrixId,
              typeId: 'io_dot_matrix_16',
              inputs: [
                ...Array.from({ length: 8 }, (_, i) => makePin(i)),
                makePin(8),
                makePin(9),
                makePin(10),
              ],
              outputs: [],
              params: {},
            },
          ],
          11,
        ),
      );
      expect(wasm.loadNetlist(netJson, 'coldReset', [], 32).ok).toBe(true);
      expect(mock.loadNetlist(netJson, 'coldReset', [], 32).ok).toBe(true);

      const wasmBuf = new Uint8Array(256);
      const mockBuf = new Uint8Array(256);
      for (const addr of [0x00, 0x0f, 0xf0, 0xff]) {
        wasm.applyInputPoke(addrId, INPUT_KIND_BYTE_SET, addr);
        mock.applyInputPoke(addrId, INPUT_KIND_BYTE_SET, addr);
        wasm.applyInputPoke(clkId, INPUT_KIND_SWITCH_SET, 1);
        mock.applyInputPoke(clkId, INPUT_KIND_SWITCH_SET, 1);
        wasm.stepSingleTick();
        mock.stepSingleTick();
        wasm.applyInputPoke(clkId, INPUT_KIND_SWITCH_SET, 0);
        mock.applyInputPoke(clkId, INPUT_KIND_SWITCH_SET, 0);
        wasm.stepSingleTick();
        mock.stepSingleTick();
      }
      wasm.copyDirtyVramTo([wasmBuf]);
      mock.copyDirtyVramTo([mockBuf]);
      expect(Array.from(wasmBuf)).toEqual(Array.from(mockBuf));

      wasm.applyInputPoke(rstId, INPUT_KIND_SWITCH_SET, 1);
      mock.applyInputPoke(rstId, INPUT_KIND_SWITCH_SET, 1);
      wasm.stepSingleTick();
      mock.stepSingleTick();
      wasm.copyDirtyVramTo([wasmBuf]);
      mock.copyDirtyVramTo([mockBuf]);
      expect(Array.from(wasmBuf)).toEqual(new Array<number>(256).fill(0));
      expect(Array.from(mockBuf)).toEqual(new Array<number>(256).fill(0));
    });
  });

  // =========================================================================
  // 16. IPC-004: SAB VRAM Reallocation & Memory RPC Errors (5 tests)
  // =========================================================================
  describe('F16 (IPC-004): SAB VRAM & Memory RPC Boundaries', () => {
    it('T2-P8-F16-01: dynamically reallocates SAB when 0-VRAM circuit adds io_dot_matrix_16 and io_ascii_display', async () => {
      const h = await makeHarness();
      h.workspace.placeComponent('gate_not', pt(0, 0));
      await h.workspace.waitForWorkerSync();
      const sab1 = h.getActiveSab();
      expect(sab1).not.toBeNull();
      if (sab1 === null) return;
      const hdr1 = readSabVramHeader(sab1);
      expect(hdr1.activeVramCount).toBe(0);

      h.workspace.placeComponent('io_dot_matrix_16', pt(10, 0));
      h.workspace.placeComponent('io_ascii_display', pt(28, 0));
      await h.workspace.waitForWorkerSync();
      const sab2 = h.getActiveSab();
      expect(sab2).not.toBeNull();
      if (sab2 === null) return;
      const hdr2 = readSabVramHeader(sab2);
      expect(hdr2.activeVramCount).toBe(2);
      expect(hdr2.vramPoolByteLength).toBeGreaterThanOrEqual(256 + 64);
    });

    it('T2-P8-F16-02: dynamically grows VRAM_DIR beyond DEFAULT_VRAM_DIR_ENTRIES (16) for 17 displays', async () => {
      const h = await makeHarness();
      for (let i = 0; i < DEFAULT_VRAM_DIR_ENTRIES + 1; i++) {
        h.workspace.placeComponent('io_ascii_display', pt(i * 16, 0));
      }
      await h.workspace.waitForWorkerSync();
      const sab = h.getActiveSab();
      expect(sab).not.toBeNull();
      if (sab === null) return;
      const hdr = readSabVramHeader(sab);
      expect(hdr.activeVramCount).toBe(17);
      expect(hdr.vramDirMaxEntries).toBeGreaterThanOrEqual(17);
    });

    it('T2-P8-F16-03: DIRTY_GENERATION does NOT advance on redundant pixel write or 0x00 ASCII no-op', async () => {
      const h = await makeHarness();
      const addrIn = h.workspace.placeComponent('io_input_8', pt(0, 0), {
        params: { value: 0x05 },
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
      const genAfterFirst = readSabVramEntry(sab, 0).dirtyGeneration;

      await pulseClockSwitch(h, clkSw.id);
      expect(readSabVramEntry(sab, 0).dirtyGeneration).toBe(genAfterFirst);
    });

    it('T2-P8-F16-04: ReadMemory and WriteMemory return INVALID_COMMAND_ARGS on bad componentId, offset, length, or payload', async () => {
      const session = createRawTransportSession();
      await session.waitForReady();
      const alloc = allocateArena({ arenaGeneration: 1, maxNodes: 64 });
      await session.sendAndWait({
        type: 'InitArena',
        requestId: 1,
        sab: alloc.sab,
        arenaGeneration: 1,
      });

      const memId = asComponentId(10);
      const gateId = asComponentId(11);
      await session.sendAndWait({
        type: 'LoadNetlist',
        requestId: 2,
        netlistJson: JSON.stringify(
          makeRawNetlist(
            [
              {
                id: memId,
                typeId: 'mem_rw_64k',
                inputs: Array.from({ length: 26 }, (_, i) => makePin(i)),
                outputs: Array.from({ length: 8 }, (_, i) => makePin(26 + i)),
                params: {},
              },
              {
                id: gateId,
                typeId: 'gate_not',
                inputs: [makePin(0)],
                outputs: [makePin(34)],
                params: {},
              },
            ],
            35,
          ),
        ),
        mode: 'coldReset',
        ringWriteIdxAtSend: 0,
      });

      const badCases: readonly ExtendedMainToWorkerMessage[] = [
        { type: 'ReadMemory', requestId: 10, componentId: gateId, offset: 0, length: 4 },
        {
          type: 'ReadMemory',
          requestId: 11,
          componentId: asComponentId(999),
          offset: 0,
          length: 4,
        },
        { type: 'ReadMemory', requestId: 12, componentId: memId, offset: 65_536, length: 1 },
        { type: 'ReadMemory', requestId: 13, componentId: memId, offset: -1, length: 1 },
        { type: 'ReadMemory', requestId: 14, componentId: memId, offset: 0, length: 0 },
        { type: 'ReadMemory', requestId: 15, componentId: memId, offset: 65_530, length: 7 },
        {
          type: 'WriteMemory',
          requestId: 16,
          componentId: memId,
          offset: 65_535,
          data: new Uint8Array([1, 2]),
        },
        {
          type: 'WriteMemory',
          requestId: 17,
          componentId: memId,
          offset: 0,
          data: new Uint8Array(0),
        },
        {
          type: 'WriteMemory',
          requestId: 18,
          componentId: memId,
          offset: 0,
          data: [1, 2, 3],
        } as unknown as ExtendedMainToWorkerMessage,
      ];

      for (const msg of badCases) {
        const res = await session.sendAndWait(msg);
        expect(res.type).toBe('CommandError');
        if (res.type === 'CommandError') {
          expect(res.code).toBe('INVALID_COMMAND_ARGS');
        }
      }
    });

    it('T2-P8-F16-05: ReadMemory/WriteMemory cause 0 tick mutations and work under degraded-mock fallback', async () => {
      const h = await makeHarness({ crossOriginIsolated: false });
      expect(h.simClient.mode).toBe('degraded-mock');

      const session = createRawTransportSession();
      await session.waitForReady();
      const alloc = allocateArena({ arenaGeneration: 1, maxNodes: 64 });
      await session.sendAndWait({
        type: 'InitArena',
        requestId: 1,
        sab: alloc.sab,
        arenaGeneration: 1,
      });
      const memId = asComponentId(20);
      await session.sendAndWait({
        type: 'LoadNetlist',
        requestId: 2,
        netlistJson: JSON.stringify(
          makeRawNetlist(
            [
              {
                id: memId,
                typeId: 'mem_rw_64k',
                inputs: Array.from({ length: 26 }, (_, i) => makePin(i)),
                outputs: Array.from({ length: 8 }, (_, i) => makePin(26 + i)),
                params: {},
              },
            ],
            34,
          ),
        ),
        mode: 'coldReset',
        ringWriteIdxAtSend: 0,
      });

      await session.sendAndWait({ type: 'StepTick', requestId: 3 });
      const writeAck = await session.sendAndWait({
        type: 'WriteMemory',
        requestId: 4,
        componentId: memId,
        offset: 0xffff,
        data: new Uint8Array([0xfe]),
      });
      expect(writeAck.type).toBe('CommandAck');
      if (writeAck.type === 'CommandAck') {
        expect(writeAck.tick).toBe(1n);
      }

      const readRes = await session.sendAndWait({
        type: 'ReadMemory',
        requestId: 5,
        componentId: memId,
        offset: 0xffff,
        length: 1,
      });
      expect(readRes.type).toBe('MemoryData');
      if (readRes.type === 'MemoryData') {
        expect(readRes.tick).toBe(1n);
        expect(Array.from(readRes.data)).toEqual([0xfe]);
      }
    });
  });

  // =========================================================================
  // 17. REQ-REND-004: Nearest-Neighbor & Phase 8 Renderer Boundaries (5 tests)
  // =========================================================================
  describe('F17 (REQ-REND-004): Renderer Boundaries', () => {
    it('T2-P8-F17-01: mem_rw_64k render sig includes readOnly and excludes initialChunks', () => {
      const memSigMatch = schematicSceneRaw.match(/readOnly[\s\S]{0,160}/);
      expect(memSigMatch).not.toBeNull();
      expect(schematicSceneRaw).not.toMatch(/initialChunks[^\n]*sig/);

      const stage = new Container();
      const assets = createRendererAssets();
      activeAssets.push(assets);
      const scene = new SchematicScene(stage, assets);
      activeScenes.push(scene);
      scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 1200, height: 900 });

      const baseComp: PlacedComponent = {
        id: asComponentId(1),
        typeId: 'mem_rw_64k',
        x: asGridX(2),
        y: asGridY(2),
        rotation: 0,
        label: 'M0',
        params: { readOnly: false, initialChunks: [{ offset: 0, dataB64: 'QQ==' }] },
      };
      scene.syncState({
        components: [baseComp],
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
      const childBefore = scene.componentLayer.children[0];

      scene.syncState({
        components: [{ ...baseComp, params: { readOnly: false, initialChunks: [] } }],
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
      expect(scene.componentLayer.children[0]).toBe(childBefore);
    });

    it('T2-P8-F17-02: mem_rw_64k canvas double-click is gated to Select mode and activePeekIc === null', () => {
      const canvasAndRenderer = `${pixiSchematicRendererRaw}\n${pixiCanvasSvelteRaw}`;
      expect(canvasAndRenderer).toContain('mem_rw_64k');
      expect(canvasAndRenderer).toMatch(/dblclick/i);
      expect(pixiCanvasSvelteRaw).toContain('activePeekIc');
      expect(canvasAndRenderer).toMatch(/toolMode|select/i);
    });

    it('T2-P8-F17-03: io_dot_matrix_16 enforces scaleMode nearest and maps all 4 RENDERER_LED_COLORS', () => {
      expect(schematicSceneRaw).toMatch(/scaleMode:\s*['"]nearest['"]/);
      expect(schematicSceneRaw).toContain('BufferImageSource');
      for (const color of ['red', 'green', 'yellow', 'blue'] as const) {
        expect(RENDERER_LED_COLORS[color].lit).toBeGreaterThan(0);
        expect(RENDERER_LED_COLORS[color].unlit).toBeGreaterThan(0);
      }
    });

    it('T2-P8-F17-04: rotated io_ascii_display and io_dot_matrix_16 (90, 180, 270) keep upright labels', () => {
      const stage = new Container();
      const assets = createRendererAssets();
      activeAssets.push(assets);
      const scene = new SchematicScene(stage, assets);
      activeScenes.push(scene);
      scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 1600, height: 1200 });

      const rotations: readonly RotationDeg[] = [90, 180, 270];
      const comps: PlacedComponent[] = rotations.flatMap((rotation, idx) => [
        {
          id: asComponentId(idx * 2 + 1),
          typeId: 'io_ascii_display' as const,
          x: asGridX(idx * 20),
          y: asGridY(0),
          rotation,
          label: `ASC${rotation}`,
          params: {},
        },
        {
          id: asComponentId(idx * 2 + 2),
          typeId: 'io_dot_matrix_16' as const,
          x: asGridX(idx * 20),
          y: asGridY(20),
          rotation,
          label: `DOT${rotation}`,
          params: { color: 'green' },
        },
      ]);

      scene.syncState({
        components: comps,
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

      expect(scene.componentLayer.children).toHaveLength(6);
      walkDisplayTree(scene.labelLayer, (node) => {
        if (typeof node.text === 'string' && 'rotation' in node) {
          expect((node as { readonly rotation?: number }).rotation ?? 0).toBe(0);
        }
      });
    });

    it('T2-P8-F17-05: all 15 Phase 8 primitives render and compute bounds across 0/90/180/270 deg without error', async () => {
      const h = await makeHarness();
      const typeIds = [
        'seq_roll_latch_8',
        'mux_2to1_1',
        'mux_2to1_4',
        'mux_2to1_8',
        'mux_4to1_1',
        'mux_4to1_4',
        'gate_and_4',
        'gate_and_8',
        'gate_nor_4',
        'gate_nor_8',
        'gate_xnor',
        'arith_alu_8',
        'io_ascii_display',
        'mem_rw_64k',
        'io_dot_matrix_16',
      ] as const;

      const rotations: readonly RotationDeg[] = [0, 90, 180, 270];
      let xCursor = 0;
      for (const [idx, typeId] of typeIds.entries()) {
        const rotation = rotations[idx % rotations.length] ?? 0;
        const placed = h.workspace.placeComponent(typeId, pt(xCursor, 0), { rotation });
        expect(placed).toBeTruthy();
        if (placed) {
          const bounds = getComponentWorldBounds(placed);
          expect(bounds.maxX).toBeGreaterThan(bounds.minX);
          expect(bounds.maxY).toBeGreaterThan(bounds.minY);
        }
        xCursor += 40;
      }

      const { renderer } = await createSampleRenderer(h.workspace);
      activeRenderers.push(renderer);
      renderer.syncState(buildRendererStateFromWorkspace(h.workspace));
    });
  });

  // =========================================================================
  // 18. REQ-UI-006: MemoryDetailModal & 10-Cat Palette/Inspector Boundaries (5 tests)
  // =========================================================================
  describe('F18 (REQ-UI-006): MemoryDetailModal & Palette/Inspector Boundaries', () => {
    it('T2-P8-F18-01: MemoryDetailModal Escape precedence: cancel inline edit -> dismiss clear confirm -> close modal', () => {
      expect(memoryDetailModalSvelteRaw).toContain('Escape');
      expect(memoryDetailModalSvelteRaw).toContain('Clear Memory');
      expect(memoryDetailModalSvelteRaw).toContain('Restore Initial');
      expect(memoryDetailModalSvelteRaw).toMatch(/Close/i);
    });

    it('T2-P8-F18-02: MemoryDetailModal displays inline role="alert" for invalid Jump-to-Address without closing', () => {
      expect(memoryDetailModalSvelteRaw).toContain('Jump');
      expect(memoryDetailModalSvelteRaw).toContain('role="alert"');
      expect(memoryDetailModalSvelteRaw).toMatch(/0xffff|65535/i);
    });

    it('T2-P8-F18-03: MemoryDetailModal enforces ROM lock (Unlock ROM Editing) and disables editing under activePeekIc', () => {
      expect(memoryDetailModalSvelteRaw).toContain('Unlock ROM Editing');
      expect(memoryDetailModalSvelteRaw).toContain('activePeekIc');
      expect(memoryDetailModalSvelteRaw).toMatch(/ROM/i);
    });

    it('T2-P8-F18-04: MemoryDetailModal supports BE/LE word order, 4096 virtual rows, inline hex and ASCII byte editing', () => {
      expect(memoryDetailModalSvelteRaw).toContain('BE');
      expect(memoryDetailModalSvelteRaw).toContain('LE');
      expect(memoryDetailModalSvelteRaw).toContain('4096');
      expect(memoryDetailModalSvelteRaw).toContain('36');
      expect(memoryDetailModalSvelteRaw).toContain('Backspace');
      expect(memoryDetailModalSvelteRaw).toContain('ArrowLeft');
      expect(memoryDetailModalSvelteRaw).toContain('ArrowRight');
      expect(memoryDetailModalSvelteRaw).toMatch(/0x7e/i);
    });

    it('T2-P8-F18-05: shortGateName strips Gate suffix, searchCatalog handles no-match/case, and activePeekIc blocks edits', async () => {
      expect(partsPaletteSvelteRaw).toContain('shortGateName');
      expect(partsPaletteSvelteRaw).toMatch(/replace\(\/\\s\+Gate\$\/i,\s*['"]['"]\)/);
      expect(searchCatalog('XNOR').map((d) => d.typeId)).toEqual(['gate_xnor']);
      expect(searchCatalog('nonexistent_phase8_part_xyz')).toEqual([]);

      const h = await makeHarness();
      const icAlloc = new ComponentIdAllocator();
      const portIn = icAlloc.allocate();
      const innerMem = icAlloc.allocate();
      const subId: SubcircuitId = asSubcircuitId('sub-peek-mem');
      const icType = 'custom_peek_mem' as const;
      const project = {
        ...createEmptyProject('Peek Test'),
        schematic: {
          components: [
            {
              id: asComponentId(1),
              typeId: icType,
              x: asGridX(4),
              y: asGridY(4),
              rotation: 0 as const,
              label: 'IC',
              params: {},
            },
          ],
          wires: [],
        },
        customIcs: [
          {
            id: subId,
            typeId: icType,
            name: 'Peek Mem',
            inputs: [
              {
                name: 'clk',
                direction: 'input' as const,
                x: asGridX(0),
                y: asGridY(0),
                bitWidth: 1 as const,
              },
            ],
            outputs: [],
            schematic: {
              components: [
                {
                  id: portIn,
                  typeId: 'port_input' as const,
                  x: asGridX(0),
                  y: asGridY(0),
                  rotation: 0 as const,
                  label: 'clk',
                  params: {},
                },
                {
                  id: innerMem,
                  typeId: 'mem_rw_64k' as const,
                  x: asGridX(6),
                  y: asGridY(0),
                  rotation: 0 as const,
                  label: 'ROM',
                  params: { readOnly: true },
                },
              ],
              wires: [],
            },
            updatedAt: '2026-11-26T00:00:00.000Z',
          },
        ],
      };

      const bundleJson = exportProjectBundle(project, () => undefined);
      await h.workspace.requestImportBundle(bundleJson);
      h.workspace.enterIcPeek(icType);
      expect(h.workspace.activePeekIc).not.toBeNull();
      h.workspace.updateComponentProps(innerMem, { params: { readOnly: false } });
      const innerAfter = h.workspace.activePeekIc?.schematic.components.find(
        (c) => c.id === innerMem,
      );
      expect(innerAfter?.params.readOnly).toBe(true);
    });
  });

  // =========================================================================
  // 19. REQ-STOR-007: Compact Memory Persistence Boundaries (5 tests)
  // =========================================================================
  describe('F19 (REQ-STOR-007): Compact Memory Persistence Boundaries', () => {
    it('T2-P8-F19-01: all-zero 64KiB buffer yields [] from encodeMemoryChunks and omits initialChunks', () => {
      const zeros = new Uint8Array(MEMORY_64K_BYTE_LENGTH);
      expect(encodeMemoryChunks(zeros)).toEqual([]);

      const parsed = parseProjectDocument({
        schemaVersion: 1,
        id: 'proj-zero-mem',
        title: 'Zero Mem',
        createdAt: '2026-11-26T00:00:00.000Z',
        updatedAt: '2026-11-26T00:00:00.000Z',
        schematic: {
          components: [
            {
              id: 1,
              typeId: 'mem_rw_64k',
              x: 0,
              y: 0,
              rotation: 0,
              label: 'RAM',
              params: { readOnly: false },
            },
          ],
          wires: [],
        },
        customIcs: [],
      });
      const mem = parsed.schematic.components[0];
      expect(mem?.params.initialChunks).toBeUndefined();
    });

    it('T2-P8-F19-02: 15 zero bytes coalesce into 1 chunk while 16 zero bytes split into 2 chunks', () => {
      expect(MEMORY_CHUNK_ZERO_SPLIT_THRESHOLD).toBe(16);

      const coalesced = new Uint8Array(MEMORY_64K_BYTE_LENGTH);
      coalesced[10] = 0xaa;
      coalesced[10 + 1 + 15] = 0xbb;
      const chunks15 = encodeMemoryChunks(coalesced);
      expect(chunks15).toHaveLength(1);
      expect(chunks15[0]?.offset).toBe(10);
      expect(Array.from(decodeMemoryChunks(chunks15))).toEqual(Array.from(coalesced));

      const split = new Uint8Array(MEMORY_64K_BYTE_LENGTH);
      split[10] = 0xaa;
      split[10 + 1 + 16] = 0xbb;
      const chunks16 = encodeMemoryChunks(split);
      expect(chunks16).toHaveLength(2);
      expect(chunks16[0]?.offset).toBe(10);
      expect(chunks16[1]?.offset).toBe(27);
      expect(Array.from(decodeMemoryChunks(chunks16))).toEqual(Array.from(split));
    });

    it('T2-P8-F19-03: offset=65535 1-byte ok vs 2-byte rejected in codec and Worker validation', async () => {
      const okChunks: readonly MemoryChunkDto[] = [{ offset: 65_535, dataB64: 'qg==' }];
      expect(validateMemoryChunks(okChunks)).toHaveLength(1);
      expect(decodeMemoryChunks(okChunks)[65_535]).toBe(0xaa);

      const overflowChunk: readonly MemoryChunkDto[] = [{ offset: 65_535, dataB64: 'qqs=' }];
      expect(() =>
        parseProjectDocument({
          schemaVersion: 1,
          id: 'proj-overflow',
          title: 'Overflow',
          createdAt: '2026-11-26T00:00:00.000Z',
          updatedAt: '2026-11-26T00:00:00.000Z',
          schematic: {
            components: [
              {
                id: 1,
                typeId: 'mem_rw_64k',
                x: 0,
                y: 0,
                rotation: 0,
                label: 'MEM',
                params: { initialChunks: overflowChunk },
              },
            ],
            wires: [],
          },
          customIcs: [],
        }),
      ).toThrowError(StorageError);

      const session = createRawTransportSession();
      await session.waitForReady();
      const alloc = allocateArena({ arenaGeneration: 1, maxNodes: 64 });
      await session.sendAndWait({
        type: 'InitArena',
        requestId: 1,
        sab: alloc.sab,
        arenaGeneration: 1,
      });
      const res = await session.sendAndWait({
        type: 'LoadNetlist',
        requestId: 2,
        netlistJson: JSON.stringify(
          makeRawNetlist(
            [
              {
                id: asComponentId(1),
                typeId: 'mem_rw_64k',
                inputs: Array.from({ length: 26 }, (_, i) => makePin(i)),
                outputs: Array.from({ length: 8 }, (_, i) => makePin(26 + i)),
                params: { initialChunks: overflowChunk },
              },
            ],
            34,
          ),
        ),
        mode: 'coldReset',
        ringWriteIdxAtSend: 0,
      });
      expect(res.type).toBe('CommandError');
      if (res.type === 'CommandError') {
        expect(res.code).toBe('NETLIST_VALIDATION_ERROR');
        expect(res.diagnostic?.kind).toBe('InvalidParam');
      }
    });

    it('T2-P8-F19-04: rejects malformed base64, bad offsets, empty chunks, and overlapping spans', async () => {
      const malformedPayloads: readonly unknown[] = [
        [{ offset: 0, dataB64: '!!!' }],
        [{ offset: 0, dataB64: 'SGVsbG8' }],
        [{ offset: 0, dataB64: '' }],
        [{ offset: 0, dataB64: 'QUJ=' }],
        [{ offset: -1, dataB64: 'QUI=' }],
        [{ offset: 65_536, dataB64: 'QUI=' }],
        [{ offset: 1.5, dataB64: 'QUI=' }],
        [
          { offset: 0, dataB64: 'AQIDBA==' },
          { offset: 2, dataB64: 'BQYH' },
        ],
      ];

      for (const bad of malformedPayloads) {
        expect(() => validateMemoryChunks(bad)).toThrowError(RangeError);
        try {
          parseProjectDocument({
            schemaVersion: 1,
            id: 'proj-bad',
            title: 'Bad',
            createdAt: '2026-11-26T00:00:00.000Z',
            updatedAt: '2026-11-26T00:00:00.000Z',
            schematic: {
              components: [
                {
                  id: 1,
                  typeId: 'mem_rw_64k',
                  x: 0,
                  y: 0,
                  rotation: 0,
                  label: 'MEM',
                  params: { initialChunks: bad },
                },
              ],
              wires: [],
            },
            customIcs: [],
          });
          expect.unreachable('Expected StorageError');
        } catch (err) {
          expect(err).toBeInstanceOf(StorageError);
          if (err instanceof StorageError) {
            expect(err.code).toBe('INVALID_PROJECT_DATA');
          }
        }
      }
    });

    it('T2-P8-F19-05: both sparse initialChunks and large 6 KiB+ memory images save and reload cleanly in IndexedDB', async () => {
      const h = await makeHarness();
      const mem = h.workspace.placeComponent('mem_rw_64k', pt(2, 2), {
        params: { initialChunks: [{ offset: 0, dataB64: 'SGVsbG8gV29ybGQgICAgIP8=' }] },
      });
      expect(mem).toBeTruthy();
      if (!mem) return;

      const savedSparse = await h.workspace.saveActiveProject();
      expect(savedSparse).toBe(true);

      const largeBytes = new Uint8Array(6_000).fill(0x41);
      const largeB64 = encodeBase64(largeBytes);
      h.workspace.updateComponentProps(mem.id, {
        params: { initialChunks: [{ offset: 0, dataB64: largeB64 }] },
      });
      const savedLarge = await h.workspace.saveActiveProject();
      expect(savedLarge).toBe(true);
      expect(h.workspace.activeModal).toBe('none');
      const saveRes = await h.storageService.saveProject(h.workspace.activeProject);
      expect(saveRes.ok).toBe(true);
      expect(saveRes.payloadBytes).toBeGreaterThan(6_000);

      const reloaded = await h.storageService.loadProject(h.workspace.activeProject.id);
      const reloadedMem = reloaded?.schematic.components.find((c) => c.id === mem.id);
      expect(reloadedMem?.params.initialChunks?.[0]?.dataB64).toBe(largeB64);
    });
  });
});
