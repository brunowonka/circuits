import type { MemoryChunkDto } from './netlist';

/** Total capacity of `mem_rw_64k` (`COMP-035`) in bytes (`64 KiB`). */
export const MEMORY_64K_BYTE_LENGTH = 65_536;

/** Minimum consecutive zero bytes required to split sparse initial memory chunks (`REQ-STOR-007`). */
export const MEMORY_CHUNK_ZERO_SPLIT_THRESHOLD = 16;

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const MAX_BASE64_LENGTH_64K = 87_384; // ceil(65536 / 3) * 4

const BASE64_DECODE_LUT = (() => {
  const lut = new Int8Array(256);
  lut.fill(-1);
  for (let i = 0; i < BASE64_ALPHABET.length; i++) {
    lut[BASE64_ALPHABET.charCodeAt(i)] = i;
  }
  return lut;
})();

export interface ValidatedMemoryChunk {
  readonly offset: number;
  readonly dataB64: string;
  readonly bytes: Uint8Array;
}

export interface ValidateMemoryChunksOptions {
  /** When `true`, enforces strictly ascending non-overlapping chunk offsets (`offset >= prevEnd`). */
  readonly requireOrdered?: boolean;
}

/**
 * Pure TypeScript RFC 4648 base64 encoder (`ARCH-004`: zero DOM or Node buffer APIs).
 */
export function encodeBase64(bytes: Uint8Array): string {
  const len = bytes.byteLength;
  if (len === 0) {
    return '';
  }
  const parts: string[] = [];
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i] ?? 0;
    const hasB1 = i + 1 < len;
    const hasB2 = i + 2 < len;
    const b1 = hasB1 ? (bytes[i + 1] ?? 0) : 0;
    const b2 = hasB2 ? (bytes[i + 2] ?? 0) : 0;

    const triplet = (b0 << 16) | (b1 << 8) | b2;
    const c0 = BASE64_ALPHABET[(triplet >>> 18) & 0x3f] ?? '';
    const c1 = BASE64_ALPHABET[(triplet >>> 12) & 0x3f] ?? '';
    const c2 = hasB1 ? (BASE64_ALPHABET[(triplet >>> 6) & 0x3f] ?? '') : '=';
    const c3 = hasB2 ? (BASE64_ALPHABET[triplet & 0x3f] ?? '') : '=';
    parts.push(c0 + c1 + c2 + c3);
  }
  return parts.join('');
}

/**
 * Pure TypeScript strict RFC 4648 base64 decoder (`ARCH-004`).
 * Rejects empty payloads, whitespace, URL-safe `-`/`_`, unpadded or misplaced `=`,
 * non-canonical RFC 4648 §3.5 padding bits, and decoded lengths outside `1..=65536`.
 */
export function decodeBase64Strict(b64: string): Uint8Array {
  if (typeof b64 !== 'string') {
    throw new RangeError('Base64 payload must be a string.');
  }
  const len = b64.length;
  if (len < 4 || len % 4 !== 0) {
    throw new RangeError(
      `Invalid RFC 4648 base64 length ${len} (must be a non-zero multiple of 4).`,
    );
  }
  if (len > MAX_BASE64_LENGTH_64K) {
    throw new RangeError(
      `Base64 payload length ${len} exceeds maximum 64 KiB encoded length (${MAX_BASE64_LENGTH_64K}).`,
    );
  }

  const lastChar = b64.charCodeAt(len - 1);
  const secondLastChar = b64.charCodeAt(len - 2);
  let padding = 0;
  if (lastChar === 61 /* '=' */) {
    padding = secondLastChar === 61 /* '=' */ ? 2 : 1;
  }

  const outLen = (len / 4) * 3 - padding;
  if (outLen < 1 || outLen > MEMORY_64K_BYTE_LENGTH) {
    throw new RangeError(
      `Decoded base64 length ${outLen} out of bounds (expected 1..=${MEMORY_64K_BYTE_LENGTH}).`,
    );
  }

  const out = new Uint8Array(outLen);
  let outIdx = 0;

  for (let i = 0; i < len; i += 4) {
    const code0 = b64.charCodeAt(i);
    const code1 = b64.charCodeAt(i + 1);
    const code2 = b64.charCodeAt(i + 2);
    const code3 = b64.charCodeAt(i + 3);

    if (code0 > 255 || code1 > 255 || code2 > 255 || code3 > 255) {
      throw new RangeError(`Non-ASCII character in base64 payload at index ${i}.`);
    }

    const v0 = BASE64_DECODE_LUT[code0] ?? -1;
    const v1 = BASE64_DECODE_LUT[code1] ?? -1;
    if (v0 < 0 || v1 < 0) {
      throw new RangeError(`Invalid base64 character at quantum index ${i}.`);
    }

    const isLastQuantum = i + 4 === len;
    if (!isLastQuantum || padding === 0) {
      const v2 = BASE64_DECODE_LUT[code2] ?? -1;
      const v3 = BASE64_DECODE_LUT[code3] ?? -1;
      if (v2 < 0 || v3 < 0) {
        throw new RangeError(`Invalid base64 character or premature padding at index ${i}.`);
      }
      const triplet = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
      out[outIdx] = (triplet >>> 16) & 0xff;
      out[outIdx + 1] = (triplet >>> 8) & 0xff;
      out[outIdx + 2] = triplet & 0xff;
      outIdx += 3;
    } else if (padding === 1) {
      const v2 = BASE64_DECODE_LUT[code2] ?? -1;
      if (v2 < 0) {
        throw new RangeError(`Invalid base64 character in final quantum at index ${i}.`);
      }
      if ((v2 & 0x03) !== 0) {
        throw new RangeError('Non-canonical RFC 4648 trailing padding bits (expected 0).');
      }
      const triplet = (v0 << 18) | (v1 << 12) | (v2 << 6);
      out[outIdx] = (triplet >>> 16) & 0xff;
      out[outIdx + 1] = (triplet >>> 8) & 0xff;
      outIdx += 2;
    } else {
      if ((v1 & 0x0f) !== 0) {
        throw new RangeError('Non-canonical RFC 4648 trailing padding bits (expected 0).');
      }
      const triplet = (v0 << 18) | (v1 << 12);
      out[outIdx] = (triplet >>> 16) & 0xff;
      outIdx += 1;
    }
  }

  return out;
}

/**
 * Encodes a 64 KiB byte buffer into canonical sparse `MemoryChunkDto[]` runs (`REQ-STOR-007`).
 * Splits non-zero runs separated by `>= 16` consecutive `0x00` bytes and returns `[]` for an
 * all-zero buffer.
 */
export function encodeMemoryChunks(bytes: Uint8Array): readonly MemoryChunkDto[] {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== MEMORY_64K_BYTE_LENGTH) {
    throw new RangeError(
      `encodeMemoryChunks requires a ${MEMORY_64K_BYTE_LENGTH}-byte Uint8Array, got ${
        bytes instanceof Uint8Array ? bytes.byteLength : typeof bytes
      }.`,
    );
  }

  const chunks: MemoryChunkDto[] = [];
  let i = 0;
  while (i < MEMORY_64K_BYTE_LENGTH) {
    while (i < MEMORY_64K_BYTE_LENGTH && (bytes[i] ?? 0) === 0) {
      i += 1;
    }
    if (i >= MEMORY_64K_BYTE_LENGTH) {
      break;
    }

    const runStart = i;
    let lastNonZero = i;
    let zeroRun = 0;
    let j = i + 1;

    while (j < MEMORY_64K_BYTE_LENGTH) {
      if ((bytes[j] ?? 0) !== 0) {
        lastNonZero = j;
        zeroRun = 0;
      } else {
        zeroRun += 1;
        if (zeroRun >= MEMORY_CHUNK_ZERO_SPLIT_THRESHOLD) {
          break;
        }
      }
      j += 1;
    }

    chunks.push({
      offset: runStart,
      dataB64: encodeBase64(bytes.subarray(runStart, lastNonZero + 1)),
    });
    i = j + 1;
  }

  return chunks;
}

/**
 * Validates untrusted `initialChunks` payloads against `IPC_PROTOCOL.md §3.3` & `REQ-STOR-007`:
 * plain-object entries, integer `offset` in `0..65535`, strict RFC 4648 `dataB64` decoding to
 * `1..=65536` bytes, `offset + len <= 65536`, and non-overlapping (and optionally ordered) spans.
 */
export function validateMemoryChunks(
  raw: unknown,
  options?: ValidateMemoryChunksOptions,
): readonly ValidatedMemoryChunk[] {
  if (!Array.isArray(raw)) {
    throw new RangeError('initialChunks must be an array.');
  }

  const requireOrdered = options?.requireOrdered === true;
  const validated: ValidatedMemoryChunk[] = [];
  let prevEnd = 0;

  for (let i = 0; i < raw.length; i++) {
    const entry: unknown = raw[i];
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new RangeError(`initialChunks[${i}] must be a plain object.`);
    }

    const record = entry as Record<string, unknown>;
    const rawOffset = record.offset;
    if (
      typeof rawOffset !== 'number' ||
      !Number.isSafeInteger(rawOffset) ||
      rawOffset < 0 ||
      rawOffset > MEMORY_64K_BYTE_LENGTH - 1
    ) {
      throw new RangeError(
        `initialChunks[${i}].offset must be an integer in 0..${MEMORY_64K_BYTE_LENGTH - 1}, got ${String(rawOffset)}.`,
      );
    }
    const offset = rawOffset === 0 ? 0 : rawOffset;

    const rawDataB64 = record.dataB64;
    if (typeof rawDataB64 !== 'string') {
      throw new RangeError(`initialChunks[${i}].dataB64 must be a string.`);
    }

    const bytes = decodeBase64Strict(rawDataB64);
    const end = offset + bytes.byteLength;
    if (end > MEMORY_64K_BYTE_LENGTH) {
      throw new RangeError(
        `initialChunks[${i}] span [${offset}..${end}) exceeds ${MEMORY_64K_BYTE_LENGTH} bytes.`,
      );
    }

    if (requireOrdered) {
      if (offset < prevEnd) {
        throw new RangeError(
          `initialChunks[${i}] offset ${offset} must be >= previous chunk end ${prevEnd}.`,
        );
      }
      prevEnd = end;
    }

    validated.push({
      offset,
      dataB64: rawDataB64,
      bytes,
    });
  }

  if (!requireOrdered && validated.length > 1) {
    const spans = validated
      .map((chunk) => ({ start: chunk.offset, end: chunk.offset + chunk.bytes.byteLength }))
      .sort((a, b) => a.start - b.start);

    for (let i = 1; i < spans.length; i++) {
      const prev = spans[i - 1];
      const curr = spans[i];
      if (prev !== undefined && curr !== undefined && curr.start < prev.end) {
        throw new RangeError(
          `Overlapping memory chunks: [${prev.start}..${prev.end}) and [${curr.start}..${curr.end}).`,
        );
      }
    }
  }

  return validated;
}

/**
 * Decodes validated sparse memory chunks into a fresh `65536`-byte `Uint8Array` (zero-filled
 * everywhere unspecified).
 */
export function decodeMemoryChunks(chunks: readonly MemoryChunkDto[] | undefined): Uint8Array {
  const out = new Uint8Array(MEMORY_64K_BYTE_LENGTH);
  if (chunks === undefined || chunks.length === 0) {
    return out;
  }
  const validated = validateMemoryChunks(chunks);
  for (const chunk of validated) {
    out.set(chunk.bytes, chunk.offset);
  }
  return out;
}

/**
 * Deep-clones `MemoryChunkDto[]` items while normalizing `-0` offsets and stripping extra keys.
 */
export function cloneMemoryChunks(chunks: readonly MemoryChunkDto[]): readonly MemoryChunkDto[] {
  return chunks.map((chunk) => ({
    offset: chunk.offset === 0 ? 0 : chunk.offset,
    dataB64: chunk.dataB64,
  }));
}
