import { type ComponentId, type LogicLevel, MAX_SAFE_COMPONENT_ID } from '../core';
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
  VRAM_DIR_ENTRY_BYTES,
  VRAM_DIR_U16_HEIGHT_OFFSET,
  VRAM_DIR_U16_PIXEL_FORMAT_OFFSET,
  VRAM_DIR_U16_STRIDE_BYTES_OFFSET,
  VRAM_DIR_U16_WIDTH_OFFSET,
  VRAM_DIR_U32_BYTE_LENGTH_OFFSET,
  VRAM_DIR_U32_BYTE_OFFSET_OFFSET,
  VRAM_DIR_U32_DIRTY_GENERATION_OFFSET,
  VRAM_DIR_U32_RESERVED_OFFSET,
  VRAM_DIR_U64_COMPONENT_ID_OFFSET,
  alignUp64,
  validateArenaHeader,
} from './arena';
import {
  INPUT_KIND_BUTTON_SET,
  IPC_PROTOCOL_VERSION,
  type MainToWorkerMessage,
  SIM_STATUS_PAUSED,
  SIM_STATUS_RUNNING,
  type SimStatus,
  type WorkerErrorCode,
  type WorkerToMainMessage,
  workerErrorCodeToFaultCode,
} from './protocol';
import { type SimBackend, type VramRegionMetadata, createDefaultSimBackend } from './wasmEngine';

export interface WorkerMessagePort {
  addEventListener(
    type: 'message',
    listener: (ev: { readonly data: MainToWorkerMessage }) => void,
  ): void;
  removeEventListener?(
    type: 'message',
    listener: (ev: { readonly data: MainToWorkerMessage }) => void,
  ): void;
  postMessage(message: WorkerToMainMessage, transfer?: Transferable[]): void;
}

export interface CreateWorkerRuntimeOptions {
  readonly backendFactory?: () => SimBackend | Promise<SimBackend>;
}

export interface WorkerRuntime {
  dispose(): void;
}

interface PhysicalButtonEntry {
  readonly level: LogicLevel;
  readonly ringIdx: number;
  readonly arenaGen: number;
}

function isPromiseLike(val: SimBackend | Promise<SimBackend>): val is Promise<SimBackend> {
  return (
    typeof val === 'object' &&
    val !== null &&
    'then' in val &&
    typeof (val as { readonly then?: unknown }).then === 'function'
  );
}

function estimateVramRequirementsFromJson(
  netlistJson: string,
): { readonly entries: number; readonly bytes: number } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(netlistJson);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const components = (parsed as { readonly components?: unknown }).components;
  if (!Array.isArray(components)) {
    return null;
  }
  let entries = 0;
  let poolCursor = 0;
  for (const rawComp of components) {
    if (typeof rawComp !== 'object' || rawComp === null || Array.isArray(rawComp)) {
      continue;
    }
    const typeId = (rawComp as { readonly typeId?: unknown }).typeId;
    if (typeId === 'io_ascii_display') {
      entries += 1;
      poolCursor = alignUp64(poolCursor) + 25;
    } else if (typeId === 'io_dot_matrix_16') {
      entries += 1;
      poolCursor = alignUp64(poolCursor) + 256;
    }
  }
  return { entries, bytes: poolCursor };
}

export function createWorkerRuntime(
  port: WorkerMessagePort,
  options?: CreateWorkerRuntimeOptions,
): WorkerRuntime {
  let backend: SimBackend | null = null;
  let initFailed = false;
  let pendingMessages: MainToWorkerMessage[] = [];

  const physicalButtonState = new Map<ComponentId, PhysicalButtonEntry>();

  let activeSab: SharedArrayBuffer | null = null;
  let activeLayout: ArenaLayout | null = null;
  let consumer: ArenaConsumer | null = null;
  let u16: Uint16Array | null = null;
  let u32: Uint32Array | null = null;
  let i32: Int32Array | null = null;
  let u64: BigUint64Array | null = null;
  let sabNodeStates: Uint8Array | null = null;
  let sabVramSlices: readonly Uint8Array[] = [];
  let vramDirtyGenWords: readonly number[] = [];
  let vramSlotComponentIds: readonly ComponentId[] = [];
  const vramDirtyGensByComponentId = new Map<ComponentId, number>();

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

  const resolveHeldButtons = (
    heldButtons: readonly ComponentId[] | undefined,
    ringWriteIdxAtSend: number,
    fenceArenaGen: number,
  ): readonly ComponentId[] => {
    if (heldButtons === undefined || heldButtons.length === 0) {
      return [];
    }
    const resolved: ComponentId[] = [];
    for (const id of heldButtons) {
      const entry = physicalButtonState.get(id);
      if (
        entry !== undefined &&
        entry.arenaGen === fenceArenaGen &&
        ((entry.ringIdx - ringWriteIdxAtSend) | 0) >= 0
      ) {
        if (entry.level === 1) {
          resolved.push(id);
        }
      } else {
        resolved.push(id);
      }
    }
    return resolved;
  };

  const bindArena = (sab: SharedArrayBuffer): ArenaLayout => {
    const layout = validateArenaHeader(sab);
    activeSab = sab;
    activeLayout = layout;
    if (consumer === null) {
      consumer = new ArenaConsumer(sab);
    } else {
      consumer.switchArena(sab);
    }
    u16 = new Uint16Array(sab);
    u32 = new Uint32Array(sab);
    i32 = new Int32Array(sab);
    u64 = new BigUint64Array(sab);
    sabNodeStates = new Uint8Array(sab, layout.nodeStatesOffset, layout.maxNodes);
    sabVramSlices = [];
    vramDirtyGenWords = [];
    vramSlotComponentIds = [];
    framePublishSeq = Atomics.load(u32, U32_FRAME_PUBLISH_SEQ);
    return layout;
  };

  const writeVramDirectoryToActiveSab = (
    descriptors: readonly VramRegionMetadata[],
    preserveDirtyGens = false,
  ): void => {
    if (
      activeSab === null ||
      activeLayout === null ||
      u16 === null ||
      u32 === null ||
      u64 === null
    ) {
      return;
    }

    if (!preserveDirtyGens) {
      vramDirtyGensByComponentId.clear();
    }

    const slices: Uint8Array[] = [];
    const genWords: number[] = [];
    const slotCompIds: ComponentId[] = [];
    const activeCompIds = new Set<ComponentId>();
    let poolCursor = activeLayout.vramPoolOffset;
    const poolEnd = activeLayout.vramPoolOffset + activeLayout.vramPoolByteLength;
    const limit = Math.min(descriptors.length, activeLayout.vramDirMaxEntries);

    for (let slot = 0; slot < limit; slot++) {
      const desc = descriptors[slot];
      if (desc === undefined) {
        break;
      }
      const byteOffset = alignUp64(poolCursor);
      if (byteOffset + desc.byteLength > poolEnd) {
        break;
      }
      poolCursor = byteOffset + desc.byteLength;

      const entryBase = activeLayout.vramDirOffset + slot * VRAM_DIR_ENTRY_BYTES;
      const u64Base = entryBase >>> 3;
      const u32Base = entryBase >>> 2;
      const u16Base = entryBase >>> 1;

      Atomics.store(u64, u64Base + VRAM_DIR_U64_COMPONENT_ID_OFFSET, BigInt(desc.componentId));
      u32[u32Base + VRAM_DIR_U32_BYTE_OFFSET_OFFSET] = byteOffset;
      u32[u32Base + VRAM_DIR_U32_BYTE_LENGTH_OFFSET] = desc.byteLength;
      u16[u16Base + VRAM_DIR_U16_WIDTH_OFFSET] = desc.width;
      u16[u16Base + VRAM_DIR_U16_HEIGHT_OFFSET] = desc.height;
      u16[u16Base + VRAM_DIR_U16_PIXEL_FORMAT_OFFSET] = desc.pixelFormat;
      u16[u16Base + VRAM_DIR_U16_STRIDE_BYTES_OFFSET] = desc.strideBytes;
      const dirtyGenWord = u32Base + VRAM_DIR_U32_DIRTY_GENERATION_OFFSET;
      const initialGen = preserveDirtyGens
        ? (vramDirtyGensByComponentId.get(desc.componentId) ?? 0)
        : 0;
      Atomics.store(u32, dirtyGenWord, initialGen);
      u32[u32Base + VRAM_DIR_U32_RESERVED_OFFSET] = 0;

      activeCompIds.add(desc.componentId);
      slices.push(new Uint8Array(activeSab, byteOffset, desc.byteLength));
      genWords.push(dirtyGenWord);
      slotCompIds.push(desc.componentId);
    }

    if (preserveDirtyGens) {
      for (const existingId of vramDirtyGensByComponentId.keys()) {
        if (!activeCompIds.has(existingId)) {
          vramDirtyGensByComponentId.delete(existingId);
        }
      }
    }

    for (let slot = slices.length; slot < activeLayout.vramDirMaxEntries; slot++) {
      const entryBase = activeLayout.vramDirOffset + slot * VRAM_DIR_ENTRY_BYTES;
      const u64Base = entryBase >>> 3;
      const u32Base = entryBase >>> 2;
      Atomics.store(u64, u64Base + VRAM_DIR_U64_COMPONENT_ID_OFFSET, 0n);
      u32[u32Base + 2] = 0;
      u32[u32Base + 3] = 0;
      u32[u32Base + 4] = 0;
      u32[u32Base + 5] = 0;
      Atomics.store(u32, u32Base + VRAM_DIR_U32_DIRTY_GENERATION_OFFSET, 0);
      u32[u32Base + VRAM_DIR_U32_RESERVED_OFFSET] = 0;
    }

    sabVramSlices = slices;
    vramDirtyGenWords = genWords;
    vramSlotComponentIds = slotCompIds;
  };

  const bumpDirtyGen = (slot: number): void => {
    if (u32 === null) {
      return;
    }
    const word = vramDirtyGenWords[slot];
    if (word !== undefined) {
      const nextGen = (Atomics.load(u32, word) + 1) >>> 0;
      Atomics.store(u32, word, nextGen);
      const compId = vramSlotComponentIds[slot];
      if (compId !== undefined) {
        vramDirtyGensByComponentId.set(compId, nextGen);
      }
    }
  };

  const publishSnapshot = (forceAllVram = false): void => {
    if (
      backend === null ||
      activeSab === null ||
      activeLayout === null ||
      u32 === null ||
      i32 === null ||
      u64 === null ||
      sabNodeStates === null
    ) {
      return;
    }

    const activeNodes = Math.min(backend.getNodeCount(), activeLayout.maxNodes);
    backend.copyNodeStatesTo(sabNodeStates);
    const activeVramCount = forceAllVram
      ? backend.copyAllVramTo(sabVramSlices, bumpDirtyGen)
      : backend.copyDirtyVramTo(sabVramSlices, bumpDirtyGen);

    Atomics.store(u64, U64_CURRENT_TICK, backend.getCurrentTick());
    Atomics.store(u64, U64_ACHIEVED_MILLIHZ, achievedMilliHz);
    Atomics.store(u64, U64_TARGET_MILLIHZ, targetMilliHz);
    Atomics.store(i32, I32_SIM_STATUS, simStatus);
    Atomics.store(u32, U32_ACTIVE_NODE_COUNT, activeNodes);
    Atomics.store(u32, U32_APPLIED_NETLIST_GEN, backend.getNetlistGeneration());
    Atomics.store(u32, U32_LAST_FAULT_CODE, lastFaultCode);
    Atomics.store(u32, U32_ACTIVE_VRAM_COUNT, activeVramCount);

    framePublishSeq = (framePublishSeq + 1) >>> 0;
    Atomics.store(u32, U32_FRAME_PUBLISH_SEQ, framePublishSeq);
  };

  const drainAndApplyPokes = (limitWriteIdx?: number): number => {
    if (consumer === null || backend === null) {
      return 0;
    }
    const arenaGen = getArenaGeneration();
    const events = consumer.drainUpTo(limitWriteIdx);
    for (const ev of events) {
      if (ev.kind === INPUT_KIND_BUTTON_SET && (ev.value === 0 || ev.value === 1)) {
        physicalButtonState.set(ev.componentId, {
          level: ev.value as LogicLevel,
          ringIdx: ev.ringIdx,
          arenaGen,
        });
      }
      backend.applyInputPoke(ev.componentId, ev.kind, ev.value);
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
      tick: backend?.getCurrentTick() ?? 0n,
      arenaGeneration: getArenaGeneration(),
      netlistGeneration: backend?.getNetlistGeneration() ?? 0,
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
    forceAllVram = false,
  ): void => {
    lastFaultCode = workerErrorCodeToFaultCode(code);
    publishSnapshot(forceAllVram);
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
    if (disposed || activeSab === null || backend === null) {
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
      const maxSubBatch = 65536n;

      while (remaining > 0n) {
        const sub = remaining < maxSubBatch ? remaining : maxSubBatch;
        backend.advanceTicks(sub);
        remaining -= sub;
        windowTicks += sub;
        if (performance.now() - sliceStartMs >= 8) {
          break;
        }
      }
    }

    const endMs = performance.now();
    const elapsedWindowMs = endMs - windowStartMs;
    if (elapsedWindowMs >= 250) {
      const computed = Math.round((Number(windowTicks) * 1_000_000) / elapsedWindowMs);
      achievedMilliHz = BigInt(Math.max(0, computed));
      windowStartMs = endMs;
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
    if (disposed || backend === null) {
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
          writeVramDirectoryToActiveSab(backend.getVramDescriptors(), true);
          lastFaultCode = 0;
          drainAndApplyPokes();
          publishSnapshot(true);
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

          const vramReq = estimateVramRequirementsFromJson(msg.netlistJson);
          if (
            vramReq !== null &&
            (vramReq.entries > activeLayout.vramDirMaxEntries ||
              vramReq.bytes > activeLayout.vramPoolByteLength)
          ) {
            if (msg.nextArena !== undefined) {
              writeVramDirectoryToActiveSab(backend.getVramDescriptors(), true);
            }
            sendError(
              msg.requestId,
              'ARENA_CAPACITY_EXCEEDED',
              `Netlist VRAM requirement (${vramReq.entries} entries, ${vramReq.bytes} bytes) exceeds arena capacity (${activeLayout.vramDirMaxEntries} entries, ${activeLayout.vramPoolByteLength} bytes).`,
              undefined,
              msg.nextArena !== undefined,
            );
            return;
          }

          const resolvedHeldButtons =
            msg.mode === 'coldReset'
              ? resolveHeldButtons(msg.heldButtons, msg.ringWriteIdxAtSend, prevArenaGen)
              : [];

          const loadRes = backend.loadNetlist(
            msg.netlistJson,
            msg.mode,
            resolvedHeldButtons,
            activeLayout.maxNodes,
          );
          if (!loadRes.ok) {
            if (msg.nextArena !== undefined) {
              writeVramDirectoryToActiveSab(backend.getVramDescriptors(), true);
            }
            sendError(
              msg.requestId,
              loadRes.code,
              loadRes.message,
              loadRes.diagnostic,
              msg.nextArena !== undefined,
            );
            return;
          }

          writeVramDirectoryToActiveSab(backend.getVramDescriptors(), msg.mode === 'preserveState');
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
          backend.stepSingleTick();
          lastFaultCode = 0;
          publishSnapshot();
          sendAck(msg.requestId, 'StepTick', {
            stepOutcome: 'tick_advanced',
            ticksAdvanced: 1n,
          });
          return;
        }

        case 'StepClockEdge': {
          const budgetNum = msg.maxActiveTicksBudget ?? 1_000_000;
          if (!Number.isSafeInteger(budgetNum) || budgetNum < 0) {
            sendError(
              msg.requestId,
              'INVALID_COMMAND_ARGS',
              `Invalid maxActiveTicksBudget: ${String(msg.maxActiveTicksBudget)} (expected non-negative safe integer).`,
            );
            return;
          }
          pauseImplicitly();
          drainAndApplyPokes();
          const res = backend.stepClockEdge(BigInt(budgetNum));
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
          const resolvedHeldButtons = resolveHeldButtons(
            msg.heldButtons,
            msg.ringWriteIdxAtSend,
            activeGen,
          );
          const resetRes = backend.reset(resolvedHeldButtons);
          if (!resetRes.ok) {
            sendError(msg.requestId, resetRes.code, resetRes.message, resetRes.diagnostic);
            return;
          }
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

        case 'ReadMemory': {
          if (
            !Number.isSafeInteger(msg.componentId) ||
            msg.componentId < 1 ||
            msg.componentId > MAX_SAFE_COMPONENT_ID
          ) {
            sendError(
              msg.requestId,
              'INVALID_COMMAND_ARGS',
              `Invalid memory ComponentId: ${String(msg.componentId)}.`,
            );
            return;
          }
          if (!Number.isInteger(msg.offset) || msg.offset < 0 || msg.offset > 65_535) {
            sendError(
              msg.requestId,
              'INVALID_COMMAND_ARGS',
              `Memory offset ${String(msg.offset)} out of bounds 0..=65535.`,
            );
            return;
          }
          if (!Number.isInteger(msg.length) || msg.length < 1 || msg.offset + msg.length > 65_536) {
            sendError(
              msg.requestId,
              'INVALID_COMMAND_ARGS',
              `Memory length ${String(msg.length)} at offset ${msg.offset} out of bounds 1..=65536.`,
            );
            return;
          }
          const out = new Uint8Array(msg.length);
          const readRes = backend.copyMemorySlice(msg.componentId, msg.offset, out);
          if (!readRes.ok) {
            sendError(msg.requestId, readRes.code, readRes.message, readRes.diagnostic);
            return;
          }
          if (lastFaultCode !== 0) {
            lastFaultCode = 0;
            publishSnapshot();
          }
          port.postMessage(
            {
              type: 'MemoryData',
              requestId: msg.requestId,
              componentId: msg.componentId,
              offset: msg.offset,
              data: out,
              tick: backend.getCurrentTick(),
              arenaGeneration: getArenaGeneration(),
              netlistGeneration: backend.getNetlistGeneration(),
            },
            [out.buffer],
          );
          return;
        }

        case 'WriteMemory': {
          if (
            !Number.isSafeInteger(msg.componentId) ||
            msg.componentId < 1 ||
            msg.componentId > MAX_SAFE_COMPONENT_ID
          ) {
            sendError(
              msg.requestId,
              'INVALID_COMMAND_ARGS',
              `Invalid memory ComponentId: ${String(msg.componentId)}.`,
            );
            return;
          }
          if (!Number.isInteger(msg.offset) || msg.offset < 0 || msg.offset > 65_535) {
            sendError(
              msg.requestId,
              'INVALID_COMMAND_ARGS',
              `Memory offset ${String(msg.offset)} out of bounds 0..=65535.`,
            );
            return;
          }
          if (
            !(msg.data instanceof Uint8Array) ||
            msg.data.byteLength < 1 ||
            msg.offset + msg.data.byteLength > 65_536
          ) {
            sendError(
              msg.requestId,
              'INVALID_COMMAND_ARGS',
              'WriteMemory requires a non-empty Uint8Array within 0..=65535.',
            );
            return;
          }
          const writeRes = backend.writeMemorySlice(msg.componentId, msg.offset, msg.data);
          if (!writeRes.ok) {
            sendError(msg.requestId, writeRes.code, writeRes.message, writeRes.diagnostic);
            return;
          }
          if (lastFaultCode !== 0) {
            lastFaultCode = 0;
            publishSnapshot();
          }
          sendAck(msg.requestId, 'WriteMemory');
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

  const failStartup = (err: unknown): void => {
    if (disposed) {
      return;
    }
    initFailed = true;
    const message = err instanceof Error ? err.message : String(err);
    port.postMessage({
      type: 'CommandError',
      requestId: null,
      code: 'ENGINE_INTERNAL_FAULT',
      message,
      arenaGeneration: 0,
    });
    const queued = pendingMessages;
    pendingMessages = [];
    for (const queuedMsg of queued) {
      if (disposed) {
        break;
      }
      port.postMessage({
        type: 'CommandError',
        requestId: queuedMsg.requestId,
        code: 'ENGINE_INTERNAL_FAULT',
        message,
        arenaGeneration: 0,
      });
    }
  };

  const onPortMessage = (ev: { readonly data: MainToWorkerMessage }): void => {
    if (disposed) {
      return;
    }
    if (initFailed) {
      port.postMessage({
        type: 'CommandError',
        requestId: ev.data.requestId,
        code: 'ENGINE_INTERNAL_FAULT',
        message: 'Simulation worker backend initialization failed.',
        arenaGeneration: getArenaGeneration(),
      });
      return;
    }
    if (backend === null) {
      pendingMessages.push(ev.data);
      return;
    }
    handleMessage(ev);
  };

  port.addEventListener('message', onPortMessage);

  let backendOrPromise: SimBackend | Promise<SimBackend>;
  try {
    backendOrPromise =
      options?.backendFactory !== undefined ? options.backendFactory() : createDefaultSimBackend();
  } catch (err) {
    failStartup(err);
    return {
      dispose(): void {
        disposed = true;
        pendingMessages = [];
        if (loopTimer !== null) {
          clearTimeout(loopTimer);
          loopTimer = null;
        }
        port.removeEventListener?.('message', onPortMessage);
      },
    };
  }

  if (isPromiseLike(backendOrPromise)) {
    backendOrPromise.then(
      (resolvedBackend) => {
        if (disposed) {
          resolvedBackend.dispose?.();
          return;
        }
        backend = resolvedBackend;
        port.postMessage({
          type: 'WorkerReady',
          protocolVersion: IPC_PROTOCOL_VERSION,
          backend: resolvedBackend.backendKind,
        });
        const queued = pendingMessages;
        pendingMessages = [];
        for (const queuedMsg of queued) {
          if (disposed) {
            break;
          }
          handleMessage({ data: queuedMsg });
        }
      },
      (err: unknown) => {
        failStartup(err);
      },
    );
  } else {
    backend = backendOrPromise;
    port.postMessage({
      type: 'WorkerReady',
      protocolVersion: IPC_PROTOCOL_VERSION,
      backend: backendOrPromise.backendKind,
    });
  }

  return {
    dispose(): void {
      disposed = true;
      pendingMessages = [];
      if (loopTimer !== null) {
        clearTimeout(loopTimer);
        loopTimer = null;
      }
      port.removeEventListener?.('message', onPortMessage);
      backend?.dispose?.();
      backend = null;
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
