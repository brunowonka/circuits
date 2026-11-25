import {
  type ComponentId,
  type FlattenedNetlist,
  type LogicLevel,
  type NodeId,
  asComponentId,
} from '../core';
import {
  ArenaProducer,
  ArenaReader,
  DEFAULT_INITIAL_MAX_NODES,
  DEFAULT_RING_CAPACITY,
  allocateArena,
} from './arena';
import { MockSimEngine } from './mockSimEngine';
import {
  type ArenaAttachment,
  INPUT_KIND_BUTTON_SET,
  INPUT_KIND_BYTE_SET,
  INPUT_KIND_SWITCH_SET,
  IPC_PROTOCOL_VERSION,
  type LoadNetlistMode,
  type MainToWorkerMessage,
  type NetlistDiagnosticDto,
  SIM_STATUS_PAUSED,
  SIM_STATUS_RUNNING,
  SIM_STATUS_UNINITIALIZED,
  type SimStatus,
  SimulationBridgeError,
  type SimulationBridgeErrorCode,
  type StepOutcome,
  type TelemetrySnapshot,
  type WorkerErrorCode,
  type WorkerToMainMessage,
  assertCrossOriginIsolated,
  workerErrorCodeToFaultCode,
} from './protocol';

export interface WorkerLike {
  addEventListener(
    type: 'message' | 'error',
    listener: (ev: { readonly data?: unknown; readonly message?: string }) => void,
  ): void;
  removeEventListener?(
    type: 'message' | 'error',
    listener: (ev: { readonly data?: unknown; readonly message?: string }) => void,
  ): void;
  postMessage(message: MainToWorkerMessage): void;
  terminate(): void;
}

export interface SimulationClientOptions {
  readonly workerFactory?: () => WorkerLike;
  readonly strictIsolation?: boolean;
  readonly initialMaxNodes?: number;
  readonly ringCapacity?: number;
}

export type SimulationClientMode = 'uninitialized' | 'worker-sab' | 'degraded-mock';

export type SimulationBackend = 'uninitialized' | 'wasm-rust' | 'mock-ts' | 'degraded-mock';

export interface StepClockEdgeResult {
  readonly stepOutcome: Exclude<StepOutcome, 'tick_advanced'>;
  readonly ticksAdvanced: bigint;
}

function normalizeClockEdgeOutcome(
  outcome: StepOutcome | undefined,
): Exclude<StepOutcome, 'tick_advanced'> {
  if (outcome === 'no_clocks' || outcome === 'budget_exhausted') {
    return outcome;
  }
  return 'clock_edge_reached';
}

export interface SimulationClientErrorInfo {
  readonly code: WorkerErrorCode | SimulationBridgeErrorCode;
  readonly message: string;
  readonly diagnostic?: NetlistDiagnosticDto;
}

interface PendingRequest {
  readonly resolve: (ack: Extract<WorkerToMainMessage, { readonly type: 'CommandAck' }>) => void;
  readonly reject: (err: Error) => void;
}

function getFaultCodeFromError(error: SimulationClientErrorInfo | null): number {
  if (error === null) {
    return 0;
  }
  switch (error.code) {
    case 'UNSUPPORTED_PROTOCOL_VERSION':
    case 'INVALID_ARENA_HEADER':
    case 'ARENA_CAPACITY_EXCEEDED':
    case 'NETLIST_JSON_SYNTAX_ERROR':
    case 'NETLIST_VALIDATION_ERROR':
    case 'INVALID_COMMAND_ARGS':
    case 'ENGINE_INTERNAL_FAULT':
      return workerErrorCodeToFaultCode(error.code);
    default:
      return 0;
  }
}

export class SimulationClient {
  private readonly workerFactory: (() => WorkerLike) | undefined;
  private readonly strictIsolation: boolean;
  private readonly initialMaxNodes: number;
  private readonly ringCapacity: number;

  private _mode: SimulationClientMode = 'uninitialized';
  private _backend: SimulationBackend = 'uninitialized';
  private _isolationError: SimulationBridgeError | null = null;
  private _lastError: SimulationClientErrorInfo | null = null;
  private initPromise: Promise<void> | null = null;
  private initEpoch = 0;
  private rejectInFlightInit: ((err: Error) => void) | null = null;

  // Worker + SAB state
  private worker: WorkerLike | null = null;
  private producer: ArenaProducer | null = null;
  private reader: ArenaReader | null = null;
  private nextArenaGen = 1;
  private nextRequestId = 1;
  private readonly pendingRequests = new Map<number, PendingRequest>();
  private messageListener:
    | ((ev: { readonly data?: unknown; readonly message?: string }) => void)
    | null = null;
  private errorListener:
    | ((ev: { readonly data?: unknown; readonly message?: string }) => void)
    | null = null;

  // Held momentary buttons tracked for Reset / coldReset reconciliation
  private readonly heldButtons = new Set<ComponentId>();

  // Degraded in-process mock fallback state (never uses SharedArrayBuffer / Atomics)
  private mockEngine: MockSimEngine | null = null;
  private mockStatus: SimStatus = SIM_STATUS_UNINITIALIZED;
  private mockTargetHz = 1;
  private mockTargetMilliHz = 1000n;
  private mockAchievedMilliHz = 0n;
  private mockPublishSeq = 0;
  private mockLoopTimer: ReturnType<typeof setTimeout> | null = null;
  private mockLastLoopMs = 0;
  private mockTickAccum = 0;
  private mockWindowStartMs = 0;
  private mockWindowTicks = 0n;
  private mockSnapshotBuf = new Uint8Array(0);

  constructor(options: SimulationClientOptions = {}) {
    this.workerFactory = options.workerFactory;
    this.strictIsolation = options.strictIsolation ?? false;
    this.initialMaxNodes = options.initialMaxNodes ?? DEFAULT_INITIAL_MAX_NODES;
    this.ringCapacity = options.ringCapacity ?? DEFAULT_RING_CAPACITY;
  }

  get mode(): SimulationClientMode {
    return this._mode;
  }

  get backend(): SimulationBackend {
    return this._backend;
  }

  get isCrossOriginIsolated(): boolean {
    return globalThis.crossOriginIsolated === true && typeof SharedArrayBuffer === 'function';
  }

  get isolationError(): SimulationBridgeError | null {
    return this._isolationError;
  }

  get lastError(): SimulationClientErrorInfo | null {
    return this._lastError;
  }

  init(): Promise<void> {
    if (this._mode !== 'uninitialized') {
      return Promise.resolve();
    }
    if (this.initPromise !== null) {
      return this.initPromise;
    }

    const epoch = this.initEpoch;
    const promise = this.performInit(epoch).finally(() => {
      if (this.initPromise === promise) {
        this.initPromise = null;
      }
    });
    this.initPromise = promise;
    return promise;
  }

  private async performInit(epoch: number): Promise<void> {
    this._isolationError = null;
    this._lastError = null;
    let isoError: SimulationBridgeError | null = null;
    try {
      assertCrossOriginIsolated();
    } catch (err) {
      isoError =
        err instanceof SimulationBridgeError
          ? err
          : new SimulationBridgeError('CROSS_ORIGIN_ISOLATION_MISSING', String(err));
    }

    const canCreateWorker =
      this.workerFactory !== undefined || typeof globalThis.Worker === 'function';

    if (isoError !== null || !canCreateWorker) {
      const effectiveError =
        isoError ??
        new SimulationBridgeError(
          'WORKER_UNAVAILABLE',
          'Web Worker API is unavailable in this environment.',
        );
      if (this.strictIsolation) {
        this._isolationError = effectiveError;
        this._lastError = { code: effectiveError.code, message: effectiveError.message };
        throw effectiveError;
      }
      this._isolationError = effectiveError;
      this.initDegradedMock();
      return;
    }

    try {
      const worker =
        this.workerFactory !== undefined
          ? this.workerFactory()
          : (new Worker(new URL('./sim.worker.ts', import.meta.url), {
              type: 'module',
            }) as unknown as WorkerLike);

      if (this.initEpoch !== epoch) {
        worker.terminate();
        throw new SimulationBridgeError('WORKER_UNAVAILABLE', 'SimulationClient disposed.');
      }

      this.worker = worker;

      const readyPromise = new Promise<void>((resolve, reject) => {
        let settled = false;
        const rejectOnce = (err: Error): void => {
          if (!settled) {
            settled = true;
            if (this.rejectInFlightInit === rejectOnce) {
              this.rejectInFlightInit = null;
            }
            reject(err);
          }
        };
        this.rejectInFlightInit = rejectOnce;

        const onMsg = (ev: { readonly data?: unknown }): void => {
          if (this.initEpoch !== epoch || this.worker !== worker) {
            return;
          }
          const msg = ev.data as WorkerToMainMessage | null | undefined;
          if (msg === undefined || msg === null || typeof msg !== 'object') {
            return;
          }
          if (!settled && msg.type === 'WorkerReady') {
            if (msg.protocolVersion !== IPC_PROTOCOL_VERSION) {
              const errMsg = `Unsupported worker protocolVersion: ${String(msg.protocolVersion)}`;
              this._lastError = {
                code: 'UNSUPPORTED_PROTOCOL_VERSION',
                message: errMsg,
              };
              rejectOnce(new SimulationBridgeError('WORKER_FAULTED', errMsg));
              return;
            }
            settled = true;
            if (this.rejectInFlightInit === rejectOnce) {
              this.rejectInFlightInit = null;
            }
            this._backend = msg.backend;
            resolve();
            return;
          }
          if (!settled && msg.type === 'CommandError' && msg.requestId === null) {
            this.handleWorkerMessage(msg);
            rejectOnce(new SimulationBridgeError('WORKER_FAULTED', msg.message));
            return;
          }
          this.handleWorkerMessage(msg);
        };

        const onErr = (ev: { readonly message?: string }): void => {
          if (this.initEpoch !== epoch || this.worker !== worker) {
            return;
          }
          const err = new SimulationBridgeError(
            'WORKER_FAULTED',
            ev.message ?? 'Simulation worker crashed.',
          );
          this._lastError = { code: err.code, message: err.message };
          rejectOnce(err);
          for (const pending of this.pendingRequests.values()) {
            pending.reject(err);
          }
          this.pendingRequests.clear();
        };

        this.messageListener = onMsg;
        this.errorListener = onErr;
        worker.addEventListener('message', onMsg);
        worker.addEventListener('error', onErr);
      });

      await readyPromise;

      if (this.initEpoch !== epoch || this.worker !== worker) {
        throw new SimulationBridgeError('WORKER_UNAVAILABLE', 'SimulationClient disposed.');
      }

      const arenaGen = this.nextArenaGen++;
      const { sab } = allocateArena({
        arenaGeneration: arenaGen,
        maxNodes: this.initialMaxNodes,
        ringCapacity: this.ringCapacity,
        initialTargetMilliHz: this.mockTargetMilliHz,
      });

      this.producer = new ArenaProducer(sab);
      this.reader = new ArenaReader(sab);

      await this.sendCommand({
        type: 'InitArena',
        requestId: this.allocateRequestId(),
        sab,
        arenaGeneration: arenaGen,
      });

      if (this.initEpoch !== epoch || this.worker !== worker) {
        throw new SimulationBridgeError('WORKER_UNAVAILABLE', 'SimulationClient disposed.');
      }
      this._mode = 'worker-sab';
    } catch (err) {
      if (this.initEpoch === epoch) {
        this.cleanupWorker();
        this.producer = null;
        this.reader = null;
        this._mode = 'uninitialized';
        this._backend = 'uninitialized';
        if (this._lastError === null) {
          this._lastError = {
            code: err instanceof SimulationBridgeError ? err.code : 'WORKER_FAULTED',
            message: err instanceof Error ? err.message : String(err),
          };
        }
      }
      throw err;
    }
  }

  private initDegradedMock(): void {
    this.mockEngine = new MockSimEngine();
    this.mockStatus = SIM_STATUS_PAUSED;
    this.mockTargetHz = 1;
    this.mockTargetMilliHz = 1000n;
    this.mockAchievedMilliHz = 0n;
    this.mockPublishSeq = 1;
    this.mockTickAccum = 0;
    this.mockWindowTicks = 0n;
    this._mode = 'degraded-mock';
    this._backend = 'degraded-mock';
  }

  private allocateRequestId(): number {
    const id = this.nextRequestId;
    this.nextRequestId = id >= 0xffff_ffff ? 1 : id + 1;
    return id;
  }

  private handleWorkerMessage(msg: WorkerToMainMessage): void {
    if (msg.type === 'CommandAck') {
      const pending = this.pendingRequests.get(msg.requestId);
      if (pending !== undefined) {
        this.pendingRequests.delete(msg.requestId);
        pending.resolve(msg);
      }
      return;
    }

    if (msg.type === 'CommandError') {
      this._lastError = {
        code: msg.code,
        message: msg.message,
        ...(msg.diagnostic !== undefined ? { diagnostic: msg.diagnostic } : {}),
      };
      if (msg.requestId !== null) {
        const pending = this.pendingRequests.get(msg.requestId);
        if (pending !== undefined) {
          this.pendingRequests.delete(msg.requestId);
          pending.reject(new SimulationBridgeError('COMMAND_FAILED', msg.message));
        }
      }
    }
  }

  private sendCommand(
    msg: MainToWorkerMessage,
  ): Promise<Extract<WorkerToMainMessage, { readonly type: 'CommandAck' }>> {
    if (this.worker === null) {
      return Promise.reject(
        new SimulationBridgeError('ARENA_UNINITIALIZED', 'Simulation worker not initialized.'),
      );
    }
    return new Promise((resolve, reject) => {
      this.pendingRequests.set(msg.requestId, { resolve, reject });
      this.worker?.postMessage(msg);
    });
  }

  private ensureInitialized(): void {
    if (this._mode === 'uninitialized') {
      throw new SimulationBridgeError(
        'ARENA_UNINITIALIZED',
        'SimulationClient.init() must complete before issuing commands.',
      );
    }
  }

  private getHeldButtonsSnapshot(): readonly ComponentId[] {
    return [...this.heldButtons];
  }

  async loadNetlist(netlist: FlattenedNetlist, mode: LoadNetlistMode | 'reset'): Promise<void> {
    this.ensureInitialized();
    const epoch = this.initEpoch;
    const normalizedMode: LoadNetlistMode = mode === 'reset' ? 'coldReset' : mode;
    const netlistJson = JSON.stringify(netlist);

    if (this._mode === 'degraded-mock' && this.mockEngine !== null) {
      const held = this.getHeldButtonsSnapshot();
      const res = this.mockEngine.loadNetlist(netlistJson, normalizedMode, held);
      if (!res.ok) {
        this._lastError = {
          code: res.code,
          message: res.message,
          ...(res.diagnostic !== undefined ? { diagnostic: res.diagnostic } : {}),
        };
        throw new SimulationBridgeError('COMMAND_FAILED', res.message);
      }
      this._lastError = null;
      this.mockPublishSeq = (this.mockPublishSeq + 1) >>> 0;
      return;
    }

    if (this.producer === null || this.reader === null) {
      throw new SimulationBridgeError('ARENA_UNINITIALIZED', 'SAB arena not initialized.');
    }

    const heldButtons = this.getHeldButtonsSnapshot();
    if (normalizedMode === 'coldReset') {
      this.producer.clearPendingPokes();
    } else {
      this.producer.flushPendingPokes();
    }
    const ringWriteIdxAtSend = this.producer.getWriteIdx();

    let nextArenaAttachment: ArenaAttachment | undefined;
    const currentMaxNodes = this.reader.getMaxNodes();
    if (netlist.nodeCount > currentMaxNodes) {
      let grownMaxNodes = currentMaxNodes;
      while (grownMaxNodes < netlist.nodeCount) {
        grownMaxNodes *= 2;
      }
      const nextGen = this.nextArenaGen++;
      const allocated = allocateArena({
        arenaGeneration: nextGen,
        maxNodes: grownMaxNodes,
        ringCapacity: this.ringCapacity,
        initialTargetMilliHz: this.readTelemetry().targetMilliHz,
      });
      nextArenaAttachment = {
        sab: allocated.sab,
        arenaGeneration: nextGen,
      };
      this.producer.switchTargetArena(allocated.sab);
    }

    try {
      await this.sendCommand({
        type: 'LoadNetlist',
        requestId: this.allocateRequestId(),
        netlistJson,
        mode: normalizedMode,
        ringWriteIdxAtSend,
        ...(nextArenaAttachment !== undefined ? { nextArena: nextArenaAttachment } : {}),
        ...(normalizedMode === 'coldReset' && heldButtons.length > 0 ? { heldButtons } : {}),
      });
      if (this.initEpoch === epoch) {
        this._lastError = null;
      }
    } finally {
      if (nextArenaAttachment !== undefined && this.initEpoch === epoch && this.reader !== null) {
        this.reader.switchArena(nextArenaAttachment.sab);
      }
    }
  }

  async setRunState(running: boolean): Promise<void> {
    this.ensureInitialized();
    const epoch = this.initEpoch;
    if (this._mode === 'degraded-mock') {
      this.mockStatus = running ? SIM_STATUS_RUNNING : SIM_STATUS_PAUSED;
      if (running) {
        this.mockLastLoopMs = performance.now();
        this.mockWindowStartMs = this.mockLastLoopMs;
        this.mockWindowTicks = 0n;
        this.mockTickAccum = 0;
        this.scheduleMockLoop();
      } else {
        this.stopMockLoop();
        this.mockAchievedMilliHz = 0n;
      }
      this._lastError = null;
      this.mockPublishSeq = (this.mockPublishSeq + 1) >>> 0;
      return;
    }

    if (!running) {
      this.producer?.flushPendingPokes();
    }
    await this.sendCommand({
      type: running ? 'Run' : 'Pause',
      requestId: this.allocateRequestId(),
    });
    if (this.initEpoch === epoch) {
      this._lastError = null;
    }
  }

  async stepTick(): Promise<void> {
    this.ensureInitialized();
    const epoch = this.initEpoch;
    if (this._mode === 'degraded-mock' && this.mockEngine !== null) {
      if (this.mockStatus === SIM_STATUS_RUNNING) {
        this.stopMockLoop();
        this.mockStatus = SIM_STATUS_PAUSED;
        this.mockAchievedMilliHz = 0n;
      }
      this.mockEngine.stepSingleTick();
      this._lastError = null;
      this.mockPublishSeq = (this.mockPublishSeq + 1) >>> 0;
      return;
    }

    this.producer?.flushPendingPokes();
    await this.sendCommand({
      type: 'StepTick',
      requestId: this.allocateRequestId(),
    });
    if (this.initEpoch === epoch) {
      this._lastError = null;
    }
  }

  async stepClockEdge(maxActiveTicksBudget?: number): Promise<StepClockEdgeResult> {
    this.ensureInitialized();
    const epoch = this.initEpoch;
    if (this._mode === 'degraded-mock' && this.mockEngine !== null) {
      if (this.mockStatus === SIM_STATUS_RUNNING) {
        this.stopMockLoop();
        this.mockStatus = SIM_STATUS_PAUSED;
        this.mockAchievedMilliHz = 0n;
      }
      const res = this.mockEngine.stepClockEdge(maxActiveTicksBudget);
      this._lastError = null;
      this.mockPublishSeq = (this.mockPublishSeq + 1) >>> 0;
      return {
        stepOutcome: normalizeClockEdgeOutcome(res.stepOutcome),
        ticksAdvanced: res.ticksAdvanced,
      };
    }

    this.producer?.flushPendingPokes();
    const ack = await this.sendCommand({
      type: 'StepClockEdge',
      requestId: this.allocateRequestId(),
      ...(maxActiveTicksBudget !== undefined ? { maxActiveTicksBudget } : {}),
    });
    if (this.initEpoch === epoch) {
      this._lastError = null;
    }
    return {
      stepOutcome: normalizeClockEdgeOutcome(ack.stepOutcome),
      ticksAdvanced: ack.ticksAdvanced ?? 0n,
    };
  }

  async reset(): Promise<void> {
    this.ensureInitialized();
    const epoch = this.initEpoch;
    const heldButtons = this.getHeldButtonsSnapshot();

    if (this._mode === 'degraded-mock' && this.mockEngine !== null) {
      if (this.mockStatus === SIM_STATUS_RUNNING) {
        this.stopMockLoop();
        this.mockStatus = SIM_STATUS_PAUSED;
        this.mockAchievedMilliHz = 0n;
      }
      this.mockEngine.reset(heldButtons);
      this.mockTickAccum = 0;
      this.mockWindowTicks = 0n;
      this._lastError = null;
      this.mockPublishSeq = (this.mockPublishSeq + 1) >>> 0;
      return;
    }

    if (this.producer === null) {
      throw new SimulationBridgeError('ARENA_UNINITIALIZED', 'SAB producer not initialized.');
    }
    this.producer.clearPendingPokes();
    const ringWriteIdxAtSend = this.producer.getWriteIdx();

    await this.sendCommand({
      type: 'Reset',
      requestId: this.allocateRequestId(),
      ringWriteIdxAtSend,
      ...(heldButtons.length > 0 ? { heldButtons } : {}),
    });
    if (this.initEpoch === epoch) {
      this._lastError = null;
    }
  }

  async setTargetHz(targetHz: number): Promise<void> {
    this.ensureInitialized();
    const epoch = this.initEpoch;
    const scaledMilliHz =
      Number.isFinite(targetHz) && targetHz > 0 ? Math.round(targetHz * 1000) : Number.NaN;
    if (!Number.isSafeInteger(scaledMilliHz)) {
      throw new SimulationBridgeError(
        'COMMAND_FAILED',
        `Invalid targetHz: ${String(targetHz)} (expected finite number > 0 within safe milliHz range).`,
      );
    }

    if (this._mode === 'degraded-mock') {
      this.mockTargetHz = targetHz;
      this.mockTargetMilliHz = BigInt(Math.max(1, scaledMilliHz));
      this._lastError = null;
      this.mockPublishSeq = (this.mockPublishSeq + 1) >>> 0;
      return;
    }

    await this.sendCommand({
      type: 'SetTargetHz',
      requestId: this.allocateRequestId(),
      targetHz,
    });
    if (this.initEpoch === epoch) {
      this._lastError = null;
    }
  }

  async setTargetMilliHz(milliHz: number): Promise<void> {
    const roundedMilliHz =
      Number.isFinite(milliHz) && milliHz > 0 ? Math.round(milliHz) : Number.NaN;
    if (!Number.isSafeInteger(roundedMilliHz)) {
      throw new SimulationBridgeError(
        'COMMAND_FAILED',
        `Invalid targetMilliHz: ${String(milliHz)} (expected finite number > 0 within safe milliHz range).`,
      );
    }
    await this.setTargetHz(milliHz / 1000);
  }

  pokeInput(componentId: ComponentId, kind: 'button' | 'switch', level: LogicLevel): void {
    this.ensureInitialized();
    const wireKind = kind === 'button' ? INPUT_KIND_BUTTON_SET : INPUT_KIND_SWITCH_SET;

    if (kind === 'button') {
      if (level === 1) {
        this.heldButtons.add(componentId);
      } else {
        this.heldButtons.delete(componentId);
      }
    }

    if (this._mode === 'degraded-mock' && this.mockEngine !== null) {
      this.mockEngine.applyInputPoke(componentId, wireKind, level);
      this.mockPublishSeq = (this.mockPublishSeq + 1) >>> 0;
      return;
    }

    this.producer?.enqueue(componentId, wireKind, level);
  }

  pokeByteInput(componentId: ComponentId, value: number): void {
    this.ensureInitialized();
    const validId = asComponentId(componentId);
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 255) {
      throw new RangeError(`Byte input value must be an integer in 0..255, got ${String(value)}.`);
    }
    const byte = value === 0 ? 0 : value;

    if (this._mode === 'degraded-mock' && this.mockEngine !== null) {
      this.mockEngine.applyInputPoke(validId, INPUT_KIND_BYTE_SET, byte);
      this.mockPublishSeq = (this.mockPublishSeq + 1) >>> 0;
      return;
    }

    this.producer?.enqueue(validId, INPUT_KIND_BYTE_SET, byte);
  }

  flushPendingPokes(): void {
    if (this._mode === 'worker-sab') {
      this.producer?.flushPendingPokes();
    }
  }

  getInputRingProgress(): {
    readonly producerArenaGeneration: number;
    readonly readerArenaGeneration: number;
    readonly producerWriteIdx: number;
    readonly consumerReadIdx: number;
    readonly pendingPokeCount: number;
  } | null {
    if (this._mode !== 'worker-sab' || this.producer === null || this.reader === null) {
      return null;
    }
    const stats = this.reader.getRingStats();
    return {
      producerArenaGeneration: this.producer.getArenaGeneration(),
      readerArenaGeneration: this.reader.getArenaGeneration(),
      producerWriteIdx: this.producer.getWriteIdx(),
      consumerReadIdx: stats.readIdx,
      pendingPokeCount: this.producer.getPendingPokeCount(),
    };
  }

  readTelemetry(): TelemetrySnapshot {
    if (this._mode === 'degraded-mock' && this.mockEngine !== null) {
      return {
        tick: this.mockEngine.getCurrentTick(),
        achievedMilliHz: this.mockAchievedMilliHz,
        targetMilliHz: this.mockTargetMilliHz,
        simStatus: this.mockStatus,
        activeNodeCount: this.mockEngine.getNodeCount(),
        appliedNetlistGen: this.mockEngine.getNetlistGeneration(),
        framePublishSeq: this.mockPublishSeq,
        lastFaultCode: getFaultCodeFromError(this._lastError),
        activeVramCount: 0,
      };
    }

    if (this.reader === null) {
      return {
        tick: 0n,
        achievedMilliHz: 0n,
        targetMilliHz: 1000n,
        simStatus: SIM_STATUS_UNINITIALIZED,
        activeNodeCount: 0,
        appliedNetlistGen: 0,
        framePublishSeq: 0,
        lastFaultCode: 0,
        activeVramCount: 0,
      };
    }

    return this.reader.readTelemetry();
  }

  readNodeState(nodeId: NodeId): LogicLevel {
    if (this._mode === 'degraded-mock' && this.mockEngine !== null) {
      return this.mockEngine.getNodeState(nodeId);
    }
    if (this.reader === null) {
      return 0;
    }
    return this.reader.readNodeState(nodeId);
  }

  readNodeStatesSnapshot(out: Uint8Array): number {
    if (this._mode === 'degraded-mock' && this.mockEngine !== null) {
      const count = Math.min(this.mockEngine.getNodeCount(), out.length);
      if (this.mockSnapshotBuf.length < count) {
        this.mockSnapshotBuf = new Uint8Array(count);
      }
      this.mockEngine.copyNodeStatesTo(this.mockSnapshotBuf);
      if (count > 0) {
        out.set(this.mockSnapshotBuf.subarray(0, count), 0);
      }
      if (count < out.length) {
        out.fill(0, count);
      }
      return count;
    }
    if (this.reader === null) {
      out.fill(0);
      return 0;
    }
    return this.reader.readNodeStatesSnapshot(out);
  }

  private scheduleMockLoop(): void {
    if (this.mockLoopTimer !== null || this.mockStatus !== SIM_STATUS_RUNNING) {
      return;
    }
    this.mockLoopTimer = setTimeout(() => {
      this.mockLoopTimer = null;
      if (this.mockStatus !== SIM_STATUS_RUNNING || this.mockEngine === null) {
        return;
      }
      const nowMs = performance.now();
      const dtSeconds = Math.min(0.05, Math.max(0, (nowMs - this.mockLastLoopMs) / 1000));
      this.mockLastLoopMs = nowMs;

      this.mockTickAccum += dtSeconds * this.mockTargetHz;
      const batch = Math.floor(this.mockTickAccum);
      if (batch > 0) {
        this.mockTickAccum -= batch;
        this.mockEngine.advanceTicks(BigInt(batch));
        this.mockWindowTicks += BigInt(batch);
      }

      const elapsed = nowMs - this.mockWindowStartMs;
      if (elapsed >= 250) {
        this.mockAchievedMilliHz = BigInt(
          Math.max(0, Math.round((Number(this.mockWindowTicks) * 1_000_000) / elapsed)),
        );
        this.mockWindowStartMs = nowMs;
        this.mockWindowTicks = 0n;
      }

      this.mockPublishSeq = (this.mockPublishSeq + 1) >>> 0;
      this.scheduleMockLoop();
    }, 16);
  }

  private stopMockLoop(): void {
    if (this.mockLoopTimer !== null) {
      clearTimeout(this.mockLoopTimer);
      this.mockLoopTimer = null;
    }
  }

  private cleanupWorker(): void {
    if (this.worker !== null) {
      if (this.messageListener !== null) {
        this.worker.removeEventListener?.('message', this.messageListener);
      }
      if (this.errorListener !== null) {
        this.worker.removeEventListener?.('error', this.errorListener);
      }
      this.worker.terminate();
      this.worker = null;
    }
    this.messageListener = null;
    this.errorListener = null;
    for (const pending of this.pendingRequests.values()) {
      pending.reject(new SimulationBridgeError('WORKER_UNAVAILABLE', 'SimulationClient disposed.'));
    }
    this.pendingRequests.clear();
  }

  dispose(): void {
    this.initEpoch += 1;
    this.initPromise = null;
    if (this.rejectInFlightInit !== null) {
      const rejectInit = this.rejectInFlightInit;
      this.rejectInFlightInit = null;
      rejectInit(new SimulationBridgeError('WORKER_UNAVAILABLE', 'SimulationClient disposed.'));
    }
    this.stopMockLoop();
    this.cleanupWorker();
    this.producer = null;
    this.reader = null;
    this.mockEngine = null;
    this._isolationError = null;
    this._lastError = null;
    this.heldButtons.clear();
    this.mockStatus = SIM_STATUS_UNINITIALIZED;
    this.mockTargetHz = 1;
    this.mockTargetMilliHz = 1000n;
    this.mockAchievedMilliHz = 0n;
    this.mockPublishSeq = 0;
    this.mockLastLoopMs = 0;
    this.mockTickAccum = 0;
    this.mockWindowStartMs = 0;
    this.mockWindowTicks = 0n;
    this._mode = 'uninitialized';
    this._backend = 'uninitialized';
  }
}
