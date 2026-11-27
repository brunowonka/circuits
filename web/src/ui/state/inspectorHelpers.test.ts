import { describe, expect, it } from 'vitest';
import { type LogicLevel, encodeBase64 } from '../../core';
import {
  ALU_OP_PIN_NAMES,
  COLOR_LED_PIN_NAMES,
  INPUT8_PIN_NAMES,
  MEM_ADDR_PIN_NAMES,
  MUX_A4_PIN_NAMES,
  countLitMatrixPixels,
  decodeAsciiVramString,
  decodeDotMatrixCoords,
  formatAsciiByteHint,
  formatHex16,
  formatHexNibble,
  formatInput8EditValue,
  formatRgbHex,
  parseAnnotationDimension,
  parseInput8Value,
  readBitGroup,
  summarizeMemoryChunks,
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

  it('packs 3-bit, 4-bit, and 16-bit LSB-first pin groups without 8-bit truncation', () => {
    const packPins = (names: readonly string[], value: number): Record<string, LogicLevel> => {
      const out: Record<string, LogicLevel> = {};
      for (let i = 0; i < names.length; i++) {
        const name = names[i];
        if (name !== undefined) {
          out[name] = ((value >>> i) & 1) === 1 ? 1 : 0;
        }
      }
      return out;
    };

    expect(readBitGroup(packPins(ALU_OP_PIN_NAMES, 5), ALU_OP_PIN_NAMES)).toBe(5);
    expect(readBitGroup(packPins(MUX_A4_PIN_NAMES, 0x0b), MUX_A4_PIN_NAMES)).toBe(0x0b);
    expect(readBitGroup(packPins(MEM_ADDR_PIN_NAMES, 0x0000), MEM_ADDR_PIN_NAMES)).toBe(0x0000);
    expect(readBitGroup(packPins(MEM_ADDR_PIN_NAMES, 0x00ff), MEM_ADDR_PIN_NAMES)).toBe(0x00ff);
    expect(readBitGroup(packPins(MEM_ADDR_PIN_NAMES, 0x0100), MEM_ADDR_PIN_NAMES)).toBe(0x0100);
    expect(readBitGroup(packPins(MEM_ADDR_PIN_NAMES, 0xa55a), MEM_ADDR_PIN_NAMES)).toBe(0xa55a);
    expect(readBitGroup(packPins(MEM_ADDR_PIN_NAMES, 0xffff), MEM_ADDR_PIN_NAMES)).toBe(0xffff);

    const msbPins: Record<string, LogicLevel> = {};
    for (let i = 0; i < 16; i++) {
      msbPins[`a${i}`] = i === 15 || i === 0 ? 1 : 0;
    }
    expect(formatHex16(readBitGroup(msbPins, MEM_ADDR_PIN_NAMES))).toBe('0x8001');
  });

  it('formats 16-bit hex, nibbles, ASCII byte hints, VRAM previews, dot-matrix coords, and chunk summaries', () => {
    expect(formatHex16(0)).toBe('0x0000');
    expect(formatHex16(0xa55a)).toBe('0xA55A');
    expect(formatHex16(0x1ffff)).toBe('0xFFFF');
    expect(formatHexNibble(0x0a)).toBe('0xA');
    expect(formatHexNibble(0xfa)).toBe('0xA');

    expect(formatAsciiByteHint(0x00)).toBe('NUL (no-op)');
    expect(formatAsciiByteHint(0xff)).toBe('CLR (0xFF)');
    expect(formatAsciiByteHint(0x41)).toBe("'A'");
    expect(formatAsciiByteHint(0x07)).toBe('non-print → ?');
    expect(formatAsciiByteHint(0x80)).toBe('non-print → ?');

    expect(decodeAsciiVramString(null)).toBe(' '.repeat(25));
    const vramAscii = new Uint8Array(25).fill(0x20);
    vramAscii.set(
      Array.from('Hello World').map((ch) => ch.charCodeAt(0)),
      14,
    );
    vramAscii[0] = 0x01; // non-printable maps to '?'
    expect(decodeAsciiVramString(vramAscii)).toBe(`?${' '.repeat(13)}Hello World`);

    expect(countLitMatrixPixels(null)).toBe(0);
    const matrix = new Uint8Array(256);
    matrix[0] = 255;
    matrix[17] = 1;
    matrix[255] = 255;
    expect(countLitMatrixPixels(matrix)).toBe(3);

    expect(decodeDotMatrixCoords(0x00)).toEqual({ row: 0, col: 0 });
    expect(decodeDotMatrixCoords(0x3a)).toEqual({ row: 3, col: 10 });
    expect(decodeDotMatrixCoords(0xff)).toEqual({ row: 15, col: 15 });

    expect(summarizeMemoryChunks(undefined)).toEqual({ chunkCount: 0, totalBytes: 0 });
    expect(summarizeMemoryChunks([])).toEqual({ chunkCount: 0, totalBytes: 0 });
    expect(
      summarizeMemoryChunks([
        { offset: 0, dataB64: encodeBase64(new Uint8Array([1, 2, 3, 4])) },
        { offset: 100, dataB64: encodeBase64(new Uint8Array([5, 6])) },
      ]),
    ).toEqual({ chunkCount: 2, totalBytes: 6 });
    expect(summarizeMemoryChunks([{ offset: 0, dataB64: 'not-valid!' }])).toEqual({
      chunkCount: 1,
      totalBytes: 0,
    });
  });
});
