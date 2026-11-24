import {
  type CustomIcRegistry,
  type GridX,
  type GridY,
  type SchematicDocument,
  asGridX,
  asGridY,
  getComponentDescriptor,
} from '../core';
import { RENDERER_ALPHAS, RENDERER_STROKES, UNIT_PX } from './theme';

export const MIN_CAMERA_ZOOM = 0.25 as const;
export const MAX_CAMERA_ZOOM = 4.0 as const;
export const DEFAULT_CAMERA_ZOOM = 1.0 as const;

export const FIT_MIN_ZOOM = 0.25 as const;
export const FIT_MAX_ZOOM = 1.5 as const;
export const FIT_COMPONENT_MARGIN_PX = 16 as const;

export interface CameraState {
  readonly panX: number;
  readonly panY: number;
  readonly zoom: number;
}

export interface WorldPoint {
  readonly x: number;
  readonly y: number;
}

export interface WorldRect {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

export interface FitPadding {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export const FIT_PADDING: FitPadding = {
  top: 68,
  right: 48,
  bottom: 68,
  left: 48,
};

export const EMPTY_FIT_CAMERA: CameraState = {
  panX: 48,
  panY: 72,
  zoom: DEFAULT_CAMERA_ZOOM,
};

export type CameraLodTier = 1 | 2 | 3 | 4;

export interface CameraLodState {
  readonly tier: CameraLodTier;
  readonly showMinorGridDots: boolean;
  readonly minorGridAlpha: number;
  readonly showMajorGridLines: boolean;
  readonly showMicroLabels: boolean;
  readonly showPinDots: boolean;
  readonly showPrimaryLabels: boolean;
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) {
    return DEFAULT_CAMERA_ZOOM;
  }
  return Math.min(MAX_CAMERA_ZOOM, Math.max(MIN_CAMERA_ZOOM, zoom));
}

export function zoomToPercent(zoom: number): number {
  return Math.min(400, Math.max(25, Math.round(clampZoom(zoom) * 100)));
}

export function percentToZoom(zoomPercent: number): number {
  if (!Number.isFinite(zoomPercent)) {
    return DEFAULT_CAMERA_ZOOM;
  }
  return clampZoom(zoomPercent / 100);
}

export function worldToScreen(worldX: number, worldY: number, camera: CameraState): WorldPoint {
  return {
    x: worldX * camera.zoom + camera.panX,
    y: worldY * camera.zoom + camera.panY,
  };
}

export function screenToWorld(screenX: number, screenY: number, camera: CameraState): WorldPoint {
  return {
    x: (screenX - camera.panX) / camera.zoom,
    y: (screenY - camera.panY) / camera.zoom,
  };
}

export function screenToGrid(
  screenX: number,
  screenY: number,
  camera: CameraState,
): { readonly x: GridX; readonly y: GridY } {
  const world = screenToWorld(screenX, screenY, camera);
  return {
    x: asGridX(Math.round(world.x / UNIT_PX)),
    y: asGridY(Math.round(world.y / UNIT_PX)),
  };
}

export function screenToContinuousGrid(
  screenX: number,
  screenY: number,
  camera: CameraState,
): WorldPoint {
  const world = screenToWorld(screenX, screenY, camera);
  return {
    x: world.x / UNIT_PX,
    y: world.y / UNIT_PX,
  };
}

export function zoomAtPoint(
  camera: CameraState,
  nextZoom: number,
  anchorScreenX: number,
  anchorScreenY: number,
): CameraState {
  const clamped = clampZoom(nextZoom);
  if (clamped === camera.zoom) {
    return camera;
  }
  const worldX = (anchorScreenX - camera.panX) / camera.zoom;
  const worldY = (anchorScreenY - camera.panY) / camera.zoom;
  return {
    panX: anchorScreenX - worldX * clamped,
    panY: anchorScreenY - worldY * clamped,
    zoom: clamped,
  };
}

export function computeWheelNextZoomPercent(currentZoomPercent: number, deltaY: number): number {
  const current = Math.min(400, Math.max(25, Math.round(currentZoomPercent)));
  if (!Number.isFinite(deltaY) || deltaY === 0) {
    return current;
  }
  const clampedDelta = Math.max(-240, Math.min(240, deltaY));
  let nextPct = Math.round(current * Math.exp(-clampedDelta * 0.0015));
  if (nextPct === current) {
    nextPct += deltaY < 0 ? 1 : -1;
  }
  return Math.min(400, Math.max(25, nextPct));
}

export function computeFitCamera(
  schematic: SchematicDocument,
  viewport: ViewportSize,
  customIcs?: CustomIcRegistry,
  padding: FitPadding = FIT_PADDING,
): CameraState {
  if (schematic.components.length === 0 && schematic.wires.length === 0) {
    return EMPTY_FIT_CAMERA;
  }
  if (viewport.width <= 0 || viewport.height <= 0) {
    return EMPTY_FIT_CAMERA;
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const comp of schematic.components) {
    const desc = getComponentDescriptor(comp.typeId, customIcs);
    const baseW = desc?.gridWidth ?? 2;
    const baseH = desc?.gridHeight ?? 2;
    const isRotatedQuarter = comp.rotation === 90 || comp.rotation === 270;
    const rotW = isRotatedQuarter ? baseH : baseW;
    const rotH = isRotatedQuarter ? baseW : baseH;

    const cMinX = comp.x * UNIT_PX - FIT_COMPONENT_MARGIN_PX;
    const cMinY = comp.y * UNIT_PX - FIT_COMPONENT_MARGIN_PX;
    const cMaxX = (comp.x + rotW) * UNIT_PX + FIT_COMPONENT_MARGIN_PX;
    const cMaxY = (comp.y + rotH) * UNIT_PX + FIT_COMPONENT_MARGIN_PX;

    if (cMinX < minX) minX = cMinX;
    if (cMinY < minY) minY = cMinY;
    if (cMaxX > maxX) maxX = cMaxX;
    if (cMaxY > maxY) maxY = cMaxY;
  }

  for (const wire of schematic.wires) {
    const wx1 = wire.x1 * UNIT_PX;
    const wy1 = wire.y1 * UNIT_PX;
    const wx2 = wire.x2 * UNIT_PX;
    const wy2 = wire.y2 * UNIT_PX;

    const wMinX = Math.min(wx1, wx2);
    const wMinY = Math.min(wy1, wy2);
    const wMaxX = Math.max(wx1, wx2);
    const wMaxY = Math.max(wy1, wy2);

    if (wMinX < minX) minX = wMinX;
    if (wMinY < minY) minY = wMinY;
    if (wMaxX > maxX) maxX = wMaxX;
    if (wMaxY > maxY) maxY = wMaxY;
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    return EMPTY_FIT_CAMERA;
  }

  const contentW = Math.max(UNIT_PX, maxX - minX);
  const contentH = Math.max(UNIT_PX, maxY - minY);
  const availW = Math.max(1, viewport.width - padding.left - padding.right);
  const availH = Math.max(1, viewport.height - padding.top - padding.bottom);

  const rawZoom = Math.min(availW / contentW, availH / contentH);
  const zoom = Math.min(FIT_MAX_ZOOM, Math.max(FIT_MIN_ZOOM, rawZoom));

  const paddedCenterX = padding.left + availW / 2;
  const paddedCenterY = padding.top + availH / 2;
  const contentCenterX = (minX + maxX) / 2;
  const contentCenterY = (minY + maxY) / 2;

  return {
    panX: paddedCenterX - contentCenterX * zoom,
    panY: paddedCenterY - contentCenterY * zoom,
    zoom,
  };
}

export function getViewportWorldBounds(
  camera: CameraState,
  viewport: ViewportSize,
  marginWorldPx = 0,
): WorldRect {
  const x0 = (0 - camera.panX) / camera.zoom - marginWorldPx;
  const y0 = (0 - camera.panY) / camera.zoom - marginWorldPx;
  const x1 = (viewport.width - camera.panX) / camera.zoom + marginWorldPx;
  const y1 = (viewport.height - camera.panY) / camera.zoom + marginWorldPx;

  return {
    minX: Math.min(x0, x1),
    minY: Math.min(y0, y1),
    maxX: Math.max(x0, x1),
    maxY: Math.max(y0, y1),
  };
}

export function rectsIntersect(a: WorldRect, b: WorldRect): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

export function getCameraLod(zoom: number): CameraLodState {
  const z = clampZoom(zoom);
  const tier: CameraLodTier = z >= 0.75 ? 1 : z > 0.5 ? 2 : z >= 0.35 ? 3 : 4;
  return {
    tier,
    showMinorGridDots: z > 0.5,
    minorGridAlpha:
      z >= 0.75 ? RENDERER_ALPHAS.gridMinorFull : z > 0.5 ? RENDERER_ALPHAS.gridMinorMid : 0,
    showMajorGridLines: true,
    showMicroLabels: z >= 0.5,
    showPinDots: z >= 0.45,
    showPrimaryLabels: z >= 0.35,
  };
}

export function getClampedWireWorldWidth(baseWorldWidthPx: number, zoom: number): number {
  const z = clampZoom(zoom);
  return Math.max(baseWorldWidthPx, RENDERER_STROKES.wireMinScreenWidthPx / z);
}

export function getClampedHandleWorldSize(baseWorldSizePx: number, zoom: number): number {
  const z = clampZoom(zoom);
  return Math.max(baseWorldSizePx, RENDERER_STROKES.selectionHandleMinScreenPx / z);
}
