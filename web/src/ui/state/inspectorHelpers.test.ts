import { describe, expect, it } from 'vitest';
import {
  COLOR_LED_PIN_NAMES,
  INPUT8_PIN_NAMES,
  formatInput8EditValue,
  formatRgbHex,
  parseAnnotationDimension,
  parseInput8Value,
  readBitGroup,
} from './inspectorHelpers';

describe('inspectorHelpers', () => {
  it('parses decimal, hex, and binary 8-bit values strictly within 0..255', () => {
    expect(parseInput8Value('0')).toBe(0);
    expect(parseInput8Value('172')).toBe(172);
    expect(parseInput8Value('255')).toBe(255);
    expect(parseInput8Value(' 0xAC ')).toBe(172);
    expect(parseInput8Value('0Xff')).toBe(255);
    expect(parseInput8Value('0b10101100')).toBe(172);
    expect(parseInput8Value('0B1')).toBe(1);

    expect(parseInput8Value('')).toBeNull();
    expect(parseInput8Value('   ')).toBeNull();
    expect(parseInput8Value('-1')).toBeNull();
    expect(parseInput8Value('256')).toBeNull();
    expect(parseInput8Value('0x100')).toBeNull();
    expect(parseInput8Value('0b100000000')).toBeNull();
    expect(parseInput8Value('12.5')).toBeNull();
    expect(parseInput8Value('1e2')).toBeNull();
    expect(parseInput8Value('0xZZ')).toBeNull();
  });

  it('formats io_input_8 editor values in radix-aware syntax that round-trips cleanly', () => {
    for (const val of [0, 5, 172, 255]) {
      for (const radix of ['bin', 'dec', 'hex'] as const) {
        const formatted = formatInput8EditValue(val, radix);
        expect(parseInput8Value(formatted)).toBe(val);
      }
    }
    expect(formatInput8EditValue(172, 'bin')).toBe('0b10101100');
    expect(formatInput8EditValue(172, 'dec')).toBe('172');
    expect(formatInput8EditValue(172, 'hex')).toBe('0xAC');
  });

  it('packs LSB-first pin states into unsigned byte and formats RGB hex', () => {
    expect(
      readBitGroup(
        {
          out0: 0,
          out1: 0,
          out2: 1,
          out3: 1,
          out4: 0,
          out5: 1,
          out6: 0,
          out7: 1,
        },
        INPUT8_PIN_NAMES,
      ),
    ).toBe(0b10101100);
    expect(
      readBitGroup({ b0: 1, b1: 1, g0: 0, g1: 0, g2: 0, r0: 1, r1: 1, r2: 1 }, COLOR_LED_PIN_NAMES),
    ).toBe(0xe3);
    expect(formatRgbHex(255, 0, 170)).toBe('#FF00AA');
  });

  it('validates anno_box grid dimensions strictly within integer range 2..100', () => {
    expect(parseAnnotationDimension('2')).toBe(2);
    expect(parseAnnotationDimension('100')).toBe(100);
    expect(parseAnnotationDimension(' 12 ')).toBe(12);
    expect(parseAnnotationDimension('08')).toBe(8);

    expect(parseAnnotationDimension('')).toBeNull();
    expect(parseAnnotationDimension('   ')).toBeNull();
    expect(parseAnnotationDimension('1')).toBeNull();
    expect(parseAnnotationDimension('0')).toBeNull();
    expect(parseAnnotationDimension('-1')).toBeNull();
    expect(parseAnnotationDimension('101')).toBeNull();
    expect(parseAnnotationDimension('4.5')).toBeNull();
    expect(parseAnnotationDimension('1e2')).toBeNull();
    expect(parseAnnotationDimension('abc')).toBeNull();
  });
});
