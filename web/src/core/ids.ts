declare const NodeIdBrand: unique symbol;
declare const ComponentIdBrand: unique symbol;
declare const WireIdBrand: unique symbol;
declare const SubcircuitIdBrand: unique symbol;
declare const GridXBrand: unique symbol;
declare const GridYBrand: unique symbol;

/** Maximum valid `ComponentId` (`2^53 - 1 === 9_007_199_254_740_991`). */
export const MAX_SAFE_COMPONENT_ID = Number.MAX_SAFE_INTEGER;

/** Contiguous validated 1-bit electrical node index in `0 .. nodeCount - 1` (u32). */
export type NodeId = number & { readonly [NodeIdBrand]: 'NodeId' };

/** Monotonic non-zero JS safe-integer component identity (`1 .. Number.MAX_SAFE_INTEGER`). */
export type ComponentId = number & { readonly [ComponentIdBrand]: 'ComponentId' };

/** Schematic-layer identifiers and coordinates (headless `core/` only; never sent to Worker). */
export type WireId = string & { readonly [WireIdBrand]: 'WireId' };
export type SubcircuitId = string & { readonly [SubcircuitIdBrand]: 'SubcircuitId' };
export type GridX = number & { readonly [GridXBrand]: 'GridX' };
export type GridY = number & { readonly [GridYBrand]: 'GridY' };

/** Binary 2-state logic value (`REQ-SIM-001`). */
export type LogicLevel = 0 | 1;

/** Validates and brands a dense `0 .. 0xFFFF_FFFF` electrical `NodeId`. */
export function asNodeId(raw: number): NodeId {
  if (!Number.isInteger(raw) || raw < 0 || raw > 0xffff_ffff) {
    throw new RangeError(`Invalid NodeId: ${String(raw)} (expected uint32 integer >= 0)`);
  }
  return raw as NodeId;
}

/** Validates and brands a non-zero 53-bit safe integer `ComponentId`. */
export function asComponentId(raw: number): ComponentId {
  if (!Number.isSafeInteger(raw) || raw < 1 || raw > MAX_SAFE_COMPONENT_ID) {
    throw new RangeError(
      `Invalid ComponentId: ${String(raw)} (expected safe integer in 1..${String(MAX_SAFE_COMPONENT_ID)})`,
    );
  }
  return raw as ComponentId;
}

/** Validates and brands a non-empty schematic `WireId`. */
export function asWireId(raw: string): WireId {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new RangeError(`Invalid WireId: ${String(raw)} (expected non-empty string)`);
  }
  return raw as WireId;
}

/** Validates and brands a non-empty schematic `SubcircuitId`. */
export function asSubcircuitId(raw: string): SubcircuitId {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new RangeError(`Invalid SubcircuitId: ${String(raw)} (expected non-empty string)`);
  }
  return raw as SubcircuitId;
}

/** Validates and brands an integer grid X coordinate (normalizing `-0` to `0`). */
export function asGridX(raw: number): GridX {
  if (!Number.isSafeInteger(raw)) {
    throw new RangeError(`Invalid GridX: ${String(raw)} (expected safe integer)`);
  }
  return (raw === 0 ? 0 : raw) as GridX;
}

/** Validates and brands an integer grid Y coordinate (normalizing `-0` to `0`). */
export function asGridY(raw: number): GridY {
  if (!Number.isSafeInteger(raw)) {
    throw new RangeError(`Invalid GridY: ${String(raw)} (expected safe integer)`);
  }
  return (raw === 0 ? 0 : raw) as GridY;
}

/** Type guard for 2-state binary `LogicLevel` (`0 | 1`). */
export function isLogicLevel(raw: unknown): raw is LogicLevel {
  return raw === 0 || raw === 1;
}

/** Monotonic 53-bit `ComponentId` allocator (`IPC_PROTOCOL.md` §2.3). */
export class ComponentIdAllocator {
  private nextId = 1;

  allocate(): ComponentId {
    if (this.nextId > MAX_SAFE_COMPONENT_ID) {
      throw new RangeError('ComponentIdAllocator exhausted MAX_SAFE_COMPONENT_ID');
    }
    const allocated = this.nextId as ComponentId;
    this.nextId += 1;
    return allocated;
  }

  advancePast(maxPersistedId: ComponentId): void {
    const validated = asComponentId(maxPersistedId);
    const candidateNext = validated + 1;
    if (candidateNext > this.nextId) {
      this.nextId = candidateNext;
    }
  }

  peekNextRaw(): number {
    return this.nextId;
  }
}
