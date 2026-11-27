import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ComponentIdAllocator,
  type FlattenedNetlist,
  type LogicLevel,
  MAX_SAFE_COMPONENT_ID,
  type NetlistComponent,
  asComponentId,
  asNodeId,
  createEmptyProject,
} from '../core';
import {
  ArenaConsumer,
  ArenaProducer,
  ArenaReader,
  INPUT_KIND_BUTTON_SET,
  INPUT_KIND_SWITCH_SET,
  type MainToWorkerMessage,
  MockSimEngine,
  SIM_STATUS_PAUSED,
  SimulationBridgeError,
  SimulationClient,
  U16_LAYOUT_VERSION,
  U16_RING_CAPACITY,
  U32_MAGIC,
  U32_MAX_NODES,
  U32_READ_IDX,
  U32_WRITE_IDX,
  type WorkerToMainMessage,
  allocateArena,
  parseAndValidateNetlist,
  workerErrorCodeToFaultCode,
} from '../worker';
import { buildRingOscillatorCircuit } from './circuits';
import { type E2EWorkspaceHarness, createE2EWorkspaceHarness } from './harness';
import { InMemoryWorkerTransport } from './mocks';

const activeHarnesses: E2EWorkspaceHarness[] = [];
const activeClients: SimulationClient[] = [];
const activeTransports: InMemoryWorkerTransport[] = [];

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
    readonly strictIsolation?: boolean;
    readonly crossOriginIsolated?: boolean;
    readonly isSecureContext?: boolean;
    readonly onMainToWorker?: (msg: MainToWorkerMessage) => void;
    readonly onWorkerToMain?: (msg: WorkerToMainMessage) => void;
  } = {},
): Promise<{
  readonly client: SimulationClient;
  readonly transport: InMemoryWorkerTransport;
}> {
  vi.stubGlobal('crossOriginIsolated', options.crossOriginIsolated ?? true);
  vi.stubGlobal('isSecureContext', options.isSecureContext ?? true);
  const transport = new InMemoryWorkerTransport({
    manualStepping: options.manualStepping ?? false,
    ...(options.onMainToWorker !== undefined ? { onMainToWorker: options.onMainToWorker } : {}),
    ...(options.onWorkerToMain !== undefined ? { onWorkerToMain: options.onWorkerToMain } : {}),
  });
  activeTransports.push(transport);
  const client = new SimulationClient({
    workerFactory: () => transport,
    strictIsolation: options.strictIsolation ?? true,
    ...(options.initialMaxNodes !== undefined ? { initialMaxNodes: options.initialMaxNodes } : {}),
    ...(options.ringCapacity !== undefined ? { ringCapacity: options.ringCapacity } : {}),
  });
  activeClients.push(client);
  await client.init();
  return { client, transport };
}

function createRawTransportSession(manualStepping = false): {
  readonly transport: InMemoryWorkerTransport;
  sendAndWait(msg: MainToWorkerMessage): Promise<WorkerToMainMessage>;
  waitForReady(): Promise<WorkerToMainMessage>;
} {
  const received: WorkerToMainMessage[] = [];
  const waiters: Array<{
    readonly match: (msg: WorkerToMainMessage) => boolean;
    readonly resolve: (msg: WorkerToMainMessage) => void;
  }> = [];

  const transport = new InMemoryWorkerTransport({
    manualStepping,
    onWorkerToMain: (msg) => {
      received.push(msg);
      for (let i = 0; i < waiters.length; i++) {
        const w = waiters[i];
        if (w?.match(msg)) {
          waiters.splice(i, 1);
          w.resolve(msg);
          return;
        }
      }
    },
  });
  activeTransports.push(transport);

  const waitForMatch = (
    match: (msg: WorkerToMainMessage) => boolean,
  ): Promise<WorkerToMainMessage> => {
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
          (res.type === 'CommandAck' || res.type === 'CommandError') &&
          res.requestId === msg.requestId,
      );
      transport.postMessage(msg);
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

function findAck(
  messages: readonly WorkerToMainMessage[],
  command: MainToWorkerMessage['type'],
): Extract<WorkerToMainMessage, { readonly type: 'CommandAck' }> | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg !== undefined && msg.type === 'CommandAck' && msg.command === command) {
      return msg;
    }
  }
  return undefined;
}

afterEach(() => {
  while (activeHarnesses.length > 0) {
    activeHarnesses.pop()?.dispose();
  }
  while (activeClients.length > 0) {
    activeClients.pop()?.dispose();
  }
  while (activeTransports.length > 0) {
    activeTransports.pop()?.terminate();
  }
  vi.unstubAllGlobals();
});

describe('Phase 4 Tier 2: Simulation Engine Boundaries, Corners & Negative Validation', () => {
  // ---------------------------------------------------------------------------
  // Group 2A: Component & Truth-Table Boundaries
  // ---------------------------------------------------------------------------
  describe('Group 2A: Component & Truth-Table Boundaries', () => {
    it('T2-P4-A1: shared node a === b on all 2-input gates computes exact degenerate truth tables', async () => {
      const { client } = await makeClient();
      const swNode = asNodeId(0);
      await client.loadNetlist(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [swNode] }],
              params: { defaultState: 0 },
            },
            {
              id: asComponentId(2),
              typeId: 'gate_and',
              inputs: [
                { bitWidth: 1, nodes: [swNode] },
                { bitWidth: 1, nodes: [swNode] },
              ],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
              params: {},
            },
            {
              id: asComponentId(3),
              typeId: 'gate_nand',
              inputs: [
                { bitWidth: 1, nodes: [swNode] },
                { bitWidth: 1, nodes: [swNode] },
              ],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
              params: {},
            },
            {
              id: asComponentId(4),
              typeId: 'gate_or',
              inputs: [
                { bitWidth: 1, nodes: [swNode] },
                { bitWidth: 1, nodes: [swNode] },
              ],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(3)] }],
              params: {},
            },
            {
              id: asComponentId(5),
              typeId: 'gate_nor',
              inputs: [
                { bitWidth: 1, nodes: [swNode] },
                { bitWidth: 1, nodes: [swNode] },
              ],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(4)] }],
              params: {},
            },
            {
              id: asComponentId(6),
              typeId: 'gate_xor',
              inputs: [
                { bitWidth: 1, nodes: [swNode] },
                { bitWidth: 1, nodes: [swNode] },
              ],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(5)] }],
              params: {},
            },
          ],
          6,
        ),
        'coldReset',
      );

      await client.stepTick();
      // sw=0: AND=0, NAND=1, OR=0, NOR=1, XOR=0
      expect(client.readNodeState(asNodeId(1))).toBe(0);
      expect(client.readNodeState(asNodeId(2))).toBe(1);
      expect(client.readNodeState(asNodeId(3))).toBe(0);
      expect(client.readNodeState(asNodeId(4))).toBe(1);
      expect(client.readNodeState(asNodeId(5))).toBe(0);

      client.pokeInput(asComponentId(1), 'switch', 1);
      await client.stepTick();
      // sw=1: AND=1, NAND=0, OR=1, NOR=0, XOR=0
      expect(client.readNodeState(asNodeId(1))).toBe(1);
      expect(client.readNodeState(asNodeId(2))).toBe(0);
      expect(client.readNodeState(asNodeId(3))).toBe(1);
      expect(client.readNodeState(asNodeId(4))).toBe(0);
      expect(client.readNodeState(asNodeId(5))).toBe(0);
    });

    it('T2-P4-A2: 256-gate high fanout propagates simultaneously on single tick', async () => {
      const { client } = await makeClient({ initialMaxNodes: 64 });
      const fanout = 256;
      const components: NetlistComponent[] = [
        {
          id: asComponentId(1),
          typeId: 'io_switch',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: { defaultState: 0 },
        },
      ];
      for (let i = 1; i <= fanout; i++) {
        components.push({
          id: asComponentId(i + 1),
          typeId: 'gate_not',
          inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(i)] }],
          params: {},
        });
      }

      await client.loadNetlist(makeRawNetlist(components, fanout + 1), 'coldReset');
      await client.stepTick();

      const snap1 = new Uint8Array(fanout + 1);
      client.readNodeStatesSnapshot(snap1);
      expect(snap1[0]).toBe(0);
      for (let i = 1; i <= fanout; i++) {
        expect(snap1[i]).toBe(1);
      }

      client.pokeInput(asComponentId(1), 'switch', 1);
      await client.stepTick();
      const snap2 = new Uint8Array(fanout + 1);
      client.readNodeStatesSnapshot(snap2);
      expect(snap2[0]).toBe(1);
      for (let i = 1; i <= fanout; i++) {
        expect(snap2[i]).toBe(0);
      }
    });

    it('T2-P4-A3: io_clock accepts halfPeriodTicks = 1 (minimum) and MAX_SAFE_INTEGER', async () => {
      const { client } = await makeClient();
      await client.loadNetlist(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_clock',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              params: { halfPeriodTicks: 1 },
            },
          ],
          1,
          1,
        ),
        'coldReset',
      );

      expect(client.readNodeState(asNodeId(0))).toBe(0);
      await client.stepTick();
      expect(client.readNodeState(asNodeId(0))).toBe(1);
      await client.stepTick();
      expect(client.readNodeState(asNodeId(0))).toBe(0);
      await client.stepTick();
      expect(client.readNodeState(asNodeId(0))).toBe(1);

      await client.loadNetlist(
        makeRawNetlist(
          [
            {
              id: asComponentId(2),
              typeId: 'io_clock',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              params: { halfPeriodTicks: Number.MAX_SAFE_INTEGER },
            },
          ],
          1,
          2,
        ),
        'coldReset',
      );

      await client.stepClockEdge();
      expect(client.readTelemetry().tick).toBe(BigInt(Number.MAX_SAFE_INTEGER));
      expect(client.readNodeState(asNodeId(0))).toBe(1);
    });

    it('T2-P4-A4: unconnected io_led on undriven node remains 0 with zero faults', async () => {
      const { client } = await makeClient();
      await client.loadNetlist(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_led',
              inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              outputs: [],
              params: {},
            },
          ],
          1,
        ),
        'coldReset',
      );

      expect(client.readNodeState(asNodeId(0))).toBe(0);
      for (let i = 0; i < 5; i++) {
        await client.stepTick();
      }
      expect(client.readTelemetry().tick).toBe(5n);
      expect(client.readTelemetry().lastFaultCode).toBe(0);
      expect(client.readNodeState(asNodeId(0))).toBe(0);
    });

    it('T2-P4-A5: 1-gate NOT self-loop and 3-gate odd NOT ring oscillator toggle without loop rejection', async () => {
      const { client } = await makeClient();
      await client.loadNetlist(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'gate_not',
              inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              params: {},
            },
          ],
          1,
        ),
        'coldReset',
      );

      const selfSeq: LogicLevel[] = [client.readNodeState(asNodeId(0))];
      for (let i = 0; i < 4; i++) {
        await client.stepTick();
        selfSeq.push(client.readNodeState(asNodeId(0)));
      }
      expect(selfSeq).toEqual([0, 1, 0, 1, 0]);

      const alloc = new ComponentIdAllocator();
      const ring = buildRingOscillatorCircuit(alloc, 3);
      const h = await makeHarness({
        autoStartPolling: false,
        initialProject: {
          ...createEmptyProject('p4-t2-a5', 'Ring Oscillator', '2026-01-01T00:00:00.000Z'),
          schematic: ring.schematic,
        },
      });
      await h.workspace.waitForWorkerSync();
      expect(h.workspace.hasCompileErrors).toBe(false);

      const inv1 = ring.schematic.components[0];
      expect(inv1).toBeDefined();
      if (inv1 === undefined) return;

      const ringSeq: LogicLevel[] = [h.workspace.getComponentPinStates(inv1.id).out ?? 0];
      for (let i = 0; i < 4; i++) {
        await h.workspace.stepTick();
        h.workspace.pollTelemetryNow();
        ringSeq.push(h.workspace.getComponentPinStates(inv1.id).out ?? 0);
      }
      expect(ringSeq).toEqual([0, 1, 0, 1, 0]);
    });

    it('T2-P4-A6: cross-kind and unknown-ID pokeInput calls are non-mutating no-ops', async () => {
      const netlist = makeRawNetlist(
        [
          {
            id: asComponentId(1),
            typeId: 'io_button',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
            params: {},
          },
          {
            id: asComponentId(2),
            typeId: 'io_switch',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
            params: { defaultState: 0 },
          },
          {
            id: asComponentId(3),
            typeId: 'gate_not',
            inputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
            params: {},
          },
        ],
        3,
      );

      // Direct engine return-value contract
      const engine = new MockSimEngine();
      engine.loadNetlist(JSON.stringify(netlist), 'coldReset');
      expect(engine.applyInputPoke(asComponentId(1), INPUT_KIND_SWITCH_SET, 1)).toBe(false);
      expect(engine.applyInputPoke(asComponentId(2), INPUT_KIND_BUTTON_SET, 1)).toBe(false);
      expect(engine.applyInputPoke(asComponentId(3), INPUT_KIND_BUTTON_SET, 1)).toBe(false);
      expect(engine.applyInputPoke(asComponentId(9999), INPUT_KIND_SWITCH_SET, 1)).toBe(false);

      // Worker-SAB non-mutation check
      const { client } = await makeClient();
      await client.loadNetlist(netlist, 'coldReset');
      client.pokeInput(asComponentId(1), 'switch', 1);
      client.pokeInput(asComponentId(2), 'button', 1);
      client.pokeInput(asComponentId(3), 'button', 1);
      client.pokeInput(asComponentId(9999), 'switch', 1);
      await client.stepTick();

      expect(client.readNodeState(asNodeId(0))).toBe(0);
      expect(client.readNodeState(asNodeId(1))).toBe(0);
      expect(client.readNodeState(asNodeId(2))).toBe(1);
    });
  });

  // ---------------------------------------------------------------------------
  // Group 2B: Timing, Clock Stepping & Scheduler Corner Cases
  // ---------------------------------------------------------------------------
  describe('Group 2B: Timing, Clock Stepping & Scheduler Corner Cases', () => {
    it('T2-P4-B1: StepClockEdge on clockless circuit returns no_clocks and implicitly pauses Running', async () => {
      const acks: WorkerToMainMessage[] = [];
      const { client, transport } = await makeClient({
        manualStepping: true,
        onWorkerToMain: (msg) => acks.push(msg),
      });

      await client.loadNetlist(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              params: { defaultState: 0 },
            },
            {
              id: asComponentId(2),
              typeId: 'gate_not',
              inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
              params: {},
            },
          ],
          2,
        ),
        'coldReset',
      );

      for (let i = 0; i < 5; i++) {
        await client.stepTick();
      }
      await client.setRunState(true);
      transport.stepScheduledSlice(16);

      await client.stepClockEdge();
      const ack = findAck(acks, 'StepClockEdge');
      expect(ack?.stepOutcome).toBe('no_clocks');
      expect(ack?.ticksAdvanced).toBe(0n);
      expect(client.readTelemetry().tick).toBe(5n);
      expect(client.readTelemetry().simStatus).toBe(SIM_STATUS_PAUSED);
    });

    it('T2-P4-B2: StepClockEdge stops with budget_exhausted on 3-NOT oscillator when halfPeriodTicks > budget', async () => {
      const acks: WorkerToMainMessage[] = [];
      const { client } = await makeClient({
        onWorkerToMain: (msg) => acks.push(msg),
      });

      await client.loadNetlist(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'gate_not',
              inputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              params: {},
            },
            {
              id: asComponentId(2),
              typeId: 'gate_not',
              inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
              params: {},
            },
            {
              id: asComponentId(3),
              typeId: 'gate_not',
              inputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
              params: {},
            },
            {
              id: asComponentId(4),
              typeId: 'io_clock',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(3)] }],
              params: { halfPeriodTicks: 1000 },
            },
          ],
          4,
        ),
        'coldReset',
      );

      await client.stepClockEdge(10);
      const ack = findAck(acks, 'StepClockEdge');
      expect(ack?.stepOutcome).toBe('budget_exhausted');
      expect(ack?.ticksAdvanced).toBe(10n);
      expect(client.readTelemetry().tick).toBe(10n);
      expect(client.readNodeState(asNodeId(3))).toBe(0);
    });

    it('T2-P4-B3: StepClockEdge reaches clock_edge_reached when budget equals halfPeriodTicks (10 === 10)', async () => {
      const acks: WorkerToMainMessage[] = [];
      const { client } = await makeClient({
        onWorkerToMain: (msg) => acks.push(msg),
      });

      await client.loadNetlist(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'gate_not',
              inputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              params: {},
            },
            {
              id: asComponentId(2),
              typeId: 'gate_not',
              inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
              params: {},
            },
            {
              id: asComponentId(3),
              typeId: 'gate_not',
              inputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
              params: {},
            },
            {
              id: asComponentId(4),
              typeId: 'io_clock',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(3)] }],
              params: { halfPeriodTicks: 10 },
            },
          ],
          4,
        ),
        'coldReset',
      );

      await client.stepClockEdge(10);
      const ack = findAck(acks, 'StepClockEdge');
      expect(ack?.stepOutcome).toBe('clock_edge_reached');
      expect(ack?.ticksAdvanced).toBe(10n);
      expect(client.readTelemetry().tick).toBe(10n);
      expect(client.readNodeState(asNodeId(3))).toBe(1);
    });

    it('T2-P4-B4: 0-tick pause/no-op, batch-split Run equivalence, and empty canvas (nodeCount: 0) step cleanly', async () => {
      const netlist = makeRawNetlist(
        [
          {
            id: asComponentId(1),
            typeId: 'io_clock',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
            params: { halfPeriodTicks: 7 },
          },
          {
            id: asComponentId(2),
            typeId: 'gate_not',
            inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
            params: {},
          },
          {
            id: asComponentId(3),
            typeId: 'gate_not',
            inputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
            params: {},
          },
          {
            id: asComponentId(4),
            typeId: 'io_led',
            inputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
            outputs: [],
            params: {},
          },
        ],
        3,
      );

      // Worker/Client Run comparison with manualStepping:
      // - 0ms slice produces 0 ticks (idempotent no-op)
      // - Batch-split Run (17ms + 33ms + 1ms = 51 ticks) matches single-slice Run (50ms + 1ms = 51 ticks)
      const { client: clientA, transport: transportA } = await makeClient({ manualStepping: true });
      const { client: clientB, transport: transportB } = await makeClient({ manualStepping: true });
      await clientA.loadNetlist(netlist, 'coldReset');
      await clientB.loadNetlist(netlist, 'coldReset');

      await clientA.setTargetHz(1000);
      await clientB.setTargetHz(1000);

      // 0-tick elapsed no-op while Running, then Pause leaves tick=0n and node_states unchanged
      await clientA.setRunState(true);
      transportA.stepScheduledSlice(0);
      await clientA.setRunState(false);
      expect(clientA.readTelemetry().tick).toBe(0n);
      expect(clientA.readNodeState(asNodeId(0))).toBe(0);
      expect(clientA.readNodeState(asNodeId(1))).toBe(0);
      expect(clientA.readNodeState(asNodeId(2))).toBe(0);

      // Batch A: 50ms slice -> 50 ticks at Tick(50)
      await clientA.setRunState(true);
      transportA.stepScheduledSlice(50);
      await clientA.setRunState(false);

      // Batch B: 17ms + 33ms slices -> 17 + 33 = 50 ticks at Tick(50)
      await clientB.setRunState(true);
      transportB.stepScheduledSlice(17);
      expect(clientB.readTelemetry().tick).toBe(17n);
      transportB.stepScheduledSlice(50);
      await clientB.setRunState(false);

      const snapA50 = new Uint8Array(3);
      const snapB50 = new Uint8Array(3);
      expect(clientA.readNodeStatesSnapshot(snapA50)).toBe(3);
      expect(clientB.readNodeStatesSnapshot(snapB50)).toBe(3);
      expect(clientA.readTelemetry().tick).toBe(50n);
      expect(clientB.readTelemetry().tick).toBe(50n);
      expect([...snapA50]).toEqual([...snapB50]);
      // At Tick(50) with halfPeriodTicks=7: edge 7 at Tick(49) sets clk=1, Tick(50) sets not1=0, not2=0
      expect([...snapA50]).toEqual([1, 0, 0]);

      // Advance 1 more tick via Run slice on both: Tick(51) flips not2=1 identically
      await clientA.setRunState(true);
      transportA.stepScheduledSlice(51);
      await clientA.setRunState(false);
      await clientB.setRunState(true);
      transportB.stepScheduledSlice(51);
      await clientB.setRunState(false);

      const snapA51 = new Uint8Array(3);
      const snapB51 = new Uint8Array(3);
      clientA.readNodeStatesSnapshot(snapA51);
      clientB.readNodeStatesSnapshot(snapB51);
      expect(clientA.readTelemetry().tick).toBe(51n);
      expect(clientB.readTelemetry().tick).toBe(51n);
      expect([...snapA51]).toEqual([...snapB51]);
      expect([...snapA51]).toEqual([1, 0, 1]);

      const acks: WorkerToMainMessage[] = [];
      const { client } = await makeClient({ onWorkerToMain: (msg) => acks.push(msg) });
      await client.loadNetlist(makeRawNetlist([], 0), 'coldReset');
      await client.stepTick();
      expect(client.readTelemetry().tick).toBe(1n);
      expect(client.readTelemetry().activeNodeCount).toBe(0);
      const snap = new Uint8Array(8);
      expect(client.readNodeStatesSnapshot(snap)).toBe(0);

      await client.stepClockEdge();
      expect(findAck(acks, 'StepClockEdge')?.stepOutcome).toBe('no_clocks');
      await client.reset();
      expect(client.readTelemetry().tick).toBe(0n);
    });

    it('T2-P4-B5: invalid SetTargetHz (0, -10, NaN, Infinity, 1e15) is rejected without altering TARGET_MILLIHZ', async () => {
      const { client } = await makeClient();
      await client.setTargetHz(500);
      expect(client.readTelemetry().targetMilliHz).toBe(500_000n);

      for (const badHz of [
        0,
        -10,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        1e15,
      ]) {
        await expect(client.setTargetHz(badHz)).rejects.toBeInstanceOf(SimulationBridgeError);
        expect(client.readTelemetry().targetMilliHz).toBe(500_000n);
      }

      // Worker-level validation when raw IPC message bypasses client check
      const session = createRawTransportSession();
      await session.waitForReady();
      const { sab } = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 64 });
      const initAck = await session.sendAndWait({
        type: 'InitArena',
        requestId: 1,
        sab,
        arenaGeneration: 1,
      });
      expect(initAck.type).toBe('CommandAck');

      const errMsg = await session.sendAndWait({
        type: 'SetTargetHz',
        requestId: 2,
        targetHz: -5,
      });
      expect(errMsg.type).toBe('CommandError');
      if (errMsg.type === 'CommandError') {
        expect(errMsg.code).toBe('INVALID_COMMAND_ARGS');
      }
    });

    it('T2-P4-B6: Tick(0)->Tick(1) gate-to-gate propagation prevents combinational pass-through (sw(1)->AND->NOT)', async () => {
      const { client } = await makeClient();
      await client.loadNetlist(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              params: { defaultState: 1 },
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
              typeId: 'gate_and',
              inputs: [
                { bitWidth: 1, nodes: [asNodeId(0)] },
                { bitWidth: 1, nodes: [asNodeId(1)] },
              ],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
              params: {},
            },
            {
              id: asComponentId(4),
              typeId: 'gate_not',
              inputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(3)] }],
              params: {},
            },
            {
              id: asComponentId(5),
              typeId: 'io_led',
              inputs: [{ bitWidth: 1, nodes: [asNodeId(3)] }],
              outputs: [],
              params: {},
            },
          ],
          4,
        ),
        'coldReset',
      );

      // Tick(0): switches=1, AND=0, NOT=0
      expect(client.readNodeState(asNodeId(0))).toBe(1);
      expect(client.readNodeState(asNodeId(1))).toBe(1);
      expect(client.readNodeState(asNodeId(2))).toBe(0);
      expect(client.readNodeState(asNodeId(3))).toBe(0);

      // Tick(1): AND settles to 1, NOT saw AND=0 at Tick(0) so NOT settles to 1
      await client.stepTick();
      expect(client.readNodeState(asNodeId(2))).toBe(1);
      expect(client.readNodeState(asNodeId(3))).toBe(1);

      // Tick(2): NOT sees AND=1 from Tick(1) so NOT settles to 0
      await client.stepTick();
      expect(client.readNodeState(asNodeId(2))).toBe(1);
      expect(client.readNodeState(asNodeId(3))).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------
  // Group 2C: JSON Syntax, All 9 NetlistError Rules & preserveState Corners
  // ---------------------------------------------------------------------------
  describe('Group 2C: Netlist Validation Errors & preserveState Corner Cases', () => {
    it('T2-P4-C1: JSON syntax errors and non-object roots fail transactionally keeping prior valid state', async () => {
      const session = createRawTransportSession();
      await session.waitForReady();
      const { sab } = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 64 });
      const reader = new ArenaReader(sab);

      await session.sendAndWait({
        type: 'InitArena',
        requestId: 1,
        sab,
        arenaGeneration: 1,
      });

      const validNetlist = makeRawNetlist(
        [
          {
            id: asComponentId(1),
            typeId: 'io_switch',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
            params: { defaultState: 1 },
          },
          {
            id: asComponentId(2),
            typeId: 'gate_not',
            inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
            params: {},
          },
        ],
        2,
        1,
      );
      await session.sendAndWait({
        type: 'LoadNetlist',
        requestId: 2,
        netlistJson: JSON.stringify(validNetlist),
        mode: 'coldReset',
        ringWriteIdxAtSend: 0,
      });
      await session.sendAndWait({ type: 'StepTick', requestId: 3 });
      await session.sendAndWait({ type: 'StepTick', requestId: 4 });
      expect(reader.readTelemetry().tick).toBe(2n);

      let nextReq = 10;
      for (const badSyntax of ['{bad json', '']) {
        const res = await session.sendAndWait({
          type: 'LoadNetlist',
          requestId: nextReq++,
          netlistJson: badSyntax,
          mode: 'preserveState',
          ringWriteIdxAtSend: 0,
        });
        expect(res.type).toBe('CommandError');
        if (res.type === 'CommandError') {
          expect(res.code).toBe('NETLIST_JSON_SYNTAX_ERROR');
        }
      }

      for (const nonObject of ['null', '[]', '42', '"hello"']) {
        const res = await session.sendAndWait({
          type: 'LoadNetlist',
          requestId: nextReq++,
          netlistJson: nonObject,
          mode: 'preserveState',
          ringWriteIdxAtSend: 0,
        });
        expect(res.type).toBe('CommandError');
        if (res.type === 'CommandError') {
          expect(res.code).toBe('NETLIST_VALIDATION_ERROR');
        }
      }

      const telemetry = reader.readTelemetry();
      expect(telemetry.tick).toBe(2n);
      expect(telemetry.appliedNetlistGen).toBe(1);
      expect(reader.readNodeState(asNodeId(0))).toBe(1);
      expect(reader.readNodeState(asNodeId(1))).toBe(0);
    });

    it('T2-P4-C2: validates UnsupportedSchemaVersion, InvalidComponentId, and DuplicateComponentId', async () => {
      const session = createRawTransportSession();
      await session.waitForReady();
      const { sab } = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 64 });
      await session.sendAndWait({ type: 'InitArena', requestId: 1, sab, arenaGeneration: 1 });

      const cases: readonly {
        readonly json: string;
        readonly expectedKind:
          | 'UnsupportedSchemaVersion'
          | 'InvalidComponentId'
          | 'DuplicateComponentId';
      }[] = [
        {
          json: JSON.stringify({
            schemaVersion: 2,
            netlistGeneration: 1,
            nodeCount: 0,
            components: [],
          }),
          expectedKind: 'UnsupportedSchemaVersion',
        },
        {
          json: JSON.stringify({
            schemaVersion: 1,
            netlistGeneration: 1,
            nodeCount: 1,
            components: [
              {
                id: 0,
                typeId: 'io_switch',
                inputs: [],
                outputs: [{ bitWidth: 1, nodes: [0] }],
                params: { defaultState: 0 },
              },
            ],
          }),
          expectedKind: 'InvalidComponentId',
        },
        {
          json: JSON.stringify({
            schemaVersion: 1,
            netlistGeneration: 1,
            nodeCount: 1,
            components: [
              {
                id: MAX_SAFE_COMPONENT_ID + 1,
                typeId: 'io_switch',
                inputs: [],
                outputs: [{ bitWidth: 1, nodes: [0] }],
                params: { defaultState: 0 },
              },
            ],
          }),
          expectedKind: 'InvalidComponentId',
        },
        {
          json: JSON.stringify({
            schemaVersion: 1,
            netlistGeneration: 1,
            nodeCount: 2,
            components: [
              {
                id: 7,
                typeId: 'io_switch',
                inputs: [],
                outputs: [{ bitWidth: 1, nodes: [0] }],
                params: { defaultState: 0 },
              },
              {
                id: 7,
                typeId: 'io_switch',
                inputs: [],
                outputs: [{ bitWidth: 1, nodes: [1] }],
                params: { defaultState: 0 },
              },
            ],
          }),
          expectedKind: 'DuplicateComponentId',
        },
      ];

      let reqId = 10;
      for (const c of cases) {
        const res = await session.sendAndWait({
          type: 'LoadNetlist',
          requestId: reqId++,
          netlistJson: c.json,
          mode: 'coldReset',
          ringWriteIdxAtSend: 0,
        });
        expect(res.type).toBe('CommandError');
        if (res.type === 'CommandError') {
          expect(res.code).toBe('NETLIST_VALIDATION_ERROR');
          expect(res.diagnostic?.kind).toBe(c.expectedKind);
        }
      }
    });

    it('T2-P4-C3: validates UnknownComponentType, InvalidPinArity, and UnsupportedBitWidth', async () => {
      const session = createRawTransportSession();
      await session.waitForReady();
      const { sab } = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 64 });
      await session.sendAndWait({ type: 'InitArena', requestId: 1, sab, arenaGeneration: 1 });

      const cases: readonly {
        readonly json: string;
        readonly expectedKind: 'UnknownComponentType' | 'InvalidPinArity' | 'UnsupportedBitWidth';
      }[] = [
        {
          json: JSON.stringify({
            schemaVersion: 1,
            netlistGeneration: 1,
            nodeCount: 1,
            components: [
              {
                id: 1,
                typeId: 'gate_unknown',
                inputs: [{ bitWidth: 1, nodes: [0] }],
                outputs: [],
                params: {},
              },
            ],
          }),
          expectedKind: 'UnknownComponentType',
        },
        {
          json: JSON.stringify({
            schemaVersion: 1,
            netlistGeneration: 1,
            nodeCount: 2,
            components: [
              {
                id: 1,
                typeId: 'gate_not',
                inputs: [
                  { bitWidth: 1, nodes: [0] },
                  { bitWidth: 1, nodes: [0] },
                ],
                outputs: [{ bitWidth: 1, nodes: [1] }],
                params: {},
              },
            ],
          }),
          expectedKind: 'InvalidPinArity',
        },
        {
          json: JSON.stringify({
            schemaVersion: 1,
            netlistGeneration: 1,
            nodeCount: 2,
            components: [
              {
                id: 1,
                typeId: 'io_led',
                inputs: [{ bitWidth: 1, nodes: [0] }],
                outputs: [{ bitWidth: 1, nodes: [1] }],
                params: {},
              },
            ],
          }),
          expectedKind: 'InvalidPinArity',
        },
        {
          json: JSON.stringify({
            schemaVersion: 1,
            netlistGeneration: 1,
            nodeCount: 2,
            components: [
              {
                id: 1,
                typeId: 'gate_not',
                inputs: [{ bitWidth: 8, nodes: [0] }],
                outputs: [{ bitWidth: 1, nodes: [1] }],
                params: {},
              },
            ],
          }),
          expectedKind: 'UnsupportedBitWidth',
        },
        {
          json: JSON.stringify({
            schemaVersion: 1,
            netlistGeneration: 1,
            nodeCount: 2,
            components: [
              {
                id: 1,
                typeId: 'gate_not',
                inputs: [{ bitWidth: 1, nodes: [] }],
                outputs: [{ bitWidth: 1, nodes: [1] }],
                params: {},
              },
            ],
          }),
          expectedKind: 'UnsupportedBitWidth',
        },
      ];

      let reqId = 10;
      for (const c of cases) {
        const res = await session.sendAndWait({
          type: 'LoadNetlist',
          requestId: reqId++,
          netlistJson: c.json,
          mode: 'coldReset',
          ringWriteIdxAtSend: 0,
        });
        expect(res.type).toBe('CommandError');
        if (res.type === 'CommandError') {
          expect(res.code).toBe('NETLIST_VALIDATION_ERROR');
          expect(res.diagnostic?.kind).toBe(c.expectedKind);
        }
      }
    });

    it('T2-P4-C4: validates NodeOutOfBounds, MultiDriverNode, and InvalidParam', async () => {
      const session = createRawTransportSession();
      await session.waitForReady();
      const { sab } = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 64 });
      await session.sendAndWait({ type: 'InitArena', requestId: 1, sab, arenaGeneration: 1 });

      const outOfBoundsRes = await session.sendAndWait({
        type: 'LoadNetlist',
        requestId: 10,
        netlistJson: JSON.stringify({
          schemaVersion: 1,
          netlistGeneration: 1,
          nodeCount: 3,
          components: [
            {
              id: 1,
              typeId: 'io_led',
              inputs: [{ bitWidth: 1, nodes: [3] }],
              outputs: [],
              params: {},
            },
          ],
        }),
        mode: 'coldReset',
        ringWriteIdxAtSend: 0,
      });
      expect(outOfBoundsRes.type).toBe('CommandError');
      if (outOfBoundsRes.type === 'CommandError') {
        expect(outOfBoundsRes.code).toBe('NETLIST_VALIDATION_ERROR');
        expect(outOfBoundsRes.diagnostic?.kind).toBe('NodeOutOfBounds');
      }

      const multiDriverRes = await session.sendAndWait({
        type: 'LoadNetlist',
        requestId: 11,
        netlistJson: JSON.stringify({
          schemaVersion: 1,
          netlistGeneration: 1,
          nodeCount: 1,
          components: [
            {
              id: 10,
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [0] }],
              params: { defaultState: 0 },
            },
            {
              id: 20,
              typeId: 'io_clock',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [0] }],
              params: { halfPeriodTicks: 2 },
            },
          ],
        }),
        mode: 'coldReset',
        ringWriteIdxAtSend: 0,
      });
      expect(multiDriverRes.type).toBe('CommandError');
      if (multiDriverRes.type === 'CommandError') {
        expect(multiDriverRes.code).toBe('NETLIST_VALIDATION_ERROR');
        expect(multiDriverRes.diagnostic?.kind).toBe('MultiDriverNode');
        expect(multiDriverRes.diagnostic?.componentId).toBe(10);
        expect(multiDriverRes.diagnostic?.secondaryComponentId).toBe(20);
        expect(multiDriverRes.diagnostic?.nodeId).toBe(0);
      }

      let reqId = 12;
      for (const badParamJson of [
        JSON.stringify({
          schemaVersion: 1,
          netlistGeneration: 1,
          nodeCount: 1,
          components: [
            {
              id: 1,
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [0] }],
              params: { defaultState: 2 },
            },
          ],
        }),
        JSON.stringify({
          schemaVersion: 1,
          netlistGeneration: 1,
          nodeCount: 1,
          components: [
            {
              id: 1,
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [0] }],
              params: { defaultState: -1 },
            },
          ],
        }),
        JSON.stringify({
          schemaVersion: 1,
          netlistGeneration: 1,
          nodeCount: 1,
          components: [
            {
              id: 1,
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [0] }],
              params: { defaultState: 0.5 },
            },
          ],
        }),
        JSON.stringify({
          schemaVersion: 1,
          netlistGeneration: 1,
          nodeCount: 1,
          components: [
            {
              id: 1,
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [0] }],
              params: {},
            },
          ],
        }),
        JSON.stringify({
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
        }),
        JSON.stringify({
          schemaVersion: 1,
          netlistGeneration: 1,
          nodeCount: 1,
          components: [
            {
              id: 1,
              typeId: 'io_clock',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [0] }],
              params: { halfPeriodTicks: -4 },
            },
          ],
        }),
        JSON.stringify({
          schemaVersion: 1,
          netlistGeneration: 1,
          nodeCount: 1,
          components: [
            {
              id: 1,
              typeId: 'io_clock',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [0] }],
              params: { halfPeriodTicks: 2.5 },
            },
          ],
        }),
        JSON.stringify({
          schemaVersion: 1,
          netlistGeneration: 1,
          nodeCount: 1,
          components: [
            {
              id: 1,
              typeId: 'io_clock',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [0] }],
              params: {},
            },
          ],
        }),
      ]) {
        const res = await session.sendAndWait({
          type: 'LoadNetlist',
          requestId: reqId++,
          netlistJson: badParamJson,
          mode: 'coldReset',
          ringWriteIdxAtSend: 0,
        });
        expect(res.type).toBe('CommandError');
        if (res.type === 'CommandError') {
          expect(res.code).toBe('NETLIST_VALIDATION_ERROR');
          expect(res.diagnostic?.kind).toBe('InvalidParam');
        }
      }
      expect(
        parseAndValidateNetlist(
          '{"schemaVersion":1,"netlistGeneration":1,"nodeCount":0,"components":[]}',
        ).ok,
      ).toBe(true);
    });

    it('T2-P4-C5: preserveState io_switch.defaultState follows all 3 actuation/tick rules', async () => {
      const makeSwitchNetlist = (defaultState: LogicLevel, gen: number): FlattenedNetlist =>
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              params: { defaultState },
            },
            {
              id: asComponentId(2),
              typeId: 'gate_not',
              inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
              params: {},
            },
          ],
          2,
          gen,
        );

      // Case (a): !has_been_actuated && Tick(0) -> updates immediately
      {
        const { client } = await makeClient();
        await client.loadNetlist(makeSwitchNetlist(0, 1), 'coldReset');
        expect(client.readNodeState(asNodeId(0))).toBe(0);
        await client.loadNetlist(makeSwitchNetlist(1, 2), 'preserveState');
        expect(client.readNodeState(asNodeId(0))).toBe(1);
        await client.stepTick();
        expect(client.readNodeState(asNodeId(1))).toBe(0);
      }

      // Case (b): has_been_actuated && Tick(0) -> keeps current level until Reset
      {
        const { client } = await makeClient();
        await client.loadNetlist(makeSwitchNetlist(0, 1), 'coldReset');
        client.pokeInput(asComponentId(1), 'switch', 1);
        client.pokeInput(asComponentId(1), 'switch', 0);
        await client.loadNetlist(makeSwitchNetlist(1, 2), 'preserveState');
        expect(client.readNodeState(asNodeId(0))).toBe(0);
        await client.reset();
        expect(client.readNodeState(asNodeId(0))).toBe(1);
      }

      // Case (c): !has_been_actuated && Tick(>0) -> keeps current level until Reset
      {
        const { client } = await makeClient();
        await client.loadNetlist(makeSwitchNetlist(0, 1), 'coldReset');
        await client.stepTick();
        await client.stepTick();
        expect(client.readTelemetry().tick).toBe(2n);

        await client.loadNetlist(makeSwitchNetlist(1, 2), 'preserveState');
        expect(client.readNodeState(asNodeId(0))).toBe(0);
        await client.reset();
        expect(client.readNodeState(asNodeId(0))).toBe(1);
      }
    });

    it('T2-P4-C6: preserveState clamps io_clock shrink/grow and resets component when type changes at same ID', async () => {
      const acks: WorkerToMainMessage[] = [];
      const { client } = await makeClient({ onWorkerToMain: (msg) => acks.push(msg) });

      const makeClockNetlist = (halfPeriodTicks: number, gen: number): FlattenedNetlist =>
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_clock',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              params: { halfPeriodTicks },
            },
          ],
          1,
          gen,
        );

      // Shrink: 100 -> 5 when remaining=40 => min(40, 5) = 5
      await client.loadNetlist(makeClockNetlist(100, 1), 'coldReset');
      for (let i = 0; i < 60; i++) {
        await client.stepTick();
      }
      await client.loadNetlist(makeClockNetlist(5, 2), 'preserveState');
      await client.stepClockEdge();
      expect(findAck(acks, 'StepClockEdge')?.ticksAdvanced).toBe(5n);

      // Grow: 5 -> 100 when remaining=3 => min(3, 100) = 3, then next edge is 100
      await client.stepTick();
      await client.stepTick();
      await client.loadNetlist(makeClockNetlist(100, 3), 'preserveState');
      await client.stepClockEdge();
      expect(findAck(acks, 'StepClockEdge')?.ticksAdvanced).toBe(3n);
      await client.stepClockEdge();
      expect(findAck(acks, 'StepClockEdge')?.ticksAdvanced).toBe(100n);

      // Type replacement at same ComponentId resets state fresh
      await client.loadNetlist(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'gate_nand',
              inputs: [
                { bitWidth: 1, nodes: [asNodeId(0)] },
                { bitWidth: 1, nodes: [asNodeId(0)] },
              ],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
              params: {},
            },
          ],
          2,
          4,
        ),
        'coldReset',
      );
      await client.stepTick();
      expect(client.readNodeState(asNodeId(1))).toBe(1);

      await client.loadNetlist(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'gate_and',
              inputs: [
                { bitWidth: 1, nodes: [asNodeId(0)] },
                { bitWidth: 1, nodes: [asNodeId(0)] },
              ],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
              params: {},
            },
          ],
          2,
          5,
        ),
        'preserveState',
      );
      expect(client.readNodeState(asNodeId(1))).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------
  // Group 2D: SAB Arena, SPSC Ring, Isolation & Fence Reconciliation
  // ---------------------------------------------------------------------------
  describe('Group 2D: SAB Arena, SPSC Ring, Isolation & Fence Reconciliation', () => {
    it('T2-P4-D1: worker rejects invalid SAB headers with INVALID_ARENA_HEADER and LAST_FAULT_CODE = 2', async () => {
      const badMagic = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 64 }).sab;
      new Uint32Array(badMagic)[U32_MAGIC] = 0xdead_beef;

      const badVersion = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 64 }).sab;
      new Uint16Array(badVersion)[U16_LAYOUT_VERSION] = 2;

      const badRingCap = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 64 }).sab;
      new Uint16Array(badRingCap)[U16_RING_CAPACITY] = 100;

      const badMaxNodes = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 64 }).sab;
      new Uint32Array(badMaxNodes)[U32_MAX_NODES] = 32;

      const truncatedSab = new SharedArrayBuffer(128);

      let reqId = 1;
      for (const badSab of [badMagic, badVersion, badRingCap, badMaxNodes, truncatedSab]) {
        const session = createRawTransportSession();
        await session.waitForReady();
        const res = await session.sendAndWait({
          type: 'InitArena',
          requestId: reqId++,
          sab: badSab,
          arenaGeneration: 1,
        });
        expect(res.type).toBe('CommandError');
        if (res.type === 'CommandError') {
          expect(res.code).toBe('INVALID_ARENA_HEADER');
        }
      }

      // Also verify LAST_FAULT_CODE = 2 when bad nextArena is attached to LoadNetlist
      const session = createRawTransportSession();
      await session.waitForReady();
      const good = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 64 }).sab;
      const reader = new ArenaReader(good);
      await session.sendAndWait({
        type: 'InitArena',
        requestId: 50,
        sab: good,
        arenaGeneration: 1,
      });
      const badNext = allocateArena({ arenaGeneration: 2, maxNodes: 64, ringCapacity: 64 }).sab;
      new Uint32Array(badNext)[U32_MAGIC] = 0x0000_0000;

      const errRes = await session.sendAndWait({
        type: 'LoadNetlist',
        requestId: 51,
        netlistJson: JSON.stringify(makeRawNetlist([], 0, 1)),
        mode: 'coldReset',
        ringWriteIdxAtSend: 0,
        nextArena: { sab: badNext, arenaGeneration: 2 },
      });
      expect(errRes.type).toBe('CommandError');
      if (errRes.type === 'CommandError') {
        expect(errRes.code).toBe('INVALID_ARENA_HEADER');
      }
      expect(reader.readTelemetry().lastFaultCode).toBe(
        workerErrorCodeToFaultCode('INVALID_ARENA_HEADER'),
      );
      expect(reader.readTelemetry().lastFaultCode).toBe(2);
    });

    it('T2-P4-D2: ARENA_CAPACITY_EXCEEDED without nextArena preserves prior valid state', async () => {
      const session = createRawTransportSession();
      await session.waitForReady();
      const { sab } = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 64 });
      const reader = new ArenaReader(sab);

      await session.sendAndWait({ type: 'InitArena', requestId: 1, sab, arenaGeneration: 1 });
      await session.sendAndWait({
        type: 'LoadNetlist',
        requestId: 2,
        netlistJson: JSON.stringify(
          makeRawNetlist(
            [
              {
                id: asComponentId(1),
                typeId: 'io_switch',
                inputs: [],
                outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
                params: { defaultState: 1 },
              },
            ],
            4,
            1,
          ),
        ),
        mode: 'coldReset',
        ringWriteIdxAtSend: 0,
      });
      await session.sendAndWait({ type: 'StepTick', requestId: 3 });
      expect(reader.readTelemetry().tick).toBe(1n);

      const errRes = await session.sendAndWait({
        type: 'LoadNetlist',
        requestId: 4,
        netlistJson: JSON.stringify(makeRawNetlist([], 128, 2)),
        mode: 'preserveState',
        ringWriteIdxAtSend: 0,
      });
      expect(errRes.type).toBe('CommandError');
      if (errRes.type === 'CommandError') {
        expect(errRes.code).toBe('ARENA_CAPACITY_EXCEEDED');
      }
      expect(reader.readTelemetry().lastFaultCode).toBe(
        workerErrorCodeToFaultCode('ARENA_CAPACITY_EXCEEDED'),
      );
      expect(reader.readTelemetry().tick).toBe(1n);
      expect(reader.readTelemetry().appliedNetlistGen).toBe(1);
      expect(reader.readNodeState(asNodeId(0))).toBe(1);
    });

    it('T2-P4-D3: SPSC full-ring overflow coalesces button release (btn(1)->btn(0) never stuck 1) preserving FIFO across IDs', () => {
      const { sab } = allocateArena({ arenaGeneration: 1, ringCapacity: 64, maxNodes: 64 });
      const producer = new ArenaProducer(sab);
      const consumer = new ArenaConsumer(sab);

      // Fill all 64 slots without draining
      for (let i = 0; i < 64; i++) {
        producer.enqueue(asComponentId(100 + i), INPUT_KIND_SWITCH_SET, 1);
      }
      expect(producer.getCoalescedOverflowCount()).toBe(0);

      // Overflow pokes: btn(1) -> btn(0) + sw(1)
      producer.enqueue(asComponentId(1), INPUT_KIND_BUTTON_SET, 1);
      producer.enqueue(asComponentId(1), INPUT_KIND_BUTTON_SET, 0);
      producer.enqueue(asComponentId(2), INPUT_KIND_SWITCH_SET, 1);

      expect(producer.getCoalescedOverflowCount()).toBe(3);
      expect(producer.getPendingPokeCount()).toBe(2);

      // Consumer drains initial 64 slots, then producer flushes coalesced pokes
      const initialDrained = consumer.drainUpTo();
      expect(initialDrained).toHaveLength(64);

      const flushedCount = producer.flushPendingPokes();
      expect(flushedCount).toBe(2);
      expect(producer.getPendingPokeCount()).toBe(0);

      const tailDrained = consumer.drainUpTo();
      expect(tailDrained).toHaveLength(2);
      expect(tailDrained[0]?.componentId).toBe(1);
      expect(tailDrained[0]?.kind).toBe(INPUT_KIND_BUTTON_SET);
      expect(tailDrained[0]?.level).toBe(0);
      expect(tailDrained[1]?.componentId).toBe(2);
      expect(tailDrained[1]?.kind).toBe(INPUT_KIND_SWITCH_SET);
      expect(tailDrained[1]?.level).toBe(1);
    });

    it('T2-P4-D4: SPSC u32 indices wrap cleanly across 0xFFFF_FFFF -> 0x0000_0000', () => {
      const { sab } = allocateArena({ arenaGeneration: 1, ringCapacity: 64, maxNodes: 64 });
      const u32 = new Uint32Array(sab);
      const startIdx = 0xffff_fffa;
      Atomics.store(u32, U32_WRITE_IDX, startIdx);
      Atomics.store(u32, U32_READ_IDX, startIdx);

      const producer = new ArenaProducer(sab);
      const consumer = new ArenaConsumer(sab);

      for (let i = 0; i < 20; i++) {
        producer.enqueue(
          asComponentId(1 + i),
          i % 2 === 0 ? INPUT_KIND_BUTTON_SET : INPUT_KIND_SWITCH_SET,
          (i % 2) as LogicLevel,
        );
      }

      const expectedWrappedIdx = (startIdx + 20) >>> 0;
      expect(expectedWrappedIdx).toBe(14);
      expect(producer.getWriteIdx()).toBe(expectedWrappedIdx);
      expect(producer.getCoalescedOverflowCount()).toBe(0);

      const drained = consumer.drainUpTo();
      expect(drained).toHaveLength(20);
      expect(consumer.getReadIdx()).toBe(expectedWrappedIdx);

      for (let i = 0; i < 20; i++) {
        expect(drained[i]?.componentId).toBe(1 + i);
        expect(drained[i]?.ringIdx).toBe((startIdx + i) >>> 0);
        expect(drained[i]?.level).toBe((i % 2) as LogicLevel);
      }
      expect(consumer.drainUpTo()).toHaveLength(0);
    });

    it('T2-P4-D5: missing COOP/COEP isolation rejects under strictIsolation: true and falls back to degraded-mock otherwise', async () => {
      vi.stubGlobal('crossOriginIsolated', false);
      vi.stubGlobal('isSecureContext', true);

      const strictClient = new SimulationClient({ strictIsolation: true });
      activeClients.push(strictClient);
      let caughtErr: unknown = null;
      try {
        await strictClient.init();
      } catch (err) {
        caughtErr = err;
      }
      expect(caughtErr).toBeInstanceOf(SimulationBridgeError);
      if (caughtErr instanceof SimulationBridgeError) {
        expect(caughtErr.code).toBe('CROSS_ORIGIN_ISOLATION_MISSING');
      }
      expect(strictClient.mode).toBe('uninitialized');

      // Non-strict fallback with isSecureContext = false
      vi.stubGlobal('isSecureContext', false);
      const degradedClient = new SimulationClient({ strictIsolation: false });
      activeClients.push(degradedClient);
      await degradedClient.init();

      expect(degradedClient.mode).toBe('degraded-mock');
      expect(degradedClient.isolationError?.code).toBe('CROSS_ORIGIN_ISOLATION_MISSING');

      await degradedClient.loadNetlist(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'gate_not',
              inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
              params: {},
            },
          ],
          2,
        ),
        'coldReset',
      );
      await degradedClient.stepTick();
      expect(degradedClient.readNodeState(asNodeId(1))).toBe(1);
    });

    it('T2-P4-D6: Reset reconciles physical heldButtons and ignores stale heldButtons after post-fence release', async () => {
      const session = createRawTransportSession(true);
      await session.waitForReady();
      const { sab } = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 64 });
      const producer = new ArenaProducer(sab);
      const reader = new ArenaReader(sab);

      await session.sendAndWait({ type: 'InitArena', requestId: 1, sab, arenaGeneration: 1 });
      await session.sendAndWait({
        type: 'LoadNetlist',
        requestId: 2,
        netlistJson: JSON.stringify(
          makeRawNetlist(
            [
              {
                id: asComponentId(1),
                typeId: 'io_button',
                inputs: [],
                outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
                params: {},
              },
            ],
            1,
          ),
        ),
        mode: 'coldReset',
        ringWriteIdxAtSend: 0,
      });

      // Part 1: Held button with no post-fence release stays 1 across Reset
      await session.sendAndWait({ type: 'Run', requestId: 3 });
      producer.enqueue(asComponentId(1), INPUT_KIND_BUTTON_SET, 1);
      session.transport.stepScheduledSlice(16);
      expect(reader.readNodeState(asNodeId(0))).toBe(1);

      await session.sendAndWait({
        type: 'Reset',
        requestId: 4,
        ringWriteIdxAtSend: producer.getWriteIdx(),
        heldButtons: [asComponentId(1)],
      });
      expect(reader.readNodeState(asNodeId(0))).toBe(1);

      // Part 2: Pre-fence ButtonSet(0) drained BEFORE ringWriteIdxAtSend (ringIdx < ringWriteIdxAtSend)
      // must NOT override heldButtons: [1], so btn.out restores to 1 across Reset.
      await session.sendAndWait({ type: 'Run', requestId: 5 });
      const drainedBtn0RingIdx = producer.getWriteIdx();
      producer.enqueue(asComponentId(1), INPUT_KIND_BUTTON_SET, 0);
      producer.enqueue(asComponentId(999), INPUT_KIND_SWITCH_SET, 1);
      session.transport.stepScheduledSlice(32);
      expect(reader.readNodeState(asNodeId(0))).toBe(0);

      const preFenceWriteIdx = producer.getWriteIdx();
      expect(preFenceWriteIdx).toBeGreaterThan(drainedBtn0RingIdx + 1);
      await session.sendAndWait({
        type: 'Reset',
        requestId: 6,
        ringWriteIdxAtSend: preFenceWriteIdx,
        heldButtons: [asComponentId(1)],
      });
      expect(reader.readNodeState(asNodeId(0))).toBe(1);

      // Part 3: Button release enqueued at fenceIdx (ringIdx >= ringWriteIdxAtSend) and drained before Reset => stays 0
      await session.sendAndWait({ type: 'Run', requestId: 7 });
      const fenceIdx = producer.getWriteIdx();
      producer.enqueue(asComponentId(1), INPUT_KIND_BUTTON_SET, 0);
      session.transport.stepScheduledSlice(48);
      expect(reader.readNodeState(asNodeId(0))).toBe(0);

      await session.sendAndWait({
        type: 'Reset',
        requestId: 8,
        ringWriteIdxAtSend: fenceIdx,
        heldButtons: [asComponentId(1)],
      });
      expect(reader.readNodeState(asNodeId(0))).toBe(0);
    });
  });
});
