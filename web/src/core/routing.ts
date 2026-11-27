import { type GridX, type GridY, type NodeId, type WireId, asGridX, asGridY } from './ids';
import type { WireSegment } from './schematic';

export type OrientationPreference = 'horizontal-first' | 'vertical-first';

export interface GridPoint {
  readonly x: GridX;
  readonly y: GridY;
}

export interface JunctionPoint extends GridPoint {
  readonly nodeId?: NodeId;
}

export interface CompiledJunctionPoint extends GridPoint {
  readonly nodeId: NodeId;
}

export type WireIdAllocator = () => WireId;

export interface NormalizeWireOptions {
  readonly pinPoints?: readonly GridPoint[];
}

export interface WireSplitCommitPlan {
  readonly nextWires: readonly WireSegment[];
  readonly removedWireIds: readonly WireId[];
  readonly addedWires: readonly WireSegment[];
  readonly changed: boolean;
}

export interface RawOrthogonalSegment {
  readonly x1: GridX;
  readonly y1: GridY;
  readonly x2: GridX;
  readonly y2: GridY;
}

interface ValidatedSegment {
  readonly id: WireId | null;
  readonly x1: GridX;
  readonly y1: GridY;
  readonly x2: GridX;
  readonly y2: GridY;
  readonly sourceIndex: number;
}

interface Interval {
  min: number;
  max: number;
}

interface CanonicalTarget {
  readonly axis: 'H' | 'V';
  readonly x1: GridX;
  readonly y1: GridY;
  readonly x2: GridX;
  readonly y2: GridY;
  readonly key: string;
}

function validatePoint(point: GridPoint): GridPoint {
  return {
    x: asGridX(point.x),
    y: asGridY(point.y),
  };
}

function isBetween(value: number, boundA: number, boundB: number): boolean {
  return (boundA <= value && value <= boundB) || (boundB <= value && value <= boundA);
}

function segmentCanonicalKey(x1: number, y1: number, x2: number, y2: number): string {
  const minX = Math.min(x1, x2);
  const maxX = Math.max(x1, x2);
  const minY = Math.min(y1, y2);
  const maxY = Math.max(y1, y2);
  if (minY === maxY) {
    return `H:${minY}:${minX}:${maxX}`;
  }
  return `V:${minX}:${minY}:${maxY}`;
}

function addBreakPoint(map: Map<number, Set<number>>, lineCoord: number, breakCoord: number): void {
  let set = map.get(lineCoord);
  if (set === undefined) {
    set = new Set<number>();
    map.set(lineCoord, set);
  }
  set.add(breakCoord);
}

function mergeLineIntervals(grouped: Map<number, Interval[]>): Map<number, Interval[]> {
  const merged = new Map<number, Interval[]>();
  for (const [lineCoord, rawList] of grouped.entries()) {
    const sorted = rawList.slice().sort((a, b) => a.min - b.min || a.max - b.max);
    const out: Interval[] = [];
    for (const item of sorted) {
      const last = out[out.length - 1];
      if (last !== undefined && item.min <= last.max) {
        if (item.max > last.max) {
          last.max = item.max;
        }
      } else {
        out.push({ min: item.min, max: item.max });
      }
    }
    merged.set(lineCoord, out);
  }
  return merged;
}

function intervalContains(intervals: readonly Interval[] | undefined, value: number): boolean {
  if (intervals === undefined || intervals.length === 0) {
    return false;
  }
  let lo = 0;
  let hi = intervals.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const item = intervals[mid];
    if (item === undefined) {
      break;
    }
    if (value < item.min) {
      hi = mid - 1;
    } else if (value > item.max) {
      lo = mid + 1;
    } else {
      return true;
    }
  }
  return false;
}

function computeCanonicalTargets(
  validatedExisting: readonly ValidatedSegment[],
  validatedNew: readonly ValidatedSegment[],
  validatedPins: readonly GridPoint[],
): readonly CanonicalTarget[] {
  const hGroups = new Map<number, Interval[]>();
  const vGroups = new Map<number, Interval[]>();
  const endpoints = new Map<string, GridPoint>();

  const collectSegment = (seg: ValidatedSegment): void => {
    if (seg.x1 === seg.x2 && seg.y1 === seg.y2) {
      return;
    }
    endpoints.set(`${seg.x1},${seg.y1}`, { x: seg.x1, y: seg.y1 });
    endpoints.set(`${seg.x2},${seg.y2}`, { x: seg.x2, y: seg.y2 });
    if (seg.y1 === seg.y2) {
      let list = hGroups.get(seg.y1);
      if (list === undefined) {
        list = [];
        hGroups.set(seg.y1, list);
      }
      list.push({ min: Math.min(seg.x1, seg.x2), max: Math.max(seg.x1, seg.x2) });
    } else {
      let list = vGroups.get(seg.x1);
      if (list === undefined) {
        list = [];
        vGroups.set(seg.x1, list);
      }
      list.push({ min: Math.min(seg.y1, seg.y2), max: Math.max(seg.y1, seg.y2) });
    }
  };

  for (const seg of validatedExisting) {
    collectSegment(seg);
  }
  for (const seg of validatedNew) {
    collectSegment(seg);
  }

  const mergedH = mergeLineIntervals(hGroups);
  const mergedV = mergeLineIntervals(vGroups);

  const hBreaks = new Map<number, Set<number>>();
  const vBreaks = new Map<number, Set<number>>();

  for (const ep of endpoints.values()) {
    if (intervalContains(mergedH.get(ep.y), ep.x) && intervalContains(mergedV.get(ep.x), ep.y)) {
      addBreakPoint(hBreaks, ep.y, ep.x);
      addBreakPoint(vBreaks, ep.x, ep.y);
    }
  }

  for (const pin of validatedPins) {
    addBreakPoint(hBreaks, pin.y, pin.x);
    addBreakPoint(vBreaks, pin.x, pin.y);
  }

  const targets: CanonicalTarget[] = [];

  for (const [yRaw, intervals] of mergedH.entries()) {
    const y = asGridY(yRaw);
    const breaks = hBreaks.get(yRaw);
    for (const iv of intervals) {
      const inner: number[] = [];
      if (breaks !== undefined) {
        for (const bx of breaks) {
          if (bx > iv.min && bx < iv.max) {
            inner.push(bx);
          }
        }
        inner.sort((a, b) => a - b);
      }
      let cursor = iv.min;
      for (const bx of inner) {
        const x1 = asGridX(cursor);
        const x2 = asGridX(bx);
        targets.push({
          axis: 'H',
          x1,
          y1: y,
          x2,
          y2: y,
          key: `H:${y}:${x1}:${x2}`,
        });
        cursor = bx;
      }
      const x1 = asGridX(cursor);
      const x2 = asGridX(iv.max);
      targets.push({
        axis: 'H',
        x1,
        y1: y,
        x2,
        y2: y,
        key: `H:${y}:${x1}:${x2}`,
      });
    }
  }

  for (const [xRaw, intervals] of mergedV.entries()) {
    const x = asGridX(xRaw);
    const breaks = vBreaks.get(xRaw);
    for (const iv of intervals) {
      const inner: number[] = [];
      if (breaks !== undefined) {
        for (const by of breaks) {
          if (by > iv.min && by < iv.max) {
            inner.push(by);
          }
        }
        inner.sort((a, b) => a - b);
      }
      let cursor = iv.min;
      for (const by of inner) {
        const y1 = asGridY(cursor);
        const y2 = asGridY(by);
        targets.push({
          axis: 'V',
          x1: x,
          y1,
          x2: x,
          y2,
          key: `V:${x}:${y1}:${y2}`,
        });
        cursor = by;
      }
      const y1 = asGridY(cursor);
      const y2 = asGridY(iv.max);
      targets.push({
        axis: 'V',
        x1: x,
        y1,
        x2: x,
        y2,
        key: `V:${x}:${y1}:${y2}`,
      });
    }
  }

  targets.sort(
    (a, b) =>
      a.x1 - b.x1 ||
      a.y1 - b.y1 ||
      a.x2 - b.x2 ||
      a.y2 - b.y2 ||
      (a.axis === b.axis ? 0 : a.axis === 'H' ? -1 : 1),
  );

  return targets;
}

function validateWireSegmentList(
  wires: readonly WireSegment[],
  contextName: string,
): ValidatedSegment[] {
  const out: ValidatedSegment[] = [];
  for (let i = 0; i < wires.length; i++) {
    const seg = wires[i];
    if (seg === undefined) continue;
    const x1 = asGridX(seg.x1);
    const y1 = asGridY(seg.y1);
    const x2 = asGridX(seg.x2);
    const y2 = asGridY(seg.y2);
    if (x1 !== x2 && y1 !== y2) {
      throw new RangeError(
        `${contextName} requires orthogonal wire segments, got (${x1},${y1}) -> (${x2},${y2})`,
      );
    }
    out.push({ id: seg.id, x1, y1, x2, y2, sourceIndex: i });
  }
  return out;
}

function reconcileNormalizedSegments(
  existingWires: readonly WireSegment[],
  validatedExisting: readonly ValidatedSegment[],
  newWires: readonly WireSegment[],
  validatedNew: readonly ValidatedSegment[],
  validatedPins: readonly GridPoint[],
  createWireId: WireIdAllocator,
  reuseNewIds: boolean,
): WireSplitCommitPlan {
  const targets = computeCanonicalTargets(validatedExisting, validatedNew, validatedPins);

  const existingAllIds = new Set<WireId>();
  const existingByKey = new Map<string, number[]>();
  for (let i = 0; i < existingWires.length; i++) {
    const orig = existingWires[i];
    const v = validatedExisting[i];
    if (orig === undefined || v === undefined) continue;
    existingAllIds.add(orig.id);
    if (v.x1 === v.x2 && v.y1 === v.y2) {
      continue;
    }
    const key = segmentCanonicalKey(v.x1, v.y1, v.x2, v.y2);
    let list = existingByKey.get(key);
    if (list === undefined) {
      list = [];
      existingByKey.set(key, list);
    }
    list.push(i);
  }

  const usedIds = new Set<WireId>();
  const preservedIndices = new Set<number>();
  const matchedTargets = new Array<boolean>(targets.length).fill(false);

  // Pass 1: preserve unchanged existing wires in-place
  for (let tIdx = 0; tIdx < targets.length; tIdx++) {
    const target = targets[tIdx];
    if (target === undefined) continue;
    const candidates = existingByKey.get(target.key);
    if (candidates === undefined) continue;
    for (const origIdx of candidates) {
      if (preservedIndices.has(origIdx)) continue;
      const orig = existingWires[origIdx];
      if (orig === undefined || usedIds.has(orig.id)) continue;
      preservedIndices.add(origIdx);
      usedIds.add(orig.id);
      matchedTargets[tIdx] = true;
      break;
    }
  }

  const newByKey = new Map<string, number[]>();
  const usedNewIndices = new Set<number>();
  if (reuseNewIds) {
    for (let i = 0; i < newWires.length; i++) {
      const v = validatedNew[i];
      if (v === undefined || (v.x1 === v.x2 && v.y1 === v.y2)) continue;
      const key = segmentCanonicalKey(v.x1, v.y1, v.x2, v.y2);
      let list = newByKey.get(key);
      if (list === undefined) {
        list = [];
        newByKey.set(key, list);
      }
      list.push(i);
    }
  }

  // Pass 2: build newly created/split/merged segments in deterministic target order
  const addedWires: WireSegment[] = [];
  for (let tIdx = 0; tIdx < targets.length; tIdx++) {
    if (matchedTargets[tIdx] === true) continue;
    const target = targets[tIdx];
    if (target === undefined) continue;

    let chosenId: WireId | undefined;
    if (reuseNewIds) {
      const candidates = newByKey.get(target.key);
      if (candidates !== undefined) {
        for (const newIdx of candidates) {
          if (usedNewIndices.has(newIdx)) continue;
          const nw = newWires[newIdx];
          if (nw === undefined || usedIds.has(nw.id) || existingAllIds.has(nw.id)) continue;
          usedNewIndices.add(newIdx);
          chosenId = nw.id;
          break;
        }
      }
    }

    if (chosenId === undefined) {
      chosenId = createWireId();
    }
    usedIds.add(chosenId);
    addedWires.push({
      id: chosenId,
      x1: target.x1,
      y1: target.y1,
      x2: target.x2,
      y2: target.y2,
      bitWidth: 1,
    });
  }

  const preservedWires: WireSegment[] = [];
  const removedWireIds: WireId[] = [];
  const seenRemovedIds = new Set<WireId>();

  for (let i = 0; i < existingWires.length; i++) {
    const orig = existingWires[i];
    const v = validatedExisting[i];
    if (orig === undefined || v === undefined) continue;
    if (preservedIndices.has(i)) {
      preservedWires.push({
        id: orig.id,
        x1: v.x1,
        y1: v.y1,
        x2: v.x2,
        y2: v.y2,
        bitWidth: 1,
      });
    } else if (!seenRemovedIds.has(orig.id)) {
      seenRemovedIds.add(orig.id);
      removedWireIds.push(orig.id);
    }
  }

  return {
    nextWires: [...preservedWires, ...addedWires],
    removedWireIds,
    addedWires,
    changed: removedWireIds.length > 0 || addedWires.length > 0,
  };
}

/**
 * Builds a grid-snapped Manhattan orthogonal polyline from `start` through `waypoints` to `end`,
 * simplifying consecutive duplicates and monotonic intermediate collinear points while preserving
 * 180-degree backtrack endpoints so overlapping reach is not lost before wire merging.
 */
export function buildManhattanPath(
  start: GridPoint,
  end: GridPoint,
  waypoints: readonly GridPoint[] = [],
  preference: OrientationPreference = 'horizontal-first',
): readonly GridPoint[] {
  const vStart = validatePoint(start);
  const vWaypoints = waypoints.map(validatePoint);
  const vEnd = validatePoint(end);

  const anchors: GridPoint[] = [vStart, ...vWaypoints, vEnd];
  const raw: GridPoint[] = [vStart];

  for (let i = 1; i < anchors.length; i++) {
    const a = anchors[i - 1];
    const b = anchors[i];
    if (a === undefined || b === undefined) continue;
    if (a.x === b.x && a.y === b.y) {
      continue;
    }
    if (a.x === b.x || a.y === b.y) {
      raw.push(b);
    } else if (preference === 'horizontal-first') {
      raw.push({ x: b.x, y: a.y });
      raw.push(b);
    } else {
      raw.push({ x: a.x, y: b.y });
      raw.push(b);
    }
  }

  const simplified: GridPoint[] = [];
  for (const pt of raw) {
    const top = simplified[simplified.length - 1];
    if (top !== undefined && top.x === pt.x && top.y === pt.y) {
      continue;
    }
    while (simplified.length >= 2) {
      const p0 = simplified[simplified.length - 2];
      const p1 = simplified[simplified.length - 1];
      if (p0 === undefined || p1 === undefined) break;
      const collapseVertical = p0.x === p1.x && p1.x === pt.x && isBetween(p1.y, p0.y, pt.y);
      const collapseHorizontal = p0.y === p1.y && p1.y === pt.y && isBetween(p1.x, p0.x, pt.x);
      if (collapseVertical || collapseHorizontal) {
        simplified.pop();
      } else {
        break;
      }
    }
    const nextTop = simplified[simplified.length - 1];
    if (nextTop === undefined || nextTop.x !== pt.x || nextTop.y !== pt.y) {
      simplified.push(pt);
    }
  }

  return simplified;
}

/**
 * Converts an orthogonal grid polyline into normalized, zero-length-pruned, collinear-merged
 * `WireSegment`s without wasting `WireId` allocations on pruned or merged legs.
 */
export function pointsToWireSegments(
  points: readonly GridPoint[],
  createWireId: WireIdAllocator,
): readonly WireSegment[] {
  const validatedPoints = points.map(validatePoint);
  if (validatedPoints.length < 2) {
    return [];
  }

  const rawSegments: ValidatedSegment[] = [];
  for (let i = 1; i < validatedPoints.length; i++) {
    const p0 = validatedPoints[i - 1];
    const p1 = validatedPoints[i];
    if (p0 === undefined || p1 === undefined) continue;
    if (p0.x === p1.x && p0.y === p1.y) {
      continue;
    }
    if (p0.x !== p1.x && p0.y !== p1.y) {
      throw new RangeError(
        `pointsToWireSegments requires orthogonal consecutive points, got (${p0.x},${p0.y}) -> (${p1.x},${p1.y})`,
      );
    }
    rawSegments.push({
      id: null,
      x1: p0.x,
      y1: p0.y,
      x2: p1.x,
      y2: p1.y,
      sourceIndex: rawSegments.length,
    });
  }

  if (rawSegments.length === 0) {
    return [];
  }

  return reconcileNormalizedSegments([], [], [], rawSegments, [], createWireId, false).addedWires;
}

/**
 * Splits wires at interior T-junctions/pins and merges overlapping or contiguous collinear
 * segments while keeping unbroken perpendicular crossovers separate and preserving unchanged `WireId`s.
 */
export function normalizeWireSegments(
  wires: readonly WireSegment[],
  createWireId: WireIdAllocator,
  options?: NormalizeWireOptions,
): readonly WireSegment[] {
  return planWireSplitCommit(wires, [], createWireId, options).nextWires;
}

/**
 * Plans an atomic wire commit that merges `newSegments` into `existingWires`, splitting at
 * interior junctions and `options.pinPoints` while preserving untouched wire IDs.
 */
export function planWireSplitCommit(
  existingWires: readonly WireSegment[],
  newSegments: readonly WireSegment[],
  createWireId: WireIdAllocator,
  options?: NormalizeWireOptions,
): WireSplitCommitPlan {
  const validatedExisting = validateWireSegmentList(existingWires, 'planWireSplitCommit');
  const validatedNew = validateWireSegmentList(newSegments, 'planWireSplitCommit');
  const validatedPins = (options?.pinPoints ?? []).map(validatePoint);
  return reconcileNormalizedSegments(
    existingWires,
    validatedExisting,
    newSegments,
    validatedNew,
    validatedPins,
    createWireId,
    true,
  );
}

/**
 * Internal helper for `rubberband.ts`: merges preserved original `WireSegment`s with un-IDed new
 * orthogonal segments, allocating real `WireId`s via `createWireId()` strictly for surviving new legs.
 */
export function commitRubberBandSegments(
  preservedOriginalWires: readonly WireSegment[],
  rawNewSegments: readonly RawOrthogonalSegment[],
  createWireId: WireIdAllocator,
  options?: NormalizeWireOptions,
): readonly WireSegment[] {
  const validatedExisting = validateWireSegmentList(
    preservedOriginalWires,
    'commitRubberBandSegments',
  );
  const validatedNew: ValidatedSegment[] = [];
  for (let i = 0; i < rawNewSegments.length; i++) {
    const seg = rawNewSegments[i];
    if (seg === undefined) continue;
    const x1 = asGridX(seg.x1);
    const y1 = asGridY(seg.y1);
    const x2 = asGridX(seg.x2);
    const y2 = asGridY(seg.y2);
    if (x1 !== x2 && y1 !== y2) {
      throw new RangeError(
        `commitRubberBandSegments requires orthogonal segments, got (${x1},${y1}) -> (${x2},${y2})`,
      );
    }
    validatedNew.push({ id: null, x1, y1, x2, y2, sourceIndex: i });
  }
  const validatedPins = (options?.pinPoints ?? []).map(validatePoint);
  return reconcileNormalizedSegments(
    preservedOriginalWires,
    validatedExisting,
    [],
    validatedNew,
    validatedPins,
    createWireId,
    false,
  ).nextWires;
}

interface JunctionCandidateSegment {
  readonly id: WireId;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly horizontal: boolean;
}

/**
 * Computes degree >= 3 orthogonal junction dots from normalized or unsplit wire segments.
 * Unbroken perpendicular crossovers are ignored. When `wireNodes` is supplied, every emitted
 * junction carries its resolved `nodeId`; otherwise `nodeId` is omitted.
 */
export function computeJunctionPoints(wires: readonly WireSegment[]): readonly JunctionPoint[];
export function computeJunctionPoints(
  wires: readonly WireSegment[],
  wireNodes: ReadonlyMap<WireId, NodeId>,
): readonly CompiledJunctionPoint[];
export function computeJunctionPoints(
  wires: readonly WireSegment[],
  wireNodes?: ReadonlyMap<WireId, NodeId>,
): readonly JunctionPoint[] {
  const horizByY = new Map<number, JunctionCandidateSegment[]>();
  const vertByX = new Map<number, JunctionCandidateSegment[]>();
  const nonOrthogonalFallback: JunctionCandidateSegment[] = [];
  const candidatePoints = new Map<string, GridPoint>();

  for (const w of wires) {
    const x1 = asGridX(w.x1);
    const y1 = asGridY(w.y1);
    const x2 = asGridX(w.x2);
    const y2 = asGridY(w.y2);
    if (x1 === x2 && y1 === y2) {
      continue;
    }
    if (x1 !== x2 && y1 !== y2) {
      continue;
    }
    const seg: JunctionCandidateSegment = {
      id: w.id,
      minX: Math.min(x1, x2),
      maxX: Math.max(x1, x2),
      minY: Math.min(y1, y2),
      maxY: Math.max(y1, y2),
      horizontal: y1 === y2,
    };
    if (seg.horizontal) {
      let bucket = horizByY.get(seg.minY);
      if (bucket === undefined) {
        bucket = [];
        horizByY.set(seg.minY, bucket);
      }
      bucket.push(seg);
    } else if (x1 === x2) {
      let bucket = vertByX.get(seg.minX);
      if (bucket === undefined) {
        bucket = [];
        vertByX.set(seg.minX, bucket);
      }
      bucket.push(seg);
    } else {
      nonOrthogonalFallback.push(seg);
    }
    candidatePoints.set(`${x1},${y1}`, { x: x1, y: y1 });
    candidatePoints.set(`${x2},${y2}`, { x: x2, y: y2 });
  }

  const junctions: JunctionPoint[] = [];

  for (const pt of candidatePoints.values()) {
    let rayMask = 0; // bit 0: W, bit 1: E, bit 2: N, bit 3: S
    let resolvedNodeId: NodeId | undefined;

    const hSegs = horizByY.get(pt.y);
    if (hSegs !== undefined) {
      for (const seg of hSegs) {
        if (pt.x < seg.minX || pt.x > seg.maxX) {
          continue;
        }
        if (resolvedNodeId === undefined && wireNodes !== undefined) {
          resolvedNodeId = wireNodes.get(seg.id);
        }
        if (seg.minX < pt.x) rayMask |= 1;
        if (pt.x < seg.maxX) rayMask |= 2;
      }
    }

    const vSegs = vertByX.get(pt.x);
    if (vSegs !== undefined) {
      for (const seg of vSegs) {
        if (pt.y < seg.minY || pt.y > seg.maxY) {
          continue;
        }
        if (resolvedNodeId === undefined && wireNodes !== undefined) {
          resolvedNodeId = wireNodes.get(seg.id);
        }
        if (seg.minY < pt.y) rayMask |= 4;
        if (pt.y < seg.maxY) rayMask |= 8;
      }
    }

    if (nonOrthogonalFallback.length > 0) {
      for (const seg of nonOrthogonalFallback) {
        if (pt.x < seg.minX || pt.x > seg.maxX || pt.y < seg.minY || pt.y > seg.maxY) {
          continue;
        }
        if (resolvedNodeId === undefined && wireNodes !== undefined) {
          resolvedNodeId = wireNodes.get(seg.id);
        }
        if (seg.horizontal) {
          if (seg.minX < pt.x) rayMask |= 1;
          if (pt.x < seg.maxX) rayMask |= 2;
        } else {
          if (seg.minY < pt.y) rayMask |= 4;
          if (pt.y < seg.maxY) rayMask |= 8;
        }
      }
    }

    const rayCount =
      (rayMask & 1) + ((rayMask >> 1) & 1) + ((rayMask >> 2) & 1) + ((rayMask >> 3) & 1);

    if (rayCount >= 3) {
      junctions.push(
        resolvedNodeId !== undefined
          ? { x: pt.x, y: pt.y, nodeId: resolvedNodeId }
          : { x: pt.x, y: pt.y },
      );
    }
  }

  junctions.sort((a, b) => a.y - b.y || a.x - b.x);
  return junctions;
}
