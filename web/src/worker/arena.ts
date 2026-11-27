import {
  type ComponentId,
  type LogicLevel,
  MAX_SAFE_COMPONENT_ID,
  type NodeId,
  asComponentId,
} from '../core';
import {
  INPUT_KIND_BUTTON_SET,
  INPUT_KIND_BYTE_SET,
  INPUT_KIND_SWITCH_SET,
  type InputKind,
  SIM_STATUS_UNINITIALIZED,
  type SimStatus,
  type TelemetrySnapshot,
} from './protocol';

export const ARENA_MAGIC = 0x43495243; // "CIRC"
export const ARENA_LAYOUT_VERSION = 1;
export const DEFAULT_RING_CAPACITY = 256;
export const DEFAULT_INITIAL_MAX_NODES = 4096;
export const DEFAULT_VRAM_DIR_ENTRIES = 16;

export const HEADER_OFFSET = 0x0000;
export const TELEMETRY_OFFSET = 0x0040;
export const RING_PRODUCER_OFFSET = 0x0080;
export const RING_CONSUMER_OFFSET = 0x00c0;
export const RING_SLOTS_OFFSET = 0x0100;

// Header word indices
export const U32_MAGIC = 0;
export const U16_LAYOUT_VERSION = 2;
export const U16_RING_CAPACITY = 3;
export const U32_ARENA_GENERATION = 2;
export const U32_TOTAL_BYTE_LENGTH = 3;
export const U32_MAX_NODES = 4;
export const U32_NODE_STATES_OFFSET = 5;
export const U32_RING_SLOTS_OFFSET = 6;
export const U32_VRAM_DIR_OFFSET = 7;
export const U32_VRAM_DIR_MAX_ENTRIES = 8;
export const U32_VRAM_POOL_OFFSET = 9;
export const U32_VRAM_POOL_BYTE_LENGTH = 10;

// Telemetry word indices
export const U64_CURRENT_TICK = 8;
export const U64_ACHIEVED_MILLIHZ = 9;
export const U64_TARGET_MILLIHZ = 10;
export const I32_SIM_STATUS = 22;
export const U32_ACTIVE_NODE_COUNT = 23;
export const U32_APPLIED_NETLIST_GEN = 24;
export const U32_FRAME_PUBLISH_SEQ = 25;
export const U32_LAST_FAULT_CODE = 26;
export const U32_ACTIVE_VRAM_COUNT = 27;

// Ring word indices
export const U32_WRITE_IDX = 32;
export const U32_COALESCED_OVERFLOW_COUNT = 33;
export const U32_READ_IDX = 48;

// 32-byte VRAM_DIR entry layout (`IPC_PROTOCOL.md` §5.6)
export const VRAM_DIR_ENTRY_BYTES = 32 as const;
export const VRAM_PIXEL_FORMAT_R8_UNORM = 1 as const;
export const VRAM_PIXEL_FORMAT_RGBA8_UNORM = 2 as const;

export type VramPixelFormat = 1 | 2;

export const VRAM_DIR_U64_COMPONENT_ID_OFFSET = 0 as const; // +0x00 (8B BigUint64Array)
export const VRAM_DIR_U32_BYTE_OFFSET_OFFSET = 2 as const; // +0x08 (4B Uint32Array)
export const VRAM_DIR_U32_BYTE_LENGTH_OFFSET = 3 as const; // +0x0C (4B Uint32Array)
export const VRAM_DIR_U16_WIDTH_OFFSET = 8 as const; // +0x10 (2B Uint16Array)
export const VRAM_DIR_U16_HEIGHT_OFFSET = 9 as const; // +0x12 (2B Uint16Array)
export const VRAM_DIR_U16_PIXEL_FORMAT_OFFSET = 10 as const; // +0x14 (2B Uint16Array)
export const VRAM_DIR_U16_STRIDE_BYTES_OFFSET = 11 as const; // +0x16 (2B Uint16Array)
export const VRAM_DIR_U32_DIRTY_GENERATION_OFFSET = 6 as const; // +0x18 (4B Atomic Uint32Array)
export const VRAM_DIR_U32_RESERVED_OFFSET = 7 as const; // +0x1C (4B Uint32Array)

export interface VramDescriptor {
  readonly slot: number;
  readonly componentId: ComponentId;
  readonly byteOffset: number;
  readonly byteLength: number;
  readonly width: number;
  readonly height: number;
  readonly pixelFormat: VramPixelFormat;
  readonly strideBytes: number;
  readonly dirtyGeneration: number;
}

export interface VramRegionReadResult {
  readonly descriptor: VramDescriptor;
  readonly dirtyGeneration: number;
  readonly data: Uint8Array;
}

export function alignUp64(byteOffset: number): number {
  return Math.ceil(byteOffset / 64) * 64;
}

function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

export interface ArenaLayoutOptions {
  readonly arenaGeneration: number;
  readonly ringCapacity?: number;
  readonly maxNodes?: number;
  readonly vramDirMaxEntries?: number;
  readonly vramPoolByteLength?: number;
  readonly initialTargetMilliHz?: bigint;
}

export interface ArenaLayout {
  readonly arenaGeneration: number;
  readonly ringCapacity: number;
  readonly maxNodes: number;
  readonly ringSlotsOffset: number;
  readonly nodeStatesOffset: number;
  readonly vramDirOffset: number;
  readonly vramDirMaxEntries: number;
  readonly vramPoolOffset: number;
  readonly vramPoolByteLength: number;
  readonly totalByteLength: number;
}

export interface AllocatedArena {
  readonly sab: SharedArrayBuffer;
  readonly layout: ArenaLayout;
}

export function computeArenaLayout(options: ArenaLayoutOptions): ArenaLayout {
  const arenaGeneration = options.arenaGeneration;
  const ringCapacity = options.ringCapacity ?? DEFAULT_RING_CAPACITY;
  const maxNodes = options.maxNodes ?? DEFAULT_INITIAL_MAX_NODES;
  const vramDirMaxEntries = options.vramDirMaxEntries ?? DEFAULT_VRAM_DIR_ENTRIES;
  const vramPoolByteLength = options.vramPoolByteLength ?? 0;

  if (!Number.isInteger(arenaGeneration) || arenaGeneration < 1 || arenaGeneration > 0xffff_ffff) {
    throw new RangeError(`Invalid arenaGeneration: ${arenaGeneration}`);
  }
  if (!isPowerOfTwo(ringCapacity) || ringCapacity < 64 || ringCapacity > 32768) {
    throw new RangeError(`Invalid ringCapacity: ${ringCapacity} (must be power of 2 in 64..32768)`);
  }
  if (!Number.isInteger(maxNodes) || maxNodes < 64 || maxNodes > 0xffff_ffff) {
    throw new RangeError(`Invalid maxNodes: ${maxNodes} (expected integer >= 64)`);
  }
  if (!Number.isInteger(vramDirMaxEntries) || vramDirMaxEntries < 1) {
    throw new RangeError(`Invalid vramDirMaxEntries: ${vramDirMaxEntries}`);
  }
  if (!Number.isInteger(vramPoolByteLength) || vramPoolByteLength < 0) {
    throw new RangeError(`Invalid vramPoolByteLength: ${vramPoolByteLength}`);
  }

  const ringSlotsOffset = RING_SLOTS_OFFSET;
  const nodeStatesOffset = alignUp64(ringSlotsOffset + ringCapacity * 16);
  const vramDirOffset = alignUp64(nodeStatesOffset + maxNodes);
  const vramPoolOffset = alignUp64(vramDirOffset + vramDirMaxEntries * 32);
  const totalByteLength = alignUp64(vramPoolOffset + vramPoolByteLength);

  return {
    arenaGeneration,
    ringCapacity,
    maxNodes,
    ringSlotsOffset,
    nodeStatesOffset,
    vramDirOffset,
    vramDirMaxEntries,
    vramPoolOffset,
    vramPoolByteLength,
    totalByteLength,
  };
}

export function allocateArena(options: ArenaLayoutOptions): AllocatedArena {
  if (typeof SharedArrayBuffer !== 'function') {
    throw new Error('SharedArrayBuffer is unavailable in this environment.');
  }
  const layout = computeArenaLayout(options);
  const sab = new SharedArrayBuffer(layout.totalByteLength);

  const u16 = new Uint16Array(sab);
  const u32 = new Uint32Array(sab);
  const i32 = new Int32Array(sab);
  const u64 = new BigUint64Array(sab);

  u32[U32_MAGIC] = ARENA_MAGIC;
  u16[U16_LAYOUT_VERSION] = ARENA_LAYOUT_VERSION;
  u16[U16_RING_CAPACITY] = layout.ringCapacity;
  u32[U32_ARENA_GENERATION] = layout.arenaGeneration;
  u32[U32_TOTAL_BYTE_LENGTH] = layout.totalByteLength;
  u32[U32_MAX_NODES] = layout.maxNodes;
  u32[U32_NODE_STATES_OFFSET] = layout.nodeStatesOffset;
  u32[U32_RING_SLOTS_OFFSET] = layout.ringSlotsOffset;
  u32[U32_VRAM_DIR_OFFSET] = layout.vramDirOffset;
  u32[U32_VRAM_DIR_MAX_ENTRIES] = layout.vramDirMaxEntries;
  u32[U32_VRAM_POOL_OFFSET] = layout.vramPoolOffset;
  u32[U32_VRAM_POOL_BYTE_LENGTH] = layout.vramPoolByteLength;

  Atomics.store(u64, U64_CURRENT_TICK, 0n);
  Atomics.store(u64, U64_ACHIEVED_MILLIHZ, 0n);
  Atomics.store(u64, U64_TARGET_MILLIHZ, options.initialTargetMilliHz ?? 1000n);
  Atomics.store(i32, I32_SIM_STATUS, SIM_STATUS_UNINITIALIZED);
  Atomics.store(u32, U32_ACTIVE_NODE_COUNT, 0);
  Atomics.store(u32, U32_APPLIED_NETLIST_GEN, 0);
  Atomics.store(u32, U32_FRAME_PUBLISH_SEQ, 0);
  Atomics.store(u32, U32_LAST_FAULT_CODE, 0);
  Atomics.store(u32, U32_ACTIVE_VRAM_COUNT, 0);
  Atomics.store(u32, U32_WRITE_IDX, 0);
  Atomics.store(u32, U32_COALESCED_OVERFLOW_COUNT, 0);
  Atomics.store(u32, U32_READ_IDX, 0);

  return { sab, layout };
}

export function validateArenaHeader(sab: unknown): ArenaLayout {
  if (typeof SharedArrayBuffer !== 'function' || !(sab instanceof SharedArrayBuffer)) {
    throw new Error('Arena must be a SharedArrayBuffer instance.');
  }
  const minBytes = RING_SLOTS_OFFSET + 64 * 16;
  if (sab.byteLength < minBytes || sab.byteLength % 64 !== 0) {
    throw new Error(`Invalid SAB byteLength: ${sab.byteLength}`);
  }

  const u16 = new Uint16Array(sab);
  const u32 = new Uint32Array(sab);

  const magic = u32[U32_MAGIC];
  if (magic !== ARENA_MAGIC) {
    throw new Error(`Invalid arena MAGIC: 0x${(magic ?? 0).toString(16)}`);
  }

  const layoutVersion = u16[U16_LAYOUT_VERSION];
  if (layoutVersion !== ARENA_LAYOUT_VERSION) {
    throw new Error(`Unsupported arena layout version: ${String(layoutVersion)}`);
  }

  const ringCapacity = u16[U16_RING_CAPACITY] ?? 0;
  if (!isPowerOfTwo(ringCapacity) || ringCapacity < 64 || ringCapacity > 32768) {
    throw new Error(`Invalid arena RING_CAPACITY: ${ringCapacity}`);
  }

  const arenaGeneration = u32[U32_ARENA_GENERATION] ?? 0;
  if (arenaGeneration < 1) {
    throw new Error(`Invalid ARENA_GENERATION: ${arenaGeneration}`);
  }

  const totalByteLength = u32[U32_TOTAL_BYTE_LENGTH] ?? 0;
  if (totalByteLength !== sab.byteLength) {
    throw new Error(
      `Arena TOTAL_BYTE_LENGTH (${totalByteLength}) !== sab.byteLength (${sab.byteLength})`,
    );
  }

  const maxNodes = u32[U32_MAX_NODES] ?? 0;
  const nodeStatesOffset = u32[U32_NODE_STATES_OFFSET] ?? 0;
  const ringSlotsOffset = u32[U32_RING_SLOTS_OFFSET] ?? 0;
  const vramDirOffset = u32[U32_VRAM_DIR_OFFSET] ?? 0;
  const vramDirMaxEntries = u32[U32_VRAM_DIR_MAX_ENTRIES] ?? 0;
  const vramPoolOffset = u32[U32_VRAM_POOL_OFFSET] ?? 0;
  const vramPoolByteLength = u32[U32_VRAM_POOL_BYTE_LENGTH] ?? 0;

  if (maxNodes < 64) {
    throw new Error(`Invalid MAX_NODES: ${maxNodes}`);
  }
  if (vramDirMaxEntries < 1) {
    throw new Error(`Invalid VRAM_DIR_MAX_ENTRIES: ${vramDirMaxEntries}`);
  }
  if (
    ringSlotsOffset !== RING_SLOTS_OFFSET ||
    nodeStatesOffset % 64 !== 0 ||
    vramDirOffset % 64 !== 0 ||
    vramPoolOffset % 64 !== 0
  ) {
    throw new Error('Arena section offsets violate 64-byte alignment.');
  }

  const ringEnd = ringSlotsOffset + ringCapacity * 16;
  const nodesEnd = nodeStatesOffset + maxNodes;
  const vramDirEnd = vramDirOffset + vramDirMaxEntries * 32;
  const vramPoolEnd = vramPoolOffset + vramPoolByteLength;

  if (
    nodeStatesOffset < ringEnd ||
    vramDirOffset < nodesEnd ||
    vramPoolOffset < vramDirEnd ||
    vramPoolEnd > totalByteLength
  ) {
    throw new Error('Arena sections overlap or exceed totalByteLength.');
  }

  return {
    arenaGeneration,
    ringCapacity,
    maxNodes,
    ringSlotsOffset,
    nodeStatesOffset,
    vramDirOffset,
    vramDirMaxEntries,
    vramPoolOffset,
    vramPoolByteLength,
    totalByteLength,
  };
}

export interface DrainedInputEvent {
  readonly componentId: ComponentId;
  readonly kind: InputKind;
  readonly value: number;
  readonly level: LogicLevel;
  readonly ringIdx: number;
}

export class ArenaProducer {
  private layout: ArenaLayout;
  private u32: Uint32Array;
  private u64: BigUint64Array;
  private ringCapacity: number;
  private ringMask: number;
  private ringSlotsOffset: number;
  private writeIdx: number;
  private readonly pendingPokes = new Map<
    ComponentId,
    { readonly kind: InputKind; readonly value: number }
  >();

  constructor(sab: SharedArrayBuffer) {
    this.layout = validateArenaHeader(sab);
    this.u32 = new Uint32Array(sab);
    this.u64 = new BigUint64Array(sab);
    this.ringCapacity = this.layout.ringCapacity;
    this.ringMask = this.ringCapacity - 1;
    this.ringSlotsOffset = this.layout.ringSlotsOffset;
    this.writeIdx = Atomics.load(this.u32, U32_WRITE_IDX);
  }

  private tryWriteSlotToRing(componentId: ComponentId, kind: InputKind, value: number): boolean {
    const readIdx = Atomics.load(this.u32, U32_READ_IDX);
    const used = (this.writeIdx - readIdx) >>> 0;
    if (used >= this.ringCapacity) {
      return false;
    }

    const slot = this.writeIdx & this.ringMask;
    const slotByteOffset = this.ringSlotsOffset + slot * 16;
    const u64Index = slotByteOffset >>> 3;
    const u32EventIndex = (slotByteOffset >>> 2) + 2;
    const packed = (value & 0xff) | ((kind & 0xff) << 8);

    Atomics.store(this.u64, u64Index, BigInt(componentId));
    Atomics.store(this.u32, u32EventIndex, packed);

    const nextWriteIdx = (this.writeIdx + 1) >>> 0;
    Atomics.store(this.u32, U32_WRITE_IDX, nextWriteIdx);
    this.writeIdx = nextWriteIdx;
    return true;
  }

  enqueue(componentId: ComponentId, kind: InputKind, value: number): void {
    const validId = asComponentId(componentId);
    if (
      kind !== INPUT_KIND_BUTTON_SET &&
      kind !== INPUT_KIND_SWITCH_SET &&
      kind !== INPUT_KIND_BYTE_SET
    ) {
      throw new RangeError(`Invalid InputKind: ${String(kind)} (expected 1 | 2 | 3).`);
    }
    if (kind === INPUT_KIND_BYTE_SET) {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 255) {
        throw new RangeError(`ByteSet value must be an integer in 0..255, got ${String(value)}.`);
      }
    } else if (value !== 0 && value !== 1) {
      throw new RangeError(
        `Bit input value must be 0 or 1 for kind ${kind}, got ${String(value)}.`,
      );
    }
    const normalizedValue = value === 0 ? 0 : value;

    if (this.pendingPokes.size > 0) {
      this.flushPendingPokes();
    }

    if (this.pendingPokes.size === 0 && this.tryWriteSlotToRing(validId, kind, normalizedValue)) {
      return;
    }

    this.pendingPokes.set(validId, { kind, value: normalizedValue });
    const prevOverflow = Atomics.load(this.u32, U32_COALESCED_OVERFLOW_COUNT);
    Atomics.store(this.u32, U32_COALESCED_OVERFLOW_COUNT, (prevOverflow + 1) >>> 0);
  }

  flushPendingPokes(): number {
    let flushed = 0;
    for (const [componentId, entry] of this.pendingPokes.entries()) {
      if (!this.tryWriteSlotToRing(componentId, entry.kind, entry.value)) {
        break;
      }
      this.pendingPokes.delete(componentId);
      flushed += 1;
    }
    return flushed;
  }

  clearPendingPokes(): void {
    this.pendingPokes.clear();
  }

  getWriteIdx(): number {
    return this.writeIdx;
  }

  getPendingPokeCount(): number {
    return this.pendingPokes.size;
  }

  getCoalescedOverflowCount(): number {
    return Atomics.load(this.u32, U32_COALESCED_OVERFLOW_COUNT);
  }

  getArenaGeneration(): number {
    return this.layout.arenaGeneration;
  }

  switchTargetArena(sab: SharedArrayBuffer): void {
    this.layout = validateArenaHeader(sab);
    this.u32 = new Uint32Array(sab);
    this.u64 = new BigUint64Array(sab);
    this.ringCapacity = this.layout.ringCapacity;
    this.ringMask = this.ringCapacity - 1;
    this.ringSlotsOffset = this.layout.ringSlotsOffset;
    this.writeIdx = Atomics.load(this.u32, U32_WRITE_IDX);
    this.flushPendingPokes();
  }
}

export class ArenaConsumer {
  private layout: ArenaLayout;
  private u32: Uint32Array;
  private u64: BigUint64Array;
  private ringMask: number;
  private ringSlotsOffset: number;
  private readIdx: number;

  constructor(sab: SharedArrayBuffer) {
    this.layout = validateArenaHeader(sab);
    this.u32 = new Uint32Array(sab);
    this.u64 = new BigUint64Array(sab);
    this.ringMask = this.layout.ringCapacity - 1;
    this.ringSlotsOffset = this.layout.ringSlotsOffset;
    this.readIdx = Atomics.load(this.u32, U32_READ_IDX);
  }

  drainUpTo(limitWriteIdx?: number | undefined): DrainedInputEvent[] {
    const publishedWriteIdx = Atomics.load(this.u32, U32_WRITE_IDX);
    const available = (publishedWriteIdx - this.readIdx) >>> 0;
    const fenceDelta = limitWriteIdx === undefined ? 0 : (limitWriteIdx - this.readIdx) | 0;
    const maxToRead =
      limitWriteIdx === undefined
        ? available
        : fenceDelta <= 0
          ? 0
          : Math.min(available, fenceDelta);

    const events: DrainedInputEvent[] = [];
    for (let i = 0; i < maxToRead; i++) {
      const idx = (this.readIdx + i) >>> 0;
      const slot = idx & this.ringMask;
      const slotByteOffset = this.ringSlotsOffset + slot * 16;
      const u64Index = slotByteOffset >>> 3;
      const u32EventIndex = (slotByteOffset >>> 2) + 2;

      const componentId = asComponentId(Number(Atomics.load(this.u64, u64Index)));
      const packed = Atomics.load(this.u32, u32EventIndex);
      const value = packed & 0xff;
      events.push({
        componentId,
        kind: ((packed >>> 8) & 0xff) as InputKind,
        value,
        level: (value & 0x01) as LogicLevel,
        ringIdx: idx,
      });
    }

    if (maxToRead > 0) {
      const nextReadIdx = (this.readIdx + maxToRead) >>> 0;
      Atomics.store(this.u32, U32_READ_IDX, nextReadIdx);
      this.readIdx = nextReadIdx;
    }

    return events;
  }

  getArenaGeneration(): number {
    return this.layout.arenaGeneration;
  }

  getReadIdx(): number {
    return this.readIdx;
  }

  getRingCapacity(): number {
    return this.layout.ringCapacity;
  }

  switchArena(sab: SharedArrayBuffer): void {
    this.layout = validateArenaHeader(sab);
    this.u32 = new Uint32Array(sab);
    this.u64 = new BigUint64Array(sab);
    this.ringMask = this.layout.ringCapacity - 1;
    this.ringSlotsOffset = this.layout.ringSlotsOffset;
    this.readIdx = Atomics.load(this.u32, U32_READ_IDX);
  }
}

export class ArenaReader {
  private layout: ArenaLayout;
  private u16: Uint16Array;
  private u32: Uint32Array;
  private i32: Int32Array;
  private u64: BigUint64Array;
  private nodeStates: Uint8Array;
  private bytes: Uint8Array;

  constructor(sab: SharedArrayBuffer) {
    this.layout = validateArenaHeader(sab);
    this.u16 = new Uint16Array(sab);
    this.u32 = new Uint32Array(sab);
    this.i32 = new Int32Array(sab);
    this.u64 = new BigUint64Array(sab);
    this.nodeStates = new Uint8Array(sab, this.layout.nodeStatesOffset, this.layout.maxNodes);
    this.bytes = new Uint8Array(sab);
  }

  switchArena(sab: SharedArrayBuffer): void {
    this.layout = validateArenaHeader(sab);
    this.u16 = new Uint16Array(sab);
    this.u32 = new Uint32Array(sab);
    this.i32 = new Int32Array(sab);
    this.u64 = new BigUint64Array(sab);
    this.nodeStates = new Uint8Array(sab, this.layout.nodeStatesOffset, this.layout.maxNodes);
    this.bytes = new Uint8Array(sab);
  }

  readTelemetry(): TelemetrySnapshot {
    const framePublishSeq = Atomics.load(this.u32, U32_FRAME_PUBLISH_SEQ);
    const tick = Atomics.load(this.u64, U64_CURRENT_TICK);
    const achievedMilliHz = Atomics.load(this.u64, U64_ACHIEVED_MILLIHZ);
    const targetMilliHz = Atomics.load(this.u64, U64_TARGET_MILLIHZ);
    const simStatus = Atomics.load(this.i32, I32_SIM_STATUS) as SimStatus;
    const activeNodeCount = Atomics.load(this.u32, U32_ACTIVE_NODE_COUNT);
    const appliedNetlistGen = Atomics.load(this.u32, U32_APPLIED_NETLIST_GEN);
    const lastFaultCode = Atomics.load(this.u32, U32_LAST_FAULT_CODE);
    const activeVramCount = Atomics.load(this.u32, U32_ACTIVE_VRAM_COUNT);

    return {
      tick,
      achievedMilliHz,
      targetMilliHz,
      simStatus,
      activeNodeCount,
      appliedNetlistGen,
      framePublishSeq,
      lastFaultCode,
      activeVramCount,
    };
  }

  readNodeState(nodeId: NodeId): LogicLevel {
    const activeNodeCount = Atomics.load(this.u32, U32_ACTIVE_NODE_COUNT);
    if (nodeId < 0 || nodeId >= activeNodeCount || nodeId >= this.layout.maxNodes) {
      return 0;
    }
    return ((Atomics.load(this.nodeStates, nodeId) ?? 0) & 1) as LogicLevel;
  }

  readNodeStatesSnapshot(out: Uint8Array): number {
    Atomics.load(this.u32, U32_FRAME_PUBLISH_SEQ);
    const activeNodeCount = Atomics.load(this.u32, U32_ACTIVE_NODE_COUNT);
    const count = Math.min(activeNodeCount, this.layout.maxNodes, out.length);
    if (count > 0) {
      out.set(this.nodeStates.subarray(0, count), 0);
    }
    if (count < out.length) {
      out.fill(0, count);
    }
    return count;
  }

  getArenaGeneration(): number {
    return this.layout.arenaGeneration;
  }

  getMaxNodes(): number {
    return this.layout.maxNodes;
  }

  getVramDirMaxEntries(): number {
    return this.layout.vramDirMaxEntries;
  }

  getVramPoolByteLength(): number {
    return this.layout.vramPoolByteLength;
  }

  getVramDirOffset(): number {
    return this.layout.vramDirOffset;
  }

  getVramPoolOffset(): number {
    return this.layout.vramPoolOffset;
  }

  readVramDirtyGeneration(slot: number): number {
    if (!Number.isInteger(slot) || slot < 0 || slot >= this.layout.vramDirMaxEntries) {
      return 0;
    }
    const entryBase = this.layout.vramDirOffset + slot * VRAM_DIR_ENTRY_BYTES;
    return Atomics.load(this.u32, (entryBase >>> 2) + VRAM_DIR_U32_DIRTY_GENERATION_OFFSET);
  }

  private readDescriptorAtSlot(slot: number): VramDescriptor | null {
    const entryBase = this.layout.vramDirOffset + slot * VRAM_DIR_ENTRY_BYTES;
    const dirtyGeneration = Atomics.load(
      this.u32,
      (entryBase >>> 2) + VRAM_DIR_U32_DIRTY_GENERATION_OFFSET,
    );
    const rawId = Atomics.load(this.u64, (entryBase >>> 3) + VRAM_DIR_U64_COMPONENT_ID_OFFSET);
    if (rawId < 1n || rawId > BigInt(MAX_SAFE_COMPONENT_ID)) {
      return null;
    }
    const componentId = asComponentId(Number(rawId));
    const byteOffset = this.u32[(entryBase >>> 2) + VRAM_DIR_U32_BYTE_OFFSET_OFFSET] ?? 0;
    const byteLength = this.u32[(entryBase >>> 2) + VRAM_DIR_U32_BYTE_LENGTH_OFFSET] ?? 0;
    const width = this.u16[(entryBase >>> 1) + VRAM_DIR_U16_WIDTH_OFFSET] ?? 0;
    const height = this.u16[(entryBase >>> 1) + VRAM_DIR_U16_HEIGHT_OFFSET] ?? 0;
    const rawFormat = this.u16[(entryBase >>> 1) + VRAM_DIR_U16_PIXEL_FORMAT_OFFSET] ?? 0;
    const strideBytes = this.u16[(entryBase >>> 1) + VRAM_DIR_U16_STRIDE_BYTES_OFFSET] ?? 0;

    if (rawFormat !== VRAM_PIXEL_FORMAT_R8_UNORM && rawFormat !== VRAM_PIXEL_FORMAT_RGBA8_UNORM) {
      return null;
    }
    const poolStart = this.layout.vramPoolOffset;
    const poolEnd = poolStart + this.layout.vramPoolByteLength;
    if (
      byteLength === 0 ||
      byteOffset % 64 !== 0 ||
      byteOffset < poolStart ||
      byteOffset + byteLength > poolEnd
    ) {
      return null;
    }

    return {
      slot,
      componentId,
      byteOffset,
      byteLength,
      width,
      height,
      pixelFormat: rawFormat,
      strideBytes,
      dirtyGeneration,
    };
  }

  getVramDescriptors(): VramDescriptor[] {
    const activeCount = Math.min(
      Atomics.load(this.u32, U32_ACTIVE_VRAM_COUNT),
      this.layout.vramDirMaxEntries,
    );
    const descriptors: VramDescriptor[] = [];
    for (let slot = 0; slot < activeCount; slot++) {
      const desc = this.readDescriptorAtSlot(slot);
      if (desc !== null) {
        descriptors.push(desc);
      }
    }
    return descriptors;
  }

  readVramRegion(componentId: ComponentId, out?: Uint8Array): VramRegionReadResult | null {
    if (
      !Number.isSafeInteger(componentId) ||
      componentId < 1 ||
      componentId > MAX_SAFE_COMPONENT_ID
    ) {
      return null;
    }
    const activeCount = Math.min(
      Atomics.load(this.u32, U32_ACTIVE_VRAM_COUNT),
      this.layout.vramDirMaxEntries,
    );
    for (let slot = 0; slot < activeCount; slot++) {
      const desc = this.readDescriptorAtSlot(slot);
      if (desc === null || desc.componentId !== componentId) {
        continue;
      }
      // Re-load DIRTY_GENERATION strictly BEFORE reading pixel bytes (`IPC_PROTOCOL.md` §5.7).
      const entryBase = this.layout.vramDirOffset + slot * VRAM_DIR_ENTRY_BYTES;
      const dirtyGeneration = Atomics.load(
        this.u32,
        (entryBase >>> 2) + VRAM_DIR_U32_DIRTY_GENERATION_OFFSET,
      );
      const isSharedOut =
        typeof SharedArrayBuffer === 'function' &&
        out !== undefined &&
        out.buffer instanceof SharedArrayBuffer;
      const target =
        out !== undefined && !isSharedOut && out.byteLength >= desc.byteLength
          ? out.byteLength === desc.byteLength
            ? out
            : out.subarray(0, desc.byteLength)
          : new Uint8Array(desc.byteLength);
      target.set(this.bytes.subarray(desc.byteOffset, desc.byteOffset + desc.byteLength), 0);
      return {
        descriptor: {
          ...desc,
          dirtyGeneration,
        },
        dirtyGeneration,
        data: target,
      };
    }
    return null;
  }

  getRingStats(): {
    readonly writeIdx: number;
    readonly readIdx: number;
    readonly coalescedOverflowCount: number;
  } {
    return {
      writeIdx: Atomics.load(this.u32, U32_WRITE_IDX),
      readIdx: Atomics.load(this.u32, U32_READ_IDX),
      coalescedOverflowCount: Atomics.load(this.u32, U32_COALESCED_OVERFLOW_COUNT),
    };
  }
}
