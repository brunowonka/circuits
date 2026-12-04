import { afterEach, describe, expect, it } from 'vitest';
import {
  type ComponentId,
  type FlattenedNetlist,
  asComponentId,
  asNodeId,
  encodeBase64,
} from '../../core';
import {
  INPUT_KIND_BUTTON_SET,
  INPUT_KIND_BYTE_SET,
  INPUT_KIND_SWITCH_SET,
  type InputKind,
  type LoadNetlistMode,
} from '../protocol';
import { MockSimBackend, WasmSimBackend, createDefaultSimBackend } from '../wasmEngine';

function createWasmBackend(): WasmSimBackend {
  const backend = createDefaultSimBackend();
  if (!(backend instanceof WasmSimBackend)) {
    throw new Error('Expected synchronous WasmSimBackend in Node/Vitest environment.');
  }
  return backend;
}

function pin(node: number) {
  return { bitWidth: 1, nodes: [asNodeId(node)] };
}

function pins(startNode: number, count: number) {
  return Array.from({ length: count }, (_, i) => pin(startNode + i));
}

function readByteFromNodes(nodes: Uint8Array, startNode: number, count = 8): number {
  let out = 0;
  for (let i = 0; i < count; i++) {
    out |= ((nodes[startNode + i] ?? 0) & 1) << i;
  }
  return out;
}

class DifferentialHarness {
  readonly wasm: WasmSimBackend;
  readonly mock: MockSimBackend;

  constructor() {
    this.wasm = createWasmBackend();
    this.mock = new MockSimBackend();
  }

  dispose(): void {
    this.wasm.dispose();
  }

  loadRaw(
    json: string,
    mode: LoadNetlistMode = 'coldReset',
    held: readonly ComponentId[] = [],
    maxNodes = 4096,
  ) {
    const rw = this.wasm.loadNetlist(json, mode, held, maxNodes);
    const rm = this.mock.loadNetlist(json, mode, held, maxNodes);
    expect(rm.ok).toBe(rw.ok);
    if (!rw.ok && !rm.ok) {
      expect(rm.code).toBe(rw.code);
      if (rw.diagnostic !== undefined) {
        expect(rm.diagnostic?.kind).toBe(rw.diagnostic.kind);
        expect(rm.diagnostic?.componentId).toBe(rw.diagnostic.componentId);
        expect(rm.diagnostic?.secondaryComponentId).toBe(rw.diagnostic.secondaryComponentId);
        expect(rm.diagnostic?.nodeId).toBe(rw.diagnostic.nodeId);
      }
    }
    this.assertEqualState('loadRaw');
    return rw;
  }

  load(
    netlist: FlattenedNetlist,
    mode: LoadNetlistMode = 'coldReset',
    held: readonly ComponentId[] = [],
  ) {
    return this.loadRaw(JSON.stringify(netlist), mode, held);
  }

  poke(id: ComponentId, kind: InputKind, value: number, label = 'poke'): boolean {
    const rw = this.wasm.applyInputPoke(id, kind, value);
    const rm = this.mock.applyInputPoke(id, kind, value);
    expect(rm).toBe(rw);
    this.assertEqualState(label);
    return rw;
  }

  stepTick(label = 'stepTick'): bigint {
    const tw = this.wasm.stepSingleTick();
    const tm = this.mock.stepSingleTick();
    expect(tm).toBe(tw);
    this.assertEqualState(label);
    return tw;
  }

  advanceTicks(ticks: bigint, label = 'advanceTicks'): bigint {
    const tw = this.wasm.advanceTicks(ticks);
    const tm = this.mock.advanceTicks(ticks);
    expect(tm).toBe(tw);
    this.assertEqualState(label);
    return tw;
  }

  stepClockEdge(budget = 1_000_000n, label = 'stepClockEdge') {
    const rw = this.wasm.stepClockEdge(budget);
    const rm = this.mock.stepClockEdge(budget);
    expect(rm).toEqual(rw);
    this.assertEqualState(label);
    return rw;
  }

  reset(held: readonly ComponentId[] = [], label = 'reset') {
    const rw = this.wasm.reset(held);
    const rm = this.mock.reset(held);
    expect(rm).toEqual(rw);
    this.assertEqualState(label);
  }

  copyMemorySlice(componentId: ComponentId, offset: number, length: number, label = 'copyMem') {
    const outW = new Uint8Array(length);
    const outM = new Uint8Array(length);
    const rw = this.wasm.copyMemorySlice(componentId, offset, outW);
    const rm = this.mock.copyMemorySlice(componentId, offset, outM);
    expect(rm.ok, `${label}: ok`).toBe(rw.ok);
    if (!rw.ok && !rm.ok) {
      expect(rm.code, `${label}: code`).toBe(rw.code);
    } else {
      expect(outM, `${label}: bytes`).toEqual(outW);
    }
    this.assertEqualState(label);
    return { res: rw, data: outW };
  }

  writeMemorySlice(componentId: ComponentId, offset: number, data: Uint8Array, label = 'writeMem') {
    const rw = this.wasm.writeMemorySlice(componentId, offset, data);
    const rm = this.mock.writeMemorySlice(componentId, offset, data);
    expect(rm.ok, `${label}: ok`).toBe(rw.ok);
    if (!rw.ok && !rm.ok) {
      expect(rm.code, `${label}: code`).toBe(rw.code);
    }
    this.assertEqualState(label);
    return rw;
  }

  takeAndAssertDirtyVram(context: string): readonly number[] {
    const descs = this.wasm.getVramDescriptors();
    const wSlices = descs.map((d) => new Uint8Array(d.byteLength));
    const mSlices = descs.map((d) => new Uint8Array(d.byteLength));
    const wDirty: number[] = [];
    const mDirty: number[] = [];
    const wCount = this.wasm.copyDirtyVramTo(wSlices, (slot) => wDirty.push(slot));
    const mCount = this.mock.copyDirtyVramTo(mSlices, (slot) => mDirty.push(slot));
    expect(mCount, `${context}: dirty vramCount`).toBe(wCount);
    expect(mDirty, `${context}: dirty slots`).toEqual(wDirty);
    for (const slot of wDirty) {
      expect(mSlices[slot], `${context}: dirty slice ${slot}`).toEqual(wSlices[slot]);
    }
    return wDirty;
  }

  snapshotWasm(): Uint8Array {
    const buf = new Uint8Array(this.wasm.getNodeCount());
    this.wasm.copyNodeStatesTo(buf);
    return buf;
  }

  assertEqualState(context: string): void {
    expect(this.mock.getCurrentTick(), `${context}: tick`).toBe(this.wasm.getCurrentTick());
    expect(this.mock.getNodeCount(), `${context}: nodeCount`).toBe(this.wasm.getNodeCount());
    expect(this.mock.getNetlistGeneration(), `${context}: netlistGen`).toBe(
      this.wasm.getNetlistGeneration(),
    );

    const n = this.wasm.getNodeCount();
    const bw = new Uint8Array(n);
    const bm = new Uint8Array(n);
    this.wasm.copyNodeStatesTo(bw);
    this.mock.copyNodeStatesTo(bm);
    expect(bm, `${context}: nodeStates`).toEqual(bw);

    const wVramDescs = this.wasm.getVramDescriptors();
    const mVramDescs = this.mock.getVramDescriptors();
    expect(mVramDescs, `${context}: vramDescriptors`).toEqual(wVramDescs);
    if (wVramDescs.length > 0) {
      const wAll = wVramDescs.map((d) => new Uint8Array(d.byteLength));
      const mAll = mVramDescs.map((d) => new Uint8Array(d.byteLength));
      expect(this.mock.copyAllVramTo(mAll)).toBe(this.wasm.copyAllVramTo(wAll));
      for (let slot = 0; slot < wVramDescs.length; slot++) {
        expect(mAll[slot], `${context}: all vram slot ${slot}`).toEqual(wAll[slot]);
      }
    }
  }
}

describe('WasmSimBackend vs MockSimBackend differential parity (COMP-011..COMP-021)', () => {
  const harnesses: DifferentialHarness[] = [];

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()?.dispose();
    }
  });

  const makeHarness = (): DifferentialHarness => {
    const h = new DifferentialHarness();
    harnesses.push(h);
    return h;
  };

  it('matches validation error codes and diagnostic fields across COMP-011..021 and io_input_8.params', () => {
    const h = makeHarness();

    // Invalid pin arity
    h.loadRaw(
      JSON.stringify({
        schemaVersion: 1,
        netlistGeneration: 1,
        nodeCount: 20,
        components: [
          {
            id: 1,
            typeId: 'arith_adder_8',
            inputs: pins(0, 16), // missing cin
            outputs: pins(0, 9),
            params: {},
          },
        ],
      }),
    );

    // UnsupportedBitWidth at high pin index 8
    h.loadRaw(
      JSON.stringify({
        schemaVersion: 1,
        netlistGeneration: 1,
        nodeCount: 20,
        components: [
          {
            id: 1,
            typeId: 'seq_latch_8',
            inputs: [...pins(0, 8), { bitWidth: 2, nodes: [0, 1] }],
            outputs: pins(9, 8),
            params: {},
          },
        ],
      }),
    );

    // NodeOutOfBounds with -1 and 1e20 (both omit nodeId) vs valid u32 out of bounds (includes nodeId)
    for (const badNode of [-1, 1e20, 20]) {
      h.loadRaw(
        JSON.stringify({
          schemaVersion: 1,
          netlistGeneration: 1,
          nodeCount: 10,
          components: [
            {
              id: 1,
              typeId: 'io_scope_8',
              inputs: [...pins(0, 7), { bitWidth: 1, nodes: [badNode] }],
              outputs: [],
              params: {},
            },
          ],
        }),
      );
    }

    // MultiDriverNode self-contention on multi-output component
    h.loadRaw(
      JSON.stringify({
        schemaVersion: 1,
        netlistGeneration: 1,
        nodeCount: 3,
        components: [
          {
            id: 1,
            typeId: 'ff_d',
            inputs: [pin(0), pin(1)],
            outputs: [pin(2), pin(2)],
            params: {},
          },
        ],
      }),
    );

    // io_input_8.params invalid shapes and values
    for (const badParams of [null, [], 'bad', 123]) {
      h.loadRaw(
        JSON.stringify({
          schemaVersion: 1,
          netlistGeneration: 1,
          nodeCount: 8,
          components: [
            {
              id: 1,
              typeId: 'io_input_8',
              inputs: [],
              outputs: pins(0, 8),
              params: badParams,
            },
          ],
        }),
      );
    }

    for (const badVal of [-1, 256, 1.5, null, 1e20, '42', true, [], {}]) {
      h.loadRaw(
        JSON.stringify({
          schemaVersion: 1,
          netlistGeneration: 1,
          nodeCount: 8,
          components: [
            {
              id: 1,
              typeId: 'io_input_8',
              inputs: [],
              outputs: pins(0, 8),
              params: { value: badVal },
            },
          ],
        }),
      );
    }

    // Valid io_input_8.params variants
    for (const rawComp of [
      { id: 1, typeId: 'io_input_8', inputs: [], outputs: pins(0, 8) },
      { id: 1, typeId: 'io_input_8', inputs: [], outputs: pins(0, 8), params: {} },
      { id: 1, typeId: 'io_input_8', inputs: [], outputs: pins(0, 8), params: { value: 0 } },
      { id: 1, typeId: 'io_input_8', inputs: [], outputs: pins(0, 8), params: { value: 255 } },
    ]) {
      const r = h.loadRaw(
        JSON.stringify({
          schemaVersion: 1,
          netlistGeneration: 1,
          nodeCount: 8,
          components: [rawComp],
        }),
      );
      expect(r.ok).toBe(true);
    }
  });

  it('matches flip-flops (ff_d, ff_sr, ff_jk, ff_t) including Tick 0->1 settling, SR Hold, and clock fast-forward guard', () => {
    const h = makeHarness();
    // Nodes:
    // 0: clk (io_clock halfPeriod=1000)
    // 1: in0 (d / s / j / t) switch
    // 2: in1 (r / k) switch
    // 3,4: ff_d (q, q_bar)
    // 5,6: ff_sr (q, q_bar)
    // 7,8: ff_jk (q, q_bar)
    // 9,10: ff_t (q, q_bar)
    const netlist: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 1,
      nodeCount: 11,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_clock',
          inputs: [],
          outputs: [pin(0)],
          params: { halfPeriodTicks: 1000 },
        },
        {
          id: asComponentId(2),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(1)],
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(3),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(2)],
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(4),
          typeId: 'ff_d',
          inputs: [pin(1), pin(0)],
          outputs: [pin(3), pin(4)],
          params: {},
        },
        {
          id: asComponentId(5),
          typeId: 'ff_sr',
          inputs: [pin(1), pin(0), pin(2)],
          outputs: [pin(5), pin(6)],
          params: {},
        },
        {
          id: asComponentId(6),
          typeId: 'ff_jk',
          inputs: [pin(1), pin(0), pin(2)],
          outputs: [pin(7), pin(8)],
          params: {},
        },
        {
          id: asComponentId(7),
          typeId: 'ff_t',
          inputs: [pin(1), pin(0)],
          outputs: [pin(9), pin(10)],
          params: {},
        },
      ],
    };

    h.load(netlist, 'coldReset');
    // Tick 0 -> 1 settles Q=0, Q_bar=1 on all FFs
    h.stepTick('settle');
    expect(h.snapshotWasm()[4]).toBe(1);
    expect(h.snapshotWasm()[6]).toBe(1);
    expect(h.snapshotWasm()[8]).toBe(1);
    expect(h.snapshotWasm()[10]).toBe(1);

    // Set inputs (1, 0) -> Set on all FFs on rising edge
    h.poke(asComponentId(2), INPUT_KIND_SWITCH_SET, 1);
    h.poke(asComponentId(3), INPUT_KIND_SWITCH_SET, 0);
    h.stepClockEdge(1_000_000n, 'rising edge 1');
    h.stepTick('ff propagate 1');
    expect(h.snapshotWasm()[3]).toBe(1); // D=1 -> Q=1
    expect(h.snapshotWasm()[5]).toBe(1); // SR(1,0) -> Q=1
    expect(h.snapshotWasm()[7]).toBe(1); // JK(1,0) -> Q=1
    expect(h.snapshotWasm()[9]).toBe(1); // T=1 -> toggle 0->1

    // Falling edge (1 -> 0): test fast-forward guard (must NOT miss next rising edge!)
    h.stepClockEdge(1_000_000n, 'falling edge 1');

    // Now set (1, 1): ff_d=1, ff_sr=Hold(1), ff_jk=Toggle(0), ff_t=Toggle(0)
    h.poke(asComponentId(3), INPUT_KIND_SWITCH_SET, 1);
    h.stepClockEdge(1_000_000n, 'rising edge 2 (after falling edge guard)');
    h.stepTick('ff propagate 2');
    const snap2 = h.snapshotWasm();
    expect(snap2[3]).toBe(1);
    expect(snap2[5]).toBe(1); // SR(1,1) Hold!
    expect(snap2[6]).toBe(0); // Q_bar = !Q
    expect(snap2[7]).toBe(0); // JK(1,1) Toggle!
    expect(snap2[9]).toBe(0); // T=1 Toggle!

    // Initial rising edge at Tick(0) when clk starts High via switch
    const tick0ClkNetlist: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 2,
      nodeCount: 4,
      components: [
        {
          id: asComponentId(10),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(0)],
          params: { defaultState: 1 },
        },
        {
          id: asComponentId(11),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(1)],
          params: { defaultState: 1 },
        },
        {
          id: asComponentId(12),
          typeId: 'ff_d',
          inputs: [pin(0), pin(1)],
          outputs: [pin(2), pin(3)],
          params: {},
        },
      ],
    };
    h.load(tick0ClkNetlist, 'coldReset');
    h.stepTick('tick0 rising edge');
    expect(h.snapshotWasm()[2]).toBe(1);
    expect(h.snapshotWasm()[3]).toBe(0);
  });

  it('matches seq_latch_8, seq_counter_8 (async rst + mod-256 wrap), arith_adder_8, io_input_8, and observers', () => {
    const h = makeHarness();
    // Nodes:
    // 0..7:   io_input_8 #1 (A)
    // 8..15:  io_input_8 #2 (B)
    // 16:     io_switch #3 (en for latch8)
    // 17:     io_clock #4 (clk for counter8, halfPeriod=10)
    // 18:     io_switch #5 (rst for counter8)
    // 19:     io_switch #6 (cin for adder8)
    // 20..27: seq_latch_8 #7 outputs -> io_scope_8 #10
    // 28..35: seq_counter_8 #8 outputs -> io_7seg #11
    // 36..43: arith_adder_8 #9 sum0..7 -> io_color_led #12
    // 44:     arith_adder_8 #9 cout
    const netlist: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 1,
      nodeCount: 45,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(0, 8),
          params: { value: 0xaa },
        },
        {
          id: asComponentId(2),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(8, 8),
          params: { value: 0x55 },
        },
        {
          id: asComponentId(3),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(16)],
          params: { defaultState: 1 },
        },
        {
          id: asComponentId(4),
          typeId: 'io_clock',
          inputs: [],
          outputs: [pin(17)],
          params: { halfPeriodTicks: 10 },
        },
        {
          id: asComponentId(5),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(18)],
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(6),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(19)],
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(7),
          typeId: 'seq_latch_8',
          inputs: [...pins(0, 8), pin(16)],
          outputs: pins(20, 8),
          params: {},
        },
        {
          id: asComponentId(8),
          typeId: 'seq_counter_8',
          inputs: [pin(17), pin(18)],
          outputs: pins(28, 8),
          params: {},
        },
        {
          id: asComponentId(9),
          typeId: 'arith_adder_8',
          inputs: [...pins(0, 8), ...pins(8, 8), pin(19)],
          outputs: [...pins(36, 8), pin(44)],
          params: {},
        },
        {
          id: asComponentId(10),
          typeId: 'io_scope_8',
          inputs: pins(20, 8),
          outputs: [],
          params: {},
        },
        {
          id: asComponentId(11),
          typeId: 'io_7seg',
          inputs: pins(28, 8),
          outputs: [],
          params: {},
        },
        {
          id: asComponentId(12),
          typeId: 'io_color_led',
          inputs: pins(36, 8),
          outputs: [],
          params: {},
        },
      ],
    };

    h.load(netlist, 'coldReset');
    h.stepTick('initial settle');
    let snap = h.snapshotWasm();
    expect(readByteFromNodes(snap, 20)).toBe(0xaa);
    expect(readByteFromNodes(snap, 36)).toBe(0xff); // 0xaa + 0x55 + 0 = 0xff
    expect(snap[44]).toBe(0);

    // Disable latch, change A to 255, enable cin=1 -> adder = 255 + 0x55 + 1 = 0x155 -> sum=0x55, cout=1
    h.poke(asComponentId(3), INPUT_KIND_SWITCH_SET, 0);
    h.poke(asComponentId(1), INPUT_KIND_BYTE_SET, 255);
    h.poke(asComponentId(6), INPUT_KIND_SWITCH_SET, 1);
    h.stepTick('adder overflow & latch hold');
    snap = h.snapshotWasm();
    expect(readByteFromNodes(snap, 20)).toBe(0xaa); // latch held!
    expect(readByteFromNodes(snap, 36)).toBe(0x55);
    expect(snap[44]).toBe(1);

    // Test 255 + 255 + 1 = 255, cout = 1
    h.poke(asComponentId(2), INPUT_KIND_BYTE_SET, 255);
    h.stepTick('adder 255+255+1');
    snap = h.snapshotWasm();
    expect(readByteFromNodes(snap, 36)).toBe(255);
    expect(snap[44]).toBe(1);

    // Advance counter across 256 rising edges (512 half-periods * 10 ticks = 5120 ticks)
    // First advance to 255 counts: 255 full periods = 255 * 20 = 5100 ticks (after initial tick 1, clock edge at 10)
    h.advanceTicks(5099n, 'counter to 255');
    snap = h.snapshotWasm();
    expect(readByteFromNodes(snap, 28)).toBe(255);

    // One more rising edge wraps 255 -> 0
    h.stepClockEdge(1_000_000n, 'counter wrap rising edge');
    h.stepTick('counter wrap settle');
    expect(readByteFromNodes(h.snapshotWasm(), 28)).toBe(0);

    // Count up to 3, then test async rst priority over simultaneous rising clock edge & prev_clk tracking
    for (let c = 0; c < 3; c++) {
      h.stepClockEdge(); // falling
      h.stepClockEdge(); // rising
      h.stepTick();
    }
    expect(readByteFromNodes(h.snapshotWasm(), 28)).toBe(3);

    // Bring clock to falling edge (clk=0), step to rising edge (clk=1) while rst=1,
    // evaluate 1 tick with simultaneous rst=1 & clk=1, then release rst while clk stays 1.
    h.stepClockEdge(1_000_000n, 'counter falling edge');
    h.advanceTicks(9n, 'right before rising edge');
    h.poke(asComponentId(5), INPUT_KIND_SWITCH_SET, 1);
    h.stepTick('rst=1 as clk toggles 0->1');
    expect(h.snapshotWasm()[17]).toBe(1); // clk is now 1
    h.stepTick('evaluate counter with rst=1 and clk=1 (prevClk updates to 1)');
    expect(readByteFromNodes(h.snapshotWasm(), 28)).toBe(0);

    // Release rst while clk is STILL 1 -> must NOT increment because prevClk was updated to 1!
    h.poke(asComponentId(5), INPUT_KIND_SWITCH_SET, 0);
    h.stepTick('release rst while clk=1');
    expect(readByteFromNodes(h.snapshotWasm(), 28)).toBe(0);

    // PreserveState migration: edit io_input_8 #1 value param (255 -> 12) and keep #2 (0x55) untouched
    const editedNetlist: FlattenedNetlist = {
      ...netlist,
      netlistGeneration: 2,
      components: netlist.components.map((c) =>
        c.id === asComponentId(1) && c.typeId === 'io_input_8'
          ? { ...c, params: { value: 12 } }
          : c,
      ),
    };
    h.load(editedNetlist, 'preserveState');
    snap = h.snapshotWasm();
    expect(readByteFromNodes(snap, 0)).toBe(12); // Inspector value edit updated live output
    expect(readByteFromNodes(snap, 8)).toBe(255); // Actuated #2 preserved
    expect(readByteFromNodes(snap, 20)).toBe(0xaa); // Latch preserved

    // Reject invalid poke kinds / targets / values identically
    expect(h.poke(asComponentId(1), INPUT_KIND_SWITCH_SET, 1, 'switch on input8')).toBe(false);
    expect(h.poke(asComponentId(3), INPUT_KIND_BYTE_SET, 42, 'byte on switch')).toBe(false);
    expect(h.poke(asComponentId(3), INPUT_KIND_SWITCH_SET, 2, 'invalid level=2')).toBe(false);
    expect(h.poke(asComponentId(3), INPUT_KIND_BUTTON_SET, 2, 'invalid button level=2')).toBe(
      false,
    );
    expect(h.poke(asComponentId(10), INPUT_KIND_BYTE_SET, 1, 'byte on observer')).toBe(false);

    // Reset restores io_input_8 to params.value
    h.reset([], 'cold reset');
    snap = h.snapshotWasm();
    expect(readByteFromNodes(snap, 0)).toBe(12);
    expect(readByteFromNodes(snap, 8)).toBe(0x55);
  });

  it('matches SimEngine and MockSimEngine clock global-Tick(0) synchronization across live creation, type-swap, period edit, downstream propagation, large bigint ticks, and Reset', () => {
    const h = makeHarness();

    // 1. Start with clockA (id=1, H=10, node 0) + io_led (id=10) and advance to T=13 (High, rem=7)
    const net1: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 1,
      nodeCount: 7,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_clock',
          inputs: [],
          outputs: [pin(0)],
          params: { halfPeriodTicks: 10 },
        },
        {
          id: asComponentId(10),
          typeId: 'io_led',
          inputs: [pin(0)],
          outputs: [],
          params: {},
        },
      ],
    };
    h.load(net1, 'coldReset');
    h.advanceTicks(13n, 'advance to T=13');
    expect(h.snapshotWasm()[0]).toBe(1);

    // 2. PreserveState at T=13: add clockB (id=2, H=10, node 1), gate_not(clkB -> node 2),
    // switch(id=5, default=1 -> node 3), ff_d(d=switch, clk=clkB -> q=4, q_bar=5), and gate_and(clkB, sw -> node 6)
    const net2: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 2,
      nodeCount: 7,
      components: [
        ...net1.components,
        {
          id: asComponentId(2),
          typeId: 'io_clock',
          inputs: [],
          outputs: [pin(1)],
          params: { halfPeriodTicks: 10 },
        },
        {
          id: asComponentId(3),
          typeId: 'gate_not',
          inputs: [pin(1)],
          outputs: [pin(2)],
          params: {},
        },
        {
          id: asComponentId(5),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(3)],
          params: { defaultState: 1 },
        },
        {
          id: asComponentId(4),
          typeId: 'ff_d',
          inputs: [pin(3), pin(1)],
          outputs: [pin(4), pin(5)],
          params: {},
        },
        {
          id: asComponentId(6),
          typeId: 'gate_and',
          inputs: [pin(1), pin(3)],
          outputs: [pin(6)],
          params: {},
        },
      ],
    };
    h.load(net2, 'preserveState');
    expect(h.snapshotWasm()[1]).toBe(1); // clockB immediately High

    h.stepTick('downstream propagation at T=14');
    let snap = h.snapshotWasm();
    expect(snap[2]).toBe(0); // gate_not(1) = 0
    expect(snap[4]).toBe(1); // ff_d captured D=1
    expect(snap[6]).toBe(1); // gate_and(1, 1) = 1

    // Step to next edge T=20: both clockA and clockB fall 1->0 simultaneously
    h.stepClockEdge(100n, 'edge at T=20');
    snap = h.snapshotWasm();
    expect(h.wasm.getCurrentTick()).toBe(20n);
    expect(snap[0]).toBe(0);
    expect(snap[1]).toBe(0);

    // 3. Advance to T=25 (even half-cycle -> Low), type-swap switch id=5 -> io_clock(H=10, node 3)
    h.advanceTicks(5n, 'advance to T=25');
    const net3: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 3,
      nodeCount: 7,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_clock',
          inputs: [],
          outputs: [pin(0)],
          params: { halfPeriodTicks: 10 },
        },
        {
          id: asComponentId(2),
          typeId: 'io_clock',
          inputs: [],
          outputs: [pin(1)],
          params: { halfPeriodTicks: 10 },
        },
        {
          id: asComponentId(5),
          typeId: 'io_clock',
          inputs: [],
          outputs: [pin(3)],
          params: { halfPeriodTicks: 10 },
        },
      ],
    };
    h.load(net3, 'preserveState');
    expect(h.snapshotWasm()[3]).toBe(0);
    h.stepClockEdge(100n, 'rising edge at T=30');
    snap = h.snapshotWasm();
    expect(snap[0]).toBe(1);
    expect(snap[1]).toBe(1);
    expect(snap[3]).toBe(1);

    // 4. Delete clockB (id=2) at T=32, advance to T=42, edit surviving clockA (10 -> 3) AND undo-restore clockB (H=10) at T=47
    h.advanceTicks(2n, 'advance to T=32');
    h.load(
      {
        schemaVersion: 1,
        netlistGeneration: 4,
        nodeCount: 7,
        components: net3.components.filter((c) => c.id !== asComponentId(2)),
      },
      'preserveState',
    );
    h.advanceTicks(10n, 'advance to T=42');
    // Shorten surviving clockA (H=10 -> 3, keeps Low, clamps rem=8 -> 3)
    h.load(
      {
        schemaVersion: 1,
        netlistGeneration: 5,
        nodeCount: 7,
        components: [
          {
            id: asComponentId(1),
            typeId: 'io_clock',
            inputs: [],
            outputs: [pin(0)],
            params: { halfPeriodTicks: 3 },
          },
          {
            id: asComponentId(5),
            typeId: 'io_clock',
            inputs: [],
            outputs: [pin(3)],
            params: { halfPeriodTicks: 10 },
          },
        ],
      },
      'preserveState',
    );
    h.advanceTicks(5n, 'advance to T=47');
    // Undo-restore clockB (id=2, H=10) at T=47 -> 47/10=4 (Low), rem=3 -> edge at T=50
    h.load(
      {
        schemaVersion: 1,
        netlistGeneration: 6,
        nodeCount: 7,
        components: [
          {
            id: asComponentId(1),
            typeId: 'io_clock',
            inputs: [],
            outputs: [pin(0)],
            params: { halfPeriodTicks: 3 },
          },
          {
            id: asComponentId(2),
            typeId: 'io_clock',
            inputs: [],
            outputs: [pin(1)],
            params: { halfPeriodTicks: 10 },
          },
          {
            id: asComponentId(5),
            typeId: 'io_clock',
            inputs: [],
            outputs: [pin(3)],
            params: { halfPeriodTicks: 10 },
          },
        ],
      },
      'preserveState',
    );
    for (let i = 0; i < 6; i++) {
      h.stepClockEdge(100n, `edge ${i}`);
      h.stepTick(`settle ${i}`);
    }

    // Reset aligns all clocks to Tick(0) identically
    h.reset([], 'cold reset');
    for (let i = 0; i < 12; i++) {
      h.stepTick(`post-reset ${i}`);
    }

    // 5. Large bigint/u64 tick jump (> Number.MAX_SAFE_INTEGER) before preserveState clock insertion
    const emptyNet: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 7,
      nodeCount: 2,
      components: [],
    };
    h.load(emptyNet, 'coldReset');
    h.advanceTicks(9_007_199_254_741_003n, 'big jump > 2^53');
    h.load(
      {
        schemaVersion: 1,
        netlistGeneration: 8,
        nodeCount: 2,
        components: [
          {
            id: asComponentId(70),
            typeId: 'io_clock',
            inputs: [],
            outputs: [pin(0)],
            params: { halfPeriodTicks: 10 },
          },
          {
            id: asComponentId(71),
            typeId: 'io_clock',
            inputs: [],
            outputs: [pin(1)],
            params: { halfPeriodTicks: 11 },
          },
        ],
      },
      'preserveState',
    );
    for (let i = 0; i < 15; i++) {
      h.stepTick(`post-big-jump ${i}`);
    }
  });

  it('matches mem_rw_64k parameter validation errors and out-of-order disjoint chunks', () => {
    const h = makeHarness();

    const badMemVariants: unknown[] = [
      null,
      [],
      'bad',
      { readOnly: 'true' },
      { readOnly: null },
      { initialChunks: 'not-arr' },
      { initialChunks: [null] },
      { initialChunks: [{ offset: -1, dataB64: 'QQ==' }] },
      { initialChunks: [{ offset: 65_536, dataB64: 'QQ==' }] },
      { initialChunks: [{ offset: 0, dataB64: '' }] },
      { initialChunks: [{ offset: 0, dataB64: 'QQ' }] }, // unpadded
      { initialChunks: [{ offset: 0, dataB64: 'QR==' }] }, // non-zero trailing pad bits
      { initialChunks: [{ offset: 65_535, dataB64: 'QUI=' }] }, // > 65536
      {
        initialChunks: [
          { offset: 10, dataB64: 'QUI=' },
          { offset: 11, dataB64: 'QUI=' },
        ],
      },
    ];
    for (const badParams of badMemVariants) {
      const r = h.loadRaw(
        JSON.stringify({
          schemaVersion: 1,
          netlistGeneration: 1,
          nodeCount: 34,
          components: [
            {
              id: 1,
              typeId: 'mem_rw_64k',
              inputs: pins(0, 26),
              outputs: pins(26, 8),
              params: badParams,
            },
          ],
        }),
      );
      expect(r.ok).toBe(false);
    }

    // Out-of-order disjoint chunks accepted identically
    const good = h.loadRaw(
      JSON.stringify({
        schemaVersion: 1,
        netlistGeneration: 2,
        nodeCount: 34,
        components: [
          {
            id: 1,
            typeId: 'mem_rw_64k',
            inputs: pins(0, 26),
            outputs: pins(26, 8),
            params: {
              initialChunks: [
                { offset: 20, dataB64: 'QUI=' },
                { offset: 0, dataB64: 'Q0Q=' },
              ],
            },
          },
        ],
      }),
    );
    expect(good.ok).toBe(true);
    expect([...h.copyMemorySlice(asComponentId(1), 0, 2).data]).toEqual([0x43, 0x44]);
    expect([...h.copyMemorySlice(asComponentId(1), 20, 2).data]).toEqual([0x41, 0x42]);
  });

  it('matches wide gates (and_4/8, nor_4/8, xnor) and all 5 multiplexers including Tick 0->1 settling and PreserveState', () => {
    const h = makeHarness();
    // Nodes:
    // 0..7: in_a, 8..15: in_b, 16..19: in_c4, 20..23: in_d4
    // 24: sel0, 25: sel1
    // 26: and4, 27: and8, 28: nor4, 29: nor8, 30: xnor
    // 31: mux2_1, 32..35: mux2_4, 36..43: mux2_8, 44: mux4_1, 45..48: mux4_4
    const net: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 1,
      nodeCount: 49,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(0, 8),
          params: { value: 0x00 },
        },
        {
          id: asComponentId(2),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(8, 8),
          params: { value: 0xa5 },
        },
        {
          id: asComponentId(3),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(16, 8),
          params: { value: 0x3c }, // c4=0xC, d4=0x3
        },
        {
          id: asComponentId(4),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(24)],
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(5),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(25)],
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(6),
          typeId: 'gate_and_4',
          inputs: pins(0, 4),
          outputs: [pin(26)],
          params: {},
        },
        {
          id: asComponentId(7),
          typeId: 'gate_and_8',
          inputs: pins(0, 8),
          outputs: [pin(27)],
          params: {},
        },
        {
          id: asComponentId(8),
          typeId: 'gate_nor_4',
          inputs: pins(0, 4),
          outputs: [pin(28)],
          params: {},
        },
        {
          id: asComponentId(9),
          typeId: 'gate_nor_8',
          inputs: pins(0, 8),
          outputs: [pin(29)],
          params: {},
        },
        {
          id: asComponentId(10),
          typeId: 'gate_xnor',
          inputs: [pin(24), pin(25)],
          outputs: [pin(30)],
          params: {},
        },
        {
          id: asComponentId(11),
          typeId: 'mux_2to1_1',
          inputs: [pin(0), pin(8), pin(24)],
          outputs: [pin(31)],
          params: {},
        },
        {
          id: asComponentId(12),
          typeId: 'mux_2to1_4',
          inputs: [...pins(0, 4), ...pins(8, 4), pin(24)],
          outputs: pins(32, 4),
          params: {},
        },
        {
          id: asComponentId(13),
          typeId: 'mux_2to1_8',
          inputs: [...pins(0, 8), ...pins(8, 8), pin(24)],
          outputs: pins(36, 8),
          params: {},
        },
        {
          id: asComponentId(14),
          typeId: 'mux_4to1_1',
          inputs: [pin(0), pin(8), pin(16), pin(20), pin(24), pin(25)],
          outputs: [pin(44)],
          params: {},
        },
        {
          id: asComponentId(15),
          typeId: 'mux_4to1_4',
          inputs: [...pins(0, 4), ...pins(8, 4), ...pins(16, 4), ...pins(20, 4), pin(24), pin(25)],
          outputs: pins(45, 4),
          params: {},
        },
      ],
    };

    h.load(net, 'coldReset');
    // Tick 0 -> 1 settles nor4, nor8, xnor to 1!
    h.stepTick('tick 0->1 settle');
    let snap = h.snapshotWasm();
    expect(snap[28]).toBe(1);
    expect(snap[29]).toBe(1);
    expect(snap[30]).toBe(1);

    // Test all 4 mux4 select combinations + wide gates with 0x0f and 0xff
    h.poke(asComponentId(1), INPUT_KIND_BYTE_SET, 0x0f);
    h.poke(asComponentId(4), INPUT_KIND_SWITCH_SET, 1);
    h.poke(asComponentId(5), INPUT_KIND_SWITCH_SET, 0);
    h.stepTick('sel=01, a=0x0f');
    snap = h.snapshotWasm();
    expect(snap[26]).toBe(1); // and4(0x0f)=1
    expect(snap[27]).toBe(0); // and8(0x0f)=0
    expect(snap[28]).toBe(0); // nor4(0x0f)=0
    expect(snap[30]).toBe(0); // xnor(1,0)=0
    expect(readByteFromNodes(snap, 32, 4)).toBe(0x05);
    expect(readByteFromNodes(snap, 36, 8)).toBe(0xa5);
    expect(readByteFromNodes(snap, 45, 4)).toBe(0x05);

    h.poke(asComponentId(1), INPUT_KIND_BYTE_SET, 0xff);
    h.poke(asComponentId(4), INPUT_KIND_SWITCH_SET, 0);
    h.poke(asComponentId(5), INPUT_KIND_SWITCH_SET, 1);
    h.stepTick('sel=10, a=0xff');
    snap = h.snapshotWasm();
    expect(snap[27]).toBe(1); // and8(0xff)=1
    expect(readByteFromNodes(snap, 45, 4)).toBe(0x0c);

    h.poke(asComponentId(4), INPUT_KIND_SWITCH_SET, 1);
    h.poke(asComponentId(5), INPUT_KIND_SWITCH_SET, 1);
    h.stepTick('sel=11');
    snap = h.snapshotWasm();
    expect(snap[30]).toBe(1); // xnor(1,1)=1
    expect(readByteFromNodes(snap, 45, 4)).toBe(0x03);

    // PreserveState keeps outputs cleanly
    h.load({ ...net, netlistGeneration: 2 }, 'preserveState');
    expect(h.wasm.stepSingleTick()).toBe(h.mock.stepSingleTick());
    h.assertEqualState('post-preserveState tick');
  });

  it('matches seq_roll_latch_8 across load, circular/thru_c roll left/right, async rst + prev_clk guard, PreserveState, and Reset', () => {
    const h = makeHarness();
    // Nodes: 0..7 d, 8 load, 9 dir, 10 cin, 11 thru_c, 12 clk, 13 rst, 14..21 q, 22 cout
    const net: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 1,
      nodeCount: 23,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(0, 8),
          params: { value: 0x81 },
        },
        {
          id: asComponentId(2),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(8)], // load
          params: { defaultState: 1 },
        },
        {
          id: asComponentId(3),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(9)], // dir
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(4),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(10)], // cin
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(5),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(11)], // thru_c
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(6),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(12)], // clk
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(7),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(13)], // rst
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(8),
          typeId: 'seq_roll_latch_8',
          inputs: [...pins(0, 8), pin(8), pin(9), pin(10), pin(11), pin(12), pin(13)],
          outputs: pins(14, 9),
          params: {},
        },
      ],
    };

    const pulseClk = (label: string) => {
      h.poke(asComponentId(6), INPUT_KIND_SWITCH_SET, 1, `${label} rise`);
      h.stepTick(`${label} rise eval`);
      h.poke(asComponentId(6), INPUT_KIND_SWITCH_SET, 0, `${label} fall`);
      h.stepTick(`${label} fall eval`);
    };

    h.load(net, 'coldReset');
    // Parallel load 0x81
    pulseClk('load');
    expect(readByteFromNodes(h.snapshotWasm(), 14)).toBe(0x81);
    expect(h.snapshotWasm()[22]).toBe(0);

    // Circular Roll Left (load=0, dir=0, thru_c=0): 0x81 -> 0x03, cout=1
    h.poke(asComponentId(2), INPUT_KIND_SWITCH_SET, 0);
    pulseClk('rol circular');
    expect(readByteFromNodes(h.snapshotWasm(), 14)).toBe(0x03);
    expect(h.snapshotWasm()[22]).toBe(1);

    // Roll Right through carry (dir=1, thru_c=1, cin=0): 0x03 -> 0x01, cout=1
    h.poke(asComponentId(3), INPUT_KIND_SWITCH_SET, 1);
    h.poke(asComponentId(5), INPUT_KIND_SWITCH_SET, 1);
    h.poke(asComponentId(4), INPUT_KIND_SWITCH_SET, 0);
    pulseClk('ror thru_c');
    expect(readByteFromNodes(h.snapshotWasm(), 14)).toBe(0x01);
    expect(h.snapshotWasm()[22]).toBe(1);

    // PreserveState keeps storedValue & cout
    h.load({ ...net, netlistGeneration: 2 }, 'preserveState');
    expect(readByteFromNodes(h.snapshotWasm(), 14)).toBe(0x01);
    expect(h.snapshotWasm()[22]).toBe(1);

    // Async rst=1 while clk rises 0->1 clears state AND updates prev_clk so releasing rst while clk=1 does not roll
    h.poke(asComponentId(7), INPUT_KIND_SWITCH_SET, 1);
    h.poke(asComponentId(6), INPUT_KIND_SWITCH_SET, 1);
    h.stepTick('rst with clk=1');
    expect(readByteFromNodes(h.snapshotWasm(), 14)).toBe(0x00);
    expect(h.snapshotWasm()[22]).toBe(0);
    h.poke(asComponentId(7), INPUT_KIND_SWITCH_SET, 0);
    h.stepTick('release rst while clk=1');
    expect(readByteFromNodes(h.snapshotWasm(), 14)).toBe(0x00);

    h.reset([], 'cold reset');
    expect(readByteFromNodes(h.snapshotWasm(), 14)).toBe(0x00);
  });

  it('matches arith_alu_8 across all 8 opcodes, boundary inputs, Z/C/N/V flags, Tick 0->1 zero=1, and PreserveState', () => {
    const h = makeHarness();
    // Nodes: 0..7 A, 8..15 B, 16..23 OP (uses 16..18), 24..35 ALU outputs
    const net: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 1,
      nodeCount: 36,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(0, 8),
          params: { value: 0 },
        },
        {
          id: asComponentId(2),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(8, 8),
          params: { value: 0 },
        },
        {
          id: asComponentId(3),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(16, 8),
          params: { value: 0 },
        },
        {
          id: asComponentId(4),
          typeId: 'arith_alu_8',
          inputs: [...pins(0, 8), ...pins(8, 8), ...pins(16, 3)],
          outputs: pins(24, 12),
          params: {},
        },
      ],
    };

    h.load(net, 'coldReset');
    // Tick 0 -> 1 settles zero = 1 (0 + 0 = 0)
    h.stepTick('tick 0->1 settle');
    expect(h.snapshotWasm()[32]).toBe(1);

    const cases: ReadonlyArray<readonly [number, number, number]> = [
      [0, 0x7f, 0x01], // ADD signed ovf (+127 + 1 = -128)
      [0, 0xff, 0x01], // ADD unsigned carry (255 + 1 = 0, Z=1, C=1)
      [1, 0x00, 0x01], // SUB borrow (0 - 1 = 0xff, C=1, N=1)
      [1, 0x80, 0x01], // SUB signed ovf (-128 - 1 = +127, V=1)
      [2, 0x81, 0x00], // ROL -> 0x03, C=1
      [3, 0x81, 0x00], // ROR -> 0xc0, C=1, N=1
      [4, 0xaa, 0x0f], // AND -> 0x0a
      [5, 0xaa, 0x05], // OR -> 0xaf
      [6, 0xff, 0xaa], // XOR -> 0x55
      [7, 0x00, 0x00], // NEG(0) -> 0, Z=1, C=0, V=0
      [7, 0x80, 0x00], // NEG(-128) -> 0x80, C=1, N=1, V=1
      [7, 0x01, 0x00], // NEG(1) -> 0xff, C=1, N=1, V=0
    ];
    for (const [op, a, b] of cases) {
      h.poke(asComponentId(1), INPUT_KIND_BYTE_SET, a, `a=${a}`);
      h.poke(asComponentId(2), INPUT_KIND_BYTE_SET, b, `b=${b}`);
      h.poke(asComponentId(3), INPUT_KIND_BYTE_SET, op, `op=${op}`);
      h.stepTick(`alu op=${op} a=${a} b=${b}`);
    }

    h.load({ ...net, netlistGeneration: 2 }, 'preserveState');
    h.stepTick('post-preserve');
  });

  it('matches io_ascii_display, io_dot_matrix_16, and mem_rw_64k across VRAM dirty semantics, RPCs, PreserveState, and Reset', () => {
    const h = makeHarness();
    // Nodes: 0..7 data, 8..15 addrLo, 16 clk, 17 rst, 18 rw/val, 19..26 mem addrHi(0), 27..34 mem dout
    const net: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 1,
      nodeCount: 35,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(0, 8),
          params: { value: 0x20 },
        },
        {
          id: asComponentId(2),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(8, 8),
          params: { value: 0x00 },
        },
        {
          id: asComponentId(3),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(16)], // clk
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(4),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(17)], // rst
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(5),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(18)], // rw / val
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(6),
          typeId: 'io_ascii_display',
          inputs: [...pins(0, 8), pin(16), pin(17)],
          outputs: [],
          params: {},
        },
        {
          id: asComponentId(7),
          typeId: 'io_dot_matrix_16',
          inputs: [...pins(8, 8), pin(18), pin(16), pin(17)],
          outputs: [],
          params: {},
        },
        {
          id: asComponentId(8),
          typeId: 'mem_rw_64k',
          inputs: [...pins(8, 8), ...pins(19, 8), ...pins(0, 8), pin(18), pin(16)],
          outputs: pins(27, 8),
          params: {
            readOnly: false,
            initialChunks: [{ offset: 0, dataB64: encodeBase64(new Uint8Array([0x41, 0x42])) }],
          },
        },
      ],
    };

    const pulseClk = (label: string) => {
      h.poke(asComponentId(3), INPUT_KIND_SWITCH_SET, 1, `${label} rise`);
      h.stepTick(`${label} rise eval`);
      h.poke(asComponentId(3), INPUT_KIND_SWITCH_SET, 0, `${label} fall`);
      h.stepTick(`${label} fall eval`);
    };

    h.load(net, 'coldReset');
    expect(h.takeAndAssertDirtyVram('initial load')).toEqual([0, 1]);

    // Pushing space 0x20 onto all-spaces ASCII & writing 0 to off pixel -> NO dirty flags!
    pulseClk('noop space + zero pixel');
    expect(h.takeAndAssertDirtyVram('no-op mutation')).toEqual([]);

    // 0x00 ASCII no-op
    h.poke(asComponentId(1), INPUT_KIND_BYTE_SET, 0x00);
    pulseClk('0x00 ascii');
    expect(h.takeAndAssertDirtyVram('0x00 ascii')).toEqual([]);

    // Non-printable control byte 0x07 -> pushes '?', and val=1 -> sets pixel[0]=0xff
    h.poke(asComponentId(1), INPUT_KIND_BYTE_SET, 0x07);
    h.poke(asComponentId(5), INPUT_KIND_SWITCH_SET, 1); // rw=1 (mem write), val=1 (dm)
    pulseClk('push 0x07 + dm px0 + mem write');
    expect(h.takeAndAssertDirtyVram('push ? and px0')).toEqual([0, 1]);
    // Redundant pixel[0]=1 + pushing printable 'H' -> only slot 0 dirty!
    h.poke(asComponentId(1), INPUT_KIND_BYTE_SET, 0x48);
    pulseClk('push H + redundant px0');
    expect(h.takeAndAssertDirtyVram('only ascii dirty')).toEqual([0]);

    // Mem write wrote 0x48 to addr 0 with write-through onto dout; verify dout=0x48 immediately and under rw=0
    expect(readByteFromNodes(h.snapshotWasm(), 27)).toBe(0x48);
    h.poke(asComponentId(1), INPUT_KIND_BYTE_SET, 0x00);
    h.poke(asComponentId(5), INPUT_KIND_SWITCH_SET, 0);
    pulseClk('mem read addr 0');
    expect(readByteFromNodes(h.snapshotWasm(), 27)).toBe(0x48);
    expect(h.takeAndAssertDirtyVram('dm px0 cleared')).toEqual([1]);

    // 0xFF clears ASCII screen
    h.poke(asComponentId(1), INPUT_KIND_BYTE_SET, 0xff);
    pulseClk('ascii 0xff clear');
    expect(h.takeAndAssertDirtyVram('ascii clear')).toEqual([0]);

    // Push 'X' and set pixel[0x15]=1, then test PreserveState (updating readOnly=true & initialChunks)
    h.poke(asComponentId(1), INPUT_KIND_BYTE_SET, 0x58);
    h.poke(asComponentId(2), INPUT_KIND_BYTE_SET, 0x15);
    h.poke(asComponentId(5), INPUT_KIND_SWITCH_SET, 1);
    pulseClk('push X + set px 0x15');
    h.takeAndAssertDirtyVram('before preserveState');

    const updatedNet: FlattenedNetlist = {
      ...net,
      netlistGeneration: 2,
      components: net.components.map((c) =>
        c.id === asComponentId(8) && c.typeId === 'mem_rw_64k'
          ? {
              ...c,
              params: {
                readOnly: true,
                initialChunks: [{ offset: 0, dataB64: encodeBase64(new Uint8Array([0xee])) }],
              },
            }
          : c,
      ),
    };
    h.load(updatedNet, 'preserveState');
    expect(h.takeAndAssertDirtyVram('preserveState marks both dirty')).toEqual([0, 1]);
    // Live RAM[0] still 0x48 from earlier write
    expect([...h.copyMemorySlice(asComponentId(8), 0, 1).data]).toEqual([0x48]);

    // Now readOnly=true: sim write on rw=1 ignored, while writeMemorySlice succeeds and syncs dout on next tick!
    h.poke(asComponentId(1), INPUT_KIND_BYTE_SET, 0x99);
    h.poke(asComponentId(2), INPUT_KIND_BYTE_SET, 0x00);
    pulseClk('rom ignores sim write');
    expect([...h.copyMemorySlice(asComponentId(8), 0, 1).data]).toEqual([0x48]);
    h.writeMemorySlice(asComponentId(8), 0, new Uint8Array([0xaa]));
    expect([...h.copyMemorySlice(asComponentId(8), 0, 1).data]).toEqual([0xaa]);
    h.stepTick('sync dout after writeMemorySlice');
    expect(readByteFromNodes(h.snapshotWasm(), 27)).toBe(0xaa);

    // Reset restores updated initialChunks (0xee) and clears displays
    h.reset([], 'reset after preserveState');
    expect(h.takeAndAssertDirtyVram('reset marks both dirty')).toEqual([0, 1]);
    expect([...h.copyMemorySlice(asComponentId(8), 0, 1).data]).toEqual([0xee]);
  });

  it('matches mini SAMPLE-05 (5-primitive combinatorial ROM loop) and mini SAMPLE-06 (MUX Dot Matrix Scanner) traces', () => {
    const h = makeHarness();

    // Mini SAMPLE-05: io_clock -> seq_counter_8 + io_ascii_display; combinatorial mem_rw_64k; gate_and_8(dout) -> counter.rst & ascii.rst
    // Nodes: 0 clk, 2..9 counter q, 10..17 mem dout, 18 and8 out (rst), 19..26 unused addrHi(0), 27..34 unused din(0), 35 unused rw(0), 36 unused clk(0)
    const helloBytes = new TextEncoder().encode('Hello World     ');
    const msg = new Uint8Array(helloBytes.length + 2);
    msg.set(helloBytes, 0);
    msg[helloBytes.length] = 0x00;
    msg[helloBytes.length + 1] = 0xff;

    const sample05Net: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 1,
      nodeCount: 37,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_clock',
          inputs: [],
          outputs: [pin(0)],
          params: { halfPeriodTicks: 10 },
        },
        {
          id: asComponentId(3),
          typeId: 'seq_counter_8',
          inputs: [pin(0), pin(18)],
          outputs: pins(2, 8),
          params: {},
        },
        {
          id: asComponentId(4),
          typeId: 'mem_rw_64k',
          inputs: [...pins(2, 8), ...pins(19, 8), ...pins(27, 8), pin(35), pin(36)],
          outputs: pins(10, 8),
          params: {
            readOnly: true,
            initialChunks: [{ offset: 0, dataB64: encodeBase64(msg) }],
          },
        },
        {
          id: asComponentId(5),
          typeId: 'gate_and_8',
          inputs: pins(10, 8),
          outputs: [pin(18)],
          params: {},
        },
        {
          id: asComponentId(6),
          typeId: 'io_ascii_display',
          inputs: [...pins(10, 8), pin(0), pin(18)],
          outputs: [],
          params: {},
        },
      ],
    };

    h.load(sample05Net, 'coldReset');
    // T=15 -> 'H' shifted in; T=315 -> full "Hello World     "; T=335 -> cleared; T=355 -> 'H'
    h.advanceTicks(15n, 's05 T=15');
    for (let t = 15; t < 315; t += 20) {
      h.advanceTicks(20n, `s05 T=${t + 20}`);
    }
    const asciiMid = new Uint8Array(25);
    h.wasm.copyAllVramTo([asciiMid]);
    expect(new TextDecoder().decode(asciiMid)).toBe('         Hello World     ');

    h.advanceTicks(20n, 's05 T=335 cleared');
    h.wasm.copyAllVramTo([asciiMid]);
    expect(new TextDecoder().decode(asciiMid)).toBe(' '.repeat(25));

    h.advanceTicks(20n, 's05 T=355 restart H');
    h.wasm.copyAllVramTo([asciiMid]);
    expect(new TextDecoder().decode(asciiMid)).toBe(`${' '.repeat(24)}H`);

    // Mini SAMPLE-06: 4 switches -> mux_4to1_1 <- seq_counter_8 -> io_dot_matrix_16 (!clock)
    // Nodes: 0 clk, 1 !clk, 2..9 counter q, 10..13 switches (1,0,1,0), 14 mux out, 15..16 unused
    const sample06Net: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 2,
      nodeCount: 17,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_clock',
          inputs: [],
          outputs: [pin(0)],
          params: { halfPeriodTicks: 10 },
        },
        {
          id: asComponentId(2),
          typeId: 'gate_not',
          inputs: [pin(0)],
          outputs: [pin(1)],
          params: {},
        },
        {
          id: asComponentId(3),
          typeId: 'seq_counter_8',
          inputs: [pin(0), pin(15)],
          outputs: pins(2, 8),
          params: {},
        },
        {
          id: asComponentId(4),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(10)],
          params: { defaultState: 1 },
        },
        {
          id: asComponentId(5),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(11)],
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(6),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(12)],
          params: { defaultState: 1 },
        },
        {
          id: asComponentId(7),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(13)],
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(8),
          typeId: 'mux_4to1_1',
          inputs: [pin(10), pin(11), pin(12), pin(13), pin(2), pin(3)],
          outputs: [pin(14)],
          params: {},
        },
        {
          id: asComponentId(9),
          typeId: 'io_dot_matrix_16',
          inputs: [...pins(2, 8), pin(14), pin(1), pin(16)],
          outputs: [],
          params: {},
        },
      ],
    };

    h.load(sample06Net, 'coldReset');
    for (let i = 0; i < 8; i++) {
      h.stepClockEdge(1000n, `s06 edge ${i}`);
      h.stepTick(`s06 settle ${i}`);
    }
    const dmOut = new Uint8Array(256);
    h.wasm.copyAllVramTo([dmOut]);
    expect(dmOut[0]).toBe(0xff);
    expect(dmOut[1]).toBe(0x00);
    expect(dmOut[2]).toBe(0xff);
    expect(dmOut[3]).toBe(0x00);
  });

  it('matches COMP-037..047 across WasmSimBackend and MockSimEngine including io_ascii_input default 65, io_const_1, PreserveState, and Reset', () => {
    const h = makeHarness();

    // Nodes:
    // 0..7: ascii_in (default 65), 8: const_1, 9: clk, 10: rst, 11: we/load/en, 12: inc/halt, 13: sel0, 14: sel1, 15: sel2
    // 16..23: reg8 q, 24..27: reg4 q, 28..35: pc8 q, 36: pc8 cout
    // 37..44: rf qa, 45..52: rf qb, 53..56: ring4 t, 57..60: dec2to4 y, 61..68: dec3to8 y
    // 69..76: mux4to1_8 out, 77: mux8to1_1 out, 78..85: alt_b (0xF0), 86..93: alt_c (0x0F), 94..101: alt_d (0xAA)
    const net: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 1,
      nodeCount: 102,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_ascii_input',
          inputs: [],
          outputs: pins(0, 8),
          params: {},
        },
        {
          id: asComponentId(2),
          typeId: 'io_const_1',
          inputs: [],
          outputs: [pin(8)],
          params: {},
        },
        {
          id: asComponentId(3),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(9)], // clk
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(4),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(10)], // rst
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(5),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(11)], // we / load / en
          params: { defaultState: 1 },
        },
        {
          id: asComponentId(6),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(12)], // inc / halt
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(7),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(13)], // sel0
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(8),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(14)], // sel1
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(9),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(15)], // sel2
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(10),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(78, 8),
          params: { value: 0xf0 },
        },
        {
          id: asComponentId(11),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(86, 8),
          params: { value: 0x0f },
        },
        {
          id: asComponentId(12),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(94, 8),
          params: { value: 0xaa },
        },
        {
          id: asComponentId(37),
          typeId: 'seq_reg_8',
          inputs: [...pins(0, 8), pin(11), pin(9), pin(10)],
          outputs: pins(16, 8),
          params: {},
        },
        {
          id: asComponentId(38),
          typeId: 'seq_reg_4',
          inputs: [...pins(0, 4), pin(11), pin(9), pin(10)],
          outputs: pins(24, 4),
          params: {},
        },
        {
          id: asComponentId(39),
          typeId: 'seq_pc_8',
          inputs: [...pins(0, 8), pin(11), pin(12), pin(9), pin(10)],
          outputs: [...pins(28, 8), pin(36)],
          params: {},
        },
        {
          id: asComponentId(40),
          typeId: 'seq_regfile_4x8',
          inputs: [
            ...pins(0, 8),
            pin(13),
            pin(14),
            pin(11),
            pin(13),
            pin(14),
            pin(15),
            pin(8),
            pin(9),
            pin(10),
          ],
          outputs: [...pins(37, 8), ...pins(45, 8)],
          params: {},
        },
        {
          id: asComponentId(41),
          typeId: 'seq_ring_4',
          inputs: [pin(9), pin(12), pin(10)],
          outputs: pins(53, 4),
          params: {},
        },
        {
          id: asComponentId(42),
          typeId: 'dec_2to4',
          inputs: [pin(13), pin(14), pin(11)],
          outputs: pins(57, 4),
          params: {},
        },
        {
          id: asComponentId(43),
          typeId: 'dec_3to8',
          inputs: [pin(13), pin(14), pin(15), pin(11)],
          outputs: pins(61, 8),
          params: {},
        },
        {
          id: asComponentId(44),
          typeId: 'mux_4to1_8',
          inputs: [...pins(0, 8), ...pins(78, 8), ...pins(86, 8), ...pins(94, 8), pin(13), pin(14)],
          outputs: pins(69, 8),
          params: {},
        },
        {
          id: asComponentId(45),
          typeId: 'mux_8to1_1',
          inputs: [...pins(0, 8), pin(13), pin(14), pin(15)],
          outputs: [pin(77)],
          params: {},
        },
      ],
    };

    const pulseClk = (label: string) => {
      h.poke(asComponentId(3), INPUT_KIND_SWITCH_SET, 1, `${label} rise`);
      h.stepTick(`${label} rise eval`);
      h.poke(asComponentId(3), INPUT_KIND_SWITCH_SET, 0, `${label} fall`);
      h.stepTick(`${label} fall eval`);
    };

    h.load(net, 'coldReset');
    // Tick 0->1 settles io_const_1=1, seq_ring_4 t0=1, decoders, muxes
    h.stepTick('tick 1 settle');
    expect(readByteFromNodes(h.snapshotWasm(), 0)).toBe(65);
    expect(h.snapshotWasm()[8]).toBe(1);
    expect(h.snapshotWasm()[53]).toBe(1); // ring t0=1
    expect(h.snapshotWasm()[57]).toBe(1); // dec2to4 y0=1
    expect(h.snapshotWasm()[61]).toBe(1); // dec3to8 y0=1
    expect(readByteFromNodes(h.snapshotWasm(), 69)).toBe(65);
    expect(h.snapshotWasm()[77]).toBe(1); // bit 0 of 65

    // Clock rising captures 65 into reg8, 1 into reg4, 65 into pc8 & rf[0], advances ring -> t1
    pulseClk('capture 65');
    expect(readByteFromNodes(h.snapshotWasm(), 16)).toBe(65);
    expect(readByteFromNodes(h.snapshotWasm(), 28)).toBe(65);
    expect(readByteFromNodes(h.snapshotWasm(), 37)).toBe(65);
    expect(h.snapshotWasm()[54]).toBe(1); // ring t1=1

    // Load 0xff into pc8, then load=0, inc=1 -> cout=1 combinatorially in 1 tick!
    h.poke(asComponentId(1), INPUT_KIND_BYTE_SET, 0xff);
    h.poke(asComponentId(7), INPUT_KIND_SWITCH_SET, 1); // sel0=1
    h.poke(asComponentId(8), INPUT_KIND_SWITCH_SET, 1); // sel1=1 -> mux4to1_8=0xAA
    pulseClk('load 0xff into pc8 & rf[3]');
    expect(readByteFromNodes(h.snapshotWasm(), 28)).toBe(0xff);
    expect(readByteFromNodes(h.snapshotWasm(), 69)).toBe(0xaa);

    h.poke(asComponentId(5), INPUT_KIND_SWITCH_SET, 0); // load=0
    h.poke(asComponentId(6), INPUT_KIND_SWITCH_SET, 1); // inc=1, halt=1
    h.stepTick('pc8 cout combinatorial');
    expect(h.snapshotWasm()[36]).toBe(1); // cout=1

    // PreserveState keeps live values & io_ascii_input poked value
    h.load({ ...net, netlistGeneration: 2 }, 'preserveState');
    expect(readByteFromNodes(h.snapshotWasm(), 0)).toBe(0xff);
    expect(readByteFromNodes(h.snapshotWasm(), 28)).toBe(0xff);
    expect(h.snapshotWasm()[36]).toBe(1);

    // Reset restores io_ascii_input to 65 and resets io_const_1 -> tick 1 settles 1
    h.reset([], 'reset comp 037..047');
    expect(readByteFromNodes(h.snapshotWasm(), 0)).toBe(65);
    h.stepTick('post-reset settle');
    expect(h.snapshotWasm()[8]).toBe(1);
    expect(h.snapshotWasm()[53]).toBe(1);
  });
});
