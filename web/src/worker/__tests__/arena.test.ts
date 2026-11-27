import { describe, expect, it } from 'vitest';
import { MAX_SAFE_COMPONENT_ID, asComponentId, asNodeId } from '../../core';
import {
  ArenaConsumer,
  ArenaProducer,
  ArenaReader,
  I32_SIM_STATUS,
  U32_ACTIVE_NODE_COUNT,
  U32_ACTIVE_VRAM_COUNT,
  U32_APPLIED_NETLIST_GEN,
  U32_FRAME_PUBLISH_SEQ,
  U32_READ_IDX,
  U32_VRAM_DIR_MAX_ENTRIES,
  U32_VRAM_DIR_OFFSET,
  U32_VRAM_POOL_BYTE_LENGTH,
  U32_VRAM_POOL_OFFSET,
  U32_WRITE_IDX,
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
  VRAM_PIXEL_FORMAT_R8_UNORM,
  VRAM_PIXEL_FORMAT_RGBA8_UNORM,
  allocateArena,
  computeArenaLayout,
  validateArenaHeader,
} from '../arena';
import {
  INPUT_KIND_BUTTON_SET,
  INPUT_KIND_BYTE_SET,
  INPUT_KIND_SWITCH_SET,
  SIM_STATUS_RUNNING,
} from '../protocol';

describe('SAB arena layout, telemetry & SPSC ring', () => {
  it('enforces 64-byte alignment across non-multiple-of-64 maxNodes and VRAM pools', () => {
    for (const maxNodes of [100, 4096, 5000]) {
      const layout = computeArenaLayout({
        arenaGeneration: 1,
        maxNodes,
        vramPoolByteLength: 256,
      });
      expect(layout.ringSlotsOffset % 64).toBe(0);
      expect(layout.nodeStatesOffset % 64).toBe(0);
      expect(layout.vramDirOffset % 64).toBe(0);
      expect(layout.vramPoolOffset % 64).toBe(0);
      expect(layout.totalByteLength % 64).toBe(0);

      const { sab } = allocateArena({
        arenaGeneration: 1,
        maxNodes,
        vramPoolByteLength: 256,
      });
      const validated = validateArenaHeader(sab);
      expect(validated).toEqual(layout);
    }
  });

  it('round-trips 64-bit telemetry (> 2^32 ticks) tear-free via Atomics', () => {
    const { sab } = allocateArena({
      arenaGeneration: 1,
      maxNodes: 128,
      initialTargetMilliHz: 25_000_000_000n,
    });
    const u64 = new BigUint64Array(sab);
    const u32 = new Uint32Array(sab);
    const i32 = new Int32Array(sab);

    Atomics.store(u64, U64_CURRENT_TICK, (1n << 33n) + 42n);
    Atomics.store(u64, U64_ACHIEVED_MILLIHZ, 1_500_000_000n);
    Atomics.store(u64, U64_TARGET_MILLIHZ, 2_000_000_000n);
    Atomics.store(i32, I32_SIM_STATUS, SIM_STATUS_RUNNING);
    Atomics.store(u32, U32_ACTIVE_NODE_COUNT, 12);
    Atomics.store(u32, U32_APPLIED_NETLIST_GEN, 7);
    Atomics.store(u32, U32_FRAME_PUBLISH_SEQ, 99);

    const reader = new ArenaReader(sab);
    const snap = reader.readTelemetry();
    expect(snap).toEqual({
      tick: (1n << 33n) + 42n,
      achievedMilliHz: 1_500_000_000n,
      targetMilliHz: 2_000_000_000n,
      simStatus: SIM_STATUS_RUNNING,
      activeNodeCount: 12,
      appliedNetlistGen: 7,
      framePublishSeq: 99,
      lastFaultCode: 0,
      activeVramCount: 0,
    });

    const nodeBytes = new Uint8Array(sab, reader.getMaxNodes() > 0 ? 0x1100 : 0x1100, 12);
    nodeBytes[5] = 1;
    expect(reader.readNodeState(asNodeId(5))).toBe(1);
    expect(reader.readNodeState(asNodeId(12))).toBe(0);

    const out = new Uint8Array(16);
    expect(reader.readNodeStatesSnapshot(out)).toBe(12);
    expect(out[5]).toBe(1);
    expect(out[12]).toBe(0);
  });

  it('handles u32 SPSC ring wrap-around across 0xFFFF_FFF8 -> 0x0000_0008 and 53-bit ComponentIds', () => {
    const { sab } = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 256 });
    const u32 = new Uint32Array(sab);
    Atomics.store(u32, U32_WRITE_IDX, 0xffff_fff8);
    Atomics.store(u32, U32_READ_IDX, 0xffff_fff8);

    const producer = new ArenaProducer(sab);
    const consumer = new ArenaConsumer(sab);

    const boundaryIds = [
      asComponentId(1),
      asComponentId(2 ** 32 + 1),
      asComponentId(MAX_SAFE_COMPONENT_ID),
    ];

    for (let round = 0; round < 400; round++) {
      const id = boundaryIds[round % boundaryIds.length];
      if (id === undefined) throw new Error('unexpected undefined id');
      const level = (round % 2) as 0 | 1;
      producer.enqueue(id, INPUT_KIND_SWITCH_SET, level);

      const drained = consumer.drainUpTo();
      expect(drained).toHaveLength(1);
      expect(drained[0]?.componentId).toBe(id);
      expect(drained[0]?.level).toBe(level);
    }

    expect(producer.getWriteIdx()).toBe((0xffff_fff8 + 400) >>> 0);
    expect(consumer.getReadIdx()).toBe(producer.getWriteIdx());

    expect(() => producer.enqueue(0 as unknown as ReturnType<typeof asComponentId>, 1, 1)).toThrow(
      RangeError,
    );
    expect(() =>
      producer.enqueue(
        (MAX_SAFE_COMPONENT_ID + 1) as unknown as ReturnType<typeof asComponentId>,
        1,
        1,
      ),
    ).toThrow(RangeError);
  });

  it('coalesces overflow pokes cleanly so momentary button press(1)+release(0) always resolves to 0', () => {
    const { sab } = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 256 });
    const producer = new ArenaProducer(sab);
    const consumer = new ArenaConsumer(sab);

    // Fill all 256 ring slots
    for (let i = 1; i <= 256; i++) {
      producer.enqueue(asComponentId(i), INPUT_KIND_SWITCH_SET, 1);
    }
    expect(producer.getPendingPokeCount()).toBe(0);

    const btnId = asComponentId(999);
    const swId = asComponentId(1000);
    producer.enqueue(btnId, INPUT_KIND_BUTTON_SET, 1);
    producer.enqueue(swId, INPUT_KIND_SWITCH_SET, 1);
    producer.enqueue(btnId, INPUT_KIND_BUTTON_SET, 0);

    expect(producer.getCoalescedOverflowCount()).toBe(3);
    expect(producer.getPendingPokeCount()).toBe(2);

    // Drain ring and flush overflow
    expect(consumer.drainUpTo()).toHaveLength(256);
    expect(producer.flushPendingPokes()).toBe(2);

    const overflowEvents = consumer.drainUpTo();
    expect(overflowEvents.map((e) => [e.componentId, e.kind, e.level])).toEqual([
      [btnId, INPUT_KIND_BUTTON_SET, 0],
      [swId, INPUT_KIND_SWITCH_SET, 1],
    ]);
  });

  it('handles signed fenceDelta safely when consumer already drained past limitWriteIdx', () => {
    const { sab } = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 64 });
    const producer = new ArenaProducer(sab);
    const consumer = new ArenaConsumer(sab);

    producer.enqueue(asComponentId(1), INPUT_KIND_SWITCH_SET, 1);
    const fenceIdx = producer.getWriteIdx();
    producer.enqueue(asComponentId(2), INPUT_KIND_SWITCH_SET, 0);

    // Consumer drains both (readIdx is now ahead of fenceIdx)
    expect(consumer.drainUpTo()).toHaveLength(2);
    expect(consumer.drainUpTo(fenceIdx)).toEqual([]);
  });

  it('publishes VRAM directory/pool bounds, U32_ACTIVE_VRAM_COUNT, and rejects overlapping VRAM headers', () => {
    const { sab, layout } = allocateArena({
      arenaGeneration: 1,
      maxNodes: 100,
      vramDirMaxEntries: 16,
      vramPoolByteLength: 512,
    });
    const u32 = new Uint32Array(sab);
    expect(u32[U32_VRAM_DIR_OFFSET]).toBe(layout.vramDirOffset);
    expect(u32[U32_VRAM_DIR_MAX_ENTRIES]).toBe(16);
    expect(u32[U32_VRAM_POOL_OFFSET]).toBe(layout.vramPoolOffset);
    expect(u32[U32_VRAM_POOL_BYTE_LENGTH]).toBe(512);
    expect(layout.vramPoolOffset % 64).toBe(0);
    expect(layout.vramPoolOffset + layout.vramPoolByteLength).toBeLessThanOrEqual(
      layout.totalByteLength,
    );

    Atomics.store(u32, U32_ACTIVE_VRAM_COUNT, 3);
    expect(new ArenaReader(sab).readTelemetry().activeVramCount).toBe(3);

    // Violate VRAM pool bounds -> validateArenaHeader must throw
    u32[U32_VRAM_POOL_BYTE_LENGTH] = 4096;
    expect(() => validateArenaHeader(sab)).toThrow(/overlap or exceed totalByteLength/);
  });

  it('round-trips INPUT_KIND_BYTE_SET (0..255) without & 0x01 truncation, coalesces overflow, and validates bounds', () => {
    const { sab } = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 64 });
    const producer = new ArenaProducer(sab);
    const consumer = new ArenaConsumer(sab);

    const inputId = asComponentId(77);
    const samples = [0, 1, 42, 172, 255];
    for (const byte of samples) {
      producer.enqueue(inputId, INPUT_KIND_BYTE_SET, byte);
    }

    const drained = consumer.drainUpTo();
    expect(drained.map((e) => [e.componentId, e.kind, e.value, e.level])).toEqual(
      samples.map((b) => [inputId, INPUT_KIND_BYTE_SET, b, b & 1]),
    );

    // Fill ring and coalesce ByteSet overflow pokes
    for (let i = 1; i <= 64; i++) {
      producer.enqueue(asComponentId(i), INPUT_KIND_SWITCH_SET, 1);
    }
    producer.enqueue(inputId, INPUT_KIND_BYTE_SET, 10);
    producer.enqueue(inputId, INPUT_KIND_BYTE_SET, 255);
    producer.enqueue(inputId, INPUT_KIND_BYTE_SET, 0);
    expect(producer.getPendingPokeCount()).toBe(1);

    expect(consumer.drainUpTo()).toHaveLength(64);
    expect(producer.flushPendingPokes()).toBe(1);
    const overflow = consumer.drainUpTo();
    expect(overflow).toHaveLength(1);
    expect(overflow[0]).toMatchObject({
      componentId: inputId,
      kind: INPUT_KIND_BYTE_SET,
      value: 0,
      level: 0,
    });

    // Synchronous RangeError on invalid kind or out-of-range value
    expect(() => producer.enqueue(inputId, 99 as unknown as 1, 0)).toThrow(RangeError);
    expect(() => producer.enqueue(inputId, INPUT_KIND_BUTTON_SET, 2)).toThrow(RangeError);
    expect(() => producer.enqueue(inputId, INPUT_KIND_SWITCH_SET, -1)).toThrow(RangeError);
    for (const badByte of [-1, 256, 1.5, Number.NaN]) {
      expect(() => producer.enqueue(inputId, INPUT_KIND_BYTE_SET, badByte)).toThrow(RangeError);
    }
  });

  it('reads 32B VRAM_DIR descriptors, 53-bit ComponentIds, DIRTY_GENERATION, and non-shared pixel copies', () => {
    const { sab, layout } = allocateArena({
      arenaGeneration: 1,
      maxNodes: 128,
      vramDirMaxEntries: 4,
      vramPoolByteLength: 512,
    });
    const u16 = new Uint16Array(sab);
    const u32 = new Uint32Array(sab);
    const u64 = new BigUint64Array(sab);
    const bytes = new Uint8Array(sab);

    const id0 = asComponentId(2 ** 32 + 99);
    const id1 = asComponentId(MAX_SAFE_COMPONENT_ID);

    // Slot 0: 25x1 R8_UNORM at poolOffset + 0
    const base0 = layout.vramDirOffset + 0 * VRAM_DIR_ENTRY_BYTES;
    const offset0 = layout.vramPoolOffset;
    Atomics.store(u64, (base0 >>> 3) + VRAM_DIR_U64_COMPONENT_ID_OFFSET, BigInt(id0));
    u32[(base0 >>> 2) + VRAM_DIR_U32_BYTE_OFFSET_OFFSET] = offset0;
    u32[(base0 >>> 2) + VRAM_DIR_U32_BYTE_LENGTH_OFFSET] = 25;
    u16[(base0 >>> 1) + VRAM_DIR_U16_WIDTH_OFFSET] = 25;
    u16[(base0 >>> 1) + VRAM_DIR_U16_HEIGHT_OFFSET] = 1;
    u16[(base0 >>> 1) + VRAM_DIR_U16_PIXEL_FORMAT_OFFSET] = VRAM_PIXEL_FORMAT_R8_UNORM;
    u16[(base0 >>> 1) + VRAM_DIR_U16_STRIDE_BYTES_OFFSET] = 25;
    u32[(base0 >>> 2) + VRAM_DIR_U32_RESERVED_OFFSET] = 0;
    for (let i = 0; i < 25; i++) {
      bytes[offset0 + i] = 0x41 + i;
    }
    Atomics.store(u32, (base0 >>> 2) + VRAM_DIR_U32_DIRTY_GENERATION_OFFSET, 7);

    // Slot 1: 8x8 RGBA8_UNORM at poolOffset + 64
    const base1 = layout.vramDirOffset + 1 * VRAM_DIR_ENTRY_BYTES;
    const offset1 = layout.vramPoolOffset + 64;
    Atomics.store(u64, (base1 >>> 3) + VRAM_DIR_U64_COMPONENT_ID_OFFSET, BigInt(id1));
    u32[(base1 >>> 2) + VRAM_DIR_U32_BYTE_OFFSET_OFFSET] = offset1;
    u32[(base1 >>> 2) + VRAM_DIR_U32_BYTE_LENGTH_OFFSET] = 256;
    u16[(base1 >>> 1) + VRAM_DIR_U16_WIDTH_OFFSET] = 8;
    u16[(base1 >>> 1) + VRAM_DIR_U16_HEIGHT_OFFSET] = 8;
    u16[(base1 >>> 1) + VRAM_DIR_U16_PIXEL_FORMAT_OFFSET] = VRAM_PIXEL_FORMAT_RGBA8_UNORM;
    u16[(base1 >>> 1) + VRAM_DIR_U16_STRIDE_BYTES_OFFSET] = 32;
    bytes[offset1] = 0xde;
    bytes[offset1 + 255] = 0xad;
    Atomics.store(u32, (base1 >>> 2) + VRAM_DIR_U32_DIRTY_GENERATION_OFFSET, 12);

    // Slot 2: corrupted unaligned byteOffset (should be skipped safely)
    const base2 = layout.vramDirOffset + 2 * VRAM_DIR_ENTRY_BYTES;
    Atomics.store(u64, (base2 >>> 3) + VRAM_DIR_U64_COMPONENT_ID_OFFSET, 555n);
    u32[(base2 >>> 2) + VRAM_DIR_U32_BYTE_OFFSET_OFFSET] = layout.vramPoolOffset + 1;
    u32[(base2 >>> 2) + VRAM_DIR_U32_BYTE_LENGTH_OFFSET] = 16;
    u16[(base2 >>> 1) + VRAM_DIR_U16_PIXEL_FORMAT_OFFSET] = VRAM_PIXEL_FORMAT_R8_UNORM;

    Atomics.store(u32, U32_ACTIVE_VRAM_COUNT, 3);

    const reader = new ArenaReader(sab);
    expect(reader.getVramDirMaxEntries()).toBe(4);
    expect(reader.getVramPoolByteLength()).toBe(512);
    expect(reader.getVramDirOffset()).toBe(layout.vramDirOffset);
    expect(reader.getVramPoolOffset()).toBe(layout.vramPoolOffset);
    expect(reader.readVramDirtyGeneration(0)).toBe(7);
    expect(reader.readVramDirtyGeneration(1)).toBe(12);
    expect(reader.readVramDirtyGeneration(-1)).toBe(0);
    expect(reader.readVramDirtyGeneration(99)).toBe(0);

    const descs = reader.getVramDescriptors();
    expect(descs).toEqual([
      {
        slot: 0,
        componentId: id0,
        byteOffset: offset0,
        byteLength: 25,
        width: 25,
        height: 1,
        pixelFormat: VRAM_PIXEL_FORMAT_R8_UNORM,
        strideBytes: 25,
        dirtyGeneration: 7,
      },
      {
        slot: 1,
        componentId: id1,
        byteOffset: offset1,
        byteLength: 256,
        width: 8,
        height: 8,
        pixelFormat: VRAM_PIXEL_FORMAT_RGBA8_UNORM,
        strideBytes: 32,
        dirtyGeneration: 12,
      },
    ]);

    const read0 = reader.readVramRegion(id0);
    expect(read0).not.toBeNull();
    expect(read0?.dirtyGeneration).toBe(7);
    expect(read0?.data.buffer).not.toBeInstanceOf(SharedArrayBuffer);
    expect(read0?.data[0]).toBe(0x41);
    expect(read0?.data[24]).toBe(0x41 + 24);

    // Reusable non-shared buffer & rejection of SharedArrayBuffer scratch
    const scratch = new Uint8Array(300);
    const read1 = reader.readVramRegion(id1, scratch);
    expect(read1?.data.buffer).toBe(scratch.buffer);
    expect(read1?.data.byteLength).toBe(256);
    expect(read1?.data[0]).toBe(0xde);
    expect(read1?.data[255]).toBe(0xad);

    const sabScratch = new Uint8Array(new SharedArrayBuffer(256));
    const readNonShared = reader.readVramRegion(id1, sabScratch);
    expect(readNonShared?.data.buffer).not.toBeInstanceOf(SharedArrayBuffer);
    expect(readNonShared?.data[0]).toBe(0xde);

    expect(reader.readVramRegion(asComponentId(555))).toBeNull();
    expect(reader.readVramRegion(asComponentId(999))).toBeNull();
  });
});
