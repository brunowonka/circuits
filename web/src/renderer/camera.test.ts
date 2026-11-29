import { describe, expect, it } from 'vitest';
import {
  type PlacedComponent,
  type SchematicDocument,
  type WireSegment,
  asComponentId,
  asGridX,
  asGridY,
  asWireId,
  createEmptySchematic,
} from '../core';
import {
  type CameraState,
  EMPTY_FIT_CAMERA,
  FIT_MIN_ZOOM,
  MAX_CAMERA_ZOOM,
  MAX_CAMERA_ZOOM_PERCENT,
  MIN_CAMERA_ZOOM,
  MIN_CAMERA_ZOOM_PERCENT,
  clampZoom,
  computeFitCamera,
  computeWheelNextZoomPercent,
  getCameraLod,
  getClampedHandleWorldSize,
  getClampedWireWorldWidth,
  getViewportWorldBounds,
  percentToZoom,
  rectsIntersect,
  screenToContinuousGrid,
  screenToGrid,
  screenToWorld,
  worldToScreen,
  zoomAtPoint,
  zoomToPercent,
} from './camera';
import { UNIT_PX } from './theme';

function makeComponent(
  id: number,
  typeId: PlacedComponent['typeId'],
  x: number,
  y: number,
  rotation: PlacedComponent['rotation'] = 0,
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

describe('camera.ts', () => {
  it('round-trips worldToScreen and screenToWorld across arbitrary pans and zooms', () => {
    const cams: CameraState[] = [
      { panX: 0, panY: 0, zoom: 1 },
      { panX: 48.5, panY: -120.25, zoom: 0.25 },
      { panX: -312, panY: 845.75, zoom: 3.75 },
    ];
    for (const cam of cams) {
      const sx = 412.5;
      const sy = 289.75;
      const world = screenToWorld(sx, sy, cam);
      const back = worldToScreen(world.x, world.y, cam);
      expect(back.x).toBeCloseTo(sx, 9);
      expect(back.y).toBeCloseTo(sy, 9);
    }
  });

  it('snaps screenToGrid to integer coordinates and normalizes -0 to 0', () => {
    const cam: CameraState = { panX: 0, panY: 0, zoom: 1 };
    const negZero = screenToGrid(-0.1, -0.2, cam);
    expect(Object.is(negZero.x, 0)).toBe(true);
    expect(Object.is(negZero.y, 0)).toBe(true);

    const grid = screenToGrid(UNIT_PX * 3 + 11, UNIT_PX * 2 - 11, cam);
    expect(grid.x).toBe(3);
    expect(grid.y).toBe(2);

    const continuous = screenToContinuousGrid(UNIT_PX * 1.5, UNIT_PX * 2.25, cam);
    expect(continuous.x).toBeCloseTo(1.5, 9);
    expect(continuous.y).toBeCloseTo(2.25, 9);
  });

  it('clamps zoom to [0.01, 4.0] and handles non-finite inputs', () => {
    expect(MIN_CAMERA_ZOOM).toBe(0.01);
    expect(FIT_MIN_ZOOM).toBe(0.01);
    expect(MIN_CAMERA_ZOOM_PERCENT).toBe(1);
    expect(MAX_CAMERA_ZOOM_PERCENT).toBe(400);

    expect(clampZoom(0.005)).toBe(MIN_CAMERA_ZOOM);
    expect(clampZoom(-1)).toBe(MIN_CAMERA_ZOOM);
    expect(clampZoom(0.05)).toBe(0.05);
    expect(clampZoom(10)).toBe(MAX_CAMERA_ZOOM);
    expect(clampZoom(Number.NaN)).toBe(1.0);
    expect(clampZoom(Number.POSITIVE_INFINITY)).toBe(1.0);
    expect(clampZoom(1.75)).toBe(1.75);

    expect(zoomToPercent(0.001)).toBe(1);
    expect(zoomToPercent(0.01)).toBe(1);
    expect(zoomToPercent(4.0)).toBe(400);
    expect(percentToZoom(1)).toBe(0.01);
    expect(percentToZoom(0)).toBe(0.01);
    expect(percentToZoom(400)).toBe(4.0);
  });

  it('keeps anchor world coordinate stationary under zoomAtPoint', () => {
    const initial: CameraState = { panX: 120, panY: -45, zoom: 1.0 };
    const anchorX = 513;
    const anchorY = 319;
    const beforeWorld = screenToWorld(anchorX, anchorY, initial);

    const zoomedIn = zoomAtPoint(initial, 2.75, anchorX, anchorY);
    const afterInWorld = screenToWorld(anchorX, anchorY, zoomedIn);
    expect(afterInWorld.x).toBeCloseTo(beforeWorld.x, 9);
    expect(afterInWorld.y).toBeCloseTo(beforeWorld.y, 9);

    const zoomedOut = zoomAtPoint(zoomedIn, 0.35, anchorX, anchorY);
    const afterOutWorld = screenToWorld(anchorX, anchorY, zoomedOut);
    expect(afterOutWorld.x).toBeCloseTo(beforeWorld.x, 9);
    expect(afterOutWorld.y).toBeCloseTo(beforeWorld.y, 9);
  });

  it('guarantees >= 1% wheel zoom delta on tiny non-zero deltaY and clamps [1, 400]', () => {
    expect(computeWheelNextZoomPercent(100, 0)).toBe(100);
    expect(computeWheelNextZoomPercent(100, -1)).toBe(101);
    expect(computeWheelNextZoomPercent(100, 1)).toBe(99);
    expect(computeWheelNextZoomPercent(25, 120)).toBe(21);
    expect(computeWheelNextZoomPercent(2, 120)).toBe(1);
    expect(computeWheelNextZoomPercent(1, -1)).toBe(2);
    expect(computeWheelNextZoomPercent(400, -120)).toBe(400);
    expect(computeWheelNextZoomPercent(1, 120)).toBe(1);
    expect(computeWheelNextZoomPercent(0, 120)).toBe(1);
  });

  it('computes empty fit fallback and bounded non-empty fit framing with HUD padding', () => {
    const empty = computeFitCamera(createEmptySchematic(), { width: 1000, height: 700 });
    expect(empty).toEqual(EMPTY_FIT_CAMERA);

    const doc: SchematicDocument = {
      components: [makeComponent(1, 'gate_and', 2, 2), makeComponent(2, 'io_led', 10, 4)],
      wires: [makeWire('w1', 5, 3, 10, 5)],
    };
    const fit = computeFitCamera(doc, { width: 1000, height: 700 });
    expect(fit.zoom).toBeGreaterThanOrEqual(MIN_CAMERA_ZOOM);
    expect(fit.zoom).toBeLessThanOrEqual(1.5);

    // Large circuit fits below 0.25 down to FIT_MIN_ZOOM = 0.01
    const largeDoc: SchematicDocument = {
      components: [makeComponent(1, 'io_switch', 0, 0), makeComponent(2, 'io_led', 400, 200)],
      wires: [],
    };
    const largeFit = computeFitCamera(largeDoc, { width: 800, height: 600 });
    expect(largeFit.zoom).toBeLessThan(0.25);
    expect(largeFit.zoom).toBeGreaterThan(FIT_MIN_ZOOM);

    const hugeDoc: SchematicDocument = {
      components: [makeComponent(1, 'io_switch', 0, 0), makeComponent(2, 'io_led', 4500, 3000)],
      wires: [],
    };
    const hugeFit = computeFitCamera(hugeDoc, { width: 800, height: 600 });
    expect(hugeFit.zoom).toBe(FIT_MIN_ZOOM);

    // Every component box with +16px margin fits inside HUD-padded viewport
    const minScreen = worldToScreen(2 * UNIT_PX - 16, 2 * UNIT_PX - 16, fit);
    const maxScreen = worldToScreen(12 * UNIT_PX + 16, 6 * UNIT_PX + 16, fit);
    expect(minScreen.x).toBeGreaterThanOrEqual(48 - 1e-6);
    expect(minScreen.y).toBeGreaterThanOrEqual(68 - 1e-6);
    expect(maxScreen.x).toBeLessThanOrEqual(1000 - 48 + 1e-6);
    expect(maxScreen.y).toBeLessThanOrEqual(700 - 68 + 1e-6);

    // Single horizontal wire (height = 0) does not produce NaN/Infinity
    const wireOnly: SchematicDocument = {
      components: [],
      wires: [makeWire('w_flat', 0, 5, 8, 5)],
    };
    const wireFit = computeFitCamera(wireOnly, { width: 800, height: 600 });
    expect(Number.isFinite(wireFit.zoom)).toBe(true);
    expect(Number.isFinite(wireFit.panX)).toBe(true);
    expect(Number.isFinite(wireFit.panY)).toBe(true);
    expect(wireFit.zoom).toBeLessThanOrEqual(1.5);
  });

  it('computes viewport world bounds and AABB intersection including touching edges', () => {
    const bounds = getViewportWorldBounds(
      { panX: 48, panY: 72, zoom: 2 },
      { width: 800, height: 600 },
      10,
    );
    expect(bounds.minX).toBeCloseTo(-24 - 10, 9);
    expect(bounds.minY).toBeCloseTo(-36 - 10, 9);
    expect(bounds.maxX).toBeCloseTo((800 - 48) / 2 + 10, 9);
    expect(bounds.maxY).toBeCloseTo((600 - 72) / 2 + 10, 9);

    expect(
      rectsIntersect(
        { minX: 0, minY: 0, maxX: 10, maxY: 10 },
        { minX: 10, minY: 5, maxX: 20, maxY: 15 },
      ),
    ).toBe(true);
    expect(
      rectsIntersect(
        { minX: 0, minY: 0, maxX: 10, maxY: 10 },
        { minX: 10.1, minY: 5, maxX: 20, maxY: 15 },
      ),
    ).toBe(false);
  });

  it('classifies all 4 LOD tiers at exact boundary thresholds and clamps wire/handle world sizes', () => {
    expect(getCameraLod(0.75)).toMatchObject({
      tier: 1,
      showMinorGridDots: true,
      minorGridAlpha: 0.75,
      showMicroLabels: true,
      showPinDots: true,
      showPrimaryLabels: true,
    });
    expect(getCameraLod(0.749)).toMatchObject({
      tier: 2,
      showMinorGridDots: true,
      minorGridAlpha: 0.35,
      showMicroLabels: true,
      showPinDots: true,
      showPrimaryLabels: true,
    });
    expect(getCameraLod(0.501)).toMatchObject({
      tier: 2,
      showMinorGridDots: true,
      minorGridAlpha: 0.35,
    });
    expect(getCameraLod(0.5)).toMatchObject({
      tier: 3,
      showMinorGridDots: false,
      minorGridAlpha: 0,
      showMicroLabels: true,
      showPinDots: true,
      showPrimaryLabels: true,
    });
    expect(getCameraLod(0.45)).toMatchObject({
      tier: 3,
      showPinDots: true,
    });
    expect(getCameraLod(0.44)).toMatchObject({
      tier: 3,
      showPinDots: false,
      showMicroLabels: false,
      showPrimaryLabels: true,
    });
    expect(getCameraLod(0.35)).toMatchObject({
      tier: 3,
      showPrimaryLabels: true,
    });
    expect(getCameraLod(0.34)).toMatchObject({
      tier: 4,
      showMinorGridDots: false,
      showMicroLabels: false,
      showPinDots: false,
      showPrimaryLabels: false,
    });

    expect(getCameraLod(0.01)).toMatchObject({
      tier: 4,
      showMinorGridDots: false,
      minorGridAlpha: 0,
      showMajorGridLines: true,
      showMicroLabels: false,
      showPinDots: false,
      showPrimaryLabels: false,
    });

    expect(getClampedWireWorldWidth(2, 0.25) * 0.25).toBeCloseTo(1.25, 9);
    expect(getClampedWireWorldWidth(2, 0.01) * 0.01).toBeCloseTo(1.25, 9);
    expect(getClampedWireWorldWidth(3, 1.0)).toBe(3);
    expect(getClampedHandleWorldSize(6, 0.25) * 0.25).toBeCloseTo(5, 9);
    expect(getClampedHandleWorldSize(6, 0.01) * 0.01).toBeCloseTo(5, 9);
    expect(getClampedHandleWorldSize(6, 1.0)).toBe(6);
  });

  it('frames dynamic anno_box (20x12) and long-text anno_label bounds in computeFitCamera', () => {
    const bigBox: PlacedComponent = {
      id: asComponentId(1),
      typeId: 'anno_box',
      x: asGridX(2),
      y: asGridY(3),
      rotation: 0,
      label: 'Datapath',
      params: { width: 20, height: 12, lineStyle: 'dashed' },
    };
    const longLabel: PlacedComponent = {
      id: asComponentId(2),
      typeId: 'anno_label',
      x: asGridX(25),
      y: asGridY(4),
      rotation: 0,
      label: 'Very Long Floating Annotation Label Text',
      params: { fontSize: 'lg' },
    };

    const fit = computeFitCamera(
      { components: [bigBox, longLabel], wires: [] },
      { width: 900, height: 600 },
    );
    // Box right edge = (2 + 20) * 24 = 528; longLabel extends well past x=25*24=600
    const boxBottomScreen = worldToScreen(22 * UNIT_PX + 16, 15 * UNIT_PX + 16, fit);
    const labelRightScreen = worldToScreen(25 * UNIT_PX + 400 + 16, 5 * UNIT_PX + 16, fit);
    expect(boxBottomScreen.y).toBeLessThanOrEqual(600 - 68 + 1e-6);
    expect(labelRightScreen.x).toBeLessThanOrEqual(900 - 48 + 1e-6);
  });
});
