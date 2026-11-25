import { describe, expect, it } from 'vitest';
import {
  type PlacedComponent,
  type RotationDeg,
  type SchematicDocument,
  type SubcircuitDefinition,
  type WireSegment,
  asComponentId,
  asGridX,
  asGridY,
  asSubcircuitId,
  asWireId,
  createCustomIcRegistry,
  getComponentDescriptor,
  getComponentPinWorldPositions,
} from '../core';
import {
  getComponentLabelAnchor,
  getComponentWorldBounds,
  getInnerActuatorBounds,
  getInnerActuatorZones,
  getPinHitRadiusWorld,
  getRotatedFootprint,
  hitTestCanvasPoint,
  marqueeSelect,
  pointInActuatorZone,
  resolveWireSnapTarget,
} from './hitTest';
import { UNIT_PX } from './theme';

function makeComp(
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

function makeWire(id: string, x1: number, y1: number, x2: number, y2: number): WireSegment {
  return {
    id: asWireId(id),
    x1: asGridX(x1),
    y1: asGridY(y1),
    x2: asGridX(x2),
    y2: asGridY(y2),
    bitWidth: 1,
  };
}

describe('hitTest.ts', () => {
  it('computes rotated footprints and aligns bounds with catalog pin positions across all 4 rotations', () => {
    const customDef: SubcircuitDefinition = {
      id: asSubcircuitId('ic-1'),
      typeId: 'custom_mux',
      name: 'MUX',
      inputs: [
        {
          name: 'a',
          direction: 'input',
          x: asGridX(0),
          y: asGridY(0),
          bitWidth: 1,
        },
        {
          name: 'b',
          direction: 'input',
          x: asGridX(0),
          y: asGridY(2),
          bitWidth: 1,
        },
        {
          name: 'sel',
          direction: 'input',
          x: asGridX(0),
          y: asGridY(4),
          bitWidth: 1,
        },
      ],
      outputs: [
        {
          name: 'out',
          direction: 'output',
          x: asGridX(4),
          y: asGridY(0),
          bitWidth: 1,
        },
      ],
      schematic: { components: [], wires: [] },
      updatedAt: '2026-01-01T00:00:00Z',
    };
    const registry = createCustomIcRegistry([customDef]);

    const andDesc = getComponentDescriptor('gate_and');
    const muxDesc = getComponentDescriptor('custom_mux', registry);
    expect(andDesc).toBeDefined();
    expect(muxDesc).toBeDefined();
    if (andDesc === undefined || muxDesc === undefined) return;

    expect(getRotatedFootprint(andDesc, 0)).toEqual({
      gridWidth: 3,
      gridHeight: 2,
    });
    expect(getRotatedFootprint(andDesc, 90)).toEqual({
      gridWidth: 2,
      gridHeight: 3,
    });
    expect(getRotatedFootprint(muxDesc, 90)).toEqual({
      gridWidth: 4,
      gridHeight: 4,
    });

    for (const rot of [0, 90, 180, 270] as const) {
      const gate = makeComp(1, 'gate_and', 4, 5, rot);
      const bounds = getComponentWorldBounds(gate);
      const pins = getComponentPinWorldPositions(gate);
      for (const pin of pins) {
        const wx = pin.x * UNIT_PX;
        const wy = pin.y * UNIT_PX;
        expect(wx).toBeGreaterThanOrEqual(bounds.minX);
        expect(wx).toBeLessThanOrEqual(bounds.maxX);
        expect(wy).toBeGreaterThanOrEqual(bounds.minY);
        expect(wy).toBeLessThanOrEqual(bounds.maxY);
      }
    }
  });

  it('tracks 2px West housing offset on io_button and io_switch inner actuators across 4 rotations', () => {
    const expectedBtnCenters: Record<RotationDeg, readonly [number, number]> = {
      0: [22, 24],
      90: [24, 22],
      180: [26, 24],
      270: [24, 26],
    };
    for (const rot of [0, 90, 180, 270] as const) {
      const btn = makeComp(1, 'io_button', 1, 2, rot);
      const zone = getInnerActuatorBounds(btn);
      expect(zone?.kind).toBe('circle');
      if (zone?.kind === 'circle') {
        const [ex, ey] = expectedBtnCenters[rot];
        expect(zone.cx).toBe(UNIT_PX + ex);
        expect(zone.cy).toBe(2 * UNIT_PX + ey);
        expect(pointInActuatorZone(zone.cx, zone.cy, zone)).toBe(true);
        expect(pointInActuatorZone(zone.cx + 14.1, zone.cy, zone)).toBe(false);
      }
    }

    const sw90 = makeComp(2, 'io_switch', 0, 0, 90);
    const swZone = getInnerActuatorBounds(sw90);
    expect(swZone?.kind).toBe('rounded-rect');
    if (swZone?.kind === 'rounded-rect') {
      expect(swZone.bounds).toEqual({ minX: 14, minY: 6, maxX: 34, maxY: 38 });
      expect(pointInActuatorZone(24, 22, swZone)).toBe(true);
      // Rounded corner cut-out check: (14, 6) is outside the rx=10 rounded corner
      expect(pointInActuatorZone(14.5, 6.5, swZone)).toBe(false);
    }
  });

  it('enforces hitTestCanvasPoint priority: inner-actuator > pin > component > wire', () => {
    const btn = makeComp(1, 'io_button', 0, 0, 0); // box [0..48, 0..48], actuator (22,24) r=14, out pin (48,24)
    const wire = makeWire('w1', 2, 1, 6, 1); // starts at (48, 24)
    const schematic: SchematicDocument = {
      components: [btn],
      wires: [wire],
    };

    expect(hitTestCanvasPoint(22, 24, schematic, 1.0)?.kind).toBe('inner-actuator');
    expect(hitTestCanvasPoint(48, 24, schematic, 1.0)?.kind).toBe('pin');
    expect(hitTestCanvasPoint(5, 5, schematic, 1.0)?.kind).toBe('component');
    expect(hitTestCanvasPoint(96, 24, schematic, 1.0)?.kind).toBe('wire');
    expect(hitTestCanvasPoint(200, 200, schematic, 1.0)).toBeNull();

    // Pin hit radius scales at low zoom (>= 10px screen)
    expect(getPinHitRadiusWorld(0.25)).toBe(40);
    expect(getPinHitRadiusWorld(4.0)).toBeCloseTo(10.8, 9);
  });

  it('resolves wire snap targets in order pin > wire > grid and clamps to wire span', () => {
    const gate = makeComp(1, 'gate_not', 0, 0); // in (0,1)->(0,24), out (2,1)->(48,24)
    const wire = makeWire('w1', 4, 1, 8, 1); // (96,24) -> (192,24)
    const schematic: SchematicDocument = { components: [gate], wires: [wire] };

    const pinSnap = resolveWireSnapTarget(44, 26, schematic, 1.0);
    expect(pinSnap.kind).toBe('pin');
    expect(pinSnap.gridPoint).toEqual({ x: 2, y: 1 });

    const wireSnap = resolveWireSnapTarget(140, 29, schematic, 1.0);
    expect(wireSnap.kind).toBe('wire');
    expect(wireSnap.gridPoint).toEqual({ x: 6, y: 1 });

    const gridSnap = resolveWireSnapTarget(305, 199, schematic, 1.0);
    expect(gridSnap.kind).toBe('grid');
    expect(gridSnap.gridPoint).toEqual({ x: 13, y: 8 });
  });

  it('supports unified intersecting marquee selection with reverse rect normalization', () => {
    const gate = makeComp(1, 'gate_and', 2, 2, 90); // 2x3u => [48..96, 48..120]
    const farLed = makeComp(2, 'io_led', 20, 20);
    const crossingWire = makeWire('w_cross', 1, 3, 6, 3); // y=72, x=24..144
    const outsideWire = makeWire('w_out', 0, 10, 10, 10);
    const schematic: SchematicDocument = {
      components: [gate, farLed],
      wires: [crossingWire, outsideWire],
    };

    // Reverse-drawn marquee touching gate corner and crossing wire
    const res = marqueeSelect({ minX: 110, minY: 120, maxX: 96, maxY: 72 }, schematic);
    expect(res.componentIds).toEqual([asComponentId(1)]);
    expect(res.wireIds).toEqual([asWireId('w_cross')]);
  });

  it('positions upright 0-deg labels with 14px LED, 12px selected, and 8px default margins', () => {
    const led = makeComp(1, 'io_led', 2, 2, 0);
    const ledAnchor = getComponentLabelAnchor(led, false);
    expect(ledAnchor).toEqual({
      x: 72,
      y: 34,
      anchorX: 0.5,
      anchorY: 1.0,
      rotation: 0,
    });

    const gateSel = makeComp(2, 'gate_and', 2, 2, 90); // [48..96, 48..120]
    const selAnchor = getComponentLabelAnchor(gateSel, true);
    expect(selAnchor).toEqual({
      x: 108,
      y: 84,
      anchorX: 0.0,
      anchorY: 0.5,
      rotation: 0,
    });

    const gateDef = makeComp(3, 'gate_not', 2, 2, 180);
    const defAnchor = getComponentLabelAnchor(gateDef, false);
    expect(defAnchor).toEqual({
      x: 72,
      y: 40,
      anchorX: 0.5,
      anchorY: 1.0,
      rotation: 0,
    });
  });

  it('partitions io_input_8 into distinct inc/dec inner actuator zones across all 4 rotations while leaving center well selectable', () => {
    // 5x9u = 120x216 at (1, 2) => origin (24, 48). Local inc center (52, 43), dec center (52, 173), well center (52, 118)
    const expectedIncCenters: Record<RotationDeg, readonly [number, number]> = {
      0: [52, 43],
      90: [216 - 43, 52],
      180: [120 - 52, 216 - 43],
      270: [43, 120 - 52],
    };
    const expectedDecCenters: Record<RotationDeg, readonly [number, number]> = {
      0: [52, 173],
      90: [216 - 173, 52],
      180: [120 - 52, 216 - 173],
      270: [173, 120 - 52],
    };
    const expectedWellCenters: Record<RotationDeg, readonly [number, number]> = {
      0: [52, 118],
      90: [216 - 118, 52],
      180: [120 - 52, 216 - 118],
      270: [118, 120 - 52],
    };

    for (const rot of [0, 90, 180, 270] as const) {
      const input8 = makeComp(10, 'io_input_8', 1, 2, rot);
      const zones = getInnerActuatorZones(input8);
      expect(zones.map((z) => z.id)).toEqual(['input8-inc', 'input8-dec']);

      const schematic: SchematicDocument = { components: [input8], wires: [] };
      const [ix, iy] = expectedIncCenters[rot];
      const incHit = hitTestCanvasPoint(24 + ix, 48 + iy, schematic, 1.0);
      expect(incHit).toMatchObject({
        kind: 'inner-actuator',
        actuatorId: 'input8-inc',
      });

      const [dx, dy] = expectedDecCenters[rot];
      const decHit = hitTestCanvasPoint(24 + dx, 48 + dy, schematic, 1.0);
      expect(decHit).toMatchObject({
        kind: 'inner-actuator',
        actuatorId: 'input8-dec',
      });

      // Clicking the center readout well hits outer component frame, NOT inner-actuator
      const [wx, wy] = expectedWellCenters[rot];
      const wellHit = hitTestCanvasPoint(24 + wx, 48 + wy, schematic, 1.0);
      expect(wellHit?.kind).toBe('component');
    }
  });
});
