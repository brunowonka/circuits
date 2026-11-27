import { describe, expect, it } from 'vitest';
import type { LogicLevel } from '../../core';
import { MEM_ADDR_PIN_NAMES } from '../state/inspectorHelpers';
import {
  MEMORY_BYTE_LENGTH,
  MEMORY_ROW_COUNT,
  MEMORY_ROW_HEIGHT_PX,
  computeJumpScrollTop,
  computeVirtualRowRange,
  countNonZeroBytes,
  decodeAddressPins,
  formatAsciiChar,
  formatHexAddr,
  formatWordHex,
  isPrintableAsciiCode,
  parseJumpAddress,
  parseWordHexToBytes,
} from './memoryDetailHelpers';

describe('memoryDetailHelpers', () => {
  it('formats and parses 32-bit hex words cleanly in BE and LE byte orders', () => {
    const buf = new Uint8Array(16);
    buf[0] = 0x48; // 'H'
    buf[1] = 0x65; // 'e'
    buf[2] = 0x6c; // 'l'
    buf[3] = 0x6c; // 'l'
    buf[4] = 0x01;
    buf[5] = 0x02;
    buf[6] = 0x03;
    buf[7] = 0x04;

    expect(formatWordHex(buf, 0, 'BE')).toBe('48656C6C');
    expect(formatWordHex(buf, 0, 'LE')).toBe('6C6C6548');
    expect(formatWordHex(buf, 4, 'BE')).toBe('01020304');
    expect(formatWordHex(buf, 4, 'LE')).toBe('04030201');

    expect(Array.from(parseWordHexToBytes('48656C6C', 'BE') ?? [])).toEqual([
      0x48, 0x65, 0x6c, 0x6c,
    ]);
    expect(Array.from(parseWordHexToBytes('0x01020304', 'LE') ?? [])).toEqual([
      0x04, 0x03, 0x02, 0x01,
    ]);
    expect(Array.from(parseWordHexToBytes('ab', 'BE') ?? [])).toEqual([0x00, 0x00, 0x00, 0xab]);
    expect(Array.from(parseWordHexToBytes('ab', 'LE') ?? [])).toEqual([0xab, 0x00, 0x00, 0x00]);

    expect(parseWordHexToBytes('', 'BE')).toBeNull();
    expect(parseWordHexToBytes('0x123456789', 'BE')).toBeNull();
    expect(parseWordHexToBytes('ZZZZ', 'BE')).toBeNull();
    expect(parseWordHexToBytes('-1', 'LE')).toBeNull();
  });

  it('validates Jump-to-Address hex (0x..., leading-zero, hex letters) and decimal 0..65535', () => {
    expect(parseJumpAddress('0')).toBe(0);
    expect(parseJumpAddress('0x0000')).toBe(0);
    expect(parseJumpAddress('0x0010')).toBe(16);
    expect(parseJumpAddress('0010')).toBe(16);
    expect(parseJumpAddress('0xFFFF')).toBe(65535);
    expect(parseJumpAddress('65535')).toBe(65535);
    expect(parseJumpAddress('16')).toBe(16);
    expect(parseJumpAddress('ff')).toBe(255);
    expect(formatHexAddr(0x0010)).toBe('0x0010');
    expect(formatHexAddr(65535)).toBe('0xFFFF');

    expect(parseJumpAddress('')).toBeNull();
    expect(parseJumpAddress('   ')).toBeNull();
    expect(parseJumpAddress('-1')).toBeNull();
    expect(parseJumpAddress('65536')).toBeNull();
    expect(parseJumpAddress('0x10000')).toBeNull();
    expect(parseJumpAddress('0xGGGG')).toBeNull();
    expect(parseJumpAddress('12.5')).toBeNull();
  });

  it('formats printable ASCII (0x20..0x7E) and maps non-printable bytes to dot', () => {
    expect(isPrintableAsciiCode(0x1f)).toBe(false);
    expect(isPrintableAsciiCode(0x20)).toBe(true);
    expect(isPrintableAsciiCode(0x41)).toBe(true);
    expect(isPrintableAsciiCode(0x7e)).toBe(true);
    expect(isPrintableAsciiCode(0x7f)).toBe(false);
    expect(isPrintableAsciiCode(0xff)).toBe(false);

    expect(formatAsciiChar(0x00)).toBe('.');
    expect(formatAsciiChar(0x1f)).toBe('.');
    expect(formatAsciiChar(0x20)).toBe(' ');
    expect(formatAsciiChar(0x41)).toBe('A');
    expect(formatAsciiChar(0x7e)).toBe('~');
    expect(formatAsciiChar(0x7f)).toBe('.');
    expect(formatAsciiChar(0xff)).toBe('.');
  });

  it('computes virtual row windows and jump scroll offsets within 4096 x 36px bounds', () => {
    expect(MEMORY_BYTE_LENGTH).toBe(65_536);
    expect(MEMORY_ROW_COUNT).toBe(4096);
    expect(MEMORY_ROW_HEIGHT_PX).toBe(36);

    const topRange = computeVirtualRowRange(0, 360);
    expect(topRange.startRow).toBe(0);
    expect(topRange.endRow).toBe(15);

    const midRange = computeVirtualRowRange(3600, 360);
    expect(midRange.startRow).toBe(96);
    expect(midRange.endRow).toBe(115);

    const bottomScroll = MEMORY_ROW_COUNT * MEMORY_ROW_HEIGHT_PX - 360;
    const botRange = computeVirtualRowRange(bottomScroll, 360);
    expect(botRange.endRow).toBe(MEMORY_ROW_COUNT);
    expect(botRange.startRow).toBeLessThan(botRange.endRow);

    expect(computeJumpScrollTop(0x0000, 360)).toBe(0);
    expect(computeJumpScrollTop(0xffff, 360)).toBe(bottomScroll);
    expect(computeJumpScrollTop(0x0100, 360)).toBe(16 * 36 - (360 - 36) / 2);

    // Non-finite inputs (NaN, Infinity, -Infinity) clamp cleanly to finite valid ranges
    expect(computeVirtualRowRange(Number.NaN, 420)).toEqual({ startRow: 0, endRow: 16 });
    expect(computeVirtualRowRange(0, Number.NaN)).toEqual({ startRow: 0, endRow: 5 });
    expect(computeVirtualRowRange(Number.POSITIVE_INFINITY, 420)).toEqual({
      startRow: 0,
      endRow: 16,
    });
    expect(computeVirtualRowRange(Number.NEGATIVE_INFINITY, 420)).toEqual({
      startRow: 0,
      endRow: 16,
    });
    expect(computeVirtualRowRange(0, Number.POSITIVE_INFINITY)).toEqual({
      startRow: 0,
      endRow: 5,
    });

    expect(computeJumpScrollTop(Number.NaN, 420)).toBe(0);
    expect(computeJumpScrollTop(0x8000, Number.NaN)).toBe(2048 * 36);
    expect(computeJumpScrollTop(Number.POSITIVE_INFINITY, 420)).toBe(0);
    expect(computeJumpScrollTop(Number.NEGATIVE_INFINITY, 420)).toBe(0);
    expect(computeJumpScrollTop(0x8000, Number.POSITIVE_INFINITY)).toBe(2048 * 36);
    expect(computeJumpScrollTop(0x8000, Number.NEGATIVE_INFINITY)).toBe(2048 * 36);
  });

  it('decodes live 16-bit a0..a15 pins and counts non-zero bytes', () => {
    expect(decodeAddressPins({})).toBeNull();

    const pins: Record<string, LogicLevel> = {};
    for (let i = 0; i < MEM_ADDR_PIN_NAMES.length; i++) {
      const name = MEM_ADDR_PIN_NAMES[i];
      if (name !== undefined) {
        pins[name] = ((0xa55a >>> i) & 1) === 1 ? 1 : 0;
      }
    }
    expect(decodeAddressPins(pins)).toBe(0xa55a);

    const buf = new Uint8Array(MEMORY_BYTE_LENGTH);
    expect(countNonZeroBytes(buf)).toBe(0);
    buf[0] = 0x48;
    buf[65535] = 0xff;
    expect(countNonZeroBytes(buf)).toBe(2);
  });
});
