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
  getAnnotationBoxHeaderRect,
  getAnnotationResizeHandles,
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

  it('computes dynamic bounds for anno_box and anno_label including clamping and text scaling', () => {
    const customBox: PlacedComponent = {
      id: asComponentId(100),
      typeId: 'anno_box',
      x: asGridX(2),
      y: asGridY(3),
      rotation: 0,
      label: 'Stage',
      params: { width: 20, height: 12, lineStyle: 'dashed' },
    };
    expect(getComponentWorldBounds(customBox)).toEqual({
      minX: 2 * UNIT_PX,
      minY: 3 * UNIT_PX,
      maxX: 22 * UNIT_PX,
      maxY: 15 * UNIT_PX,
    });

    const clampedLowBox: PlacedComponent = {
      ...customBox,
      params: { width: 1, height: 0 },
    };
    expect(getComponentWorldBounds(clampedLowBox)).toEqual({
      minX: 2 * UNIT_PX,
      minY: 3 * UNIT_PX,
      maxX: 4 * UNIT_PX,
      maxY: 5 * UNIT_PX,
    });

    const clampedHighBox: PlacedComponent = {
      ...customBox,
      params: { width: 150, height: 200 },
    };
    expect(getComponentWorldBounds(clampedHighBox)).toEqual({
      minX: 2 * UNIT_PX,
      minY: 3 * UNIT_PX,
      maxX: 102 * UNIT_PX,
      maxY: 103 * UNIT_PX,
    });

    const emptyLabel: PlacedComponent = {
      id: asComponentId(101),
      typeId: 'anno_label',
      x: asGridX(5),
      y: asGridY(6),
      rotation: 0,
      label: '   ',
      params: { fontSize: 'md' },
    };
    expect(getComponentWorldBounds(emptyLabel)).toEqual({
      minX: 5 * UNIT_PX,
      minY: 6 * UNIT_PX,
      maxX: 7 * UNIT_PX,
      maxY: 7 * UNIT_PX,
    });

    const smLabel: PlacedComponent = {
      ...emptyLabel,
      label: 'Clock Generator Output Stage',
      params: { fontSize: 'sm' },
    };
    const lgLabel: PlacedComponent = {
      ...smLabel,
      params: { fontSize: 'lg' },
    };
    const smBounds = getComponentWorldBounds(smLabel);
    const lgBounds = getComponentWorldBounds(lgLabel);
    expect(smBounds.maxX - smBounds.minX).toBeGreaterThan(2 * UNIT_PX);
    expect(lgBounds.maxX - lgBounds.minX).toBeGreaterThan(smBounds.maxX - smBounds.minX);
    expect(lgBounds.maxY - lgBounds.minY).toBe(UNIT_PX);
  });

  it('enforces hollow-interior anno_box hit-testing, resize handles, and 0..6 priority order', () => {
    const box: PlacedComponent = {
      id: asComponentId(1),
      typeId: 'anno_box',
      x: asGridX(1),
      y: asGridY(1),
      rotation: 0,
      label: 'ALU Stage',
      params: { width: 10, height: 8, lineStyle: 'dashed' },
    }; // [24..264, 24..216]
    const btn = makeComp(2, 'io_button', 3, 3); // [72..120, 72..120], actuator (94, 96), out pin (120, 96)
    const wire = makeWire('w1', 5, 4, 9, 4); // y=96, x=120..216
    const flLabel: PlacedComponent = {
      id: asComponentId(3),
      typeId: 'anno_label',
      x: asGridX(6),
      y: asGridY(6),
      rotation: 0,
      label: 'Bus Note',
      params: { fontSize: 'md' },
    }; // [144..~, 144..168]
    const schematic: SchematicDocument = {
      components: [box, btn, flLabel],
      wires: [wire],
    };

    // Interior empty click misses anno_box completely
    expect(hitTestCanvasPoint(200, 190, schematic, 1.0)).toBeNull();

    // Enclosed non-annotation parts & wires inside box win over hollow interior
    expect(hitTestCanvasPoint(94, 96, schematic, 1.0)?.kind).toBe('inner-actuator');
    expect(hitTestCanvasPoint(120, 96, schematic, 1.0)?.kind).toBe('pin');
    expect(hitTestCanvasPoint(74, 74, schematic, 1.0)).toMatchObject({
      kind: 'component',
      component: btn,
    });
    expect(hitTestCanvasPoint(168, 96, schematic, 1.0)?.kind).toBe('wire');

    // Priority 5: anno_label over anno_box
    expect(hitTestCanvasPoint(160, 156, schematic, 1.0)).toMatchObject({
      kind: 'component',
      component: flLabel,
    });

    // Priority 6: all 4 border edges (±hitTol at 1.0 and 0.25 zoom) & top-left header rect hit anno_box
    expect(hitTestCanvasPoint(140, 26, schematic, 1.0)).toMatchObject({
      kind: 'component',
      component: box,
    }); // top
    expect(hitTestCanvasPoint(262, 120, schematic, 1.0)).toMatchObject({
      kind: 'component',
      component: box,
    }); // right
    expect(hitTestCanvasPoint(140, 214, schematic, 1.0)).toMatchObject({
      kind: 'component',
      component: box,
    }); // bottom
    expect(hitTestCanvasPoint(26, 120, schematic, 1.0)).toMatchObject({
      kind: 'component',
      component: box,
    }); // left
    expect(hitTestCanvasPoint(264 + 18, 120, schematic, 0.25)).toMatchObject({
      kind: 'component',
      component: box,
    }); // low-zoom tolerance

    const headerRect = getAnnotationBoxHeaderRect(box);
    expect(headerRect).not.toBeNull();
    if (headerRect !== null) {
      expect(
        hitTestCanvasPoint(
          (headerRect.minX + headerRect.maxX) / 2,
          (headerRect.minY + headerRect.maxY) / 2,
          schematic,
          1.0,
        ),
      ).toMatchObject({ kind: 'component', component: box });
    }

    // Empty-label box has no header rect
    const emptyBox: PlacedComponent = { ...box, label: '' };
    expect(getAnnotationBoxHeaderRect(emptyBox)).toBeNull();
    expect(hitTestCanvasPoint(45, 36, { components: [emptyBox], wires: [] }, 1.0)).toBeNull();

    // Priority 0: resize-handle active ONLY when single anno_box selected & !readOnly
    const handles = getAnnotationResizeHandles(box);
    expect(handles).toHaveLength(4);
    const se = handles.find((h) => h.corner === 'se');
    expect(se).toBeDefined();
    if (se !== undefined) {
      // Unselected -> no resize-handle
      expect(hitTestCanvasPoint(se.x, se.y, schematic, 1.0)?.kind).not.toBe('resize-handle');
      // Multi-select -> no resize-handle
      expect(
        hitTestCanvasPoint(se.x, se.y, schematic, 1.0, undefined, {
          selectedComponentIds: [box.id, btn.id],
        })?.kind,
      ).not.toBe('resize-handle');
      // Read-only -> no resize-handle
      expect(
        hitTestCanvasPoint(se.x, se.y, schematic, 1.0, undefined, {
          selectedComponentIds: [box.id],
          readOnly: true,
        })?.kind,
      ).not.toBe('resize-handle');
      // Single selected & editable -> resize-handle wins
      expect(
        hitTestCanvasPoint(se.x, se.y, schematic, 1.0, undefined, {
          selectedComponentIds: [box.id],
          readOnly: false,
        }),
      ).toMatchObject({
        kind: 'resize-handle',
        component: box,
        corner: 'se',
      });
    }
  });

  it('implements hollow-interior marqueeSelect for anno_box while selecting enclosed parts, wires, and border/header intersections', () => {
    const box: PlacedComponent = {
      id: asComponentId(10),
      typeId: 'anno_box',
      x: asGridX(2),
      y: asGridY(2),
      rotation: 0,
      label: 'Group',
      params: { width: 12, height: 10, lineStyle: 'solid' },
    }; // [48..336, 48..288]
    const insideGate = makeComp(11, 'gate_not', 6, 5); // [144..192, 120..168]
    const insideWire = makeWire('w_in', 8, 6, 11, 6); // [192..264, 144]
    const schematic: SchematicDocument = {
      components: [box, insideGate],
      wires: [insideWire],
    };

    // Marquee strictly inside hollow interior selects gate & wire, NOT anno_box
    const interior = marqueeSelect({ minX: 120, minY: 100, maxX: 280, maxY: 220 }, schematic);
    expect(interior.componentIds).toEqual([insideGate.id]);
    expect(interior.wireIds).toEqual([insideWire.id]);

    // Marquee crossing each of the 4 border edges selects anno_box
    expect(
      marqueeSelect({ minX: 180, minY: 40, maxX: 200, maxY: 56 }, schematic).componentIds,
    ).toContain(box.id); // top
    expect(
      marqueeSelect({ minX: 330, minY: 120, maxX: 345, maxY: 140 }, schematic).componentIds,
    ).toContain(box.id); // right
    expect(
      marqueeSelect({ minX: 180, minY: 280, maxX: 200, maxY: 300 }, schematic).componentIds,
    ).toContain(box.id); // bottom
    expect(
      marqueeSelect({ minX: 40, minY: 120, maxX: 56, maxY: 140 }, schematic).componentIds,
    ).toContain(box.id); // left

    // Marquee intersecting header label rect selects anno_box
    const headerRect = getAnnotationBoxHeaderRect(box);
    expect(headerRect).not.toBeNull();
    if (headerRect !== null) {
      expect(
        marqueeSelect(
          {
            minX: headerRect.minX + 2,
            minY: headerRect.minY + 2,
            maxX: headerRect.maxX - 2,
            maxY: headerRect.maxY - 2,
          },
          schematic,
        ).componentIds,
      ).toContain(box.id);
    }

    // Marquee fully enclosing anno_box selects anno_box
    expect(
      marqueeSelect({ minX: 0, minY: 0, maxX: 400, maxY: 400 }, schematic).componentIds,
    ).toContain(box.id);
  });

  it('pre-filters non-actuators and outer bounds without missing rotated io_button, io_switch, or io_input_8 zones', () => {
    const rotations: readonly RotationDeg[] = [0, 90, 180, 270];
    for (const rot of rotations) {
      const btn = makeComp(1, 'io_button', 2, 2, rot);
      const sw = makeComp(2, 'io_switch', 10, 2, rot);
      const in8 = makeComp(3, 'io_input_8', 20, 2, rot);
      const gate = makeComp(4, 'gate_and', 2, 10, rot);
      const schematic: SchematicDocument = {
        components: [btn, sw, in8, gate],
        wires: [],
      };

      for (const comp of [btn, sw, in8]) {
        const zones = getInnerActuatorZones(comp);
        expect(zones.length).toBeGreaterThanOrEqual(1);
        for (const z of zones) {
          const cx = (z.zone.bounds.minX + z.zone.bounds.maxX) / 2;
          const cy = (z.zone.bounds.minY + z.zone.bounds.maxY) / 2;
          const hit = hitTestCanvasPoint(cx, cy, schematic, 1.0);
          expect(hit?.kind).toBe('inner-actuator');
          if (hit?.kind === 'inner-actuator') {
            expect(hit.component.id).toBe(comp.id);
            expect(hit.actuatorId).toBe(z.id);
          }
        }
      }

      // Clicking non-actuator gate center hits component body (not inner-actuator)
      const gateBounds = getComponentWorldBounds(gate);
      const gateHit = hitTestCanvasPoint(
        (gateBounds.minX + gateBounds.maxX) / 2,
        (gateBounds.minY + gateBounds.maxY) / 2,
        schematic,
        1.0,
      );
      expect(gateHit?.kind).toBe('component');
    }
  });
});
