import {
  type DisplayRadix,
  type LogicLevel,
  type MemoryChunkDto,
  decodeBase64Strict,
  formatByteValue,
} from '../../core';

export const INPUT8_PIN_NAMES = [
  'out0',
  'out1',
  'out2',
  'out3',
  'out4',
  'out5',
  'out6',
  'out7',
] as const;

export const GATE_IN4_PIN_NAMES = ['in0', 'in1', 'in2', 'in3'] as const;
export const SCOPE8_PIN_NAMES = ['in0', 'in1', 'in2', 'in3', 'in4', 'in5', 'in6', 'in7'] as const;

export const MUX_A4_PIN_NAMES = ['a0', 'a1', 'a2', 'a3'] as const;
export const MUX_B4_PIN_NAMES = ['b0', 'b1', 'b2', 'b3'] as const;
export const MUX_C4_PIN_NAMES = ['c0', 'c1', 'c2', 'c3'] as const;
export const MUX_D4_PIN_NAMES = ['d0', 'd1', 'd2', 'd3'] as const;
export const MUX_OUT4_PIN_NAMES = ['out0', 'out1', 'out2', 'out3'] as const;
export const MUX_SEL2_PIN_NAMES = ['sel0', 'sel1'] as const;

export const LATCH_D_PIN_NAMES = ['d0', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7'] as const;
export const Q_BYTE_PIN_NAMES = ['q0', 'q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7'] as const;
export const ADDER_A_PIN_NAMES = ['a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7'] as const;
export const ADDER_B_PIN_NAMES = ['b0', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7'] as const;
export const ADDER_SUM_PIN_NAMES = [
  'sum0',
  'sum1',
  'sum2',
  'sum3',
  'sum4',
  'sum5',
  'sum6',
  'sum7',
] as const;
export const ALU_OP_PIN_NAMES = ['op0', 'op1', 'op2'] as const;
export const ALU_OUT_PIN_NAMES = [
  'out0',
  'out1',
  'out2',
  'out3',
  'out4',
  'out5',
  'out6',
  'out7',
] as const;
export const MEM_ADDR_PIN_NAMES = [
  'a0',
  'a1',
  'a2',
  'a3',
  'a4',
  'a5',
  'a6',
  'a7',
  'a8',
  'a9',
  'a10',
  'a11',
  'a12',
  'a13',
  'a14',
  'a15',
] as const;
export const MEM_DIN_PIN_NAMES = [
  'din0',
  'din1',
  'din2',
  'din3',
  'din4',
  'din5',
  'din6',
  'din7',
] as const;
export const MEM_DOUT_PIN_NAMES = [
  'dout0',
  'dout1',
  'dout2',
  'dout3',
  'dout4',
  'dout5',
  'dout6',
  'dout7',
] as const;
export const DOT_MATRIX_ADDR_PIN_NAMES = ['a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7'] as const;
export const COLOR_LED_PIN_NAMES = ['b0', 'b1', 'g0', 'g1', 'g2', 'r0', 'r1', 'r2'] as const;
export const REG4_D_PIN_NAMES = ['d0', 'd1', 'd2', 'd3'] as const;
export const REG4_Q_PIN_NAMES = ['q0', 'q1', 'q2', 'q3'] as const;
export const REGFILE_DIN_PIN_NAMES = [
  'din0',
  'din1',
  'din2',
  'din3',
  'din4',
  'din5',
  'din6',
  'din7',
] as const;
export const REGFILE_QA_PIN_NAMES = [
  'qa0',
  'qa1',
  'qa2',
  'qa3',
  'qa4',
  'qa5',
  'qa6',
  'qa7',
] as const;
export const REGFILE_QB_PIN_NAMES = [
  'qb0',
  'qb1',
  'qb2',
  'qb3',
  'qb4',
  'qb5',
  'qb6',
  'qb7',
] as const;
export const REGFILE_WA_PIN_NAMES = ['wa0', 'wa1'] as const;
export const REGFILE_RA_PIN_NAMES = ['ra0', 'ra1'] as const;
export const REGFILE_RB_PIN_NAMES = ['rb0', 'rb1'] as const;
export const RING4_T_PIN_NAMES = ['t0', 't1', 't2', 't3'] as const;
export const DEC_Y4_PIN_NAMES = ['y0', 'y1', 'y2', 'y3'] as const;
export const DEC_Y8_PIN_NAMES = ['y0', 'y1', 'y2', 'y3', 'y4', 'y5', 'y6', 'y7'] as const;
export const MUX8_IN_PIN_NAMES = ['in0', 'in1', 'in2', 'in3', 'in4', 'in5', 'in6', 'in7'] as const;
export const MUX_SEL3_PIN_NAMES = ['sel0', 'sel1', 'sel2'] as const;

export function parseInput8Value(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  let parsed: number;
  if (/^0[xX][0-9a-fA-F]+$/.test(trimmed)) {
    parsed = Number.parseInt(trimmed.slice(2), 16);
  } else if (/^0[bB][01]+$/.test(trimmed)) {
    parsed = Number.parseInt(trimmed.slice(2), 2);
  } else if (/^\d+$/.test(trimmed)) {
    parsed = Number.parseInt(trimmed, 10);
  } else {
    return null;
  }
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 255) {
    return null;
  }
  return parsed;
}

export function formatInput8EditValue(value: number, radix: DisplayRadix = 'dec'): string {
  const clamped = value & 0xff;
  if (radix === 'bin') {
    return `0b${formatByteValue(clamped, 'bin', false)}`;
  }
  return formatByteValue(clamped, radix, false);
}

export function readBitGroup(
  pinStates: Readonly<Record<string, LogicLevel>>,
  pinNames: readonly string[],
): number {
  let acc = 0;
  const limit = Math.min(pinNames.length, 32);
  for (let i = 0; i < limit; i++) {
    const name = pinNames[i];
    if (name !== undefined && pinStates[name] === 1) {
      acc = (acc | (1 << i)) >>> 0;
    }
  }
  return acc >>> 0;
}

export function formatRgbHex(r: number, g: number, b: number): string {
  const toHex2 = (n: number): string => (n & 0xff).toString(16).toUpperCase().padStart(2, '0');
  return `#${toHex2(r)}${toHex2(g)}${toHex2(b)}`;
}

export function formatHex16(value: number): string {
  return `0x${(value & 0xffff).toString(16).toUpperCase().padStart(4, '0')}`;
}

export function formatHexNibble(value: number): string {
  return `0x${(value & 0x0f).toString(16).toUpperCase()}`;
}

export function formatAsciiByteHint(byte: number): string {
  const b = byte & 0xff;
  if (b === 0x00) {
    return 'NUL (no-op)';
  }
  if (b === 0xff) {
    return 'CLR (0xFF)';
  }
  if (b >= 0x20 && b <= 0x7e) {
    return `'${String.fromCharCode(b)}'`;
  }
  return 'non-print → ?';
}

export function formatAsciiInputGlyph(byte: number): string {
  const b = byte & 0xff;
  if (b === 0x00) return 'NUL';
  if (b === 0x08) return 'BS';
  if (b === 0x0a) return '\\n';
  if (b === 0x20) return 'SPC';
  if (b === 0x7f) return 'DEL';
  if (b >= 0x21 && b <= 0x7e) {
    return String.fromCharCode(b);
  }
  return `0x${b.toString(16).toUpperCase().padStart(2, '0')}`;
}

export function parseAsciiCharInput(raw: string): number | null {
  if (raw === '\\n') {
    return 0x0a;
  }
  if (raw.length === 1) {
    const code = raw.charCodeAt(0);
    if (code >= 0 && code <= 0xff) {
      return code;
    }
  }
  return null;
}

export function decodeAsciiVramString(bytes: Uint8Array | null | undefined, length = 25): string {
  if (!bytes || bytes.byteLength === 0) {
    return ' '.repeat(length);
  }
  let out = '';
  for (let i = 0; i < length; i++) {
    const b = i < bytes.byteLength ? (bytes[i] ?? 0x20) : 0x20;
    out += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '?';
  }
  return out;
}

export function countLitMatrixPixels(bytes: Uint8Array | null | undefined): number {
  if (!bytes || bytes.byteLength === 0) {
    return 0;
  }
  let count = 0;
  const limit = Math.min(bytes.byteLength, 256);
  for (let i = 0; i < limit; i++) {
    if ((bytes[i] ?? 0) !== 0) {
      count += 1;
    }
  }
  return count;
}

export function decodeDotMatrixCoords(addr: number): {
  readonly row: number;
  readonly col: number;
} {
  const b = addr & 0xff;
  return {
    row: (b >>> 4) & 0x0f,
    col: b & 0x0f,
  };
}

export function summarizeMemoryChunks(chunks: readonly MemoryChunkDto[] | undefined): {
  readonly chunkCount: number;
  readonly totalBytes: number;
} {
  if (!chunks || chunks.length === 0) {
    return { chunkCount: 0, totalBytes: 0 };
  }
  let totalBytes = 0;
  for (const chunk of chunks) {
    try {
      totalBytes += decodeBase64Strict(chunk.dataB64).byteLength;
    } catch {
      // Ignore malformed chunks in passive summary display
    }
  }
  return { chunkCount: chunks.length, totalBytes };
}

export function parseAnnotationDimension(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 2 || parsed > 100) {
    return null;
  }
  return parsed;
}
