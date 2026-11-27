import type { LogicLevel } from '../../core';
import { MEM_ADDR_PIN_NAMES, readBitGroup } from '../state/inspectorHelpers';

export const MEMORY_BYTE_LENGTH = 65_536;
export const MEMORY_ROW_COUNT = 4096;
export const MEMORY_BYTES_PER_ROW = 16;
export const MEMORY_WORDS_PER_ROW = 4;
export const MEMORY_ROW_HEIGHT_PX = 36;
export const MEMORY_VIRTUAL_OVERSCAN = 4;

export type WordByteOrder = 'BE' | 'LE';

export interface VirtualRowRange {
  readonly startRow: number;
  readonly endRow: number;
}

export function formatHexAddr(addr: number): string {
  return `0x${(addr & 0xffff).toString(16).toUpperCase().padStart(4, '0')}`;
}

export function formatWordHex(
  bytes: Uint8Array,
  wordBaseAddr: number,
  byteOrder: WordByteOrder,
): string {
  const b0 = bytes[wordBaseAddr] ?? 0;
  const b1 = bytes[wordBaseAddr + 1] ?? 0;
  const b2 = bytes[wordBaseAddr + 2] ?? 0;
  const b3 = bytes[wordBaseAddr + 3] ?? 0;
  const ordered = byteOrder === 'BE' ? [b0, b1, b2, b3] : [b3, b2, b1, b0];
  return ordered.map((b) => (b & 0xff).toString(16).toUpperCase().padStart(2, '0')).join('');
}

export function parseWordHexToBytes(raw: string, byteOrder: WordByteOrder): Uint8Array | null {
  let trimmed = raw.trim();
  if (trimmed.startsWith('0x') || trimmed.startsWith('0X')) {
    trimmed = trimmed.slice(2);
  }
  if (!/^[0-9a-fA-F]{1,8}$/.test(trimmed)) {
    return null;
  }
  const padded = trimmed.padStart(8, '0');
  const d0 = Number.parseInt(padded.slice(0, 2), 16);
  const d1 = Number.parseInt(padded.slice(2, 4), 16);
  const d2 = Number.parseInt(padded.slice(4, 6), 16);
  const d3 = Number.parseInt(padded.slice(6, 8), 16);
  return byteOrder === 'BE' ? new Uint8Array([d0, d1, d2, d3]) : new Uint8Array([d3, d2, d1, d0]);
}

export function isPrintableAsciiCode(code: number): boolean {
  return Number.isInteger(code) && code >= 0x20 && code <= 0x7e;
}

export function formatAsciiChar(byte: number): string {
  const b = byte & 0xff;
  return isPrintableAsciiCode(b) ? String.fromCharCode(b) : '.';
}

export function parseJumpAddress(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  let parsed: number;
  if (/^0[xX][0-9a-fA-F]+$/.test(trimmed)) {
    parsed = Number.parseInt(trimmed.slice(2), 16);
  } else if (/^0[0-9a-fA-F]+$/.test(trimmed)) {
    parsed = Number.parseInt(trimmed, 16);
  } else if (/^[0-9]+$/.test(trimmed)) {
    parsed = Number.parseInt(trimmed, 10);
  } else if (/^[0-9a-fA-F]+$/.test(trimmed)) {
    parsed = Number.parseInt(trimmed, 16);
  } else {
    return null;
  }
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 0xffff) {
    return null;
  }
  return parsed;
}

export function computeVirtualRowRange(
  scrollTop: number,
  viewportHeight: number,
  totalRows = MEMORY_ROW_COUNT,
  rowHeight = MEMORY_ROW_HEIGHT_PX,
  overscan = MEMORY_VIRTUAL_OVERSCAN,
): VirtualRowRange {
  const safeTotal = Number.isFinite(totalRows) ? Math.max(0, Math.floor(totalRows)) : 0;
  const safeRowHeight = Number.isFinite(rowHeight) ? Math.max(1, rowHeight) : 1;
  const safeScrollTop = Number.isFinite(scrollTop) ? Math.max(0, scrollTop) : 0;
  const safeHeight = Number.isFinite(viewportHeight) ? Math.max(0, viewportHeight) : 0;
  const safeOverscan = Number.isFinite(overscan) ? Math.max(0, Math.floor(overscan)) : 0;

  const firstVisible = Math.floor(safeScrollTop / safeRowHeight);
  const lastVisible = Math.floor((safeScrollTop + safeHeight) / safeRowHeight);
  const startRow = Math.max(0, Math.min(safeTotal, firstVisible - safeOverscan));
  const endRow = Math.max(startRow, Math.min(safeTotal, lastVisible + 1 + safeOverscan));
  return { startRow, endRow };
}

export function computeJumpScrollTop(
  targetAddr: number,
  viewportHeight: number,
  totalRows = MEMORY_ROW_COUNT,
  rowHeight = MEMORY_ROW_HEIGHT_PX,
): number {
  const safeTotal = Number.isFinite(totalRows) ? Math.max(0, Math.floor(totalRows)) : 0;
  const safeRowHeight = Number.isFinite(rowHeight) ? Math.max(1, rowHeight) : 1;
  const safeHeight = Number.isFinite(viewportHeight) ? Math.max(0, viewportHeight) : 0;
  const safeAddr = Number.isFinite(targetAddr) ? Math.floor(targetAddr) : 0;
  const clampedAddr = Math.max(0, Math.min(0xffff, safeAddr));
  const rowIndex = clampedAddr >>> 4;
  const totalPx = Math.max(0, safeTotal * safeRowHeight);
  const maxScroll = Math.max(0, totalPx - safeHeight);
  const centered = rowIndex * safeRowHeight - Math.max(0, safeHeight - safeRowHeight) / 2;
  return Math.max(0, Math.min(maxScroll, Math.round(centered)));
}

export function decodeAddressPins(pinStates: Readonly<Record<string, LogicLevel>>): number | null {
  if (!('a0' in pinStates)) {
    return null;
  }
  return readBitGroup(pinStates, MEM_ADDR_PIN_NAMES) & 0xffff;
}

export function countNonZeroBytes(bytes: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < bytes.byteLength; i++) {
    if ((bytes[i] ?? 0) !== 0) {
      count += 1;
    }
  }
  return count;
}
