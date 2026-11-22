import { describe, expect, it } from 'vitest';
import {
  ComponentIdAllocator,
  MAX_SAFE_COMPONENT_ID,
  asComponentId,
  asGridX,
  asGridY,
  asNodeId,
  asSubcircuitId,
  asWireId,
  isLogicLevel,
} from './ids';

describe('core branded identifiers', () => {
  it('accepts valid NodeId and rejects negative, non-integer, or >u32 values', () => {
    expect(asNodeId(0)).toBe(0);
    expect(asNodeId(0xffff_ffff)).toBe(0xffff_ffff);
    expect(() => asNodeId(-1)).toThrow(RangeError);
    expect(() => asNodeId(1.5)).toThrow(RangeError);
    expect(() => asNodeId(0x1_0000_0000)).toThrow(RangeError);
  });

  it('rejects sentinel 0 and unsafe integers for ComponentId', () => {
    expect(asComponentId(1)).toBe(1);
    expect(asComponentId(MAX_SAFE_COMPONENT_ID)).toBe(MAX_SAFE_COMPONENT_ID);
    expect(() => asComponentId(0)).toThrow(RangeError);
    expect(() => asComponentId(-5)).toThrow(RangeError);
    expect(() => asComponentId(MAX_SAFE_COMPONENT_ID + 1)).toThrow(RangeError);
  });

  it('allocates monotonic ComponentIds and advances past persisted IDs without regressing', () => {
    const allocator = new ComponentIdAllocator();
    expect(allocator.allocate()).toBe(1);
    expect(allocator.allocate()).toBe(2);

    allocator.advancePast(asComponentId(10));
    expect(allocator.allocate()).toBe(11);

    allocator.advancePast(asComponentId(4));
    expect(allocator.allocate()).toBe(12);
  });

  it('allows advancePast(MAX_SAFE_COMPONENT_ID) and defers RangeError until allocate() is called', () => {
    const nearMax = new ComponentIdAllocator();
    nearMax.advancePast(asComponentId(MAX_SAFE_COMPONENT_ID - 1));
    expect(nearMax.peekNextRaw()).toBe(MAX_SAFE_COMPONENT_ID);
    expect(nearMax.allocate()).toBe(MAX_SAFE_COMPONENT_ID);
    expect(() => nearMax.allocate()).toThrow(RangeError);

    const atMax = new ComponentIdAllocator();
    atMax.advancePast(asComponentId(MAX_SAFE_COMPONENT_ID));
    expect(atMax.peekNextRaw()).toBe(MAX_SAFE_COMPONENT_ID + 1);
    expect(() => atMax.allocate()).toThrow(RangeError);
  });

  it('validates WireId and SubcircuitId as non-empty strings', () => {
    expect(asWireId('w-1')).toBe('w-1');
    expect(asSubcircuitId('ic-half-adder')).toBe('ic-half-adder');
    expect(() => asWireId('')).toThrow(RangeError);
    expect(() => asWireId('   ')).toThrow(RangeError);
    expect(() => asSubcircuitId('')).toThrow(RangeError);
    expect(() => asSubcircuitId('\t\n')).toThrow(RangeError);
  });

  it('validates GridX and GridY as safe integers and normalizes -0 to 0', () => {
    expect(asGridX(-42)).toBe(-42);
    expect(asGridX(0)).toBe(0);
    expect(Object.is(asGridX(-0), 0)).toBe(true);
    expect(asGridY(100)).toBe(100);
    expect(Object.is(asGridY(-0), 0)).toBe(true);

    expect(() => asGridX(1.5)).toThrow(RangeError);
    expect(() => asGridX(Number.NaN)).toThrow(RangeError);
    expect(() => asGridX(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => asGridY(MAX_SAFE_COMPONENT_ID + 1)).toThrow(RangeError);
  });

  it('checks LogicLevel strictly via isLogicLevel', () => {
    expect(isLogicLevel(0)).toBe(true);
    expect(isLogicLevel(1)).toBe(true);
    expect(isLogicLevel(2)).toBe(false);
    expect(isLogicLevel('0')).toBe(false);
    expect(isLogicLevel(null)).toBe(false);
  });
});
