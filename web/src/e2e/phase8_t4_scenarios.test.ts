import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ComponentId,
  type GridX,
  type GridY,
  type LogicLevel,
  type MemoryChunkDto,
  PALETTE_CATEGORY_ORDER,
  type PaletteCategory,
  type PlacedComponent,
  asGridX,
  asGridY,
  getAllCatalogDescriptors,
  getComponentPinWorldPositions,
  searchCatalog,
} from '../core';
import { type PixiSchematicRenderer, RENDERER_LED_COLORS } from '../renderer';
import schematicSceneRaw from '../renderer/SchematicScene.ts?raw';
import partsPaletteSvelteRaw from '../ui/components/PartsPalette.svelte?raw';
import propertyInspectorSvelteRaw from '../ui/components/PropertyInspector.svelte?raw';
import memoryDetailModalRaw from '../ui/modals/MemoryDetailModal.svelte?raw';
import {
  type MainToWorkerMessage,
  MockSimBackend,
  type SimBackend,
  U32_ACTIVE_VRAM_COUNT,
  U32_VRAM_DIR_OFFSET,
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
const activeBackends: SimBackend[] = [];

let nextRpcId = 0x7200_0001;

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
  return { offset, dataB64: encodeBase64(bytes) };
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
      bytes: u8.slice(byteOffset, byteOffset + byteLength),
    });
  }
  return slots;
}

async function sendMemoryRpc(
  transport: InMemoryWorkerTransport,
  buildMsg: (requestId: number) => ReadMemoryRpc | WriteMemoryRpc,
): Promise<ExtendedWorkerToMainMessage> {
  const requestId = nextRpcId++;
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
  h.workspace.toggleSwitch(clkSw.id);
  await runWorkerTicksAndPoll(h, 3);
  h.workspace.toggleSwitch(clkSw.id);
  await runWorkerTicksAndPoll(h, 2);
}

function setSwitchLevel(h: E2EWorkspaceHarness, sw: PlacedComponent, target: LogicLevel): void {
  const current = h.workspace.getComponentPinStates(sw.id).out ?? 0;
  if (current !== target) {
    h.workspace.toggleSwitch(sw.id);
  }
}

function setOpcode(
  h: E2EWorkspaceHarness,
  ops: readonly [PlacedComponent, PlacedComponent, PlacedComponent],
  op: number,
): void {
  setSwitchLevel(h, ops[0], (op & 1) === 1 ? 1 : 0);
  setSwitchLevel(h, ops[1], ((op >> 1) & 1) === 1 ? 1 : 0);
  setSwitchLevel(h, ops[2], ((op >> 2) & 1) === 1 ? 1 : 0);
}

afterEach(() => {
  while (activeRenderers.length > 0) {
    activeRenderers.pop()?.destroy();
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

describe('Phase 8 Tier 4: Real-World Application Scenarios (9 Tests)', () => {
  it('T4-P8-01: Mini-CPU ALU + MUX + Rolling Latch Accumulator Datapath (ADD, ROL, SUB, NEG micro-steps)', async () => {
    const h = await makeHarness();
    const extIn = h.workspace.placeComponent('io_input_8', pt(0, 40), { params: { value: 0x15 } });
    const inB = h.workspace.placeComponent('io_input_8', pt(0, 21), { params: { value: 0x2b } });
    const op0 = h.workspace.placeComponent('io_switch', pt(0, 31), {
      params: { defaultState: 0 },
    });
    const op1 = h.workspace.placeComponent('io_switch', pt(0, 34), {
      params: { defaultState: 0 },
    });
    const op2 = h.workspace.placeComponent('io_switch', pt(0, 37), {
      params: { defaultState: 0 },
    });
    const selMux = h.workspace.placeComponent('io_switch', pt(30, 49), {
      params: { defaultState: 0 },
    });
    const loadSw = h.workspace.placeComponent('io_switch', pt(50, 36), {
      params: { defaultState: 1 },
    });
    const clkSw = h.workspace.placeComponent('io_switch', pt(50, 40), {
      params: { defaultState: 0 },
    });

    const alu = h.workspace.placeComponent('arith_alu_8', pt(18, 12));
    const mux = h.workspace.placeComponent('mux_2to1_8', pt(46, 12));
    const acc = h.workspace.placeComponent('seq_roll_latch_8', pt(62, 12));
    const scope = h.workspace.placeComponent('io_scope_8', pt(86, 12));
    const zeroDet = h.workspace.placeComponent('gate_nor_8', pt(86, 24));
    const zeroLed = h.workspace.placeComponent('io_led', pt(94, 27));

    expect(
      extIn &&
        inB &&
        op0 &&
        op1 &&
        op2 &&
        selMux &&
        loadSw &&
        clkSw &&
        alu &&
        mux &&
        acc &&
        scope &&
        zeroDet &&
        zeroLed,
    ).toBeTruthy();
    if (
      !extIn ||
      !inB ||
      !op0 ||
      !op1 ||
      !op2 ||
      !selMux ||
      !loadSw ||
      !clkSw ||
      !alu ||
      !mux ||
      !acc ||
      !scope ||
      !zeroDet ||
      !zeroLed
    )
      return;

    // Accumulator Q feeds back to ALU.A over the top corridor (y = 1..8)
    for (let i = 0; i < 8; i++) {
      h.workspace.commitWireRoute([
        pt(67, 13 + i),
        pt(69 + i, 13 + i),
        pt(69 + i, 8 - i),
        pt(16 - i, 8 - i),
        pt(16 - i, 13 + i),
        pt(18, 13 + i),
      ]);
    }
    wirePinBus(h, inB, 'out', alu, 'b', 8, 6);
    wirePinToPin(h, op0, 'out', alu, 'op0', 14);
    wirePinToPin(h, op1, 'out', alu, 'op1', 15);
    wirePinToPin(h, op2, 'out', alu, 'op2', 16);

    // MUX selects extIn (sel=0) or ALU.out (sel=1) -> acc.d
    wirePinBus(h, extIn, 'out', mux, 'a', 8, 35);
    wirePinBus(h, alu, 'out', mux, 'b', 8, 26);
    wirePinToPin(h, selMux, 'out', mux, 'sel', 44);
    wirePinBus(h, mux, 'out', acc, 'd', 8, 52);
    wirePinToPin(h, loadSw, 'out', acc, 'load', 60);
    wirePinToPin(h, clkSw, 'out', acc, 'clk', 61);

    // Scope & zero-accumulator detector observe acc.q
    wirePinBus(h, acc, 'q', scope, 'in', 8, 70);
    wirePinBus(h, acc, 'q', zeroDet, 'in', 8, 77);
    wirePinToPin(h, zeroDet, 'out', zeroLed, 'in', 92);
    expect(h.workspace.compileDiagnostics).toEqual([]);

    // Step 1: Load initial accumulator Q = 0x15 via extIn (sel=0)
    await runWorkerTicksAndPoll(h, 3);
    expect(readLedLevel(h.workspace, zeroLed.id)).toBe(1); // Q is 0x00 before load
    await pulseSwitchClock(h, clkSw);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0x15);
    expect(readLedLevel(h.workspace, zeroLed.id)).toBe(0);

    // Step 2: ADD (op=000): 0x15 + 0x2B = 0x40 (Z=0, C=0, N=0, V=0) -> latch Q = 0x40
    setSwitchLevel(h, selMux, 1);
    setOpcode(h, [op0, op1, op2], 0);
    await runWorkerTicksAndPoll(h, 3);
    assertComponentPinSignals(h.workspace, alu.id, { zero: 0, carry: 0, neg: 0, ovf: 0 });
    await pulseSwitchClock(h, clkSw);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0x40);

    // Step 3: ROL on latch (load=0, dir=0, thru_c=0): 0x40 -> Q=0x80; check ALU ROL(0x80) = 0x01, C=1
    setSwitchLevel(h, loadSw, 0);
    await pulseSwitchClock(h, clkSw);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0x80);
    setOpcode(h, [op0, op1, op2], 2); // ROL
    await runWorkerTicksAndPoll(h, 2);
    expect(readPinByte(h, alu.id, 'out')).toBe(0x01);
    assertComponentPinSignals(h.workspace, alu.id, { zero: 0, carry: 1, neg: 0, ovf: 0 });

    // Step 4: SUB (op=001): 0x80 - 0x01 = 0x7F (-128 - 1 = +127 -> V=1, C=0, N=0, Z=0) -> latch Q = 0x7F
    h.workspace.pokeByteInput(inB.id, 0x01);
    setOpcode(h, [op0, op1, op2], 1); // SUB
    setSwitchLevel(h, loadSw, 1);
    await runWorkerTicksAndPoll(h, 3);
    assertComponentPinSignals(h.workspace, alu.id, { zero: 0, carry: 0, neg: 0, ovf: 1 });
    await pulseSwitchClock(h, clkSw);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0x7f);

    // Step 5: NEG (op=111): -0x7F = 0x81 (Z=0, C=1, N=1, V=0) -> latch Q = 0x81
    setOpcode(h, [op0, op1, op2], 7); // NEG
    await runWorkerTicksAndPoll(h, 3);
    assertComponentPinSignals(h.workspace, alu.id, { zero: 0, carry: 1, neg: 1, ovf: 0 });
    await pulseSwitchClock(h, clkSw);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0x81);

    // Step 6: ADD (op=000): 0x81 + 0x7F = 0x00 (Z=1, C=1, N=0, V=0) -> latch Q = 0x00 -> gate_nor_8 = 1!
    h.workspace.pokeByteInput(inB.id, 0x7f);
    setOpcode(h, [op0, op1, op2], 0); // ADD
    await runWorkerTicksAndPoll(h, 3);
    assertComponentPinSignals(h.workspace, alu.id, { zero: 1, carry: 1, neg: 0, ovf: 0 });
    await pulseSwitchClock(h, clkSw);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0x00);
    expect(readLedLevel(h.workspace, zeroLed.id)).toBe(1);
  });

  it('T4-P8-02: ASCII Message Ticker Controller (ROM -> Counter -> ASCII Display + 0xFF wrap clear)', async () => {
    const h = await makeHarness();
    const clk = h.workspace.placeComponent('io_clock', pt(0, 32), {
      params: { halfPeriodTicks: 5 },
    });
    const invClk = h.workspace.placeComponent('gate_not', pt(8, 30));
    const ctr = h.workspace.placeComponent('seq_counter_8', pt(8, 2));
    const mem = h.workspace.placeComponent('mem_rw_64k', pt(24, 0), {
      params: {
        readOnly: true,
        // Distinct 12-byte message (NOT Sample 1's Hello World): "CIRCUIT OK!\xFF"
        initialChunks: [makeChunk(0, asciiBytes('CIRCUIT OK!', 0xff))],
      },
    });
    const ascii = h.workspace.placeComponent('io_ascii_display', pt(46, 9));
    const ffDet = h.workspace.placeComponent('gate_and_8', pt(46, 22));

    expect(clk && invClk && ctr && mem && ascii && ffDet).toBeTruthy();
    if (!clk || !invClk || !ctr || !mem || !ascii || !ffDet) return;

    wirePinToPin(h, clk, 'out', ctr, 'clk', 6);
    wirePinToPin(h, clk, 'out', ascii, 'clk', 44);
    wirePinToPin(h, clk, 'out', invClk, 'in', 5);
    wirePinToPin(h, invClk, 'out', mem, 'clk', 22);
    wirePinBus(h, ctr, 'q', mem, 'a', 8, 14);
    wirePinBus(h, mem, 'dout', ascii, 'd', 8, 34);
    wirePinBus(h, mem, 'dout', ffDet, 'in', 8, 35);
    h.workspace.commitWireRoute([
      pt(49, 26),
      pt(51, 26),
      pt(51, 35),
      pt(4, 35),
      pt(4, 7),
      pt(8, 7),
    ]);
    expect(h.workspace.compileDiagnostics).toEqual([]);
    assertAllWiresOrthogonal(h.workspace.activeProject.schematic.wires);

    const { renderer, stage } = await createSampleRenderer(h.workspace, undefined, 1800, 1000);
    activeRenderers.push(renderer);

    // 11 characters ("CIRCUIT OK!") clock at T=5, 15, ..., 105 -> settled at T=106
    await runWorkerTicksAndPoll(h, 106);
    const sab = h.getActiveSab();
    expect(sab).not.toBeNull();
    if (sab === null) return;
    const slots11 = readSabVramSlots(sab);
    expect(slots11).toHaveLength(1);
    const text11 = String.fromCharCode(...(slots11[0]?.bytes ?? new Uint8Array()));
    expect(text11).toBe(`${' '.repeat(14)}CIRCUIT OK!`);

    renderer.syncState(buildRendererStateFromWorkspace(h.workspace));
    const texts = collectDisplayTexts(stage);
    expect(texts.some((t) => t.includes('CIRCUIT OK!'))).toBe(true);

    // 12th clock edge (T=115) delivers 0xFF: ascii clears to 25 spaces AND ffDet resets counter -> loops to 'C'
    await runWorkerTicksAndPoll(h, 10); // T=116
    const slotsCleared = readSabVramSlots(sab);
    expect(String.fromCharCode(...(slotsCleared[0]?.bytes ?? new Uint8Array()))).toBe(
      ' '.repeat(25),
    );

    // 13th clock edge (T=125) delivers 'C' from addr 0x0000 cleanly
    await runWorkerTicksAndPoll(h, 10); // T=126
    const slotsRestarted = readSabVramSlots(sab);
    expect(String.fromCharCode(...(slotsRestarted[0]?.bytes ?? new Uint8Array()))).toBe(
      `${' '.repeat(24)}C`,
    );
  });

  it('T4-P8-03: 16x16 Framebuffer Pattern Drawer & Hardware rst Clear (REQ-REND-004 nearest-neighbor)', async () => {
    const h = await makeHarness();
    const clk = h.workspace.placeComponent('io_clock', pt(0, 6), {
      params: { halfPeriodTicks: 3 },
    });
    const invClk = h.workspace.placeComponent('gate_not', pt(4, 24));
    const dly1 = h.workspace.placeComponent('gate_or', pt(10, 24));
    const dly2 = h.workspace.placeComponent('gate_or', pt(16, 24));
    const ctr = h.workspace.placeComponent('seq_counter_8', pt(6, 0));
    const xnor = h.workspace.placeComponent('gate_xnor', pt(20, 10));
    const xor = h.workspace.placeComponent('gate_xor', pt(20, 14));
    const patSel = h.workspace.placeComponent('io_switch', pt(20, 18), {
      params: { defaultState: 0 },
    });
    const rstSw = h.workspace.placeComponent('io_switch', pt(20, 21), {
      params: { defaultState: 0 },
    });
    const valMux = h.workspace.placeComponent('mux_2to1_1', pt(30, 10));
    const matrix = h.workspace.placeComponent('io_dot_matrix_16', pt(40, 0), {
      params: { color: 'blue' },
    });

    expect(
      clk && invClk && dly1 && dly2 && ctr && xnor && xor && patSel && rstSw && valMux && matrix,
    ).toBeTruthy();
    if (
      !clk ||
      !invClk ||
      !dly1 ||
      !dly2 ||
      !ctr ||
      !xnor ||
      !xor ||
      !patSel ||
      !rstSw ||
      !valMux ||
      !matrix
    )
      return;

    wirePinToPin(h, clk, 'out', ctr, 'clk', 4);
    wirePinToPin(h, clk, 'out', invClk, 'in', 3);
    wirePinToPin(h, invClk, 'out', dly1, 'a', 8);
    wirePinToPin(h, dly1, 'out', dly2, 'a', 14);
    wirePinBus(h, ctr, 'q', matrix, 'a', 8, 11);
    wirePinToPin(h, ctr, 'q0', xnor, 'a', 12);
    wirePinToPin(h, ctr, 'q4', xnor, 'b', 13);
    wirePinToPin(h, ctr, 'q0', xor, 'a', 14);
    wirePinToPin(h, ctr, 'q4', xor, 'b', 15);
    wirePinToPin(h, xnor, 'out', valMux, 'a', 26);
    wirePinToPin(h, xor, 'out', valMux, 'b', 26);
    wirePinToPin(h, patSel, 'out', valMux, 'sel', 27);
    wirePinToPin(h, valMux, 'out', matrix, 'val', 36);
    wirePinToPin(h, dly2, 'out', matrix, 'clk', 37);
    wirePinToPin(h, rstSw, 'out', matrix, 'rst', 38);
    expect(h.workspace.compileDiagnostics).toEqual([]);

    // Draw first 32 pixels (rows 0 and 1, col 0..15) using XNOR(q0, q4) (even cols lit on row 0, odd cols lit on row 1)
    // dly2 delays invClk by 2 ticks so valMux settles at T=2 before matrix.clk rises at T=3 -> pixel 0 commits at T=4, pixel 31 at T=190.
    await runWorkerTicksAndPoll(h, 4 + 31 * 6);
    const sab = h.getActiveSab();
    expect(sab).not.toBeNull();
    if (sab === null) return;
    const pixels = readSabVramSlots(sab)[0]?.bytes ?? new Uint8Array();
    expect(pixels).toHaveLength(256);
    for (let col = 0; col < 16; col++) {
      // row 0: q4=0 -> q0==0 lit (even cols 0xFF, odd cols 0x00)
      expect(pixels[col]).toBe(col % 2 === 0 ? 0xff : 0x00);
      // row 1: q4=1 -> q0==1 lit (odd cols 0xFF, even cols 0x00)
      expect(pixels[16 + col]).toBe(col % 2 === 1 ? 0xff : 0x00);
    }
    const litCount = pixels.reduce((acc, b) => acc + (b === 0xff ? 1 : 0), 0);
    expect(litCount).toBe(16);

    // Verify REQ-REND-004 nearest-neighbor scaling & blue color token
    expect(schematicSceneRaw).toContain('BufferImageSource');
    expect(schematicSceneRaw).toContain("scaleMode: 'nearest'");
    expect(RENDERER_LED_COLORS.blue.lit).toBe(0x2ea8ff);

    // Assert hardware rst=1 -> clears all 256 pixels to 0x00 in 1 tick
    h.workspace.toggleSwitch(rstSw.id);
    await runWorkerTicksAndPoll(h, 1);
    const cleared = readSabVramSlots(sab)[0]?.bytes ?? new Uint8Array();
    expect(cleared.every((b) => b === 0x00)).toBe(true);
  });

  it('T4-P8-04: ROM Lookup Table + RAM Scratchpad Dual-Memory Pipeline with ALU & mux_4to1_4', async () => {
    const h = await makeHarness();
    const romAddr = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x00 } });
    const ramAddr = h.workspace.placeComponent('io_input_8', pt(46, 36), {
      params: { value: 0x00 },
    });
    const romRwSw = h.workspace.placeComponent('io_switch', pt(0, 26), {
      params: { defaultState: 0 },
    });
    const ramRwSw = h.workspace.placeComponent('io_switch', pt(46, 56), {
      params: { defaultState: 1 },
    });
    const clkSw = h.workspace.placeComponent('io_switch', pt(0, 29), {
      params: { defaultState: 0 },
    });
    const aluConst = h.workspace.placeComponent('io_input_8', pt(12, 36), {
      params: { value: 0x10 },
    });
    const sel0 = h.workspace.placeComponent('io_switch', pt(78, 62), {
      params: { defaultState: 0 },
    });
    const sel1 = h.workspace.placeComponent('io_switch', pt(78, 65), {
      params: { defaultState: 0 },
    });

    const romLut = h.workspace.placeComponent('mem_rw_64k', pt(12, 0), {
      label: 'ROM_LUT',
      params: {
        readOnly: true,
        initialChunks: [makeChunk(0, new Uint8Array([0x05, 0x0a, 0x0f, 0x14]))],
      },
    });
    const alu = h.workspace.placeComponent('arith_alu_8', pt(46, 6));
    const ramScratch = h.workspace.placeComponent('mem_rw_64k', pt(76, 30), {
      label: 'RAM_SCRATCH',
      params: { readOnly: false },
    });
    const nibbleMux = h.workspace.placeComponent('mux_4to1_4', pt(94, 6));

    expect(
      romAddr &&
        ramAddr &&
        romRwSw &&
        ramRwSw &&
        clkSw &&
        aluConst &&
        sel0 &&
        sel1 &&
        romLut &&
        alu &&
        ramScratch &&
        nibbleMux,
    ).toBeTruthy();
    if (
      !romAddr ||
      !ramAddr ||
      !romRwSw ||
      !ramRwSw ||
      !clkSw ||
      !aluConst ||
      !sel0 ||
      !sel1 ||
      !romLut ||
      !alu ||
      !ramScratch ||
      !nibbleMux
    )
      return;

    // ROM wiring
    wirePinBus(h, romAddr, 'out', romLut, 'a', 8, 6);
    wirePinToPin(h, romRwSw, 'out', romLut, 'rw', 8);
    wirePinToPin(h, clkSw, 'out', romLut, 'clk', 9);

    // ALU adds ROM.dout + aluConst(0x10)
    wirePinBus(h, romLut, 'dout', alu, 'a', 8, 26);
    wirePinBus(h, aluConst, 'out', alu, 'b', 8, 35);

    // RAM receives ramAddr, ALU.out -> din, ramRwSw -> rw, clkSw -> clk
    wirePinBus(h, ramAddr, 'out', ramScratch, 'a', 8, 53);
    wirePinBus(h, alu, 'out', ramScratch, 'din', 8, 61);
    wirePinToPin(h, ramRwSw, 'out', ramScratch, 'rw', 72);
    h.workspace.commitWireRoute([pt(2, 30), pt(4, 30), pt(4, 58), pt(76, 58)]);

    // 4:1 4-bit MUX observes: a=ROM[3:0] (routed over ALU), b=RAM[3:0], c=ALU[3:0], d=0
    for (let i = 0; i < 4; i++) {
      h.workspace.commitWireRoute([
        pt(19, 10 + i),
        pt(21 + i, 10 + i),
        pt(21 + i, 1 + i),
        pt(80 + i, 1 + i),
        pt(80 + i, 7 + i),
        pt(94, 7 + i),
      ]);
    }
    wirePinBus(h, ramScratch, 'dout', nibbleMux, 'b', 4, 85);
    wirePinBus(h, alu, 'out', nibbleMux, 'c', 4, 70);
    wirePinToPin(h, sel0, 'out', nibbleMux, 'sel0', 90);
    wirePinToPin(h, sel1, 'out', nibbleMux, 'sel1', 91);
    expect(h.workspace.compileDiagnostics).toEqual([]);

    // Step 1: Read ROM[0] = 0x05; ALU computes 0x15
    await pulseSwitchClock(h, clkSw);
    expect(readPinByte(h, romLut.id, 'dout')).toBe(0x05);
    expect(readPinByte(h, alu.id, 'out')).toBe(0x15);

    // Step 2: Advance ROM to addr 1 (0x0A) while writing previous ALU result (0x15) to RAM[0]!
    h.workspace.pokeByteInput(romAddr.id, 1);
    await pulseSwitchClock(h, clkSw);
    expect(readPinByte(h, romLut.id, 'dout')).toBe(0x0a);

    // Step 3: Read RAM[0] -> 0x15 (low nibble = 0x5) and verify ROM write protection (romRw=1 ignored)
    setSwitchLevel(h, ramRwSw, 0);
    setSwitchLevel(h, romRwSw, 1);
    await pulseSwitchClock(h, clkSw);
    expect(readPinByte(h, ramScratch.id, 'dout')).toBe(0x15);

    // Check mux_4to1_4 across channels a (ROM[3:0]=0xA), b (RAM[3:0]=0x5), c (ALU[3:0]=0xA), d (0x0)
    setSwitchLevel(h, sel0, 0);
    setSwitchLevel(h, sel1, 0);
    await runWorkerTicksAndPoll(h, 2);
    expect(readPinByte(h, nibbleMux.id, 'out', 4)).toBe(0x0a);

    setSwitchLevel(h, sel0, 1);
    await runWorkerTicksAndPoll(h, 2);
    expect(readPinByte(h, nibbleMux.id, 'out', 4)).toBe(0x05);

    setSwitchLevel(h, sel0, 0);
    setSwitchLevel(h, sel1, 1);
    await runWorkerTicksAndPoll(h, 2);
    expect(readPinByte(h, nibbleMux.id, 'out', 4)).toBe(0x0a);

    setSwitchLevel(h, sel0, 1);
    await runWorkerTicksAndPoll(h, 2);
    expect(readPinByte(h, nibbleMux.id, 'out', 4)).toBe(0x00);
  });

  it('T4-P8-05: Full Authoring Workflow (10-Cat Palette -> Place -> Wire -> Simulate -> Save/Export -> Import -> Re-simulate)', async () => {
    // Verify 10-category catalog & UI palette/inspector alignment
    const all = getAllCatalogDescriptors();
    const expectedOrder: readonly PaletteCategory[] = [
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
    ];
    expect(PALETTE_CATEGORY_ORDER).toEqual(expectedOrder);
    expect(
      partsPaletteSvelteRaw.includes('PALETTE_CATEGORY_ORDER') ||
        (partsPaletteSvelteRaw.includes("'Multiplexers'") &&
          partsPaletteSvelteRaw.includes("'Memory'") &&
          partsPaletteSvelteRaw.includes("'Subcircuit Ports'")),
    ).toBe(true);
    expect(all.filter((d) => d.category === 'Multiplexers')).toHaveLength(5);
    expect(all.filter((d) => d.category === 'Memory')).toHaveLength(1);
    expect(searchCatalog('mux').map((d) => d.typeId)).toContain('mux_4to1_4');
    expect(searchCatalog('64k').map((d) => d.typeId)).toContain('mem_rw_64k');
    expect(searchCatalog('alu').map((d) => d.typeId)).toContain('arith_alu_8');
    expect(propertyInspectorSvelteRaw).toContain('arith_alu_8');

    const h1 = await makeHarness({ defaultBackend: 'indexeddb' });
    h1.workspace.renameProject('Phase 8 Authoring Bench');

    const inA = h1.workspace.placeComponent('io_input_8', pt(0, 10), { params: { value: 0x41 } });
    const inB = h1.workspace.placeComponent('io_input_8', pt(0, 20), { params: { value: 0x02 } });
    const clkSw = h1.workspace.placeComponent('io_switch', pt(0, 40), {
      params: { defaultState: 0 },
    });
    const alu = h1.workspace.placeComponent('arith_alu_8', pt(14, 10));
    const ascii = h1.workspace.placeComponent('io_ascii_display', pt(40, 0));
    const matrix = h1.workspace.placeComponent('io_dot_matrix_16', pt(40, 24), {
      params: { color: 'green' },
    });
    const mem = h1.workspace.placeComponent('mem_rw_64k', pt(58, 0), {
      params: { readOnly: true, initialChunks: [makeChunk(0, asciiBytes('SAVED'))] },
    });
    const scope = h1.workspace.placeComponent('io_scope_8', pt(70, 9));

    expect(inA && inB && clkSw && alu && ascii && matrix && mem && scope).toBeTruthy();
    if (!inA || !inB || !clkSw || !alu || !ascii || !matrix || !mem || !scope) return;

    wirePinBus(h1, inA, 'out', alu, 'a', 8, 6);
    wirePinBus(h1, inB, 'out', alu, 'b', 8, 7);
    wirePinBus(h1, alu, 'out', ascii, 'd', 8, 21); // 0x41 + 0x02 = 0x43 ('C')
    wirePinToPin(h1, clkSw, 'out', ascii, 'clk', 37);
    wirePinBus(h1, alu, 'out', matrix, 'a', 8, 29);
    wirePinToPin(h1, clkSw, 'out', matrix, 'val', 38);
    wirePinToPin(h1, clkSw, 'out', matrix, 'clk', 39);
    wirePinToPin(h1, clkSw, 'out', mem, 'clk', 56);
    wirePinBus(h1, mem, 'dout', scope, 'in', 8, 66);
    expect(h1.workspace.compileDiagnostics).toEqual([]);

    await runWorkerTicksAndPoll(h1, 2);
    await pulseSwitchClock(h1, clkSw);

    const dout1 = readScopeByte(h1.workspace, scope.id);
    expect(dout1).toBe(0x53); // 'S'
    const sab1 = h1.getActiveSab();
    expect(sab1).not.toBeNull();
    if (sab1 === null) return;
    const vram1 = readSabVramSlots(sab1);
    expect(String.fromCharCode(...(vram1[0]?.bytes ?? new Uint8Array())).endsWith('C')).toBe(true);
    expect(vram1[1]?.bytes[0x43]).toBe(0xff);

    // Save to IndexedDB & export ProjectBundleV1
    expect(await h1.workspace.saveActiveProject('indexeddb')).toBe(true);
    const bundle = await h1.workspace.exportProjectBundle();
    expect(bundle).not.toBeNull();
    if (bundle === null) return;

    // Import into fresh harness h2 & re-simulate
    const h2 = await makeHarness({ defaultBackend: 'indexeddb' });
    await h2.workspace.requestImportBundle(bundle.jsonText, 'indexeddb');
    await h2.workspace.waitForWorkerSync();
    const clk2 = h2.workspace.activeProject.schematic.components.find(
      (c) => c.typeId === 'io_switch',
    );
    const scope2 = h2.workspace.activeProject.schematic.components.find(
      (c) => c.typeId === 'io_scope_8',
    );
    const mat2 = h2.workspace.activeProject.schematic.components.find(
      (c) => c.typeId === 'io_dot_matrix_16',
    );
    expect(clk2 && scope2 && mat2).toBeTruthy();
    if (!clk2 || !scope2 || !mat2) return;
    expect(mat2.params.color).toBe('green');

    await runWorkerTicksAndPoll(h2, 2);
    await pulseSwitchClock(h2, clk2);
    expect(readScopeByte(h2.workspace, scope2.id)).toBe(dout1);
    const sab2 = h2.getActiveSab();
    expect(sab2).not.toBeNull();
    if (sab2 === null) return;
    const vram2 = readSabVramSlots(sab2);
    expect(Array.from(vram2[0]?.bytes ?? [])).toEqual(Array.from(vram1[0]?.bytes ?? []));
    expect(Array.from(vram2[1]?.bytes ?? [])).toEqual(Array.from(vram1[1]?.bytes ?? []));
  });

  it('T4-P8-06: Live Memory Inspection & Editing Lifecycle (RPCs, Undo/Redo, Reset & Modal D contract)', async () => {
    const h = await makeHarness();
    const mem = h.workspace.placeComponent('mem_rw_64k', pt(6, 0), {
      label: 'MAIN_RAM',
      params: {
        readOnly: false,
        initialChunks: [makeChunk(0x0000, asciiBytes('INIT'))],
      },
    });
    expect(mem).toBeTruthy();
    if (!mem) return;
    await h.workspace.waitForWorkerSync();

    // Read full 64 KiB via ReadMemory RPC
    const initialRead = await sendMemoryRpc(h.workerTransport, (requestId) => ({
      type: 'ReadMemory',
      requestId,
      componentId: mem.id,
      offset: 0,
      length: 65_536,
    }));
    expect(initialRead.type).toBe('MemoryData');
    if (initialRead.type === 'MemoryData') {
      expect(initialRead.data.byteLength).toBe(65_536);
      expect(String.fromCharCode(...initialRead.data.slice(0, 4))).toBe('INIT');
      expect(initialRead.data[0x0010]).toBe(0x00);
    }

    // Save-to-Initial ON: WriteMemory + UpdateComponentPropsCommand
    await sendMemoryRpc(h.workerTransport, (requestId) => ({
      type: 'WriteMemory',
      requestId,
      componentId: mem.id,
      offset: 0x0010,
      data: asciiBytes('LIVE'),
    }));
    h.workspace.updateComponentProps(mem.id, {
      params: {
        initialChunks: [
          makeChunk(0x0000, asciiBytes('INIT')),
          makeChunk(0x0010, asciiBytes('LIVE')),
        ],
      },
    });
    await h.workspace.waitForWorkerSync();

    // Save-to-Initial OFF: WriteMemory only at 0x0020
    await sendMemoryRpc(h.workerTransport, (requestId) => ({
      type: 'WriteMemory',
      requestId,
      componentId: mem.id,
      offset: 0x0020,
      data: asciiBytes('TEMP'),
    }));

    // Undo initialChunks update, then Reset -> 0x0010 and 0x0020 both revert to 0x00 while 0x0000 stays INIT
    expect(h.workspace.undo()).toBe(true);
    await h.workspace.reset();
    const afterUndoReset = await sendMemoryRpc(h.workerTransport, (requestId) => ({
      type: 'ReadMemory',
      requestId,
      componentId: mem.id,
      offset: 0,
      length: 0x30,
    }));
    expect(afterUndoReset.type).toBe('MemoryData');
    if (afterUndoReset.type === 'MemoryData') {
      expect(String.fromCharCode(...afterUndoReset.data.slice(0, 4))).toBe('INIT');
      expect(afterUndoReset.data[0x0010]).toBe(0x00);
      expect(afterUndoReset.data[0x0020]).toBe(0x00);
    }

    // Redo initialChunks update, then Reset -> 0x0010 has LIVE
    expect(h.workspace.redo()).toBe(true);
    await h.workspace.reset();
    const afterRedoReset = await sendMemoryRpc(h.workerTransport, (requestId) => ({
      type: 'ReadMemory',
      requestId,
      componentId: mem.id,
      offset: 0x0010,
      length: 4,
    }));
    expect(afterRedoReset.type).toBe('MemoryData');
    if (afterRedoReset.type === 'MemoryData') {
      expect(String.fromCharCode(...afterRedoReset.data)).toBe('LIVE');
    }

    // Verify MemoryDetailModal.svelte?raw contract alignment
    expect(memoryDetailModalRaw).toContain('role="dialog"');
    expect(memoryDetailModalRaw).toContain('aria-modal="true"');
    expect(memoryDetailModalRaw).toContain('setupModalFocus');
    expect(memoryDetailModalRaw).toContain('trapModalTabKey');
    expect(memoryDetailModalRaw).toContain('ReadMemory');
    expect(memoryDetailModalRaw).toContain('WriteMemory');
    expect(memoryDetailModalRaw).toContain('Jump to Address');
    expect(memoryDetailModalRaw).toContain('Save edits to Initial Image');
    expect(memoryDetailModalRaw).toContain('Unlock ROM Editing');
    expect(memoryDetailModalRaw).toContain('Clear Memory');
    expect(memoryDetailModalRaw).toContain('Restore Initial');
  });

  it('T4-P8-07: 8-Bit Bitwise Parity & Zero/Equality Comparator Network (gate_and_4/8, gate_nor_4/8, gate_xnor, mux_4to1_1)', async () => {
    const h = await makeHarness();
    const inA = h.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x00 } });
    const inB = h.workspace.placeComponent('io_input_8', pt(0, 12), { params: { value: 0x00 } });
    const sel0 = h.workspace.placeComponent('io_switch', pt(50, 38), {
      params: { defaultState: 0 },
    });
    const sel1 = h.workspace.placeComponent('io_switch', pt(50, 41), {
      params: { defaultState: 0 },
    });

    const xnorGates: PlacedComponent[] = [];
    for (let bit = 0; bit < 8; bit++) {
      const g = h.workspace.placeComponent('gate_xnor', pt(34, 24 + bit * 3));
      expect(g).toBeTruthy();
      if (!g) return;
      xnorGates.push(g);
    }
    const eqAnd8 = h.workspace.placeComponent('gate_and_8', pt(50, 26));
    const zeroNor8 = h.workspace.placeComponent('gate_nor_8', pt(46, 0));
    const lowAnd4 = h.workspace.placeComponent('gate_and_4', pt(46, 10));
    const highNor4 = h.workspace.placeComponent('gate_nor_4', pt(46, 17));
    const modeMux = h.workspace.placeComponent('mux_4to1_1', pt(64, 10));
    const led = h.workspace.placeComponent('io_led', pt(72, 13));

    expect(
      inA && inB && sel0 && sel1 && eqAnd8 && zeroNor8 && lowAnd4 && highNor4 && modeMux && led,
    ).toBeTruthy();
    if (
      !inA ||
      !inB ||
      !sel0 ||
      !sel1 ||
      !eqAnd8 ||
      !zeroNor8 ||
      !lowAnd4 ||
      !highNor4 ||
      !modeMux ||
      !led
    )
      return;

    for (let bit = 0; bit < 8; bit++) {
      const g = xnorGates[bit];
      if (!g) return;
      wirePinToPin(h, inA, `out${bit}`, g, 'a', 14 - bit);
      wirePinToPin(h, inB, `out${bit}`, g, 'b', 24 - bit);
      wirePinToPin(h, g, 'out', eqAnd8, `in${bit}`, 40 + bit);
      wirePinToPin(h, inA, `out${bit}`, zeroNor8, `in${bit}`, 26);
    }
    for (let bit = 0; bit < 4; bit++) {
      wirePinToPin(h, inA, `out${bit}`, lowAnd4, `in${bit}`, 33 - bit);
      wirePinToPin(h, inA, `out${bit + 4}`, highNor4, `in${bit}`, 38 - bit);
    }
    wirePinToPin(h, eqAnd8, 'out', modeMux, 'a', 58); // sel=00 -> A == B
    wirePinToPin(h, zeroNor8, 'out', modeMux, 'b', 57); // sel=01 -> A == 0x00
    wirePinToPin(h, lowAnd4, 'out', modeMux, 'c', 55); // sel=10 -> A[3:0] == 0xF
    wirePinToPin(h, highNor4, 'out', modeMux, 'd', 56); // sel=11 -> A[7:4] == 0x0
    wirePinToPin(h, sel0, 'out', modeMux, 'sel0', 60);
    wirePinToPin(h, sel1, 'out', modeMux, 'sel1', 61);
    wirePinToPin(h, modeMux, 'out', led, 'in', 70);
    expect(h.workspace.compileDiagnostics).toEqual([]);

    // Tick 0->1: A=0x00, B=0x00 -> xnor=1, eqAnd8=1, zeroNor8=1, highNor4=1
    await runWorkerTicksAndPoll(h, 4);
    expect(readLedLevel(h.workspace, led.id)).toBe(1); // sel=00 (A==B)

    // A=0x0F, B=0x0F -> all 4 modes: eq=1, zero=0, lowF=1, high0=1
    h.workspace.pokeByteInput(inA.id, 0x0f);
    h.workspace.pokeByteInput(inB.id, 0x0f);
    await runWorkerTicksAndPoll(h, 3);
    expect(readLedLevel(h.workspace, led.id)).toBe(1);

    setSwitchLevel(h, sel0, 1); // sel=01 -> zeroNor8 = 0
    await runWorkerTicksAndPoll(h, 2);
    expect(readLedLevel(h.workspace, led.id)).toBe(0);

    setSwitchLevel(h, sel0, 0);
    setSwitchLevel(h, sel1, 1); // sel=10 -> lowAnd4 = 1
    await runWorkerTicksAndPoll(h, 2);
    expect(readLedLevel(h.workspace, led.id)).toBe(1);

    setSwitchLevel(h, sel0, 1); // sel=11 -> highNor4 = 1
    await runWorkerTicksAndPoll(h, 2);
    expect(readLedLevel(h.workspace, led.id)).toBe(1);

    // Mismatch A=0x5A, B=0xA5 -> eqAnd8 = 0
    h.workspace.pokeByteInput(inA.id, 0x5a);
    h.workspace.pokeByteInput(inB.id, 0xa5);
    setSwitchLevel(h, sel0, 0);
    setSwitchLevel(h, sel1, 0);
    await runWorkerTicksAndPoll(h, 3);
    expect(readLedLevel(h.workspace, led.id)).toBe(0);
  });

  it('T4-P8-08: Custom IC Encapsulation with mem_rw_64k, seq_roll_latch_8 & io_ascii_display + PreserveState hot-reload', async () => {
    // 1. Build subcircuit containing mem_rw_64k, seq_roll_latch_8, io_ascii_display
    const hSub = await makeHarness();
    const pClk = hSub.workspace.placeComponent('port_input', pt(0, 32), { label: 'clk' });
    const pAddr0 = hSub.workspace.placeComponent('port_input', pt(0, 1), { label: 'a0' });
    const pLoad = hSub.workspace.placeComponent('port_input', pt(0, 35), { label: 'load' });
    const mem = hSub.workspace.placeComponent('mem_rw_64k', pt(10, 0), {
      params: { readOnly: true, initialChunks: [makeChunk(0, asciiBytes('AB'))] },
    });
    const latch = hSub.workspace.placeComponent('seq_roll_latch_8', pt(40, 0));
    const ascii = hSub.workspace.placeComponent('io_ascii_display', pt(40, 18));
    const pQ0 = hSub.workspace.placeComponent('port_output', pt(50, 0), { label: 'q0' });
    const pQ1 = hSub.workspace.placeComponent('port_output', pt(50, 3), { label: 'q1' });

    expect(pClk && pAddr0 && pLoad && mem && latch && ascii && pQ0 && pQ1).toBeTruthy();
    if (!pClk || !pAddr0 || !pLoad || !mem || !latch || !ascii || !pQ0 || !pQ1) return;

    wirePinToPin(hSub, pAddr0, 'out', mem, 'a0', 4);
    wirePinToPin(hSub, pClk, 'out', mem, 'clk', 6);
    wirePinBus(hSub, mem, 'dout', latch, 'd', 8, 19);
    wirePinToPin(hSub, pLoad, 'out', latch, 'load', 36);
    wirePinToPin(hSub, pClk, 'out', latch, 'clk', 37);
    wirePinBus(hSub, mem, 'dout', ascii, 'd', 8, 27);
    wirePinToPin(hSub, pClk, 'out', ascii, 'clk', 38);
    wirePinToPin(hSub, latch, 'q0', pQ0, 'in', 47);
    wirePinToPin(hSub, latch, 'q1', pQ1, 'in', 47);
    expect(hSub.workspace.compileDiagnostics).toEqual([]);

    hSub.workspace.openPackageIcModal();
    hSub.workspace.setPackageIcName('MemRollAsciiUnit');
    expect(hSub.workspace.confirmPackageIc()).toBe(true);
    const icDef = hSub.workspace.activeProject.customIcs.find((c) => c.name === 'MemRollAsciiUnit');
    expect(icDef).toBeDefined();
    if (!icDef) return;

    // 2. Instantiate Custom IC in root schematic
    const h = await makeHarness({
      initialProject: {
        schemaVersion: 1,
        id: 'phase8-ic-preserve',
        title: 'IC PreserveState',
        schematic: { components: [], wires: [] },
        customIcs: [icDef],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    });
    const swClk = h.workspace.placeComponent('io_switch', pt(0, 0), {
      params: { defaultState: 0 },
    });
    const swA0 = h.workspace.placeComponent('io_switch', pt(0, 3), {
      params: { defaultState: 0 },
    });
    const swLoad = h.workspace.placeComponent('io_switch', pt(0, 6), {
      params: { defaultState: 1 },
    });
    const ic = h.workspace.placeComponent(icDef.typeId, pt(8, 0));
    const led0 = h.workspace.placeComponent('io_led', pt(18, 0));
    const led1 = h.workspace.placeComponent('io_led', pt(18, 3));
    expect(swClk && swA0 && swLoad && ic && led0 && led1).toBeTruthy();
    if (!swClk || !swA0 || !swLoad || !ic || !led0 || !led1) return;

    wirePinToPin(h, swClk, 'out', ic, 'clk', 4);
    wirePinToPin(h, swA0, 'out', ic, 'a0', 5);
    wirePinToPin(h, swLoad, 'out', ic, 'load', 6);
    wirePinToPin(h, ic, 'q0', led0, 'in', 15);
    wirePinToPin(h, ic, 'q1', led1, 'in', 16);
    expect(h.workspace.compileDiagnostics).toEqual([]);

    // Clock 1 (a0=0): mem reads 'A' (0x41) onto dout; Clock 2 (a0=1): latch loads 0x41 ('A'), ascii displays 'A', mem reads 'B' (0x42)
    await pulseSwitchClock(h, swClk);
    setSwitchLevel(h, swA0, 1);
    await pulseSwitchClock(h, swClk);
    // Clock 3: latch loads 0x42 ('B' -> bit0=0, bit1=1), ascii displays "AB"
    await pulseSwitchClock(h, swClk);
    expect(readLedLevel(h.workspace, led0.id)).toBe(0);
    expect(readLedLevel(h.workspace, led1.id)).toBe(1);

    const sabBefore = h.getActiveSab();
    expect(sabBefore).not.toBeNull();
    if (sabBefore === null) return;
    const textBefore = String.fromCharCode(
      ...(readSabVramSlots(sabBefore)[0]?.bytes ?? new Uint8Array()),
    );
    expect(textBefore.endsWith('AB')).toBe(true);

    // Hot-reload outer schematic: add unrelated LED & annotation -> PreserveState keeps nested latch, mem & ascii VRAM intact!
    h.workspace.placeComponent('anno_label', pt(24, 10), { label: 'OUTER_EDIT' });
    const extraLed = h.workspace.placeComponent('io_led', pt(24, 14));
    expect(extraLed).toBeTruthy();
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();

    expect(readLedLevel(h.workspace, led0.id)).toBe(0);
    expect(readLedLevel(h.workspace, led1.id)).toBe(1);
    const sabAfter = h.getActiveSab();
    expect(sabAfter).not.toBeNull();
    if (sabAfter === null) return;
    const textAfter = String.fromCharCode(
      ...(readSabVramSlots(sabAfter)[0]?.bytes ?? new Uint8Array()),
    );
    expect(textAfter).toBe(textBefore);
  });

  it('T4-P8-09: Degraded-Mock Fallback Parity (crossOriginIsolated: false + WasmSimBackend vs MockSimBackend) across full Phase 8 circuit', async () => {
    const hMock = await makeHarness({ crossOriginIsolated: false });
    const hWasm = await makeHarness({ crossOriginIsolated: true });
    expect(hMock.simClient.mode).toBe('degraded-mock');
    expect(hWasm.simClient.mode).toBe('worker-sab');

    const buildComposite = (h: E2EWorkspaceHarness) => {
      const inA = h.workspace.placeComponent('io_input_8', pt(0, 10), { params: { value: 0x4b } });
      const inB = h.workspace.placeComponent('io_input_8', pt(0, 20), { params: { value: 0x04 } });
      const clkSw = h.workspace.placeComponent('io_switch', pt(0, 56), {
        params: { defaultState: 0 },
      });
      const loadSw = h.workspace.placeComponent('io_switch', pt(0, 59), {
        params: { defaultState: 1 },
      });
      const alu = h.workspace.placeComponent('arith_alu_8', pt(16, 10));
      const mux2_8 = h.workspace.placeComponent('mux_2to1_8', pt(38, 0));
      const mux2_4 = h.workspace.placeComponent('mux_2to1_4', pt(38, 24));
      const mux4_4 = h.workspace.placeComponent('mux_4to1_4', pt(48, 24));
      const mux2_1 = h.workspace.placeComponent('mux_2to1_1', pt(104, 28));
      const mux4_1 = h.workspace.placeComponent('mux_4to1_1', pt(110, 27));
      const roll = h.workspace.placeComponent('seq_roll_latch_8', pt(56, 0));
      const and4 = h.workspace.placeComponent('gate_and_4', pt(88, 18));
      const and8 = h.workspace.placeComponent('gate_and_8', pt(88, 25));
      const nor4 = h.workspace.placeComponent('gate_nor_4', pt(88, 36));
      const nor8 = h.workspace.placeComponent('gate_nor_8', pt(88, 43));
      const xnor = h.workspace.placeComponent('gate_xnor', pt(98, 28));
      const mem = h.workspace.placeComponent('mem_rw_64k', pt(116, 10), {
        params: { initialChunks: [makeChunk(0x4f, new Uint8Array([0x21]))] },
      });
      const ascii = h.workspace.placeComponent('io_ascii_display', pt(134, 19));
      const matrix = h.workspace.placeComponent('io_dot_matrix_16', pt(134, 34));

      expect(
        inA &&
          inB &&
          clkSw &&
          loadSw &&
          alu &&
          mux2_8 &&
          mux2_4 &&
          mux2_1 &&
          mux4_4 &&
          mux4_1 &&
          roll &&
          and4 &&
          and8 &&
          nor4 &&
          nor8 &&
          xnor &&
          mem &&
          ascii &&
          matrix,
      ).toBeTruthy();
      if (
        !inA ||
        !inB ||
        !clkSw ||
        !loadSw ||
        !alu ||
        !mux2_8 ||
        !mux2_4 ||
        !mux2_1 ||
        !mux4_4 ||
        !mux4_1 ||
        !roll ||
        !and4 ||
        !and8 ||
        !nor4 ||
        !nor8 ||
        !xnor ||
        !mem ||
        !ascii ||
        !matrix
      )
        return null;

      wirePinBus(h, inA, 'out', alu, 'a', 8, 6);
      wirePinBus(h, inB, 'out', alu, 'b', 8, 7);
      wirePinBus(h, alu, 'out', mux2_8, 'a', 8, 24); // 0x4B + 0x04 = 0x4F ('O')
      wirePinBus(h, mux2_8, 'out', roll, 'd', 8, 44);
      wirePinToPin(h, loadSw, 'out', roll, 'load', 53);
      wirePinToPin(h, clkSw, 'out', roll, 'clk', 54);
      wirePinBus(h, roll, 'q', and4, 'in', 4, 63);
      wirePinBus(h, roll, 'q', and8, 'in', 8, 67);
      wirePinBus(h, roll, 'q', nor4, 'in', 4, 75);
      wirePinBus(h, roll, 'q', nor8, 'in', 8, 79);
      wirePinToPin(h, and4, 'out', xnor, 'a', 95);
      wirePinToPin(h, nor4, 'out', xnor, 'b', 96);
      wirePinToPin(h, xnor, 'out', mux2_1, 'a', 102);
      wirePinBus(h, alu, 'out', mux2_4, 'a', 4, 33);
      wirePinBus(h, mux2_4, 'out', mux4_4, 'a', 4, 43);
      wirePinToPin(h, mux2_1, 'out', mux4_1, 'a', 108);
      wirePinBus(h, roll, 'q', mem, 'a', 8, 104);
      wirePinToPin(h, clkSw, 'out', mem, 'clk', 114);
      wirePinBus(h, mem, 'dout', ascii, 'd', 8, 128);
      wirePinToPin(h, clkSw, 'out', ascii, 'clk', 133);
      wirePinBus(h, roll, 'q', matrix, 'a', 8, 125);
      h.workspace.commitWireRoute([
        pt(91, 20),
        pt(94, 20),
        pt(94, 54),
        pt(123, 54),
        pt(123, 44),
        pt(134, 44),
      ]);
      wirePinToPin(h, clkSw, 'out', matrix, 'clk', 124);
      expect(h.workspace.compileDiagnostics).toEqual([]);
      return { clkSw, roll, mem, and4, xnor };
    };

    const cMock = buildComposite(hMock);
    const cWasm = buildComposite(hWasm);
    expect(cMock).not.toBeNull();
    expect(cWasm).not.toBeNull();
    if (!cMock || !cWasm) return;

    await runWorkerTicksAndPoll(hMock, 4);
    await runWorkerTicksAndPoll(hWasm, 4);
    await pulseSwitchClock(hMock, cMock.clkSw); // roll loads 0x4F, and4=1 (low nibble 0xF)
    await pulseSwitchClock(hWasm, cWasm.clkSw);
    await pulseSwitchClock(hMock, cMock.clkSw); // mem reads mem[0x4F] = 0x21 ('!'), matrix lights [0x4F]
    await pulseSwitchClock(hWasm, cWasm.clkSw);

    expect(readPinByte(hMock, cMock.roll.id, 'q')).toBe(0x4f);
    expect(readPinByte(hWasm, cWasm.roll.id, 'q')).toBe(0x4f);
    expect(readPinByte(hMock, cMock.mem.id, 'dout')).toBe(0x21);
    expect(readPinByte(hWasm, cWasm.mem.id, 'dout')).toBe(0x21);
    assertComponentPinSignals(hMock.workspace, cMock.and4.id, { out: 1 });
    assertComponentPinSignals(hWasm.workspace, cWasm.and4.id, { out: 1 });

    // Side-by-side WasmSimBackend vs MockSimBackend node & VRAM parity
    const wasm = await createDefaultSimBackend();
    const mock = new MockSimBackend();
    activeBackends.push(wasm, mock);
    const nl = hWasm.workspace.lastValidNetlist;
    expect(nl).not.toBeNull();
    if (nl === null) return;
    const nlJson = JSON.stringify(nl);
    expect(wasm.loadNetlist(nlJson, 'coldReset', [], 256).ok).toBe(true);
    expect(mock.loadNetlist(nlJson, 'coldReset', [], 256).ok).toBe(true);

    const wVram = [new Uint8Array(25), new Uint8Array(256)];
    const mVram = [new Uint8Array(25), new Uint8Array(256)];
    wasm.copyDirtyVramTo(wVram);
    mock.copyDirtyVramTo(mVram);
    expect(Array.from(wVram[0] ?? [])).toEqual(Array.from(mVram[0] ?? []));
    expect(Array.from(wVram[1] ?? [])).toEqual(Array.from(mVram[1] ?? []));

    for (let t = 0; t < 6; t++) {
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
