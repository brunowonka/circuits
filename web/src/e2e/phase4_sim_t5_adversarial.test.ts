import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type FlattenedNetlist,
  type LogicLevel,
  type NetlistComponent,
  asComponentId,
  asNodeId,
  createEmptyProject,
} from '../core';
import { createProjectStorageService } from '../storage';
import {
  type WorkspaceLogic,
  createWorkspaceLogic,
  formatFrequencyHz,
  formatFrequencyMilliHz,
  formatTickCount,
} from '../ui/state/workspaceLogic';
import {
  ArenaProducer,
  ArenaReader,
  INPUT_KIND_BUTTON_SET,
  INPUT_KIND_SWITCH_SET,
  type MainToWorkerMessage,
  MockSimBackend,
  SIM_STATUS_RUNNING,
  SimulationClient,
  U32_READ_IDX,
  U32_WRITE_IDX,
  type WasmSimBackend,
  type WorkerLike,
  type WorkerMessagePort,
  type WorkerToMainMessage,
  allocateArena,
  createDefaultSimBackend,
  createWorkerRuntime,
} from '../worker';
import { type E2EWorkspaceHarness, createE2EWorkspaceHarness } from './harness';
import {
  InMemoryWorkerTransport,
  MemoryIDBFactory,
  MemoryStorage,
  MockRafScheduler,
} from './mocks';

const activeHarnesses: E2EWorkspaceHarness[] = [];
const activeClients: SimulationClient[] = [];
const activeTransports: InMemoryWorkerTransport[] = [];
const activeWorkspaces: WorkspaceLogic[] = [];
const activeDisposables: Array<{ dispose?: () => void }> = [];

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
  } = {},
): Promise<{
  readonly client: SimulationClient;
  readonly transport: InMemoryWorkerTransport;
}> {
  vi.stubGlobal('crossOriginIsolated', true);
  vi.stubGlobal('isSecureContext', true);
  const transport = new InMemoryWorkerTransport({
    manualStepping: options.manualStepping ?? false,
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

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  while (activeWorkspaces.length > 0) {
    activeWorkspaces.pop()?.dispose();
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
  while (activeDisposables.length > 0) {
    activeDisposables.pop()?.dispose?.();
  }
  vi.unstubAllGlobals();
});

describe('Phase 4 Tier 5: Adversarial Coverage Hardening (T5-P4-01 .. T5-P4-05)', () => {
  it('T5-P4-01: LoadNetlist(coldReset) reconciles multi-button physicalButtonState across u32 ring wraparound and nextArena cutover', async () => {
    // Part A: Raw transport with u32 ring wraparound (0xFFFF_FFFA -> 0x0000_000E) on coldReset
    const session = createRawTransportSession(true);
    await session.waitForReady();

    const { sab: sab1 } = allocateArena({
      arenaGeneration: 1,
      maxNodes: 64,
      ringCapacity: 64,
    });
    const u32Sab1 = new Uint32Array(sab1);
    Atomics.store(u32Sab1, U32_WRITE_IDX, 0xffff_fffa);
    Atomics.store(u32Sab1, U32_READ_IDX, 0xffff_fffa);

    await session.sendAndWait({
      type: 'InitArena',
      requestId: 1,
      sab: sab1,
      arenaGeneration: 1,
    });

    const btn1 = asComponentId(1);
    const btn2 = asComponentId(2);
    const twoButtonsNetlist = makeRawNetlist(
      [
        {
          id: btn1,
          typeId: 'io_button',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: {},
        },
        {
          id: btn2,
          typeId: 'io_button',
          inputs: [],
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
      netlistJson: JSON.stringify(twoButtonsNetlist),
      mode: 'coldReset',
      ringWriteIdxAtSend: 0xffff_fffa,
    });

    const producer1 = new ArenaProducer(sab1);
    const reader1 = new ArenaReader(sab1);

    // Pre-fence presses for btn1 (0xFFFF_FFFA) and btn2 (0xFFFF_FFFB)
    producer1.enqueue(btn1, INPUT_KIND_BUTTON_SET, 1);
    producer1.enqueue(btn2, INPUT_KIND_BUTTON_SET, 1);
    const fenceIdx = producer1.getWriteIdx();
    expect(fenceIdx).toBe(0xffff_fffc);

    await session.sendAndWait({ type: 'Run', requestId: 3 });
    session.transport.stepScheduledSlice(16);
    expect(reader1.getRingStats().readIdx).toBe(fenceIdx);

    // Enqueue 18 events wrapping 0xFFFF_FFFC -> 0x0000_000E, releasing btn2 after wrap
    for (let i = 0; i < 18; i++) {
      if (i === 9) {
        producer1.enqueue(btn2, INPUT_KIND_BUTTON_SET, 0);
      } else {
        producer1.enqueue(btn2, INPUT_KIND_BUTTON_SET, 1);
      }
      // Step half-way so ring never overflows even if needed, and keep btn2=0 as last event
      if (i === 17) {
        producer1.enqueue(btn2, INPUT_KIND_BUTTON_SET, 0);
      }
    }
    expect(producer1.getWriteIdx()).toBe(0x0000_000f);

    session.transport.stepScheduledSlice(16);
    expect(reader1.getRingStats().readIdx).toBe(0x0000_000f);

    // ColdReset with stale heldButtons=[btn1, btn2] and pre-wrap fenceIdx:
    // btn1 (pre-fence) restores High (1), while btn2 (post-fence release drained after wrap) stays Low (0).
    const coldAck = await session.sendAndWait({
      type: 'LoadNetlist',
      requestId: 4,
      netlistJson: JSON.stringify(makeRawNetlist(twoButtonsNetlist.components, 2, 2)),
      mode: 'coldReset',
      ringWriteIdxAtSend: fenceIdx,
      heldButtons: [btn1, btn2],
    });
    expect(coldAck.type).toBe('CommandAck');
    expect(reader1.readNodeState(asNodeId(0))).toBe(1);
    expect(reader1.readNodeState(asNodeId(1))).toBe(0);

    // Part B: SimulationClient.loadNetlist(..., 'coldReset') with nextArena growth + mid-flight button release
    const { client } = await makeClient({ initialMaxNodes: 64, ringCapacity: 64 });
    await client.loadNetlist(twoButtonsNetlist, 'coldReset');
    client.pokeInput(btn1, 'button', 1);
    client.pokeInput(btn2, 'button', 1);

    const grownButtonsNetlist = makeRawNetlist(
      [
        {
          id: btn1,
          typeId: 'io_button',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: {},
        },
        {
          id: btn2,
          typeId: 'io_button',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(120)] }],
          params: {},
        },
      ],
      128,
      2,
    );

    const loadPromise = client.loadNetlist(grownButtonsNetlist, 'coldReset');
    // Release btn2 mid-flight into Gen 2 ring before LoadNetlist ack resolves
    client.pokeInput(btn2, 'button', 0);
    await loadPromise;

    expect(client.readTelemetry().activeNodeCount).toBe(128);
    expect(client.readNodeState(asNodeId(0))).toBe(1);
    expect(client.readNodeState(asNodeId(120))).toBe(0);
  });

  it('T5-P4-02: preserveState cross-kind ComponentId swaps, io_clock ticks_until_next_edge==1 clamp, and simultaneous multi-clock edges', async () => {
    const { client } = await makeClient({ initialMaxNodes: 64, ringCapacity: 64 });

    const id1 = asComponentId(1);
    const id2 = asComponentId(2);
    const id3 = asComponentId(3);

    const initial = makeRawNetlist(
      [
        {
          id: id1,
          typeId: 'io_switch',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: { defaultState: 0 },
        },
        {
          id: id2,
          typeId: 'io_button',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
          params: {},
        },
        {
          id: id3,
          typeId: 'io_clock',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
          params: { halfPeriodTicks: 5 },
        },
      ],
      3,
      1,
    );

    await client.loadNetlist(initial, 'coldReset');
    client.pokeInput(id1, 'switch', 1);
    client.pokeInput(id2, 'button', 1);
    for (let i = 0; i < 4; i++) {
      await client.stepTick();
    }
    expect(client.readTelemetry().tick).toBe(4n);
    expect(client.readNodeState(asNodeId(0))).toBe(1);
    expect(client.readNodeState(asNodeId(1))).toBe(1);
    expect(client.readNodeState(asNodeId(2))).toBe(0);

    // Swap id1 io_switch -> io_button, id2 io_button -> io_switch(0), and grow clock id3 halfPeriodTicks 5 -> 10 at remaining == 1
    const swappedComp1: NetlistComponent = {
      id: id1,
      typeId: 'io_button',
      inputs: [],
      outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
      params: {},
    };
    const swappedComp2: NetlistComponent = {
      id: id2,
      typeId: 'io_switch',
      inputs: [],
      outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
      params: { defaultState: 0 },
    };
    const swapped = makeRawNetlist(
      [
        swappedComp1,
        swappedComp2,
        {
          id: id3,
          typeId: 'io_clock',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
          params: { halfPeriodTicks: 10 },
        },
      ],
      3,
      2,
    );
    await client.loadNetlist(swapped, 'preserveState');
    expect(client.readNodeState(asNodeId(0))).toBe(0);
    expect(client.readNodeState(asNodeId(1))).toBe(0);
    expect(client.readNodeState(asNodeId(2))).toBe(0);

    // Shrink clock id3 halfPeriodTicks 10 -> 1 while remaining == 1: clamps to 1 (no 0-underflow)
    const shrunkClock = makeRawNetlist(
      [
        swappedComp1,
        swappedComp2,
        {
          id: id3,
          typeId: 'io_clock',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
          params: { halfPeriodTicks: 1 },
        },
      ],
      3,
      3,
    );
    await client.loadNetlist(shrunkClock, 'preserveState');

    const edgeRes = await client.stepClockEdge();
    expect(edgeRes).toEqual({ stepOutcome: 'clock_edge_reached', ticksAdvanced: 1n });
    expect(client.readTelemetry().tick).toBe(5n);
    expect(client.readNodeState(asNodeId(2))).toBe(1);

    // Simultaneous multi-clock edges (halfPeriodTicks 3 and 6) at Tick(6)
    const multiClock = makeRawNetlist(
      [
        {
          id: asComponentId(10),
          typeId: 'io_clock',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: { halfPeriodTicks: 3 },
        },
        {
          id: asComponentId(11),
          typeId: 'io_clock',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
          params: { halfPeriodTicks: 6 },
        },
      ],
      2,
      4,
    );
    await client.loadNetlist(multiClock, 'coldReset');
    expect(await client.stepClockEdge()).toEqual({
      stepOutcome: 'clock_edge_reached',
      ticksAdvanced: 3n,
    });
    expect(client.readNodeState(asNodeId(0))).toBe(1);
    expect(client.readNodeState(asNodeId(1))).toBe(0);

    expect(await client.stepClockEdge()).toEqual({
      stepOutcome: 'clock_edge_reached',
      ticksAdvanced: 3n,
    });
    expect(client.readTelemetry().tick).toBe(6n);
    expect(client.readNodeState(asNodeId(0))).toBe(0);
    expect(client.readNodeState(asNodeId(1))).toBe(1);
  });

  it('T5-P4-03: stepClockEdge min_edge===1 with active 1-NOT oscillator (budget=0 vs 1) and INVALID_COMMAND_ARGS preserves Running', async () => {
    const session = createRawTransportSession(false);
    await session.waitForReady();

    const { sab } = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 64 });
    const reader = new ArenaReader(sab);

    await session.sendAndWait({
      type: 'InitArena',
      requestId: 1,
      sab,
      arenaGeneration: 1,
    });

    const oscAndClock = makeRawNetlist(
      [
        {
          id: asComponentId(1),
          typeId: 'gate_not',
          inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: {},
        },
        {
          id: asComponentId(2),
          typeId: 'io_clock',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
          params: { halfPeriodTicks: 10 },
        },
      ],
      2,
      1,
    );

    await session.sendAndWait({
      type: 'LoadNetlist',
      requestId: 2,
      netlistJson: JSON.stringify(oscAndClock),
      mode: 'coldReset',
      ringWriteIdxAtSend: 0,
    });

    // Advance 9 ticks so min_edge === 1 while 1-NOT oscillator remains active in queue
    for (let i = 0; i < 9; i++) {
      await session.sendAndWait({ type: 'StepTick', requestId: 10 + i });
    }
    expect(reader.readTelemetry().tick).toBe(9n);
    expect(reader.readNodeState(asNodeId(1))).toBe(0);

    const budgetZeroAck = await session.sendAndWait({
      type: 'StepClockEdge',
      requestId: 20,
      maxActiveTicksBudget: 0,
    });
    expect(budgetZeroAck).toMatchObject({
      type: 'CommandAck',
      stepOutcome: 'budget_exhausted',
      ticksAdvanced: 0n,
      tick: 9n,
    });
    expect(reader.readNodeState(asNodeId(1))).toBe(0);

    const budgetOneAck = await session.sendAndWait({
      type: 'StepClockEdge',
      requestId: 21,
      maxActiveTicksBudget: 1,
    });
    expect(budgetOneAck).toMatchObject({
      type: 'CommandAck',
      stepOutcome: 'clock_edge_reached',
      ticksAdvanced: 1n,
      tick: 10n,
    });
    expect(reader.readNodeState(asNodeId(1))).toBe(1);

    // Start Running and send invalid StepClockEdge budgets -> INVALID_COMMAND_ARGS without pausing Running
    await session.sendAndWait({ type: 'Run', requestId: 22 });
    expect(reader.readTelemetry().simStatus).toBe(SIM_STATUS_RUNNING);

    let reqId = 30;
    for (const badBudget of [-1, 1.5, Number.NaN]) {
      const errRes = await session.sendAndWait({
        type: 'StepClockEdge',
        requestId: reqId++,
        maxActiveTicksBudget: badBudget,
      });
      expect(errRes).toMatchObject({
        type: 'CommandError',
        code: 'INVALID_COMMAND_ARGS',
      });
      expect(reader.readTelemetry().simStatus).toBe(SIM_STATUS_RUNNING);
    }
  });

  it('T5-P4-04: WorkspaceLogic statusNotice timer override, uninitialized/invalid guards, formatter boundaries, and BUG-2 startup error preservation', async () => {
    // 1. Uninitialized WorkspaceLogic guard before init()
    const uninitStorage = createProjectStorageService({
      localStorage: new MemoryStorage(),
      idbFactory: new MemoryIDBFactory(),
    });
    const uninitClient = new SimulationClient({ strictIsolation: true });
    const uninitWorkspace = createWorkspaceLogic({
      simClient: uninitClient,
      storageService: uninitStorage,
      rafScheduler: new MockRafScheduler(),
      initialProject: createEmptyProject('t5-uninit', 'Uninit'),
      autoStartPolling: false,
    });
    activeWorkspaces.push(uninitWorkspace);
    expect(uninitWorkspace.simBackend).toBe('uninitialized');
    expect(await uninitWorkspace.stepClockEdge()).toEqual({
      stepOutcome: 'no_clocks',
      ticksAdvanced: 0n,
    });
    expect(uninitWorkspace.statusNotice).toBeNull();

    // 2. Rapid statusNotice timer override + invalid setTargetHz guards
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const h = await makeHarness({ autoStartPolling: false });

    const clockless = makeRawNetlist(
      [
        {
          id: asComponentId(1),
          typeId: 'io_switch',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: { defaultState: 0 },
        },
      ],
      1,
      1,
    );
    await h.simClient.loadNetlist(clockless, 'coldReset');
    expect(await h.workspace.stepClockEdge()).toEqual({
      stepOutcome: 'no_clocks',
      ticksAdvanced: 0n,
    });
    expect(h.workspace.statusNotice?.text).toBe('Edge: no clocks');

    vi.advanceTimersByTime(3_000);

    const oscAndClk = makeRawNetlist(
      [
        {
          id: asComponentId(1),
          typeId: 'gate_not',
          inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: {},
        },
        {
          id: asComponentId(2),
          typeId: 'io_clock',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
          params: { halfPeriodTicks: 100 },
        },
      ],
      2,
      2,
    );
    await h.simClient.loadNetlist(oscAndClk, 'coldReset');
    expect(await h.workspace.stepClockEdge(5)).toEqual({
      stepOutcome: 'budget_exhausted',
      ticksAdvanced: 5n,
    });
    expect(h.workspace.statusNotice?.text).toBe('Edge paused (5t limit)');

    // At t=5000ms (2000ms after 2nd notice), 1st timer was cancelled so 2nd notice remains active
    vi.advanceTimersByTime(2_000);
    expect(h.workspace.statusNotice?.text).toBe('Edge paused (5t limit)');

    // At t=8000ms (5000ms after 2nd notice), 2nd notice auto-clears
    vi.advanceTimersByTime(3_000);
    expect(h.workspace.statusNotice).toBeNull();

    vi.useRealTimers();

    // Invalid setTargetHz guards preserve targetHz
    for (const badHz of [0, -10, Number.NaN, Number.POSITIVE_INFINITY, 1e15]) {
      await h.workspace.setTargetHz(badHz);
      expect(h.workspace.targetHz).toBe(1);
    }

    // 3. Formatter boundary checks
    expect(formatFrequencyHz(-1)).toBe('0 Hz');
    expect(formatFrequencyHz(Number.NaN)).toBe('0 Hz');
    expect(formatFrequencyHz(Number.POSITIVE_INFINITY)).toBe('0 Hz');
    expect(formatFrequencyHz(1.5)).toBe('1.50 Hz');
    expect(formatFrequencyHz(9.99)).toBe('9.99 Hz');
    expect(formatFrequencyHz(10)).toBe('10 Hz');
    expect(formatFrequencyHz(999_999_999)).toBe('1000.00 MHz');

    expect(formatFrequencyMilliHz(-1n)).toBe('0 Hz');
    expect(formatFrequencyMilliHz(1n)).toBe('0 Hz');
    expect(formatFrequencyMilliHz(1_000n)).toBe('1 Hz');
    expect(formatFrequencyMilliHz(1_500n)).toBe('1.50 Hz');
    expect(formatFrequencyMilliHz(10_000n)).toBe('10 Hz');
    expect(formatFrequencyMilliHz(999_999_999_999n)).toBe('1000.00 MHz');

    expect(formatTickCount(18_446_744_073_709_551_615n)).toBe('18446744.07T');

    // 4. BUG-2 startup error preservation in createWorkspaceLogic
    vi.stubGlobal('crossOriginIsolated', true);
    vi.stubGlobal('isSecureContext', true);

    const makeFaultWorkspace = async (client: SimulationClient): Promise<WorkspaceLogic> => {
      activeClients.push(client);
      const storage = createProjectStorageService({
        localStorage: new MemoryStorage(),
        idbFactory: new MemoryIDBFactory(),
      });
      const ws = createWorkspaceLogic({
        simClient: client,
        storageService: storage,
        rafScheduler: new MockRafScheduler(),
        initialProject: createEmptyProject('t5-fault', 'Fault'),
        autoStartPolling: false,
      });
      activeWorkspaces.push(ws);
      await ws.init();
      return ws;
    };

    const wsThrow = await makeFaultWorkspace(
      new SimulationClient({
        strictIsolation: true,
        workerFactory: () => {
          throw new Error('Worker script failed to load');
        },
      }),
    );
    expect(wsThrow.workerError).toEqual({
      code: 'WORKER_FAULTED',
      message: 'Worker script failed to load',
    });

    const badProtoListeners = new Set<(ev: { readonly data?: unknown }) => void>();
    const badProtoWorker: WorkerLike = {
      addEventListener(type, listener) {
        if (type === 'message') {
          badProtoListeners.add(listener);
          queueMicrotask(() => {
            listener({ data: { type: 'WorkerReady', protocolVersion: 99, backend: 'wasm-rust' } });
          });
        }
      },
      removeEventListener(type, listener) {
        if (type === 'message') {
          badProtoListeners.delete(listener);
        }
      },
      postMessage() {},
      terminate() {
        badProtoListeners.clear();
      },
    };
    const wsProto = await makeFaultWorkspace(
      new SimulationClient({
        strictIsolation: true,
        workerFactory: () => badProtoWorker,
      }),
    );
    expect(wsProto.workerError?.code).toBe('UNSUPPORTED_PROTOCOL_VERSION');

    // BUG-1 + BUG-2 combined: worker async backendFactory rejection preserves ENGINE_INTERNAL_FAULT
    const wsAsyncFail = await makeFaultWorkspace(
      new SimulationClient({
        strictIsolation: true,
        workerFactory: () => {
          const workerListeners = new Set<(ev: { readonly data: MainToWorkerMessage }) => void>();
          const mainListeners = new Set<(ev: { readonly data?: unknown }) => void>();
          const port: WorkerMessagePort = {
            addEventListener(_type, listener) {
              workerListeners.add(listener);
            },
            removeEventListener(_type, listener) {
              workerListeners.delete(listener);
            },
            postMessage(msg: WorkerToMainMessage) {
              queueMicrotask(() => {
                for (const l of mainListeners) {
                  l({ data: msg });
                }
              });
            },
          };
          const rt = createWorkerRuntime(port, {
            backendFactory: () => Promise.reject(new Error('Wasm fetch 404')),
          });
          return {
            addEventListener(type, listener) {
              if (type === 'message') mainListeners.add(listener);
            },
            removeEventListener(type, listener) {
              if (type === 'message') mainListeners.delete(listener);
            },
            postMessage(msg: MainToWorkerMessage) {
              queueMicrotask(() => {
                for (const l of workerListeners) {
                  l({ data: msg });
                }
              });
            },
            terminate() {
              rt.dispose();
              workerListeners.clear();
              mainListeners.clear();
            },
          };
        },
      }),
    );
    expect(wsAsyncFail.workerError).toEqual({
      code: 'ENGINE_INTERNAL_FAULT',
      message: 'Wasm fetch 404',
    });
  });

  it('T5-P4-05: WasmSimBackend vs MockSimBackend parity on preserveState failure atomicity, 0/262_144/0 node resize, and MAX_SAFE_INTEGER stepClockEdge', () => {
    const wasm = createDefaultSimBackend() as WasmSimBackend;
    const mock = new MockSimBackend();
    activeDisposables.push(wasm);

    // 1. 0-node -> 262_144-node -> 0-node shrink parity
    const emptyNet = makeRawNetlist([], 0, 1);
    expect(wasm.loadNetlist(JSON.stringify(emptyNet), 'coldReset', [], 64)).toEqual({ ok: true });
    expect(mock.loadNetlist(JSON.stringify(emptyNet), 'coldReset', [], 64)).toEqual({ ok: true });

    const wasmDst256 = new Uint8Array(256).fill(0xaa);
    const mockDst256 = new Uint8Array(256).fill(0xaa);
    wasm.copyNodeStatesTo(wasmDst256);
    mock.copyNodeStatesTo(mockDst256);
    expect([...wasmDst256]).toEqual([...mockDst256]);
    expect(wasmDst256.every((b) => b === 0)).toBe(true);

    const largeCount = 262_144;
    const largeNet = makeRawNetlist(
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
          outputs: [{ bitWidth: 1, nodes: [asNodeId(largeCount - 1)] }],
          params: {},
        },
      ],
      largeCount,
      2,
    );
    expect(wasm.loadNetlist(JSON.stringify(largeNet), 'coldReset', [], largeCount)).toEqual({
      ok: true,
    });
    expect(mock.loadNetlist(JSON.stringify(largeNet), 'coldReset', [], largeCount)).toEqual({
      ok: true,
    });
    expect(wasm.stepSingleTick()).toBe(mock.stepSingleTick());

    const wasmLarge = new Uint8Array(largeCount);
    const mockLarge = new Uint8Array(largeCount);
    wasm.copyNodeStatesTo(wasmLarge);
    mock.copyNodeStatesTo(mockLarge);
    expect(wasmLarge[0]).toBe(0);
    expect(wasmLarge[largeCount - 1]).toBe(1);
    expect(wasmLarge[0]).toBe(mockLarge[0]);
    expect(wasmLarge[largeCount - 1]).toBe(mockLarge[largeCount - 1]);

    // Shrink back to 0 nodes
    const emptyNet2 = makeRawNetlist([], 0, 3);
    expect(wasm.loadNetlist(JSON.stringify(emptyNet2), 'coldReset', [], 64)).toEqual({ ok: true });
    expect(mock.loadNetlist(JSON.stringify(emptyNet2), 'coldReset', [], 64)).toEqual({ ok: true });
    wasmDst256.fill(0xaa);
    mockDst256.fill(0xaa);
    wasm.copyNodeStatesTo(wasmDst256);
    mock.copyNodeStatesTo(mockDst256);
    expect([...wasmDst256]).toEqual([...mockDst256]);
    expect(wasmDst256.every((b) => b === 0)).toBe(true);

    // 2. preserveState ARENA_CAPACITY_EXCEEDED atomicity on latched SR latch + actuated switch + io_clock
    const latchAndClock = makeRawNetlist(
      [
        {
          id: asComponentId(1),
          typeId: 'io_switch',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: { defaultState: 0 }, // R
        },
        {
          id: asComponentId(2),
          typeId: 'io_switch',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
          params: { defaultState: 1 }, // S
        },
        {
          id: asComponentId(3),
          typeId: 'gate_nor',
          inputs: [
            { bitWidth: 1, nodes: [asNodeId(0)] },
            { bitWidth: 1, nodes: [asNodeId(3)] },
          ],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
          params: {},
        },
        {
          id: asComponentId(4),
          typeId: 'gate_nor',
          inputs: [
            { bitWidth: 1, nodes: [asNodeId(1)] },
            { bitWidth: 1, nodes: [asNodeId(2)] },
          ],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(3)] }],
          params: {},
        },
        {
          id: asComponentId(5),
          typeId: 'io_switch',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(4)] }],
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(6),
          typeId: 'io_clock',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(5)] }],
          params: { halfPeriodTicks: 20 },
        },
      ],
      6,
      10,
    );

    expect(wasm.loadNetlist(JSON.stringify(latchAndClock), 'coldReset', [], 16)).toEqual({
      ok: true,
    });
    expect(mock.loadNetlist(JSON.stringify(latchAndClock), 'coldReset', [], 16)).toEqual({
      ok: true,
    });

    // Settle latch Q=1, Q_n=0, release S=0, actuate switch 5=1, advance to Tick(4)
    expect(wasm.stepSingleTick()).toBe(mock.stepSingleTick());
    expect(wasm.applyInputPoke(asComponentId(2), INPUT_KIND_SWITCH_SET, 0)).toBe(
      mock.applyInputPoke(asComponentId(2), INPUT_KIND_SWITCH_SET, 0),
    );
    expect(wasm.applyInputPoke(asComponentId(5), INPUT_KIND_SWITCH_SET, 1)).toBe(
      mock.applyInputPoke(asComponentId(5), INPUT_KIND_SWITCH_SET, 1),
    );
    expect(wasm.advanceTicks(3n)).toBe(mock.advanceTicks(3n));

    const oversized = makeRawNetlist(latchAndClock.components, 32, 11);
    const wasmErr = wasm.loadNetlist(JSON.stringify(oversized), 'preserveState', [], 16);
    const mockErr = mock.loadNetlist(JSON.stringify(oversized), 'preserveState', [], 16);
    expect(wasmErr).toMatchObject({ ok: false, code: 'ARENA_CAPACITY_EXCEEDED' });
    expect(mockErr).toMatchObject({ ok: false, code: 'ARENA_CAPACITY_EXCEEDED' });

    expect(wasm.getCurrentTick()).toBe(4n);
    expect(wasm.getCurrentTick()).toBe(mock.getCurrentTick());
    expect(wasm.getNodeCount()).toBe(6);
    expect(wasm.getNodeCount()).toBe(mock.getNodeCount());
    expect(wasm.getNetlistGeneration()).toBe(10);
    expect(wasm.getNetlistGeneration()).toBe(mock.getNetlistGeneration());

    const wasmNodes16 = new Uint8Array(16);
    const mockNodes16 = new Uint8Array(16);
    wasm.copyNodeStatesTo(wasmNodes16);
    mock.copyNodeStatesTo(mockNodes16);
    expect([...wasmNodes16]).toEqual([...mockNodes16]);
    expect([...wasmNodes16.subarray(0, 6)]).toEqual([0, 0, 1, 0, 1, 0]);

    // MAX_SAFE_INTEGER stepClockEdge budget advances identically to Tick(20)
    const maxSafeBudget = BigInt(Number.MAX_SAFE_INTEGER);
    expect(wasm.stepClockEdge(maxSafeBudget)).toEqual(mock.stepClockEdge(maxSafeBudget));
    expect(wasm.getCurrentTick()).toBe(20n);
    expect(wasm.getCurrentTick()).toBe(mock.getCurrentTick());
    wasm.copyNodeStatesTo(wasmNodes16);
    mock.copyNodeStatesTo(mockNodes16);
    expect([...wasmNodes16]).toEqual([...mockNodes16]);
    expect(wasmNodes16[5]).toBe(1);

    // Ensure LogicLevel import used cleanly
    const levelCheck: LogicLevel = wasmNodes16[5] === 1 ? 1 : 0;
    expect(levelCheck).toBe(1);
  });
});
