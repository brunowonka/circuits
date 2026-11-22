import { describe, expect, it } from 'vitest';
import { ComponentIdAllocator, MAX_SAFE_COMPONENT_ID, asComponentId, asNodeId } from './ids';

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
});
