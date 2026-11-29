import { describe, expect, it } from 'vitest';
import { compileSchematic } from './compiler';
import { type WireId, asComponentId, asGridX, asGridY, asSubcircuitId, asWireId } from './ids';
import { computeRubberBandPlan } from './rubberband';
import {
  type PlacedComponent,
  type RotationDeg,
  type SchematicDocument,
  type SubcircuitDefinition,
  type WireSegment,
  createCustomIcRegistry,
} from './schematic';

function comp(
  id: number,
  typeId: PlacedComponent['typeId'],
  x: number,
  y: number,
  rotation: RotationDeg = 0,
): PlacedComponent {
  return {
    id: asComponentId(id),
    typeId,
    x: asGridX(x),
    y: asGridY(y),
    rotation,
    label: '',
    params: {},
  };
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

function makeWireIdGen(prefix = 'rb'): { nextId: () => WireId; count: () => number } {
  let seq = 0;
  return {
    nextId: () => asWireId(`${prefix}-${++seq}`),
    count: () => seq,
  };
}

function assertAllWiresOrthogonalNonZero(wires: readonly WireSegment[]): void {
  for (const w of wires) {
    const isH = w.y1 === w.y2;
    const isV = w.x1 === w.x2;
    expect(isH || isV).toBe(true);
    expect(w.x1 === w.x2 && w.y1 === w.y2).toBe(false);
  }
}

describe('core rubber-banding orthogonal planner', () => {
  it('handles no-op cases and throws RangeError on non-integer deltas', () => {
    const schematic: SchematicDocument = {
      components: [comp(1, 'io_switch', 0, 0), comp(2, 'io_led', 6, 0)],
      wires: [wire('w1', 2, 1, 6, 1)],
    };

    expect(() =>
      computeRubberBandPlan(
        schematic,
        [asComponentId(1)],
        0.5,
        0,
        undefined,
        makeWireIdGen().nextId,
      ),
    ).toThrow(RangeError);
    expect(() =>
      computeRubberBandPlan(
        schematic,
        [asComponentId(1)],
        0,
        Number.NaN,
        undefined,
        makeWireIdGen().nextId,
      ),
    ).toThrow(RangeError);

    const zeroDelta = computeRubberBandPlan(
      schematic,
      [asComponentId(1)],
      0,
      0,
      undefined,
      makeWireIdGen().nextId,
    );
    expect(zeroDelta.nextComponents).toBe(schematic.components);
    expect(zeroDelta.nextWires).toBe(schematic.wires);
    expect(zeroDelta.removedWireIds).toEqual([]);
    expect(zeroDelta.addedWires).toEqual([]);
    expect(zeroDelta.updatedWires).toEqual([]);

    const unknownId = computeRubberBandPlan(
      schematic,
      [asComponentId(999)],
      3,
      2,
      undefined,
      makeWireIdGen().nextId,
    );
    expect(unknownId.nextWires).toBe(schematic.wires);
    expect(unknownId.updatedWires).toEqual([]);

    const emptyMove = computeRubberBandPlan(schematic, [], 3, 2, undefined, makeWireIdGen().nextId);
    expect(emptyMove.nextWires).toBe(schematic.wires);
  });

  it('rigidly translates internal single wires, multi-bend L-wires, and internal T-junctions', () => {
    // 1) Multi-bend L-wire between two moved components
    const lSchematic: SchematicDocument = {
      components: [
        comp(1, 'io_switch', 0, 0), // out (2, 1)
        comp(2, 'io_led', 6, 4), // in (6, 5)
      ],
      wires: [wire('w1', 2, 1, 6, 1), wire('w2', 6, 1, 6, 5)],
    };
    const gen1 = makeWireIdGen();
    const lPlan = computeRubberBandPlan(
      lSchematic,
      [asComponentId(1), asComponentId(2)],
      3,
      -2,
      undefined,
      gen1.nextId,
    );
    expect(gen1.count()).toBe(0);
    expect(lPlan.removedWireIds).toEqual([]);
    expect(lPlan.addedWires).toEqual([]);
    expect(lPlan.nextWires).toEqual([wire('w1', 5, -1, 9, -1), wire('w2', 9, -1, 9, 3)]);
    expect(lPlan.updatedWires).toHaveLength(2);

    // 2) Internal wire between two moved pins inside a net that also branches to a stationary LED
    const branchedSchematic: SchematicDocument = {
      components: [
        comp(1, 'io_switch', 0, 0), // out (2, 1) - moved
        comp(2, 'io_led', 6, 0), // in (6, 1) - moved
        comp(3, 'io_led', 6, 5), // in (6, 6) - stationary
      ],
      wires: [wire('w_internal', 2, 1, 6, 1), wire('w_branch', 6, 1, 6, 6)],
    };
    const gen2 = makeWireIdGen();
    const branchPlan = computeRubberBandPlan(
      branchedSchematic,
      [asComponentId(1), asComponentId(2)],
      2,
      0,
      undefined,
      gen2.nextId,
    );
    expect(
      branchPlan.nextWires.some((w) => w.id === 'w_internal' && w.x1 === 4 && w.x2 === 8),
    ).toBe(true);
    // Stationary branch doglegs from moved (8, 1) to stationary (6, 6)
    assertAllWiresOrthogonalNonZero(branchPlan.nextWires);
    expect(branchPlan.nextWires.some((w) => w.x1 === 8 && w.y1 === 1)).toBe(true);
    expect(branchPlan.nextWires.some((w) => w.x2 === 6 && w.y2 === 6)).toBe(true);
  });

  it('stretches, shrinks, flips, and collapses collinear single-ended wires in-place', () => {
    const schematic: SchematicDocument = {
      components: [
        comp(1, 'io_switch', 0, 0), // out (2, 1)
        comp(2, 'io_led', 6, 0), // in (6, 1)
      ],
      wires: [wire('w1', 2, 1, 6, 1)],
    };

    // Stretch left by dx = -2 -> (0, 1) -> (6, 1), preserving w1 ID
    const stretch = computeRubberBandPlan(
      schematic,
      [asComponentId(1)],
      -2,
      0,
      undefined,
      makeWireIdGen().nextId,
    );
    expect(stretch.nextWires).toEqual([wire('w1', 0, 1, 6, 1)]);
    expect(stretch.updatedWires).toEqual([wire('w1', 0, 1, 6, 1)]);
    expect(stretch.removedWireIds).toEqual([]);

    // Flip past stationary pin: dx = +6 -> out moves to (8, 1), wire becomes (8, 1) -> (6, 1)
    const flip = computeRubberBandPlan(
      schematic,
      [asComponentId(1)],
      6,
      0,
      undefined,
      makeWireIdGen().nextId,
    );
    expect(flip.nextWires).toEqual([wire('w1', 8, 1, 6, 1)]);
    assertAllWiresOrthogonalNonZero(flip.nextWires);

    // Collapse directly onto stationary pin: dx = +4 -> out moves to (6, 1)
    const collapse = computeRubberBandPlan(
      schematic,
      [asComponentId(1)],
      4,
      0,
      undefined,
      makeWireIdGen().nextId,
    );
    expect(collapse.nextWires).toEqual([]);
    expect(collapse.removedWireIds).toEqual([asWireId('w1')]);
    expect(collapse.addedWires).toEqual([]);
  });

  it('builds 3-segment Z-doglegs and degenerate 2-segment / 1-segment doglegs on perpendicular moves', () => {
    // Horizontal wire moved vertically: out (2,1) -> in (8,1), move switch by dy = 4 -> (2,5)
    // midX = Math.trunc((2 + 8) / 2) = 5
    const hSchematic: SchematicDocument = {
      components: [comp(1, 'io_switch', 0, 0), comp(2, 'io_led', 8, 0)],
      wires: [wire('w1', 2, 1, 8, 1)],
    };
    const genH = makeWireIdGen('zh');
    const hPlan = computeRubberBandPlan(
      hSchematic,
      [asComponentId(1)],
      0,
      4,
      undefined,
      genH.nextId,
    );
    expect(genH.count()).toBe(3);
    expect(hPlan.removedWireIds).toEqual([asWireId('w1')]);
    expect(hPlan.nextWires).toEqual([
      wire('zh-1', 2, 5, 5, 5),
      wire('zh-2', 5, 1, 5, 5),
      wire('zh-3', 5, 1, 8, 1),
    ]);

    // Unit-distance horizontal span: |P'.x - Q.x| === 1 -> collapses cleanly to 2-segment L-bend
    // P'=(2,5), Q=(3,1) -> midX = Math.trunc(5/2) = 2 -> vertical (2,5)->(2,1) + horizontal (2,1)->(3,1)
    const unitSchematic: SchematicDocument = {
      components: [comp(1, 'io_switch', 0, 0), comp(2, 'io_led', 3, 0)],
      wires: [wire('w1', 2, 1, 3, 1)],
    };
    const genU = makeWireIdGen('zu');
    const unitPlan = computeRubberBandPlan(
      unitSchematic,
      [asComponentId(1)],
      0,
      4,
      undefined,
      genU.nextId,
    );
    expect(genU.count()).toBe(2);
    expect(unitPlan.nextWires).toEqual([wire('zu-1', 2, 1, 2, 5), wire('zu-2', 2, 1, 3, 1)]);

    // P'.x === Q.x -> collapses cleanly to 1 vertical segment
    const alignedPlan = computeRubberBandPlan(
      hSchematic,
      [asComponentId(1)],
      6,
      4,
      undefined,
      makeWireIdGen('za').nextId,
    );
    expect(alignedPlan.nextWires).toEqual([wire('za-1', 8, 1, 8, 5)]);

    // Vertical wire moved horizontally: (2, 1) -> (2, 7), move switch dx = -4 -> P'=(-2, 1)
    // midY = Math.trunc((1 + 7) / 2) = 4
    const vSchematic: SchematicDocument = {
      components: [
        comp(1, 'io_switch', 0, 0), // out (2, 1)
        comp(2, 'gate_not', 1, 7, 90), // in at (2, 7)
      ],
      wires: [wire('wv', 2, 1, 2, 7)],
    };
    const genV = makeWireIdGen('zv');
    const vPlan = computeRubberBandPlan(
      vSchematic,
      [asComponentId(1)],
      -4,
      0,
      undefined,
      genV.nextId,
    );
    expect(genV.count()).toBe(3);
    expect(vPlan.nextWires).toEqual([
      wire('zv-1', -2, 1, -2, 4),
      wire('zv-2', -2, 4, 2, 4),
      wire('zv-3', 2, 4, 2, 7),
    ]);

    // Negative coordinates symmetric around zero -> midX normalizes -0 to 0
    const negSchematic: SchematicDocument = {
      components: [comp(1, 'io_switch', -5, 0), comp(2, 'io_led', 3, 0)], // out (-3,1), in (3,1)
      wires: [wire('wn', -3, 1, 3, 1)],
    };
    const negPlan = computeRubberBandPlan(
      negSchematic,
      [asComponentId(1)],
      0,
      2,
      undefined,
      makeWireIdGen('neg').nextId,
    );
    for (const seg of negPlan.nextWires) {
      expect(Object.is(seg.x1, -0)).toBe(false);
      expect(Object.is(seg.x2, -0)).toBe(false);
    }
    assertAllWiresOrthogonalNonZero(negPlan.nextWires);
  });

  it('splits wires at moved pin interior, preserves stationary T-junctions, and anchors floating tips', () => {
    // 1) Wire passes straight through a moved component's pin at (4, 1)
    // gate_not at (4,0) has in at (4,1) and out at (6,1); use io_switch at (2,0) whose out is at (4,1)!
    const passThroughSchematic: SchematicDocument = {
      components: [
        comp(1, 'io_switch', 2, 0), // out at (4, 1) - moved!
        comp(2, 'io_led', 0, 0), // in at (0, 1) - stationary
        comp(3, 'io_led', 10, 0), // in at (10, 1) - stationary
      ],
      wires: [wire('w_long', 0, 1, 10, 1)],
    };
    const genPass = makeWireIdGen('pt');
    const passPlan = computeRubberBandPlan(
      passThroughSchematic,
      [asComponentId(1)],
      0,
      3,
      undefined,
      genPass.nextId,
    );
    expect(passPlan.removedWireIds).toEqual([asWireId('w_long')]);
    // Both left (0,1)->(4,4) and right (4,4)->(10,1) stay connected to moved pin (4,4)!
    assertAllWiresOrthogonalNonZero(passPlan.nextWires);
    expect(passPlan.nextWires.some((w) => w.x1 === 0 && w.y1 === 1)).toBe(true);
    expect(passPlan.nextWires.some((w) => w.x2 === 10 && w.y2 === 1)).toBe(true);
    expect(
      passPlan.nextWires.filter((w) => w.x1 === 4 && w.y1 === 4).length,
    ).toBeGreaterThanOrEqual(1);
    // Verify no wasted WireId allocations beyond the surviving added segments
    expect(genPass.count()).toBe(passPlan.addedWires.length);

    // 2) Wire attached to moved pin carrying a stationary T-junction at (6,1)
    const tJunctionSchematic: SchematicDocument = {
      components: [
        comp(1, 'io_switch', 0, 0), // out at (2, 1) - moved!
        comp(2, 'io_led', 10, 0), // in at (10, 1) - stationary
        comp(3, 'io_led', 6, 4), // in at (6, 5) - stationary
      ],
      wires: [wire('w_main', 2, 1, 10, 1), wire('w_stem', 6, 1, 6, 5)],
    };
    const tjPlan = computeRubberBandPlan(
      tJunctionSchematic,
      [asComponentId(1)],
      0,
      2,
      undefined,
      makeWireIdGen('tj').nextId,
    );
    assertAllWiresOrthogonalNonZero(tjPlan.nextWires);
    // Stationary stem (6,1)->(6,5) and right span (6,1)->(10,1) remain intact at (6,1)
    expect(tjPlan.nextWires.some((w) => w.id === 'w_stem')).toBe(true);
    expect(
      tjPlan.nextWires.some((w) => w.x1 === 6 && w.y1 === 1 && w.x2 === 10 && w.y2 === 1),
    ).toBe(true);

    // 3) Floating dangling stub attached to moved pin keeps floating tip stationary
    const floatingSchematic: SchematicDocument = {
      components: [comp(1, 'io_switch', 0, 0)], // out at (2, 1)
      wires: [wire('w_stub', 2, 1, 6, 1)],
    };
    const floatPlan = computeRubberBandPlan(
      floatingSchematic,
      [asComponentId(1)],
      0,
      2,
      undefined,
      makeWireIdGen('fl').nextId,
    );
    assertAllWiresOrthogonalNonZero(floatPlan.nextWires);
    expect(floatPlan.nextWires.some((w) => w.x2 === 6 && w.y2 === 1)).toBe(true);
    expect(floatPlan.nextWires.some((w) => w.x1 === 2 && w.y1 === 3)).toBe(true);
  });

  it('respects rotated gate/custom IC world pins, abutted stationary pins, and post-move normalization', () => {
    const customIc: SubcircuitDefinition = {
      id: asSubcircuitId('ic-1'),
      typeId: 'custom_buf',
      name: 'Buf',
      inputs: [{ name: 'in0', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 }],
      outputs: [{ name: 'out0', direction: 'output', x: asGridX(4), y: asGridY(0), bitWidth: 1 }],
      schematic: { components: [], wires: [] },
      updatedAt: '2026-11-23T00:00:00Z',
    };
    const registry = createCustomIcRegistry([customIc]);

    // gate_and at (10, 0) rot: 90 has pin 'a' at (12, 0), 'b' at (10, 0), 'out' at (11, 3)
    // custom_buf at (2, 0) rot: 90 (w=4, h=2) has 'in0' at (3, 0), 'out0' at (3, 4)
    const rotatedSchematic: SchematicDocument = {
      components: [comp(1, 'gate_and', 10, 0, 90), comp(2, 'custom_buf', 2, 0, 90)],
      wires: [wire('w_connect', 3, 4, 10, 4), wire('w_up', 10, 0, 10, 4)],
    };
    const rotPlan = computeRubberBandPlan(
      rotatedSchematic,
      [asComponentId(2)],
      0,
      2,
      registry,
      makeWireIdGen('rot').nextId,
    );
    assertAllWiresOrthogonalNonZero(rotPlan.nextWires);
    // custom_buf moved (0, +2) -> out0 moved from (3, 4) to (3, 6)
    expect(rotPlan.nextWires.some((w) => w.x1 === 3 && w.y1 === 6)).toBe(true);

    // Abutted moved + stationary pin at (2, 1): stationary LED in=(2,1), moved switch out=(2,1)
    const abutSchematic: SchematicDocument = {
      components: [
        comp(1, 'io_switch', 0, 0), // out at (2, 1) - moved
        comp(2, 'io_led', 2, 0), // in at (2, 1) - stationary!
      ],
      wires: [wire('w_shared', 2, 1, 6, 1)],
    };
    const abutPlan = computeRubberBandPlan(
      abutSchematic,
      [asComponentId(1)],
      0,
      3,
      undefined,
      makeWireIdGen('ab').nextId,
    );
    expect(abutPlan.nextWires).toEqual([wire('w_shared', 2, 1, 6, 1)]);

    // Post-move normalization: moving switch so its wire lands collinear-abutting with stationary wire
    const mergeSchematic: SchematicDocument = {
      components: [
        comp(1, 'io_switch', 0, 0), // out at (2, 1)
        comp(2, 'io_switch', 4, 0), // out at (6, 1)
        comp(3, 'io_led', 10, 0), // in at (10, 1)
      ],
      wires: [
        wire('w_left', 2, 1, 4, 1), // floating tip at (4,1) stays at (4,1)
        wire('w_right', 6, 1, 10, 1),
      ],
    };
    // Moving comp 1 by dx=+2 shrinks w_left to zero? No, dx=+4 moves (2,1) to (6,1)!
    // Better: move comp 1 by dx=-2 so w_left stretches to (0,1)->(4,1), or move comp 2 by dx=-2!
    const mergePlan = computeRubberBandPlan(
      mergeSchematic,
      [asComponentId(2)],
      -2,
      0,
      undefined,
      makeWireIdGen('mg').nextId,
    );
    // w_right stretches to (4, 1) -> (10, 1), abutting w_left (2,1)->(4,1) at (4,1) where comp 2 out is NOW at (4,1) (a pinPoint)!
    // Because (4,1) is a post-move pinPoint, w_left and w_right remain cleanly split at (4,1)
    assertAllWiresOrthogonalNonZero(mergePlan.nextWires);
    expect(mergePlan.nextWires.some((w) => w.x1 === 4 && w.x2 === 10)).toBe(true);
  });

  it('staggers parallel Z-doglegs on 2-input gate moves without shorting inputs', () => {
    function assertNetEquivalence(
      before: SchematicDocument,
      after: SchematicDocument,
      customIcs?: ReturnType<typeof createCustomIcRegistry>,
    ): void {
      const compileOpts =
        customIcs === undefined ? { netlistGeneration: 1 } : { netlistGeneration: 1, customIcs };
      const pre = compileSchematic(before, compileOpts);
      const post = compileSchematic(after, compileOpts);
      expect(pre.ok).toBe(true);
      expect(post.ok).toBe(true);
      if (!pre.ok || !post.ok) {
        return;
      }

      const prePairs: { compId: PlacedComponent['id']; pin: string; node: number }[] = [];
      for (const [compId, pins] of pre.componentNodes.entries()) {
        for (const [pin, node] of Object.entries(pins)) {
          prePairs.push({ compId, pin, node });
        }
      }
      for (let i = 0; i < prePairs.length; i++) {
        const pi = prePairs[i];
        if (pi === undefined) continue;
        const postNodeI = post.componentNodes.get(pi.compId)?.[pi.pin];
        expect(postNodeI).toBeDefined();
        for (let j = i + 1; j < prePairs.length; j++) {
          const pj = prePairs[j];
          if (pj === undefined) continue;
          const postNodeJ = post.componentNodes.get(pj.compId)?.[pj.pin];
          expect(postNodeJ).toBeDefined();
          expect(postNodeI === postNodeJ).toBe(pi.node === pj.node);
        }
      }
    }

    const andSchematic: SchematicDocument = {
      components: [
        comp(1, 'io_switch', 0, 9), // out (2, 10)
        comp(2, 'io_switch', 0, 11), // out (2, 12)
        comp(3, 'gate_and', 10, 10), // a=(10,10), b=(10,12), out=(13,11)
        comp(4, 'io_led', 16, 10), // in (16, 11)
      ],
      wires: [wire('wa', 2, 10, 10, 10), wire('wb', 2, 12, 10, 12), wire('wo', 13, 11, 16, 11)],
    };

    const deltas: readonly [number, number][] = [
      [0, 2],
      [0, -2],
      [0, 3],
      [0, -3],
      [2, 2],
      [-2, 3],
    ];

    for (const [dx, dy] of deltas) {
      const gen = makeWireIdGen(`and_${dx}_${dy}`);
      const plan = computeRubberBandPlan(
        andSchematic,
        [asComponentId(3)],
        dx,
        dy,
        undefined,
        gen.nextId,
      );
      assertAllWiresOrthogonalNonZero(plan.nextWires);
      const afterDoc: SchematicDocument = {
        components: plan.nextComponents,
        wires: plan.nextWires,
      };
      assertNetEquivalence(andSchematic, afterDoc);
      const post = compileSchematic(afterDoc, { netlistGeneration: 1 });
      expect(post.ok).toBe(true);
      if (post.ok) {
        const gatePins = post.componentNodes.get(asComponentId(3));
        expect(gatePins?.a).not.toBe(gatePins?.b);
        expect(gatePins?.a).not.toBe(gatePins?.out);
        expect(gatePins?.b).not.toBe(gatePins?.out);
      }
    }
  });

  it('preserves net isolation across multi-pin custom IC diagonal and vertical moves', () => {
    const orthoMuxDef: SubcircuitDefinition = {
      id: asSubcircuitId('ic-mux2'),
      typeId: 'custom_mux2',
      name: 'Mux2',
      inputs: [
        { name: 'a', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 },
        { name: 'b', direction: 'input', x: asGridX(0), y: asGridY(2), bitWidth: 1 },
        { name: 'sel', direction: 'input', x: asGridX(0), y: asGridY(4), bitWidth: 1 },
      ],
      outputs: [{ name: 'y', direction: 'output', x: asGridX(4), y: asGridY(2), bitWidth: 1 }],
      schematic: {
        components: [
          { ...comp(1, 'port_input', 0, 0), label: 'a' }, // out (2, 1)
          { ...comp(2, 'port_input', 0, 3), label: 'b' }, // out (2, 4)
          { ...comp(3, 'port_input', 0, 6), label: 'sel' }, // out (2, 7)
          comp(4, 'gate_and', 6, 1), // a=(6,1), b=(6,3), out=(9,2)
          comp(5, 'gate_or', 11, 2), // a=(11,2), b=(11,4), out=(14,3)
          { ...comp(6, 'port_output', 16, 2), label: 'y' }, // in (16, 3)
        ],
        wires: [
          wire('ma', 2, 1, 6, 1),
          wire('ms1', 2, 7, 4, 7),
          wire('ms2', 4, 7, 4, 3),
          wire('ms3', 4, 3, 6, 3),
          wire('mab', 9, 2, 11, 2),
          wire('mb', 2, 4, 11, 4),
          wire('my', 14, 3, 16, 3),
        ],
      },
      updatedAt: '2026-11-23T00:00:00Z',
    };

    const registry = createCustomIcRegistry([orthoMuxDef]);
    // buildCustomIcDescriptor places inputs at (0, 1), (0, 2), (0, 3) and output at (4, 1)
    const schematic: SchematicDocument = {
      components: [
        comp(11, 'io_switch', 0, 10), // out (2, 11) -> a
        comp(12, 'io_switch', 0, 11), // out (2, 12) -> b
        comp(13, 'io_switch', 0, 12), // out (2, 13) -> sel
        comp(10, 'custom_mux2', 10, 10), // a=(10,11), b=(10,12), sel=(10,13), y=(14,11)
        comp(14, 'io_led', 18, 10), // in (18, 11)
      ],
      wires: [
        wire('wa', 2, 11, 10, 11),
        wire('wb', 2, 12, 10, 12),
        wire('wsel', 2, 13, 10, 13),
        wire('wy', 14, 11, 18, 11),
      ],
    };

    const pre = compileSchematic(schematic, { netlistGeneration: 1, customIcs: registry });
    expect(pre.ok).toBe(true);

    for (const [dx, dy] of [
      [2, -3],
      [0, 4],
      [-2, 2],
    ] as const) {
      const plan = computeRubberBandPlan(
        schematic,
        [asComponentId(10)],
        dx,
        dy,
        registry,
        makeWireIdGen(`mux_${dx}_${dy}`).nextId,
      );
      assertAllWiresOrthogonalNonZero(plan.nextWires);
      const post = compileSchematic(
        { components: plan.nextComponents, wires: plan.nextWires },
        { netlistGeneration: 1, customIcs: registry },
      );
      expect(post.ok).toBe(true);
      if (post.ok) {
        const pins = post.componentNodes.get(asComponentId(10));
        expect(pins).toBeDefined();
        if (pins !== undefined) {
          expect(new Set([pins.a, pins.b, pins.sel, pins.y]).size).toBe(4);
        }
      }
    }
  });

  it('avoids unrelated stationary wires/pins and staggers vertical doglegs on horizontal moves', () => {
    // 1) Horizontal wire moving vertically whose base midX=6 lands collinearly on an unrelated stationary wire
    const dodgeWireSchematic: SchematicDocument = {
      components: [
        comp(1, 'io_switch', 0, 0), // out (2, 1) - moved (0, +4) -> (2, 5)
        comp(2, 'io_led', 10, 0), // in (10, 1)
        comp(3, 'io_switch', 4, 2), // out (6, 3) - unrelated net at x=6!
        comp(4, 'io_led', 6, 7), // in (6, 8)
      ],
      wires: [
        wire('w_move', 2, 1, 10, 1), // baseMid = 6 would overlap w_block!
        wire('w_block', 6, 3, 6, 8),
      ],
    };
    const dodgeWirePlan = computeRubberBandPlan(
      dodgeWireSchematic,
      [asComponentId(1)],
      0,
      4,
      undefined,
      makeWireIdGen('dw').nextId,
    );
    assertAllWiresOrthogonalNonZero(dodgeWirePlan.nextWires);
    const dwPost = compileSchematic(
      { components: dodgeWirePlan.nextComponents, wires: dodgeWirePlan.nextWires },
      { netlistGeneration: 1 },
    );
    expect(dwPost.ok).toBe(true);
    if (dwPost.ok) {
      expect(dwPost.componentNodes.get(asComponentId(1))?.out).toBe(
        dwPost.componentNodes.get(asComponentId(2))?.in,
      );
      expect(dwPost.componentNodes.get(asComponentId(1))?.out).not.toBe(
        dwPost.componentNodes.get(asComponentId(3))?.out,
      );
    }

    // 2) Horizontal wire moving vertically whose base midX=6 passes through an unrelated stationary pin at (6, 3)
    const dodgePinSchematic: SchematicDocument = {
      components: [
        comp(1, 'io_switch', 0, 0), // out (2, 1) - moved (0, +4) -> (2, 5)
        comp(2, 'io_led', 10, 0), // in (10, 1)
        comp(3, 'io_switch', 4, 2), // out (6, 3) - isolated pin sitting right on (6, 1)->(6, 5)
      ],
      wires: [wire('w_move', 2, 1, 10, 1)],
    };
    const dodgePinPlan = computeRubberBandPlan(
      dodgePinSchematic,
      [asComponentId(1)],
      0,
      4,
      undefined,
      makeWireIdGen('dp').nextId,
    );
    assertAllWiresOrthogonalNonZero(dodgePinPlan.nextWires);
    const dpPost = compileSchematic(
      { components: dodgePinPlan.nextComponents, wires: dodgePinPlan.nextWires },
      { netlistGeneration: 1 },
    );
    expect(dpPost.ok).toBe(true);
    if (dpPost.ok) {
      expect(dpPost.componentNodes.get(asComponentId(1))?.out).not.toBe(
        dpPost.componentNodes.get(asComponentId(3))?.out,
      );
    }

    // 3) Parallel vertical wires moved horizontally (staggers midY across distinct nets)
    // gate_and rot=90 at (10, 10) has inputs a=(12, 10), b=(10, 10), out=(11, 13)
    const verticalParallelSchematic: SchematicDocument = {
      components: [
        comp(1, 'io_switch', 8, 1, 90), // out at (9, 3) -> wire to (10, 2)? Wait: rot=90 io_switch (w=2,h=2): out (1,2) -> (9,3)
        comp(2, 'io_switch', 11, 1, 90), // out at (12, 3)
        comp(3, 'gate_and', 10, 10, 90), // a=(12, 10), b=(10, 10), out=(11, 13)
        comp(4, 'io_led', 10, 16, 90), // in at (11, 16)
      ],
      wires: [
        wire('wb_top', 9, 3, 10, 3),
        wire('wb_v', 10, 3, 10, 10),
        wire('wa_v', 12, 3, 12, 10),
        wire('wo_v', 11, 13, 11, 16),
      ],
    };
    for (const [dx, dy] of [
      [3, 0],
      [-2, 0],
      [2, -2],
    ] as const) {
      const vpPlan = computeRubberBandPlan(
        verticalParallelSchematic,
        [asComponentId(3)],
        dx,
        dy,
        undefined,
        makeWireIdGen(`vp_${dx}_${dy}`).nextId,
      );
      assertAllWiresOrthogonalNonZero(vpPlan.nextWires);
      const vpPost = compileSchematic(
        { components: vpPlan.nextComponents, wires: vpPlan.nextWires },
        { netlistGeneration: 1 },
      );
      expect(vpPost.ok).toBe(true);
      if (vpPost.ok) {
        const pins = vpPost.componentNodes.get(asComponentId(3));
        expect(pins?.a).not.toBe(pins?.b);
        expect(pins?.a).not.toBe(pins?.out);
        expect(pins?.b).not.toBe(pins?.out);
      }
    }
  });

  it('preserves exact net partitions across deterministic randomized multi-net moves', () => {
    let seed = 0x1357_2468;
    const nextRand = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x1_0000_0000;
    };
    const randInt = (lo: number, hi: number): number => lo + Math.floor(nextRand() * (hi - lo + 1));

    // Base schematic with 3 switches, gate_and, gate_or, 2 LEDs, and a nearby independent wire net
    const baseDoc: SchematicDocument = {
      components: [
        comp(1, 'io_switch', 0, 10), // out (2, 11)
        comp(2, 'io_switch', 0, 12), // out (2, 13)
        comp(3, 'io_switch', 0, 14), // out (2, 15)
        comp(4, 'gate_and', 10, 11), // a=(10,11), b=(10,13), out=(13,12)
        comp(5, 'gate_or', 16, 12), // a=(16,12), b=(16,14), out=(19,13)
        comp(6, 'io_led', 22, 12), // in (22, 13)
        comp(7, 'io_switch', 4, 2), // out (6, 3) - nearby independent net
        comp(8, 'io_led', 12, 2), // in (12, 3)
      ],
      wires: [
        wire('w1', 2, 11, 10, 11),
        wire('w2', 2, 13, 10, 13),
        wire('w3', 2, 15, 14, 15),
        wire('w4', 14, 15, 14, 14),
        wire('w5', 14, 14, 16, 14),
        wire('w6', 13, 12, 16, 12),
        wire('w7', 19, 13, 22, 13),
        wire('w8', 6, 3, 12, 3),
      ],
    };

    const pre = compileSchematic(baseDoc, { netlistGeneration: 1 });
    expect(pre.ok).toBe(true);
    if (!pre.ok) return;

    const prePairs: { compId: PlacedComponent['id']; pin: string; node: number }[] = [];
    for (const [compId, pins] of pre.componentNodes.entries()) {
      for (const [pin, node] of Object.entries(pins)) {
        prePairs.push({ compId, pin, node });
      }
    }

    let validTrials = 0;
    for (let trial = 0; trial < 100; trial++) {
      const subsetCount = randInt(1, 3);
      const movedIds: PlacedComponent['id'][] = [];
      for (let k = 0; k < subsetCount; k++) {
        const cid = asComponentId(randInt(1, 8));
        if (!movedIds.includes(cid)) {
          movedIds.push(cid);
        }
      }
      const dx = randInt(-4, 4);
      const dy = randInt(-4, 4);
      if (dx === 0 && dy === 0) continue;

      const plan = computeRubberBandPlan(
        baseDoc,
        movedIds,
        dx,
        dy,
        undefined,
        makeWireIdGen(`fuzz_${trial}`).nextId,
      );

      // Skip trials where the move itself physically places two distinct pins on top of each other
      const postPinCoordNet = new Map<string, number>();
      let directPinOverlap = false;
      for (const c of plan.nextComponents) {
        const compId = c.id;
        const preMap = pre.componentNodes.get(compId);
        if (preMap === undefined) continue;
        // Check only when moved pins don't land on another net's pin
        const pinsForComp = computePinCoordsForCheck(c);
        for (const p of pinsForComp) {
          const n = preMap[p.name];
          if (n === undefined) continue;
          const prevNet = postPinCoordNet.get(`${p.x},${p.y}`);
          if (prevNet !== undefined && prevNet !== n) {
            directPinOverlap = true;
            break;
          }
          postPinCoordNet.set(`${p.x},${p.y}`, n);
        }
        if (directPinOverlap) break;
      }
      if (directPinOverlap) continue;

      // Also skip if any post-move pin lands directly onto a stationary or rigidly-moved wire of a different net
      const movedSet = new Set(movedIds);
      const movedPinCoords: { readonly x: number; readonly y: number }[] = [];
      const netMovedCounts = new Map<number, { moved: number; stationary: number }>();
      for (const c of baseDoc.components) {
        const preMap = pre.componentNodes.get(c.id);
        if (preMap === undefined) continue;
        const isMoved = movedSet.has(c.id);
        for (const p of computePinCoordsForCheck(c)) {
          if (isMoved) {
            movedPinCoords.push({ x: p.x, y: p.y });
          }
          const n = preMap[p.name];
          if (n === undefined) continue;
          const entry = netMovedCounts.get(n) ?? { moved: 0, stationary: 0 };
          if (isMoved) {
            entry.moved += 1;
          } else {
            entry.stationary += 1;
          }
          netMovedCounts.set(n, entry);
        }
      }

      let pinLandedOnNonDoglegForeignWire = false;
      for (const c of plan.nextComponents) {
        const preMap = pre.componentNodes.get(c.id);
        if (preMap === undefined) continue;
        for (const p of computePinCoordsForCheck(c)) {
          const pinNet = preMap[p.name];
          if (pinNet === undefined) continue;
          for (const w of baseDoc.wires) {
            const wNode = pre.wireNodes.get(w.id);
            if (wNode === undefined || wNode === pinNet) continue;
            const counts = netMovedCounts.get(wNode);
            if (counts === undefined) continue;
            const allMoved = counts.moved > 0 && counts.stationary === 0;
            const noneMoved = counts.moved === 0;
            let touchesMovedPin = false;
            for (const mp of movedPinCoords) {
              if (
                mp.x >= Math.min(w.x1, w.x2) &&
                mp.x <= Math.max(w.x1, w.x2) &&
                mp.y >= Math.min(w.y1, w.y2) &&
                mp.y <= Math.max(w.y1, w.y2)
              ) {
                touchesMovedPin = true;
                break;
              }
            }
            if (!allMoved && !noneMoved && touchesMovedPin) continue;
            const wx1 = allMoved ? w.x1 + dx : w.x1;
            const wy1 = allMoved ? w.y1 + dy : w.y1;
            const wx2 = allMoved ? w.x2 + dx : w.x2;
            const wy2 = allMoved ? w.y2 + dy : w.y2;
            const minX = Math.min(wx1, wx2);
            const maxX = Math.max(wx1, wx2);
            const minY = Math.min(wy1, wy2);
            const maxY = Math.max(wy1, wy2);
            if (p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY) {
              pinLandedOnNonDoglegForeignWire = true;
              break;
            }
          }
          if (pinLandedOnNonDoglegForeignWire) break;
        }
        if (pinLandedOnNonDoglegForeignWire) break;
      }
      if (pinLandedOnNonDoglegForeignWire) continue;

      validTrials += 1;
      assertAllWiresOrthogonalNonZero(plan.nextWires);
      const post = compileSchematic(
        { components: plan.nextComponents, wires: plan.nextWires },
        { netlistGeneration: 1 },
      );
      expect(
        post.ok,
        post.ok
          ? ''
          : `trial=${trial} movedIds=${movedIds.join(',')} dx=${dx} dy=${dy} diag=${JSON.stringify(post.diagnostics)} wires=${JSON.stringify(plan.nextWires)}`,
      ).toBe(true);
      if (!post.ok) continue;

      for (let i = 0; i < prePairs.length; i++) {
        const pi = prePairs[i];
        if (pi === undefined) continue;
        const postNodeI = post.componentNodes.get(pi.compId)?.[pi.pin];
        for (let j = i + 1; j < prePairs.length; j++) {
          const pj = prePairs[j];
          if (pj === undefined) continue;
          const postNodeJ = post.componentNodes.get(pj.compId)?.[pj.pin];
          expect(postNodeI === postNodeJ).toBe(pi.node === pj.node);
        }
      }
    }

    expect(validTrials).toBeGreaterThan(20);
  });

  it('falls back to orthogonal flipped Z-doglegs when primary endpoint lines are blocked (REPRO1B & floating gate_not)', () => {
    const assertExactPartition = (
      before: SchematicDocument,
      after: SchematicDocument,
      label: string,
    ): void => {
      const pre = compileSchematic(before, { netlistGeneration: 1 });
      const post = compileSchematic(after, { netlistGeneration: 1 });
      expect(pre.ok, `${label} pre failed`).toBe(true);
      expect(
        post.ok,
        post.ok ? '' : `${label} post failed: ${JSON.stringify(post.diagnostics)}`,
      ).toBe(true);
      if (!pre.ok || !post.ok) return;

      const prePairs: { compId: PlacedComponent['id']; pin: string; node: number }[] = [];
      for (const [compId, pins] of pre.componentNodes.entries()) {
        for (const [pin, node] of Object.entries(pins)) {
          prePairs.push({ compId, pin, node });
        }
      }
      for (let i = 0; i < prePairs.length; i++) {
        const pi = prePairs[i];
        if (pi === undefined) continue;
        const postNodeI = post.componentNodes.get(pi.compId)?.[pi.pin];
        for (let j = i + 1; j < prePairs.length; j++) {
          const pj = prePairs[j];
          if (pj === undefined) continue;
          const postNodeJ = post.componentNodes.get(pj.compId)?.[pj.pin];
          expect(postNodeI === postNodeJ).toBe(pi.node === pj.node);
        }
      }
    };

    // 1) REPRO1B_CONNECTED_GATE_NOT_6_4: connected gate_not moved by (6, 4)
    const connectedRepro: SchematicDocument = {
      components: [
        comp(1, 'gate_not', 17, 14, 180), // in=(19,15), out=(17,15)
        comp(2, 'io_switch', 20, 14, 0), // out=(22,15)
        comp(3, 'io_led', 10, 16, 180), // in=(12,17)
        comp(4, 'io_switch', 24, 14, 180), // out=(24,15)
      ],
      wires: [
        wire('w_in', 22, 15, 19, 15),
        wire('w_out1', 17, 15, 17, 17),
        wire('w_out2', 17, 17, 12, 17),
      ],
    };
    const connectedPlan = computeRubberBandPlan(
      connectedRepro,
      [asComponentId(1)],
      6,
      4,
      undefined,
      makeWireIdGen('repro1b').nextId,
    );
    assertAllWiresOrthogonalNonZero(connectedPlan.nextWires);
    const connectedAfter: SchematicDocument = {
      components: connectedPlan.nextComponents,
      wires: connectedPlan.nextWires,
    };
    assertExactPartition(connectedRepro, connectedAfter, 'REPRO1B_CONNECTED_GATE_NOT_6_4');
    const connectedPost = compileSchematic(connectedAfter, { netlistGeneration: 1 });
    expect(connectedPost.ok).toBe(true);
    if (connectedPost.ok) {
      const notPins = connectedPost.componentNodes.get(asComponentId(1));
      expect(notPins?.in).toBeDefined();
      expect(notPins?.out).toBeDefined();
      expect(notPins?.in).not.toBe(notPins?.out);
    }

    // 2) REPRO1_GATE_NOT_6_4: floating-stub variant where w_in ends at a floating tip (22, 15)
    const floatingRepro: SchematicDocument = {
      components: [
        comp(1, 'gate_not', 17, 14, 180), // in=(19,15), out=(17,15)
        comp(3, 'io_led', 10, 16, 180), // in=(12,17)
        comp(4, 'io_switch', 24, 14, 180), // out=(24,15)
      ],
      wires: [
        wire('w_in_stub', 22, 15, 19, 15),
        wire('w_out1', 17, 15, 17, 17),
        wire('w_out2', 17, 17, 12, 17),
      ],
    };
    const floatingPlan = computeRubberBandPlan(
      floatingRepro,
      [asComponentId(1)],
      6,
      4,
      undefined,
      makeWireIdGen('repro1f').nextId,
    );
    assertAllWiresOrthogonalNonZero(floatingPlan.nextWires);
    const floatingAfter: SchematicDocument = {
      components: floatingPlan.nextComponents,
      wires: floatingPlan.nextWires,
    };
    assertExactPartition(floatingRepro, floatingAfter, 'REPRO1_GATE_NOT_6_4');
    const floatingPost = compileSchematic(floatingAfter, { netlistGeneration: 1 });
    expect(floatingPost.ok).toBe(true);
    if (floatingPost.ok) {
      const notPins = floatingPost.componentNodes.get(asComponentId(1));
      expect(notPins?.in).toBeDefined();
      expect(notPins?.out).toBeDefined();
      expect(notPins?.in).not.toBe(notPins?.out);
    }
  });

  it('routes 1u-spaced 3-wire bundles without greedy deadlock (REPRO2_MUX & REPRO3_BUILTIN3)', () => {
    const assertPinPartition = (
      before: SchematicDocument,
      after: SchematicDocument,
      customIcs: ReturnType<typeof createCustomIcRegistry> | undefined,
      label: string,
    ): void => {
      const opts =
        customIcs === undefined ? { netlistGeneration: 1 } : { netlistGeneration: 1, customIcs };
      const pre = compileSchematic(before, opts);
      const post = compileSchematic(after, opts);
      expect(pre.ok, `${label} pre failed`).toBe(true);
      expect(
        post.ok,
        post.ok ? '' : `${label} post failed: ${JSON.stringify(post.diagnostics)}`,
      ).toBe(true);
      if (!pre.ok || !post.ok) return;

      const prePairs: { compId: PlacedComponent['id']; pin: string; node: number }[] = [];
      for (const [compId, pins] of pre.componentNodes.entries()) {
        for (const [pin, node] of Object.entries(pins)) {
          prePairs.push({ compId, pin, node });
        }
      }
      for (let i = 0; i < prePairs.length; i++) {
        const pi = prePairs[i];
        if (pi === undefined) continue;
        const postNodeI = post.componentNodes.get(pi.compId)?.[pi.pin];
        for (let j = i + 1; j < prePairs.length; j++) {
          const pj = prePairs[j];
          if (pj === undefined) continue;
          const postNodeJ = post.componentNodes.get(pj.compId)?.[pj.pin];
          expect(postNodeI === postNodeJ).toBe(pi.node === pj.node);
        }
      }
    };

    // REPRO2_MUX: custom_mux2 moved by (-5, 1), (-6, 1), (-6, -1)
    const muxDef: SubcircuitDefinition = {
      id: asSubcircuitId('ic-mux2-repro'),
      typeId: 'custom_mux2',
      name: 'Mux2',
      inputs: [
        { name: 'a', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 },
        { name: 'b', direction: 'input', x: asGridX(0), y: asGridY(2), bitWidth: 1 },
        { name: 'sel', direction: 'input', x: asGridX(0), y: asGridY(4), bitWidth: 1 },
      ],
      outputs: [{ name: 'y', direction: 'output', x: asGridX(4), y: asGridY(2), bitWidth: 1 }],
      schematic: {
        components: [
          { ...comp(1, 'port_input', 0, 0), label: 'a' },
          { ...comp(2, 'port_input', 0, 3), label: 'b' },
          { ...comp(3, 'port_input', 0, 6), label: 'sel' },
          comp(4, 'gate_and', 6, 1),
          comp(5, 'gate_or', 11, 2),
          { ...comp(6, 'port_output', 16, 2), label: 'y' },
        ],
        wires: [
          wire('ma', 2, 1, 6, 1),
          wire('ms1', 2, 7, 4, 7),
          wire('ms2', 4, 7, 4, 3),
          wire('ms3', 4, 3, 6, 3),
          wire('mab', 9, 2, 11, 2),
          wire('mb', 2, 4, 11, 4),
          wire('my', 14, 3, 16, 3),
        ],
      },
      updatedAt: '2026-11-23T00:00:00Z',
    };
    const registry = createCustomIcRegistry([muxDef]);
    const muxSchematic: SchematicDocument = {
      components: [
        comp(11, 'io_switch', 0, 10), // out (2, 11)
        comp(12, 'io_switch', 0, 11), // out (2, 12)
        comp(13, 'io_switch', 0, 12), // out (2, 13)
        comp(10, 'custom_mux2', 10, 10), // a=(10,11), b=(10,12), sel=(10,13), y=(14,11)
        comp(14, 'io_led', 18, 10), // in (18, 11)
      ],
      wires: [
        wire('wa', 2, 11, 10, 11),
        wire('wb', 2, 12, 10, 12),
        wire('wsel', 2, 13, 10, 13),
        wire('wy', 14, 11, 18, 11),
      ],
    };

    for (const [dx, dy] of [
      [-5, 1],
      [-6, 1],
      [-6, -1],
    ] as const) {
      const plan = computeRubberBandPlan(
        muxSchematic,
        [asComponentId(10)],
        dx,
        dy,
        registry,
        makeWireIdGen(`repro2_${dx}_${dy}`).nextId,
      );
      assertAllWiresOrthogonalNonZero(plan.nextWires);
      const afterDoc: SchematicDocument = {
        components: plan.nextComponents,
        wires: plan.nextWires,
      };
      assertPinPartition(muxSchematic, afterDoc, registry, `REPRO2_MUX_(${dx},${dy})`);
      const post = compileSchematic(afterDoc, { netlistGeneration: 1, customIcs: registry });
      expect(post.ok).toBe(true);
      if (post.ok) {
        const pins = post.componentNodes.get(asComponentId(10));
        expect(new Set([pins?.a, pins?.b, pins?.sel]).size).toBe(3);
      }
    }

    // REPRO3_BUILTIN3: 3 switches -> 3 LEDs spaced 1u apart, moving [4, 5, 6]
    const builtin3: SchematicDocument = {
      components: [
        comp(1, 'io_switch', 0, 10),
        comp(2, 'io_switch', 0, 11),
        comp(3, 'io_switch', 0, 12),
        comp(4, 'io_led', 10, 10),
        comp(5, 'io_led', 10, 11),
        comp(6, 'io_led', 10, 12),
      ],
      wires: [wire('w1', 2, 11, 10, 11), wire('w2', 2, 12, 10, 12), wire('w3', 2, 13, 10, 13)],
    };

    for (const [dx, dy] of [
      [-5, 1],
      [-6, 1],
      [-6, -1],
    ] as const) {
      const plan = computeRubberBandPlan(
        builtin3,
        [asComponentId(4), asComponentId(5), asComponentId(6)],
        dx,
        dy,
        undefined,
        makeWireIdGen(`repro3_${dx}_${dy}`).nextId,
      );
      assertAllWiresOrthogonalNonZero(plan.nextWires);
      const afterDoc: SchematicDocument = {
        components: plan.nextComponents,
        wires: plan.nextWires,
      };
      assertPinPartition(builtin3, afterDoc, undefined, `REPRO3_BUILTIN3_(${dx},${dy})`);
      const post = compileSchematic(afterDoc, { netlistGeneration: 1 });
      expect(post.ok).toBe(true);
      if (post.ok) {
        const n4 = post.componentNodes.get(asComponentId(4))?.in;
        const n5 = post.componentNodes.get(asComponentId(5))?.in;
        const n6 = post.componentNodes.get(asComponentId(6))?.in;
        expect(new Set([n4, n5, n6]).size).toBe(3);
      }
    }
  });

  it('uses 5-segment orthogonal detours when tight 5-wire 1u-spaced bundles cannot fit 3-segment doglegs (bundle5)', () => {
    const bundle5: SchematicDocument = {
      components: [
        comp(1, 'io_switch', 0, 10), // out (2, 11)
        comp(2, 'io_switch', 0, 11), // out (2, 12)
        comp(3, 'io_switch', 0, 12), // out (2, 13)
        comp(4, 'io_switch', 0, 13), // out (2, 14)
        comp(5, 'io_switch', 0, 14), // out (2, 15)
        comp(6, 'io_led', 5, 10), // in (5, 11)
        comp(7, 'io_led', 5, 11), // in (5, 12)
        comp(8, 'io_led', 5, 12), // in (5, 13)
        comp(9, 'io_led', 5, 13), // in (5, 14)
        comp(10, 'io_led', 5, 14), // in (5, 15)
      ],
      wires: [
        wire('w1', 2, 11, 5, 11),
        wire('w2', 2, 12, 5, 12),
        wire('w3', 2, 13, 5, 13),
        wire('w4', 2, 14, 5, 14),
        wire('w5', 2, 15, 5, 15),
      ],
    };

    const pre = compileSchematic(bundle5, { netlistGeneration: 1 });
    expect(pre.ok).toBe(true);
    if (!pre.ok) return;

    const prePairs: { compId: PlacedComponent['id']; pin: string; node: number }[] = [];
    for (const [compId, pins] of pre.componentNodes.entries()) {
      for (const [pin, node] of Object.entries(pins)) {
        prePairs.push({ compId, pin, node });
      }
    }

    const deltas: readonly [number, number][] = [
      [0, 1],
      [0, 2],
      [0, -1],
      [-1, 1],
      [-2, 1],
      [-2, 2],
      [-2, -2],
    ];
    const movedLeds = [
      asComponentId(6),
      asComponentId(7),
      asComponentId(8),
      asComponentId(9),
      asComponentId(10),
    ];

    for (const [dx, dy] of deltas) {
      const plan = computeRubberBandPlan(
        bundle5,
        movedLeds,
        dx,
        dy,
        undefined,
        makeWireIdGen(`b5_${dx}_${dy}`).nextId,
      );
      assertAllWiresOrthogonalNonZero(plan.nextWires);
      const post = compileSchematic(
        { components: plan.nextComponents, wires: plan.nextWires },
        { netlistGeneration: 1 },
      );
      expect(
        post.ok,
        post.ok
          ? ''
          : `bundle5_(${dx},${dy}) failed: ${JSON.stringify(post.diagnostics)} wires=${JSON.stringify(plan.nextWires)}`,
      ).toBe(true);
      if (!post.ok) continue;

      const ledNodes = movedLeds.map((id) => post.componentNodes.get(id)?.in);
      expect(new Set(ledNodes).size).toBe(5);

      for (let i = 0; i < prePairs.length; i++) {
        const pi = prePairs[i];
        if (pi === undefined) continue;
        const postNodeI = post.componentNodes.get(pi.compId)?.[pi.pin];
        for (let j = i + 1; j < prePairs.length; j++) {
          const pj = prePairs[j];
          if (pj === undefined) continue;
          const postNodeJ = post.componentNodes.get(pj.compId)?.[pj.pin];
          expect(postNodeI === postNodeJ).toBe(pi.node === pj.node);
        }
      }
    }
  });

  it('respects isolatedPins pre-move, connects on drag-move (including all-isolated 1-pin components), and avoids stationary isolated pins', () => {
    // 1. All-pins-isolated 1-pin io_switch dragged onto an existing wire splits the wire & clears isolatedPins
    const isolatedSwDoc: SchematicDocument = {
      components: [
        comp(1, 'io_switch', 0, 0), // out=(2,1)
        comp(2, 'io_led', 10, 0), // in=(10,1)
        { ...comp(3, 'io_switch', 4, 0), isolatedPins: ['out'] }, // out=(6,1) isolated on wire
      ],
      wires: [wire('w1', 2, 1, 10, 1)],
    };
    // No-op (0,0) move preserves isolatedPins
    const noopPlan = computeRubberBandPlan(
      isolatedSwDoc,
      [asComponentId(3)],
      0,
      0,
      undefined,
      makeWireIdGen('noop').nextId,
    );
    expect(noopPlan.nextComponents[2]?.isolatedPins).toEqual(['out']);
    expect(noopPlan.nextWires).toEqual(isolatedSwDoc.wires);

    // Dragging isolated io_switch from (4,0) by (1,0) -> (5,0) with out=(7,1) still on w1 splits w1 at (7,1)
    const dragIsoPlan = computeRubberBandPlan(
      isolatedSwDoc,
      [asComponentId(3)],
      1,
      0,
      undefined,
      makeWireIdGen('drag_iso').nextId,
    );
    expect(dragIsoPlan.nextComponents[2]?.x).toBe(5);
    expect(Object.hasOwn(dragIsoPlan.nextComponents[2] ?? {}, 'isolatedPins')).toBe(false);
    expect(dragIsoPlan.nextWires).toHaveLength(2);
    expect(dragIsoPlan.nextWires.some((w) => w.x2 === 7 && w.y2 === 1)).toBe(true);
    expect(dragIsoPlan.nextWires.some((w) => w.x1 === 7 && w.y1 === 1)).toBe(true);

    // 2. Stationary isolated LED on a wire is NOT anchored/split when another component moves the wire
    const stationaryIsoDoc: SchematicDocument = {
      components: [
        comp(1, 'io_switch', 0, 0), // out=(2,1)
        comp(2, 'io_led', 10, 0), // in=(10,1)
        { ...comp(3, 'io_led', 6, 0), isolatedPins: ['in'] }, // in=(6,1) isolated on wire
      ],
      wires: [wire('w1', 2, 1, 10, 1)],
    };
    const moveLed2Plan = computeRubberBandPlan(
      stationaryIsoDoc,
      [asComponentId(2)],
      0,
      2,
      undefined,
      makeWireIdGen('stat_iso').nextId,
    );
    const compiledStat = compileSchematic(
      { components: moveLed2Plan.nextComponents, wires: moveLed2Plan.nextWires },
      { netlistGeneration: 1 },
    );
    expect(compiledStat.ok).toBe(true);
    if (compiledStat.ok) {
      const swOut = compiledStat.componentNodes.get(asComponentId(1))?.out;
      const led2In = compiledStat.componentNodes.get(asComponentId(2))?.in;
      const isoLedIn = compiledStat.componentNodes.get(asComponentId(3))?.in;
      expect(led2In).toBe(swOut);
      expect(isoLedIn).not.toBe(swOut);
    }

    // 3. Partially-isolated gate_not (in connected to w_in, out isolated overlapping unrelated w_other)
    const partialDoc: SchematicDocument = {
      components: [
        comp(1, 'io_switch', 0, 0), // out=(2,1)
        { ...comp(2, 'gate_not', 6, 0), isolatedPins: ['out'] }, // in=(6,1), out=(9,1) isolated on w_other
        comp(3, 'io_switch', 8, 2), // out=(10,3)
      ],
      wires: [wire('w_in', 2, 1, 6, 1), wire('w_other', 9, 1, 10, 1)],
    };
    const partialPlan = computeRubberBandPlan(
      partialDoc,
      [asComponentId(2)],
      2,
      0,
      undefined,
      makeWireIdGen('partial').nextId,
    );
    // w_other was NOT stretched/dragged because NOT.out was isolated pre-move; w_in stretched to x=8
    expect(partialPlan.nextComponents[1]?.x).toBe(8);
    expect(Object.hasOwn(partialPlan.nextComponents[1] ?? {}, 'isolatedPins')).toBe(false);
    expect(partialPlan.nextWires.some((w) => w.x1 === 2 && w.x2 === 8 && w.y1 === 1)).toBe(true);
    expect(partialPlan.nextWires.some((w) => w.x1 === 9 && w.x2 === 10 && w.y1 === 1)).toBe(true);
  });
});

function computePinCoordsForCheck(
  compItem: PlacedComponent,
): readonly { readonly name: string; readonly x: number; readonly y: number }[] {
  if (compItem.typeId === 'io_switch') {
    return [{ name: 'out', x: compItem.x + 2, y: compItem.y + 1 }];
  }
  if (compItem.typeId === 'io_led') {
    return [{ name: 'in', x: compItem.x, y: compItem.y + 1 }];
  }
  if (compItem.typeId === 'gate_and' || compItem.typeId === 'gate_or') {
    return [
      { name: 'a', x: compItem.x, y: compItem.y },
      { name: 'b', x: compItem.x, y: compItem.y + 2 },
      { name: 'out', x: compItem.x + 3, y: compItem.y + 1 },
    ];
  }
  return [];
}
