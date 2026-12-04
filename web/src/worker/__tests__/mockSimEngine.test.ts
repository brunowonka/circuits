import { describe, expect, it } from 'vitest';
import { type FlattenedNetlist, asComponentId, asNodeId, encodeBase64 } from '../../core';
import { MockSimEngine, parseAndValidateNetlist } from '../mockSimEngine';
import { INPUT_KIND_BUTTON_SET, INPUT_KIND_BYTE_SET, INPUT_KIND_SWITCH_SET } from '../protocol';

describe('MockSimEngine validation, truth tables, clocks & hot-reload', () => {
  it('rejects malformed JSON and invalid netlists with exact diagnostic kinds', () => {
    expect(parseAndValidateNetlist('{bad json').ok).toBe(false);

    const checkDiagKind = (payload: unknown, expectedKind: string) => {
      const res = parseAndValidateNetlist(JSON.stringify(payload));
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.diagnostic?.kind).toBe(expectedKind);
      }
    };

    checkDiagKind(
      { schemaVersion: 2, netlistGeneration: 1, nodeCount: 0, components: [] },
      'UnsupportedSchemaVersion',
    );
    checkDiagKind(
      {
        schemaVersion: 1,
        netlistGeneration: 1,
        nodeCount: 1,
        components: [
          {
            id: 0,
            typeId: 'io_button',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [0] }],
            params: {},
          },
        ],
      },
      'InvalidComponentId',
    );
    checkDiagKind(
      {
        schemaVersion: 1,
        netlistGeneration: 1,
        nodeCount: 2,
        components: [
          {
            id: 1,
            typeId: 'io_button',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [0] }],
            params: {},
          },
          {
            id: 1,
            typeId: 'io_button',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [1] }],
            params: {},
          },
        ],
      },
      'DuplicateComponentId',
    );
    checkDiagKind(
      {
        schemaVersion: 1,
        netlistGeneration: 1,
        nodeCount: 1,
        components: [{ id: 1, typeId: 'gate_mystery', inputs: [], outputs: [], params: {} }],
      },
      'UnknownComponentType',
    );
    checkDiagKind(
      {
        schemaVersion: 1,
        netlistGeneration: 1,
        nodeCount: 1,
        components: [
          {
            id: 1,
            typeId: 'gate_not',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [0] }],
            params: {},
          },
        ],
      },
      'InvalidPinArity',
    );
    checkDiagKind(
      {
        schemaVersion: 1,
        netlistGeneration: 1,
        nodeCount: 1,
        components: [
          {
            id: 1,
            typeId: 'io_button',
            inputs: [],
            outputs: [{ bitWidth: 2, nodes: [0, 0] }],
            params: {},
          },
        ],
      },
      'UnsupportedBitWidth',
    );
    checkDiagKind(
      {
        schemaVersion: 1,
        netlistGeneration: 1,
        nodeCount: 1,
        components: [
          {
            id: 1,
            typeId: 'io_button',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [1] }],
            params: {},
          },
        ],
      },
      'NodeOutOfBounds',
    );
    checkDiagKind(
      {
        schemaVersion: 1,
        netlistGeneration: 1,
        nodeCount: 1,
        components: [
          {
            id: 1,
            typeId: 'io_button',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [0] }],
            params: {},
          },
          {
            id: 2,
            typeId: 'io_button',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [0] }],
            params: {},
          },
        ],
      },
      'MultiDriverNode',
    );
    checkDiagKind(
      {
        schemaVersion: 1,
        netlistGeneration: 1,
        nodeCount: 1,
        components: [
          {
            id: 1,
            typeId: 'io_clock',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [0] }],
            params: { halfPeriodTicks: 0 },
          },
        ],
      },
      'InvalidParam',
    );
  });

  it('simulates Tick 0 -> 1 inverting gate settling, 0-delay pokes, and all gate truth tables', () => {
    const engine = new MockSimEngine();
    const netlist: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 1,
      nodeCount: 8,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_switch',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(2),
          typeId: 'io_switch',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
          params: { defaultState: 1 },
        },
        {
          id: asComponentId(3),
          typeId: 'gate_not',
          inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
          params: {},
        },
        {
          id: asComponentId(4),
          typeId: 'gate_and',
          inputs: [
            { bitWidth: 1, nodes: [asNodeId(0)] },
            { bitWidth: 1, nodes: [asNodeId(1)] },
          ],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(3)] }],
          params: {},
        },
        {
          id: asComponentId(5),
          typeId: 'gate_nand',
          inputs: [
            { bitWidth: 1, nodes: [asNodeId(0)] },
            { bitWidth: 1, nodes: [asNodeId(1)] },
          ],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(4)] }],
          params: {},
        },
        {
          id: asComponentId(6),
          typeId: 'gate_or',
          inputs: [
            { bitWidth: 1, nodes: [asNodeId(0)] },
            { bitWidth: 1, nodes: [asNodeId(1)] },
          ],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(5)] }],
          params: {},
        },
        {
          id: asComponentId(7),
          typeId: 'gate_nor',
          inputs: [
            { bitWidth: 1, nodes: [asNodeId(0)] },
            { bitWidth: 1, nodes: [asNodeId(1)] },
          ],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(6)] }],
          params: {},
        },
        {
          id: asComponentId(8),
          typeId: 'gate_xor',
          inputs: [
            { bitWidth: 1, nodes: [asNodeId(0)] },
            { bitWidth: 1, nodes: [asNodeId(1)] },
          ],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(7)] }],
          params: {},
        },
      ],
    };

    expect(engine.loadNetlist(JSON.stringify(netlist), 'coldReset').ok).toBe(true);
    // At Tick(0), primary switches are active immediately while gates are 0
    expect(engine.getNodeState(asNodeId(0))).toBe(0);
    expect(engine.getNodeState(asNodeId(1))).toBe(1);
    expect(engine.getNodeState(asNodeId(2))).toBe(0);

    // Tick(1): gates settle to truth table for (0, 1)
    engine.stepSingleTick();
    expect(engine.getNodeState(asNodeId(2))).toBe(1); // NOT 0
    expect(engine.getNodeState(asNodeId(3))).toBe(0); // AND
    expect(engine.getNodeState(asNodeId(4))).toBe(1); // NAND
    expect(engine.getNodeState(asNodeId(5))).toBe(1); // OR
    expect(engine.getNodeState(asNodeId(6))).toBe(0); // NOR
    expect(engine.getNodeState(asNodeId(7))).toBe(1); // XOR

    // 0-delay poke changes switch #1 immediately without advancing tick
    engine.applyInputPoke(asComponentId(1), INPUT_KIND_SWITCH_SET, 1);
    expect(engine.getCurrentTick()).toBe(1n);
    expect(engine.getNodeState(asNodeId(0))).toBe(1);
    expect(engine.getNodeState(asNodeId(3))).toBe(0); // gate still 0 until next tick

    engine.stepSingleTick();
    expect(engine.getNodeState(asNodeId(2))).toBe(0); // NOT 1
    expect(engine.getNodeState(asNodeId(3))).toBe(1); // AND(1,1)
    expect(engine.getNodeState(asNodeId(4))).toBe(0); // NAND(1,1)
    expect(engine.getNodeState(asNodeId(5))).toBe(1); // OR(1,1)
    expect(engine.getNodeState(asNodeId(6))).toBe(0); // NOR(1,1)
    expect(engine.getNodeState(asNodeId(7))).toBe(0); // XOR(1,1)
  });

  it('fast-forwards clocks in O(1), handles no_clocks, and enforces budget_exhausted on oscillators', () => {
    const engine = new MockSimEngine();

    // No clocks
    engine.loadNetlist(
      JSON.stringify({ schemaVersion: 1, netlistGeneration: 1, nodeCount: 0, components: [] }),
      'coldReset',
    );
    expect(engine.stepClockEdge()).toEqual({ stepOutcome: 'no_clocks', ticksAdvanced: 0n });

    // Large halfPeriodTicks = 1_000_000 jumps O(1)
    const clkNetlist: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 2,
      nodeCount: 1,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_clock',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: { halfPeriodTicks: 1_000_000 },
        },
      ],
    };
    engine.loadNetlist(JSON.stringify(clkNetlist), 'coldReset');
    expect(engine.stepClockEdge()).toEqual({
      stepOutcome: 'clock_edge_reached',
      ticksAdvanced: 1_000_000n,
    });
    expect(engine.getNodeState(asNodeId(0))).toBe(1);

    // 1-gate NOT ring oscillator exhausts small budget before reaching distant clock
    const oscNetlist: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 3,
      nodeCount: 2,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_clock',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: { halfPeriodTicks: 1000 },
        },
        {
          id: asComponentId(2),
          typeId: 'gate_not',
          inputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
          params: {},
        },
      ],
    };
    engine.loadNetlist(JSON.stringify(oscNetlist), 'coldReset');
    expect(engine.stepClockEdge(10)).toEqual({
      stepOutcome: 'budget_exhausted',
      ticksAdvanced: 10n,
    });
  });

  it('preserves cross-coupled NAND SR latch and obeys io_switch & io_clock preserveState rules', () => {
    const engine = new MockSimEngine();
    // Cross-coupled NAND SR latch: S=switch#1 (active low), R=switch#2 (active low)
    // Q = nand#3(S, Qn), Qn = nand#4(R, Q)
    const makeSrNetlist = (
      gen: number,
      swDefault: 0 | 1,
      halfPeriod: number,
    ): FlattenedNetlist => ({
      schemaVersion: 1,
      netlistGeneration: gen,
      nodeCount: 5,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_switch',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: { defaultState: swDefault },
        },
        {
          id: asComponentId(2),
          typeId: 'io_switch',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
          params: { defaultState: 1 },
        },
        {
          id: asComponentId(3),
          typeId: 'gate_nand',
          inputs: [
            { bitWidth: 1, nodes: [asNodeId(0)] },
            { bitWidth: 1, nodes: [asNodeId(3)] },
          ],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
          params: {},
        },
        {
          id: asComponentId(4),
          typeId: 'gate_nand',
          inputs: [
            { bitWidth: 1, nodes: [asNodeId(1)] },
            { bitWidth: 1, nodes: [asNodeId(2)] },
          ],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(3)] }],
          params: {},
        },
        {
          id: asComponentId(5),
          typeId: 'io_clock',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(4)] }],
          params: { halfPeriodTicks: halfPeriod },
        },
      ],
    });

    // At tick === 0, unactuated switch updates live on preserveState
    engine.loadNetlist(JSON.stringify(makeSrNetlist(1, 0, 100)), 'coldReset');
    expect(engine.getNodeState(asNodeId(0))).toBe(0);
    engine.loadNetlist(JSON.stringify(makeSrNetlist(2, 1, 100)), 'preserveState');
    expect(engine.getNodeState(asNodeId(0))).toBe(1);

    // Pulse S=0 to latch Q=1, Qn=0, then return S=1
    engine.applyInputPoke(asComponentId(1), INPUT_KIND_SWITCH_SET, 0);
    engine.stepSingleTick();
    engine.stepSingleTick();
    expect(engine.getNodeState(asNodeId(2))).toBe(1);
    expect(engine.getNodeState(asNodeId(3))).toBe(0);
    engine.applyInputPoke(asComponentId(1), INPUT_KIND_SWITCH_SET, 1);
    engine.stepSingleTick();
    expect(engine.getNodeState(asNodeId(2))).toBe(1);
    expect(engine.getNodeState(asNodeId(3))).toBe(0);

    // Hot-reload with preserveState + shortened clock halfPeriodTicks (100 -> 5)
    engine.loadNetlist(JSON.stringify(makeSrNetlist(3, 0, 5)), 'preserveState');
    expect(engine.getNodeState(asNodeId(0))).toBe(1); // tick > 0 & actuated -> kept live
    expect(engine.getNodeState(asNodeId(2))).toBe(1); // SR latch Q preserved
    expect(engine.getNodeState(asNodeId(3))).toBe(0); // SR latch Qn preserved
    expect(engine.hasPendingGateChange()).toBe(false);

    // Clock edge occurs within <= 5 ticks after shortening
    const clkStep = engine.stepClockEdge();
    expect(clkStep.stepOutcome).toBe('clock_edge_reached');
    expect(clkStep.ticksAdvanced <= 5n).toBe(true);

    // Reset with held button reconciliation
    const btnNetlist: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 4,
      nodeCount: 1,
      components: [
        {
          id: asComponentId(10),
          typeId: 'io_button',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: {},
        },
      ],
    };
    engine.loadNetlist(JSON.stringify(btnNetlist), 'coldReset');
    // Simulate a post-fence ButtonSet(0) already drained at ringIdx=5 in arenaGen=1
    engine.applyInputPoke(asComponentId(10), INPUT_KIND_BUTTON_SET, 0, 5, 1);
    engine.reset([asComponentId(10)], 4, 1);
    expect(engine.getNodeState(asNodeId(0))).toBe(0); // reconciled to physical release!
  });

  it('synchronizes un-migrated io_clock instances to global Tick(0) phase with bigint precision', () => {
    const engine = new MockSimEngine();

    // 1. Odd/even half-cycle synchronization & exact T % H === 0 boundary & H = 1
    const baseNet: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 1,
      nodeCount: 5,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_clock',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: { halfPeriodTicks: 10 },
        },
      ],
    };
    engine.loadNetlist(JSON.stringify(baseNet), 'coldReset');
    expect(engine.getNodeState(asNodeId(0))).toBe(0);

    // Advance to T = 10 (exact boundary T % H === 0n, halfCycles = 1n -> High, rem = 10n)
    expect(engine.advanceTicks(10n)).toBe(10n);
    expect(engine.getNodeState(asNodeId(0))).toBe(1);
    const boundaryHighNet: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 2,
      nodeCount: 5,
      components: [
        ...baseNet.components,
        {
          id: asComponentId(2),
          typeId: 'io_clock',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
          params: { halfPeriodTicks: 10 },
        },
      ],
    };
    engine.loadNetlist(JSON.stringify(boundaryHighNet), 'preserveState');
    expect(engine.getNodeState(asNodeId(1))).toBe(1);

    // Advance to T = 15 (odd half-cycle, rem = 5n -> High) and add clock #3 (H=10)
    expect(engine.advanceTicks(5n)).toBe(15n);
    const oddHalfNet: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 3,
      nodeCount: 5,
      components: [
        ...boundaryHighNet.components,
        {
          id: asComponentId(3),
          typeId: 'io_clock',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
          params: { halfPeriodTicks: 10 },
        },
      ],
    };
    engine.loadNetlist(JSON.stringify(oddHalfNet), 'preserveState');
    expect(engine.getNodeState(asNodeId(2))).toBe(1);

    // T = 20: all three clocks toggle High -> Low simultaneously; test boundary T % H === 0n (even)
    expect(engine.advanceTicks(5n)).toBe(20n);
    expect(engine.getNodeState(asNodeId(0))).toBe(0);
    expect(engine.getNodeState(asNodeId(1))).toBe(0);
    expect(engine.getNodeState(asNodeId(2))).toBe(0);

    // At T = 25 (even half-cycle -> Low), add clock #4 (H=10) and clock #5 (H=1 -> High at odd T=25)
    expect(engine.advanceTicks(5n)).toBe(25n);
    const evenAndH1Net: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 4,
      nodeCount: 5,
      components: [
        ...oddHalfNet.components,
        {
          id: asComponentId(4),
          typeId: 'io_clock',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(3)] }],
          params: { halfPeriodTicks: 10 },
        },
        {
          id: asComponentId(5),
          typeId: 'io_clock',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(4)] }],
          params: { halfPeriodTicks: 1 },
        },
      ],
    };
    engine.loadNetlist(JSON.stringify(evenAndH1Net), 'preserveState');
    expect(engine.getNodeState(asNodeId(3))).toBe(0);
    expect(engine.getNodeState(asNodeId(4))).toBe(1);

    // T = 26: H=1 toggles 1->0; T = 30: all H=10 clocks rise 0->1 simultaneously
    expect(engine.stepSingleTick()).toBe(26n);
    expect(engine.getNodeState(asNodeId(4))).toBe(0);
    expect(engine.advanceTicks(4n)).toBe(30n);
    expect(engine.getNodeState(asNodeId(0))).toBe(1);
    expect(engine.getNodeState(asNodeId(1))).toBe(1);
    expect(engine.getNodeState(asNodeId(2))).toBe(1);
    expect(engine.getNodeState(asNodeId(3))).toBe(1);

    // 2. Type-swap (io_switch -> io_clock) and delete + undo-restore same ComponentId
    const preSwapNet: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 5,
      nodeCount: 3,
      components: [
        {
          id: asComponentId(20),
          typeId: 'io_switch',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: { defaultState: 1 },
        },
        {
          id: asComponentId(21),
          typeId: 'io_clock',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
          params: { halfPeriodTicks: 10 },
        },
      ],
    };
    engine.loadNetlist(JSON.stringify(preSwapNet), 'coldReset');
    expect(engine.advanceTicks(14n)).toBe(14n);
    // Delete id=21 at T=14
    engine.loadNetlist(
      JSON.stringify({
        schemaVersion: 1,
        netlistGeneration: 6,
        nodeCount: 3,
        components: [preSwapNet.components[0]],
      }),
      'preserveState',
    );
    // Advance to T=35 (35/10 = 3 -> High, rem = 5) and type-swap id=20 + undo-restore id=21
    expect(engine.advanceTicks(21n)).toBe(35n);
    const swapRestoreNet: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 7,
      nodeCount: 3,
      components: [
        {
          id: asComponentId(20),
          typeId: 'io_clock',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: { halfPeriodTicks: 10 },
        },
        {
          id: asComponentId(21),
          typeId: 'io_clock',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
          params: { halfPeriodTicks: 10 },
        },
      ],
    };
    engine.loadNetlist(JSON.stringify(swapRestoreNet), 'preserveState');
    expect(engine.getNodeState(asNodeId(0))).toBe(1);
    expect(engine.getNodeState(asNodeId(1))).toBe(1);
    const edgeAfterRestore = engine.stepClockEdge();
    expect(edgeAfterRestore.stepOutcome).toBe('clock_edge_reached');
    expect(edgeAfterRestore.ticksAdvanced).toBe(5n);
    expect(engine.getCurrentTick()).toBe(40n);
    expect(engine.getNodeState(asNodeId(0))).toBe(0);
    expect(engine.getNodeState(asNodeId(1))).toBe(0);

    // 3. Downstream propagation when newly created clock starts High (gate_not, gate_and, ff_d, stepClockEdge safety)
    engine.loadNetlist(
      JSON.stringify({ schemaVersion: 1, netlistGeneration: 8, nodeCount: 6, components: [] }),
      'coldReset',
    );
    expect(engine.advanceTicks(15n)).toBe(15n);
    const propNet: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 9,
      nodeCount: 6,
      components: [
        {
          id: asComponentId(30),
          typeId: 'io_clock',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: { halfPeriodTicks: 10 },
        },
        {
          id: asComponentId(31),
          typeId: 'io_switch',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
          params: { defaultState: 1 },
        },
        {
          id: asComponentId(32),
          typeId: 'gate_not',
          inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
          params: {},
        },
        {
          id: asComponentId(33),
          typeId: 'gate_and',
          inputs: [
            { bitWidth: 1, nodes: [asNodeId(0)] },
            { bitWidth: 1, nodes: [asNodeId(1)] },
          ],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(3)] }],
          params: {},
        },
        {
          id: asComponentId(34),
          typeId: 'ff_d',
          inputs: [
            { bitWidth: 1, nodes: [asNodeId(1)] },
            { bitWidth: 1, nodes: [asNodeId(0)] },
          ],
          outputs: [
            { bitWidth: 1, nodes: [asNodeId(4)] },
            { bitWidth: 1, nodes: [asNodeId(5)] },
          ],
          params: {},
        },
      ],
    };
    engine.loadNetlist(JSON.stringify(propNet), 'preserveState');
    expect(engine.getNodeState(asNodeId(0))).toBe(1);
    expect(engine.hasPendingGateChange()).toBe(true);
    // stepClockEdge must execute pending gate/FF updates before hitting edge at T=20
    const propEdge = engine.stepClockEdge(100);
    expect(propEdge.stepOutcome).toBe('clock_edge_reached');
    expect(propEdge.ticksAdvanced).toBe(5n);
    expect(engine.getCurrentTick()).toBe(20n);
    expect(engine.getNodeState(asNodeId(3))).toBe(1); // gate_and propagated High clock
    expect(engine.getNodeState(asNodeId(4))).toBe(1); // ff_d captured D=1 on initial High

    // 4. Surviving halfPeriodTicks edit clamping vs new clock sync & reset()
    engine.loadNetlist(
      JSON.stringify({
        schemaVersion: 1,
        netlistGeneration: 10,
        nodeCount: 2,
        components: [
          {
            id: asComponentId(40),
            typeId: 'io_clock',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
            params: { halfPeriodTicks: 20 },
          },
        ],
      }),
      'coldReset',
    );
    expect(engine.advanceTicks(5n)).toBe(5n);
    // Shorten surviving id=40 (20->8: keeps Low, clamps rem=15->8 -> edge at T=13) & add new id=41 (H=8 -> rem=3 -> edge at T=8)
    engine.loadNetlist(
      JSON.stringify({
        schemaVersion: 1,
        netlistGeneration: 11,
        nodeCount: 2,
        components: [
          {
            id: asComponentId(40),
            typeId: 'io_clock',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
            params: { halfPeriodTicks: 8 },
          },
          {
            id: asComponentId(41),
            typeId: 'io_clock',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
            params: { halfPeriodTicks: 8 },
          },
        ],
      }),
      'preserveState',
    );
    expect(engine.advanceTicks(3n)).toBe(8n);
    expect(engine.getNodeState(asNodeId(0))).toBe(0);
    expect(engine.getNodeState(asNodeId(1))).toBe(1);
    expect(engine.advanceTicks(5n)).toBe(13n);
    expect(engine.getNodeState(asNodeId(0))).toBe(1);

    engine.reset([]);
    expect(engine.getCurrentTick()).toBe(0n);
    expect(engine.getNodeState(asNodeId(0))).toBe(0);
    expect(engine.getNodeState(asNodeId(1))).toBe(0);

    // 5. Large bigint tick (> Number.MAX_SAFE_INTEGER) exact alignment without IEEE-754 precision loss
    // 9_007_199_254_741_003n = 2^53 + 11:
    // For H=10: halfCycles = 900_719_925_474_100n (even -> Low), rem = 10n - 3n = 7n -> toggles High after 7 ticks.
    // For H=7:  9_007_199_254_741_003n / 7n = 1_286_742_750_677_286n (even), rem%7 = 1n -> toggles High after 6 ticks.
    // For H=3:  9_007_199_254_741_003n / 3n = 3_002_399_751_580_334n (even), rem%3 = 1n; at +1 tick (..004n / 3n = ..334n, rem%3 = 2n); at +2 ticks -> toggles High!
    // Pick H=11: 9_007_199_254_741_003n = 818_836_295_885_545n * 11n + 8n -> halfCycles odd (High!), rem = 3n!
    engine.loadNetlist(
      JSON.stringify({ schemaVersion: 1, netlistGeneration: 12, nodeCount: 2, components: [] }),
      'coldReset',
    );
    const bigTick = 9_007_199_254_741_003n;
    expect(engine.advanceTicks(bigTick)).toBe(bigTick);
    engine.loadNetlist(
      JSON.stringify({
        schemaVersion: 1,
        netlistGeneration: 13,
        nodeCount: 2,
        components: [
          {
            id: asComponentId(50),
            typeId: 'io_clock',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
            params: { halfPeriodTicks: 10 },
          },
          {
            id: asComponentId(51),
            typeId: 'io_clock',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
            params: { halfPeriodTicks: 11 },
          },
        ],
      }),
      'preserveState',
    );
    expect(engine.getNodeState(asNodeId(0))).toBe(0);
    expect(engine.getNodeState(asNodeId(1))).toBe(1);
    expect(engine.advanceTicks(3n)).toBe(bigTick + 3n);
    expect(engine.getNodeState(asNodeId(0))).toBe(0);
    expect(engine.getNodeState(asNodeId(1))).toBe(0); // H=11 toggled at +3
    expect(engine.advanceTicks(4n)).toBe(bigTick + 7n);
    expect(engine.getNodeState(asNodeId(0))).toBe(1); // H=10 toggled at +7
  });

  it('validates mem_rw_64k params, simulates COMP-022..036, and supports VRAM & memory slice RPCs', () => {
    const engine = new MockSimEngine();

    // mem_rw_64k invalid params
    const badMemPayloads = [
      { params: 'not-obj' },
      { params: { readOnly: 'yes' } },
      { params: { initialChunks: 'not-arr' } },
      { params: { initialChunks: [{ offset: 0, dataB64: '===' }] } },
      { params: { initialChunks: [{ offset: 65_535, dataB64: 'QUI=' }] } },
      {
        params: {
          initialChunks: [
            { offset: 10, dataB64: 'QUI=' },
            { offset: 11, dataB64: 'QUI=' },
          ],
        },
      },
    ];
    for (const bad of badMemPayloads) {
      const res = parseAndValidateNetlist(
        JSON.stringify({
          schemaVersion: 1,
          netlistGeneration: 1,
          nodeCount: 34,
          components: [
            {
              id: 1,
              typeId: 'mem_rw_64k',
              inputs: Array.from({ length: 26 }, (_, i) => ({ bitWidth: 1, nodes: [i] })),
              outputs: Array.from({ length: 8 }, (_, i) => ({ bitWidth: 1, nodes: [26 + i] })),
              ...bad,
            },
          ],
        }),
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.diagnostic?.kind).toBe('InvalidParam');
      }
    }

    const pin = (n: number) => ({ bitWidth: 1, nodes: [asNodeId(n)] });
    const pins = (start: number, count: number) =>
      Array.from({ length: count }, (_, i) => pin(start + i));

    // ALU + RollLatch8 + MemRw64k + AsciiDisplay + DotMatrix16
    const net: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 1,
      nodeCount: 95,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(0, 8),
          params: { value: 0x41 }, // 'A'
        },
        {
          id: asComponentId(2),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(8, 8),
          params: { value: 0x05 },
        },
        {
          id: asComponentId(3),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(16)], // clk / load
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(4),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(17)], // rst / rw
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(5),
          typeId: 'arith_alu_8',
          inputs: [...pins(0, 8), ...pins(8, 8), pin(16), pin(17), pin(17)],
          outputs: pins(20, 12),
          params: {},
        },
        {
          id: asComponentId(6),
          typeId: 'seq_roll_latch_8',
          inputs: [...pins(0, 8), pin(16), pin(17), pin(17), pin(17), pin(16), pin(17)],
          outputs: pins(32, 9),
          params: {},
        },
        {
          id: asComponentId(7),
          typeId: 'mem_rw_64k',
          inputs: [...pins(8, 8), ...pins(60, 8), ...pins(0, 8), pin(17), pin(16)],
          outputs: pins(41, 8),
          params: {
            readOnly: true,
            initialChunks: [{ offset: 5, dataB64: encodeBase64(new Uint8Array([0x5a, 0x5b])) }],
          },
        },
        {
          id: asComponentId(8),
          typeId: 'io_ascii_display',
          inputs: [...pins(0, 8), pin(16), pin(17)],
          outputs: [],
          params: {},
        },
        {
          id: asComponentId(9),
          typeId: 'io_dot_matrix_16',
          inputs: [...pins(8, 8), pin(16), pin(16), pin(17)],
          outputs: [],
          params: {},
        },
      ],
    };

    expect(engine.loadNetlist(JSON.stringify(net), 'coldReset').ok).toBe(true);
    expect(engine.getVramRegionCount()).toBe(2);
    expect(engine.getVramDescriptors().map((d) => [d.componentId, d.width, d.height])).toEqual([
      [asComponentId(8), 25, 1],
      [asComponentId(9), 16, 16],
    ]);
    expect(engine.takeVramDirtyFlag(0)).toBe(true);
    expect(engine.takeVramDirtyFlag(1)).toBe(true);
    expect(engine.takeVramDirtyFlag(0)).toBe(false);

    // Tick 1: ALU computes 0x41 + 0x05 = 0x46; Mem reads addr 5 = 0x5A combinationally without clk!
    engine.stepSingleTick();
    let aluOut = 0;
    for (let i = 0; i < 8; i++) {
      aluOut |= engine.getNodeState(asNodeId(20 + i)) << i;
    }
    expect(aluOut).toBe(0x46);
    let memDoutTick1 = 0;
    for (let i = 0; i < 8; i++) {
      memDoutTick1 |= engine.getNodeState(asNodeId(41 + i)) << i;
    }
    expect(memDoutTick1).toBe(0x5a);

    // Rising edge on clk=16: ASCII pushes 'A', DM sets pixel 5 = 0xFF, Mem stays 0x5A (readOnly=true)
    engine.applyInputPoke(asComponentId(3), INPUT_KIND_SWITCH_SET, 1);
    engine.stepSingleTick();

    expect(engine.takeVramDirtyFlag(0)).toBe(true);
    expect(engine.takeVramDirtyFlag(1)).toBe(true);
    const asciiBuf = new Uint8Array(25);
    expect(engine.copyVramSliceTo(0, asciiBuf)).toBe(25);
    expect(asciiBuf[24]).toBe(0x41);
    const dmBuf = new Uint8Array(256);
    expect(engine.copyVramSliceTo(1, dmBuf)).toBe(256);
    expect(dmBuf[5]).toBe(0xff);

    let memDout = 0;
    for (let i = 0; i < 8; i++) {
      memDout |= engine.getNodeState(asNodeId(41 + i)) << i;
    }
    expect(memDout).toBe(0x5a);

    // writeMemorySlice works even when readOnly: true without advancing currentTick,
    // and syncs dout on the next tick when writing to the currently addressed byte (addr 5)
    const tickBefore = engine.getCurrentTick();
    expect(engine.writeMemorySlice(asComponentId(7), 5, new Uint8Array([0x77, 0x99]))).toEqual({
      ok: true,
    });
    const memOut = new Uint8Array(2);
    expect(engine.copyMemorySlice(asComponentId(7), 5, memOut)).toEqual({ ok: true });
    expect([...memOut]).toEqual([0x77, 0x99]);
    expect(engine.getCurrentTick()).toBe(tickBefore);
    expect(engine.takeVramDirtyFlag(0)).toBe(false);
    // Syncs dout on next tick
    expect(engine.hasPendingGateChange()).toBe(true);
    engine.stepSingleTick();
    let memDoutSynced = 0;
    for (let i = 0; i < 8; i++) {
      memDoutSynced |= engine.getNodeState(asNodeId(41 + i)) << i;
    }
    expect(memDoutSynced).toBe(0x77);

    // Invalid memory RPC args
    expect(engine.copyMemorySlice(asComponentId(8), 0, memOut).ok).toBe(false);
    expect(engine.writeMemorySlice(asComponentId(7), 65_535, new Uint8Array([1, 2])).ok).toBe(
      false,
    );
  });

  it('validates and simulates COMP-037..047 including io_ascii_input default 65 and io_const_1', () => {
    const engine = new MockSimEngine();
    const pin = (n: number) => ({ bitWidth: 1, nodes: [asNodeId(n)] });
    const pins = (start: number, count: number) =>
      Array.from({ length: count }, (_, i) => pin(start + i));

    // Invalid io_ascii_input params
    const badAscii = parseAndValidateNetlist(
      JSON.stringify({
        schemaVersion: 1,
        netlistGeneration: 1,
        nodeCount: 8,
        components: [
          {
            id: 1,
            typeId: 'io_ascii_input',
            inputs: [],
            outputs: pins(0, 8),
            params: { value: 256 },
          },
        ],
      }),
    );
    expect(badAscii.ok).toBe(false);

    const net: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 1,
      nodeCount: 80,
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
          typeId: 'seq_reg_8',
          inputs: [...pins(0, 8), pin(8), pin(9), pin(10)],
          outputs: pins(11, 8),
          params: {},
        },
        {
          id: asComponentId(6),
          typeId: 'seq_ring_4',
          inputs: [pin(9), pin(10), pin(10)],
          outputs: pins(19, 4),
          params: {},
        },
        {
          id: asComponentId(7),
          typeId: 'dec_2to4',
          inputs: [pin(0), pin(1), pin(8)],
          outputs: pins(23, 4),
          params: {},
        },
      ],
    };

    expect(engine.loadNetlist(JSON.stringify(net), 'coldReset').ok).toBe(true);
    // io_ascii_input defaults to 65 ('A' = 0x41)
    let asciiOut = 0;
    for (let i = 0; i < 8; i++) {
      asciiOut |= engine.getNodeState(asNodeId(i)) << i;
    }
    expect(asciiOut).toBe(65);
    expect(engine.getNodeState(asNodeId(8))).toBe(0);

    // Tick 1 settles io_const_1=1 and seq_ring_4 t0=1
    engine.stepSingleTick();
    expect(engine.getNodeState(asNodeId(8))).toBe(1);
    expect(engine.getNodeState(asNodeId(19))).toBe(1);

    // Tick 2 settles dec_2to4(sel=1, en=1) -> y1=1
    engine.stepSingleTick();
    expect(engine.getNodeState(asNodeId(24))).toBe(1);

    // Rising clk captures 65 into seq_reg_8 and advances seq_ring_4 to t1=1
    engine.applyInputPoke(asComponentId(3), INPUT_KIND_SWITCH_SET, 1);
    engine.stepSingleTick();
    let regOut = 0;
    for (let i = 0; i < 8; i++) {
      regOut |= engine.getNodeState(asNodeId(11 + i)) << i;
    }
    expect(regOut).toBe(65);
    expect(engine.getNodeState(asNodeId(20))).toBe(1);
  });
});
