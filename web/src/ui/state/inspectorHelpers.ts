import { type DisplayRadix, type LogicLevel, formatByteValue } from '../../core';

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

export const SCOPE8_PIN_NAMES = ['in0', 'in1', 'in2', 'in3', 'in4', 'in5', 'in6', 'in7'] as const;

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
export const COLOR_LED_PIN_NAMES = ['b0', 'b1', 'g0', 'g1', 'g2', 'r0', 'r1', 'r2'] as const;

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
  for (let i = 0; i < pinNames.length; i++) {
    const name = pinNames[i];
    if (name !== undefined && pinStates[name] === 1) {
      acc |= 1 << i;
    }
  }
  return acc & 0xff;
}

export function formatRgbHex(r: number, g: number, b: number): string {
  const toHex2 = (n: number): string => (n & 0xff).toString(16).toUpperCase().padStart(2, '0');
  return `#${toHex2(r)}${toHex2(g)}${toHex2(b)}`;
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
