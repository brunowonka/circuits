import { afterEach, describe, expect, it } from 'vitest';
import { type FlattenedNetlist, asComponentId, asNodeId } from '../../core';
import { SimulationClient, type WorkerLike } from '../client';
import {
  type MainToWorkerMessage,
  SIM_STATUS_PAUSED,
  SIM_STATUS_RUNNING,
  SimulationBridgeError,
  type WorkerToMainMessage,
  assertCrossOriginIsolated,
  workerErrorCodeToFaultCode,
} from '../protocol';
import { type WorkerMessagePort, createWorkerRuntime } from '../sim.worker';

function createInMemoryWorkerPair(): {
  readonly worker: WorkerLike;
  readonly disposeRuntime: () => void;
} {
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
        for (const listener of mainListeners) {
          listener({ data: msg });
        }
      });
    },
  };

  const runtime = createWorkerRuntime(port);

  const worker: WorkerLike = {
    addEventListener(type, listener) {
      if (type === 'message') {
        mainListeners.add(listener);
      }
    },
    removeEventListener(type, listener) {
      if (type === 'message') {
        mainListeners.delete(listener);
      }
    },
    postMessage(msg: MainToWorkerMessage) {
      queueMicrotask(() => {
        for (const listener of workerListeners) {
          listener({ data: msg });
        }
      });
    },
    terminate() {
      runtime.dispose();
      workerListeners.clear();
      mainListeners.clear();
    },
  };

  return {
    worker,
    disposeRuntime: () => runtime.dispose(),
  };
}

function makeInverterNetlist(gen: number): FlattenedNetlist {
  return {
    schemaVersion: 1,
    netlistGeneration: gen,
    nodeCount: 2,
    components: [
      {
        id: asComponentId(1),
        typeId: 'io_button',
        inputs: [],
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
    ],
  };
}

describe('SimulationClient (isolated worker-sab & degraded-mock fallback)', () => {
  const originalIso = Object.getOwnPropertyDescriptor(globalThis, 'crossOriginIsolated');
  const clientsToDispose: SimulationClient[] = [];

  afterEach(() => {
    while (clientsToDispose.length > 0) {
      clientsToDispose.pop()?.dispose();
    }
    if (originalIso !== undefined) {
      Object.defineProperty(globalThis, 'crossOriginIsolated', originalIso);
    } else {
      Reflect.deleteProperty(globalThis, 'crossOriginIsolated');
    }
  });

  it('assertCrossOriginIsolated throws CROSS_ORIGIN_ISOLATION_MISSING when not isolated', () => {
    Object.defineProperty(globalThis, 'crossOriginIsolated', { value: false, configurable: true });
    expect(() => assertCrossOriginIsolated()).toThrow(SimulationBridgeError);
    try {
      assertCrossOriginIsolated();
    } catch (err) {
      expect((err as SimulationBridgeError).code).toBe('CROSS_ORIGIN_ISOLATION_MISSING');
    }
  });

  it('falls back cleanly to degraded-mock without SharedArrayBuffer when crossOriginIsolated is false', async () => {
    Object.defineProperty(globalThis, 'crossOriginIsolated', { value: false, configurable: true });
    const client = new SimulationClient();
    clientsToDispose.push(client);

    await client.init();
    expect(client.mode).toBe('degraded-mock');
    expect(client.isolationError?.code).toBe('CROSS_ORIGIN_ISOLATION_MISSING');

    await client.loadNetlist(makeInverterNetlist(1), 'reset');
    await client.stepTick();
    expect(client.readNodeState(asNodeId(1))).toBe(1);

    client.pokeInput(asComponentId(1), 'button', 1);
    expect(client.readNodeState(asNodeId(0))).toBe(1);
    await client.stepTick();
    expect(client.readNodeState(asNodeId(1))).toBe(0);

    await client.setTargetHz(10);
    expect(client.readTelemetry().targetMilliHz).toBe(10_000n);
  });

  it('runs full Worker + SAB lifecycle, implicit pause, and race-free 2x arena growth cutover', async () => {
    Object.defineProperty(globalThis, 'crossOriginIsolated', { value: true, configurable: true });
    const pair = createInMemoryWorkerPair();
    const client = new SimulationClient({
      workerFactory: () => pair.worker,
      initialMaxNodes: 64,
      ringCapacity: 64,
    });
    clientsToDispose.push(client);

    await client.init();
    expect(client.mode).toBe('worker-sab');
    expect(client.readTelemetry().simStatus).toBe(SIM_STATUS_PAUSED);

    await client.loadNetlist(makeInverterNetlist(1), 'coldReset');
    expect(client.readTelemetry().appliedNetlistGen).toBe(1);

    await client.setRunState(true);
    expect(client.readTelemetry().simStatus).toBe(SIM_STATUS_RUNNING);

    // StepTick implicitly pauses
    await client.stepTick();
    expect(client.readTelemetry().simStatus).toBe(SIM_STATUS_PAUSED);
    expect(client.readNodeState(asNodeId(1))).toBe(1);

    // Grow arena (>64 nodes) while pressing and releasing button mid-flight
    const grownNetlist: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 2,
      nodeCount: 150,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_button',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: {},
        },
        {
          id: asComponentId(2),
          typeId: 'gate_not',
          inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(149)] }],
          params: {},
        },
      ],
    };

    client.pokeInput(asComponentId(1), 'button', 1);
    const loadPromise = client.loadNetlist(grownNetlist, 'preserveState');
    // Release mid-flight -> written into SAB Gen 2 ring immediately
    client.pokeInput(asComponentId(1), 'button', 0);
    await loadPromise;

    expect(client.readTelemetry().activeNodeCount).toBe(150);
    expect(client.readTelemetry().appliedNetlistGen).toBe(2);
    expect(client.readNodeState(asNodeId(0))).toBe(0);
    expect(client.readNodeState(asNodeId(149))).toBe(1);

    // Snapshot copy zeros trailing bytes
    const snapshot = new Uint8Array(160);
    snapshot.fill(9);
    expect(client.readNodeStatesSnapshot(snapshot)).toBe(150);
    expect(snapshot[149]).toBe(1);
    expect(snapshot[150]).toBe(0);

    // CommandError on invalid netlist with nextArena still keeps client healthy and switches reader
    const invalidGrown = {
      schemaVersion: 1,
      netlistGeneration: 3,
      nodeCount: 310,
      components: [
        {
          id: asComponentId(99),
          typeId: 'io_clock',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: { halfPeriodTicks: 0 },
        },
      ],
    } as unknown as FlattenedNetlist;
    await expect(client.loadNetlist(invalidGrown, 'preserveState')).rejects.toThrow(
      SimulationBridgeError,
    );
    expect(client.lastError?.code).toBe('NETLIST_VALIDATION_ERROR');
    expect(client.readTelemetry().appliedNetlistGen).toBe(2);
  });

  it('deduplicates concurrent init() calls and cleans up safely if dispose() is called mid-init', async () => {
    Object.defineProperty(globalThis, 'crossOriginIsolated', { value: true, configurable: true });

    let spawnCount = 0;
    const concurrentClient = new SimulationClient({
      workerFactory: () => {
        spawnCount += 1;
        return createInMemoryWorkerPair().worker;
      },
    });
    clientsToDispose.push(concurrentClient);

    await Promise.all([concurrentClient.init(), concurrentClient.init(), concurrentClient.init()]);
    expect(spawnCount).toBe(1);
    expect(concurrentClient.mode).toBe('worker-sab');

    // Mid-init dispose() while waiting for WorkerReady terminates worker and rejects cleanly
    let terminatedCount = 0;
    const hangingWorker: WorkerLike = {
      addEventListener() {},
      removeEventListener() {},
      postMessage() {},
      terminate() {
        terminatedCount += 1;
      },
    };
    const midInitClient = new SimulationClient({
      workerFactory: () => hangingWorker,
    });
    clientsToDispose.push(midInitClient);

    const pendingInit = midInitClient.init();
    midInitClient.dispose();
    await expect(pendingInit).rejects.toThrow(SimulationBridgeError);
    expect(terminatedCount).toBe(1);
    expect(midInitClient.mode).toBe('uninitialized');

    // Failed init clears initPromise so a subsequent init() retry can succeed
    let failFirst = true;
    const retryClient = new SimulationClient({
      workerFactory: () => {
        if (failFirst) {
          failFirst = false;
          throw new Error('transient spawn failure');
        }
        return createInMemoryWorkerPair().worker;
      },
    });
    clientsToDispose.push(retryClient);

    await expect(Promise.all([retryClient.init(), retryClient.init()])).rejects.toThrow(
      'transient spawn failure',
    );
    expect(retryClient.mode).toBe('uninitialized');
    await retryClient.init();
    expect(retryClient.mode).toBe('worker-sab');
  });

  it('surfaces and clears lastFaultCode in degraded-mock telemetry matching worker-sab', async () => {
    Object.defineProperty(globalThis, 'crossOriginIsolated', { value: false, configurable: true });
    const client = new SimulationClient();
    clientsToDispose.push(client);

    await client.init();
    expect(client.mode).toBe('degraded-mock');
    expect(client.readTelemetry().lastFaultCode).toBe(0);

    const invalidNetlist = {
      schemaVersion: 1,
      netlistGeneration: 1,
      nodeCount: 1,
      components: [
        {
          id: asComponentId(10),
          typeId: 'io_clock',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: { halfPeriodTicks: 0 },
        },
      ],
    } as unknown as FlattenedNetlist;

    await expect(client.loadNetlist(invalidNetlist, 'coldReset')).rejects.toThrow(
      SimulationBridgeError,
    );
    expect(client.lastError?.code).toBe('NETLIST_VALIDATION_ERROR');
    expect(client.readTelemetry().lastFaultCode).toBe(
      workerErrorCodeToFaultCode('NETLIST_VALIDATION_ERROR'),
    );

    await client.reset();
    expect(client.lastError).toBeNull();
    expect(client.readTelemetry().lastFaultCode).toBe(0);

    await expect(client.loadNetlist(invalidNetlist, 'coldReset')).rejects.toThrow(
      SimulationBridgeError,
    );
    expect(client.readTelemetry().lastFaultCode).toBe(
      workerErrorCodeToFaultCode('NETLIST_VALIDATION_ERROR'),
    );

    await client.loadNetlist(makeInverterNetlist(2), 'coldReset');
    expect(client.lastError).toBeNull();
    expect(client.readTelemetry().lastFaultCode).toBe(0);
  });

  it('rejects mid-flight arena-growing loadNetlist with WORKER_UNAVAILABLE on dispose() without corrupting subsequent init()', async () => {
    Object.defineProperty(globalThis, 'crossOriginIsolated', { value: true, configurable: true });

    let session = 0;
    let triggerDisposeOnLoad = true;
    let clientRef: SimulationClient | null = null;

    const client = new SimulationClient({
      initialMaxNodes: 64,
      ringCapacity: 64,
      workerFactory: () => {
        session += 1;
        const currentSession = session;
        const pair = createInMemoryWorkerPair();
        return {
          addEventListener: pair.worker.addEventListener,
          ...(pair.worker.removeEventListener !== undefined
            ? { removeEventListener: pair.worker.removeEventListener }
            : {}),
          terminate: pair.worker.terminate,
          postMessage(msg: MainToWorkerMessage) {
            if (currentSession === 1 && triggerDisposeOnLoad && msg.type === 'LoadNetlist') {
              triggerDisposeOnLoad = false;
              clientRef?.dispose();
              return;
            }
            pair.worker.postMessage(msg);
          },
        };
      },
    });
    clientRef = client;
    clientsToDispose.push(client);

    await client.init();
    expect(client.mode).toBe('worker-sab');

    const grownNetlist: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 1,
      nodeCount: 200,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_button',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: {},
        },
        {
          id: asComponentId(2),
          typeId: 'gate_not',
          inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(199)] }],
          params: {},
        },
      ],
    };

    const pendingLoad = client.loadNetlist(grownNetlist, 'coldReset');
    await expect(pendingLoad).rejects.toSatisfy(
      (err: unknown) => err instanceof SimulationBridgeError && err.code === 'WORKER_UNAVAILABLE',
    );
    expect(client.mode).toBe('uninitialized');

    // Also verify immediate dispose() -> init() in the same turn does not switch the new session's reader to the stale SAB
    triggerDisposeOnLoad = true;
    session = 0;
    await client.init();
    const secondLoadPromise = client.loadNetlist(grownNetlist, 'coldReset');
    const reinitPromise = client.init();
    await expect(secondLoadPromise).rejects.toSatisfy(
      (err: unknown) => err instanceof SimulationBridgeError && err.code === 'WORKER_UNAVAILABLE',
    );
    await reinitPromise;
    expect(client.mode).toBe('worker-sab');

    // New session must operate cleanly on its own arena (including growing from 64 -> 128 on a 100-node netlist)
    await client.loadNetlist(makeInverterNetlist(1), 'coldReset');
    await client.stepTick();
    expect(client.readTelemetry().activeNodeCount).toBe(2);
    expect(client.readNodeState(asNodeId(1))).toBe(1);

    const hundredNodeNetlist: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 2,
      nodeCount: 100,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_button',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: {},
        },
        {
          id: asComponentId(2),
          typeId: 'gate_not',
          inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(99)] }],
          params: {},
        },
      ],
    };
    await client.loadNetlist(hundredNodeNetlist, 'coldReset');
    await client.stepTick();
    expect(client.readTelemetry().activeNodeCount).toBe(100);
    expect(client.readNodeState(asNodeId(99))).toBe(1);
  });

  it('clears lastError, lastFaultCode, heldButtons, isolationError, and targetHz across dispose() -> init()', async () => {
    Object.defineProperty(globalThis, 'crossOriginIsolated', { value: false, configurable: true });
    const client = new SimulationClient({
      workerFactory: () => createInMemoryWorkerPair().worker,
    });
    clientsToDispose.push(client);

    await client.init();
    expect(client.mode).toBe('degraded-mock');
    expect(client.isolationError?.code).toBe('CROSS_ORIGIN_ISOLATION_MISSING');

    // Hold a button, change targetHz, and trigger a netlist fault in session 1
    await client.loadNetlist(makeInverterNetlist(1), 'coldReset');
    client.pokeInput(asComponentId(1), 'button', 1);
    await client.setTargetHz(25);

    const invalidNetlist = {
      schemaVersion: 1,
      netlistGeneration: 2,
      nodeCount: 1,
      components: [
        {
          id: asComponentId(10),
          typeId: 'io_clock',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: { halfPeriodTicks: 0 },
        },
      ],
    } as unknown as FlattenedNetlist;

    await expect(client.loadNetlist(invalidNetlist, 'coldReset')).rejects.toThrow(
      SimulationBridgeError,
    );
    expect(client.lastError?.code).toBe('NETLIST_VALIDATION_ERROR');
    expect(client.readTelemetry().lastFaultCode).toBe(
      workerErrorCodeToFaultCode('NETLIST_VALIDATION_ERROR'),
    );

    client.dispose();
    expect(client.mode).toBe('uninitialized');
    expect(client.lastError).toBeNull();
    expect(client.isolationError).toBeNull();

    // Re-initialize in degraded-mock: fault, heldButtons, and targetHz must be cleanly reset
    await client.init();
    expect(client.mode).toBe('degraded-mock');
    expect(client.lastError).toBeNull();
    expect(client.readTelemetry().lastFaultCode).toBe(0);
    expect(client.readTelemetry().targetMilliHz).toBe(1000n);

    await client.loadNetlist(makeInverterNetlist(1), 'coldReset');
    await client.stepTick();
    expect(client.readNodeState(asNodeId(0))).toBe(0);
    expect(client.readNodeState(asNodeId(1))).toBe(1);

    // Re-initialize the SAME client after enabling crossOriginIsolated: stale isolationError stays cleared
    client.dispose();
    Object.defineProperty(globalThis, 'crossOriginIsolated', { value: true, configurable: true });
    await client.init();
    expect(client.mode).toBe('worker-sab');
    expect(client.isolationError).toBeNull();
    expect(client.lastError).toBeNull();
    expect(client.readTelemetry().lastFaultCode).toBe(0);
  });
});
