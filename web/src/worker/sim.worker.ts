import {
  ArenaConsumer,
  type ArenaLayout,
  I32_SIM_STATUS,
  U32_ACTIVE_NODE_COUNT,
  U32_ACTIVE_VRAM_COUNT,
  U32_APPLIED_NETLIST_GEN,
  U32_FRAME_PUBLISH_SEQ,
  U32_LAST_FAULT_CODE,
  U64_ACHIEVED_MILLIHZ,
  U64_CURRENT_TICK,
  U64_TARGET_MILLIHZ,
  validateArenaHeader,
} from './arena';
import { MockSimEngine, parseAndValidateNetlist } from './mockSimEngine';
import {
  IPC_PROTOCOL_VERSION,
  type MainToWorkerMessage,
  SIM_STATUS_PAUSED,
  SIM_STATUS_RUNNING,
  type SimStatus,
  type WorkerErrorCode,
  type WorkerToMainMessage,
  workerErrorCodeToFaultCode,
} from './protocol';

export interface WorkerMessagePort {
  addEventListener(
    type: 'message',
    listener: (ev: { readonly data: MainToWorkerMessage }) => void,
  ): void;
  removeEventListener?(
    type: 'message',
    listener: (ev: { readonly data: MainToWorkerMessage }) => void,
  ): void;
  postMessage(message: WorkerToMainMessage): void;
}

export interface WorkerRuntime {
  dispose(): void;
}

export function createWorkerRuntime(port: WorkerMessagePort): WorkerRuntime {
  const engine = new MockSimEngine();

  let activeSab: SharedArrayBuffer | null = null;
  let activeLayout: ArenaLayout | null = null;
  let consumer: ArenaConsumer | null = null;
  let u32: Uint32Array | null = null;
  let i32: Int32Array | null = null;
  let u64: BigUint64Array | null = null;
  let sabNodeStates: Uint8Array | null = null;

  let simStatus: SimStatus = SIM_STATUS_PAUSED;
  let targetHz = 1;
  let targetMilliHz = 1000n;
  let achievedMilliHz = 0n;
  let lastFaultCode = 0;

  let framePublishSeq = 0;
  let tickAccumulator = 0;
  let lastLoopTimeMs = performance.now();
  let windowStartMs = performance.now();
  let windowTicks = 0n;
  let loopTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const getArenaGeneration = (): number => activeLayout?.arenaGeneration ?? 0;

  const bindArena = (sab: SharedArrayBuffer): ArenaLayout => {
    const layout = validateArenaHeader(sab);
    activeSab = sab;
    activeLayout = layout;
    if (consumer === null) {
      consumer = new ArenaConsumer(sab);
    } else {
      consumer.switchArena(sab);
    }
    u32 = new Uint32Array(sab);
    i32 = new Int32Array(sab);
    u64 = new BigUint64Array(sab);
    sabNodeStates = new Uint8Array(sab, layout.nodeStatesOffset, layout.maxNodes);
    framePublishSeq = Atomics.load(u32, U32_FRAME_PUBLISH_SEQ);
    return layout;
  };

  const publishSnapshot = (): void => {
    if (
      activeSab === null ||
      activeLayout === null ||
      u32 === null ||
      i32 === null ||
      u64 === null ||
      sabNodeStates === null
    ) {
      return;
    }

    const activeNodes = Math.min(engine.getNodeCount(), activeLayout.maxNodes);
    engine.copyNodeStatesTo(sabNodeStates);

    Atomics.store(u64, U64_CURRENT_TICK, engine.getCurrentTick());
    Atomics.store(u64, U64_ACHIEVED_MILLIHZ, achievedMilliHz);
    Atomics.store(u64, U64_TARGET_MILLIHZ, targetMilliHz);
    Atomics.store(i32, I32_SIM_STATUS, simStatus);
    Atomics.store(u32, U32_ACTIVE_NODE_COUNT, activeNodes);
    Atomics.store(u32, U32_APPLIED_NETLIST_GEN, engine.getNetlistGeneration());
    Atomics.store(u32, U32_LAST_FAULT_CODE, lastFaultCode);
    Atomics.store(u32, U32_ACTIVE_VRAM_COUNT, 0);

    framePublishSeq = (framePublishSeq + 1) >>> 0;
    Atomics.store(u32, U32_FRAME_PUBLISH_SEQ, framePublishSeq);
  };

  const drainAndApplyPokes = (limitWriteIdx?: number): number => {
    if (consumer === null) {
      return 0;
    }
    const arenaGen = getArenaGeneration();
    const events = consumer.drainUpTo(limitWriteIdx);
    for (const ev of events) {
      engine.applyInputPoke(ev.componentId, ev.kind, ev.level, ev.ringIdx, arenaGen);
    }
    return events.length;
  };

  const sendAck = (
    requestId: number,
    command: MainToWorkerMessage['type'],
    extra?: {
      readonly ticksAdvanced?: bigint;
      readonly stepOutcome?:
        | 'tick_advanced'
        | 'clock_edge_reached'
        | 'no_clocks'
        | 'budget_exhausted';
    },
  ): void => {
    const base = {
      type: 'CommandAck' as const,
      requestId,
      command,
      tick: engine.getCurrentTick(),
      arenaGeneration: getArenaGeneration(),
      netlistGeneration: engine.getNetlistGeneration(),
    };
    const msg: WorkerToMainMessage = {
      ...base,
      ...(extra?.ticksAdvanced !== undefined ? { ticksAdvanced: extra.ticksAdvanced } : {}),
      ...(extra?.stepOutcome !== undefined ? { stepOutcome: extra.stepOutcome } : {}),
    };
    port.postMessage(msg);
  };

  const sendError = (
    requestId: number | null,
    code: WorkerErrorCode,
    message: string,
    diagnostic?: Extract<WorkerToMainMessage, { readonly type: 'CommandError' }>['diagnostic'],
  ): void => {
    lastFaultCode = workerErrorCodeToFaultCode(code);
    publishSnapshot();
    const msg: WorkerToMainMessage = {
      type: 'CommandError',
      requestId,
      code,
      message,
      arenaGeneration: getArenaGeneration(),
      ...(diagnostic !== undefined ? { diagnostic } : {}),
    };
    port.postMessage(msg);
  };

  const pauseImplicitly = (): void => {
    if (simStatus === SIM_STATUS_RUNNING) {
      simStatus = SIM_STATUS_PAUSED;
      achievedMilliHz = 0n;
      tickAccumulator = 0;
      windowTicks = 0n;
    }
  };

  const runTickSlice = (): void => {
    if (disposed || activeSab === null) {
      return;
    }

    if (simStatus === SIM_STATUS_PAUSED) {
      const drained = drainAndApplyPokes();
      if (drained > 0) {
        publishSnapshot();
      }
      return;
    }

    if (simStatus !== SIM_STATUS_RUNNING) {
      return;
    }

    const nowMs = performance.now();
    const dtSeconds = Math.min(0.05, Math.max(0, (nowMs - lastLoopTimeMs) / 1000));
    lastLoopTimeMs = nowMs;

    drainAndApplyPokes();

    tickAccumulator += dtSeconds * targetHz;
    const batchTicks = Math.floor(tickAccumulator);
    if (batchTicks > 0) {
      tickAccumulator -= batchTicks;
      const sliceStartMs = performance.now();
      let remaining = BigInt(batchTicks);
      const maxSubBatch = 4096n;

      while (remaining > 0n) {
        const sub = remaining < maxSubBatch ? remaining : maxSubBatch;
        engine.advanceTicks(sub);
        remaining -= sub;
        windowTicks += sub;
        if (performance.now() - sliceStartMs >= 8) {
          break;
        }
      }
    }

    const elapsedWindowMs = nowMs - windowStartMs;
    if (elapsedWindowMs >= 250) {
      const computed = Math.round((Number(windowTicks) * 1_000_000) / elapsedWindowMs);
      achievedMilliHz = BigInt(Math.max(0, computed));
      windowStartMs = nowMs;
      windowTicks = 0n;
    }

    publishSnapshot();
  };

  const scheduleLoop = (): void => {
    if (disposed) {
      return;
    }
    loopTimer = setTimeout(() => {
      loopTimer = null;
      runTickSlice();
      scheduleLoop();
    }, 16);
  };

  const handleMessage = (ev: { readonly data: MainToWorkerMessage }): void => {
    if (disposed) {
      return;
    }
    const msg = ev.data;

    try {
      switch (msg.type) {
        case 'InitArena': {
          if (activeSab !== null && msg.prevRingWriteIdxAtSend !== undefined) {
            drainAndApplyPokes(msg.prevRingWriteIdxAtSend);
          }
          try {
            bindArena(msg.sab);
          } catch (err) {
            sendError(
              msg.requestId,
              'INVALID_ARENA_HEADER',
              err instanceof Error ? err.message : 'Invalid arena header.',
            );
            return;
          }
          lastFaultCode = 0;
          drainAndApplyPokes();
          publishSnapshot();
          if (loopTimer === null) {
            scheduleLoop();
          }
          sendAck(msg.requestId, 'InitArena');
          return;
        }

        case 'LoadNetlist': {
          const prevArenaGen = getArenaGeneration();
          if (activeSab !== null) {
            drainAndApplyPokes(msg.ringWriteIdxAtSend);
          }

          if (msg.nextArena !== undefined) {
            try {
              bindArena(msg.nextArena.sab);
            } catch (err) {
              sendError(
                msg.requestId,
                'INVALID_ARENA_HEADER',
                err instanceof Error ? err.message : 'Invalid nextArena header.',
              );
              return;
            }
          }

          if (activeLayout === null) {
            sendError(msg.requestId, 'INVALID_ARENA_HEADER', 'Arena not initialized.');
            return;
          }

          const preCheck = parseAndValidateNetlist(msg.netlistJson);
          if (!preCheck.ok) {
            sendError(msg.requestId, preCheck.code, preCheck.message, preCheck.diagnostic);
            return;
          }
          if (preCheck.netlist.nodeCount > activeLayout.maxNodes) {
            sendError(
              msg.requestId,
              'ARENA_CAPACITY_EXCEEDED',
              `Netlist nodeCount (${preCheck.netlist.nodeCount}) exceeds arena maxNodes (${activeLayout.maxNodes}).`,
            );
            return;
          }

          const loadRes = engine.loadNetlist(
            msg.netlistJson,
            msg.mode,
            msg.heldButtons ?? [],
            msg.ringWriteIdxAtSend,
            prevArenaGen,
          );
          if (!loadRes.ok) {
            sendError(msg.requestId, loadRes.code, loadRes.message, loadRes.diagnostic);
            return;
          }

          lastFaultCode = 0;
          drainAndApplyPokes();
          publishSnapshot();
          sendAck(msg.requestId, 'LoadNetlist');
          return;
        }

        case 'Run': {
          simStatus = SIM_STATUS_RUNNING;
          lastLoopTimeMs = performance.now();
          windowStartMs = lastLoopTimeMs;
          windowTicks = 0n;
          tickAccumulator = 0;
          lastFaultCode = 0;
          publishSnapshot();
          sendAck(msg.requestId, 'Run');
          return;
        }

        case 'Pause': {
          pauseImplicitly();
          drainAndApplyPokes();
          lastFaultCode = 0;
          publishSnapshot();
          sendAck(msg.requestId, 'Pause');
          return;
        }

        case 'StepTick': {
          pauseImplicitly();
          drainAndApplyPokes();
          engine.stepSingleTick();
          lastFaultCode = 0;
          publishSnapshot();
          sendAck(msg.requestId, 'StepTick', {
            stepOutcome: 'tick_advanced',
            ticksAdvanced: 1n,
          });
          return;
        }

        case 'StepClockEdge': {
          pauseImplicitly();
          drainAndApplyPokes();
          const res = engine.stepClockEdge(msg.maxActiveTicksBudget);
          lastFaultCode = 0;
          publishSnapshot();
          sendAck(msg.requestId, 'StepClockEdge', {
            stepOutcome: res.stepOutcome,
            ticksAdvanced: res.ticksAdvanced,
          });
          return;
        }

        case 'Reset': {
          pauseImplicitly();
          const activeGen = getArenaGeneration();
          if (activeSab !== null) {
            drainAndApplyPokes(msg.ringWriteIdxAtSend);
          }
          engine.reset(msg.heldButtons ?? [], msg.ringWriteIdxAtSend, activeGen);
          drainAndApplyPokes();
          tickAccumulator = 0;
          windowTicks = 0n;
          lastFaultCode = 0;
          publishSnapshot();
          sendAck(msg.requestId, 'Reset');
          return;
        }

        case 'SetTargetHz': {
          const scaledMilliHz =
            Number.isFinite(msg.targetHz) && msg.targetHz > 0
              ? Math.round(msg.targetHz * 1000)
              : Number.NaN;
          if (!Number.isSafeInteger(scaledMilliHz)) {
            sendError(
              msg.requestId,
              'INVALID_COMMAND_ARGS',
              `Invalid targetHz: ${String(msg.targetHz)} (expected finite number > 0 within safe milliHz range).`,
            );
            return;
          }
          targetHz = msg.targetHz;
          targetMilliHz = BigInt(Math.max(1, scaledMilliHz));
          lastFaultCode = 0;
          publishSnapshot();
          sendAck(msg.requestId, 'SetTargetHz');
          return;
        }
      }
    } catch (err) {
      sendError(
        msg.requestId,
        'ENGINE_INTERNAL_FAULT',
        err instanceof Error ? err.message : 'Unexpected worker fault.',
      );
    }
  };

  port.addEventListener('message', handleMessage);
  port.postMessage({
    type: 'WorkerReady',
    protocolVersion: IPC_PROTOCOL_VERSION,
    backend: 'mock-ts',
  });

  return {
    dispose(): void {
      disposed = true;
      if (loopTimer !== null) {
        clearTimeout(loopTimer);
        loopTimer = null;
      }
      port.removeEventListener?.('message', handleMessage);
    },
  };
}

const g = globalThis as {
  postMessage?: unknown;
  addEventListener?: unknown;
  document?: unknown;
  process?: unknown;
};
if (
  typeof g.postMessage === 'function' &&
  typeof g.addEventListener === 'function' &&
  g.document === undefined &&
  g.process === undefined
) {
  createWorkerRuntime(globalThis as unknown as WorkerMessagePort);
}
