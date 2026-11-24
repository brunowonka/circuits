import { describe, expect, it } from 'vitest';
import { type WireId, asGridX, asGridY, asNodeId, asWireId } from './ids';
import {
  type GridPoint,
  buildManhattanPath,
  computeJunctionPoints,
  normalizeWireSegments,
  planWireSplitCommit,
  pointsToWireSegments,
} from './routing';
import type { WireSegment } from './schematic';

function pt(x: number, y: number): GridPoint {
  return { x: asGridX(x), y: asGridY(y) };
}

function rawPt(x: number, y: number): GridPoint {
  return { x: x as GridPoint['x'], y: y as GridPoint['y'] };
}

function wire(id: string, x1: number, y1: number, x2: number, y2: number): WireSegment {
  return {
    id: asWireId(id),
    x1: asGridX(x1),
    y1: asGridY(y1),
    x2: asGridX(x2),
    y2: asGridY(y2),
    bitWidth: 1,
  };
}

function makeWireIdGen(prefix = 'w'): () => WireId {
  let seq = 0;
  return () => asWireId(`${prefix}-${++seq}`);
}

describe('core Manhattan routing, wire splitting & junction detection', () => {
  it('enforces safe-integer GridX/GridY and normalizes -0 across all routing functions', () => {
    expect(() => buildManhattanPath(rawPt(1.5, 0), pt(4, 0))).toThrow(RangeError);
    expect(() => buildManhattanPath(pt(0, 0), rawPt(Number.NaN, 2))).toThrow(RangeError);
    expect(() =>
      buildManhattanPath(pt(0, 0), pt(2, 0), [rawPt(1, Number.POSITIVE_INFINITY)]),
    ).toThrow(RangeError);
    expect(() => pointsToWireSegments([rawPt(1.25, 0), pt(3, 0)], makeWireIdGen())).toThrow(
      RangeError,
    );
    expect(() => pointsToWireSegments([pt(0, 0), pt(2, 2)], makeWireIdGen())).toThrow(RangeError);
    expect(() =>
      normalizeWireSegments(
        [
          {
            id: asWireId('diag'),
            x1: asGridX(0),
            y1: asGridY(0),
            x2: asGridX(2),
            y2: asGridY(2),
            bitWidth: 1,
          },
        ],
        makeWireIdGen(),
      ),
    ).toThrow(RangeError);
    expect(() =>
      planWireSplitCommit([], [wire('w1', 0, 0, 2, 0)], makeWireIdGen(), {
        pinPoints: [rawPt(1.1, 0)],
      }),
    ).toThrow(RangeError);
    expect(() =>
      computeJunctionPoints([
        {
          id: asWireId('bad'),
          x1: 0.5 as GridPoint['x'],
          y1: asGridY(0),
          x2: asGridX(2),
          y2: asGridY(0),
          bitWidth: 1,
        },
      ]),
    ).toThrow(RangeError);

    const negZeroPath = buildManhattanPath(rawPt(-0, -0), rawPt(3, -0));
    expect(negZeroPath).toEqual([pt(0, 0), pt(3, 0)]);
    expect(Object.is(negZeroPath[0]?.x, 0)).toBe(true);
    expect(Object.is(negZeroPath[0]?.y, 0)).toBe(true);
  });

  it('builds orthogonal Manhattan paths with orientation preference and zero-length pruning', () => {
    expect(buildManhattanPath(pt(2, 3), pt(2, 3))).toEqual([pt(2, 3)]);
    expect(pointsToWireSegments([pt(2, 3)], makeWireIdGen())).toEqual([]);
    expect(pointsToWireSegments([pt(2, 3), pt(2, 3)], makeWireIdGen())).toEqual([]);

    expect(buildManhattanPath(pt(0, 0), pt(5, 0))).toEqual([pt(0, 0), pt(5, 0)]);
    expect(buildManhattanPath(pt(0, 0), pt(0, 5))).toEqual([pt(0, 0), pt(0, 5)]);

    expect(buildManhattanPath(pt(1, 2), pt(5, 6), [], 'horizontal-first')).toEqual([
      pt(1, 2),
      pt(5, 2),
      pt(5, 6),
    ]);
    expect(buildManhattanPath(pt(1, 2), pt(5, 6), [], 'vertical-first')).toEqual([
      pt(1, 2),
      pt(1, 6),
      pt(5, 6),
    ]);

    const multiWaypoint = buildManhattanPath(pt(0, 0), pt(6, 4), [pt(3, 2)], 'horizontal-first');
    expect(multiWaypoint).toEqual([pt(0, 0), pt(3, 0), pt(3, 2), pt(6, 2), pt(6, 4)]);
  });

  it('simplifies monotonic collinear waypoints while preserving 180-degree backtrack reach', () => {
    const monotonic = buildManhattanPath(pt(0, 0), pt(5, 0), [pt(3, 0)]);
    expect(monotonic).toEqual([pt(0, 0), pt(5, 0)]);

    const backtrack = buildManhattanPath(pt(0, 0), pt(2, 0), [pt(6, 0)]);
    expect(backtrack).toEqual([pt(0, 0), pt(6, 0), pt(2, 0)]);

    const nextId = makeWireIdGen();
    const mergedBacktrack = pointsToWireSegments(backtrack, nextId);
    expect(mergedBacktrack).toEqual([wire('w-1', 0, 0, 6, 0)]);

    // Loop-back rectangle (0,0) -> (4,2) -> (0,0) yields 4 orthogonal segments
    const rectPath = buildManhattanPath(pt(0, 0), pt(0, 0), [pt(4, 2)], 'horizontal-first');
    expect(rectPath).toEqual([pt(0, 0), pt(4, 0), pt(4, 2), pt(0, 2), pt(0, 0)]);
    const rectWires = pointsToWireSegments(rectPath, makeWireIdGen('r'));
    expect(rectWires).toHaveLength(4);
  });

  it('preserves unbroken perpendicular crossovers without splitting or emitting junctions', () => {
    const h = wire('h1', 0, 5, 10, 5);
    const v = wire('v1', 5, 0, 5, 10);
    const plan = planWireSplitCommit([h], [v], makeWireIdGen());

    expect(plan.changed).toBe(true);
    expect(plan.removedWireIds).toEqual([]);
    expect(plan.nextWires).toEqual([h, v]);
    expect(computeJunctionPoints(plan.nextWires)).toEqual([]);

    const normalized = normalizeWireSegments([h, v], makeWireIdGen());
    expect(normalized).toEqual([h, v]);
  });

  it('splits existing segments at T-junctions, 4-way intersections, and multi-point commits', () => {
    const existing = [wire('w1', 0, 0, 10, 0), wire('w_untouched', 20, 20, 25, 20)];
    const branch = [wire('tmp', 4, 0, 4, 5)];
    const nextId = makeWireIdGen('s');

    const tPlan = planWireSplitCommit(existing, branch, nextId);
    expect(tPlan.changed).toBe(true);
    expect(tPlan.removedWireIds).toEqual([asWireId('w1')]);
    expect(tPlan.nextWires.some((w) => w.id === 'w_untouched')).toBe(true);
    expect(tPlan.addedWires).toEqual([
      wire('s-1', 0, 0, 4, 0),
      wire('tmp', 4, 0, 4, 5),
      wire('s-2', 4, 0, 10, 0),
    ]);
    expect(computeJunctionPoints(tPlan.nextWires)).toEqual([pt(4, 0)]);

    // 4-way intersection: two vertical collinear segments meeting at crossbar (0,0)->(10,0)
    const fourWay = normalizeWireSegments(
      [wire('cross', 0, 0, 10, 0), wire('top', 4, -3, 4, 0), wire('bot', 4, 0, 4, 3)],
      makeWireIdGen('fw'),
    );
    expect(fourWay).toHaveLength(4);
    expect(fourWay.some((w) => w.id === 'top')).toBe(true);
    expect(fourWay.some((w) => w.id === 'bot')).toBe(true);
    expect(computeJunctionPoints(fourWay)).toEqual([pt(4, 0)]);

    // Multi-point split of one wire at x=3 and x=7 in a single commit
    const multiPlan = planWireSplitCommit(
      [wire('main', 0, 0, 10, 0)],
      [wire('leg1', 3, 0, 3, 4), wire('leg2', 7, -4, 7, 0)],
      makeWireIdGen('mp'),
    );
    expect(multiPlan.removedWireIds).toEqual([asWireId('main')]);
    expect(multiPlan.addedWires).toEqual([
      wire('mp-1', 0, 0, 3, 0),
      wire('leg1', 3, 0, 3, 4),
      wire('mp-2', 3, 0, 7, 0),
      wire('leg2', 7, -4, 7, 0),
      wire('mp-3', 7, 0, 10, 0),
    ]);
    expect(computeJunctionPoints(multiPlan.nextWires)).toEqual([pt(3, 0), pt(7, 0)]);
  });

  it('merges contiguous and overlapping collinear wires while respecting T-junctions and pinPoints', () => {
    // Contiguous collinear merge
    const mergedContiguous = normalizeWireSegments(
      [wire('a', 0, 0, 4, 0), wire('b', 4, 0, 8, 0)],
      makeWireIdGen('m'),
    );
    expect(mergedContiguous).toEqual([wire('m-1', 0, 0, 8, 0)]);

    // Partial overlap merge
    const mergedOverlap = normalizeWireSegments(
      [wire('a', 0, 0, 6, 0), wire('b', 4, 0, 10, 0)],
      makeWireIdGen('ov'),
    );
    expect(mergedOverlap).toEqual([wire('ov-1', 0, 0, 10, 0)]);

    // Duplicate identical segment on top of existing wire -> no-op
    const dupCommit = planWireSplitCommit(
      [wire('orig', 0, 0, 6, 0)],
      [wire('dup', 6, 0, 0, 0)],
      makeWireIdGen('x'),
    );
    expect(dupCommit.changed).toBe(false);
    expect(dupCommit.removedWireIds).toEqual([]);
    expect(dupCommit.addedWires).toEqual([]);
    expect(dupCommit.nextWires).toEqual([wire('orig', 0, 0, 6, 0)]);

    // Partial overlap across an existing T-junction merges sides cleanly while keeping T-junction split
    const acrossT = planWireSplitCommit(
      [wire('left', 0, 0, 5, 0), wire('right', 5, 0, 10, 0), wire('stem', 5, 0, 5, 4)],
      [wire('ext', -2, 0, 3, 0)],
      makeWireIdGen('tj'),
    );
    expect(acrossT.removedWireIds).toEqual([asWireId('left')]);
    expect(acrossT.nextWires.some((w) => w.id === 'right')).toBe(true);
    expect(acrossT.nextWires.some((w) => w.id === 'stem')).toBe(true);
    expect(acrossT.addedWires).toEqual([wire('tj-1', -2, 0, 5, 0)]);

    // Pin-interior splitting keeps break without false degree-2 junction dot
    const pinSplit = normalizeWireSegments([wire('w1', 0, 0, 10, 0)], makeWireIdGen('ps'), {
      pinPoints: [pt(4, 0)],
    });
    expect(pinSplit).toEqual([wire('ps-1', 0, 0, 4, 0), wire('ps-2', 4, 0, 10, 0)]);
    expect(computeJunctionPoints(pinSplit)).toEqual([]);

    // Zero-length existing wire is pruned and marks changed: true
    const pruneZero = planWireSplitCommit([wire('zero', 3, 3, 3, 3)], [], makeWireIdGen('z'));
    expect(pruneZero.changed).toBe(true);
    expect(pruneZero.removedWireIds).toEqual([asWireId('zero')]);
    expect(pruneZero.nextWires).toEqual([]);
  });

  it('computes junction points for normalized/unsplit topologies and respects exactOptionalPropertyTypes', () => {
    const unsplitWires = [
      wire('w1', 4, 1, 8, 1),
      wire('w2', 6, 1, 6, 5), // T-junction at (6,1)
      wire('w3', 5, 3, 7, 3), // unbroken crossover at (6,3)
      wire('w4', 0, 0, 4, 0), // collinear seam with w1? No, y=0 vs y=1; add L-corner at (0,0)
      wire('w5', 0, 0, 0, 4), // L-corner at (0,0)
      wire('w6', 10, 0, 12, 0),
      wire('w7', 12, 0, 14, 0), // collinear seam at (12,0)
      wire('w8', 10, 0, 13, 0), // overlapping segment at (12,0)
    ];

    const geomOnly = computeJunctionPoints(unsplitWires);
    expect(geomOnly).toEqual([pt(6, 1)]);
    expect(Object.hasOwn(geomOnly[0] ?? {}, 'nodeId')).toBe(false);

    const wireNodes = new Map<WireId, ReturnType<typeof asNodeId>>([
      [asWireId('w1'), asNodeId(2)],
      [asWireId('w2'), asNodeId(2)],
      [asWireId('w3'), asNodeId(5)],
    ]);
    const withNodes = computeJunctionPoints(unsplitWires, wireNodes);
    expect(withNodes).toEqual([{ x: asGridX(6), y: asGridY(1), nodeId: asNodeId(2) }]);
    expect(Object.hasOwn(withNodes[0] ?? {}, 'nodeId')).toBe(true);

    // Deterministic (y, x) ordering
    const multiJunctions = computeJunctionPoints([
      wire('a', 0, 5, 10, 5),
      wire('b', 8, 5, 8, 9),
      wire('c', 0, 2, 10, 2),
      wire('d', 4, 2, 4, 4),
    ]);
    expect(multiJunctions).toEqual([pt(4, 2), pt(8, 5)]);
  });

  it('is idempotent and allocates deterministic WireIds regardless of segment orientation', () => {
    const reversed = [wire('r2', 4, 5, 4, 0), wire('r1', 10, 0, 0, 0)];
    const first = normalizeWireSegments(reversed, makeWireIdGen('n'));
    expect(first).toEqual([
      wire('r2', 4, 5, 4, 0),
      wire('n-1', 0, 0, 4, 0),
      wire('n-2', 4, 0, 10, 0),
    ]);

    const second = normalizeWireSegments(first, () => {
      throw new Error('normalizeWireSegments must not allocate IDs on already-normalized wires');
    });
    expect(second).toEqual(first);
  });
});
