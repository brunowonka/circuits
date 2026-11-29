import { getComponentPinWorldPositions } from './catalog';
import { type ComponentId, type GridX, type GridY, type WireId, asGridX, asGridY } from './ids';
import {
  type GridPoint,
  type RawOrthogonalSegment,
  type WireIdAllocator,
  commitRubberBandSegments,
} from './routing';
import {
  type CustomIcRegistry,
  type PlacedComponent,
  type SchematicDocument,
  type WireSegment,
  withComponentIsolatedPins,
} from './schematic';

export interface RubberBandPlan {
  readonly nextComponents: readonly PlacedComponent[];
  readonly nextWires: readonly WireSegment[];
  readonly removedWireIds: readonly WireId[];
  readonly addedWires: readonly WireSegment[];
  readonly updatedWires: readonly WireSegment[];
}

interface WorkingWire {
  readonly originalWire: WireSegment | null;
  readonly x1: GridX;
  readonly y1: GridY;
  readonly x2: GridX;
  readonly y2: GridY;
  readonly clusterId: number;
}

interface OccupiedSegment extends RawOrthogonalSegment {
  readonly clusterId: number;
}

interface PendingDogleg {
  readonly npx: GridX;
  readonly npy: GridY;
  readonly qx: GridX;
  readonly qy: GridY;
  readonly isHorizontal: boolean;
  readonly clusterId: number;
}

interface OccupiedPointEntry {
  readonly x: GridX;
  readonly y: GridY;
  readonly clusters: Set<number>;
}

interface DoglegRouteResult {
  readonly legs: readonly RawOrthogonalSegment[];
  readonly collisions: number;
}

interface GridBoundingBox {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

class DisjointSet {
  private readonly parent: number[] = [];

  constructor(size: number) {
    for (let i = 0; i < size; i++) {
      this.parent.push(i);
    }
  }

  find(x: number): number {
    let curr = x;
    while (true) {
      const p = this.parent[curr];
      if (p === undefined || p === curr) {
        break;
      }
      const gp = this.parent[p];
      if (gp !== undefined) {
        this.parent[curr] = gp;
      }
      curr = p;
    }
    return curr;
  }

  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) {
      this.parent[rb] = ra;
    }
  }
}

function isPointOnOrthogonalSegment(px: number, py: number, seg: RawOrthogonalSegment): boolean {
  const minX = Math.min(seg.x1, seg.x2);
  const maxX = Math.max(seg.x1, seg.x2);
  const minY = Math.min(seg.y1, seg.y2);
  const maxY = Math.max(seg.y1, seg.y2);
  return px >= minX && px <= maxX && py >= minY && py <= maxY;
}

function orthogonalSegmentsConnect(a: RawOrthogonalSegment, b: RawOrthogonalSegment): boolean {
  return (
    isPointOnOrthogonalSegment(a.x1, a.y1, b) ||
    isPointOnOrthogonalSegment(a.x2, a.y2, b) ||
    isPointOnOrthogonalSegment(b.x1, b.y1, a) ||
    isPointOnOrthogonalSegment(b.x2, b.y2, a)
  );
}

function pushNonZeroRaw(
  out: RawOrthogonalSegment[],
  x1: GridX,
  y1: GridY,
  x2: GridX,
  y2: GridY,
): void {
  if (x1 === x2 && y1 === y2) {
    return;
  }
  out.push({ x1, y1, x2, y2 });
}

function buildDoglegLegs(dogleg: PendingDogleg, midCoord: number): RawOrthogonalSegment[] {
  const legs: RawOrthogonalSegment[] = [];
  if (dogleg.isHorizontal) {
    const midX = asGridX(midCoord);
    pushNonZeroRaw(legs, dogleg.npx, dogleg.npy, midX, dogleg.npy);
    pushNonZeroRaw(legs, midX, dogleg.npy, midX, dogleg.qy);
    pushNonZeroRaw(legs, midX, dogleg.qy, dogleg.qx, dogleg.qy);
  } else {
    const midY = asGridY(midCoord);
    pushNonZeroRaw(legs, dogleg.npx, dogleg.npy, dogleg.npx, midY);
    pushNonZeroRaw(legs, dogleg.npx, midY, dogleg.qx, midY);
    pushNonZeroRaw(legs, dogleg.qx, midY, dogleg.qx, dogleg.qy);
  }
  return legs;
}

function countDoglegCollisions(
  legs: readonly RawOrthogonalSegment[],
  dogleg: PendingDogleg,
  occupiedSegments: readonly OccupiedSegment[],
  occupiedPoints: readonly OccupiedPointEntry[],
): number {
  let collisions = 0;
  for (const seg of occupiedSegments) {
    if (seg.clusterId === dogleg.clusterId) {
      continue;
    }
    if (legs.some((leg) => orthogonalSegmentsConnect(leg, seg))) {
      collisions += 1;
    }
  }
  for (const pt of occupiedPoints) {
    if (
      (pt.x === dogleg.npx && pt.y === dogleg.npy) ||
      (pt.x === dogleg.qx && pt.y === dogleg.qy)
    ) {
      continue;
    }
    if (pt.clusters.size === 1 && pt.clusters.has(dogleg.clusterId)) {
      continue;
    }
    if (legs.some((leg) => isPointOnOrthogonalSegment(pt.x, pt.y, leg))) {
      collisions += 1;
    }
  }
  return collisions;
}

function legCollides(
  leg: RawOrthogonalSegment,
  dogleg: PendingDogleg,
  occupiedSegments: readonly OccupiedSegment[],
  occupiedPoints: readonly OccupiedPointEntry[],
): boolean {
  for (const seg of occupiedSegments) {
    if (seg.clusterId === dogleg.clusterId) {
      continue;
    }
    if (orthogonalSegmentsConnect(leg, seg)) {
      return true;
    }
  }
  for (const pt of occupiedPoints) {
    if (
      (pt.x === dogleg.npx && pt.y === dogleg.npy) ||
      (pt.x === dogleg.qx && pt.y === dogleg.qy)
    ) {
      continue;
    }
    if (pt.clusters.size === 1 && pt.clusters.has(dogleg.clusterId)) {
      continue;
    }
    if (isPointOnOrthogonalSegment(pt.x, pt.y, leg)) {
      return true;
    }
  }
  return false;
}

function legsCollideWithSegments(
  legs: readonly RawOrthogonalSegment[],
  clusterId: number,
  placed: readonly OccupiedSegment[],
): boolean {
  for (const seg of placed) {
    if (seg.clusterId === clusterId) {
      continue;
    }
    if (legs.some((leg) => orthogonalSegmentsConnect(leg, seg))) {
      return true;
    }
  }
  return false;
}

function legKey(legs: readonly RawOrthogonalSegment[]): string {
  return legs.map((l) => `${l.x1},${l.y1},${l.x2},${l.y2}`).join('|');
}

function enumerateThreeSegmentCandidates(
  dogleg: PendingDogleg,
  occupiedSegments: readonly OccupiedSegment[],
  occupiedPoints: readonly OccupiedPointEntry[],
  pendingCount: number,
  stopOnZero: boolean,
  maxZeroCandidates: number,
): {
  readonly best: DoglegRouteResult;
  readonly zeroCandidates: readonly (readonly RawOrthogonalSegment[])[];
} {
  const zeroCandidates: RawOrthogonalSegment[][] = [];
  const seenKeys = new Set<string>();
  let bestLegs: readonly RawOrthogonalSegment[] = [];
  let bestCollisions = Number.POSITIVE_INFINITY;

  const probeOrientation = (oriented: PendingDogleg): boolean => {
    const isStraightAligned = oriented.isHorizontal
      ? oriented.npy === oriented.qy
      : oriented.npx === oriented.qx;
    const baseMid = oriented.isHorizontal
      ? Math.trunc((oriented.npx + oriented.qx) / 2)
      : Math.trunc((oriented.npy + oriented.qy) / 2);

    const tryMid = (midCoord: number): boolean => {
      const legs = buildDoglegLegs(oriented, midCoord);
      const key = legKey(legs);
      if (seenKeys.has(key)) {
        return false;
      }
      seenKeys.add(key);
      const collisions = countDoglegCollisions(legs, dogleg, occupiedSegments, occupiedPoints);
      if (collisions < bestCollisions) {
        bestCollisions = collisions;
        bestLegs = legs;
      }
      if (collisions === 0) {
        zeroCandidates.push(legs);
        if (stopOnZero || zeroCandidates.length >= maxZeroCandidates) {
          return true;
        }
      }
      return false;
    };

    if (tryMid(baseMid)) {
      return true;
    }
    if (isStraightAligned) {
      // Any midCoord outside [min, max] when endpoint axes already coincide creates foldback stubs.
      return false;
    }

    const span = oriented.isHorizontal
      ? Math.abs(oriented.npx - oriented.qx)
      : Math.abs(oriented.npy - oriented.qy);
    const searchRadius = span + occupiedSegments.length + pendingCount + 16;
    for (let offset = 1; offset <= searchRadius; offset++) {
      for (const sign of [1, -1] as const) {
        if (tryMid(baseMid + sign * offset)) {
          return true;
        }
      }
    }
    return false;
  };

  if (!probeOrientation(dogleg)) {
    probeOrientation({ ...dogleg, isHorizontal: !dogleg.isHorizontal });
  }

  return {
    best: { legs: bestLegs, collisions: bestCollisions },
    zeroCandidates,
  };
}

function chooseDoglegLegs(
  dogleg: PendingDogleg,
  occupiedSegments: readonly OccupiedSegment[],
  occupiedPoints: readonly OccupiedPointEntry[],
  pendingCount: number,
): DoglegRouteResult {
  return enumerateThreeSegmentCandidates(
    dogleg,
    occupiedSegments,
    occupiedPoints,
    pendingCount,
    true,
    1,
  ).best;
}

function hasSimpleFiveSegmentGeometry(legs: readonly RawOrthogonalSegment[]): boolean {
  if (legs.length < 4) {
    return false;
  }
  for (let i = 0; i < legs.length; i++) {
    const li = legs[i];
    if (li === undefined) continue;
    for (let j = i + 2; j < legs.length; j++) {
      const lj = legs[j];
      if (lj === undefined) continue;
      if (orthogonalSegmentsConnect(li, lj)) {
        return false;
      }
    }
  }
  return true;
}

function buildOrderedDetourCoords(
  localMin: number,
  localMax: number,
  bboxMin: number,
  bboxMax: number,
  radius: number,
): readonly number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  const push = (v: number): void => {
    if (!seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  };
  for (let d = 1; d <= radius; d++) {
    push(localMax + d);
    push(localMin - d);
  }
  for (let d = 1; d <= Math.min(12, radius); d++) {
    push(bboxMax + d);
    push(bboxMin - d);
  }
  return out;
}

function chooseFiveSegmentDetourLegs(
  dogleg: PendingDogleg,
  occupiedSegments: readonly OccupiedSegment[],
  occupiedPoints: readonly OccupiedPointEntry[],
  bbox: GridBoundingBox,
  pendingCount: number,
): DoglegRouteResult | null {
  const maxAxisCandidates = 12;
  const axisRadius = pendingCount * 2 + 16;
  const detourRadius =
    Math.max(Math.abs(dogleg.npx - dogleg.qx), Math.abs(dogleg.npy - dogleg.qy)) +
    pendingCount * 2 +
    16;

  let bestResult: DoglegRouteResult | null = null;

  const tryHorizontalExit = (): DoglegRouteResult | null => {
    const dir1 = dogleg.npx >= dogleg.qx ? 1 : -1;
    const dir2 = dogleg.qx >= dogleg.npx ? 1 : -1;

    const validC1s: { readonly coord: GridX; readonly leg1: RawOrthogonalSegment }[] = [];
    for (let d = 1; d <= axisRadius && validC1s.length < maxAxisCandidates; d++) {
      for (const step of [dir1 * d, -dir1 * d]) {
        const c1 = asGridX(dogleg.npx + step);
        const leg1: RawOrthogonalSegment = {
          x1: dogleg.npx,
          y1: dogleg.npy,
          x2: c1,
          y2: dogleg.npy,
        };
        if (!legCollides(leg1, dogleg, occupiedSegments, occupiedPoints)) {
          validC1s.push({ coord: c1, leg1 });
          if (validC1s.length >= maxAxisCandidates) break;
        }
      }
    }

    const validC2s: { readonly coord: GridX; readonly leg5: RawOrthogonalSegment }[] = [];
    for (let d = 1; d <= axisRadius && validC2s.length < maxAxisCandidates; d++) {
      for (const step of [dir2 * d, -dir2 * d]) {
        const c2 = asGridX(dogleg.qx + step);
        const leg5: RawOrthogonalSegment = {
          x1: c2,
          y1: dogleg.qy,
          x2: dogleg.qx,
          y2: dogleg.qy,
        };
        if (!legCollides(leg5, dogleg, occupiedSegments, occupiedPoints)) {
          validC2s.push({ coord: c2, leg5 });
          if (validC2s.length >= maxAxisCandidates) break;
        }
      }
    }

    if (validC1s.length === 0 || validC2s.length === 0) {
      return null;
    }

    const localMinY = Math.min(dogleg.npy, dogleg.qy);
    const localMaxY = Math.max(dogleg.npy, dogleg.qy);
    const detourYs = buildOrderedDetourCoords(
      localMinY,
      localMaxY,
      bbox.minY,
      bbox.maxY,
      detourRadius,
    );

    for (const c1Item of validC1s) {
      for (const rawDetourY of detourYs) {
        if (rawDetourY === dogleg.npy || rawDetourY === dogleg.qy) {
          continue;
        }
        const detourY = asGridY(rawDetourY);
        const leg2: RawOrthogonalSegment = {
          x1: c1Item.coord,
          y1: dogleg.npy,
          x2: c1Item.coord,
          y2: detourY,
        };
        if (legCollides(leg2, dogleg, occupiedSegments, occupiedPoints)) {
          continue;
        }
        for (const c2Item of validC2s) {
          if (c1Item.coord === c2Item.coord) {
            continue;
          }
          const leg4: RawOrthogonalSegment = {
            x1: c2Item.coord,
            y1: detourY,
            x2: c2Item.coord,
            y2: dogleg.qy,
          };
          if (legCollides(leg4, dogleg, occupiedSegments, occupiedPoints)) {
            continue;
          }
          const leg3: RawOrthogonalSegment = {
            x1: c1Item.coord,
            y1: detourY,
            x2: c2Item.coord,
            y2: detourY,
          };
          if (legCollides(leg3, dogleg, occupiedSegments, occupiedPoints)) {
            continue;
          }
          const candidateLegs = [c1Item.leg1, leg2, leg3, leg4, c2Item.leg5];
          if (hasSimpleFiveSegmentGeometry(candidateLegs)) {
            return { legs: candidateLegs, collisions: 0 };
          }
        }
      }
    }

    // Fallback best-effort sample if zero-collision horizontal-exit route did not exist
    const fallbackC1 = validC1s[0];
    const fallbackC2 = validC2s.find((item) => item.coord !== fallbackC1?.coord);
    const fallbackDetour = detourYs.find((y) => y !== dogleg.npy && y !== dogleg.qy);
    if (fallbackC1 !== undefined && fallbackC2 !== undefined && fallbackDetour !== undefined) {
      const dy = asGridY(fallbackDetour);
      const legs: RawOrthogonalSegment[] = [
        fallbackC1.leg1,
        { x1: fallbackC1.coord, y1: dogleg.npy, x2: fallbackC1.coord, y2: dy },
        { x1: fallbackC1.coord, y1: dy, x2: fallbackC2.coord, y2: dy },
        { x1: fallbackC2.coord, y1: dy, x2: fallbackC2.coord, y2: dogleg.qy },
        fallbackC2.leg5,
      ];
      if (hasSimpleFiveSegmentGeometry(legs)) {
        return {
          legs,
          collisions: countDoglegCollisions(legs, dogleg, occupiedSegments, occupiedPoints),
        };
      }
    }
    return null;
  };

  const tryVerticalExit = (): DoglegRouteResult | null => {
    const dir1 = dogleg.npy >= dogleg.qy ? 1 : -1;
    const dir2 = dogleg.qy >= dogleg.npy ? 1 : -1;

    const validR1s: { readonly coord: GridY; readonly leg1: RawOrthogonalSegment }[] = [];
    for (let d = 1; d <= axisRadius && validR1s.length < maxAxisCandidates; d++) {
      for (const step of [dir1 * d, -dir1 * d]) {
        const r1 = asGridY(dogleg.npy + step);
        const leg1: RawOrthogonalSegment = {
          x1: dogleg.npx,
          y1: dogleg.npy,
          x2: dogleg.npx,
          y2: r1,
        };
        if (!legCollides(leg1, dogleg, occupiedSegments, occupiedPoints)) {
          validR1s.push({ coord: r1, leg1 });
          if (validR1s.length >= maxAxisCandidates) break;
        }
      }
    }

    const validR2s: { readonly coord: GridY; readonly leg5: RawOrthogonalSegment }[] = [];
    for (let d = 1; d <= axisRadius && validR2s.length < maxAxisCandidates; d++) {
      for (const step of [dir2 * d, -dir2 * d]) {
        const r2 = asGridY(dogleg.qy + step);
        const leg5: RawOrthogonalSegment = {
          x1: dogleg.qx,
          y1: r2,
          x2: dogleg.qx,
          y2: dogleg.qy,
        };
        if (!legCollides(leg5, dogleg, occupiedSegments, occupiedPoints)) {
          validR2s.push({ coord: r2, leg5 });
          if (validR2s.length >= maxAxisCandidates) break;
        }
      }
    }

    if (validR1s.length === 0 || validR2s.length === 0) {
      return null;
    }

    const localMinX = Math.min(dogleg.npx, dogleg.qx);
    const localMaxX = Math.max(dogleg.npx, dogleg.qx);
    const detourXs = buildOrderedDetourCoords(
      localMinX,
      localMaxX,
      bbox.minX,
      bbox.maxX,
      detourRadius,
    );

    for (const r1Item of validR1s) {
      for (const rawDetourX of detourXs) {
        if (rawDetourX === dogleg.npx || rawDetourX === dogleg.qx) {
          continue;
        }
        const detourX = asGridX(rawDetourX);
        const leg2: RawOrthogonalSegment = {
          x1: dogleg.npx,
          y1: r1Item.coord,
          x2: detourX,
          y2: r1Item.coord,
        };
        if (legCollides(leg2, dogleg, occupiedSegments, occupiedPoints)) {
          continue;
        }
        for (const r2Item of validR2s) {
          if (r1Item.coord === r2Item.coord) {
            continue;
          }
          const leg4: RawOrthogonalSegment = {
            x1: detourX,
            y1: r2Item.coord,
            x2: dogleg.qx,
            y2: r2Item.coord,
          };
          if (legCollides(leg4, dogleg, occupiedSegments, occupiedPoints)) {
            continue;
          }
          const leg3: RawOrthogonalSegment = {
            x1: detourX,
            y1: r1Item.coord,
            x2: detourX,
            y2: r2Item.coord,
          };
          if (legCollides(leg3, dogleg, occupiedSegments, occupiedPoints)) {
            continue;
          }
          const candidateLegs = [r1Item.leg1, leg2, leg3, leg4, r2Item.leg5];
          if (hasSimpleFiveSegmentGeometry(candidateLegs)) {
            return { legs: candidateLegs, collisions: 0 };
          }
        }
      }
    }

    const fallbackR1 = validR1s[0];
    const fallbackR2 = validR2s.find((item) => item.coord !== fallbackR1?.coord);
    const fallbackDetour = detourXs.find((x) => x !== dogleg.npx && x !== dogleg.qx);
    if (fallbackR1 !== undefined && fallbackR2 !== undefined && fallbackDetour !== undefined) {
      const dxCoord = asGridX(fallbackDetour);
      const legs: RawOrthogonalSegment[] = [
        fallbackR1.leg1,
        { x1: dogleg.npx, y1: fallbackR1.coord, x2: dxCoord, y2: fallbackR1.coord },
        { x1: dxCoord, y1: fallbackR1.coord, x2: dxCoord, y2: fallbackR2.coord },
        { x1: dxCoord, y1: fallbackR2.coord, x2: dogleg.qx, y2: fallbackR2.coord },
        fallbackR2.leg5,
      ];
      if (hasSimpleFiveSegmentGeometry(legs)) {
        return {
          legs,
          collisions: countDoglegCollisions(legs, dogleg, occupiedSegments, occupiedPoints),
        };
      }
    }
    return null;
  };

  const modes = dogleg.isHorizontal
    ? [tryHorizontalExit, tryVerticalExit]
    : [tryVerticalExit, tryHorizontalExit];
  for (const runMode of modes) {
    const res = runMode();
    if (res !== null) {
      if (res.collisions === 0) {
        return res;
      }
      if (bestResult === null || res.collisions < bestResult.collisions) {
        bestResult = res;
      }
    }
  }

  return bestResult;
}

function sortPendingDoglegs(
  pendingDoglegs: readonly PendingDogleg[],
  dx: number,
  dy: number,
): readonly PendingDogleg[] {
  return pendingDoglegs
    .map((dogleg, index) => ({ dogleg, index }))
    .sort((a, b) => {
      const da = a.dogleg;
      const db = b.dogleg;
      if (da.isHorizontal !== db.isHorizontal) {
        return da.isHorizontal ? -1 : 1;
      }
      if (da.isHorizontal) {
        const yOrder = dy > 0 ? db.qy - da.qy : da.qy - db.qy;
        if (yOrder !== 0) return yOrder;
        const xOrder = dx > 0 ? db.qx - da.qx : da.qx - db.qx;
        if (xOrder !== 0) return xOrder;
      } else {
        const xOrder = dx > 0 ? db.qx - da.qx : da.qx - db.qx;
        if (xOrder !== 0) return xOrder;
        const yOrder = dy > 0 ? db.qy - da.qy : da.qy - db.qy;
        if (yOrder !== 0) return yOrder;
      }
      return a.index - b.index;
    })
    .map((entry) => entry.dogleg);
}

function computeBoundingBox(
  occupiedSegments: readonly OccupiedSegment[],
  occupiedPoints: readonly OccupiedPointEntry[],
): GridBoundingBox {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const seg of occupiedSegments) {
    minX = Math.min(minX, seg.x1, seg.x2);
    maxX = Math.max(maxX, seg.x1, seg.x2);
    minY = Math.min(minY, seg.y1, seg.y2);
    maxY = Math.max(maxY, seg.y1, seg.y2);
  }
  for (const pt of occupiedPoints) {
    minX = Math.min(minX, pt.x);
    maxX = Math.max(maxX, pt.x);
    minY = Math.min(minY, pt.y);
    maxY = Math.max(maxY, pt.y);
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, maxX: 0, minY: 0, maxY: 0 };
  }
  return { minX, maxX, minY, maxY };
}

function solveClusterWithBoundedBacktracking(
  clusterDoglegs: readonly PendingDogleg[],
  baseOccupied: readonly OccupiedSegment[],
  occupiedPoints: readonly OccupiedPointEntry[],
  totalPendingCount: number,
): readonly (readonly RawOrthogonalSegment[])[] | null {
  const maxCandidatesPerDogleg = 12;
  const stepBudget = 256;

  const candidateLists: (readonly (readonly RawOrthogonalSegment[])[])[] = [];
  for (const dogleg of clusterDoglegs) {
    const { zeroCandidates } = enumerateThreeSegmentCandidates(
      dogleg,
      baseOccupied,
      occupiedPoints,
      totalPendingCount,
      false,
      maxCandidatesPerDogleg,
    );
    if (zeroCandidates.length === 0) {
      return null;
    }
    candidateLists.push(zeroCandidates);
  }

  // Order most-constrained doglegs first (MRV) for rapid pruning while preserving tie-break order
  const order = clusterDoglegs
    .map((_, idx) => idx)
    .sort((a, b) => {
      const lenA = candidateLists[a]?.length ?? 0;
      const lenB = candidateLists[b]?.length ?? 0;
      return lenA - lenB || a - b;
    });

  const assigned: (readonly RawOrthogonalSegment[] | undefined)[] = new Array(
    clusterDoglegs.length,
  ).fill(undefined);
  const placedInCluster: OccupiedSegment[] = [];
  let steps = 0;

  const dfs = (depth: number): boolean => {
    if (depth === order.length) {
      return true;
    }
    const itemIdx = order[depth];
    if (itemIdx === undefined) {
      return false;
    }
    const dogleg = clusterDoglegs[itemIdx];
    const candidates = candidateLists[itemIdx];
    if (dogleg === undefined || candidates === undefined) {
      return false;
    }
    for (const legs of candidates) {
      if (steps >= stepBudget) {
        return false;
      }
      steps += 1;
      if (legsCollideWithSegments(legs, dogleg.clusterId, placedInCluster)) {
        continue;
      }
      assigned[itemIdx] = legs;
      const prevLen = placedInCluster.length;
      for (const leg of legs) {
        placedInCluster.push({ ...leg, clusterId: dogleg.clusterId });
      }
      if (dfs(depth + 1)) {
        return true;
      }
      placedInCluster.length = prevLen;
      assigned[itemIdx] = undefined;
    }
    return false;
  };

  if (!dfs(0)) {
    return null;
  }

  const result: (readonly RawOrthogonalSegment[])[] = [];
  for (let i = 0; i < clusterDoglegs.length; i++) {
    const legs = assigned[i];
    if (legs === undefined) {
      return null;
    }
    result.push(legs);
  }
  return result;
}

function routeClusterWithFiveSegmentFallback(
  clusterDoglegs: readonly PendingDogleg[],
  baseOccupied: readonly OccupiedSegment[],
  occupiedPoints: readonly OccupiedPointEntry[],
  bbox: GridBoundingBox,
  totalPendingCount: number,
): {
  readonly routes: readonly (readonly RawOrthogonalSegment[])[];
  readonly collisions: number;
} {
  const runPass = (
    order: readonly number[],
  ): {
    readonly routes: readonly (readonly RawOrthogonalSegment[])[];
    readonly collisions: number;
  } => {
    const workingOccupied = [...baseOccupied];
    const routes: (readonly RawOrthogonalSegment[])[] = new Array(clusterDoglegs.length);
    let totalCollisions = 0;

    for (const idx of order) {
      const dogleg = clusterDoglegs[idx];
      if (dogleg === undefined) continue;
      let best = chooseDoglegLegs(dogleg, workingOccupied, occupiedPoints, totalPendingCount);
      if (best.collisions > 0) {
        const detour = chooseFiveSegmentDetourLegs(
          dogleg,
          workingOccupied,
          occupiedPoints,
          bbox,
          totalPendingCount,
        );
        if (detour !== null && detour.collisions < best.collisions) {
          best = detour;
        }
      }
      routes[idx] = best.legs;
      totalCollisions += best.collisions;
      for (const leg of best.legs) {
        workingOccupied.push({ ...leg, clusterId: dogleg.clusterId });
      }
    }
    return { routes, collisions: totalCollisions };
  };

  const forwardOrder = clusterDoglegs.map((_, idx) => idx);
  let bestPass = runPass(forwardOrder);
  if (bestPass.collisions === 0 || clusterDoglegs.length <= 1) {
    return bestPass;
  }

  // If any wire in the bundle collided, retry prioritizing wires with zero 3-segment options or reversed order
  const reverseOrder = [...forwardOrder].reverse();
  const reversePass = runPass(reverseOrder);
  if (reversePass.collisions < bestPass.collisions) {
    bestPass = reversePass;
  }
  return bestPass;
}

function routePendingDoglegs(
  rawPendingDoglegs: readonly PendingDogleg[],
  baseOccupiedSegments: readonly OccupiedSegment[],
  occupiedPoints: readonly OccupiedPointEntry[],
  dx: number,
  dy: number,
): readonly RawOrthogonalSegment[] {
  if (rawPendingDoglegs.length === 0) {
    return [];
  }

  // Layer 1: Direction-aware ordering
  const sortedDoglegs = sortPendingDoglegs(rawPendingDoglegs, dx, dy);

  // Fast greedy Pass 5b
  const greedyOccupied = [...baseOccupiedSegments];
  const greedyRoutes: DoglegRouteResult[] = [];
  let greedyTotalCollisions = 0;
  for (const dogleg of sortedDoglegs) {
    const res = chooseDoglegLegs(dogleg, greedyOccupied, occupiedPoints, sortedDoglegs.length);
    greedyRoutes.push(res);
    greedyTotalCollisions += res.collisions;
    for (const leg of res.legs) {
      greedyOccupied.push({ ...leg, clusterId: dogleg.clusterId });
    }
  }

  if (greedyTotalCollisions === 0) {
    const out: RawOrthogonalSegment[] = [];
    for (const res of greedyRoutes) {
      out.push(...res.legs);
    }
    return out;
  }

  // Partition doglegs into expanded-AABB connected components so unrelated doglegs stay O(1)
  const count = sortedDoglegs.length;
  const pad = 16 + count;
  const boxes = sortedDoglegs.map((d, idx) => {
    const greedy = greedyRoutes[idx];
    let minX = Math.min(d.npx, d.qx);
    let maxX = Math.max(d.npx, d.qx);
    let minY = Math.min(d.npy, d.qy);
    let maxY = Math.max(d.npy, d.qy);
    if (greedy !== undefined) {
      for (const leg of greedy.legs) {
        minX = Math.min(minX, leg.x1, leg.x2);
        maxX = Math.max(maxX, leg.x1, leg.x2);
        minY = Math.min(minY, leg.y1, leg.y2);
        maxY = Math.max(maxY, leg.y1, leg.y2);
      }
    }
    return {
      minX: minX - pad,
      maxX: maxX + pad,
      minY: minY - pad,
      maxY: maxY + pad,
    };
  });

  const compUf = new DisjointSet(count);
  for (let i = 0; i < count; i++) {
    const bi = boxes[i];
    if (bi === undefined) continue;
    for (let j = i + 1; j < count; j++) {
      const bj = boxes[j];
      if (bj === undefined) continue;
      if (bi.minX <= bj.maxX && bj.minX <= bi.maxX && bi.minY <= bj.maxY && bj.minY <= bi.maxY) {
        compUf.union(i, j);
      }
    }
  }

  const componentMembers = new Map<number, number[]>();
  const componentCollides = new Set<number>();
  for (let i = 0; i < count; i++) {
    const root = compUf.find(i);
    let list = componentMembers.get(root);
    if (list === undefined) {
      list = [];
      componentMembers.set(root, list);
    }
    list.push(i);
    if ((greedyRoutes[i]?.collisions ?? 0) > 0) {
      componentCollides.add(root);
    }
  }

  const finalRoutes: (readonly RawOrthogonalSegment[])[] = new Array(count);
  const committedOccupied = [...baseOccupiedSegments];

  // Keep greedy routes for all zero-collision components first
  for (const [root, members] of componentMembers.entries()) {
    if (componentCollides.has(root)) {
      continue;
    }
    for (const idx of members) {
      const dogleg = sortedDoglegs[idx];
      const res = greedyRoutes[idx];
      if (dogleg === undefined || res === undefined) continue;
      finalRoutes[idx] = res.legs;
      for (const leg of res.legs) {
        committedOccupied.push({ ...leg, clusterId: dogleg.clusterId });
      }
    }
  }

  const bbox = computeBoundingBox(committedOccupied, occupiedPoints);

  // Layer 2 & Layer 3 for colliding components
  for (const [root, members] of componentMembers.entries()) {
    if (!componentCollides.has(root)) {
      continue;
    }
    const clusterDoglegs: PendingDogleg[] = [];
    for (const idx of members) {
      const dogleg = sortedDoglegs[idx];
      if (dogleg !== undefined) {
        clusterDoglegs.push(dogleg);
      }
    }

    // Layer 2: Bounded backtracking over 3-segment zero-collision candidates
    let resolvedRoutes = solveClusterWithBoundedBacktracking(
      clusterDoglegs,
      committedOccupied,
      occupiedPoints,
      count,
    );

    // Layer 3: 5-segment orthogonal detour fallback when 3-segment Z-doglegs are impossible
    if (resolvedRoutes === null) {
      const fallback = routeClusterWithFiveSegmentFallback(
        clusterDoglegs,
        committedOccupied,
        occupiedPoints,
        bbox,
        count,
      );
      let greedyClusterCollisions = 0;
      for (const idx of members) {
        greedyClusterCollisions += greedyRoutes[idx]?.collisions ?? 0;
      }
      if (fallback.collisions <= greedyClusterCollisions) {
        resolvedRoutes = fallback.routes;
      } else {
        resolvedRoutes = members.map((idx) => greedyRoutes[idx]?.legs ?? []);
      }
    }

    for (let m = 0; m < members.length; m++) {
      const idx = members[m];
      const legs = resolvedRoutes[m];
      const dogleg = sortedDoglegs[idx ?? -1];
      if (idx === undefined || legs === undefined || dogleg === undefined) continue;
      finalRoutes[idx] = legs;
      for (const leg of legs) {
        committedOccupied.push({ ...leg, clusterId: dogleg.clusterId });
      }
    }
  }

  const out: RawOrthogonalSegment[] = [];
  for (const legs of finalRoutes) {
    if (legs !== undefined) {
      out.push(...legs);
    }
  }
  return out;
}

function buildRubberBandResult(
  originalWires: readonly WireSegment[],
  nextComponents: readonly PlacedComponent[],
  nextWires: readonly WireSegment[],
): RubberBandPlan {
  const origById = new Map<WireId, WireSegment>();
  for (const w of originalWires) {
    origById.set(w.id, w);
  }
  const nextIds = new Set<WireId>(nextWires.map((w) => w.id));

  const removedWireIds: WireId[] = [];
  for (const w of originalWires) {
    if (!nextIds.has(w.id)) {
      removedWireIds.push(w.id);
    }
  }

  const addedWires: WireSegment[] = [];
  const updatedWires: WireSegment[] = [];
  for (const w of nextWires) {
    const orig = origById.get(w.id);
    if (orig === undefined) {
      addedWires.push(w);
    } else if (orig.x1 !== w.x1 || orig.y1 !== w.y1 || orig.x2 !== w.x2 || orig.y2 !== w.y2) {
      updatedWires.push(w);
    }
  }

  return {
    nextComponents,
    nextWires,
    removedWireIds,
    addedWires,
    updatedWires,
  };
}

/**
 * Computes an atomic component move + orthogonal wire rubber-banding plan:
 * - Splits wires containing moved pins or affected T-junctions in their interior before moving.
 * - Translates internal wire networks wholly attached to moved pins rigidly (preserving `WireId`).
 * - Stretches/shrinks collinear single-ended segments in place (preserving `WireId`).
 * - Converts perpendicular single-ended shifts into orthogonal 3-segment Z-doglegs (`Math.trunc` midpoint).
 * - Normalizes the post-move wire graph against post-move pins, allocating real `WireId`s strictly
 *   for surviving new segments.
 */
export function computeRubberBandPlan(
  schematic: SchematicDocument,
  movedIds: readonly ComponentId[],
  dx: number,
  dy: number,
  customIcs: CustomIcRegistry | undefined,
  createWireId: WireIdAllocator,
): RubberBandPlan {
  if (!Number.isSafeInteger(dx) || !Number.isSafeInteger(dy)) {
    throw new RangeError(`computeRubberBandPlan requires integer deltas, got (${dx}, ${dy})`);
  }

  const movedSet = new Set(movedIds);
  const hasMovedComponent = schematic.components.some((c) => movedSet.has(c.id));

  if ((dx === 0 && dy === 0) || !hasMovedComponent) {
    return {
      nextComponents: schematic.components,
      nextWires: schematic.wires,
      removedWireIds: [],
      addedWires: [],
      updatedWires: [],
    };
  }

  const nextComponents: PlacedComponent[] = [];
  const movedPinPoints: GridPoint[] = [];
  const movedIsolatedPrePins: GridPoint[] = [];
  const stationaryPinPoints: GridPoint[] = [];

  for (const comp of schematic.components) {
    const pins = getComponentPinWorldPositions(comp, customIcs);
    const isolatedSet =
      comp.isolatedPins !== undefined && comp.isolatedPins.length > 0
        ? new Set(comp.isolatedPins)
        : null;
    if (movedSet.has(comp.id)) {
      nextComponents.push(
        withComponentIsolatedPins(
          {
            ...comp,
            x: asGridX(comp.x + dx),
            y: asGridY(comp.y + dy),
          },
          undefined,
        ),
      );
      for (const pin of pins) {
        if (isolatedSet?.has(pin.name)) {
          movedIsolatedPrePins.push({ x: pin.x, y: pin.y });
        } else {
          movedPinPoints.push({ x: pin.x, y: pin.y });
        }
      }
    } else {
      nextComponents.push(comp);
      for (const pin of pins) {
        if (isolatedSet === null || !isolatedSet.has(pin.name)) {
          stationaryPinPoints.push({ x: pin.x, y: pin.y });
        }
      }
    }
  }

  const stationaryPinKeys = new Set<string>(stationaryPinPoints.map((p) => `${p.x},${p.y}`));
  const movedOnlyPins: GridPoint[] = [];
  const movedOnlyPinKeys = new Set<string>();
  for (const pin of movedPinPoints) {
    const key = `${pin.x},${pin.y}`;
    if (!stationaryPinKeys.has(key) && !movedOnlyPinKeys.has(key)) {
      movedOnlyPinKeys.add(key);
      movedOnlyPins.push(pin);
    }
  }

  if (
    schematic.wires.length === 0 ||
    (movedOnlyPins.length === 0 && movedIsolatedPrePins.length === 0)
  ) {
    return {
      nextComponents,
      nextWires: schematic.wires,
      removedWireIds: [],
      addedWires: [],
      updatedWires: [],
    };
  }

  const validatedWires: WireSegment[] = [];
  for (const w of schematic.wires) {
    const x1 = asGridX(w.x1);
    const y1 = asGridY(w.y1);
    const x2 = asGridX(w.x2);
    const y2 = asGridY(w.y2);
    if (x1 !== x2 && y1 !== y2) {
      throw new RangeError(
        `computeRubberBandPlan requires orthogonal wires, got "${w.id}" (${x1},${y1}) -> (${x2},${y2})`,
      );
    }
    validatedWires.push({
      id: w.id,
      x1,
      y1,
      x2,
      y2,
      bitWidth: 1,
    });
  }

  const postMovePinPoints: GridPoint[] = [
    ...stationaryPinPoints,
    ...movedPinPoints.map((p) => ({
      x: asGridX(p.x + dx),
      y: asGridY(p.y + dy),
    })),
    ...movedIsolatedPrePins.map((p) => ({
      x: asGridX(p.x + dx),
      y: asGridY(p.y + dy),
    })),
  ];

  if (movedOnlyPins.length === 0) {
    const nextWires = commitRubberBandSegments(validatedWires, [], createWireId, {
      pinPoints: postMovePinPoints,
    });
    return buildRubberBandResult(schematic.wires, nextComponents, nextWires);
  }

  // Identify connected wire clusters attached to at least one moved-only pin,
  // and build electrical net clusters across wires + pins for collision-free dogleg routing.
  const wireCount = validatedWires.length;
  const wireUf = new DisjointSet(wireCount);
  const netUf = new DisjointSet(
    wireCount + stationaryPinPoints.length + movedPinPoints.length + movedIsolatedPrePins.length,
  );
  for (let i = 0; i < wireCount; i++) {
    const a = validatedWires[i];
    if (a === undefined || (a.x1 === a.x2 && a.y1 === a.y2)) continue;
    for (let j = i + 1; j < wireCount; j++) {
      const b = validatedWires[j];
      if (b === undefined || (b.x1 === b.x2 && b.y1 === b.y2)) continue;
      if (orthogonalSegmentsConnect(a, b)) {
        wireUf.union(i, j);
        netUf.union(i, j);
      }
    }
  }

  const affectedRoots = new Set<number>();
  for (let i = 0; i < wireCount; i++) {
    const w = validatedWires[i];
    if (w === undefined || (w.x1 === w.x2 && w.y1 === w.y2)) continue;
    for (const pin of movedOnlyPins) {
      if (isPointOnOrthogonalSegment(pin.x, pin.y, w)) {
        affectedRoots.add(wireUf.find(i));
        break;
      }
    }
  }

  const stationaryPinClusterByCoord = new Map<string, number>();
  for (let idx = 0; idx < stationaryPinPoints.length; idx++) {
    const pt = stationaryPinPoints[idx];
    if (pt === undefined) continue;
    const nodeIdx = wireCount + idx;
    const key = `${pt.x},${pt.y}`;
    const existing = stationaryPinClusterByCoord.get(key);
    if (existing !== undefined) {
      netUf.union(existing, nodeIdx);
    } else {
      stationaryPinClusterByCoord.set(key, nodeIdx);
    }
    for (let wIdx = 0; wIdx < wireCount; wIdx++) {
      const w = validatedWires[wIdx];
      if (w === undefined || (w.x1 === w.x2 && w.y1 === w.y2)) continue;
      if (isPointOnOrthogonalSegment(pt.x, pt.y, w)) {
        netUf.union(nodeIdx, wIdx);
      }
    }
  }

  const movedPinClusterByPreCoord = new Map<string, number>();
  const detachedMovedPinClusterByPostCoord = new Map<string, number>();
  for (let idx = 0; idx < movedPinPoints.length; idx++) {
    const pt = movedPinPoints[idx];
    if (pt === undefined) continue;
    const nodeIdx = wireCount + stationaryPinPoints.length + idx;
    const preKey = `${pt.x},${pt.y}`;
    if (!stationaryPinKeys.has(preKey)) {
      const existing = movedPinClusterByPreCoord.get(preKey);
      if (existing !== undefined) {
        netUf.union(existing, nodeIdx);
      } else {
        movedPinClusterByPreCoord.set(preKey, nodeIdx);
      }
      for (let wIdx = 0; wIdx < wireCount; wIdx++) {
        const w = validatedWires[wIdx];
        if (w === undefined || (w.x1 === w.x2 && w.y1 === w.y2)) continue;
        if (isPointOnOrthogonalSegment(pt.x, pt.y, w)) {
          netUf.union(nodeIdx, wIdx);
        }
      }
    } else {
      const postKey = `${asGridX(pt.x + dx)},${asGridY(pt.y + dy)}`;
      const existing = detachedMovedPinClusterByPostCoord.get(postKey);
      if (existing !== undefined) {
        netUf.union(existing, nodeIdx);
      } else {
        detachedMovedPinClusterByPostCoord.set(postKey, nodeIdx);
      }
    }
  }

  // Step 3: Pre-move split affected wires at interior moved pins, stationary pins, and wire endpoints
  const splitPointMap = new Map<string, GridPoint>();
  for (const pin of movedOnlyPins) {
    splitPointMap.set(`${pin.x},${pin.y}`, pin);
  }
  for (const pin of stationaryPinPoints) {
    splitPointMap.set(`${pin.x},${pin.y}`, pin);
  }
  for (const w of validatedWires) {
    if (w.x1 === w.x2 && w.y1 === w.y2) continue;
    splitPointMap.set(`${w.x1},${w.y1}`, { x: w.x1, y: w.y1 });
    splitPointMap.set(`${w.x2},${w.y2}`, { x: w.x2, y: w.y2 });
  }
  const splitCandidates = [...splitPointMap.values()];

  const workingWires: WorkingWire[] = [];
  for (let i = 0; i < wireCount; i++) {
    const w = validatedWires[i];
    if (w === undefined) continue;
    if (w.x1 === w.x2 && w.y1 === w.y2) {
      continue;
    }
    const clusterId = netUf.find(i);

    if (!affectedRoots.has(wireUf.find(i))) {
      workingWires.push({
        originalWire: w,
        x1: w.x1,
        y1: w.y1,
        x2: w.x2,
        y2: w.y2,
        clusterId,
      });
      continue;
    }

    if (w.y1 === w.y2) {
      const minX = Math.min(w.x1, w.x2);
      const maxX = Math.max(w.x1, w.x2);
      const innerXs = new Set<number>();
      for (const pt of splitCandidates) {
        if (pt.y === w.y1 && pt.x > minX && pt.x < maxX) {
          innerXs.add(pt.x);
        }
      }
      if (innerXs.size === 0) {
        workingWires.push({
          originalWire: w,
          x1: w.x1,
          y1: w.y1,
          x2: w.x2,
          y2: w.y2,
          clusterId,
        });
      } else {
        const sorted = [...innerXs].sort((a, b) => a - b);
        let cursor = minX;
        for (const sx of sorted) {
          workingWires.push({
            originalWire: null,
            x1: asGridX(cursor),
            y1: w.y1,
            x2: asGridX(sx),
            y2: w.y1,
            clusterId,
          });
          cursor = sx;
        }
        workingWires.push({
          originalWire: null,
          x1: asGridX(cursor),
          y1: w.y1,
          x2: asGridX(maxX),
          y2: w.y1,
          clusterId,
        });
      }
    } else {
      const minY = Math.min(w.y1, w.y2);
      const maxY = Math.max(w.y1, w.y2);
      const innerYs = new Set<number>();
      for (const pt of splitCandidates) {
        if (pt.x === w.x1 && pt.y > minY && pt.y < maxY) {
          innerYs.add(pt.y);
        }
      }
      if (innerYs.size === 0) {
        workingWires.push({
          originalWire: w,
          x1: w.x1,
          y1: w.y1,
          x2: w.x2,
          y2: w.y2,
          clusterId,
        });
      } else {
        const sorted = [...innerYs].sort((a, b) => a - b);
        let cursor = minY;
        for (const sy of sorted) {
          workingWires.push({
            originalWire: null,
            x1: w.x1,
            y1: asGridY(cursor),
            x2: w.x1,
            y2: asGridY(sy),
            clusterId,
          });
          cursor = sy;
        }
        workingWires.push({
          originalWire: null,
          x1: w.x1,
          y1: asGridY(cursor),
          x2: w.x1,
          y2: asGridY(maxY),
          clusterId,
        });
      }
    }
  }

  // Step 4: Graph-based internal vs external classification over workingWires
  interface VertexInfo {
    readonly key: string;
    readonly firstWireIndex: number;
    degree: number;
    readonly isMovedPin: boolean;
    readonly isStationaryPin: boolean;
  }

  const vertices = new Map<string, VertexInfo>();
  const workingUf = new DisjointSet(workingWires.length);

  const touchVertex = (x: GridX, y: GridY, wireIdx: number): void => {
    const key = `${x},${y}`;
    const existing = vertices.get(key);
    if (existing === undefined) {
      vertices.set(key, {
        key,
        firstWireIndex: wireIdx,
        degree: 1,
        isMovedPin: movedOnlyPinKeys.has(key),
        isStationaryPin: stationaryPinKeys.has(key),
      });
    } else {
      existing.degree += 1;
      workingUf.union(existing.firstWireIndex, wireIdx);
    }
  };

  for (let i = 0; i < workingWires.length; i++) {
    const ww = workingWires[i];
    if (ww === undefined) continue;
    touchVertex(ww.x1, ww.y1, i);
    touchVertex(ww.x2, ww.y2, i);
  }

  const compFlags = new Map<number, { hasMovedPin: boolean; hasStationaryAnchor: boolean }>();
  for (const v of vertices.values()) {
    const root = workingUf.find(v.firstWireIndex);
    let flags = compFlags.get(root);
    if (flags === undefined) {
      flags = { hasMovedPin: false, hasStationaryAnchor: false };
      compFlags.set(root, flags);
    }
    if (v.isMovedPin) {
      flags.hasMovedPin = true;
    }
    const isFloatingTip = v.degree === 1 && !v.isMovedPin && !v.isStationaryPin;
    if (v.isStationaryPin || isFloatingTip) {
      flags.hasStationaryAnchor = true;
    }
  }

  const movedVertices = new Set<string>();
  for (const v of vertices.values()) {
    const flags = compFlags.get(workingUf.find(v.firstWireIndex));
    if (v.isMovedPin || (flags?.hasMovedPin && !flags.hasStationaryAnchor)) {
      movedVertices.add(v.key);
    }
  }

  // Step 5: Segment transformation
  // Pass 5a: Emit stationary, rigidly translated, and collinear single-ended segments first,
  // recording occupancy by electrical cluster so Pass 5b Z-doglegs avoid cross-net shorts.
  const preservedOriginals: WireSegment[] = [];
  const rawNewSegments: RawOrthogonalSegment[] = [];
  const occupiedSegments: OccupiedSegment[] = [];
  const pendingDoglegs: PendingDogleg[] = [];
  const occupiedPointMap = new Map<string, OccupiedPointEntry>();

  const addOccupiedPoint = (x: GridX, y: GridY, clusterId: number): void => {
    const key = `${x},${y}`;
    let entry = occupiedPointMap.get(key);
    if (entry === undefined) {
      entry = { x, y, clusters: new Set<number>() };
      occupiedPointMap.set(key, entry);
    }
    entry.clusters.add(clusterId);
  };

  for (let idx = 0; idx < stationaryPinPoints.length; idx++) {
    const pt = stationaryPinPoints[idx];
    if (pt === undefined) continue;
    addOccupiedPoint(pt.x, pt.y, netUf.find(wireCount + idx));
  }
  for (let idx = 0; idx < movedPinPoints.length; idx++) {
    const pt = movedPinPoints[idx];
    if (pt === undefined) continue;
    addOccupiedPoint(
      asGridX(pt.x + dx),
      asGridY(pt.y + dy),
      netUf.find(wireCount + stationaryPinPoints.length + idx),
    );
  }
  for (let idx = 0; idx < movedIsolatedPrePins.length; idx++) {
    const pt = movedIsolatedPrePins[idx];
    if (pt === undefined) continue;
    addOccupiedPoint(
      asGridX(pt.x + dx),
      asGridY(pt.y + dy),
      netUf.find(wireCount + stationaryPinPoints.length + movedPinPoints.length + idx),
    );
  }

  for (const ww of workingWires) {
    const m1 = movedVertices.has(`${ww.x1},${ww.y1}`);
    const m2 = movedVertices.has(`${ww.x2},${ww.y2}`);

    if (!m1 && !m2) {
      if (ww.originalWire !== null) {
        preservedOriginals.push(ww.originalWire);
      } else {
        pushNonZeroRaw(rawNewSegments, ww.x1, ww.y1, ww.x2, ww.y2);
      }
      if (ww.x1 !== ww.x2 || ww.y1 !== ww.y2) {
        occupiedSegments.push({
          x1: ww.x1,
          y1: ww.y1,
          x2: ww.x2,
          y2: ww.y2,
          clusterId: ww.clusterId,
        });
      }
      continue;
    }

    if (m1 && m2) {
      const nx1 = asGridX(ww.x1 + dx);
      const ny1 = asGridY(ww.y1 + dy);
      const nx2 = asGridX(ww.x2 + dx);
      const ny2 = asGridY(ww.y2 + dy);
      if (ww.originalWire !== null) {
        preservedOriginals.push({
          ...ww.originalWire,
          x1: nx1,
          y1: ny1,
          x2: nx2,
          y2: ny2,
        });
      } else {
        pushNonZeroRaw(rawNewSegments, nx1, ny1, nx2, ny2);
      }
      if (nx1 !== nx2 || ny1 !== ny2) {
        occupiedSegments.push({
          x1: nx1,
          y1: ny1,
          x2: nx2,
          y2: ny2,
          clusterId: ww.clusterId,
        });
      }
      continue;
    }

    // External single-ended wire (m1 !== m2)
    const px = m1 ? ww.x1 : ww.x2;
    const py = m1 ? ww.y1 : ww.y2;
    const qx = m1 ? ww.x2 : ww.x1;
    const qy = m1 ? ww.y2 : ww.y1;
    const npx = asGridX(px + dx);
    const npy = asGridY(py + dy);
    const isHorizontal = ww.y1 === ww.y2;

    if ((isHorizontal && dy === 0) || (!isHorizontal && dx === 0)) {
      // Collinear shift: stretch/shrink in place or collapse to zero
      if (npx === qx && npy === qy) {
        continue;
      }
      const nx1 = m1 ? npx : qx;
      const ny1 = m1 ? npy : qy;
      const nx2 = m1 ? qx : npx;
      const ny2 = m1 ? qy : npy;
      if (ww.originalWire !== null) {
        preservedOriginals.push({
          ...ww.originalWire,
          x1: nx1,
          y1: ny1,
          x2: nx2,
          y2: ny2,
        });
      } else {
        pushNonZeroRaw(rawNewSegments, nx1, ny1, nx2, ny2);
      }
      occupiedSegments.push({
        x1: nx1,
        y1: ny1,
        x2: nx2,
        y2: ny2,
        clusterId: ww.clusterId,
      });
    } else {
      pendingDoglegs.push({
        npx,
        npy,
        qx,
        qy,
        isHorizontal,
        clusterId: ww.clusterId,
      });
      addOccupiedPoint(npx, npy, ww.clusterId);
      addOccupiedPoint(qx, qy, ww.clusterId);
    }
  }

  // Pass 5b: Route Z-doglegs (direction-aware ordering, bounded backtracking, 5-segment detour fallback)
  const occupiedPoints = [...occupiedPointMap.values()];
  const routedDoglegSegments = routePendingDoglegs(
    pendingDoglegs,
    occupiedSegments,
    occupiedPoints,
    dx,
    dy,
  );
  for (const leg of routedDoglegSegments) {
    rawNewSegments.push(leg);
  }

  // Step 6: Normalize post-move wire graph and extract diff
  const nextWires = commitRubberBandSegments(preservedOriginals, rawNewSegments, createWireId, {
    pinPoints: postMovePinPoints,
  });
  return buildRubberBandResult(schematic.wires, nextComponents, nextWires);
}
