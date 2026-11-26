import { afterEach, describe, expect, it } from 'vitest';
import { type ComponentId, type FlattenedNetlist, asComponentId, asNodeId } from '../../core';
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
});
