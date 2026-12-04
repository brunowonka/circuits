#!/usr/bin/env node
/**
 * Deterministic generator & assembler for SAMPLE-08 (`simple-cpu-ascii-dot-matrix`).
 *
 * Usage:
 *   node scripts/generate-cpu-sample.mjs          # Writes web/public/samples/simple-cpu-ascii-dot-matrix.json
 *   node scripts/generate-cpu-sample.mjs --check  # Verifies on-disk bundle matches generated output byte-for-byte
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const OUTPUT_PATH = path.join(
  REPO_ROOT,
  'web',
  'public',
  'samples',
  'simple-cpu-ascii-dot-matrix.json',
);

const FIXED_TIMESTAMP = '2026-12-04T00:00:00.000Z';
const MEMORY_64K_BYTE_LENGTH = 65_536;
const MEMORY_CHUNK_ZERO_SPLIT_THRESHOLD = 16;

// ============================================================================
// 1. Canonical RFC 4648 Base64 & Sparse Memory Chunks (parity with memory.ts)
// ============================================================================

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function encodeBase64(bytes) {
  const len = bytes.byteLength;
  if (len === 0) return '';
  const parts = [];
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i] ?? 0;
    const hasB1 = i + 1 < len;
    const hasB2 = i + 2 < len;
    const b1 = hasB1 ? (bytes[i + 1] ?? 0) : 0;
    const b2 = hasB2 ? (bytes[i + 2] ?? 0) : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    const c0 = BASE64_ALPHABET[(triplet >>> 18) & 0x3f];
    const c1 = BASE64_ALPHABET[(triplet >>> 12) & 0x3f];
    const c2 = hasB1 ? BASE64_ALPHABET[(triplet >>> 6) & 0x3f] : '=';
    const c3 = hasB2 ? BASE64_ALPHABET[triplet & 0x3f] : '=';
    parts.push(c0 + c1 + c2 + c3);
  }
  return parts.join('');
}

function encodeMemoryChunks(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== MEMORY_64K_BYTE_LENGTH) {
    throw new RangeError(`Expected ${MEMORY_64K_BYTE_LENGTH}-byte Uint8Array`);
  }
  const chunks = [];
  let i = 0;
  while (i < MEMORY_64K_BYTE_LENGTH) {
    while (i < MEMORY_64K_BYTE_LENGTH && bytes[i] === 0) {
      i += 1;
    }
    if (i >= MEMORY_64K_BYTE_LENGTH) break;

    const runStart = i;
    let lastNonZero = i;
    let zeroRun = 0;
    let j = i + 1;
    while (j < MEMORY_64K_BYTE_LENGTH) {
      if (bytes[j] !== 0) {
        lastNonZero = j;
        zeroRun = 0;
      } else {
        zeroRun += 1;
        if (zeroRun >= MEMORY_CHUNK_ZERO_SPLIT_THRESHOLD) break;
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

// ============================================================================
// 2. Crisp 8x8 Monospace ASCII Font (0x20..0x7E) -> 2x2 Upscaled 16x16 Font
// ============================================================================

/**
 * 95 printable ASCII glyphs (0x20..0x7E), 8 rows x 8 bits MSB-first (bit 7 = col 0).
 */
export const FONT_8X8 = {
  0x20: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], // ' '
  0x21: [0x18, 0x18, 0x18, 0x18, 0x18, 0x00, 0x18, 0x00], // '!'
  0x22: [0x66, 0x66, 0x66, 0x00, 0x00, 0x00, 0x00, 0x00], // '"'
  0x23: [0x36, 0x36, 0x7f, 0x36, 0x7f, 0x36, 0x36, 0x00], // '#'
  0x24: [0x18, 0x3e, 0x60, 0x3c, 0x06, 0x7c, 0x18, 0x00], // '$'
  0x25: [0x62, 0x64, 0x08, 0x10, 0x26, 0x46, 0x00, 0x00], // '%'
  0x26: [0x38, 0x6c, 0x38, 0x76, 0xcc, 0xcc, 0x76, 0x00], // '&'
  0x27: [0x18, 0x18, 0x30, 0x00, 0x00, 0x00, 0x00, 0x00], // '\''
  0x28: [0x0c, 0x18, 0x30, 0x30, 0x30, 0x18, 0x0c, 0x00], // '('
  0x29: [0x30, 0x18, 0x0c, 0x0c, 0x0c, 0x18, 0x30, 0x00], // ')'
  0x2a: [0x00, 0x66, 0x3c, 0xff, 0x3c, 0x66, 0x00, 0x00], // '*'
  0x2b: [0x00, 0x18, 0x18, 0x7e, 0x18, 0x18, 0x00, 0x00], // '+'
  0x2c: [0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x18, 0x30], // ','
  0x2d: [0x00, 0x00, 0x00, 0x7e, 0x00, 0x00, 0x00, 0x00], // '-'
  0x2e: [0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x18, 0x00], // '.'
  0x2f: [0x02, 0x06, 0x0c, 0x18, 0x30, 0x60, 0x40, 0x00], // '/'
  0x30: [0x3c, 0x66, 0x6e, 0x76, 0x66, 0x66, 0x3c, 0x00], // '0'
  0x31: [0x18, 0x38, 0x18, 0x18, 0x18, 0x18, 0x7e, 0x00], // '1'
  0x32: [0x3c, 0x66, 0x06, 0x1c, 0x30, 0x60, 0x7e, 0x00], // '2'
  0x33: [0x3c, 0x66, 0x06, 0x1c, 0x06, 0x66, 0x3c, 0x00], // '3'
  0x34: [0x0c, 0x1c, 0x3c, 0x6c, 0x7e, 0x0c, 0x0c, 0x00], // '4'
  0x35: [0x7e, 0x60, 0x7c, 0x06, 0x06, 0x66, 0x3c, 0x00], // '5'
  0x36: [0x3c, 0x60, 0x60, 0x7c, 0x66, 0x66, 0x3c, 0x00], // '6'
  0x37: [0x7e, 0x06, 0x0c, 0x18, 0x30, 0x30, 0x30, 0x00], // '7'
  0x38: [0x3c, 0x66, 0x66, 0x3c, 0x66, 0x66, 0x3c, 0x00], // '8'
  0x39: [0x3c, 0x66, 0x66, 0x3e, 0x06, 0x06, 0x3c, 0x00], // '9'
  0x3a: [0x00, 0x18, 0x18, 0x00, 0x18, 0x18, 0x00, 0x00], // ':'
  0x3b: [0x00, 0x18, 0x18, 0x00, 0x18, 0x18, 0x30, 0x00], // ';'
  0x3c: [0x0c, 0x18, 0x30, 0x60, 0x30, 0x18, 0x0c, 0x00], // '<'
  0x3d: [0x00, 0x00, 0x7e, 0x00, 0x7e, 0x00, 0x00, 0x00], // '='
  0x3e: [0x30, 0x18, 0x0c, 0x06, 0x0c, 0x18, 0x30, 0x00], // '>'
  0x3f: [0x3c, 0x66, 0x06, 0x0c, 0x18, 0x00, 0x18, 0x00], // '?'
  0x40: [0x3c, 0x66, 0x6e, 0x6a, 0x6e, 0x60, 0x3c, 0x00], // '@'
  0x41: [0x18, 0x3c, 0x66, 0x66, 0x7e, 0x66, 0x66, 0x00], // 'A'
  0x42: [0x7c, 0x66, 0x66, 0x7c, 0x66, 0x66, 0x7c, 0x00], // 'B'
  0x43: [0x3c, 0x66, 0x60, 0x60, 0x60, 0x66, 0x3c, 0x00], // 'C'
  0x44: [0x78, 0x6c, 0x66, 0x66, 0x66, 0x6c, 0x78, 0x00], // 'D'
  0x45: [0x7e, 0x60, 0x60, 0x7c, 0x60, 0x60, 0x7e, 0x00], // 'E'
  0x46: [0x7e, 0x60, 0x60, 0x7c, 0x60, 0x60, 0x60, 0x00], // 'F'
  0x47: [0x3c, 0x66, 0x60, 0x6e, 0x66, 0x66, 0x3e, 0x00], // 'G'
  0x48: [0x66, 0x66, 0x66, 0x7e, 0x66, 0x66, 0x66, 0x00], // 'H'
  0x49: [0x3c, 0x18, 0x18, 0x18, 0x18, 0x18, 0x3c, 0x00], // 'I'
  0x4a: [0x1e, 0x0c, 0x0c, 0x0c, 0x6c, 0x6c, 0x38, 0x00], // 'J'
  0x4b: [0x66, 0x6c, 0x78, 0x70, 0x78, 0x6c, 0x66, 0x00], // 'K'
  0x4c: [0x60, 0x60, 0x60, 0x60, 0x60, 0x60, 0x7e, 0x00], // 'L'
  0x4d: [0x63, 0x77, 0x7f, 0x6b, 0x63, 0x63, 0x63, 0x00], // 'M'
  0x4e: [0x66, 0x76, 0x7e, 0x7e, 0x6e, 0x66, 0x66, 0x00], // 'N'
  0x4f: [0x3c, 0x66, 0x66, 0x66, 0x66, 0x66, 0x3c, 0x00], // 'O'
  0x50: [0x7c, 0x66, 0x66, 0x7c, 0x60, 0x60, 0x60, 0x00], // 'P'
  0x51: [0x3c, 0x66, 0x66, 0x66, 0x6a, 0x6c, 0x36, 0x00], // 'Q'
  0x52: [0x7c, 0x66, 0x66, 0x7c, 0x6c, 0x66, 0x66, 0x00], // 'R'
  0x53: [0x3c, 0x66, 0x60, 0x3c, 0x06, 0x66, 0x3c, 0x00], // 'S'
  0x54: [0x7e, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x00], // 'T'
  0x55: [0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x3c, 0x00], // 'U'
  0x56: [0x66, 0x66, 0x66, 0x66, 0x66, 0x3c, 0x18, 0x00], // 'V'
  0x57: [0x63, 0x63, 0x63, 0x6b, 0x7f, 0x77, 0x63, 0x00], // 'W'
  0x58: [0x66, 0x66, 0x3c, 0x18, 0x3c, 0x66, 0x66, 0x00], // 'X'
  0x59: [0x66, 0x66, 0x66, 0x3c, 0x18, 0x18, 0x18, 0x00], // 'Y'
  0x5a: [0x7e, 0x06, 0x0c, 0x18, 0x30, 0x60, 0x7e, 0x00], // 'Z'
  0x5b: [0x3c, 0x30, 0x30, 0x30, 0x30, 0x30, 0x3c, 0x00], // '['
  0x5c: [0x40, 0x60, 0x30, 0x18, 0x0c, 0x06, 0x02, 0x00], // '\\'
  0x5d: [0x3c, 0x0c, 0x0c, 0x0c, 0x0c, 0x0c, 0x3c, 0x00], // ']'
  0x5e: [0x18, 0x3c, 0x66, 0x00, 0x00, 0x00, 0x00, 0x00], // '^'
  0x5f: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x7e, 0x00], // '_'
  0x60: [0x30, 0x18, 0x0c, 0x00, 0x00, 0x00, 0x00, 0x00], // '`'
  0x61: [0x00, 0x00, 0x3c, 0x06, 0x3e, 0x66, 0x3e, 0x00], // 'a'
  0x62: [0x60, 0x60, 0x7c, 0x66, 0x66, 0x66, 0x7c, 0x00], // 'b'
  0x63: [0x00, 0x00, 0x3c, 0x66, 0x60, 0x66, 0x3c, 0x00], // 'c'
  0x64: [0x06, 0x06, 0x3e, 0x66, 0x66, 0x66, 0x3e, 0x00], // 'd'
  0x65: [0x00, 0x00, 0x3c, 0x66, 0x7e, 0x60, 0x3c, 0x00], // 'e'
  0x66: [0x1c, 0x30, 0x30, 0x7c, 0x30, 0x30, 0x30, 0x00], // 'f'
  0x67: [0x00, 0x00, 0x3e, 0x66, 0x66, 0x3e, 0x06, 0x3c], // 'g'
  0x68: [0x60, 0x60, 0x7c, 0x66, 0x66, 0x66, 0x66, 0x00], // 'h'
  0x69: [0x18, 0x00, 0x38, 0x18, 0x18, 0x18, 0x3c, 0x00], // 'i'
  0x6a: [0x0c, 0x00, 0x1c, 0x0c, 0x0c, 0x6c, 0x38, 0x00], // 'j'
  0x6b: [0x60, 0x60, 0x66, 0x6c, 0x78, 0x6c, 0x66, 0x00], // 'k'
  0x6c: [0x38, 0x18, 0x18, 0x18, 0x18, 0x18, 0x3c, 0x00], // 'l'
  0x6d: [0x00, 0x00, 0x66, 0x7f, 0x6b, 0x6b, 0x63, 0x00], // 'm'
  0x6e: [0x00, 0x00, 0x7c, 0x66, 0x66, 0x66, 0x66, 0x00], // 'n'
  0x6f: [0x00, 0x00, 0x3c, 0x66, 0x66, 0x66, 0x3c, 0x00], // 'o'
  0x70: [0x00, 0x00, 0x7c, 0x66, 0x66, 0x7c, 0x60, 0x60], // 'p'
  0x71: [0x00, 0x00, 0x3e, 0x66, 0x66, 0x3e, 0x06, 0x06], // 'q'
  0x72: [0x00, 0x00, 0x7c, 0x66, 0x60, 0x60, 0x60, 0x00], // 'r'
  0x73: [0x00, 0x00, 0x3e, 0x60, 0x3c, 0x06, 0x7c, 0x00], // 's'
  0x74: [0x30, 0x30, 0x7c, 0x30, 0x30, 0x30, 0x1c, 0x00], // 't'
  0x75: [0x00, 0x00, 0x66, 0x66, 0x66, 0x66, 0x3e, 0x00], // 'u'
  0x76: [0x00, 0x00, 0x66, 0x66, 0x66, 0x3c, 0x18, 0x00], // 'v'
  0x77: [0x00, 0x00, 0x63, 0x6b, 0x7f, 0x3e, 0x36, 0x00], // 'w'
  0x78: [0x00, 0x00, 0x66, 0x3c, 0x18, 0x3c, 0x66, 0x00], // 'x'
  0x79: [0x00, 0x00, 0x66, 0x66, 0x3e, 0x06, 0x3c, 0x00], // 'y'
  0x7a: [0x00, 0x00, 0x7e, 0x0c, 0x18, 0x30, 0x7e, 0x00], // 'z'
  0x7b: [0x1c, 0x30, 0x30, 0x60, 0x30, 0x30, 0x1c, 0x00], // '{'
  0x7c: [0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x00], // '|'
  0x7d: [0x38, 0x0c, 0x0c, 0x06, 0x0c, 0x0c, 0x38, 0x00], // '}'
  0x7e: [0x00, 0x00, 0x32, 0x7c, 0x4c, 0x00, 0x00, 0x00], // '~'
};

function expandNibble2x(nibble) {
  let out = 0;
  for (let b = 0; b < 4; b++) {
    if ((nibble >> b) & 1) {
      out |= 0b11 << (b * 2);
    }
  }
  return out;
}

/**
 * Upscales an 8x8 glyph (8 bytes) cleanly 2x2 into 32 bytes (16 rows x 2 bytes/row, MSB-first).
 */
export function upscaleGlyph8x8To16x16(rows8) {
  const out = new Uint8Array(32);
  for (let r = 0; r < 8; r++) {
    const rowByte = rows8[r] ?? 0;
    const hiByte = expandNibble2x((rowByte >>> 4) & 0x0f);
    const loByte = expandNibble2x(rowByte & 0x0f);
    out[r * 4 + 0] = hiByte;
    out[r * 4 + 1] = loByte;
    out[r * 4 + 2] = hiByte;
    out[r * 4 + 3] = loByte;
  }
  return out;
}

// ============================================================================
// 3. 16-Bit CPU Assembler (IR[7:5]=op, [4:3]=rd/cond/port, [2:1]=rs, [0]=imm)
// ============================================================================

const OP = {
  LDI: 0,
  ALU: 1,
  LDM: 2,
  STM: 3,
  LDF: 4,
  IN: 5,
  OUT: 6,
  BR: 7,
};

const ALU_OP = {
  ADD: 0,
  SUB: 1,
  ROL: 2,
  ROR: 3,
  AND: 4,
  OR: 5,
  XOR: 6,
  NEG: 7,
};

const COND = {
  ALWAYS: 0,
  Z: 1,
  NZ: 2,
  C: 3,
};

const PORT = {
  MAR_HI: 0,
  DOT_XY: 1,
  DOT_PIX: 2,
  DOT_CLR: 3,
};

const REG = { R0: 0, R1: 1, R2: 2, R3: 3 };

function encodeInstr(op, rdOrCondOrPort, rs, immMode, imm8) {
  const ir =
    ((op & 0x07) << 5) |
    ((rdOrCondOrPort & 0x03) << 3) |
    ((rs & 0x03) << 1) |
    (immMode & 0x01);
  return [ir & 0xff, imm8 & 0xff];
}

export function assembleProgram() {
  const bytes = [];
  const emit = (op, a, b, immMode, imm8) => {
    const [b0, b1] = encodeInstr(op, a, b, immMode, imm8);
    bytes.push(b0, b1);
  };

  // Boot Preamble (0x00..0x05)
  emit(OP.LDI, REG.R0, 0, 0, 0x00); // 0x00: LDI R0, 0
  emit(OP.STM, 0, REG.R0, 0, 0x00); // 0x02: STM [0x00], R0 (last_char = 0)
  emit(OP.STM, 0, REG.R0, 0, 0x01); // 0x04: STM [0x01], R0 (render_count = 0)

  // poll_loop (0x06..0x0D)
  const ADDR_POLL_LOOP = bytes.length; // 0x06
  emit(OP.IN, REG.R0, 0, 0, 0x00); // 0x06: IN R0
  emit(OP.LDM, REG.R1, 0, 0, 0x00); // 0x08: LDM R1, [0x00]
  emit(OP.ALU, REG.R1, REG.R0, 0, ALU_OP.SUB); // 0x0A: SUB R1, R0
  emit(OP.BR, COND.Z, 0, 0, ADDR_POLL_LOOP); // 0x0C: BR Z, poll_loop

  // on_new_char (0x0E..0x1B)
  emit(OP.STM, 0, REG.R0, 0, 0x00); // 0x0E: STM [0x00], R0
  emit(OP.LDM, REG.R1, 0, 0, 0x01); // 0x10: LDM R1, [0x01]
  emit(OP.ALU, REG.R1, 0, 1, 0x01); // 0x12: ADDI R1, 1
  emit(OP.STM, 0, REG.R1, 0, 0x01); // 0x14: STM [0x01], R1
  emit(OP.OUT, PORT.MAR_HI, REG.R0, 0, 0x00); // 0x16: OUT MAR_HI, R0
  emit(OP.LDI, REG.R2, 0, 0, 0x00); // 0x18: LDI R2, 0 (DOT_XY)
  emit(OP.LDI, REG.R3, 0, 0, 0x00); // 0x1A: LDI R3, 0 (byte_idx)

  // byte_loop (0x1C..0x63)
  const ADDR_BYTE_LOOP = bytes.length; // 0x1C
  emit(OP.LDF, REG.R1, REG.R3, 0, 0x00); // 0x1C: LDF R1, R3
  emit(OP.ALU, REG.R3, 0, 1, 0x01); // 0x1E: ADDI R3, 1
  for (let bit = 0; bit < 8; bit++) {
    emit(OP.OUT, PORT.DOT_XY, REG.R2, 0, 0x00); // OUT DOT_XY, R2
    emit(OP.OUT, PORT.DOT_PIX, REG.R1, 0, 0x00); // OUT DOT_PIX, R1 (val = R1[7])
    emit(OP.ALU, REG.R1, 0, 0, ALU_OP.ROL); // ROL R1
    emit(OP.ALU, REG.R2, 0, 1, 0x01); // ADDI R2, 1
  }
  emit(OP.BR, COND.NZ, 0, 0, ADDR_BYTE_LOOP); // BR !Z, byte_loop
  emit(OP.BR, COND.ALWAYS, 0, 0, ADDR_POLL_LOOP); // BR Always, poll_loop

  if (bytes.length !== 100) {
    throw new Error(`Expected 100-byte program (50 instructions), got ${bytes.length}`);
  }
  return Uint8Array.from(bytes);
}

function buildProgFontRomImage() {
  const rom = new Uint8Array(MEMORY_64K_BYTE_LENGTH);
  rom.set(assembleProgram(), 0x0000);

  let count = 0;
  for (let code = 0x20; code <= 0x7e; code++) {
    const glyph8 = FONT_8X8[code];
    if (!glyph8 || glyph8.length !== 8) {
      throw new Error(`Missing or invalid 8x8 font glyph for 0x${code.toString(16)}`);
    }
    rom.set(upscaleGlyph8x8To16x16(glyph8), code << 8);
    count += 1;
  }
  if (count !== 95) {
    throw new Error(`Expected 95 printable glyphs, got ${count}`);
  }
  return rom;
}

// ============================================================================
// 4. Component Pin Catalog & Geometry Helpers (mirrors catalog.ts)
// ============================================================================

function makeBitPins(prefix, startY, localX, count = 8) {
  const out = [];
  for (let i = 0; i < count; i++) {
    out.push({ name: `${prefix}${i}`, localX, localY: startY + i });
  }
  return out;
}

function makeNamedPins(names, startY, localX) {
  return names.map((name, i) => ({ name, localX, localY: startY + i }));
}

const CATALOG = {
  io_clock: { w: 2, h: 2, pins: [{ name: 'out', localX: 2, localY: 1 }] },
  io_button: { w: 2, h: 2, pins: [{ name: 'out', localX: 2, localY: 1 }] },
  io_const_1: { w: 2, h: 2, pins: [{ name: 'out', localX: 2, localY: 1 }] },
  gate_not: {
    w: 2,
    h: 2,
    pins: [
      { name: 'in', localX: 0, localY: 1 },
      { name: 'out', localX: 2, localY: 1 },
    ],
  },
  gate_and: {
    w: 3,
    h: 2,
    pins: [
      { name: 'a', localX: 0, localY: 0 },
      { name: 'b', localX: 0, localY: 2 },
      { name: 'out', localX: 3, localY: 1 },
    ],
  },
  gate_or: {
    w: 3,
    h: 2,
    pins: [
      { name: 'a', localX: 0, localY: 0 },
      { name: 'b', localX: 0, localY: 2 },
      { name: 'out', localX: 3, localY: 1 },
    ],
  },
  gate_and_4: {
    w: 3,
    h: 5,
    pins: [...makeBitPins('in', 1, 0, 4), { name: 'out', localX: 3, localY: 2 }],
  },
  seq_ring_4: {
    w: 4,
    h: 6,
    pins: [
      { name: 'clk', localX: 0, localY: 1 },
      { name: 'halt', localX: 0, localY: 3 },
      { name: 'rst', localX: 0, localY: 4 },
      ...makeBitPins('t', 1, 4, 4),
    ],
  },
  seq_pc_8: {
    w: 5,
    h: 14,
    pins: [
      ...makeBitPins('d', 1, 0, 8),
      ...makeNamedPins(['load', 'inc', 'clk', 'rst'], 10, 0),
      ...makeBitPins('q', 1, 5, 8),
      { name: 'cout', localX: 5, localY: 11 },
    ],
  },
  seq_reg_8: {
    w: 5,
    h: 13,
    pins: [
      ...makeBitPins('d', 1, 0, 8),
      ...makeNamedPins(['we', 'clk', 'rst'], 10, 0),
      ...makeBitPins('q', 1, 5, 8),
    ],
  },
  seq_reg_4: {
    w: 5,
    h: 9,
    pins: [
      ...makeBitPins('d', 1, 0, 4),
      ...makeNamedPins(['we', 'clk', 'rst'], 6, 0),
      ...makeBitPins('q', 1, 5, 4),
    ],
  },
  seq_regfile_4x8: {
    w: 7,
    h: 22,
    pins: [
      ...makeBitPins('din', 1, 0, 8),
      ...makeBitPins('wa', 10, 0, 2),
      { name: 'we', localX: 0, localY: 12 },
      ...makeBitPins('ra', 14, 0, 2),
      ...makeBitPins('rb', 17, 0, 2),
      ...makeNamedPins(['clk', 'rst'], 20, 0),
      ...makeBitPins('qa', 1, 7, 8),
      ...makeBitPins('qb', 10, 7, 8),
    ],
  },
  mux_2to1_4: {
    w: 4,
    h: 12,
    pins: [
      ...makeBitPins('a', 1, 0, 4),
      ...makeBitPins('b', 6, 0, 4),
      { name: 'sel', localX: 0, localY: 11 },
      ...makeBitPins('out', 4, 4, 4),
    ],
  },
  mux_2to1_8: {
    w: 4,
    h: 20,
    pins: [
      ...makeBitPins('a', 1, 0, 8),
      ...makeBitPins('b', 10, 0, 8),
      { name: 'sel', localX: 0, localY: 19 },
      ...makeBitPins('out', 6, 4, 8),
    ],
  },
  mux_4to1_1: {
    w: 3,
    h: 8,
    pins: [
      ...makeNamedPins(['a', 'b', 'c', 'd'], 1, 0),
      ...makeNamedPins(['sel0', 'sel1'], 6, 0),
      { name: 'out', localX: 3, localY: 4 },
    ],
  },
  mux_4to1_8: {
    w: 5,
    h: 39,
    pins: [
      ...makeBitPins('a', 1, 0, 8),
      ...makeBitPins('b', 10, 0, 8),
      ...makeBitPins('c', 19, 0, 8),
      ...makeBitPins('d', 28, 0, 8),
      ...makeNamedPins(['sel0', 'sel1'], 37, 0),
      ...makeBitPins('out', 15, 5, 8),
    ],
  },
  mux_8to1_1: {
    w: 4,
    h: 13,
    pins: [
      ...makeBitPins('in', 1, 0, 8),
      ...makeNamedPins(['sel0', 'sel1', 'sel2'], 10, 0),
      { name: 'out', localX: 4, localY: 5 },
    ],
  },
  dec_2to4: {
    w: 4,
    h: 6,
    pins: [
      { name: 'sel0', localX: 0, localY: 2 },
      { name: 'sel1', localX: 0, localY: 3 },
      { name: 'en', localX: 0, localY: 5 },
      ...makeBitPins('y', 1, 4, 4),
    ],
  },
  dec_3to8: {
    w: 4,
    h: 10,
    pins: [
      ...makeNamedPins(['sel0', 'sel1', 'sel2'], 3, 0),
      { name: 'en', localX: 0, localY: 8 },
      ...makeBitPins('y', 1, 4, 8),
    ],
  },
  arith_alu_8: {
    w: 6,
    h: 22,
    pins: [
      ...makeBitPins('a', 1, 0, 8),
      ...makeBitPins('b', 10, 0, 8),
      ...makeBitPins('op', 19, 0, 3),
      ...makeBitPins('out', 5, 6, 8),
      ...makeNamedPins(['zero', 'carry', 'neg', 'ovf'], 14, 6),
    ],
  },
  mem_rw_64k: {
    w: 7,
    h: 30,
    pins: [
      ...makeBitPins('a', 1, 0, 16),
      ...makeBitPins('din', 18, 0, 8),
      ...makeNamedPins(['rw', 'clk'], 27, 0),
      ...makeBitPins('dout', 10, 7, 8),
    ],
  },
  io_ascii_input: {
    w: 5,
    h: 9,
    pins: makeBitPins('out', 1, 5, 8),
  },
  io_dot_matrix_16: {
    w: 14,
    h: 14,
    pins: [...makeBitPins('a', 1, 0, 8), ...makeNamedPins(['val', 'clk', 'rst'], 10, 0)],
  },
  anno_tunnel: {
    w: 2,
    h: 2,
    pins: [{ name: 'io', localX: 0, localY: 1 }],
  },
};

function getWorldPins(comp) {
  const spec = CATALOG[comp.typeId];
  if (!spec) return [];
  const w = spec.w;
  const h = spec.h;
  return spec.pins.map((pin) => {
    let rx;
    let ry;
    switch (comp.rotation) {
      case 0:
        rx = pin.localX;
        ry = pin.localY;
        break;
      case 90:
        rx = h - pin.localY;
        ry = pin.localX;
        break;
      case 180:
        rx = w - pin.localX;
        ry = h - pin.localY;
        break;
      case 270:
        rx = pin.localY;
        ry = w - pin.localX;
        break;
      default:
        throw new Error(`Invalid rotation ${comp.rotation}`);
    }
    return { name: pin.name, x: comp.x + rx, y: comp.y + ry };
  });
}

// ============================================================================
// 5. Schematic Builder & Conflict-Free Orthogonal Routing Helpers
// ============================================================================

function createSchematicBuilder() {
  let nextCompId = 1;
  let nextWireId = 1;
  const components = [];
  const wires = [];

  function addComp(typeId, x, y, label = '', params = {}, rotation = 0) {
    const id = nextCompId++;
    const comp = { id, typeId, x, y, rotation, label, params };
    components.push(comp);
    const pinMap = {};
    for (const p of getWorldPins(comp)) {
      pinMap[p.name] = { x: p.x, y: p.y };
    }
    return { comp, pins: pinMap };
  }

  function addBox(x, y, width, height, label, lineStyle = 'dashed') {
    return addComp('anno_box', x, y, label, { width, height, lineStyle }, 0);
  }

  function addLabel(x, y, label, fontSize = 'sm') {
    return addComp('anno_label', x, y, label, { fontSize }, 0);
  }

  function addInlineNote(x, y, width, height, label, text, lineStyle = 'solid', fontSize = 'sm') {
    return addComp('anno_inline_note', x, y, label, { width, height, lineStyle, fontSize, text }, 0);
  }

  function addWire(x1, y1, x2, y2) {
    if (x1 === x2 && y1 === y2) return;
    if (x1 !== x2 && y1 !== y2) {
      throw new Error(`Non-orthogonal wire (${x1},${y1}) -> (${x2},${y2})`);
    }
    wires.push({ id: `w${nextWireId++}`, x1, y1, x2, y2, bitWidth: 1 });
  }

  function routePoly(points) {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      addWire(a.x, a.y, b.x, b.y);
    }
  }

  function routeZ(p1, p2, xMid) {
    if (p1.y === p2.y || p1.x === p2.x) {
      addWire(p1.x, p1.y, p2.x, p2.y);
      return;
    }
    routePoly([p1, { x: xMid, y: p1.y }, { x: xMid, y: p2.y }, p2]);
  }

  function routeMonotonicBus(leftPins, rightPins, xChannelStart) {
    const n = leftPins.length;
    if (rightPins.length !== n) {
      throw new Error(`Bus length mismatch: ${n} vs ${rightPins.length}`);
    }

    const usedHoriz = new Map();
    const isHorizFree = (y, xA, xB) => {
      const lo = Math.min(xA, xB);
      const hi = Math.max(xA, xB);
      const list = usedHoriz.get(y);
      if (!list) return true;
      for (const seg of list) {
        if (lo < seg.hi && hi > seg.lo) return false;
      }
      return true;
    };
    const markHoriz = (y, xA, xB) => {
      const lo = Math.min(xA, xB);
      const hi = Math.max(xA, xB);
      if (hi <= lo) return;
      const list = usedHoriz.get(y) ?? [];
      list.push({ lo, hi });
      usedHoriz.set(y, list);
    };

    const order = Array.from({ length: n }, (_, i) => i);
    const usedChannels = new Set();
    const routed = new Array(n).fill(null);

    for (const i of order) {
      const lp = leftPins[i];
      const rp = rightPins[i];
      if (lp.y === rp.y) {
        const blockedByOtherPin =
          leftPins.some((p, j) => j !== i && p.y === lp.y && p.x > lp.x && p.x < rp.x) ||
          rightPins.some((p, j) => j !== i && p.y === lp.y && p.x > lp.x && p.x < rp.x);
        if (!blockedByOtherPin && isHorizFree(lp.y, lp.x, rp.x)) {
          routed[i] = [lp, rp];
          markHoriz(lp.y, lp.x, rp.x);
        }
      }
    }

    const remaining = order.filter((i) => routed[i] === null);
    remaining.sort((a, b) => {
      const da = rightPins[a].y - leftPins[a].y;
      const db = rightPins[b].y - leftPins[b].y;
      if (da >= 0 && db < 0) return -1;
      if (da < 0 && db >= 0) return 1;
      return a - b;
    });

    for (const i of remaining) {
      const lp = leftPins[i];
      const rp = rightPins[i];
      const goingDown = rp.y > lp.y;
      let chosenX = null;

      const candidates = [];
      for (let k = 0; k < n + 4; k++) {
        candidates.push(goingDown ? xChannelStart + (n - 1 - k) : xChannelStart + k);
      }

      for (const xm of candidates) {
        if (usedChannels.has(xm)) continue;
        if (xm <= lp.x || xm >= rp.x) continue;
        if (isHorizFree(lp.y, lp.x, xm) && isHorizFree(rp.y, xm, rp.x)) {
          chosenX = xm;
          break;
        }
      }

      if (chosenX === null) {
        for (let xm = lp.x + 1; xm < rp.x; xm++) {
          if (usedChannels.has(xm)) continue;
          if (isHorizFree(lp.y, lp.x, xm) && isHorizFree(rp.y, xm, rp.x)) {
            chosenX = xm;
            break;
          }
        }
      }

      if (chosenX === null) {
        throw new Error(
          `Failed to route bit ${i} (${lp.x},${lp.y}) -> (${rp.x},${rp.y}) around xChannelStart=${xChannelStart}`,
        );
      }

      usedChannels.add(chosenX);
      markHoriz(lp.y, lp.x, chosenX);
      markHoriz(rp.y, chosenX, rp.x);
      routed[i] = [lp, { x: chosenX, y: lp.y }, { x: chosenX, y: rp.y }, rp];
    }

    for (const poly of routed) {
      routePoly(poly);
    }
  }

  function addTunnelBus(labels, targetPins, side, xColNear, yStart, xChannelBase) {
    const count = labels.length;
    if (targetPins.length !== count) {
      throw new Error(`Tunnel bus count mismatch: ${count} vs ${targetPins.length}`);
    }
    const tunnelPins = [];
    for (let i = 0; i < count; i++) {
      const isColB = i % 2 === 1;
      const rowIdx = Math.floor(i / 2);
      const tx =
        side === 'east' ? (isColB ? xColNear + 6 : xColNear) : isColB ? xColNear - 6 : xColNear;
      const ty = yStart + rowIdx * 3 + (isColB ? 1 : 0);
      const rot = side === 'east' ? 0 : 180;
      const t = addComp('anno_tunnel', tx, ty, labels[i], {}, rot);
      tunnelPins.push(t.pins.io);
    }
    routeMonotonicBus(
      side === 'east' ? targetPins : tunnelPins,
      side === 'east' ? tunnelPins : targetPins,
      xChannelBase,
    );
    return tunnelPins;
  }

  /**
   * Compact 3-column staggered tunnel bank (`3u` vertical pitch per col, straight horizontal wires).
   * Fits any 8-bit bus (`1u` pin pitch) inside `16u` width x `9u` height!
   */
  function addTunnelBank3Col(labels, targetPins, side) {
    const count = labels.length;
    if (targetPins.length !== count) {
      throw new Error(`3-col tunnel bank mismatch: ${count} vs ${targetPins.length}`);
    }
    for (let i = 0; i < count; i++) {
      const p = targetPins[i];
      const col = i % 3;
      const offset = 4 + col * 6;
      const tx = side === 'west' ? p.x - offset : p.x + offset - 2;
      const ty = p.y - 1;
      const rot = side === 'west' ? 180 : 0;
      const t = addComp('anno_tunnel', tx, ty, labels[i], {}, rot);
      addWire(p.x, p.y, t.pins.io.x, t.pins.io.y);
    }
  }

  function addSingleTunnels(specs, side, tx) {
    for (const spec of specs) {
      const ty = spec.y ?? spec.pin.y - 1;
      const rot = side === 'east' ? 0 : 180;
      const t = addComp('anno_tunnel', tx, ty, spec.label, {}, rot);
      const tPin = t.pins.io;
      if (spec.xMid !== undefined) {
        routeZ(
          side === 'east' ? spec.pin : tPin,
          side === 'east' ? tPin : spec.pin,
          spec.xMid,
        );
      } else {
        addWire(spec.pin.x, spec.pin.y, tPin.x, tPin.y);
      }
    }
  }

  return {
    components,
    wires,
    addComp,
    addBox,
    addLabel,
    addInlineNote,
    addWire,
    routePoly,
    routeZ,
    addTunnelBus,
    addTunnelBank3Col,
    routeMonotonicBus,
    addSingleTunnels,
  };
}

// ============================================================================
// 6. Self-Validator (Zero Overlaps, Zero Mid-Wire Pin Crossings, Box Bounds)
// ============================================================================

function validateSchematicGeometry(components, wires) {
  const errors = [];

  for (const c of components) {
    if (c.typeId === 'anno_tunnel' && c.label.trim().length === 0) {
      errors.push(`Tunnel #${c.id} has empty label`);
    }
    if (c.typeId === 'anno_box' || c.typeId === 'anno_inline_note') {
      if (c.rotation !== 0) errors.push(`${c.typeId} #${c.id} rotation !== 0`);
      const w = c.params.width;
      const h = c.params.height;
      if (!Number.isInteger(w) || w < 5 || w > 100 || !Number.isInteger(h) || h < 5 || h > 100) {
        errors.push(`${c.typeId} #${c.id} invalid dims ${w}x${h}`);
      }
    }
    if (c.typeId === 'anno_label' && c.rotation !== 0) {
      errors.push(`anno_label #${c.id} rotation !== 0`);
    }
  }

  const horizByY = new Map();
  const vertByX = new Map();
  for (const w of wires) {
    if (w.x1 !== w.x2 && w.y1 !== w.y2) {
      errors.push(`Non-orthogonal wire ${w.id}`);
      continue;
    }
    if (w.y1 === w.y2) {
      const start = Math.min(w.x1, w.x2);
      const end = Math.max(w.x1, w.x2);
      if (end <= start) {
        errors.push(`Zero-length wire ${w.id}`);
        continue;
      }
      const b = horizByY.get(w.y1) ?? [];
      b.push({ id: w.id, start, end });
      horizByY.set(w.y1, b);
    } else {
      const start = Math.min(w.y1, w.y2);
      const end = Math.max(w.y1, w.y2);
      if (end <= start) {
        errors.push(`Zero-length wire ${w.id}`);
        continue;
      }
      const b = vertByX.get(w.x1) ?? [];
      b.push({ id: w.id, start, end });
      vertByX.set(w.x1, b);
    }
  }

  const checkBucket = (axis, buckets) => {
    for (const [coord, segs] of buckets) {
      segs.sort((a, b) => a.start - b.start || a.end - b.end);
      let prev = segs[0];
      for (let i = 1; i < segs.length; i++) {
        const cur = segs[i];
        if (cur.start < prev.end) {
          errors.push(
            `Wire overlap on ${axis}=${coord}: ${prev.id}[${prev.start},${prev.end}] vs ${cur.id}[${cur.start},${cur.end}]`,
          );
        }
        if (cur.end > prev.end) prev = cur;
      }
    }
  };
  checkBucket('y', horizByY);
  checkBucket('x', vertByX);

  const pinAtCoord = new Map();
  const pinsByY = new Map();
  const pinsByX = new Map();
  for (const comp of components) {
    for (const pin of getWorldPins(comp)) {
      const key = `${pin.x},${pin.y}`;
      const existing = pinAtCoord.get(key);
      if (existing) {
        errors.push(
          `Pin collision at (${key}): #${existing.compId}.${existing.name} vs #${comp.id}.${pin.name}`,
        );
      } else {
        pinAtCoord.set(key, { compId: comp.id, name: pin.name });
      }
      const row = pinsByY.get(pin.y) ?? [];
      row.push({ coord: pin.x, compId: comp.id, name: pin.name });
      pinsByY.set(pin.y, row);
      const col = pinsByX.get(pin.x) ?? [];
      col.push({ coord: pin.y, compId: comp.id, name: pin.name });
      pinsByX.set(pin.x, col);
    }
  }

  for (const w of wires) {
    if (w.y1 === w.y2) {
      const minX = Math.min(w.x1, w.x2);
      const maxX = Math.max(w.x1, w.x2);
      for (const pin of pinsByY.get(w.y1) ?? []) {
        if (pin.coord > minX && pin.coord < maxX) {
          errors.push(
            `Mid-wire crossing ${w.id} [(${w.x1},${w.y1})->(${w.x2},${w.y2})] across #${pin.compId}.${pin.name}@(${pin.coord},${w.y1})`,
          );
        }
      }
    } else {
      const minY = Math.min(w.y1, w.y2);
      const maxY = Math.max(w.y1, w.y2);
      for (const pin of pinsByX.get(w.x1) ?? []) {
        if (pin.coord > minY && pin.coord < maxY) {
          errors.push(
            `Mid-wire crossing ${w.id} [(${w.x1},${w.y1})->(${w.x2},${w.y2})] across #${pin.compId}.${pin.name}@(${w.x1},${pin.coord})`,
          );
        }
      }
    }
  }

  const physical = components.filter((c) => CATALOG[c.typeId] !== undefined);
  for (let i = 0; i < physical.length; i++) {
    const a = physical[i];
    const sa = CATALOG[a.typeId];
    const aw = a.rotation === 90 || a.rotation === 270 ? sa.h : sa.w;
    const ah = a.rotation === 90 || a.rotation === 270 ? sa.w : sa.h;
    for (let j = i + 1; j < physical.length; j++) {
      const c = physical[j];
      const sc = CATALOG[c.typeId];
      const cw = c.rotation === 90 || c.rotation === 270 ? sc.h : sc.w;
      const ch = c.rotation === 90 || c.rotation === 270 ? sc.w : sc.h;
      if (a.x < c.x + cw && a.x + aw > c.x && a.y < c.y + ch && a.y + ah > c.y) {
        errors.push(
          `Component overlap: #${a.id}(${a.typeId} "${a.label}")@[${a.x}..${a.x + aw},${a.y}..${a.y + ah}] vs #${c.id}(${c.typeId} "${c.label}")@[${c.x}..${c.x + cw},${c.y}..${c.y + ch}]`,
        );
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `Schematic geometry validation failed (${errors.length}):\n  - ${errors.join('\n  - ')}`,
    );
  }
}

// ============================================================================
// 7. CPU Schematic Assembly (5 Functional Boxes + Inline Reference Card)
// ============================================================================

export function buildCpuSchematicBundle() {
  const b = createSchematicBuilder();
  const romImage = buildProgFontRomImage();
  const romChunks = encodeMemoryChunks(romImage);

  // --------------------------------------------------------------------------
  // Organizational Boxes (5 regions, all rotation: 0, width/height in 5..=100)
  // --------------------------------------------------------------------------
  b.addBox(2, 2, 46, 25, 'Clock, Reset & 4-Phase Control', 'dashed');
  b.addBox(50, 2, 100, 58, 'Program Counter & 64 KiB ROM', 'dashed');
  b.addBox(152, 2, 100, 86, 'ALU, Register File & Writeback', 'dashed');
  b.addBox(2, 29, 46, 52, 'Data RAM (64 KiB R/W)', 'dashed');
  b.addBox(50, 62, 100, 44, 'I/O Ports & 16x16 Dot Matrix', 'solid');

  // ISA / Memory / Port Reference Card (outside all 5 anno_boxes)
  const isaReferenceText = [
    '16-BIT ISA: IR[7:5]=op | [4:3]=rd/cond/port | [2:1]=rs | [0]=imm; IMM=imm8',
    '000 LDI Rd,imm8   : Rd <- IMM               | 100 LDF Rd,Rs   : Rd <- ROM[MAR_HI:Rs]',
    '001 ALU Rd,Rs/imm : Rd <- ALU(Rd,Rs/IMM)    | 101 IN  Rd      : Rd <- ASCII_KEY',
    '010 LDM Rd,[imm8] : Rd <- RAM[0x00:IMM]     | 110 OUT port,Rs : p0 MAR_HI p1 XY p2 PIX p3 CLR',
    '011 STM [imm8],Rs : RAM[0x00:IMM] <- Rs     | 111 BR cond,tgt : [1, Z, !Z, C][cond] -> PC=IMM',
    '------------------------------------------------------------------------------------------------',
    'ROM (RO): 0x0000..0x0063 Code | 0x2000..0x7E1F 16x16 Font (32B/char)',
    'RAM (RW): 0x0000 last_char    | 0x0001 render_count | CLK halfPeriod=5 (40 ticks/instr)',
  ].join('\n');
  b.addInlineNote(
    152,
    90,
    100,
    16,
    '8-Bit CPU ISA, Memory & Port Map',
    isaReferenceText,
    'solid',
    'sm',
  );

  // --------------------------------------------------------------------------
  // Region 1: Clock, Reset & 4-Phase Control (x: 2..48, y: 2..27)
  // --------------------------------------------------------------------------
  const sysClk = b.addComp('io_clock', 6, 6, 'SYS_CLK', { halfPeriodTicks: 5 });
  const resetBtn = b.addComp('io_button', 6, 13, 'RESET', {});
  const vccConst = b.addComp('io_const_1', 6, 20, 'VCC', {});

  b.addSingleTunnels(
    [
      { label: 'CLK', pin: sysClk.pins.out },
      { label: 'RST', pin: resetBtn.pins.out },
      { label: 'VCC', pin: vccConst.pins.out },
    ],
    'east',
    10,
  );

  const phaseRing = b.addComp('seq_ring_4', 24, 10, 'PHASE', {});
  b.addSingleTunnels(
    [
      { label: 'CLK', pin: phaseRing.pins.clk, y: 10 },
      { label: 'RST', pin: phaseRing.pins.rst, y: 13 },
    ],
    'west',
    19,
  );
  b.addSingleTunnels(
    [
      { label: 'T0', pin: phaseRing.pins.t0, y: 6, xMid: 29 },
      { label: 'T1', pin: phaseRing.pins.t1, y: 9, xMid: 30 },
      { label: 'T2', pin: phaseRing.pins.t2, y: 12, xMid: 31 },
      { label: 'T3', pin: phaseRing.pins.t3, y: 15, xMid: 32 },
    ],
    'east',
    35,
  );
  b.addLabel(15, 24, 'halfPeriod=5t (10t/phase, 40t/instr)', 'sm');

  // --------------------------------------------------------------------------
  // Region 4: Data RAM (64 KiB R/W) (x: 2..48, y: 29..81)
  // --------------------------------------------------------------------------
  const dataRam = b.addComp('mem_rw_64k', 22, 37, 'DATA_RAM', { readOnly: false });
  const ramAddrPins = Array.from({ length: 8 }, (_, i) => dataRam.pins[`a${i}`]);
  const ramDinPins = Array.from({ length: 8 }, (_, i) => dataRam.pins[`din${i}`]);
  const ramDoutPins = Array.from({ length: 8 }, (_, i) => dataRam.pins[`dout${i}`]);

  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `IMM${i}`),
    ramAddrPins,
    'west',
  );
  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `QB${i}`),
    ramDinPins,
    'west',
  );
  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `RAM_D${i}`),
    ramDoutPins,
    'east',
  );

  const ramRwAnd = b.addComp('gate_and', 14, 69, 'RAM_RW_AND', {});
  b.addSingleTunnels(
    [
      { label: 'T3', pin: ramRwAnd.pins.a, y: 68, xMid: 11 },
      { label: 'OP_STM', pin: ramRwAnd.pins.b, y: 71, xMid: 12 },
    ],
    'west',
    8,
  );
  b.routeZ(ramRwAnd.pins.out, dataRam.pins.rw, 19);

  const ramClkTun = b.addComp('anno_tunnel', 14, 74, 'CLK', {}, 180);
  b.routeZ(ramClkTun.pins.io, dataRam.pins.clk, 20);
  b.addLabel(4, 32, 'RAM[0x00]=last_char | RAM[0x01]=render_count', 'sm');

  // --------------------------------------------------------------------------
  // Region 2: Program Counter & 64 KiB ROM (x: 50..150, y: 2..60)
  // --------------------------------------------------------------------------
  const pc = b.addComp('seq_pc_8', 68, 9, 'PC', {});
  const pcDPins = Array.from({ length: 8 }, (_, i) => pc.pins[`d${i}`]);
  const pcQPins = Array.from({ length: 8 }, (_, i) => pc.pins[`q${i}`]);
  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `IMM${i}`),
    pcDPins,
    'west',
  );

  const brTakeAnd = b.addComp('gate_and_4', 60, 24, 'BR_TAKE_AND', {});
  b.addSingleTunnels(
    [
      { label: 'T3', pin: brTakeAnd.pins.in0, y: 23, xMid: 55 },
      { label: 'OP_BR', pin: brTakeAnd.pins.in1, y: 26, xMid: 56 },
      { label: 'BR_COND_MET', pin: brTakeAnd.pins.in2, y: 29, xMid: 57 },
      { label: 'VCC', pin: brTakeAnd.pins.in3, y: 32, xMid: 58 },
    ],
    'west',
    52,
  );
  b.routeZ(brTakeAnd.pins.out, pc.pins.load, 64);

  const pcIncOr = b.addComp('gate_or', 60, 36, 'PC_INC_OR', {});
  b.addSingleTunnels(
    [
      { label: 'T0', pin: pcIncOr.pins.a, y: 35, xMid: 55 },
      { label: 'T1', pin: pcIncOr.pins.b, y: 38, xMid: 56 },
    ],
    'west',
    52,
  );
  b.routeZ(pcIncOr.pins.out, pc.pins.inc, 65);

  const pcClkTun = b.addComp('anno_tunnel', 60, 41, 'CLK', {}, 180);
  b.routeZ(pcClkTun.pins.io, pc.pins.clk, 66);
  const pcRstTun = b.addComp('anno_tunnel', 60, 44, 'RST', {}, 180);
  b.routeZ(pcRstTun.pins.io, pc.pins.rst, 67);

  // ROM Address MUXes (aligned 1:1 with PC.q and PROG_FONT_ROM.a0..a7)
  const romAloMux = b.addComp('mux_2to1_8', 90, 9, 'ROM_ALO_MUX', {});
  const romAhiMux = b.addComp('mux_2to1_8', 90, 32, 'ROM_AHI_MUX', {});
  const romAloAPins = Array.from({ length: 8 }, (_, i) => romAloMux.pins[`a${i}`]);
  const romAloBPins = Array.from({ length: 8 }, (_, i) => romAloMux.pins[`b${i}`]);
  const romAloOutPins = Array.from({ length: 8 }, (_, i) => romAloMux.pins[`out${i}`]);
  const romAhiBPins = Array.from({ length: 8 }, (_, i) => romAhiMux.pins[`b${i}`]);
  const romAhiOutPins = Array.from({ length: 8 }, (_, i) => romAhiMux.pins[`out${i}`]);

  b.routeMonotonicBus(pcQPins, romAloAPins, 75);
  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `QB${i}`),
    romAloBPins,
    'west',
  );
  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `MAR_HI${i}`),
    romAhiBPins,
    'west',
  );

  // LDF_ACTIVE logic in open corridor y=30..39
  const t23Or = b.addComp('gate_or', 74, 30, 'T23_OR', {});
  b.addSingleTunnels(
    [
      { label: 'T2', pin: t23Or.pins.a, y: 29, xMid: 71 },
      { label: 'T3', pin: t23Or.pins.b, y: 32, xMid: 72 },
    ],
    'west',
    68,
  );
  const ldfExecAnd = b.addComp('gate_and', 80, 31, 'LDF_EXEC_AND', {});
  b.routeZ(t23Or.pins.out, ldfExecAnd.pins.a, 78);
  const opLdfTun = b.addComp('anno_tunnel', 74, 35, 'OP_LDF', {}, 180);
  b.routeZ(opLdfTun.pins.io, ldfExecAnd.pins.b, 78);
  b.addSingleTunnels([{ label: 'LDF_ACTIVE', pin: ldfExecAnd.pins.out, y: 31 }], 'east', 85);

  const aloSelTun = b.addComp('anno_tunnel', 86, 27, 'LDF_ACTIVE', {}, 180);
  b.addWire(aloSelTun.pins.io.x, aloSelTun.pins.io.y, romAloMux.pins.sel.x, romAloMux.pins.sel.y);
  const ahiSelTun = b.addComp('anno_tunnel', 86, 50, 'LDF_ACTIVE', {}, 180);
  b.addWire(ahiSelTun.pins.io.x, ahiSelTun.pins.io.y, romAhiMux.pins.sel.x, romAhiMux.pins.sel.y);

  // PROG_FONT_ROM (64 KiB Read-Only)
  const progRom = b.addComp('mem_rw_64k', 103, 14, 'PROG_FONT_ROM', {
    readOnly: true,
    initialChunks: romChunks,
  });
  const romALoPins = Array.from({ length: 8 }, (_, i) => progRom.pins[`a${i}`]);
  const romAHiPins = Array.from({ length: 8 }, (_, i) => progRom.pins[`a${8 + i}`]);
  const romDoutPins = Array.from({ length: 8 }, (_, i) => progRom.pins[`dout${i}`]);

  b.routeMonotonicBus(romAloOutPins, romALoPins, 95);
  b.routeMonotonicBus(romAhiOutPins, romAHiPins, 95);

  // IR register (straight horizontal from PROG_FONT_ROM.dout0..7) + ROM_D0..7 tunnel taps above
  const irReg = b.addComp('seq_reg_8', 120, 23, 'IR', {});
  const irDPins = Array.from({ length: 8 }, (_, i) => irReg.pins[`d${i}`]);
  b.routeMonotonicBus(romDoutPins, irDPins, 111);

  const romDTuns = [];
  for (let i = 0; i < 8; i++) {
    const col = i % 3;
    const tx = 122 + col * 6;
    const ty = 4 + Math.floor(i / 3) * 3 + col;
    const t = b.addComp('anno_tunnel', tx, ty, `ROM_D${i}`, {}, 0);
    romDTuns.push(t.pins.io);
  }
  for (let i = 0; i < 8; i++) {
    const tapX = 111 + i;
    const dst = romDTuns[i];
    b.routePoly([{ x: tapX, y: 24 + i }, { x: tapX, y: dst.y }, dst]);
  }
  b.addSingleTunnels(
    [
      { label: 'T0', pin: irReg.pins.we, y: 31, xMid: 116 },
      { label: 'CLK', pin: irReg.pins.clk, y: 34, xMid: 117 },
      { label: 'RST', pin: irReg.pins.rst, y: 37, xMid: 118 },
    ],
    'west',
    113,
  );

  // IMM register below IR, fed by ROM_D0..7 3-col bank
  const immReg = b.addComp('seq_reg_8', 128, 41, 'IMM', {});
  const immDPins = Array.from({ length: 8 }, (_, i) => immReg.pins[`d${i}`]);
  const immQPins = Array.from({ length: 8 }, (_, i) => immReg.pins[`q${i}`]);
  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `ROM_D${i}`),
    immDPins,
    'west',
  );
  b.addSingleTunnels(
    [
      { label: 'T1', pin: immReg.pins.we, y: 50, xMid: 125 },
      { label: 'CLK', pin: immReg.pins.clk, y: 53, xMid: 126 },
      { label: 'RST', pin: immReg.pins.rst, y: 56, xMid: 127 },
    ],
    'west',
    116,
  );
  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `IMM${i}`),
    immQPins,
    'east',
  );

  // OP_DEC (aligned 1:1 with IR.q5..7)
  const opDec = b.addComp('dec_3to8', 130, 26, 'OP_DEC', {});
  b.addWire(irReg.pins.q5.x, irReg.pins.q5.y, opDec.pins.sel0.x, opDec.pins.sel0.y);
  b.addWire(irReg.pins.q6.x, irReg.pins.q6.y, opDec.pins.sel1.x, opDec.pins.sel1.y);
  b.addWire(irReg.pins.q7.x, irReg.pins.q7.y, opDec.pins.sel2.x, opDec.pins.sel2.y);
  const vccOpDec = b.addComp('anno_tunnel', 126, 33, 'VCC', {}, 180);
  b.addWire(vccOpDec.pins.io.x, vccOpDec.pins.io.y, opDec.pins.en.x, opDec.pins.en.y);

  // IR0..4 tunnels above OP_DEC
  b.addTunnelBus(
    ['IR0', 'IR1', 'IR2', 'IR3', 'IR4'],
    [irReg.pins.q0, irReg.pins.q1, irReg.pins.q2, irReg.pins.q3, irReg.pins.q4],
    'east',
    132,
    16,
    126,
  );
  // IR5..7 tapped downward off q5..7 straight lines to tunnels at y=36..38 (skipping x=128 where vccOpDec.io sits)
  const irHiTuns = [
    b.addComp('anno_tunnel', 131, 36, 'IR5', {}, 0).pins.io,
    b.addComp('anno_tunnel', 137, 37, 'IR6', {}, 0).pins.io,
    b.addComp('anno_tunnel', 143, 38, 'IR7', {}, 0).pins.io,
  ];
  const irHiTapXs = [126, 127, 129];
  for (let k = 0; k < 3; k++) {
    const tapX = irHiTapXs[k];
    const srcY = 29 + k;
    b.routePoly([{ x: tapX, y: srcY }, { x: tapX, y: irHiTuns[k].y }, irHiTuns[k]]);
  }

  // OP_DEC outputs -> OP_* 3-col bank
  b.addTunnelBank3Col(
    ['OP_LDI', 'OP_ALU', 'OP_LDM', 'OP_STM', 'OP_LDF', 'OP_IN', 'OP_OUT', 'OP_BR'],
    Array.from({ length: 8 }, (_, i) => opDec.pins[`y${i}`]),
    'east',
  );
  b.addLabel(100, 11, '0x0000 Code | 0x2000..0x7E1F 16x16 Font', 'sm');

  // --------------------------------------------------------------------------
  // Region 3: ALU, Register File & Writeback (x: 152..252, y: 2..84)
  // --------------------------------------------------------------------------
  const regFile = b.addComp('seq_regfile_4x8', 171, 6, 'REGFILE', {});
  const rfDinPins = Array.from({ length: 8 }, (_, i) => regFile.pins[`din${i}`]);
  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `WB${i}`),
    rfDinPins,
    'west',
  );
  b.addTunnelBank3Col(
    ['IR3', 'IR4', 'RF_WE', 'IR3', 'IR4', 'IR1', 'IR2', 'CLK', 'RST'],
    [
      regFile.pins.wa0,
      regFile.pins.wa1,
      regFile.pins.we,
      regFile.pins.ra0,
      regFile.pins.ra1,
      regFile.pins.rb0,
      regFile.pins.rb1,
      regFile.pins.clk,
      regFile.pins.rst,
    ],
    'west',
  );

  // ALU aligned 1:1 horizontally with REGFILE.qa0..7
  const alu = b.addComp('arith_alu_8', 211, 6, 'ALU', {});
  const rfQaPins = Array.from({ length: 8 }, (_, i) => regFile.pins[`qa${i}`]);
  const rfQbPins = Array.from({ length: 8 }, (_, i) => regFile.pins[`qb${i}`]);
  const aluAPins = Array.from({ length: 8 }, (_, i) => alu.pins[`a${i}`]);
  const aluBPins = Array.from({ length: 8 }, (_, i) => alu.pins[`b${i}`]);
  const aluOutPins = Array.from({ length: 8 }, (_, i) => alu.pins[`out${i}`]);

  b.routeMonotonicBus(rfQaPins, aluAPins, 180);
  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `QB${i}`),
    rfQbPins,
    'east',
  );

  // ALU_OP_MUX in open corridor x=154..174, y=31..49 (below REGFILE y=6..28, above IMM_OR_ROM_MUX y=56)
  const aluOpMux = b.addComp('mux_2to1_4', 166, 34, 'ALU_OP_MUX', {});
  b.addTunnelBank3Col(
    ['IMM0', 'IMM1', 'IMM2'],
    [aluOpMux.pins.a0, aluOpMux.pins.a1, aluOpMux.pins.a2],
    'west',
  );
  const ir0OpMux = b.addComp('anno_tunnel', 162, 44, 'IR0', {}, 180);
  b.addWire(ir0OpMux.pins.io.x, ir0OpMux.pins.io.y, aluOpMux.pins.sel.x, aluOpMux.pins.sel.y);
  b.addSingleTunnels(
    [
      { label: 'ALU_OP0', pin: aluOpMux.pins.out0, y: 35, xMid: 171 },
      { label: 'ALU_OP1', pin: aluOpMux.pins.out1, y: 38 },
      { label: 'ALU_OP2', pin: aluOpMux.pins.out2, y: 41, xMid: 171 },
    ],
    'east',
    172,
  );

  // ALU_B_MUX directly below REGFILE/ALU gap, wired cleanly UP into ALU.b0..b7 (channels 196..203)
  const aluBMux = b.addComp('mux_2to1_8', 191, 30, 'ALU_B_MUX', {});
  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `QB${i}`),
    Array.from({ length: 8 }, (_, i) => aluBMux.pins[`a${i}`]),
    'west',
  );
  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `IMM${i}`),
    Array.from({ length: 8 }, (_, i) => aluBMux.pins[`b${i}`]),
    'west',
  );
  const ir0AluSel = b.addComp('anno_tunnel', 187, 48, 'IR0', {}, 180);
  b.addWire(ir0AluSel.pins.io.x, ir0AluSel.pins.io.y, aluBMux.pins.sel.x, aluBMux.pins.sel.y);
  b.routeMonotonicBus(
    Array.from({ length: 8 }, (_, i) => aluBMux.pins[`out${i}`]),
    aluBPins,
    196,
  );

  // ALU_OP0..2 receiver tunnels cleanly to the right of ALU_B_MUX channels (x >= 205, y >= 28)
  b.addSingleTunnels(
    [
      { label: 'ALU_OP0', pin: alu.pins.op0, y: 28, xMid: 208 },
      { label: 'ALU_OP1', pin: alu.pins.op1, y: 31, xMid: 209 },
      { label: 'ALU_OP2', pin: alu.pins.op2, y: 34, xMid: 210 },
    ],
    'west',
    205,
  );

  // FLAGS aligned 1:1 horizontally with ALU.zero..ovf
  const flagsReg = b.addComp('seq_reg_4', 222, 19, 'FLAGS', {});
  b.addWire(alu.pins.zero.x, alu.pins.zero.y, flagsReg.pins.d0.x, flagsReg.pins.d0.y);
  b.addWire(alu.pins.carry.x, alu.pins.carry.y, flagsReg.pins.d1.x, flagsReg.pins.d1.y);
  b.addWire(alu.pins.neg.x, alu.pins.neg.y, flagsReg.pins.d2.x, flagsReg.pins.d2.y);
  b.addWire(alu.pins.ovf.x, alu.pins.ovf.y, flagsReg.pins.d3.x, flagsReg.pins.d3.y);

  const flagsWeAnd = b.addComp('gate_and', 213, 29, 'FLAGS_WE_AND', {});
  b.addSingleTunnels(
    [
      { label: 'T3', pin: flagsWeAnd.pins.a, y: 28 },
      { label: 'OP_ALU', pin: flagsWeAnd.pins.b, y: 31, xMid: 211 },
    ],
    'west',
    209,
  );
  b.routeZ(flagsWeAnd.pins.out, flagsReg.pins.we, 220);
  const flagsClk = b.addComp('anno_tunnel', 217, 25, 'CLK', {}, 180);
  b.addWire(flagsClk.pins.io.x, flagsClk.pins.io.y, flagsReg.pins.clk.x, flagsReg.pins.clk.y);
  const flagsRst = b.addComp('anno_tunnel', 217, 28, 'RST', {}, 180);
  b.routeZ(flagsRst.pins.io, flagsReg.pins.rst, 221);

  b.addSingleTunnels(
    [
      { label: 'FLAG_Z', pin: flagsReg.pins.q0, y: 19 },
      { label: 'FLAG_C', pin: flagsReg.pins.q1, y: 22, xMid: 228 },
    ],
    'east',
    229,
  );

  // NOT_Z + BR_COND_MUX placed cleanly in Box 3 right next to FLAGS (x: 232..251, y: 19..30)
  const notZ = b.addComp('gate_not', 237, 20, 'NOT_Z', {});
  const flagZTunNz = b.addComp('anno_tunnel', 233, 20, 'FLAG_Z', {}, 180);
  b.addWire(flagZTunNz.pins.io.x, flagZTunNz.pins.io.y, notZ.pins.in.x, notZ.pins.in.y);
  const flagNzOut = b.addComp('anno_tunnel', 240, 20, 'FLAG_NZ', {}, 0);
  b.addWire(notZ.pins.out.x, notZ.pins.out.y, flagNzOut.pins.io.x, flagNzOut.pins.io.y);

  const brCondMux = b.addComp('mux_4to1_1', 245, 22, 'BR_COND_MUX', {});
  b.addTunnelBank3Col(
    ['VCC', 'FLAG_Z', 'FLAG_NZ', 'FLAG_C', 'IR3', 'IR4'],
    [
      brCondMux.pins.a,
      brCondMux.pins.b,
      brCondMux.pins.c,
      brCondMux.pins.d,
      brCondMux.pins.sel0,
      brCondMux.pins.sel1,
    ],
    'west',
  );
  const brCondOut = b.addComp('anno_tunnel', 249, 25, 'BR_COND_MET', {}, 0);
  b.addWire(brCondMux.pins.out.x, brCondMux.pins.out.y, brCondOut.pins.io.x, brCondOut.pins.io.y);

  // ALU.out0..7 -> ALU_OUT0..7 tunnels (strictly above FLAGS)
  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `ALU_OUT${i}`),
    aluOutPins,
    'east',
  );

  // WB_MUX (5x39) at (230, 34) -> outputs WB0..7
  const wbMux = b.addComp('mux_4to1_8', 230, 34, 'WB_MUX', {});
  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `ALU_OUT${i}`),
    Array.from({ length: 8 }, (_, i) => wbMux.pins[`a${i}`]),
    'west',
  );
  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `RAM_D${i}`),
    Array.from({ length: 8 }, (_, i) => wbMux.pins[`b${i}`]),
    'west',
  );
  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `IMM_ROM${i}`),
    Array.from({ length: 8 }, (_, i) => wbMux.pins[`c${i}`]),
    'west',
  );
  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `ASCII_IN${i}`),
    Array.from({ length: 8 }, (_, i) => wbMux.pins[`d${i}`]),
    'west',
  );
  const wbSel0Tun = b.addComp('anno_tunnel', 224, 70, 'WB_SEL0', {}, 180);
  b.addWire(wbSel0Tun.pins.io.x, wbSel0Tun.pins.io.y, wbMux.pins.sel0.x, wbMux.pins.sel0.y);
  const wbSel1Tun = b.addComp('anno_tunnel', 218, 71, 'WB_SEL1', {}, 180);
  b.addWire(wbSel1Tun.pins.io.x, wbSel1Tun.pins.io.y, wbMux.pins.sel1.x, wbMux.pins.sel1.y);
  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `WB${i}`),
    Array.from({ length: 8 }, (_, i) => wbMux.pins[`out${i}`]),
    'east',
  );

  // IMM_OR_ROM_MUX (4x20) in Box 3 bottom-left
  const immOrRomMux = b.addComp('mux_2to1_8', 171, 56, 'IMM_OR_ROM_MUX', {});
  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `IMM${i}`),
    Array.from({ length: 8 }, (_, i) => immOrRomMux.pins[`a${i}`]),
    'west',
  );
  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `ROM_D${i}`),
    Array.from({ length: 8 }, (_, i) => immOrRomMux.pins[`b${i}`]),
    'west',
  );
  const opLdfWb = b.addComp('anno_tunnel', 167, 74, 'OP_LDF', {}, 180);
  b.addWire(opLdfWb.pins.io.x, opLdfWb.pins.io.y, immOrRomMux.pins.sel.x, immOrRomMux.pins.sel.y);
  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `IMM_ROM${i}`),
    Array.from({ length: 8 }, (_, i) => immOrRomMux.pins[`out${i}`]),
    'east',
  );

  // RF_WE_MUX + RF_WE_AND in Box 3 bottom-center (x: 193..213, y: 51..64)
  const rfWeMux = b.addComp('mux_8to1_1', 199, 51, 'RF_WE_MUX', {});
  const rfVcc = b.addComp('anno_tunnel', 193, 51, 'VCC', {}, 180);
  b.addWire(rfVcc.pins.io.x, rfVcc.pins.io.y, 197, 52);
  b.addWire(197, 52, 197, 57);
  for (const pin of [
    rfWeMux.pins.in0,
    rfWeMux.pins.in1,
    rfWeMux.pins.in2,
    rfWeMux.pins.in4,
    rfWeMux.pins.in5,
  ]) {
    b.addWire(197, pin.y, pin.x, pin.y);
  }
  b.addSingleTunnels(
    [
      { label: 'IR5', pin: rfWeMux.pins.sel0, y: 58, xMid: 196 },
      { label: 'IR6', pin: rfWeMux.pins.sel1, y: 61, xMid: 197 },
      { label: 'IR7', pin: rfWeMux.pins.sel2, y: 64, xMid: 198 },
    ],
    'west',
    193,
  );

  const rfWeAnd = b.addComp('gate_and', 207, 55, 'RF_WE_AND', {});
  b.routeZ(rfWeMux.pins.out, rfWeAnd.pins.a, 205);
  const t3RfWe = b.addComp('anno_tunnel', 204, 59, 'T3', {}, 180);
  b.routeZ(t3RfWe.pins.io, rfWeAnd.pins.b, 206);
  const rfWeTun = b.addComp('anno_tunnel', 211, 55, 'RF_WE', {}, 0);
  b.addWire(rfWeAnd.pins.out.x, rfWeAnd.pins.out.y, rfWeTun.pins.io.x, rfWeTun.pins.io.y);

  // WB_SEL1_MUX + WB_SEL0_OR in Box 3 bottom-center (x: 193..213, y: 67..86)
  const wbSel1Mux = b.addComp('mux_8to1_1', 199, 67, 'WB_SEL1_MUX', {});
  const wbVcc = b.addComp('anno_tunnel', 193, 67, 'VCC', {}, 180);
  b.addWire(wbVcc.pins.io.x, wbVcc.pins.io.y, 197, 68);
  b.addWire(197, 68, 197, 73);
  for (const pin of [wbSel1Mux.pins.in0, wbSel1Mux.pins.in4, wbSel1Mux.pins.in5]) {
    b.addWire(197, pin.y, pin.x, pin.y);
  }
  b.addSingleTunnels(
    [
      { label: 'IR5', pin: wbSel1Mux.pins.sel0, y: 74, xMid: 196 },
      { label: 'IR6', pin: wbSel1Mux.pins.sel1, y: 77, xMid: 197 },
      { label: 'IR7', pin: wbSel1Mux.pins.sel2, y: 80, xMid: 198 },
    ],
    'west',
    193,
  );
  const wbSel1Out = b.addComp('anno_tunnel', 205, 71, 'WB_SEL1', {}, 0);
  b.addWire(wbSel1Mux.pins.out.x, wbSel1Mux.pins.out.y, wbSel1Out.pins.io.x, wbSel1Out.pins.io.y);

  const wbSel0Or = b.addComp('gate_or', 200, 84, 'WB_SEL0_OR', {});
  b.addSingleTunnels(
    [
      { label: 'OP_LDM', pin: wbSel0Or.pins.a, y: 83, xMid: 197 },
      { label: 'OP_IN', pin: wbSel0Or.pins.b, y: 86, xMid: 198 },
    ],
    'west',
    194,
  );
  const wbSel0Out = b.addComp('anno_tunnel', 205, 84, 'WB_SEL0', {}, 0);
  b.addWire(wbSel0Or.pins.out.x, wbSel0Or.pins.out.y, wbSel0Out.pins.io.x, wbSel0Out.pins.io.y);

  // --------------------------------------------------------------------------
  // Region 5: I/O Ports & 16x16 Dot Matrix (x: 50..150, y: 62..106)
  // --------------------------------------------------------------------------
  const asciiKey = b.addComp('io_ascii_input', 54, 67, 'ASCII_KEY', {
    value: 65,
    pinned: true,
  });
  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `ASCII_IN${i}`),
    Array.from({ length: 8 }, (_, i) => asciiKey.pins[`out${i}`]),
    'east',
  );

  const outEnAnd = b.addComp('gate_and', 60, 90, 'OUT_EN_AND', {});
  b.addSingleTunnels(
    [
      { label: 'T3', pin: outEnAnd.pins.a, y: 89, xMid: 55 },
      { label: 'OP_OUT', pin: outEnAnd.pins.b, y: 92, xMid: 56 },
    ],
    'west',
    52,
  );

  const portDec = b.addComp('dec_2to4', 70, 83, 'PORT_DEC', {});
  b.addSingleTunnels(
    [
      { label: 'IR3', pin: portDec.pins.sel0, y: 83, xMid: 67 },
      { label: 'IR4', pin: portDec.pins.sel1, y: 86, xMid: 68 },
    ],
    'west',
    64,
  );
  b.routeZ(outEnAnd.pins.out, portDec.pins.en, 69);
  b.addSingleTunnels(
    [
      { label: 'OUT_MAR_HI', pin: portDec.pins.y0, y: 82, xMid: 75 },
      { label: 'OUT_DOT_XY', pin: portDec.pins.y1, y: 85, xMid: 78 },
      { label: 'OUT_DOT_PIX', pin: portDec.pins.y2, y: 88, xMid: 77 },
      { label: 'OUT_DOT_CLR', pin: portDec.pins.y3, y: 91, xMid: 76 },
    ],
    'east',
    79,
  );

  const marHi = b.addComp('seq_reg_8', 97, 66, 'MAR_HI', {});
  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `QB${i}`),
    Array.from({ length: 8 }, (_, i) => marHi.pins[`d${i}`]),
    'west',
  );
  b.addTunnelBank3Col(
    ['OUT_MAR_HI', 'CLK', 'RST'],
    [marHi.pins.we, marHi.pins.clk, marHi.pins.rst],
    'west',
  );
  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `MAR_HI${i}`),
    Array.from({ length: 8 }, (_, i) => marHi.pins[`q${i}`]),
    'east',
  );

  const dotXy = b.addComp('seq_reg_8', 117, 84, 'DOT_XY', {});
  b.addTunnelBank3Col(
    Array.from({ length: 8 }, (_, i) => `QB${i}`),
    Array.from({ length: 8 }, (_, i) => dotXy.pins[`d${i}`]),
    'west',
  );
  b.addTunnelBank3Col(
    ['OUT_DOT_XY', 'CLK', 'RST'],
    [dotXy.pins.we, dotXy.pins.clk, dotXy.pins.rst],
    'west',
  );

  const dotMatrix = b.addComp('io_dot_matrix_16', 132, 84, 'DOT_MATRIX', {
    color: 'green',
    pinned: true,
  });
  for (let i = 0; i < 8; i++) {
    b.addWire(
      dotXy.pins[`q${i}`].x,
      dotXy.pins[`q${i}`].y,
      dotMatrix.pins[`a${i}`].x,
      dotMatrix.pins[`a${i}`].y,
    );
  }
  const valQb7 = b.addComp('anno_tunnel', 126, 93, 'QB7', {}, 180);
  b.addWire(valQb7.pins.io.x, valQb7.pins.io.y, dotMatrix.pins.val.x, dotMatrix.pins.val.y);

  const clkPix = b.addComp('anno_tunnel', 124, 96, 'OUT_DOT_PIX', {}, 180);
  b.routeZ(clkPix.pins.io, dotMatrix.pins.clk, 129);

  const dotClrOr = b.addComp('gate_or', 124, 100, 'DOT_CLR_OR', {});
  b.addSingleTunnels(
    [
      { label: 'OUT_DOT_CLR', pin: dotClrOr.pins.a, y: 99, xMid: 121 },
      { label: 'RST', pin: dotClrOr.pins.b, y: 102, xMid: 122 },
    ],
    'west',
    118,
  );
  b.routeZ(dotClrOr.pins.out, dotMatrix.pins.rst, 130);

  b.addLabel(52, 99, 'Click keycap to type ASCII (0x20..0x7E)', 'sm');

  validateSchematicGeometry(b.components, b.wires);

  return {
    format: 'circuits-project-bundle',
    schemaVersion: 1,
    exportedAt: FIXED_TIMESTAMP,
    project: {
      schemaVersion: 1,
      id: 'simple-cpu-ascii-dot-matrix',
      title: 'Simple 8-Bit CPU: ASCII Glyph Renderer',
      schematic: {
        components: b.components,
        wires: b.wires,
      },
      customIcs: [],
      createdAt: FIXED_TIMESTAMP,
      updatedAt: FIXED_TIMESTAMP,
    },
    customIcs: [],
  };
}

// CLI entry point
const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const checkOnly = process.argv.includes('--check');
  const bundle = buildCpuSchematicBundle();
  const jsonText = `${JSON.stringify(bundle, null, 2)}\n`;

  if (checkOnly) {
    if (!fs.existsSync(OUTPUT_PATH)) {
      console.error(`FAIL: Missing generated bundle at ${OUTPUT_PATH}`);
      process.exit(1);
    }
    const existing = fs.readFileSync(OUTPUT_PATH, 'utf8');
    if (existing !== jsonText) {
      console.error(`FAIL: ${OUTPUT_PATH} is out of date. Run: node scripts/generate-cpu-sample.mjs`);
      process.exit(1);
    }
    console.log(`PASS: ${OUTPUT_PATH} matches deterministic generator (${jsonText.length} bytes).`);
  } else {
    fs.writeFileSync(OUTPUT_PATH, jsonText, 'utf8');
    console.log(
      `Generated ${OUTPUT_PATH} (${bundle.project.schematic.components.length} components, ${bundle.project.schematic.wires.length} wires).`,
    );
  }
}
