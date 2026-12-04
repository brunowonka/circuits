import { Container } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ComponentId,
  type GridX,
  type GridY,
  type LogicLevel,
  type MemoryChunkDto,
  type PlacedComponent,
  asGridX,
  asGridY,
  compileSchematic,
  createCustomIcRegistry,
  getComponentPinWorldPositions,
} from '../core';
import {
  type PixiSchematicRenderer,
  RENDERER_LED_COLORS,
  SchematicScene,
  createRendererAssets,
  destroyRendererAssets,
} from '../renderer';
import pixiSchematicRendererRaw from '../renderer/PixiSchematicRenderer.ts?raw';
import schematicSceneRaw from '../renderer/SchematicScene.ts?raw';
import { exportProjectBundle, importProjectBundle } from '../storage';
import pixiCanvasSvelteRaw from '../ui/components/PixiCanvas.svelte?raw';
import propertyInspectorSvelteRaw from '../ui/components/PropertyInspector.svelte?raw';
import memoryDetailModalRaw from '../ui/modals/MemoryDetailModal.svelte?raw';
import {
  type MainToWorkerMessage,
  MockSimBackend,
  type SimBackend,
  U32_ACTIVE_VRAM_COUNT,
  U32_VRAM_DIR_OFFSET,
  U32_VRAM_POOL_BYTE_LENGTH,
  type WorkerToMainMessage,
  createDefaultSimBackend,
} from '../worker';
import {
  type E2EWorkspaceHarness,
  assertAllWiresOrthogonal,
  assertComponentPinSignals,
  createE2EWorkspaceHarness,
  runWorkerTicksAndPoll,
} from './harness';
import type { InMemoryWorkerTransport } from './mocks';
import {
  buildRendererStateFromWorkspace,
  collectDisplayTexts,
  createSampleRenderer,
  readLedLevel,
  readScopeByte,
} from './sampleFixtures';

interface SabVramSlot {
  readonly slot: number;
  readonly componentId: number;
  readonly byteOffset: number;
  readonly byteLength: number;
  readonly width: number;
  readonly height: number;
  readonly pixelFormat: number;
  readonly strideBytes: number;
  readonly dirtyGeneration: number;
  readonly reserved: number;
  readonly bytes: Uint8Array;
}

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

let nextRpcRequestId = 0x7100_0001;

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
  laneX?: number,
): void {
  const fromPin = getComponentPinWorldPositions(fromComp, h.workspace.customIcRegistry).find(
    (p) => p.name === fromPinName,
  );
  const toPin = getComponentPinWorldPositions(toComp, h.workspace.customIcRegistry).find(
    (p) => p.name === toPinName,
  );
  if (fromPin === undefined || toPin === undefined) {
    throw new Error(`Missing pin ${fromPinName} or ${toPinName} while wiring schematic.`);
  }
  if (fromPin.x === toPin.x || fromPin.y === toPin.y) {
    h.workspace.commitWireRoute([
      { x: fromPin.x, y: fromPin.y },
      { x: toPin.x, y: toPin.y },
    ]);
  } else {
    const viaX = asGridX(laneX ?? toPin.x);
    if (viaX === toPin.x) {
      h.workspace.commitWireRoute([
        { x: fromPin.x, y: fromPin.y },
        { x: toPin.x, y: fromPin.y },
        { x: toPin.x, y: toPin.y },
      ]);
    } else {
      h.workspace.commitWireRoute([
        { x: fromPin.x, y: fromPin.y },
        { x: viaX, y: fromPin.y },
        { x: viaX, y: toPin.y },
        { x: toPin.x, y: toPin.y },
      ]);
    }
  }
}

function wirePinBus(
  h: E2EWorkspaceHarness,
  fromComp: PlacedComponent,
  fromPrefix: string,
  toComp: PlacedComponent,
  toPrefix: string,
  count: number,
  laneBaseX: number,
): void {
  const firstFrom = getComponentPinWorldPositions(fromComp, h.workspace.customIcRegistry).find(
    (p) => p.name === `${fromPrefix}0`,
  );
  const firstTo = getComponentPinWorldPositions(toComp, h.workspace.customIcRegistry).find(
    (p) => p.name === `${toPrefix}0`,
  );
  if (firstFrom === undefined || firstTo === undefined) {
    throw new Error(`Missing bus start pin ${fromPrefix}0 or ${toPrefix}0.`);
  }
  const descending = firstTo.y > firstFrom.y;
  for (let i = 0; i < count; i++) {
    const laneX = descending ? laneBaseX + (count - 1 - i) : laneBaseX + i;
    wirePinToPin(h, fromComp, `${fromPrefix}${i}`, toComp, `${toPrefix}${i}`, laneX);
  }
}

function readPinByte(
  h: E2EWorkspaceHarness,
  componentId: ComponentId,
  prefix: string,
  count = 8,
): number {
  const states = h.workspace.getComponentPinStates(componentId);
  let value = 0;
  for (let i = 0; i < count; i++) {
    if (states[`${prefix}${i}`] === 1) {
      value |= 1 << i;
    }
  }
  return value;
}

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function encodeBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.byteLength; i += 3) {
    const b0 = bytes[i] ?? 0;
    const has1 = i + 1 < bytes.byteLength;
    const has2 = i + 2 < bytes.byteLength;
    const b1 = has1 ? (bytes[i + 1] ?? 0) : 0;
    const b2 = has2 ? (bytes[i + 2] ?? 0) : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    parts.push(
      (B64_ALPHABET[(triplet >>> 18) & 0x3f] ?? '') +
        (B64_ALPHABET[(triplet >>> 12) & 0x3f] ?? '') +
        (has1 ? (B64_ALPHABET[(triplet >>> 6) & 0x3f] ?? '') : '=') +
        (has2 ? (B64_ALPHABET[triplet & 0x3f] ?? '') : '='),
    );
  }
  return parts.join('');
}

function makeChunk(offset: number, bytes: Uint8Array): MemoryChunkDto {
  return {
    offset,
    dataB64: encodeBase64(bytes),
  };
}

function asciiBytes(text: string, trailingByte?: number): Uint8Array {
  const out = new Uint8Array(text.length + (trailingByte !== undefined ? 1 : 0));
  for (let i = 0; i < text.length; i++) {
    out[i] = text.charCodeAt(i) & 0xff;
  }
  if (trailingByte !== undefined) {
    out[text.length] = trailingByte & 0xff;
  }
  return out;
}

function readSabVramSlots(sab: SharedArrayBuffer): SabVramSlot[] {
  const u32 = new Uint32Array(sab);
  const u16 = new Uint16Array(sab);
  const u64 = new BigUint64Array(sab);
  const u8 = new Uint8Array(sab);
  const activeCount = Atomics.load(u32, U32_ACTIVE_VRAM_COUNT);
  const vramDirOffset = u32[U32_VRAM_DIR_OFFSET] ?? 0;
  const slots: SabVramSlot[] = [];
  for (let i = 0; i < activeCount; i++) {
    const entryBase = vramDirOffset + i * 32;
    const componentId = Number(u64[entryBase >>> 3] ?? 0n);
    const byteOffset = u32[(entryBase + 0x08) >>> 2] ?? 0;
    const byteLength = u32[(entryBase + 0x0c) >>> 2] ?? 0;
    const width = u16[(entryBase + 0x10) >>> 1] ?? 0;
    const height = u16[(entryBase + 0x12) >>> 1] ?? 0;
    const pixelFormat = u16[(entryBase + 0x14) >>> 1] ?? 0;
    const strideBytes = u16[(entryBase + 0x16) >>> 1] ?? 0;
    const dirtyGeneration = Atomics.load(u32, (entryBase + 0x18) >>> 2);
    const reserved = u32[(entryBase + 0x1c) >>> 2] ?? 0;
    slots.push({
      slot: i,
      componentId,
      byteOffset,
      byteLength,
      width,
      height,
      pixelFormat,
      strideBytes,
      dirtyGeneration,
      reserved,
      bytes: u8.slice(byteOffset, byteOffset + byteLength),
    });
  }
  return slots;
}

function decodeAsciiBytes(bytes: Uint8Array): string {
  return String.fromCharCode(...bytes);
}

async function sendMemoryRpc(
  transport: InMemoryWorkerTransport,
  buildMsg: (requestId: number) => ReadMemoryRpc | WriteMemoryRpc,
): Promise<ExtendedWorkerToMainMessage> {
  const requestId = nextRpcRequestId++;
  const msg = buildMsg(requestId);
  return await new Promise<ExtendedWorkerToMainMessage>((resolve) => {
    const onMessage = (ev: { readonly data?: unknown }): void => {
      if (typeof ev.data !== 'object' || ev.data === null) return;
      const data = ev.data as ExtendedWorkerToMainMessage;
      if (
        (data.type === 'MemoryData' ||
          data.type === 'CommandAck' ||
          data.type === 'CommandError') &&
        data.requestId === requestId
      ) {
        transport.removeEventListener('message', onMessage);
        resolve(data);
      }
    };
    transport.addEventListener('message', onMessage);
    (transport as unknown as { postMessage(m: ExtendedMainToWorkerMessage): void }).postMessage(
      msg,
    );
  });
}

async function pulseSwitchClock(h: E2EWorkspaceHarness, clkSw: PlacedComponent): Promise<void> {
  h.workspace.toggleSwitch(clkSw.id); // 0 -> 1
  await runWorkerTicksAndPoll(h, 2);
  h.workspace.toggleSwitch(clkSw.id); // 1 -> 0
  await runWorkerTicksAndPoll(h, 2);
}

function setThreeBitOpcodeSwitches(
  h: E2EWorkspaceHarness,
  opSwitches: readonly [PlacedComponent, PlacedComponent, PlacedComponent],
  op: number,
): void {
  for (let bit = 0; bit < 3; bit++) {
    const sw = opSwitches[bit];
    if (sw === undefined) continue;
    const target: LogicLevel = ((op >> bit) & 1) === 1 ? 1 : 0;
    const current = h.workspace.getComponentPinStates(sw.id).out ?? 0;
    if (current !== target) {
      h.workspace.toggleSwitch(sw.id);
    }
  }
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

describe('Phase 8 Tier 3: Cross-Feature Pairwise Combinations (19 Tests)', () => {
  it('T3-P8-01: seq_counter_8 + mem_rw_64k — combinatorial ROM read (no !clock) & ROM write protection', async () => {
    const h = await makeHarness();
    const clk = h.workspace.placeComponent('io_clock', pt(0, 12), {
      params: { halfPeriodTicks: 5 },
    });
    const ctr = h.workspace.placeComponent('seq_counter_8', pt(8, 2));
    const rwSw = h.workspace.placeComponent('io_switch', pt(16, 26), {
      params: { defaultState: 0 },
    });
    const mem = h.workspace.placeComponent('mem_rw_64k', pt(26, 0), {
      params: {
        readOnly: true,
        initialChunks: [makeChunk(0, new Uint8Array([0x41, 0x42, 0x43, 0x44, 0x45]))],
      },
    });
    const din = h.workspace.placeComponent('io_input_8', pt(8, 17), {
      params: { value: 0x99 },
    });
    const scope = h.workspace.placeComponent('io_scope_8', pt(40, 9));
    expect(clk && ctr && rwSw && mem && din && scope).toBeTruthy();
    if (!clk || !ctr || !rwSw || !mem || !din || !scope) return;

    wirePinToPin(h, clk, 'out', ctr, 'clk', 6);
    wirePinToPin(h, clk, 'out', mem, 'clk', 23);
    wirePinToPin(h, rwSw, 'out', mem, 'rw', 24);
    wirePinBus(h, ctr, 'q', mem, 'a', 8, 14);
    wirePinBus(h, din, 'out', mem, 'din', 8, 14);
    wirePinBus(h, mem, 'dout', scope, 'in', 8, 36);

    expect(h.workspace.compileDiagnostics).toEqual([]);
    assertAllWiresOrthogonal(h.workspace.activeProject.schematic.wires);

    // T=1: combinatorial read mem[0x0000] = 0x41 -> T=2 scope = 0x41
    await runWorkerTicksAndPoll(h, 2);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0x41);

    // T=5: clk rises -> ctr=1 (T=6) -> mem reads 0x42 (T=7) -> scope = 0x42 (T=8..12)
    await runWorkerTicksAndPoll(h, 10);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0x42);

    await runWorkerTicksAndPoll(h, 10);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0x43);

    // Enable rw=1 on ROM -> rising clk at T=25 must ignore write to addr 2; ctr advances to addr 3 -> 0x44
    h.workspace.toggleSwitch(rwSw.id);
    await runWorkerTicksAndPoll(h, 10);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0x44);

    // Return rw=0, step to addr 4 -> reads 0x45, then reset and confirm addr 2 is still 0x43 and addr 3 is 0x44
    h.workspace.toggleSwitch(rwSw.id);
    await runWorkerTicksAndPoll(h, 10);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0x45);

    await h.workspace.reset();
    await runWorkerTicksAndPoll(h, 22); // addr 0(T=2), 1(T=8), 2(T=18)
    expect(readScopeByte(h.workspace, scope.id)).toBe(0x43);
    await runWorkerTicksAndPoll(h, 10); // addr 3(T=28)
    expect(readScopeByte(h.workspace, scope.id)).toBe(0x44);
  });

  it('T3-P8-02: mem_rw_64k + io_ascii_display — stored bytes scroll, 0x00 no-op, non-printable -> ?, 0xFF clears', async () => {
    const h = await makeHarness();
    const clk = h.workspace.placeComponent('io_clock', pt(0, 34), {
      params: { halfPeriodTicks: 5 },
    });
    const invClk = h.workspace.placeComponent('gate_not', pt(8, 31));
    const ctr = h.workspace.placeComponent('seq_counter_8', pt(8, 2));
    const mem = h.workspace.placeComponent('mem_rw_64k', pt(24, 0), {
      params: {
        readOnly: true,
        // Bytes: 'O', 'K', 0x00 (no-op), 0x01 ('?'), '!', 0xFF (clear), 'A'
        initialChunks: [makeChunk(0, new Uint8Array([0x4f, 0x4b, 0x00, 0x01, 0x21, 0xff, 0x41]))],
      },
    });
    const ascii = h.workspace.placeComponent('io_ascii_display', pt(40, 9));
    expect(clk && invClk && ctr && mem && ascii).toBeTruthy();
    if (!clk || !invClk || !ctr || !mem || !ascii) return;

    wirePinToPin(h, clk, 'out', ctr, 'clk', 6);
    wirePinToPin(h, clk, 'out', ascii, 'clk', 38);
    wirePinToPin(h, clk, 'out', invClk, 'in', 5);
    wirePinToPin(h, invClk, 'out', mem, 'clk', 22);
    wirePinBus(h, ctr, 'q', mem, 'a', 8, 13);
    wirePinBus(h, mem, 'dout', ascii, 'd', 8, 33);
    expect(h.workspace.compileDiagnostics).toEqual([]);

    // 5 rising edges of clk (T = 5, 15, 25, 35, 45) + settle -> reads 'O', 'K', 0x00(no-op), 0x01('?'), '!'
    await runWorkerTicksAndPoll(h, 46);
    const sab = h.getActiveSab();
    expect(sab).not.toBeNull();
    if (sab === null) return;
    const slotsBeforeClear = readSabVramSlots(sab);
    expect(slotsBeforeClear).toHaveLength(1);
    const textBeforeClear = decodeAsciiBytes(slotsBeforeClear[0]?.bytes ?? new Uint8Array());
    expect(textBeforeClear).toBe(`${' '.repeat(21)}OK?!`);

    // Next rising edge at T=55 clocks 0xFF -> clears all 25 chars to spaces
    await runWorkerTicksAndPoll(h, 10);
    const slotsAfterClear = readSabVramSlots(sab);
    expect(decodeAsciiBytes(slotsAfterClear[0]?.bytes ?? new Uint8Array())).toBe(' '.repeat(25));

    // Next rising edge at T=65 clocks 'A'
    await runWorkerTicksAndPoll(h, 10);
    const slotsAfterA = readSabVramSlots(sab);
    expect(decodeAsciiBytes(slotsAfterA[0]?.bytes ?? new Uint8Array())).toBe(`${' '.repeat(24)}A`);
  });

  it('T3-P8-03: arith_alu_8 + mux_2to1_8 — ALU output vs bypass operand selection & live op switching', async () => {
    const h = await makeHarness();
    const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x15 } });
    const inB = h.workspace.placeComponent('io_input_8', pt(0, 23), { params: { value: 0x27 } });
    const op0 = h.workspace.placeComponent('io_switch', pt(0, 34), {
      params: { defaultState: 0 },
    });
    const selSw = h.workspace.placeComponent('io_switch', pt(28, 34), {
      params: { defaultState: 0 },
    });
    const alu = h.workspace.placeComponent('arith_alu_8', pt(18, 0));
    const mux = h.workspace.placeComponent('mux_2to1_8', pt(36, 4));
    const scope = h.workspace.placeComponent('io_scope_8', pt(48, 9));
    expect(inA && inB && op0 && selSw && alu && mux && scope).toBeTruthy();
    if (!inA || !inB || !op0 || !selSw || !alu || !mux || !scope) return;

    wirePinBus(h, inA, 'out', alu, 'a', 8, 6);
    wirePinBus(h, inB, 'out', alu, 'b', 8, 7);
    wirePinToPin(h, op0, 'out', alu, 'op0', 16);
    wirePinBus(h, alu, 'out', mux, 'a', 8, 25);
    wirePinBus(h, inB, 'out', mux, 'b', 8, 26);
    wirePinToPin(h, selSw, 'out', mux, 'sel', 34);
    wirePinBus(h, mux, 'out', scope, 'in', 8, 44);
    expect(h.workspace.compileDiagnostics).toEqual([]);

    // ADD: 0x15 + 0x27 = 0x3C, sel=0 -> 0x3C
    await runWorkerTicksAndPoll(h, 3);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0x3c);

    // sel=1 bypasses ALU and selects B = 0x27
    h.workspace.toggleSwitch(selSw.id);
    await runWorkerTicksAndPoll(h, 2);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0x27);

    // Return sel=0 and switch op0=1 (SUB): 0x15 - 0x27 = 0xEE, carry=1, neg=1
    h.workspace.toggleSwitch(selSw.id);
    h.workspace.toggleSwitch(op0.id);
    await runWorkerTicksAndPoll(h, 3);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0xee);
    assertComponentPinSignals(h.workspace, alu.id, { zero: 0, carry: 1, neg: 1, ovf: 0 });
  });

  it('T3-P8-04: arith_alu_8 + seq_roll_latch_8 — latch ALU result and roll left/right with carry', async () => {
    const h = await makeHarness();
    const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x55 } });
    const inB = h.workspace.placeComponent('io_input_8', pt(0, 10), { params: { value: 0x2a } });
    const alu = h.workspace.placeComponent('arith_alu_8', pt(16, 0));
    const loadSw = h.workspace.placeComponent('io_switch', pt(16, 23), {
      params: { defaultState: 1 },
    });
    const dirSw = h.workspace.placeComponent('io_switch', pt(16, 26), {
      params: { defaultState: 0 },
    });
    const cinSw = h.workspace.placeComponent('io_switch', pt(16, 29), {
      params: { defaultState: 1 },
    });
    const thruSw = h.workspace.placeComponent('io_switch', pt(16, 32), {
      params: { defaultState: 0 },
    });
    const clkSw = h.workspace.placeComponent('io_switch', pt(16, 35), {
      params: { defaultState: 0 },
    });
    const latch = h.workspace.placeComponent('seq_roll_latch_8', pt(34, 4));
    const scope = h.workspace.placeComponent('io_scope_8', pt(46, 4));
    expect(
      inA && inB && alu && loadSw && dirSw && cinSw && thruSw && clkSw && latch && scope,
    ).toBeTruthy();
    if (
      !inA ||
      !inB ||
      !alu ||
      !loadSw ||
      !dirSw ||
      !cinSw ||
      !thruSw ||
      !clkSw ||
      !latch ||
      !scope
    )
      return;

    wirePinBus(h, inA, 'out', alu, 'a', 8, 6);
    wirePinBus(h, inB, 'out', alu, 'b', 8, 7);
    wirePinBus(h, alu, 'out', latch, 'd', 8, 25);
    wirePinToPin(h, loadSw, 'out', latch, 'load', 28);
    wirePinToPin(h, dirSw, 'out', latch, 'dir', 29);
    wirePinToPin(h, cinSw, 'out', latch, 'cin', 30);
    wirePinToPin(h, thruSw, 'out', latch, 'thru_c', 31);
    wirePinToPin(h, clkSw, 'out', latch, 'clk', 32);
    wirePinBus(h, latch, 'q', scope, 'in', 8, 42);
    expect(h.workspace.compileDiagnostics).toEqual([]);

    // Settle ALU ADD: 0x55 + 0x2A = 0x7F
    await runWorkerTicksAndPoll(h, 2);
    // Load 0x7F into rolling latch
    await pulseSwitchClock(h, clkSw);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0x7f);
    assertComponentPinSignals(h.workspace, latch.id, { cout: 0 });

    // Roll Left circular (load=0, dir=0, thru_c=0): 0x7F -> 0xFE, cout=0 -> 0xFC, cout=1
    h.workspace.toggleSwitch(loadSw.id);
    await pulseSwitchClock(h, clkSw);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0xfe);
    assertComponentPinSignals(h.workspace, latch.id, { cout: 0 });

    await pulseSwitchClock(h, clkSw);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0xfd); // circular bit7=1 -> bit0=1
    assertComponentPinSignals(h.workspace, latch.id, { cout: 1 });

    // Roll Right thru carry (dir=1, thru_c=1, cin=1): 0xFD -> (1 << 7) | (0xFD >> 1) = 0xFE, cout=1
    h.workspace.toggleSwitch(dirSw.id);
    h.workspace.toggleSwitch(thruSw.id);
    await pulseSwitchClock(h, clkSw);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0xfe);
    assertComponentPinSignals(h.workspace, latch.id, { cout: 1 });
  });

  it('T3-P8-05: seq_roll_latch_8 (cout) + arith_alu_8 / mux_2to1_1 — carry chaining & selection', async () => {
    const h = await makeHarness();
    const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x80 } });
    const inB = h.workspace.placeComponent('io_input_8', pt(0, 12), { params: { value: 0x90 } });
    const loadSw = h.workspace.placeComponent('io_switch', pt(0, 40), {
      params: { defaultState: 1 },
    });
    const thruSw = h.workspace.placeComponent('io_switch', pt(0, 43), {
      params: { defaultState: 1 },
    });
    const clkSw = h.workspace.placeComponent('io_switch', pt(0, 46), {
      params: { defaultState: 0 },
    });
    const selMuxSw = h.workspace.placeComponent('io_switch', pt(38, 43), {
      params: { defaultState: 0 },
    });
    const latchA = h.workspace.placeComponent('seq_roll_latch_8', pt(26, 0));
    const latchB = h.workspace.placeComponent('seq_roll_latch_8', pt(38, 0));
    const alu = h.workspace.placeComponent('arith_alu_8', pt(26, 20));
    const carryMux = h.workspace.placeComponent('mux_2to1_1', pt(46, 20));
    const carryLed = h.workspace.placeComponent('io_led', pt(52, 21));
    expect(
      inA &&
        inB &&
        loadSw &&
        thruSw &&
        clkSw &&
        selMuxSw &&
        latchA &&
        latchB &&
        alu &&
        carryMux &&
        carryLed,
    ).toBeTruthy();
    if (
      !inA ||
      !inB ||
      !loadSw ||
      !thruSw ||
      !clkSw ||
      !selMuxSw ||
      !latchA ||
      !latchB ||
      !alu ||
      !carryMux ||
      !carryLed
    )
      return;

    wirePinBus(h, inA, 'out', latchA, 'd', 8, 6);
    wirePinToPin(h, loadSw, 'out', latchA, 'load', 22);
    wirePinToPin(h, thruSw, 'out', latchA, 'thru_c', 23);
    wirePinToPin(h, clkSw, 'out', latchA, 'clk', 24);

    // Chain latchA.cout -> latchB.cin
    wirePinToPin(h, latchA, 'cout', latchB, 'cin', 33);
    wirePinToPin(h, thruSw, 'out', latchB, 'thru_c', 34);
    wirePinToPin(h, clkSw, 'out', latchB, 'clk', 35);

    // ALU computes 0x80 + 0x90 = 0x10 with carry = 1
    wirePinBus(h, inA, 'out', alu, 'a', 8, 6);
    wirePinBus(h, inB, 'out', alu, 'b', 8, 14);

    // mux_2to1_1 chooses between alu.carry (a) and latchA.cout (b)
    wirePinToPin(h, alu, 'carry', carryMux, 'a', 42);
    wirePinToPin(h, latchA, 'cout', carryMux, 'b', 36);
    wirePinToPin(h, selMuxSw, 'out', carryMux, 'sel', 44);
    wirePinToPin(h, carryMux, 'out', carryLed, 'in', 50);
    expect(h.workspace.compileDiagnostics).toEqual([]);

    // Load latchA = 0x80, latchB = 0x00; ALU carry = 1
    await pulseSwitchClock(h, clkSw);
    expect(readPinByte(h, latchA.id, 'q')).toBe(0x80);
    expect(readLedLevel(h.workspace, carryLed.id)).toBe(1); // sel=0 -> alu.carry=1

    // Switch carryMux sel=1 -> latchA.cout (0 after load)
    h.workspace.toggleSwitch(selMuxSw.id);
    await runWorkerTicksAndPoll(h, 2);
    expect(readLedLevel(h.workspace, carryLed.id)).toBe(0);

    // Roll left 1 cycle: latchA 0x80 -> 0x00, cout=1 -> carryLed=1!
    h.workspace.toggleSwitch(loadSw.id); // load=0
    await pulseSwitchClock(h, clkSw);
    expect(readPinByte(h, latchA.id, 'q')).toBe(0x00);
    expect(readLedLevel(h.workspace, carryLed.id)).toBe(1);

    // Roll left 2nd cycle: latchB captures previous latchA.cout (=1) into bit 0 -> latchB.q = 0x01!
    await pulseSwitchClock(h, clkSw);
    expect(readPinByte(h, latchB.id, 'q')).toBe(0x01);
  });

  it('T3-P8-06: mux_4to1_4 + mux_4to1_1 + gate_xnor — multiplexed comparator across all 4 select codes', async () => {
    const h = await makeHarness();
    const inLow = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x3a } }); // nibA=0xA, nibB=0x3
    const inHigh = h.workspace.placeComponent('io_input_8', pt(0, 12), { params: { value: 0xc5 } }); // nibC=0x5, nibD=0xC
    const sel0 = h.workspace.placeComponent('io_switch', pt(0, 23), {
      params: { defaultState: 0 },
    });
    const sel1 = h.workspace.placeComponent('io_switch', pt(0, 26), {
      params: { defaultState: 0 },
    });
    const targetBit = h.workspace.placeComponent('io_switch', pt(22, 29), {
      params: { defaultState: 0 },
    });
    const mux4 = h.workspace.placeComponent('mux_4to1_4', pt(22, 0));
    const xnor = h.workspace.placeComponent('gate_xnor', pt(32, 0));
    const mux1 = h.workspace.placeComponent('mux_4to1_1', pt(42, 8));
    const led = h.workspace.placeComponent('io_led', pt(48, 11));
    expect(
      inLow && inHigh && sel0 && sel1 && targetBit && mux4 && xnor && mux1 && led,
    ).toBeTruthy();
    if (!inLow || !inHigh || !sel0 || !sel1 || !targetBit || !mux4 || !xnor || !mux1 || !led)
      return;

    for (let i = 0; i < 4; i++) {
      wirePinToPin(h, inLow, `out${i}`, mux4, `a${i}`, 6);
      wirePinToPin(h, inLow, `out${i + 4}`, mux4, `b${i}`, 9 - i);
      wirePinToPin(h, inHigh, `out${i}`, mux4, `c${i}`, 10 + i);
      wirePinToPin(h, inHigh, `out${i + 4}`, mux4, `d${i}`, 14 + i);
    }
    wirePinToPin(h, sel0, 'out', mux4, 'sel0', 19);
    wirePinToPin(h, sel1, 'out', mux4, 'sel1', 20);

    // Compare mux4.out0 against targetBit via gate_xnor
    wirePinToPin(h, mux4, 'out0', xnor, 'a', 29);
    wirePinToPin(h, targetBit, 'out', xnor, 'b', 30);

    // Feed xnor into mux1 channels a/b/c/d and select via same sel0/sel1
    wirePinToPin(h, xnor, 'out', mux1, 'a', 38);
    wirePinToPin(h, mux4, 'out1', mux1, 'b', 36);
    wirePinToPin(h, mux4, 'out2', mux1, 'c', 36);
    wirePinToPin(h, mux4, 'out3', mux1, 'd', 36);
    wirePinToPin(h, sel0, 'out', mux1, 'sel0', 39);
    wirePinToPin(h, sel1, 'out', mux1, 'sel1', 40);
    wirePinToPin(h, mux1, 'out', led, 'in', 46);
    expect(h.workspace.compileDiagnostics).toEqual([]);

    // sel=00 -> nibA=0xA (1010b), out0=0 == targetBit(0) -> xnor=1 -> mux1.a=1
    await runWorkerTicksAndPoll(h, 4);
    expect(readPinByte(h, mux4.id, 'out', 4)).toBe(0x0a);
    expect(readLedLevel(h.workspace, led.id)).toBe(1);

    // sel=01 -> nibB=0x3 (0011b), mux1.b = out1 = 1
    h.workspace.toggleSwitch(sel0.id);
    await runWorkerTicksAndPoll(h, 3);
    expect(readPinByte(h, mux4.id, 'out', 4)).toBe(0x03);
    expect(readLedLevel(h.workspace, led.id)).toBe(1);

    // sel=11 -> nibD=0xC (1100b), mux1.d = out3 = 1
    h.workspace.toggleSwitch(sel1.id);
    await runWorkerTicksAndPoll(h, 3);
    expect(readPinByte(h, mux4.id, 'out', 4)).toBe(0x0c);
    expect(readLedLevel(h.workspace, led.id)).toBe(1);

    // sel=10 -> nibC=0x5 (0101b), mux1.c = out2 = 1
    h.workspace.toggleSwitch(sel0.id);
    await runWorkerTicksAndPoll(h, 3);
    expect(readPinByte(h, mux4.id, 'out', 4)).toBe(0x05);
    expect(readLedLevel(h.workspace, led.id)).toBe(1);
  });

  it('T3-P8-07: gate_and_4 + gate_nor_4 + mux_2to1_4 — 4-bit zero/all-ones decoder & Tick 0->1 settle', async () => {
    const h = await makeHarness();
    const byteIn = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x0f } }); // a=0x0, b=0xF
    const sel = h.workspace.placeComponent('io_switch', pt(0, 20), {
      params: { defaultState: 0 },
    });
    const mux = h.workspace.placeComponent('mux_2to1_4', pt(18, 9));
    const and4 = h.workspace.placeComponent('gate_and_4', pt(34, 0));
    const nor4 = h.workspace.placeComponent('gate_nor_4', pt(34, 20));
    const ledAllOnes = h.workspace.placeComponent('io_led', pt(42, 1));
    const ledZero = h.workspace.placeComponent('io_led', pt(42, 21));
    expect(byteIn && sel && mux && and4 && nor4 && ledAllOnes && ledZero).toBeTruthy();
    if (!byteIn || !sel || !mux || !and4 || !nor4 || !ledAllOnes || !ledZero) return;

    // byteIn=0x0F -> out0..3 = 0xF, out4..7 = 0x0; wire a = out4..7 (0x0), b = out0..3 (0xF)
    for (let i = 0; i < 4; i++) {
      wirePinToPin(h, byteIn, `out${i + 4}`, mux, `a${i}`, 10 - i);
      wirePinToPin(h, byteIn, `out${i}`, mux, `b${i}`, 14 - i);
    }
    wirePinToPin(h, sel, 'out', mux, 'sel', 16);
    wirePinBus(h, mux, 'out', and4, 'in', 4, 24);
    wirePinBus(h, mux, 'out', nor4, 'in', 4, 28);
    wirePinToPin(h, and4, 'out', ledAllOnes, 'in', 39);
    wirePinToPin(h, nor4, 'out', ledZero, 'in', 39);
    expect(h.workspace.compileDiagnostics).toEqual([]);

    // Tick 0->1: nor4 settles 0 -> 1 on all-zero input
    await runWorkerTicksAndPoll(h, 2);
    expect(readLedLevel(h.workspace, ledZero.id)).toBe(1);
    expect(readLedLevel(h.workspace, ledAllOnes.id)).toBe(0);

    // sel=1 selects 0xF -> and4=1, nor4=0
    h.workspace.toggleSwitch(sel.id);
    await runWorkerTicksAndPoll(h, 2);
    expect(readLedLevel(h.workspace, ledAllOnes.id)).toBe(1);
    expect(readLedLevel(h.workspace, ledZero.id)).toBe(0);

    // Mixed nibble 0x5 -> both 0
    h.workspace.pokeByteInput(byteIn.id, 0x05);
    await runWorkerTicksAndPoll(h, 2);
    expect(readLedLevel(h.workspace, ledAllOnes.id)).toBe(0);
    expect(readLedLevel(h.workspace, ledZero.id)).toBe(0);
  });

  it('T3-P8-08: gate_and_8 + gate_nor_8 — 0xFF and 0x00 detection on 8-bit bus', async () => {
    const h = await makeHarness();
    const byteIn = h.workspace.placeComponent('io_input_8', pt(0, 10), { params: { value: 0x00 } });
    const and8 = h.workspace.placeComponent('gate_and_8', pt(24, 0));
    const nor8 = h.workspace.placeComponent('gate_nor_8', pt(24, 20));
    const ledFf = h.workspace.placeComponent('io_led', pt(32, 3));
    const led00 = h.workspace.placeComponent('io_led', pt(32, 23));
    expect(byteIn && and8 && nor8 && ledFf && led00).toBeTruthy();
    if (!byteIn || !and8 || !nor8 || !ledFf || !led00) return;

    wirePinBus(h, byteIn, 'out', and8, 'in', 8, 7);
    wirePinBus(h, byteIn, 'out', nor8, 'in', 8, 15);
    wirePinToPin(h, and8, 'out', ledFf, 'in', 29);
    wirePinToPin(h, nor8, 'out', led00, 'in', 29);
    expect(h.workspace.compileDiagnostics).toEqual([]);

    // Tick 1: 0x00 -> nor8 settles 0 -> 1
    await runWorkerTicksAndPoll(h, 1);
    expect(readLedLevel(h.workspace, led00.id)).toBe(1);
    expect(readLedLevel(h.workspace, ledFf.id)).toBe(0);

    // 0xFE -> neither
    h.workspace.pokeByteInput(byteIn.id, 0xfe);
    await runWorkerTicksAndPoll(h, 1);
    expect(readLedLevel(h.workspace, led00.id)).toBe(0);
    expect(readLedLevel(h.workspace, ledFf.id)).toBe(0);

    // 0xFF -> and8 = 1, nor8 = 0
    h.workspace.pokeByteInput(byteIn.id, 0xff);
    await runWorkerTicksAndPoll(h, 1);
    expect(readLedLevel(h.workspace, ledFf.id)).toBe(1);
    expect(readLedLevel(h.workspace, led00.id)).toBe(0);
  });

  it('T3-P8-09: seq_counter_8 + io_dot_matrix_16 — counter scanning pixel addresses & rst clear', async () => {
    const h = await makeHarness();
    const clk = h.workspace.placeComponent('io_clock', pt(0, 6), {
      params: { halfPeriodTicks: 3 },
    });
    const invClk = h.workspace.placeComponent('gate_not', pt(4, 14));
    const valSw = h.workspace.placeComponent('io_switch', pt(8, 12), {
      params: { defaultState: 1 },
    });
    const rstSw = h.workspace.placeComponent('io_switch', pt(8, 16), {
      params: { defaultState: 0 },
    });
    const ctr = h.workspace.placeComponent('seq_counter_8', pt(6, 0));
    const matrix = h.workspace.placeComponent('io_dot_matrix_16', pt(20, 0), {
      params: { color: 'yellow' },
    });
    expect(clk && invClk && valSw && rstSw && ctr && matrix).toBeTruthy();
    if (!clk || !invClk || !valSw || !rstSw || !ctr || !matrix) return;

    wirePinToPin(h, clk, 'out', ctr, 'clk', 4);
    wirePinToPin(h, clk, 'out', invClk, 'in', 2);
    wirePinBus(h, ctr, 'q', matrix, 'a', 8, 11);
    wirePinToPin(h, valSw, 'out', matrix, 'val', 16);
    wirePinToPin(h, invClk, 'out', matrix, 'clk', 17);
    wirePinToPin(h, rstSw, 'out', matrix, 'rst', 18);
    expect(h.workspace.compileDiagnostics).toEqual([]);

    // Step through 4 address cycles (addr 0, 1, 2, 3)
    await runWorkerTicksAndPoll(h, 2 + 3 * 6);
    const sab = h.getActiveSab();
    expect(sab).not.toBeNull();
    if (sab === null) return;
    const slots = readSabVramSlots(sab);
    expect(slots).toHaveLength(1);
    const pixels = slots[0]?.bytes ?? new Uint8Array();
    expect(pixels[0]).toBe(0xff);
    expect(pixels[1]).toBe(0xff);
    expect(pixels[2]).toBe(0xff);
    expect(pixels[3]).toBe(0xff);
    expect(pixels[4]).toBe(0x00);

    // Assert rst = 1 -> clears all 256 pixels in 1 tick
    h.workspace.toggleSwitch(rstSw.id);
    await runWorkerTicksAndPoll(h, 1);
    const cleared = readSabVramSlots(sab)[0]?.bytes ?? new Uint8Array();
    expect(cleared.every((b) => b === 0x00)).toBe(true);
  });

  it('T3-P8-10: io_ascii_display + io_dot_matrix_16 — deterministic VRAM_DIR order, independent DIRTY_GENERATION & arena growth', async () => {
    const h = await makeHarness({ initialMaxNodes: 64 });
    // Start with 0 displays -> VRAM_POOL_BYTE_LENGTH should be 0 initially
    const initialSab = h.getActiveSab();
    expect(initialSab).not.toBeNull();
    if (initialSab !== null) {
      expect(new Uint32Array(initialSab)[U32_VRAM_POOL_BYTE_LENGTH]).toBe(0);
    }

    const asciiClk = h.workspace.placeComponent('io_switch', pt(0, 10), {
      params: { defaultState: 0 },
    });
    const asciiIn = h.workspace.placeComponent('io_input_8', pt(0, 0), {
      params: { value: 0x48 }, // 'H'
    });
    const ascii = h.workspace.placeComponent('io_ascii_display', pt(20, 0));

    const matAddr = h.workspace.placeComponent('io_input_8', pt(0, 20), {
      params: { value: 0x23 }, // row=2, col=3 -> index 35
    });
    const matVal = h.workspace.placeComponent('io_switch', pt(0, 30), {
      params: { defaultState: 1 },
    });
    const matClk = h.workspace.placeComponent('io_switch', pt(0, 33), {
      params: { defaultState: 0 },
    });
    const matrix = h.workspace.placeComponent('io_dot_matrix_16', pt(20, 18));

    expect(asciiClk && asciiIn && ascii && matAddr && matVal && matClk && matrix).toBeTruthy();
    if (!asciiClk || !asciiIn || !ascii || !matAddr || !matVal || !matClk || !matrix) return;

    wirePinBus(h, asciiIn, 'out', ascii, 'd', 8, 6);
    wirePinToPin(h, asciiClk, 'out', ascii, 'clk', 16);
    wirePinBus(h, matAddr, 'out', matrix, 'a', 8, 7);
    wirePinToPin(h, matVal, 'out', matrix, 'val', 16);
    wirePinToPin(h, matClk, 'out', matrix, 'clk', 17);
    expect(h.workspace.compileDiagnostics).toEqual([]);

    await runWorkerTicksAndPoll(h, 2);
    const sab = h.getActiveSab();
    expect(sab).not.toBeNull();
    if (sab === null) return;

    // Verify dynamic arena reallocation grew VRAM_POOL_BYTE_LENGTH >= 64 + 256 = 320
    expect(new Uint32Array(sab)[U32_VRAM_POOL_BYTE_LENGTH]).toBeGreaterThanOrEqual(320);

    const slots0 = readSabVramSlots(sab);
    expect(slots0).toHaveLength(2);
    const s0 = slots0[0];
    const s1 = slots0[1];
    expect(s0).toBeDefined();
    expect(s1).toBeDefined();
    if (!s0 || !s1) return;

    expect(s0.componentId).toBe(ascii.id);
    expect(s0.width).toBe(25);
    expect(s0.height).toBe(1);
    expect(s0.pixelFormat).toBe(1);
    expect(s0.strideBytes).toBe(25);
    expect(s0.byteLength).toBe(25);
    expect(s0.byteOffset % 64).toBe(0);

    expect(s1.componentId).toBe(matrix.id);
    expect(s1.width).toBe(16);
    expect(s1.height).toBe(16);
    expect(s1.pixelFormat).toBe(1);
    expect(s1.strideBytes).toBe(16);
    expect(s1.byteLength).toBe(256);
    expect(s1.byteOffset % 64).toBe(0);
    expect(s1.byteOffset).toBeGreaterThanOrEqual(s0.byteOffset + 64);

    // Clock ONLY ascii -> only slot 0 dirtyGeneration bumps
    await pulseSwitchClock(h, asciiClk);
    const slots1 = readSabVramSlots(sab);
    expect(slots1[0]?.dirtyGeneration).toBeGreaterThan(s0.dirtyGeneration);
    expect(slots1[1]?.dirtyGeneration).toBe(s1.dirtyGeneration);
    expect(decodeAsciiBytes(slots1[0]?.bytes ?? new Uint8Array()).endsWith('H')).toBe(true);

    // Clock ONLY matrix -> only slot 1 dirtyGeneration bumps
    const prevAsciiGen = slots1[0]?.dirtyGeneration ?? 0;
    const prevMatGen = slots1[1]?.dirtyGeneration ?? 0;
    await pulseSwitchClock(h, matClk);
    const slots2 = readSabVramSlots(sab);
    expect(slots2[0]?.dirtyGeneration).toBe(prevAsciiGen);
    expect(slots2[1]?.dirtyGeneration).toBeGreaterThan(prevMatGen);
    expect(slots2[1]?.bytes[0x23]).toBe(0xff);
  });

  it('T3-P8-11: mem_rw_64k + ReadMemory/WriteMemory RPC + live simulation dout readout & error guards', async () => {
    const h = await makeHarness();
    const addrIn = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x40 } });
    const clkSw = h.workspace.placeComponent('io_switch', pt(0, 28), {
      params: { defaultState: 0 },
    });
    const mem = h.workspace.placeComponent('mem_rw_64k', pt(12, 0));
    const scope = h.workspace.placeComponent('io_scope_8', pt(24, 9));
    expect(addrIn && clkSw && mem && scope).toBeTruthy();
    if (!addrIn || !clkSw || !mem || !scope) return;

    wirePinBus(h, addrIn, 'out', mem, 'a', 8, 6);
    wirePinToPin(h, clkSw, 'out', mem, 'clk', 10);
    wirePinBus(h, mem, 'dout', scope, 'in', 8, 20);
    await h.workspace.waitForWorkerSync();

    // Write [0xDE, 0xAD, 0xBE, 0xEF] at offset 0x0040 via WriteMemory RPC
    const writeRes = await sendMemoryRpc(h.workerTransport, (requestId) => ({
      type: 'WriteMemory',
      requestId,
      componentId: mem.id,
      offset: 0x0040,
      data: new Uint8Array([0xde, 0xad, 0xbe, 0xef]),
    }));
    expect(writeRes.type).toBe('CommandAck');
    expect(h.workspace.telemetry.tick).toBe(0n); // RPC must not advance simulation tick

    // Read back via ReadMemory RPC
    const readRes = await sendMemoryRpc(h.workerTransport, (requestId) => ({
      type: 'ReadMemory',
      requestId,
      componentId: mem.id,
      offset: 0x0040,
      length: 4,
    }));
    expect(readRes.type).toBe('MemoryData');
    if (readRes.type === 'MemoryData') {
      expect(Array.from(readRes.data)).toEqual([0xde, 0xad, 0xbe, 0xef]);
    }

    // Verify simulation rising clock edge reads 0xDE, then 0xEF at 0x0043
    await pulseSwitchClock(h, clkSw);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0xde);
    h.workspace.pokeByteInput(addrIn.id, 0x43);
    await pulseSwitchClock(h, clkSw);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0xef);

    // Invalid RPC bounds / non-memory componentId -> CommandError('INVALID_COMMAND_ARGS')
    const badRange = await sendMemoryRpc(h.workerTransport, (requestId) => ({
      type: 'ReadMemory',
      requestId,
      componentId: mem.id,
      offset: 65535,
      length: 2,
    }));
    expect(badRange).toMatchObject({ type: 'CommandError', code: 'INVALID_COMMAND_ARGS' });

    const badComp = await sendMemoryRpc(h.workerTransport, (requestId) => ({
      type: 'ReadMemory',
      requestId,
      componentId: scope.id,
      offset: 0,
      length: 1,
    }));
    expect(badComp).toMatchObject({ type: 'CommandError', code: 'INVALID_COMMAND_ARGS' });
  });

  it('T3-P8-12: mem_rw_64k + REQ-STOR-007 initialChunks + Undo/Redo (UpdateComponentPropsCommand)', async () => {
    const h = await makeHarness();
    const clkSw = h.workspace.placeComponent('io_switch', pt(0, 28), {
      params: { defaultState: 0 },
    });
    const mem = h.workspace.placeComponent('mem_rw_64k', pt(10, 0), {
      params: {
        readOnly: false,
        initialChunks: [makeChunk(0, new Uint8Array([0x11]))],
      },
    });
    const scope = h.workspace.placeComponent('io_scope_8', pt(22, 9));
    expect(clkSw && mem && scope).toBeTruthy();
    if (!clkSw || !mem || !scope) return;

    wirePinToPin(h, clkSw, 'out', mem, 'clk', 6);
    wirePinBus(h, mem, 'dout', scope, 'in', 8, 18);

    // Update initialChunks & readOnly via updateComponentProps
    h.workspace.updateComponentProps(mem.id, {
      params: {
        readOnly: true,
        initialChunks: [makeChunk(0, new Uint8Array([0x22]))],
      },
    });
    expect(
      h.workspace.activeProject.schematic.components.find((c) => c.id === mem.id)?.params.readOnly,
    ).toBe(true);

    await h.workspace.reset();
    await pulseSwitchClock(h, clkSw);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0x22);

    // Undo restores 0x11 & readOnly: false
    expect(h.workspace.undo()).toBe(true);
    expect(
      h.workspace.activeProject.schematic.components.find((c) => c.id === mem.id)?.params.readOnly,
    ).toBe(false);
    await h.workspace.reset();
    await pulseSwitchClock(h, clkSw);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0x11);

    // Redo restores 0x22 & readOnly: true
    expect(h.workspace.redo()).toBe(true);
    await h.workspace.reset();
    await pulseSwitchClock(h, clkSw);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0x22);
  });

  it('T3-P8-13: mem_rw_64k + PreserveState hot-reload — live RAM & dout preserved across wire edit and readOnly toggle', async () => {
    const h = await makeHarness();
    const addrIn = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x05 } });
    const dinIn = h.workspace.placeComponent('io_input_8', pt(0, 12), { params: { value: 0x5a } });
    const rwSw = h.workspace.placeComponent('io_switch', pt(0, 26), {
      params: { defaultState: 1 },
    });
    const clkSw = h.workspace.placeComponent('io_switch', pt(0, 29), {
      params: { defaultState: 0 },
    });
    const mem = h.workspace.placeComponent('mem_rw_64k', pt(20, 0));
    const scope = h.workspace.placeComponent('io_scope_8', pt(32, 9));
    expect(addrIn && dinIn && rwSw && clkSw && mem && scope).toBeTruthy();
    if (!addrIn || !dinIn || !rwSw || !clkSw || !mem || !scope) return;

    wirePinBus(h, addrIn, 'out', mem, 'a', 8, 6);
    wirePinBus(h, dinIn, 'out', mem, 'din', 8, 7);
    wirePinToPin(h, rwSw, 'out', mem, 'rw', 16);
    wirePinToPin(h, clkSw, 'out', mem, 'clk', 17);
    wirePinBus(h, mem, 'dout', scope, 'in', 8, 28);
    expect(h.workspace.compileDiagnostics).toEqual([]);

    // Write 0x5A to mem[5] with rw=1 -> write-through drives dout = 0x5A immediately at T+1
    await pulseSwitchClock(h, clkSw);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0x5a);
    h.workspace.toggleSwitch(rwSw.id); // rw=0 (Read)

    // Hot-reload edit: add an unrelated LED + toggle readOnly = true
    const extraLed = h.workspace.placeComponent('io_led', pt(26, 22));
    expect(extraLed).toBeTruthy();
    h.workspace.updateComponentProps(mem.id, { params: { readOnly: true } });
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();

    // Live dout and live RAM[5] must both still be 0x5A!
    expect(readScopeByte(h.workspace, scope.id)).toBe(0x5a);
    const readAfterHotReload = await sendMemoryRpc(h.workerTransport, (requestId) => ({
      type: 'ReadMemory',
      requestId,
      componentId: mem.id,
      offset: 5,
      length: 1,
    }));
    expect(readAfterHotReload.type).toBe('MemoryData');
    if (readAfterHotReload.type === 'MemoryData') {
      expect(readAfterHotReload.data[0]).toBe(0x5a);
    }

    // Attempt sim write with rw=1, din=0xEE -> ignored because readOnly=true took effect!
    h.workspace.pokeByteInput(dinIn.id, 0xee);
    h.workspace.toggleSwitch(rwSw.id); // rw=1
    await pulseSwitchClock(h, clkSw);
    h.workspace.toggleSwitch(rwSw.id); // rw=0
    await pulseSwitchClock(h, clkSw);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0x5a);
  });

  it('T3-P8-14: mem_rw_64k + Reset with vs without initialChunks update (Save-to-Initial ON vs OFF)', async () => {
    const h = await makeHarness();
    const mem = h.workspace.placeComponent('mem_rw_64k', pt(6, 0), {
      params: { initialChunks: [makeChunk(0x10, new Uint8Array([0x01]))] },
    });
    expect(mem).toBeTruthy();
    if (!mem) return;
    await h.workspace.waitForWorkerSync();

    // Save-to-Initial ON at 0x10: WriteMemory + updateComponentProps(initialChunks)
    await sendMemoryRpc(h.workerTransport, (requestId) => ({
      type: 'WriteMemory',
      requestId,
      componentId: mem.id,
      offset: 0x10,
      data: new Uint8Array([0x77]),
    }));
    h.workspace.updateComponentProps(mem.id, {
      params: { initialChunks: [makeChunk(0x10, new Uint8Array([0x77]))] },
    });
    await h.workspace.waitForWorkerSync();

    // Save-to-Initial OFF at 0x11: WriteMemory ONLY
    await sendMemoryRpc(h.workerTransport, (requestId) => ({
      type: 'WriteMemory',
      requestId,
      componentId: mem.id,
      offset: 0x11,
      data: new Uint8Array([0x99]),
    }));

    const liveBeforeReset = await sendMemoryRpc(h.workerTransport, (requestId) => ({
      type: 'ReadMemory',
      requestId,
      componentId: mem.id,
      offset: 0x10,
      length: 2,
    }));
    expect(liveBeforeReset.type).toBe('MemoryData');
    if (liveBeforeReset.type === 'MemoryData') {
      expect(Array.from(liveBeforeReset.data)).toEqual([0x77, 0x99]);
    }

    // Reset: 0x10 retains 0x77 (saved to initialChunks), 0x11 reverts to 0x00!
    await h.workspace.reset();
    const afterReset = await sendMemoryRpc(h.workerTransport, (requestId) => ({
      type: 'ReadMemory',
      requestId,
      componentId: mem.id,
      offset: 0x10,
      length: 2,
    }));
    expect(afterReset.type).toBe('MemoryData');
    if (afterReset.type === 'MemoryData') {
      expect(Array.from(afterReset.data)).toEqual([0x77, 0x00]);
    }
  });

  it('T3-P8-15: Custom IC (Package IC) containing arith_alu_8 + seq_roll_latch_8 + mux_2to1_4', async () => {
    const h = await makeHarness();
    // Build a 4-bit ALU+MUX+RollLatch subcircuit in workspace and package it
    const pA0 = h.workspace.placeComponent('port_input', pt(0, 1), { label: 'a0' });
    const pA1 = h.workspace.placeComponent('port_input', pt(0, 3), { label: 'a1' });
    const pB0 = h.workspace.placeComponent('port_input', pt(0, 23), { label: 'b0' });
    const pSel = h.workspace.placeComponent('port_input', pt(0, 26), { label: 'sel' });
    const pClk = h.workspace.placeComponent('port_input', pt(0, 29), { label: 'clk' });
    const alu = h.workspace.placeComponent('arith_alu_8', pt(10, 0));
    const mux = h.workspace.placeComponent('mux_2to1_4', pt(24, 2));
    const latch = h.workspace.placeComponent('seq_roll_latch_8', pt(36, 2));
    const pLoad = h.workspace.placeComponent('io_switch', pt(24, 24), {
      params: { defaultState: 1 },
    });
    const pQ0 = h.workspace.placeComponent('port_output', pt(46, 2), { label: 'q0' });
    const pQ1 = h.workspace.placeComponent('port_output', pt(46, 5), { label: 'q1' });
    expect(
      pA0 && pA1 && pB0 && pSel && pClk && alu && mux && latch && pLoad && pQ0 && pQ1,
    ).toBeTruthy();
    if (!pA0 || !pA1 || !pB0 || !pSel || !pClk || !alu || !mux || !latch || !pLoad || !pQ0 || !pQ1)
      return;

    wirePinToPin(h, pA0, 'out', alu, 'a0', 5);
    wirePinToPin(h, pA1, 'out', alu, 'a1', 6);
    wirePinToPin(h, pB0, 'out', alu, 'b0', 7);
    wirePinBus(h, alu, 'out', mux, 'a', 4, 18);
    wirePinToPin(h, pB0, 'out', mux, 'b0', 22);
    wirePinToPin(h, pSel, 'out', mux, 'sel', 23);
    wirePinBus(h, mux, 'out', latch, 'd', 4, 29);
    wirePinToPin(h, pLoad, 'out', latch, 'load', 33);
    wirePinToPin(h, pClk, 'out', latch, 'clk', 34);
    wirePinToPin(h, latch, 'q0', pQ0, 'in', 42);
    wirePinToPin(h, latch, 'q1', pQ1, 'in', 43);
    expect(h.workspace.compileDiagnostics).toEqual([]);

    h.workspace.openPackageIcModal();
    h.workspace.setPackageIcName('AluMuxLatch4');
    expect(h.workspace.confirmPackageIc()).toBe(true);
    const icDef = h.workspace.activeProject.customIcs.find((c) => c.name === 'AluMuxLatch4');
    expect(icDef).toBeDefined();
    if (!icDef) return;

    const hIc = await makeHarness({
      initialProject: {
        schemaVersion: 1,
        id: 'ic-phase8-proj',
        title: 'IC Test',
        schematic: { components: [], wires: [] },
        customIcs: [icDef],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    });
    const swA0 = hIc.workspace.placeComponent('io_switch', pt(0, 0), {
      params: { defaultState: 1 },
    });
    const swA1 = hIc.workspace.placeComponent('io_switch', pt(0, 3), {
      params: { defaultState: 0 },
    });
    const swB0 = hIc.workspace.placeComponent('io_switch', pt(0, 6), {
      params: { defaultState: 1 },
    });
    const swSel = hIc.workspace.placeComponent('io_switch', pt(0, 9), {
      params: { defaultState: 0 },
    });
    const swClk = hIc.workspace.placeComponent('io_switch', pt(0, 12), {
      params: { defaultState: 0 },
    });
    const ic = hIc.workspace.placeComponent(icDef.typeId, pt(10, 2));
    const led0 = hIc.workspace.placeComponent('io_led', pt(20, 2));
    const led1 = hIc.workspace.placeComponent('io_led', pt(20, 5));
    expect(swA0 && swA1 && swB0 && swSel && swClk && ic && led0 && led1).toBeTruthy();
    if (!swA0 || !swA1 || !swB0 || !swSel || !swClk || !ic || !led0 || !led1) return;

    wirePinToPin(hIc, swA0, 'out', ic, 'a0', 4);
    wirePinToPin(hIc, swA1, 'out', ic, 'a1', 5);
    wirePinToPin(hIc, swB0, 'out', ic, 'b0', 6);
    wirePinToPin(hIc, swSel, 'out', ic, 'sel', 7);
    wirePinToPin(hIc, swClk, 'out', ic, 'clk', 8);
    wirePinToPin(hIc, ic, 'q0', led0, 'in', 16);
    wirePinToPin(hIc, ic, 'q1', led1, 'in', 17);
    expect(hIc.workspace.compileDiagnostics).toEqual([]);

    // Settle ALU(01 + 01 = 10b) + MUX(sel=0 -> 10b), then pulse clock -> q0=0, q1=1
    await runWorkerTicksAndPoll(hIc, 3);
    await pulseSwitchClock(hIc, swClk);
    expect(readLedLevel(hIc.workspace, led0.id)).toBe(0);
    expect(readLedLevel(hIc.workspace, led1.id)).toBe(1);

    // Verify FlattenedNetlist contains flattened primitives
    const compiled = compileSchematic(hIc.workspace.activeProject.schematic, {
      netlistGeneration: 1,
      customIcs: createCustomIcRegistry(hIc.workspace.activeProject.customIcs),
    });
    expect(compiled.ok).toBe(true);
    if (compiled.ok) {
      const types = compiled.netlist.components.map((c) => c.typeId);
      expect(types).toContain('arith_alu_8');
      expect(types).toContain('mux_2to1_4');
      expect(types).toContain('seq_roll_latch_8');
    }
  });

  it('T3-P8-16: Custom IC Peek (activePeekIc !== null) + mem_rw_64k — read-only contract & canvas dblclick guard', async () => {
    const h = await makeHarness();
    const pClk = h.workspace.placeComponent('port_input', pt(0, 28), { label: 'clk' });
    const mem = h.workspace.placeComponent('mem_rw_64k', pt(6, 0), {
      params: {
        readOnly: false,
        initialChunks: [makeChunk(0, asciiBytes('PEEK'))],
      },
    });
    const pD0 = h.workspace.placeComponent('port_output', pt(18, 10), { label: 'd0' });
    expect(pClk && mem && pD0).toBeTruthy();
    if (!pClk || !mem || !pD0) return;

    wirePinToPin(h, pClk, 'out', mem, 'clk', 4);
    wirePinToPin(h, mem, 'dout0', pD0, 'in', 15);
    h.workspace.openPackageIcModal();
    h.workspace.setPackageIcName('MemPeekIc');
    expect(h.workspace.confirmPackageIc()).toBe(true);
    const icDef = h.workspace.activeProject.customIcs.find((c) => c.name === 'MemPeekIc');
    expect(icDef).toBeDefined();
    if (!icDef) return;

    h.workspace.enterIcPeek(icDef.typeId);
    expect(h.workspace.activePeekIc?.typeId).toBe(icDef.typeId);

    // Workspace mutating updates are blocked while peeking
    h.workspace.updateComponentProps(mem.id, { params: { readOnly: true } });
    const peekedMem = h.workspace.activePeekIc?.schematic.components.find((c) => c.id === mem.id);
    expect(peekedMem?.params.readOnly).toBe(false);

    // Contract checks on Svelte / Modal D sources for read-only peek & dblclick guards
    expect(pixiCanvasSvelteRaw).toContain('activePeekIc');
    expect(propertyInspectorSvelteRaw).toContain('mem_rw_64k');
    expect(memoryDetailModalRaw).toContain('activePeekIc');
    expect(memoryDetailModalRaw).toContain('Unlock ROM Editing');

    h.workspace.exitIcPeek();
    expect(h.workspace.activePeekIc).toBeNull();
  });

  it('T3-P8-17: io_dot_matrix_16 color param (REQ-REND-004) + bundle round-trip + ARCH-003 stripping', async () => {
    const h = await makeHarness();
    const matrix = h.workspace.placeComponent('io_dot_matrix_16', pt(4, 4), {
      label: 'MATRIX_GREEN',
      params: { color: 'green' },
    });
    expect(matrix).toBeTruthy();
    if (!matrix) return;

    await h.workspace.waitForWorkerSync();
    const compiled = compileSchematic(h.workspace.activeProject.schematic, {
      netlistGeneration: 1,
      customIcs: h.workspace.customIcRegistry,
    });
    expect(compiled.ok).toBe(true);
    if (compiled.ok) {
      const netComp = compiled.netlist.components.find((c) => c.id === matrix.id);
      expect(netComp).toBeDefined();
      // ARCH-003: visual color param must be stripped from FlattenedNetlist
      expect(netComp?.params).toEqual({});
    }

    // Export bundle and re-import into fresh project -> color preserved
    const jsonText = exportProjectBundle(h.workspace.activeProject, (id) =>
      h.workspace.customIcRegistry.get(id as `custom_${string}`),
    );
    const imported = importProjectBundle(jsonText, { preserveId: false });
    const reimportedMatrix = imported.schematic.components.find((c) => c.label === 'MATRIX_GREEN');
    expect(reimportedMatrix?.params.color).toBe('green');

    // Renderer nearest-neighbor scaling + color token contract
    expect(RENDERER_LED_COLORS.green.lit).toBe(0x22ff66);
    expect(schematicSceneRaw).toContain('BufferImageSource');
    expect(schematicSceneRaw).toContain("scaleMode: 'nearest'");
    expect(pixiSchematicRendererRaw.length).toBeGreaterThan(0);
  });

  it('T3-P8-18: arith_alu_8 + PixiSchematicRenderer — live op mnemonic pill updates across ADD..NEG', async () => {
    const h = await makeHarness();
    const op0 = h.workspace.placeComponent('io_switch', pt(0, 18), {
      params: { defaultState: 0 },
    });
    const op1 = h.workspace.placeComponent('io_switch', pt(0, 21), {
      params: { defaultState: 0 },
    });
    const op2 = h.workspace.placeComponent('io_switch', pt(0, 24), {
      params: { defaultState: 0 },
    });
    const alu = h.workspace.placeComponent('arith_alu_8', pt(8, 0), { label: 'ALU_MAIN' });
    expect(op0 && op1 && op2 && alu).toBeTruthy();
    if (!op0 || !op1 || !op2 || !alu) return;

    wirePinToPin(h, op0, 'out', alu, 'op0', 4);
    wirePinToPin(h, op1, 'out', alu, 'op1', 5);
    wirePinToPin(h, op2, 'out', alu, 'op2', 6);
    expect(h.workspace.compileDiagnostics).toEqual([]);

    const { renderer, stage } = await createSampleRenderer(h.workspace);
    activeRenderers.push(renderer);
    h.workspace.subscribe(() => {
      renderer.syncState(buildRendererStateFromWorkspace(h.workspace));
    });

    const expectedMnemonics = ['ADD', 'SUB', 'ROL', 'ROR', 'AND', 'OR', 'XOR', 'NEG'] as const;
    for (let op = 0; op < 8; op++) {
      setThreeBitOpcodeSwitches(h, [op0, op1, op2], op);
      await runWorkerTicksAndPoll(h, 2);
      renderer.syncState(buildRendererStateFromWorkspace(h.workspace));
      renderer.updateLiveSignals({
        nodeStates: h.workspace.nodeStates,
        activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
        heldButtons: h.workspace.heldButtons,
        getPendingSwitchLevel: h.workspace.getPendingSwitchLevel,
        getPendingByteInput: h.workspace.getPendingByteInput,
      });
      const texts = collectDisplayTexts(stage);
      expect(texts).toContain(expectedMnemonics[op]);
    }

    // Also confirm direct SchematicScene usage cleans up properly
    const directStage = new Container();
    const assets = createRendererAssets();
    activeAssets.push(assets);
    const scene = new SchematicScene(directStage, assets);
    activeScenes.push(scene);
    scene.setCamera({ panX: 0, panY: 0, zoom: 1 }, { width: 800, height: 600 });
    scene.syncState(buildRendererStateFromWorkspace(h.workspace));
    expect(directStage.children.length).toBeGreaterThan(0);
  });

  it('T3-P8-19: degraded-mock (crossOriginIsolated: false) + Phase 8 multi-component circuit & backend parity', async () => {
    const hMock = await makeHarness({ crossOriginIsolated: false });
    expect(hMock.simClient.mode).toBe('degraded-mock');
    expect(hMock.simClient.backend).toBe('degraded-mock');

    const hWasm = await makeHarness({ crossOriginIsolated: true });
    expect(hWasm.simClient.mode).toBe('worker-sab');

    const buildCircuit = (h: E2EWorkspaceHarness) => {
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x0f } });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 10), { params: { value: 0x01 } });
      const clkSw = h.workspace.placeComponent('io_switch', pt(0, 30), {
        params: { defaultState: 0 },
      });
      const loadSw = h.workspace.placeComponent('io_switch', pt(0, 25), {
        params: { defaultState: 1 },
      });
      const alu = h.workspace.placeComponent('arith_alu_8', pt(16, 0));
      const mux8 = h.workspace.placeComponent('mux_2to1_8', pt(34, 0));
      const roll = h.workspace.placeComponent('seq_roll_latch_8', pt(52, 0));
      const and4 = h.workspace.placeComponent('gate_and_4', pt(72, 32));
      const nor8 = h.workspace.placeComponent('gate_nor_8', pt(72, 40));
      const xnor = h.workspace.placeComponent('gate_xnor', pt(80, 38));
      const mem = h.workspace.placeComponent('mem_rw_64k', pt(72, 0), {
        params: { initialChunks: [makeChunk(0x10, new Uint8Array([0x55]))] },
      });
      expect(
        inA && inB && clkSw && loadSw && alu && mux8 && roll && and4 && nor8 && xnor && mem,
      ).toBeTruthy();
      if (
        !inA ||
        !inB ||
        !clkSw ||
        !loadSw ||
        !alu ||
        !mux8 ||
        !roll ||
        !and4 ||
        !nor8 ||
        !xnor ||
        !mem
      )
        return null;

      wirePinBus(h, inA, 'out', alu, 'a', 8, 6);
      wirePinBus(h, inB, 'out', alu, 'b', 8, 7);
      wirePinBus(h, alu, 'out', mux8, 'a', 8, 24);
      wirePinBus(h, mux8, 'out', roll, 'd', 8, 40);
      wirePinToPin(h, loadSw, 'out', roll, 'load', 49);
      wirePinToPin(h, clkSw, 'out', roll, 'clk', 50);
      wirePinBus(h, roll, 'q', and4, 'in', 4, 59);
      wirePinBus(h, roll, 'q', nor8, 'in', 8, 63);
      wirePinToPin(h, and4, 'out', xnor, 'a', 77);
      wirePinToPin(h, nor8, 'out', xnor, 'b', 78);
      wirePinBus(h, roll, 'q', mem, 'a', 8, 60);
      wirePinToPin(h, clkSw, 'out', mem, 'clk', 71);
      expect(h.workspace.compileDiagnostics).toEqual([]);
      return { clkSw, loadSw, alu, roll, and4, nor8, xnor, mem };
    };

    const cMock = buildCircuit(hMock);
    const cWasm = buildCircuit(hWasm);
    expect(cMock).not.toBeNull();
    expect(cWasm).not.toBeNull();
    if (!cMock || !cWasm) return;

    await runWorkerTicksAndPoll(hMock, 4);
    await runWorkerTicksAndPoll(hWasm, 4);
    await pulseSwitchClock(hMock, cMock.clkSw);
    await pulseSwitchClock(hWasm, cWasm.clkSw);
    await pulseSwitchClock(hMock, cMock.clkSw);
    await pulseSwitchClock(hWasm, cWasm.clkSw);

    // ALU: 0x0F + 0x01 = 0x10; roll loads 0x10; mem reads mem[0x10] = 0x55
    expect(readPinByte(hMock, cMock.roll.id, 'q')).toBe(0x10);
    expect(readPinByte(hWasm, cWasm.roll.id, 'q')).toBe(0x10);
    expect(readPinByte(hMock, cMock.mem.id, 'dout')).toBe(0x55);
    expect(readPinByte(hWasm, cWasm.mem.id, 'dout')).toBe(0x55);

    // Direct WasmSimBackend vs MockSimBackend node-by-node parity
    const wasm = await createDefaultSimBackend();
    const mock = new MockSimBackend();
    activeBackends.push(wasm, mock);
    const nl = hWasm.workspace.lastValidNetlist;
    expect(nl).not.toBeNull();
    if (nl === null) return;
    const nlJson = JSON.stringify(nl);
    expect(wasm.loadNetlist(nlJson, 'coldReset', [], 256).ok).toBe(true);
    expect(mock.loadNetlist(nlJson, 'coldReset', [], 256).ok).toBe(true);
    for (let t = 0; t < 5; t++) {
      wasm.stepSingleTick();
      mock.stepSingleTick();
    }
    const count = wasm.getNodeCount();
    const wNodes = new Uint8Array(count);
    const mNodes = new Uint8Array(count);
    wasm.copyNodeStatesTo(wNodes);
    mock.copyNodeStatesTo(mNodes);
    expect(Array.from(wNodes)).toEqual(Array.from(mNodes));
  });
});
