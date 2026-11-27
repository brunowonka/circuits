import { afterEach, describe, expect, it, vi } from 'vitest';
import { type FlattenedNetlist, asComponentId, asNodeId, encodeBase64 } from '../../core';
import type { WasmSimEngine } from '../../wasm-pkg/sim_wasm.js';
import {
  ArenaProducer,
  ArenaReader,
  U32_ACTIVE_VRAM_COUNT,
  VRAM_PIXEL_FORMAT_R8_UNORM,
  alignUp64,
  allocateArena,
} from '../arena';
import {
  INPUT_KIND_BUTTON_SET,
  INPUT_KIND_SWITCH_SET,
  IPC_PROTOCOL_VERSION,
  type MainToWorkerMessage,
  SIM_STATUS_RUNNING,
  type WorkerToMainMessage,
} from '../protocol';
import { type WorkerMessagePort, createWorkerRuntime } from '../sim.worker';
import {
  MockSimBackend,
  type SimBackend,
  WasmSimBackend,
  createDefaultSimBackend,
  parseWasmCommandError,
} from '../wasmEngine';

function makeInverterNetlist(gen: number, nodeCount = 2, outNode = 1): FlattenedNetlist {
  return {
    schemaVersion: 1,
    netlistGeneration: gen,
    nodeCount,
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
        outputs: [{ bitWidth: 1, nodes: [asNodeId(outNode)] }],
        params: {},
      },
    ],
  };
}

function makeClockNetlist(gen: number, halfPeriodTicks: number): FlattenedNetlist {
  return {
    schemaVersion: 1,
    netlistGeneration: gen,
    nodeCount: 1,
    components: [
      {
        id: asComponentId(1),
        typeId: 'io_clock',
        inputs: [],
        outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
        params: { halfPeriodTicks },
      },
    ],
  };
}

function makeRingOscillatorNetlist(gen: number): FlattenedNetlist {
  return {
    schemaVersion: 1,
    netlistGeneration: gen,
    nodeCount: 2,
    components: [
      {
        id: asComponentId(1),
        typeId: 'io_clock',
        inputs: [],
        outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
        params: { halfPeriodTicks: 100 },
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
}

function createSyncHarnessPort(): {
  readonly port: WorkerMessagePort;
  readonly messages: WorkerToMainMessage[];
  send(msg: MainToWorkerMessage): void;
} {
  const listeners = new Set<(ev: { readonly data: MainToWorkerMessage }) => void>();
  const messages: WorkerToMainMessage[] = [];
  const port: WorkerMessagePort = {
    addEventListener(_type, listener) {
      listeners.add(listener);
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener);
    },
    postMessage(msg) {
      messages.push(msg);
    },
  };
  return {
    port,
    messages,
    send(msg) {
      for (const listener of [...listeners]) {
        listener({ data: msg });
      }
    },
  };
}

describe('wasmEngine & worker Wasm swap', () => {
  const disposables: Array<{ dispose?: () => void }> = [];

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    while (disposables.length > 0) {
      disposables.pop()?.dispose?.();
    }
  });

  it('instantiates WasmSimBackend synchronously in Node and executes gates, pokes, clocks, and memory.grow()', () => {
    const backendOrPromise = createDefaultSimBackend();
    expect(backendOrPromise).not.toBeInstanceOf(Promise);
    const backend = backendOrPromise as WasmSimBackend;
    disposables.push(backend);

    expect(backend.backendKind).toBe('wasm-rust');
    expect(backend.getCurrentTick()).toBe(0n);
    expect(backend.getNodeCount()).toBe(0);
    expect(backend.getNetlistGeneration()).toBe(0);

    // 0-node dangling pointer safety: fills dst with 0s without reading Wasm memory
    const emptyOut = new Uint8Array([9, 9, 9]);
    backend.copyNodeStatesTo(emptyOut);
    expect([...emptyOut]).toEqual([0, 0, 0]);
    expect(backend.copyDirtyVramTo([])).toBe(0);

    // Load inverter netlist and step tick
    expect(
      backend.loadNetlist(JSON.stringify(makeInverterNetlist(1)), 'coldReset', [], 128),
    ).toEqual({
      ok: true,
    });
    expect(backend.getNodeCount()).toBe(2);
    expect(backend.getNetlistGeneration()).toBe(1);

    expect(backend.stepSingleTick()).toBe(1n);
    const states = new Uint8Array(4);
    states.fill(7);
    backend.copyNodeStatesTo(states);
    expect([...states]).toEqual([0, 1, 0, 0]);

    // Button poke -> 0-delay update + next tick propagation
    expect(backend.applyInputPoke(asComponentId(1), INPUT_KIND_BUTTON_SET, 1)).toBe(true);
    expect(backend.applyInputPoke(asComponentId(999), INPUT_KIND_BUTTON_SET, 1)).toBe(false);
    backend.copyNodeStatesTo(states);
    expect(states[0]).toBe(1);
    expect(backend.stepSingleTick()).toBe(2n);
    backend.copyNodeStatesTo(states);
    expect([...states.subarray(0, 2)]).toEqual([1, 0]);

    // Force Wasm linear memory.grow() with large nodeCount (> 128KB > 2 pages)
    const largeNodeCount = 140_000;
    const largeNetlist = makeInverterNetlist(2, largeNodeCount, largeNodeCount - 1);
    expect(
      backend.loadNetlist(JSON.stringify(largeNetlist), 'coldReset', [], largeNodeCount),
    ).toEqual({ ok: true });
    expect(backend.stepSingleTick()).toBe(1n);
    const largeDst = new Uint8Array(largeNodeCount);
    backend.copyNodeStatesTo(largeDst);
    expect(largeDst[0]).toBe(0);
    expect(largeDst[largeNodeCount - 1]).toBe(1);

    // stepClockEdge outcomes: clock_edge_reached, no_clocks, budget_exhausted
    expect(
      backend.loadNetlist(JSON.stringify(makeClockNetlist(3, 5)), 'coldReset', [], 64),
    ).toEqual({
      ok: true,
    });
    expect(backend.stepClockEdge(100n)).toEqual({
      stepOutcome: 'clock_edge_reached',
      ticksAdvanced: 5n,
    });

    expect(
      backend.loadNetlist(JSON.stringify(makeInverterNetlist(4)), 'coldReset', [], 64),
    ).toEqual({
      ok: true,
    });
    expect(backend.stepClockEdge(100n)).toEqual({
      stepOutcome: 'no_clocks',
      ticksAdvanced: 0n,
    });

    expect(
      backend.loadNetlist(JSON.stringify(makeRingOscillatorNetlist(5)), 'coldReset', [], 64),
    ).toEqual({ ok: true });
    expect(backend.stepClockEdge(4n)).toEqual({
      stepOutcome: 'budget_exhausted',
      ticksAdvanced: 4n,
    });

    // Idempotent dispose
    backend.dispose();
    backend.dispose();
  });

  it('enforces transactional atomicity across all Wasm error codes and parses WasmCommandErrorDto safely', () => {
    const backend = createDefaultSimBackend() as WasmSimBackend;
    disposables.push(backend);

    expect(
      backend.loadNetlist(JSON.stringify(makeInverterNetlist(10)), 'coldReset', [], 64),
    ).toEqual({ ok: true });
    expect(backend.stepSingleTick()).toBe(1n);

    // 1. NETLIST_JSON_SYNTAX_ERROR
    const syntaxErr = backend.loadNetlist('{bad json', 'coldReset', [], 64);
    expect(syntaxErr.ok).toBe(false);
    if (!syntaxErr.ok) {
      expect(syntaxErr.code).toBe('NETLIST_JSON_SYNTAX_ERROR');
    }

    // 2. NETLIST_VALIDATION_ERROR with diagnostic
    const invalidClock = makeClockNetlist(11, 0);
    const valErr = backend.loadNetlist(JSON.stringify(invalidClock), 'coldReset', [], 64);
    expect(valErr).toMatchObject({
      ok: false,
      code: 'NETLIST_VALIDATION_ERROR',
      diagnostic: { kind: 'InvalidParam', componentId: 1 },
    });

    // 3. ARENA_CAPACITY_EXCEEDED
    const tooBig = makeInverterNetlist(12, 100, 99);
    const capErr = backend.loadNetlist(JSON.stringify(tooBig), 'coldReset', [], 64);
    expect(capErr).toMatchObject({
      ok: false,
      code: 'ARENA_CAPACITY_EXCEEDED',
    });

    // 4. INVALID_COMMAND_ARGS on bad heldButtons
    const badReset = backend.reset([0 as unknown as ReturnType<typeof asComponentId>]);
    expect(badReset).toMatchObject({
      ok: false,
      code: 'INVALID_COMMAND_ARGS',
    });

    // Prior engine state remains completely intact after all 4 failures
    expect(backend.getNetlistGeneration()).toBe(10);
    expect(backend.getCurrentTick()).toBe(1n);

    // parseWasmCommandError edge cases
    expect(parseWasmCommandError('not-json')).toMatchObject({
      ok: false,
      code: 'ENGINE_INTERNAL_FAULT',
    });
    expect(
      parseWasmCommandError(
        JSON.stringify({
          code: 'UNKNOWN_CODE',
          message: 'oops',
          diagnostic: { kind: 'NotARealKind', message: 'bad' },
        }),
      ),
    ).toEqual({
      ok: false,
      code: 'ENGINE_INTERNAL_FAULT',
      message: 'oops',
    });
    expect(
      parseWasmCommandError(
        JSON.stringify({
          code: 'NETLIST_VALIDATION_ERROR',
          message: 'short',
          diagnostic: {
            kind: 'MultiDriverNode',
            message: 'contention',
            componentId: 1,
            secondaryComponentId: 2,
            nodeId: 0,
          },
        }),
      ),
    ).toEqual({
      ok: false,
      code: 'NETLIST_VALIDATION_ERROR',
      message: 'short',
      diagnostic: {
        kind: 'MultiDriverNode',
        message: 'contention',
        componentId: asComponentId(1),
        secondaryComponentId: asComponentId(2),
        nodeId: 0,
      },
    });
  });

  it('re-reads memory.buffer strictly after sync_vram_slice_ptr(slot) during copyDirtyVramTo', () => {
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 4 });
    const fakeEngine = {
      vram_region_count: () => 2,
      take_vram_dirty_flag: (slot: number) => slot === 1,
      vram_slice_len: () => 4,
      sync_vram_slice_ptr: () => {
        memory.grow(1); // Detaches any pre-existing ArrayBuffer views
        const bytes = new Uint8Array(memory.buffer);
        bytes.set([0xde, 0xad, 0xbe, 0xef], 16);
        return 16;
      },
      free: () => {},
    } as unknown as WasmSimEngine;

    const backend = new WasmSimBackend(memory, fakeEngine);
    disposables.push(backend);

    const slice0 = new Uint8Array(4);
    const slice1 = new Uint8Array(4);
    const vramCount = backend.copyDirtyVramTo([slice0, slice1]);
    expect(vramCount).toBe(2);
    expect([...slice0]).toEqual([0, 0, 0, 0]);
    expect([...slice1]).toEqual([0xde, 0xad, 0xbe, 0xef]);
  });

  it('supports MockSimBackend capacity checks, reset, stepClockEdge, and VRAM stub', () => {
    const backend = new MockSimBackend();
    expect(backend.backendKind).toBe('mock-ts');
    expect(backend.copyDirtyVramTo([])).toBe(0);

    const overCap = backend.loadNetlist(
      JSON.stringify(makeInverterNetlist(1, 80, 79)),
      'coldReset',
      [],
      64,
    );
    expect(overCap).toMatchObject({ ok: false, code: 'ARENA_CAPACITY_EXCEEDED' });

    expect(
      backend.loadNetlist(
        JSON.stringify(makeInverterNetlist(1)),
        'coldReset',
        [asComponentId(1)],
        64,
      ),
    ).toEqual({ ok: true });
    const out = new Uint8Array(2);
    backend.copyNodeStatesTo(out);
    expect([...out]).toEqual([1, 0]);

    expect(backend.stepClockEdge(10n)).toEqual({ stepOutcome: 'no_clocks', ticksAdvanced: 0n });
    expect(backend.reset([])).toEqual({ ok: true });
    backend.copyNodeStatesTo(out);
    expect([...out]).toEqual([0, 0]);
  });

  it('buffers early messages in FIFO order during async Wasm init, handles rejection, and cleans up on mid-init dispose()', async () => {
    // 1. Async FIFO buffering & replay
    let resolveInit!: (b: SimBackend) => void;
    const h1 = createSyncHarnessPort();
    const rt1 = createWorkerRuntime(h1.port, {
      backendFactory: () =>
        new Promise<SimBackend>((resolve) => {
          resolveInit = resolve;
        }),
    });
    disposables.push(rt1);

    expect(h1.messages).toHaveLength(0);
    const { sab } = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 64 });
    h1.send({ type: 'InitArena', requestId: 10, sab, arenaGeneration: 1 });
    h1.send({
      type: 'LoadNetlist',
      requestId: 11,
      netlistJson: JSON.stringify(makeInverterNetlist(1)),
      mode: 'coldReset',
      ringWriteIdxAtSend: 0,
    });
    h1.send({ type: 'StepTick', requestId: 12 });
    expect(h1.messages).toHaveLength(0);

    const realBackend = createDefaultSimBackend() as WasmSimBackend;
    resolveInit(realBackend);
    await Promise.resolve();
    await Promise.resolve();

    expect(h1.messages.map((m) => m.type)).toEqual([
      'WorkerReady',
      'CommandAck',
      'CommandAck',
      'CommandAck',
    ]);
    expect(h1.messages[0]).toEqual({
      type: 'WorkerReady',
      protocolVersion: IPC_PROTOCOL_VERSION,
      backend: 'wasm-rust',
    });
    expect(h1.messages[1]).toMatchObject({
      type: 'CommandAck',
      requestId: 10,
      command: 'InitArena',
    });
    expect(h1.messages[2]).toMatchObject({
      type: 'CommandAck',
      requestId: 11,
      command: 'LoadNetlist',
    });
    expect(h1.messages[3]).toMatchObject({
      type: 'CommandAck',
      requestId: 12,
      command: 'StepTick',
      tick: 1n,
    });

    // 2. Async init rejection emits ENGINE_INTERNAL_FAULT for null + buffered requests
    let rejectInit!: (err: Error) => void;
    const h2 = createSyncHarnessPort();
    const rt2 = createWorkerRuntime(h2.port, {
      backendFactory: () =>
        new Promise<SimBackend>((_resolve, reject) => {
          rejectInit = reject;
        }),
    });
    disposables.push(rt2);
    h2.send({ type: 'SetTargetHz', requestId: 21, targetHz: 10 });
    rejectInit(new Error('wasm fetch 404'));
    await Promise.resolve();
    await Promise.resolve();

    expect(h2.messages).toEqual([
      {
        type: 'CommandError',
        requestId: null,
        code: 'ENGINE_INTERNAL_FAULT',
        message: 'wasm fetch 404',
        arenaGeneration: 0,
      },
      {
        type: 'CommandError',
        requestId: 21,
        code: 'ENGINE_INTERNAL_FAULT',
        message: 'wasm fetch 404',
        arenaGeneration: 0,
      },
    ]);

    // Subsequent message after init failure also reports ENGINE_INTERNAL_FAULT
    h2.send({ type: 'Pause', requestId: 22 });
    expect(h2.messages.at(-1)).toMatchObject({
      type: 'CommandError',
      requestId: 22,
      code: 'ENGINE_INTERNAL_FAULT',
    });

    // 3. dispose() mid-async-init disposes resolved backend without posting WorkerReady
    let resolveMid!: (b: SimBackend) => void;
    let disposedFlag = false;
    const h3 = createSyncHarnessPort();
    const rt3 = createWorkerRuntime(h3.port, {
      backendFactory: () =>
        new Promise<SimBackend>((resolve) => {
          resolveMid = resolve;
        }),
    });
    h3.send({ type: 'Pause', requestId: 30 });
    rt3.dispose();

    const inner = createDefaultSimBackend() as WasmSimBackend;
    const trackedBackend: SimBackend = {
      backendKind: inner.backendKind,
      loadNetlist: inner.loadNetlist.bind(inner),
      reset: inner.reset.bind(inner),
      applyInputPoke: inner.applyInputPoke.bind(inner),
      stepSingleTick: inner.stepSingleTick.bind(inner),
      advanceTicks: inner.advanceTicks.bind(inner),
      stepClockEdge: inner.stepClockEdge.bind(inner),
      getCurrentTick: inner.getCurrentTick.bind(inner),
      getNodeCount: inner.getNodeCount.bind(inner),
      getNetlistGeneration: inner.getNetlistGeneration.bind(inner),
      copyNodeStatesTo: inner.copyNodeStatesTo.bind(inner),
      getVramDescriptors: inner.getVramDescriptors.bind(inner),
      copyDirtyVramTo: inner.copyDirtyVramTo.bind(inner),
      copyAllVramTo: inner.copyAllVramTo.bind(inner),
      copyMemorySlice: inner.copyMemorySlice.bind(inner),
      writeMemorySlice: inner.writeMemorySlice.bind(inner),
      dispose: () => {
        disposedFlag = true;
        inner.dispose();
      },
    };
    resolveMid(trackedBackend);
    await Promise.resolve();
    await Promise.resolve();

    expect(disposedFlag).toBe(true);
    expect(h3.messages).toHaveLength(0);
  });

  it('validates maxActiveTicksBudget, reconciles physicalButtonState fences, and publishes U32_ACTIVE_VRAM_COUNT', () => {
    const h = createSyncHarnessPort();
    const rt = createWorkerRuntime(h.port);
    disposables.push(rt);

    expect(h.messages[0]).toEqual({
      type: 'WorkerReady',
      protocolVersion: IPC_PROTOCOL_VERSION,
      backend: 'wasm-rust',
    });

    const { sab } = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 64 });
    const producer = new ArenaProducer(sab);
    const reader = new ArenaReader(sab);
    const u32 = new Uint32Array(sab);

    h.send({ type: 'InitArena', requestId: 1, sab, arenaGeneration: 1 });
    h.send({
      type: 'LoadNetlist',
      requestId: 2,
      netlistJson: JSON.stringify(makeInverterNetlist(1)),
      mode: 'coldReset',
      ringWriteIdxAtSend: 0,
    });
    expect(Atomics.load(u32, U32_ACTIVE_VRAM_COUNT)).toBe(0);

    // Start running, then send invalid maxActiveTicksBudget -> INVALID_COMMAND_ARGS WITHOUT pausing
    h.send({ type: 'Run', requestId: 3 });
    expect(reader.readTelemetry().simStatus).toBe(SIM_STATUS_RUNNING);

    for (const badBudget of [
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      h.send({
        type: 'StepClockEdge',
        requestId: 4,
        maxActiveTicksBudget: badBudget,
      });
      const lastMsg = h.messages.at(-1);
      expect(lastMsg).toMatchObject({
        type: 'CommandError',
        requestId: 4,
        code: 'INVALID_COMMAND_ARGS',
      });
      expect(reader.readTelemetry().simStatus).toBe(SIM_STATUS_RUNNING);
    }

    // physicalButtonState reconciliation on Reset:
    // Press button -> record fence -> release button -> Running tick drains release via StepTick -> Reset arrives with stale heldButtons
    producer.enqueue(asComponentId(1), INPUT_KIND_BUTTON_SET, 1);
    const fenceIdx = producer.getWriteIdx();
    producer.enqueue(asComponentId(1), INPUT_KIND_BUTTON_SET, 0);

    // StepTick drains both events (including post-fence release 0!)
    h.send({ type: 'StepTick', requestId: 5 });
    expect(reader.readNodeState(asNodeId(0))).toBe(0);

    // Reset sent with stale ringWriteIdxAtSend=fenceIdx and stale heldButtons=[1]
    h.send({
      type: 'Reset',
      requestId: 6,
      ringWriteIdxAtSend: fenceIdx,
      heldButtons: [asComponentId(1)],
    });
    expect(h.messages.at(-1)).toMatchObject({ type: 'CommandAck', requestId: 6, command: 'Reset' });
    // Button must remain 0 (not stuck High!)
    expect(reader.readNodeState(asNodeId(0))).toBe(0);

    // When no post-fence release was drained, heldButtons=[1] restores High on Reset
    producer.enqueue(asComponentId(1), INPUT_KIND_BUTTON_SET, 1);
    const heldFence = producer.getWriteIdx();
    h.send({
      type: 'Reset',
      requestId: 7,
      ringWriteIdxAtSend: heldFence,
      heldButtons: [asComponentId(1)],
    });
    expect(reader.readNodeState(asNodeId(0))).toBe(1);
    expect(INPUT_KIND_SWITCH_SET).toBe(2);
  });

  it('tracks exact WebAssembly.Memory page growth & detachment, sync_node_states_ptr growth, invalid outcome throw, and parseWasmCommandError edge cases', async () => {
    // 1. Real Wasm linear memory page growth & detachment (18 -> 47 -> 111 pages) on a fresh module instance
    vi.resetModules();
    const freshPkg = await import('../../wasm-pkg/sim_wasm.js');
    const freshMod = await import('../wasmEngine');
    const nodeProc = (
      globalThis as {
        readonly process?: {
          getBuiltinModule?(id: string): { readFileSync(path: URL): Uint8Array } | undefined;
        };
      }
    ).process;
    const fsMod = nodeProc?.getBuiltinModule?.('node:fs');
    expect(fsMod).toBeDefined();
    if (fsMod === undefined) {
      return;
    }
    const wasmBytes = fsMod.readFileSync(
      new URL('../../wasm-pkg/sim_wasm_bg.wasm', import.meta.url),
    );
    const wasmModule = new WebAssembly.Module(new Uint8Array(wasmBytes));
    const wasmInit = freshPkg.initSync({ module: wasmModule });
    const engine = new freshPkg.WasmSimEngine();
    const backend = new freshMod.WasmSimBackend(wasmInit.memory, engine);
    disposables.push(backend);

    expect(
      backend.loadNetlist(JSON.stringify(makeInverterNetlist(1)), 'coldReset', [], 128),
    ).toEqual({ ok: true });
    const bufBefore = wasmInit.memory.buffer;
    const bytesBefore = bufBefore.byteLength;
    expect(bytesBefore).toBe(18 * 65_536);

    const net140k = makeInverterNetlist(2, 140_000, 139_999);
    expect(backend.loadNetlist(JSON.stringify(net140k), 'coldReset', [], 140_000)).toEqual({
      ok: true,
    });
    expect(backend.stepSingleTick()).toBe(1n);
    const dst140k = new Uint8Array(140_000);
    backend.copyNodeStatesTo(dst140k);
    expect(dst140k[0]).toBe(0);
    expect(dst140k[139_999]).toBe(1);
    expect(bufBefore.byteLength).toBe(0);
    const buf140k = wasmInit.memory.buffer;
    const bytes140k = buf140k.byteLength;
    expect(bytes140k).toBeGreaterThan(bytesBefore);
    expect(bytes140k % 65_536).toBe(0);

    const net320k = makeInverterNetlist(3, 320_000, 319_999);
    expect(backend.loadNetlist(JSON.stringify(net320k), 'coldReset', [], 320_000)).toEqual({
      ok: true,
    });
    expect(backend.stepSingleTick()).toBe(1n);
    const dst320k = new Uint8Array(320_000);
    backend.copyNodeStatesTo(dst320k);
    expect(dst320k[0]).toBe(0);
    expect(dst320k[319_999]).toBe(1);
    expect(buf140k.byteLength).toBe(0);
    expect(wasmInit.memory.buffer.byteLength).toBeGreaterThan(bytes140k);
    expect(wasmInit.memory.buffer.byteLength % 65_536).toBe(0);

    // 2. Mocked memory.grow(1) inside sync_node_states_ptr() + invalid step_clock_edge outcome throw
    const mockMemory = new WebAssembly.Memory({ initial: 1, maximum: 4 });
    const fakeEngine = {
      node_count: () => 3,
      sync_node_states_ptr: () => {
        mockMemory.grow(1);
        new Uint8Array(mockMemory.buffer).set([1, 0, 1], 65_536);
        return 65_536;
      },
      current_tick: () => 0n,
      step_clock_edge: () => 99,
      free: () => {},
    } as unknown as WasmSimEngine;
    const mockBackend = new WasmSimBackend(mockMemory, fakeEngine);
    disposables.push(mockBackend);

    const dst = new Uint8Array([9, 9, 9, 9]);
    mockBackend.copyNodeStatesTo(dst);
    expect([...dst]).toEqual([1, 0, 1, 0]);
    expect(() => mockBackend.stepClockEdge(10n)).toThrow(
      'Unexpected Wasm step_clock_edge outcome code: 99',
    );

    // 3. parseWasmCommandError non-object payloads, empty/non-string message, and out-of-range diagnostic IDs
    for (const nonObj of ['null', '[]', '42']) {
      expect(parseWasmCommandError(nonObj)).toEqual({
        ok: false,
        code: 'ENGINE_INTERNAL_FAULT',
        message: 'Wasm engine returned non-object error payload.',
      });
    }
    expect(parseWasmCommandError('{}')).toEqual({
      ok: false,
      code: 'ENGINE_INTERNAL_FAULT',
      message: 'Wasm simulation command failed.',
    });
    expect(
      parseWasmCommandError(
        JSON.stringify({
          code: 'INVALID_COMMAND_ARGS',
          message: 123,
        }),
      ),
    ).toEqual({
      ok: false,
      code: 'INVALID_COMMAND_ARGS',
      message: 'Wasm simulation command failed.',
    });
    expect(
      parseWasmCommandError(
        JSON.stringify({
          code: 'NETLIST_VALIDATION_ERROR',
          message: 'bad ids',
          diagnostic: {
            kind: 'MultiDriverNode',
            message: 'stripped',
            componentId: 0,
            secondaryComponentId: -1,
            nodeId: -1,
          },
        }),
      ),
    ).toEqual({
      ok: false,
      code: 'NETLIST_VALIDATION_ERROR',
      message: 'bad ids',
      diagnostic: {
        kind: 'MultiDriverNode',
        message: 'stripped',
      },
    });
    expect(
      parseWasmCommandError(
        JSON.stringify({
          code: 'NETLIST_VALIDATION_ERROR',
          message: 'float ids',
          diagnostic: {
            kind: 'MultiDriverNode',
            message: 'stripped floats',
            componentId: 1.5,
            secondaryComponentId: Number.MAX_SAFE_INTEGER + 1,
            nodeId: 1.5,
          },
        }),
      ),
    ).toEqual({
      ok: false,
      code: 'NETLIST_VALIDATION_ERROR',
      message: 'float ids',
      diagnostic: {
        kind: 'MultiDriverNode',
        message: 'stripped floats',
      },
    });
  });

  it('handles sync backendFactory throw, LoadNetlist before InitArena, InitArena re-bind drain, and 25 MHz 8ms runTickSlice cap', () => {
    // 1. Sync backendFactory throw + dispose cleanup
    const hSync = createSyncHarnessPort();
    const rtSync = createWorkerRuntime(hSync.port, {
      backendFactory: () => {
        throw new Error('sync wasm init boom');
      },
    });
    disposables.push(rtSync);

    expect(hSync.messages).toEqual([
      {
        type: 'CommandError',
        requestId: null,
        code: 'ENGINE_INTERNAL_FAULT',
        message: 'sync wasm init boom',
        arenaGeneration: 0,
      },
    ]);
    hSync.send({ type: 'Pause', requestId: 1 });
    expect(hSync.messages).toHaveLength(2);
    expect(hSync.messages[1]).toMatchObject({
      type: 'CommandError',
      requestId: 1,
      code: 'ENGINE_INTERNAL_FAULT',
    });
    rtSync.dispose();
    hSync.send({ type: 'Pause', requestId: 2 });
    expect(hSync.messages).toHaveLength(2);

    // 2. LoadNetlist before InitArena -> INVALID_ARENA_HEADER
    const hPre = createSyncHarnessPort();
    const rtPre = createWorkerRuntime(hPre.port);
    disposables.push(rtPre);
    hPre.send({
      type: 'LoadNetlist',
      requestId: 1,
      netlistJson: JSON.stringify(makeInverterNetlist(1)),
      mode: 'coldReset',
      ringWriteIdxAtSend: 0,
    });
    expect(hPre.messages.at(-1)).toMatchObject({
      type: 'CommandError',
      requestId: 1,
      code: 'INVALID_ARENA_HEADER',
    });

    // 3. InitArena re-bind drains prevRingWriteIdxAtSend from previous SAB before binding new SAB
    const arena1 = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 64 });
    const arena2 = allocateArena({ arenaGeneration: 2, maxNodes: 64, ringCapacity: 64 });
    const producer1 = new ArenaProducer(arena1.sab);
    const reader2 = new ArenaReader(arena2.sab);

    hPre.send({ type: 'InitArena', requestId: 2, sab: arena1.sab, arenaGeneration: 1 });
    hPre.send({
      type: 'LoadNetlist',
      requestId: 3,
      netlistJson: JSON.stringify(makeInverterNetlist(1)),
      mode: 'coldReset',
      ringWriteIdxAtSend: 0,
    });
    // Enqueue button press in Arena 1 without triggering another worker command, then re-bind to Arena 2
    producer1.enqueue(asComponentId(1), INPUT_KIND_BUTTON_SET, 1);
    const prevWriteIdx = producer1.getWriteIdx();
    expect(prevWriteIdx).toBe(1);

    hPre.send({
      type: 'InitArena',
      requestId: 4,
      sab: arena2.sab,
      arenaGeneration: 2,
      prevRingWriteIdxAtSend: prevWriteIdx,
    });
    expect(hPre.messages.at(-1)).toMatchObject({
      type: 'CommandAck',
      requestId: 4,
      command: 'InitArena',
      arenaGeneration: 2,
    });
    expect(reader2.readNodeState(asNodeId(0))).toBe(1);

    // 4. runTickSlice 65536n sub-batching and >= 8ms slice break at 25 MHz + achievedMilliHz update
    vi.useFakeTimers();
    let fakeNowMs = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => fakeNowMs);

    const advanceCalls: bigint[] = [];
    const inner = createDefaultSimBackend() as WasmSimBackend;
    const wrappedBackend: SimBackend = {
      backendKind: inner.backendKind,
      loadNetlist: inner.loadNetlist.bind(inner),
      reset: inner.reset.bind(inner),
      applyInputPoke: inner.applyInputPoke.bind(inner),
      stepSingleTick: inner.stepSingleTick.bind(inner),
      advanceTicks(ticks: bigint): bigint {
        advanceCalls.push(ticks);
        fakeNowMs += 9;
        return inner.advanceTicks(ticks);
      },
      stepClockEdge: inner.stepClockEdge.bind(inner),
      getCurrentTick: inner.getCurrentTick.bind(inner),
      getNodeCount: inner.getNodeCount.bind(inner),
      getNetlistGeneration: inner.getNetlistGeneration.bind(inner),
      copyNodeStatesTo: inner.copyNodeStatesTo.bind(inner),
      getVramDescriptors: inner.getVramDescriptors.bind(inner),
      copyDirtyVramTo: inner.copyDirtyVramTo.bind(inner),
      copyAllVramTo: inner.copyAllVramTo.bind(inner),
      copyMemorySlice: inner.copyMemorySlice.bind(inner),
      writeMemorySlice: inner.writeMemorySlice.bind(inner),
      dispose: inner.dispose.bind(inner),
    };

    const hCap = createSyncHarnessPort();
    const rtCap = createWorkerRuntime(hCap.port, { backendFactory: () => wrappedBackend });
    disposables.push(rtCap);

    const capArena = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 64 });
    const capReader = new ArenaReader(capArena.sab);

    hCap.send({ type: 'InitArena', requestId: 1, sab: capArena.sab, arenaGeneration: 1 });
    hCap.send({
      type: 'LoadNetlist',
      requestId: 2,
      netlistJson: JSON.stringify(makeClockNetlist(1, 5)),
      mode: 'coldReset',
      ringWriteIdxAtSend: 0,
    });
    hCap.send({ type: 'SetTargetHz', requestId: 3, targetHz: 25_000_000 });
    hCap.send({ type: 'Run', requestId: 4 });

    // First slice: advance fakeNowMs by 50ms -> batchTicks = 1_250_000, breaks after first 65536n due to +9ms
    fakeNowMs = 50;
    vi.advanceTimersByTime(16);
    expect(advanceCalls).toEqual([65_536n]);
    expect(capReader.readTelemetry().tick).toBe(65_536n);
    expect(capReader.readTelemetry().achievedMilliHz).toBe(0n);

    // Second slice after >= 250ms window -> achievedMilliHz updates
    fakeNowMs = 310;
    vi.advanceTimersByTime(16);
    expect(advanceCalls).toEqual([65_536n, 65_536n]);
    expect(capReader.readTelemetry().tick).toBe(131_072n);
    expect(capReader.readTelemetry().achievedMilliHz).toBeGreaterThan(0n);
  });

  it('populates 32B VRAM_DIR, enforces copy-before-DIRTY_GENERATION ordering, preserves VRAM on InitArena/failed nextArena, and handles ReadMemory/WriteMemory RPCs', () => {
    const pin = (n: number) => ({ bitWidth: 1, nodes: [asNodeId(n)] });
    const pins = (start: number, count: number) =>
      Array.from({ length: count }, (_, i) => pin(start + i));

    // 1. WasmSimBackend.copyAllVramTo linear memory.grow() detachment safety
    const growMem = new WebAssembly.Memory({ initial: 1, maximum: 4 });
    const growEngine = {
      vram_region_count: () => 1,
      vram_slice_len: () => 4,
      sync_vram_slice_ptr: () => {
        growMem.grow(1);
        new Uint8Array(growMem.buffer).set([0xca, 0xfe, 0xba, 0xbe], 65_536);
        return 65_536;
      },
      free: () => {},
    } as unknown as WasmSimEngine;
    const growBackend = new WasmSimBackend(growMem, growEngine);
    disposables.push(growBackend);
    const copyAllDst = new Uint8Array(4);
    const copiedSlots: number[] = [];
    expect(growBackend.copyAllVramTo([copyAllDst], (slot) => copiedSlots.push(slot))).toBe(1);
    expect([...copyAllDst]).toEqual([0xca, 0xfe, 0xba, 0xbe]);
    expect(copiedSlots).toEqual([0]);

    // 2. Full worker runtime VRAM_DIR + DIRTY_GENERATION + ReadMemory/WriteMemory (Paused & Running)
    const h = createSyncHarnessPort();
    const rt = createWorkerRuntime(h.port);
    disposables.push(rt);

    const arena1 = allocateArena({
      arenaGeneration: 1,
      maxNodes: 64,
      ringCapacity: 64,
      vramDirMaxEntries: 4,
      vramPoolByteLength: 512,
    });
    const reader1 = new ArenaReader(arena1.sab);
    const producer1 = new ArenaProducer(arena1.sab);

    h.send({ type: 'InitArena', requestId: 1, sab: arena1.sab, arenaGeneration: 1 });

    // Nodes: 0..7 data ('Z'=0x5a), 8 clk switch, 9 rst switch, 10 rw switch, 11..18 mem dout, 19..34 unused addr
    const net1: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 10,
      nodeCount: 35,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(0, 8),
          params: { value: 0x5a },
        },
        {
          id: asComponentId(2),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(8)],
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(3),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(9)],
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(4),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(10)],
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(5),
          typeId: 'io_ascii_display',
          inputs: [...pins(0, 8), pin(8), pin(9)],
          outputs: [],
          params: {},
        },
        {
          id: asComponentId(6),
          typeId: 'io_dot_matrix_16',
          inputs: [...pins(0, 8), pin(10), pin(8), pin(9)],
          outputs: [],
          params: {},
        },
        {
          id: asComponentId(7),
          typeId: 'mem_rw_64k',
          inputs: [...pins(19, 16), ...pins(0, 8), pin(10), pin(8)],
          outputs: pins(11, 8),
          params: {
            readOnly: true,
            initialChunks: [{ offset: 4, dataB64: encodeBase64(new Uint8Array([0x12, 0x34])) }],
          },
        },
      ],
    };

    h.send({
      type: 'LoadNetlist',
      requestId: 2,
      netlistJson: JSON.stringify(net1),
      mode: 'coldReset',
      ringWriteIdxAtSend: 0,
    });
    expect(h.messages.at(-1)).toMatchObject({ type: 'CommandAck', requestId: 2 });

    const descs = reader1.getVramDescriptors();
    expect(descs).toHaveLength(2);
    expect(descs[0]).toMatchObject({
      slot: 0,
      componentId: asComponentId(5),
      byteOffset: reader1.getVramPoolOffset(),
      byteLength: 25,
      width: 25,
      height: 1,
      pixelFormat: VRAM_PIXEL_FORMAT_R8_UNORM,
      strideBytes: 25,
      dirtyGeneration: 1,
    });
    expect(descs[1]).toMatchObject({
      slot: 1,
      componentId: asComponentId(6),
      byteOffset: reader1.getVramPoolOffset() + alignUp64(25),
      byteLength: 256,
      width: 16,
      height: 16,
      pixelFormat: VRAM_PIXEL_FORMAT_R8_UNORM,
      strideBytes: 16,
      dirtyGeneration: 1,
    });

    // Pulse clk=1, val=1 -> ASCII pushes 'Z' (0x5a), DotMatrix pixel[0x5a] = 0xff
    producer1.enqueue(asComponentId(4), INPUT_KIND_SWITCH_SET, 1);
    producer1.enqueue(asComponentId(2), INPUT_KIND_SWITCH_SET, 1);
    h.send({ type: 'StepTick', requestId: 3 });

    const asciiRead = reader1.readVramRegion(asComponentId(5));
    expect(asciiRead?.dirtyGeneration).toBe(2);
    expect(asciiRead?.data[24]).toBe(0x5a);
    const dmRead = reader1.readVramRegion(asComponentId(6));
    expect(dmRead?.dirtyGeneration).toBe(2);
    expect(dmRead?.data[0x5a]).toBe(0xff);

    // Step again without changes -> DIRTY_GENERATION stays 2 (not bumped)
    h.send({ type: 'StepTick', requestId: 4 });
    expect(reader1.readVramDirtyGeneration(0)).toBe(2);
    expect(reader1.readVramDirtyGeneration(1)).toBe(2);

    // Transactional atomicity: netlist exceeding VRAM pool capacity fails BEFORE mutating engine state
    const tooSmallArena = allocateArena({
      arenaGeneration: 2,
      maxNodes: 64,
      ringCapacity: 64,
      vramDirMaxEntries: 4,
      vramPoolByteLength: 0,
    });
    h.send({
      type: 'LoadNetlist',
      requestId: 5,
      netlistJson: JSON.stringify({ ...net1, netlistGeneration: 11 }),
      mode: 'coldReset',
      ringWriteIdxAtSend: producer1.getWriteIdx(),
      nextArena: { sab: tooSmallArena.sab, arenaGeneration: 2 },
    });
    expect(h.messages.at(-1)).toMatchObject({
      type: 'CommandError',
      requestId: 5,
      code: 'ARENA_CAPACITY_EXCEEDED',
    });

    // Re-bind via InitArena to a fresh arena3 -> surviving Clean VRAM slices must still appear!
    const arena3 = allocateArena({
      arenaGeneration: 3,
      maxNodes: 64,
      ringCapacity: 64,
      vramDirMaxEntries: 4,
      vramPoolByteLength: 512,
    });
    const reader3 = new ArenaReader(arena3.sab);
    h.send({
      type: 'InitArena',
      requestId: 6,
      sab: arena3.sab,
      arenaGeneration: 3,
      prevRingWriteIdxAtSend: producer1.getWriteIdx(),
    });
    expect(h.messages.at(-1)).toMatchObject({ type: 'CommandAck', requestId: 6 });
    expect(reader3.readVramRegion(asComponentId(5))?.data[24]).toBe(0x5a);
    expect(reader3.readVramRegion(asComponentId(6))?.data[0x5a]).toBe(0xff);

    // Failed LoadNetlist with valid nextArena preserves surviving VRAM in nextArena
    const arena4 = allocateArena({
      arenaGeneration: 4,
      maxNodes: 128,
      ringCapacity: 64,
      vramDirMaxEntries: 4,
      vramPoolByteLength: 512,
    });
    const reader4 = new ArenaReader(arena4.sab);
    h.send({
      type: 'LoadNetlist',
      requestId: 7,
      netlistJson: JSON.stringify({
        schemaVersion: 1,
        netlistGeneration: 12,
        nodeCount: 100,
        components: [
          {
            id: asComponentId(99),
            typeId: 'io_clock',
            inputs: [],
            outputs: [pin(0)],
            params: { halfPeriodTicks: 0 },
          },
        ],
      }),
      mode: 'preserveState',
      ringWriteIdxAtSend: 0,
      nextArena: { sab: arena4.sab, arenaGeneration: 4 },
    });
    expect(h.messages.at(-1)).toMatchObject({
      type: 'CommandError',
      requestId: 7,
      code: 'NETLIST_VALIDATION_ERROR',
    });
    expect(reader4.readVramRegion(asComponentId(5))?.data[24]).toBe(0x5a);

    // ReadMemory & WriteMemory RPCs work while Paused and Running without altering tick
    const tickBeforeRpc = reader4.readTelemetry().tick;
    h.send({
      type: 'ReadMemory',
      requestId: 8,
      componentId: asComponentId(7),
      offset: 4,
      length: 2,
    });
    expect(h.messages.at(-1)).toMatchObject({
      type: 'MemoryData',
      requestId: 8,
      componentId: asComponentId(7),
      offset: 4,
      tick: tickBeforeRpc,
      arenaGeneration: 4,
      netlistGeneration: 10,
    });
    const memDataMsg = h.messages.at(-1);
    if (memDataMsg?.type === 'MemoryData') {
      expect([...memDataMsg.data]).toEqual([0x12, 0x34]);
    }

    h.send({ type: 'Run', requestId: 9 });
    h.send({
      type: 'WriteMemory',
      requestId: 10,
      componentId: asComponentId(7),
      offset: 5,
      data: new Uint8Array([0xfe]),
    });
    expect(h.messages.at(-1)).toMatchObject({
      type: 'CommandAck',
      requestId: 10,
      command: 'WriteMemory',
      tick: tickBeforeRpc,
    });
    expect(reader4.readTelemetry().simStatus).toBe(SIM_STATUS_RUNNING);

    h.send({
      type: 'ReadMemory',
      requestId: 11,
      componentId: asComponentId(7),
      offset: 4,
      length: 2,
    });
    const memDataAfter = h.messages.at(-1);
    if (memDataAfter?.type === 'MemoryData') {
      expect([...memDataAfter.data]).toEqual([0x12, 0xfe]);
    }

    // INVALID_COMMAND_ARGS checks
    h.send({
      type: 'WriteMemory',
      requestId: 12,
      componentId: asComponentId(7),
      offset: 0,
      data: [1, 2, 3] as unknown as Uint8Array,
    });
    expect(h.messages.at(-1)).toMatchObject({
      type: 'CommandError',
      requestId: 12,
      code: 'INVALID_COMMAND_ARGS',
    });
    h.send({
      type: 'ReadMemory',
      requestId: 13,
      componentId: asComponentId(5),
      offset: 0,
      length: 1,
    });
    expect(h.messages.at(-1)).toMatchObject({
      type: 'CommandError',
      requestId: 13,
      code: 'INVALID_COMMAND_ARGS',
    });

    // preserveState keeps/advances monotonic DIRTY_GENERATION per surviving ComponentId (even across slot compaction), whereas coldReset resets to 1
    const genBeforePreserve = reader4.readVramRegion(asComponentId(6))?.dirtyGeneration ?? 0;
    expect(genBeforePreserve).toBeGreaterThanOrEqual(2);
    const compactedNet = {
      ...net1,
      netlistGeneration: 13,
      components: net1.components.filter((c) => c.id !== asComponentId(5)),
    };
    h.send({
      type: 'LoadNetlist',
      requestId: 14,
      netlistJson: JSON.stringify(compactedNet),
      mode: 'preserveState',
      ringWriteIdxAtSend: producer1.getWriteIdx(),
    });
    expect(h.messages.at(-1)).toMatchObject({ type: 'CommandAck', requestId: 14 });
    const dmAfterCompact = reader4.readVramRegion(asComponentId(6));
    expect(dmAfterCompact?.descriptor.slot).toBe(0);
    expect(dmAfterCompact?.dirtyGeneration).toBeGreaterThan(genBeforePreserve);
    expect(dmAfterCompact?.data[0x5a]).toBe(0xff);

    h.send({
      type: 'LoadNetlist',
      requestId: 15,
      netlistJson: JSON.stringify({ ...compactedNet, netlistGeneration: 14 }),
      mode: 'coldReset',
      ringWriteIdxAtSend: producer1.getWriteIdx(),
    });
    expect(h.messages.at(-1)).toMatchObject({ type: 'CommandAck', requestId: 15 });
    expect(reader4.readVramRegion(asComponentId(6))?.dirtyGeneration).toBe(1);
  });
});
