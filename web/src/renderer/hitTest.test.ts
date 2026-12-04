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
  computePinnedHudLayout,
  getAnnotationBoxGridSize,
  getAnnotationBoxHeaderRect,
  getAnnotationResizeHandles,
  getComponentLabelAnchor,
  getComponentWorldBounds,
  getEffectiveComponentWorldBounds,
  getInlineNoteBodyHitRect,
  getInnerActuatorBounds,
  getInnerActuatorZones,
  getPinHitRadiusWorld,
  getPinnedDisplaySpec,
  getRotatedFootprint,
  hitTestCanvasPoint,
  hitTestPinnedHudPoint,
  isPinnedComponentActive,
  marqueeSelect,
  pointInActuatorZone,
  resolveWireSnapTarget,
} from './hitTest';
import * as rendererBarrel from './index';
import { PINNED_HUD_LAYOUT, RENDERER_TYPOGRAPHY, UNIT_PX } from './theme';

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
    expect(getPinHitRadiusWorld(0.01)).toBe(1000);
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

  it('computes corner-anchored pinned HUD layout (column wrap, label reserve, downscale) and prioritizes HUD hit-testing over world objects', () => {
    const pinnableSpecs = [
      ['io_button', 46, 46],
      ['io_switch', 46, 46],
      ['io_input_8', 96, 200],
      ['io_ascii_input', 96, 148],
      ['io_led', 46, 46],
      ['io_7seg', 92, 200],
      ['io_color_led', 68, 68],
      ['io_scope_8', 92, 196],
      ['io_ascii_display', 302, 108],
      ['io_dot_matrix_16', 278, 286],
    ] as const;

    for (const [typeId, expW, expH] of pinnableSpecs) {
      const comp: PlacedComponent = {
        ...makeComp(1, typeId, 10, 10),
        params: { pinned: true },
      };
      const spec = getPinnedDisplaySpec(typeId);
      expect(spec).not.toBeNull();
      expect(spec?.cardW).toBe(expW);
      expect(spec?.cardH).toBe(expH);

      expect(isPinnedComponentActive(comp, 0.25, true)).toBe(true);
      expect(isPinnedComponentActive(comp, 1.0, true)).toBe(true);
      expect(isPinnedComponentActive(comp, 1.0, false)).toBe(false);

      // World bounds are never inflated by pinning
      expect(getEffectiveComponentWorldBounds(comp, 0.25)).toEqual(getComponentWorldBounds(comp));
      expect(getEffectiveComponentWorldBounds(comp, 1.0)).toEqual(getComponentWorldBounds(comp));

      const layout = computePinnedHudLayout([comp], { width: 1280, height: 800 }, true);
      expect(layout.hudScale).toBe(1);
      expect(layout.cards).toHaveLength(1);
      const card = layout.cards[0];
      expect(card).toBeDefined();
      if (card !== undefined) {
        expect(card.screenRect.maxX).toBeCloseTo(1280 - PINNED_HUD_LAYOUT.marginRight, 4);
        expect(card.screenRect.minY).toBeCloseTo(PINNED_HUD_LAYOUT.marginTop, 4);
        expect(card.screenRect.maxX - card.screenRect.minX).toBeCloseTo(expW, 4);
        expect(card.screenRect.maxY - card.screenRect.minY).toBeCloseTo(expH, 4);
      }
    }

    // io_clock is excluded even if params.pinned is set forcefully
    const forcedClock: PlacedComponent = {
      ...makeComp(99, 'io_clock', 0, 0),
      params: { pinned: true },
    };
    expect(isPinnedComponentActive(forcedClock, 0.25)).toBe(false);
    expect(getPinnedDisplaySpec('io_clock')).toBeNull();
    expect(computePinnedHudLayout([forcedClock], { width: 1280, height: 800 }).cards).toHaveLength(
      0,
    );

    // Column wrapping (top-to-bottom, wrapping left) + 16px label reserve + custom hudTopInset
    const labeledBtn: PlacedComponent = {
      ...makeComp(10, 'io_button', 0, 0, 90),
      label: 'BTN1',
      params: { pinned: true },
    }; // slotH = 46 + 16 = 62
    const unlabeledSw: PlacedComponent = {
      ...makeComp(11, 'io_switch', 4, 0, 180),
      label: '',
      params: { pinned: true },
    }; // slotH = 46
    const labeledLed: PlacedComponent = {
      ...makeComp(12, 'io_led', 8, 0),
      label: 'L1',
      params: { pinned: true },
    }; // slotH = 46 + 16 = 62
    // With viewport height = 200, hudTopInset = 20, marginBottom = 64 -> availH = 116:
    // Col 0: labeledBtn (62) + gap(10) + unlabeledSw (46) = 118 > 116 -> wraps unlabeledSw to Col 1!
    const wrapped = computePinnedHudLayout(
      [labeledBtn, unlabeledSw, labeledLed],
      { width: 800, height: 200 },
      true,
      20,
    );
    expect(wrapped.hudScale).toBe(1);
    expect(wrapped.cards).toHaveLength(3);
    expect(wrapped.cards[0]?.hasLabel).toBe(true);
    expect((wrapped.cards[0]?.slotRect.maxY ?? 0) - (wrapped.cards[0]?.screenRect.maxY ?? 0)).toBe(
      PINNED_HUD_LAYOUT.labelReservePx,
    );
    expect(wrapped.cards[0]?.screenRect.minY).toBe(20);
    // Col 1 wraps left by cardW(46) + gap(10) = 56px
    expect(wrapped.cards[1]?.screenRect.maxX).toBe(
      (wrapped.cards[0]?.screenRect.minX ?? 0) - PINNED_HUD_LAYOUT.gap,
    );
    expect(wrapped.cards[1]?.screenRect.minY).toBe(20);
    // labeledLed (62) fits below unlabeledSw (46 + 10 + 62 = 118 > 116 -> wraps to Col 2!)
    expect(wrapped.cards[2]?.screenRect.maxX).toBe(
      (wrapped.cards[1]?.screenRect.minX ?? 0) - PINNED_HUD_LAYOUT.gap,
    );

    // Uniform downscale on tiny viewport (clamped >= minHudScale 0.35)
    const dotMatrix: PlacedComponent = {
      ...makeComp(13, 'io_dot_matrix_16', 0, 0),
      params: { pinned: true },
    };
    const tightLayout = computePinnedHudLayout([dotMatrix], { width: 200, height: 220 }, true);
    expect(tightLayout.hudScale).toBeLessThan(1);
    expect(tightLayout.hudScale).toBeGreaterThanOrEqual(PINNED_HUD_LAYOUT.minHudScale);
    const tinyLayout = computePinnedHudLayout([dotMatrix], { width: 80, height: 100 }, true);
    expect(tinyLayout.hudScale).toBe(PINNED_HUD_LAYOUT.minHudScale);

    // Upright 0° HUD actuator hits regardless of world rotation, and HUD beats underlying world objects
    const viewport = { width: 1200, height: 800 };
    const camera = { panX: 0, panY: 0, zoom: 1.0 };
    for (const rot of [0, 90, 180, 270] as const) {
      const btn: PlacedComponent = {
        ...makeComp(20, 'io_button', 2, 2, rot),
        params: { pinned: true },
      };
      const sw: PlacedComponent = {
        ...makeComp(21, 'io_switch', 6, 2, rot),
        params: { pinned: true },
      };
      const in8: PlacedComponent = {
        ...makeComp(22, 'io_input_8', 10, 2, rot),
        params: { pinned: true },
      };
      // Place a world gate directly behind the top-right HUD card area
      const bgGate = makeComp(23, 'gate_and', 45, 0);
      const doc: SchematicDocument = {
        components: [btn, sw, in8, bgGate],
        wires: [],
      };

      const layout = computePinnedHudLayout(doc.components, viewport, true);
      const btnCard = layout.cards[0];
      const swCard = layout.cards[1];
      const in8Card = layout.cards[2];
      expect(btnCard && swCard && in8Card).toBeDefined();
      if (!btnCard || !swCard || !in8Card) continue;

      const btnHit = hitTestPinnedHudPoint(btnCard.cardCenterX, btnCard.cardCenterY, doc, viewport);
      expect(btnHit?.kind).toBe('inner-actuator');
      if (btnHit?.kind === 'inner-actuator') {
        expect(btnHit.actuatorId).toBe('button');
        expect(pointInActuatorZone(btnCard.cardCenterX, btnCard.cardCenterY, btnHit.actuator)).toBe(
          true,
        );
      }

      const swHit = hitTestPinnedHudPoint(
        swCard.cardCenterX + 10,
        swCard.cardCenterY,
        doc,
        viewport,
      );
      expect(swHit?.kind).toBe('inner-actuator');
      if (swHit?.kind === 'inner-actuator') {
        expect(swHit.actuatorId).toBe('switch');
      }

      // Upright inc (-65px) and dec (+65px) zones on io_input_8 HUD card
      const incHit = hitTestPinnedHudPoint(
        in8Card.cardCenterX,
        in8Card.cardCenterY - 65,
        doc,
        viewport,
      );
      expect(incHit).toMatchObject({
        kind: 'inner-actuator',
        actuatorId: 'input8-inc',
      });
      const decHit = hitTestPinnedHudPoint(
        in8Card.cardCenterX,
        in8Card.cardCenterY + 65,
        doc,
        viewport,
      );
      expect(decHit).toMatchObject({
        kind: 'inner-actuator',
        actuatorId: 'input8-dec',
      });

      // Clicking HUD card outer frame returns 'hud-component'
      const frameHit = hitTestPinnedHudPoint(
        in8Card.screenRect.minX + 2,
        in8Card.screenRect.minY + 2,
        doc,
        viewport,
      );
      expect(frameHit).toMatchObject({ kind: 'hud-component', component: in8 });

      // hitTestCanvasPoint with { hud } checks HUD before world objects behind it
      const canvasHudHit = hitTestCanvasPoint(
        btnCard.cardCenterX,
        btnCard.cardCenterY,
        doc,
        1.0,
        undefined,
        { hud: { camera, viewport, pinnedEnabled: true } },
      );
      expect(canvasHudHit).toMatchObject({
        kind: 'inner-actuator',
        component: btn,
        actuatorId: 'button',
      });

      // When pinnedEnabled === false, HUD is disabled and world gate behind it is hit instead
      expect(
        hitTestPinnedHudPoint(btnCard.cardCenterX, btnCard.cardCenterY, doc, viewport, false),
      ).toBeNull();
      const bgBounds = getComponentWorldBounds(bgGate);
      const bgCx = (bgBounds.minX + bgBounds.maxX) / 2;
      const bgCy = (bgBounds.minY + bgBounds.maxY) / 2;
      const worldHit = hitTestCanvasPoint(bgCx, bgCy, doc, 1.0, undefined, {
        hud: { camera, viewport, pinnedEnabled: false },
      });
      expect(worldHit).toMatchObject({ kind: 'component', component: bgGate });
    }

    // World pins on pinned components remain normally clickable in world space
    const colorLedPin: PlacedComponent = {
      ...makeComp(30, 'io_color_led', 10, 10),
      params: { pinned: true },
    };
    const b0 = getComponentPinWorldPositions(colorLedPin)[0];
    expect(b0).toBeDefined();
    if (b0 !== undefined) {
      expect(
        hitTestCanvasPoint(
          b0.x * UNIT_PX,
          b0.y * UNIT_PX,
          { components: [colorLedPin], wires: [] },
          0.5,
        )?.kind,
      ).toBe('pin');
    }
  });

  it('computes bounds, header rects, inline body hit rects, Priority 3/6 hit-testing, below-card label anchor, and hollow marquee for anno_note & anno_inline_note', () => {
    // Barrel exports check
    expect(rendererBarrel.getInlineNoteBodyHitRect).toBe(getInlineNoteBodyHitRect);
    expect(rendererBarrel.getAnnotationBoxHeaderRect).toBe(getAnnotationBoxHeaderRect);
    expect(rendererBarrel.getAnnotationResizeHandles).toBe(getAnnotationResizeHandles);

    // 1. anno_note fixed 2x2 (48x48px) upright bounds & below-card label anchor
    const noteCard: PlacedComponent = {
      id: asComponentId(301),
      typeId: 'anno_note',
      x: asGridX(4),
      y: asGridY(4),
      rotation: 90, // even malformed non-zero rotation keeps 2x2 upright bounds
      label: 'Design Note',
      params: { text: 'Setup notes' },
    };
    expect(getComponentWorldBounds(noteCard)).toEqual({
      minX: 4 * UNIT_PX,
      minY: 4 * UNIT_PX,
      maxX: 6 * UNIT_PX,
      maxY: 6 * UNIT_PX,
    });
    expect(getAnnotationBoxHeaderRect(noteCard)).toBeNull();
    expect(getInlineNoteBodyHitRect(noteCard)).toBeNull();
    expect(getAnnotationResizeHandles(noteCard)).toEqual([]);

    const noteAnchor = getComponentLabelAnchor(noteCard, false);
    expect(noteAnchor).toEqual({
      x: 5 * UNIT_PX,
      y: 6 * UNIT_PX + RENDERER_TYPOGRAPHY.labelMarginDefaultPx,
      anchorX: 0.5,
      anchorY: 0.0,
      rotation: 0,
    });

    // 2. anno_inline_note default 10x6 grid size, clamping [2..100], and overrideGridPos
    const defaultInlineNote: PlacedComponent = {
      id: asComponentId(302),
      typeId: 'anno_inline_note',
      x: asGridX(10),
      y: asGridY(2),
      rotation: 0,
      label: 'Opcode Reference',
      params: { text: '000 ADD : A + B\n001 SUB : A - B' },
    };
    expect(getAnnotationBoxGridSize(defaultInlineNote)).toEqual({
      width: 10,
      height: 6,
    });
    expect(getComponentWorldBounds(defaultInlineNote)).toEqual({
      minX: 10 * UNIT_PX,
      minY: 2 * UNIT_PX,
      maxX: 20 * UNIT_PX,
      maxY: 8 * UNIT_PX,
    });
    expect(
      getAnnotationBoxGridSize({
        ...defaultInlineNote,
        params: { width: Number.NaN, height: 200 },
      }),
    ).toEqual({ width: 10, height: 100 });
    expect(
      getAnnotationBoxGridSize({
        ...defaultInlineNote,
        params: { width: 1, height: 0 },
      }),
    ).toEqual({ width: 2, height: 2 });

    // Header rect present when labeled, null when empty
    const headerRect = getAnnotationBoxHeaderRect(defaultInlineNote);
    expect(headerRect).not.toBeNull();
    expect(getAnnotationBoxHeaderRect({ ...defaultInlineNote, label: '   ' })).toBeNull();

    // 3. getInlineNoteBodyHitRect variants: populated, headerless, empty prompt, lg scaling, clamped, overrideGridPos
    const populatedRect = getInlineNoteBodyHitRect(defaultInlineNote);
    expect(populatedRect).not.toBeNull();
    if (populatedRect !== null) {
      expect(populatedRect.minX).toBe(10 * UNIT_PX + 8);
      expect(populatedRect.minY).toBe(2 * UNIT_PX + 30);
      // Two 12px lines at 1.4x (lineHeight=17) => 34px tall, leaving lower interior hollow
      expect(populatedRect.maxY).toBe(2 * UNIT_PX + 30 + 34);
      expect(populatedRect.maxY).toBeLessThan(8 * UNIT_PX - 8);
    }

    const headerlessRect = getInlineNoteBodyHitRect({
      ...defaultInlineNote,
      label: '',
    });
    expect(headerlessRect?.minY).toBe(2 * UNIT_PX + 8);

    const emptyInlineNote: PlacedComponent = {
      ...defaultInlineNote,
      params: { width: 10, height: 6, fontSize: 'sm', text: '   ' },
    };
    const emptyPromptRect = getInlineNoteBodyHitRect(emptyInlineNote);
    expect(emptyPromptRect).not.toBeNull();
    if (emptyPromptRect !== null) {
      expect(emptyPromptRect.minX).toBe(10 * UNIT_PX + 8);
      expect(emptyPromptRect.minY).toBe(2 * UNIT_PX + 30);
      expect(emptyPromptRect.maxY).toBe(2 * UNIT_PX + 30 + 17);
    }

    const lgTallRect = getInlineNoteBodyHitRect({
      ...defaultInlineNote,
      params: {
        width: 4,
        height: 4,
        fontSize: 'lg',
        text: 'Line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6',
      },
    });
    expect(lgTallRect?.maxY).toBe(6 * UNIT_PX - 8); // clamped to bodyMaxY

    const shiftedRect = getInlineNoteBodyHitRect(defaultInlineNote, {
      x: 20,
      y: 10,
    });
    expect(shiftedRect?.minX).toBe(20 * UNIT_PX + 8);
    expect(shiftedRect?.minY).toBe(10 * UNIT_PX + 30);

    // 4. Priority 0 resize handles for anno_inline_note (4 handles when single-selected & editable)
    const inlineHandles = getAnnotationResizeHandles(defaultInlineNote);
    expect(inlineHandles).toHaveLength(4);
    const seHandle = inlineHandles.find((h) => h.corner === 'se');
    expect(seHandle).toBeDefined();
    if (seHandle !== undefined) {
      expect(
        hitTestCanvasPoint(
          seHandle.x,
          seHandle.y,
          { components: [defaultInlineNote], wires: [] },
          1.0,
          undefined,
          {
            selectedComponentIds: [defaultInlineNote.id],
            readOnly: false,
          },
        ),
      ).toMatchObject({
        kind: 'resize-handle',
        component: defaultInlineNote,
        corner: 'se',
      });

      expect(
        hitTestCanvasPoint(
          seHandle.x,
          seHandle.y,
          { components: [defaultInlineNote], wires: [] },
          1.0,
          undefined,
          {
            selectedComponentIds: [defaultInlineNote.id],
            readOnly: true,
          },
        )?.kind,
      ).not.toBe('resize-handle');
    }

    // 5. Priority 3 anno_note wins over wire (4), anno_label (5), and anno_inline_note (6), while pin (2) beats anno_note
    const inlineFrame: PlacedComponent = {
      id: asComponentId(303),
      typeId: 'anno_inline_note',
      x: asGridX(1),
      y: asGridY(1),
      rotation: 0,
      label: 'Region',
      params: { width: 14, height: 10, text: 'Header note line\nSecond line' },
    }; // [24..360, 24..264]
    const wireBehindNote = makeWire('w_behind', 3, 5, 8, 5); // y=120 passes straight through noteCard at (4,4) [96..144, 96..144]
    const flLabel: PlacedComponent = {
      id: asComponentId(304),
      typeId: 'anno_label',
      x: asGridX(4),
      y: asGridY(4),
      rotation: 0,
      label: 'Overlapped Label',
      params: { fontSize: 'md' },
    };
    const enclosedGate = makeComp(305, 'gate_not', 10, 3); // [240..288, 72..120], input pin at (240, 96)
    const doc: SchematicDocument = {
      components: [inlineFrame, flLabel, noteCard, enclosedGate],
      wires: [wireBehindNote],
    };

    // Priority 3: anno_note card beats wire & anno_label & anno_inline_note
    expect(hitTestCanvasPoint(120, 120, doc, 1.0)).toMatchObject({
      kind: 'component',
      component: noteCard,
    });
    // Priority 2: pin beats anno_note/parts
    expect(hitTestCanvasPoint(240, 96, doc, 1.0)?.kind).toBe('pin');

    // Priority 6: anno_inline_note hits header, body text rect, and border, while missing unoccupied interior
    const frameHeader = getAnnotationBoxHeaderRect(inlineFrame);
    expect(frameHeader).not.toBeNull();
    if (frameHeader !== null) {
      expect(
        hitTestCanvasPoint(
          (frameHeader.minX + frameHeader.maxX) / 2,
          (frameHeader.minY + frameHeader.maxY) / 2,
          doc,
          1.0,
        ),
      ).toMatchObject({ kind: 'component', component: inlineFrame });
    }
    const frameBodyRect = getInlineNoteBodyHitRect(inlineFrame);
    expect(frameBodyRect).not.toBeNull();
    if (frameBodyRect !== null) {
      expect(
        hitTestCanvasPoint(frameBodyRect.minX + 4, frameBodyRect.minY + 4, doc, 1.0),
      ).toMatchObject({ kind: 'component', component: inlineFrame });
    }
    // Right border hits anno_inline_note
    expect(hitTestCanvasPoint(360, 150, doc, 1.0)).toMatchObject({
      kind: 'component',
      component: inlineFrame,
    });
    // Unoccupied lower interior misses completely
    expect(hitTestCanvasPoint(300, 220, doc, 1.0)).toBeNull();

    // Enclosed gate inside anno_inline_note text area beats Priority 6 anno_inline_note
    const inlineWithGateUnderText: PlacedComponent = {
      ...inlineFrame,
      params: {
        width: 14,
        height: 10,
        text: 'Long text line covering (10,3) gate position',
      },
    };
    const gateUnderText = makeComp(306, 'gate_not', 3, 2); // [72..120, 48..96], overlaps bodyTop=54
    expect(
      hitTestCanvasPoint(
        96,
        72,
        { components: [inlineWithGateUnderText, gateUnderText], wires: [] },
        1.0,
      ),
    ).toMatchObject({ kind: 'component', component: gateUnderText });

    // 6. marqueeSelect: hollow interior for anno_inline_note (even across body text!), solid for anno_note
    const marqueeAcrossBody = marqueeSelect(
      { minX: 30, minY: 56, maxX: 310, maxY: 220 },
      { components: [inlineFrame, enclosedGate, noteCard], wires: [] },
    );
    expect(marqueeAcrossBody.componentIds).toEqual([enclosedGate.id, noteCard.id]);
    expect(marqueeAcrossBody.componentIds).not.toContain(inlineFrame.id);
  });

  it('hits io_ascii_input ascii-capture keycap zone across rotations and in Pinned HUD while leaving border/pins unobstructed', () => {
    const rotations: readonly RotationDeg[] = [0, 90, 180, 270];
    for (const rot of rotations) {
      const asciiKey = makeComp(401, 'io_ascii_input', 4, 4, rot);
      const doc: SchematicDocument = { components: [asciiKey], wires: [] };

      const zones = getInnerActuatorZones(asciiKey);
      expect(zones).toHaveLength(1);
      const z = zones[0];
      expect(z?.id).toBe('ascii-capture');
      if (z !== undefined) {
        const cx = (z.zone.bounds.minX + z.zone.bounds.maxX) / 2;
        const cy = (z.zone.bounds.minY + z.zone.bounds.maxY) / 2;
        const hit = hitTestCanvasPoint(cx, cy, doc, 1.0);
        expect(hit).toMatchObject({
          kind: 'inner-actuator',
          component: asciiKey,
          actuatorId: 'ascii-capture',
        });
      }

      // Outer border at top-left (inside 5x9u body but outside keycap (14,42)..(90,148)) hits component body
      const bounds = getComponentWorldBounds(asciiKey);
      const borderHit = hitTestCanvasPoint(bounds.minX + 6, bounds.minY + 12, doc, 1.0);
      expect(borderHit).toMatchObject({
        kind: 'component',
        component: asciiKey,
      });
    }

    // Pinned HUD card hit-test returns ascii-capture inside keycap well and hud-component on outer border
    const pinnedAscii: PlacedComponent = {
      ...makeComp(402, 'io_ascii_input', 100, 100),
      params: { pinned: true },
    };
    const layout = computePinnedHudLayout([pinnedAscii], { width: 1200, height: 800 }, true, 48);
    expect(layout.cards).toHaveLength(1);
    const card = layout.cards[0];
    expect(card).toBeDefined();
    if (card !== undefined) {
      const hudDoc: SchematicDocument = {
        components: [pinnedAscii],
        wires: [],
      };
      const keyHit = hitTestPinnedHudPoint(
        card.cardCenterX,
        card.cardCenterY - 12,
        hudDoc,
        { width: 1200, height: 800 },
        true,
        undefined,
        48,
      );
      expect(keyHit).toMatchObject({
        kind: 'inner-actuator',
        component: pinnedAscii,
        actuatorId: 'ascii-capture',
      });

      const borderHudHit = hitTestPinnedHudPoint(
        card.cardCenterX,
        card.cardCenterY + 62,
        hudDoc,
        { width: 1200, height: 800 },
        true,
        undefined,
        48,
      );
      expect(borderHudHit).toMatchObject({
        kind: 'hud-component',
        component: pinnedAscii,
      });
    }
  });
});
