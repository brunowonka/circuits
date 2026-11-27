import { describe, expect, it } from 'vitest';
import {
  MEMORY_64K_BYTE_LENGTH,
  MEMORY_CHUNK_ZERO_SPLIT_THRESHOLD,
  cloneMemoryChunks,
  decodeBase64Strict,
  decodeMemoryChunks,
  encodeBase64,
  encodeMemoryChunks,
  validateMemoryChunks,
} from './memory';
import type { MemoryChunkDto } from './netlist';

describe('core/memory RFC 4648 sparse chunk codec', () => {
  it('encodes empty 64 KiB memory as [] and decodes undefined or [] to all zeros', () => {
    expect(MEMORY_64K_BYTE_LENGTH).toBe(65_536);
    expect(MEMORY_CHUNK_ZERO_SPLIT_THRESHOLD).toBe(16);

    const empty = new Uint8Array(MEMORY_64K_BYTE_LENGTH);
    expect(encodeMemoryChunks(empty)).toEqual([]);

    const decodedFromEmpty = decodeMemoryChunks([]);
    expect(decodedFromEmpty.byteLength).toBe(MEMORY_64K_BYTE_LENGTH);
    expect(decodedFromEmpty.every((b) => b === 0)).toBe(true);

    const decodedFromUndefined = decodeMemoryChunks(undefined);
    expect(decodedFromUndefined.byteLength).toBe(MEMORY_64K_BYTE_LENGTH);
    expect(decodedFromUndefined.every((b) => b === 0)).toBe(true);
  });

  it('encodes SAMPLE-05 ("Hello World     \\xFF") canonically and round-trips through decodeMemoryChunks', () => {
    const buf = new Uint8Array(MEMORY_64K_BYTE_LENGTH);
    const msg = 'Hello World     ';
    for (let i = 0; i < msg.length; i++) {
      buf[i] = msg.charCodeAt(i);
    }
    buf[msg.length] = 0xff;

    const chunks = encodeMemoryChunks(buf);
    expect(chunks).toEqual([{ offset: 0, dataB64: 'SGVsbG8gV29ybGQgICAgIP8=' }]);

    const decoded = decodeMemoryChunks(chunks);
    expect(decoded).toEqual(buf);
  });

  it('merges runs separated by 15 zero bytes and splits runs separated by 16 zero bytes', () => {
    // 15 zero bytes between non-zero bytes -> single merged run
    const mergedBuf = new Uint8Array(MEMORY_64K_BYTE_LENGTH);
    mergedBuf[10] = 0xaa;
    // indices 11..25 are 15 zeros
    mergedBuf[26] = 0xbb;
    // trailing 15+ zeros at 27..65535 must not be encoded
    const mergedChunks = encodeMemoryChunks(mergedBuf);
    expect(mergedChunks).toHaveLength(1);
    expect(mergedChunks[0]?.offset).toBe(10);
    expect(decodeBase64Strict(mergedChunks[0]?.dataB64 ?? '').byteLength).toBe(17);
    expect(decodeMemoryChunks(mergedChunks)).toEqual(mergedBuf);

    // 16 zero bytes between non-zero bytes -> split into 2 runs
    const splitBuf = new Uint8Array(MEMORY_64K_BYTE_LENGTH);
    splitBuf[10] = 0xaa;
    // indices 11..26 are 16 zeros
    splitBuf[27] = 0xbb;
    const splitChunks = encodeMemoryChunks(splitBuf);
    expect(splitChunks).toHaveLength(2);
    expect(splitChunks[0]).toEqual({ offset: 10, dataB64: encodeBase64(new Uint8Array([0xaa])) });
    expect(splitChunks[1]).toEqual({ offset: 27, dataB64: encodeBase64(new Uint8Array([0xbb])) });
    expect(decodeMemoryChunks(splitChunks)).toEqual(splitBuf);
  });

  it('round-trips boundary chunks at offset 65535 (1 byte) and full 65536-byte buffer', () => {
    const tailBuf = new Uint8Array(MEMORY_64K_BYTE_LENGTH);
    tailBuf[65_535] = 0x7e;
    const tailChunks = encodeMemoryChunks(tailBuf);
    expect(tailChunks).toEqual([{ offset: 65_535, dataB64: 'fg==' }]);
    expect(decodeMemoryChunks(tailChunks)).toEqual(tailBuf);

    const fullBuf = new Uint8Array(MEMORY_64K_BYTE_LENGTH);
    for (let i = 0; i < MEMORY_64K_BYTE_LENGTH; i++) {
      fullBuf[i] = (i % 255) + 1; // all non-zero
    }
    const fullChunks = encodeMemoryChunks(fullBuf);
    expect(fullChunks).toHaveLength(1);
    expect(fullChunks[0]?.offset).toBe(0);
    expect(decodeBase64Strict(fullChunks[0]?.dataB64 ?? '').byteLength).toBe(65_536);
    expect(decodeMemoryChunks(fullChunks)).toEqual(fullBuf);

    // Reject buffers not equal to 65536 bytes
    expect(() => encodeMemoryChunks(new Uint8Array(0))).toThrow(RangeError);
    expect(() => encodeMemoryChunks(new Uint8Array(32))).toThrow(RangeError);
    expect(() => encodeMemoryChunks(new Uint8Array(65_537))).toThrow(RangeError);
  });

  it('strictly rejects invalid RFC 4648 base64 inputs', () => {
    const invalidStrings = [
      '', // empty
      'SGVsbG8', // unpadded (length % 4 !== 0)
      'SGVs bG8=', // whitespace
      'SGVsbG8=\n', // newline
      'SGVs-G8=', // URL-safe '-'
      'SGVs_G8=', // URL-safe '_'
      'SG=sbG8=', // misplaced '='
      'SGVs=G8=', // misplaced '='
      'A===', // 3 padding chars invalid
      'AB==', // non-canonical RFC 4648 §3.5 trailing bits (B=1 -> 0b000001 & 0x0f !== 0)
      'SGVsbG9=', // non-canonical RFC 4648 §3.5 trailing bits ('9'=61 -> 0b111101 & 0x03 !== 0)
      'SGVsbG8!', // non-base64 char
      'SGVsbG8\u00e9', // non-ASCII
    ];
    for (const bad of invalidStrings) {
      expect(() => decodeBase64Strict(bad)).toThrow(RangeError);
    }

    // 65537-byte base64 payload (21845 * 3 + 2 = 65537 bytes -> 87384 chars with single '=')
    const oversized = `${'AAAA'.repeat(21_845)}AAA=`;
    expect(() => decodeBase64Strict(oversized)).toThrow(RangeError);
  });

  it('validates offsets, bounds, overlaps, and optional ascending order in validateMemoryChunks', () => {
    // Valid unordered chunks pass when requireOrdered is false/omitted
    const unordered: MemoryChunkDto[] = [
      { offset: 100, dataB64: 'AQ==' },
      { offset: 10, dataB64: 'Ag==' },
    ];
    expect(validateMemoryChunks(unordered)).toHaveLength(2);
    expect(decodeMemoryChunks(unordered)[10]).toBe(2);
    expect(decodeMemoryChunks(unordered)[100]).toBe(1);

    // Out-of-order rejected when requireOrdered: true
    expect(() => validateMemoryChunks(unordered, { requireOrdered: true })).toThrow(RangeError);

    // Adjacent chunks pass with requireOrdered: true
    const adjacent: MemoryChunkDto[] = [
      { offset: 0, dataB64: 'AQI=' }, // 2 bytes [0..2)
      { offset: 2, dataB64: 'Aw==' }, // 1 byte [2..3)
    ];
    expect(validateMemoryChunks(adjacent, { requireOrdered: true })).toHaveLength(2);

    // Overlapping chunks rejected in both modes
    const overlapping: MemoryChunkDto[] = [
      { offset: 10, dataB64: 'AQI=' }, // [10..12)
      { offset: 11, dataB64: 'Aw==' }, // [11..12)
    ];
    expect(() => validateMemoryChunks(overlapping)).toThrow(RangeError);
    expect(() => validateMemoryChunks(overlapping, { requireOrdered: true })).toThrow(RangeError);

    // Invalid container, entries, offsets, and OOB spans
    expect(() => validateMemoryChunks('not-an-array')).toThrow(RangeError);
    expect(() => validateMemoryChunks([null])).toThrow(RangeError);
    expect(() => validateMemoryChunks([[]])).toThrow(RangeError);
    expect(() => validateMemoryChunks([{ offset: -1, dataB64: 'AQ==' }])).toThrow(RangeError);
    expect(() => validateMemoryChunks([{ offset: 65_536, dataB64: 'AQ==' }])).toThrow(RangeError);
    expect(() => validateMemoryChunks([{ offset: 1.5, dataB64: 'AQ==' }])).toThrow(RangeError);
    expect(() => validateMemoryChunks([{ offset: Number.NaN, dataB64: 'AQ==' }])).toThrow(
      RangeError,
    );
    expect(() => validateMemoryChunks([{ offset: 65_535, dataB64: 'AQI=' }])).toThrow(RangeError); // 65535 + 2 > 65536
    expect(() => validateMemoryChunks([{ offset: 0, dataB64: 123 }])).toThrow(RangeError);

    // -0 offset normalization + cloneMemoryChunks isolation
    const withNegZero = [
      Object.assign({ offset: -0, dataB64: 'AQ==' }, { extra: 'strip-me' }),
    ] as unknown as MemoryChunkDto[];
    const validated = validateMemoryChunks(withNegZero, { requireOrdered: true });
    expect(Object.is(validated[0]?.offset, 0)).toBe(true);

    const cloned = cloneMemoryChunks(withNegZero);
    expect(Object.is(cloned[0]?.offset, 0)).toBe(true);
    expect(Object.hasOwn(cloned[0] ?? {}, 'extra')).toBe(false);
    expect(cloned).not.toBe(withNegZero);
    expect(cloned[0]).not.toBe(withNegZero[0]);
  });
});
