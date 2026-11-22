import { describe, expect, it } from 'vitest';
import { type FlattenedNetlist, asComponentId, asNodeId } from '../../core';
import { MockSimEngine, parseAndValidateNetlist } from '../mockSimEngine';
import { INPUT_KIND_BUTTON_SET, INPUT_KIND_SWITCH_SET } from '../protocol';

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
});
