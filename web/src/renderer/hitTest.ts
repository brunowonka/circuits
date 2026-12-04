import {
  type ComponentId,
  type CustomIcRegistry,
  type GridPoint,
  type PlacedComponent,
  type ResolvedPinPosition,
  type RotationDeg,
  type SchematicDocument,
  type WireId,
  type WireSegment,
  asGridX,
  asGridY,
  getComponentDescriptor,
  getComponentPinWorldPositions,
  isAnnotationTypeId,
  isResizableAnnotationTypeId,
} from '../core';
import {
  type ActuatorHitZone,
  type ActuatorZoneId,
  type PinnedDisplaySpec,
  type PinnedHudCardLayout,
  type PinnedHudHitResult,
  type PinnedHudLayout,
  type WorldPoint,
  type WorldRect,
  clampAnnotationBoxDim,
  computePinnedHudLayout,
  estimateAnnotationLabelWidthPx,
  getAnnotationBoxGridSize,
  getAnnotationBoxHeaderRect,
  getComponentWorldBounds,
  getEffectiveComponentWorldBounds,
  getInlineNoteBodyHitRect,
  getPinnedDisplaySpec,
  getRotatedFootprint,
  hitTestPinnedHudPoint,
  isPinnedComponentActive,
  pointInActuatorZone,
  worldToPinnedLocal,
} from './bounds';
import {
  type CameraState,
  type ViewportSize,
  clampZoom,
  getClampedHandleWorldSize,
  rectsIntersect,
  worldToScreen,
} from './camera';
import {
  PINNED_HUD_LAYOUT,
  RENDERER_METRICS,
  RENDERER_STROKES,
  RENDERER_TYPOGRAPHY,
  UNIT_PX,
} from './theme';

export {
  type ActuatorHitZone,
  type ActuatorZoneId,
  type PinnedDisplaySpec,
  type PinnedHudCardLayout,
  type PinnedHudHitResult,
  type PinnedHudLayout,
  clampAnnotationBoxDim,
  computePinnedHudLayout,
  estimateAnnotationLabelWidthPx,
  getAnnotationBoxGridSize,
  getAnnotationBoxHeaderRect,
  getComponentWorldBounds,
  getEffectiveComponentWorldBounds,
  getInlineNoteBodyHitRect,
  getPinnedDisplaySpec,
  getRotatedFootprint,
  hitTestPinnedHudPoint,
  isPinnedComponentActive,
  pointInActuatorZone,
  worldToPinnedLocal,
};

export function transformLocalPoint(
  localX: number,
  localY: number,
  baseW: number,
  baseH: number,
  rotation: RotationDeg,
): WorldPoint {
  switch (rotation) {
    case 0:
      return { x: localX, y: localY };
    case 90:
      return { x: baseH - localY, y: localX };
    case 180:
      return { x: baseW - localX, y: baseH - localY };
    case 270:
      return { x: localY, y: baseW - localX };
  }
}

export interface TaggedActuatorHitZone {
  readonly id: ActuatorZoneId;
  readonly zone: ActuatorHitZone;
}

function makeRotatedRectZone(
  localMinX: number,
  localMinY: number,
  localMaxX: number,
  localMaxY: number,
  baseW: number,
  baseH: number,
  originX: number,
  originY: number,
  rotation: RotationDeg,
  rx: number,
): ActuatorHitZone {
  const c0 = transformLocalPoint(localMinX, localMinY, baseW, baseH, rotation);
  const c1 = transformLocalPoint(localMaxX, localMaxY, baseW, baseH, rotation);
  return {
    kind: 'rounded-rect',
    bounds: {
      minX: originX + Math.min(c0.x, c1.x),
      minY: originY + Math.min(c0.y, c1.y),
      maxX: originX + Math.max(c0.x, c1.x),
      maxY: originY + Math.max(c0.y, c1.y),
    },
    rx,
  };
}

export function getInnerActuatorZones(
  comp: PlacedComponent,
  customIcs?: CustomIcRegistry,
): readonly TaggedActuatorHitZone[] {
  if (comp.typeId === 'io_button' || comp.typeId === 'io_switch') {
    const zone = getInnerActuatorBounds(comp, customIcs);
    if (zone === null) return [];
    return [{ id: comp.typeId === 'io_button' ? 'button' : 'switch', zone }];
  }
  if (comp.typeId === 'io_input_8') {
    const desc = getComponentDescriptor(comp.typeId, customIcs);
    const baseW = (desc?.gridWidth ?? 5) * UNIT_PX;
    const baseH = (desc?.gridHeight ?? 9) * UNIT_PX;
    const originX = comp.x * UNIT_PX;
    const originY = comp.y * UNIT_PX;
    const rx = RENDERER_METRICS.icCornerRadiusPx;
    return [
      {
        id: 'input8-inc',
        zone: makeRotatedRectZone(
          14,
          20,
          90,
          66,
          baseW,
          baseH,
          originX,
          originY,
          comp.rotation,
          rx,
        ),
      },
      {
        id: 'input8-dec',
        zone: makeRotatedRectZone(
          14,
          150,
          90,
          196,
          baseW,
          baseH,
          originX,
          originY,
          comp.rotation,
          rx,
        ),
      },
    ];
  }
  if (comp.typeId === 'io_ascii_input') {
    const desc = getComponentDescriptor(comp.typeId, customIcs);
    const baseW = (desc?.gridWidth ?? 5) * UNIT_PX;
    const baseH = (desc?.gridHeight ?? 9) * UNIT_PX;
    const originX = comp.x * UNIT_PX;
    const originY = comp.y * UNIT_PX;
    const rx = RENDERER_METRICS.icCornerRadiusPx;
    return [
      {
        id: 'ascii-capture',
        zone: makeRotatedRectZone(
          14,
          42,
          90,
          148,
          baseW,
          baseH,
          originX,
          originY,
          comp.rotation,
          rx,
        ),
      },
    ];
  }
  return [];
}

export function getInnerActuatorBounds(
  comp: PlacedComponent,
  customIcs?: CustomIcRegistry,
): ActuatorHitZone | null {
  if (comp.typeId !== 'io_button' && comp.typeId !== 'io_switch') {
    return null;
  }
  const desc = getComponentDescriptor(comp.typeId, customIcs);
  const baseW = (desc?.gridWidth ?? 2) * UNIT_PX;
  const baseH = (desc?.gridHeight ?? 2) * UNIT_PX;
  const originX = comp.x * UNIT_PX;
  const originY = comp.y * UNIT_PX;

  if (comp.typeId === 'io_button') {
    const rot = transformLocalPoint(22, 24, baseW, baseH, comp.rotation);
    const cx = originX + rot.x;
    const cy = originY + rot.y;
    const r = RENDERER_METRICS.buttonPlungerRadiusPx;
    return {
      kind: 'circle',
      cx,
      cy,
      r,
      bounds: {
        minX: cx - r,
        minY: cy - r,
        maxX: cx + r,
        maxY: cy + r,
      },
    };
  }

  // io_switch local rocker: x: [6..38], y: [14..34] (32x20, rx=10, centered at (22, 24))
  return makeRotatedRectZone(
    6,
    14,
    38,
    34,
    baseW,
    baseH,
    originX,
    originY,
    comp.rotation,
    RENDERER_METRICS.switchRockerRxPx,
  );
}

export function getPinHitRadiusWorld(zoom: number): number {
  const z = clampZoom(zoom);
  return Math.max(
    RENDERER_METRICS.pinSnapRadiusUnits * UNIT_PX,
    RENDERER_STROKES.pinSnapMinScreenPx / z,
  );
}

export function getWireHitToleranceWorld(zoom: number): number {
  const z = clampZoom(zoom);
  return Math.max(RENDERER_METRICS.hitTolerancePx / 2, RENDERER_METRICS.hitTolerancePx / z);
}

export function distanceToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): {
  readonly distance: number;
  readonly nearestX: number;
  readonly nearestY: number;
} {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    return {
      distance: Math.hypot(px - x1, py - y1),
      nearestX: x1,
      nearestY: y1,
    };
  }
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const nearestX = x1 + t * dx;
  const nearestY = y1 + t * dy;
  return {
    distance: Math.hypot(px - nearestX, py - nearestY),
    nearestX,
    nearestY,
  };
}

export function normalizeWorldRect(rect: WorldRect): WorldRect {
  return {
    minX: Math.min(rect.minX, rect.maxX),
    minY: Math.min(rect.minY, rect.maxY),
    maxX: Math.max(rect.minX, rect.maxX),
    maxY: Math.max(rect.minY, rect.maxY),
  };
}

export function segmentIntersectsRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rawRect: WorldRect,
): boolean {
  const rect = normalizeWorldRect(rawRect);
  const segMinX = Math.min(x1, x2);
  const segMaxX = Math.max(x1, x2);
  const segMinY = Math.min(y1, y2);
  const segMaxY = Math.max(y1, y2);

  if (segMaxX < rect.minX || segMinX > rect.maxX || segMaxY < rect.minY || segMinY > rect.maxY) {
    return false;
  }

  // Exact for axis-aligned segments once AABB overlaps
  if (x1 === x2 || y1 === y2) {
    return true;
  }

  // General Liang-Barsky check for completeness
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;
  const checks: readonly [number, number][] = [
    [-dx, x1 - rect.minX],
    [dx, rect.maxX - x1],
    [-dy, y1 - rect.minY],
    [dy, rect.maxY - y1],
  ];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 <= t1;
}

export type ResizeCorner = 'nw' | 'ne' | 'sw' | 'se';

export interface AnnotationResizeHandle {
  readonly corner: ResizeCorner;
  readonly x: number;
  readonly y: number;
}

export interface HitTestOptions {
  readonly selectedComponentIds?: readonly ComponentId[];
  readonly readOnly?: boolean;
  readonly hud?: {
    readonly camera: CameraState;
    readonly viewport: ViewportSize;
    readonly pinnedEnabled?: boolean;
    readonly hudTopInset?: number;
  };
}

export function getAnnotationResizeHandles(
  comp: PlacedComponent,
): readonly AnnotationResizeHandle[] {
  if (!isResizableAnnotationTypeId(comp.typeId)) {
    return [];
  }
  const bounds = getComponentWorldBounds(comp);
  const outset = RENDERER_STROKES.selectionFrameOutsetPx;
  return [
    { corner: 'nw', x: bounds.minX - outset, y: bounds.minY - outset },
    { corner: 'ne', x: bounds.maxX + outset, y: bounds.minY - outset },
    { corner: 'sw', x: bounds.minX - outset, y: bounds.maxY + outset },
    { corner: 'se', x: bounds.maxX + outset, y: bounds.maxY + outset },
  ];
}

function pointInRect(px: number, py: number, rect: WorldRect): boolean {
  return px >= rect.minX && px <= rect.maxX && py >= rect.minY && py <= rect.maxY;
}

export type CanvasHitResult =
  | {
      readonly kind: 'resize-handle';
      readonly component: PlacedComponent;
      readonly corner: ResizeCorner;
      readonly worldX: number;
      readonly worldY: number;
    }
  | {
      readonly kind: 'inner-actuator';
      readonly component: PlacedComponent;
      readonly actuator: ActuatorHitZone;
      readonly actuatorId?: ActuatorZoneId;
    }
  | {
      readonly kind: 'pin';
      readonly component: PlacedComponent;
      readonly pin: ResolvedPinPosition;
      readonly worldX: number;
      readonly worldY: number;
      readonly distance: number;
    }
  | {
      readonly kind: 'component';
      readonly component: PlacedComponent;
      readonly bounds: WorldRect;
    }
  | {
      readonly kind: 'hud-component';
      readonly component: PlacedComponent;
      readonly bounds: WorldRect;
      readonly card: PinnedHudCardLayout;
    }
  | {
      readonly kind: 'wire';
      readonly wire: WireSegment;
      readonly distance: number;
      readonly nearestX: number;
      readonly nearestY: number;
    };

export function hitTestCanvasPoint(
  worldX: number,
  worldY: number,
  schematic: SchematicDocument,
  zoom: number,
  customIcs?: CustomIcRegistry,
  options?: HitTestOptions,
): CanvasHitResult | null {
  // -1. Screen-space corner-anchored pinned HUD priority
  if (options?.hud !== undefined) {
    const screen = worldToScreen(worldX, worldY, options.hud.camera);
    const hudHit = hitTestPinnedHudPoint(
      screen.x,
      screen.y,
      schematic,
      options.hud.viewport,
      options.hud.pinnedEnabled ?? true,
      options.selectedComponentIds,
      options.hud.hudTopInset ?? PINNED_HUD_LAYOUT.marginTop,
    );
    if (hudHit !== null) {
      if (hudHit.kind === 'inner-actuator') {
        return {
          kind: 'inner-actuator',
          component: hudHit.component,
          actuator: hudHit.actuator,
          actuatorId: hudHit.actuatorId,
        };
      }
      return {
        kind: 'hud-component',
        component: hudHit.component,
        bounds: hudHit.bounds,
        card: hudHit.card,
      };
    }
  }

  // 0. Resize handle (single selected resizable annotation when editable)
  if (options?.readOnly !== true && options?.selectedComponentIds?.length === 1) {
    const selectedId = options.selectedComponentIds[0];
    const selectedComp =
      selectedId !== undefined ? schematic.components.find((c) => c.id === selectedId) : undefined;
    if (selectedComp !== undefined && isResizableAnnotationTypeId(selectedComp.typeId)) {
      const handleHitRadius = Math.max(
        getClampedHandleWorldSize(RENDERER_METRICS.selectionCornerSizePx, zoom) / 2 + 3,
        getWireHitToleranceWorld(zoom),
      );
      let bestHandle: AnnotationResizeHandle | null = null;
      let bestDist = Number.POSITIVE_INFINITY;
      for (const h of getAnnotationResizeHandles(selectedComp)) {
        const d = Math.hypot(worldX - h.x, worldY - h.y);
        if (d <= handleHitRadius && d < bestDist) {
          bestDist = d;
          bestHandle = h;
        }
      }
      if (bestHandle !== null) {
        return {
          kind: 'resize-handle',
          component: selectedComp,
          corner: bestHandle.corner,
          worldX: bestHandle.x,
          worldY: bestHandle.y,
        };
      }
    }
  }

  // 1. Inner actuator zone (highest world priority, top-most first)
  for (let i = schematic.components.length - 1; i >= 0; i--) {
    const comp = schematic.components[i];
    if (comp === undefined) continue;
    const isByte5x9 = comp.typeId === 'io_input_8' || comp.typeId === 'io_ascii_input';
    if (!isByte5x9 && comp.typeId !== 'io_button' && comp.typeId !== 'io_switch') {
      continue;
    }
    const minX = comp.x * UNIT_PX;
    const minY = comp.y * UNIT_PX;
    const rotated90 = comp.rotation === 90 || comp.rotation === 270;
    const wUnits = isByte5x9 ? (rotated90 ? 9 : 5) : 2;
    const hUnits = isByte5x9 ? (rotated90 ? 5 : 9) : 2;
    if (
      worldX < minX ||
      worldX > minX + wUnits * UNIT_PX ||
      worldY < minY ||
      worldY > minY + hUnits * UNIT_PX
    ) {
      continue;
    }
    const zones = getInnerActuatorZones(comp, customIcs);
    for (const tagged of zones) {
      if (pointInActuatorZone(worldX, worldY, tagged.zone)) {
        return {
          kind: 'inner-actuator',
          component: comp,
          actuator: tagged.zone,
          actuatorId: tagged.id,
        };
      }
    }
  }

  // 2. Pin terminal (nearest within pin hit radius; strict `<` keeps top-most tie-break)
  const pinRadius = getPinHitRadiusWorld(zoom);
  let bestPin: Extract<CanvasHitResult, { readonly kind: 'pin' }> | null = null;
  for (let i = schematic.components.length - 1; i >= 0; i--) {
    const comp = schematic.components[i];
    if (comp === undefined) continue;
    const pins = getComponentPinWorldPositions(comp, customIcs);
    for (const pin of pins) {
      const px = pin.x * UNIT_PX;
      const py = pin.y * UNIT_PX;
      const d = Math.hypot(worldX - px, worldY - py);
      if (d <= pinRadius && (bestPin === null || d < bestPin.distance)) {
        bestPin = {
          kind: 'pin',
          component: comp,
          pin,
          worldX: px,
          worldY: py,
          distance: d,
        };
      }
    }
  }
  if (bestPin !== null) {
    return bestPin;
  }

  // 3. Non-annotation component outer body box + compact `anno_note` card (top-most first)
  for (let i = schematic.components.length - 1; i >= 0; i--) {
    const comp = schematic.components[i];
    if (comp === undefined || (isAnnotationTypeId(comp.typeId) && comp.typeId !== 'anno_note')) {
      continue;
    }
    const bounds = getComponentWorldBounds(comp, customIcs);
    if (pointInRect(worldX, worldY, bounds)) {
      return {
        kind: 'component',
        component: comp,
        bounds,
      };
    }
  }

  // 4. Wire segment (closest within wire hit tolerance, top-most tie-break)
  const wireTol = getWireHitToleranceWorld(zoom);
  let bestWire: Extract<CanvasHitResult, { readonly kind: 'wire' }> | null = null;
  for (let i = schematic.wires.length - 1; i >= 0; i--) {
    const wire = schematic.wires[i];
    if (wire === undefined) continue;
    const res = distanceToSegment(
      worldX,
      worldY,
      wire.x1 * UNIT_PX,
      wire.y1 * UNIT_PX,
      wire.x2 * UNIT_PX,
      wire.y2 * UNIT_PX,
    );
    if (res.distance <= wireTol && (bestWire === null || res.distance < bestWire.distance)) {
      bestWire = {
        kind: 'wire',
        wire,
        distance: res.distance,
        nearestX: res.nearestX,
        nearestY: res.nearestY,
      };
    }
  }
  if (bestWire !== null) {
    return bestWire;
  }

  // 5. Floating annotation label (`anno_label`, top-most first)
  for (let i = schematic.components.length - 1; i >= 0; i--) {
    const comp = schematic.components[i];
    if (comp === undefined || comp.typeId !== 'anno_label') continue;
    const bounds = getComponentWorldBounds(comp, customIcs);
    if (pointInRect(worldX, worldY, bounds)) {
      return {
        kind: 'component',
        component: comp,
        bounds,
      };
    }
  }

  // 6. Resizable annotations (`anno_box`, `anno_inline_note`): header rect, inline note body text rect, or border perimeter ±tol
  for (let i = schematic.components.length - 1; i >= 0; i--) {
    const comp = schematic.components[i];
    if (comp === undefined || !isResizableAnnotationTypeId(comp.typeId)) continue;
    const bounds = getComponentWorldBounds(comp, customIcs);
    const headerRect = getAnnotationBoxHeaderRect(comp);
    if (headerRect !== null && pointInRect(worldX, worldY, headerRect)) {
      return {
        kind: 'component',
        component: comp,
        bounds,
      };
    }
    if (comp.typeId === 'anno_inline_note') {
      const bodyRect = getInlineNoteBodyHitRect(comp);
      if (bodyRect !== null && pointInRect(worldX, worldY, bodyRect)) {
        return {
          kind: 'component',
          component: comp,
          bounds,
        };
      }
    }
    const dTop = distanceToSegment(
      worldX,
      worldY,
      bounds.minX,
      bounds.minY,
      bounds.maxX,
      bounds.minY,
    ).distance;
    const dRight = distanceToSegment(
      worldX,
      worldY,
      bounds.maxX,
      bounds.minY,
      bounds.maxX,
      bounds.maxY,
    ).distance;
    const dBottom = distanceToSegment(
      worldX,
      worldY,
      bounds.maxX,
      bounds.maxY,
      bounds.minX,
      bounds.maxY,
    ).distance;
    const dLeft = distanceToSegment(
      worldX,
      worldY,
      bounds.minX,
      bounds.maxY,
      bounds.minX,
      bounds.minY,
    ).distance;
    if (Math.min(dTop, dRight, dBottom, dLeft) <= wireTol) {
      return {
        kind: 'component',
        component: comp,
        bounds,
      };
    }
  }

  return null;
}

export type WireSnapTarget =
  | {
      readonly kind: 'pin';
      readonly gridPoint: GridPoint;
      readonly worldX: number;
      readonly worldY: number;
      readonly componentId: ComponentId;
      readonly pinName: string;
    }
  | {
      readonly kind: 'wire';
      readonly gridPoint: GridPoint;
      readonly worldX: number;
      readonly worldY: number;
      readonly wireId: WireId;
    }
  | {
      readonly kind: 'grid';
      readonly gridPoint: GridPoint;
      readonly worldX: number;
      readonly worldY: number;
    };

export function resolveWireSnapTarget(
  worldX: number,
  worldY: number,
  schematic: SchematicDocument,
  zoom: number,
  customIcs?: CustomIcRegistry,
): WireSnapTarget {
  const snapRadius = getPinHitRadiusWorld(zoom);

  // 1. Pin priority
  let bestPinDist = Number.POSITIVE_INFINITY;
  let bestPinTarget: Extract<WireSnapTarget, { readonly kind: 'pin' }> | null = null;
  for (let i = schematic.components.length - 1; i >= 0; i--) {
    const comp = schematic.components[i];
    if (comp === undefined) continue;
    const pins = getComponentPinWorldPositions(comp, customIcs);
    for (const pin of pins) {
      const px = pin.x * UNIT_PX;
      const py = pin.y * UNIT_PX;
      const d = Math.hypot(worldX - px, worldY - py);
      if (d <= snapRadius && d < bestPinDist) {
        bestPinDist = d;
        bestPinTarget = {
          kind: 'pin',
          gridPoint: { x: pin.x, y: pin.y },
          worldX: px,
          worldY: py,
          componentId: comp.id,
          pinName: pin.name,
        };
      }
    }
  }
  if (bestPinTarget !== null) {
    return bestPinTarget;
  }

  // 2. Wire segment priority (project & clamp integer grid coordinates onto segment span)
  let bestWireDist = Number.POSITIVE_INFINITY;
  let bestWireTarget: Extract<WireSnapTarget, { readonly kind: 'wire' }> | null = null;
  for (let i = schematic.wires.length - 1; i >= 0; i--) {
    const wire = schematic.wires[i];
    if (wire === undefined) continue;
    const res = distanceToSegment(
      worldX,
      worldY,
      wire.x1 * UNIT_PX,
      wire.y1 * UNIT_PX,
      wire.x2 * UNIT_PX,
      wire.y2 * UNIT_PX,
    );
    if (res.distance <= snapRadius && res.distance < bestWireDist) {
      const minGx = Math.min(wire.x1, wire.x2);
      const maxGx = Math.max(wire.x1, wire.x2);
      const minGy = Math.min(wire.y1, wire.y2);
      const maxGy = Math.max(wire.y1, wire.y2);
      const gx = asGridX(Math.max(minGx, Math.min(maxGx, Math.round(res.nearestX / UNIT_PX))));
      const gy = asGridY(Math.max(minGy, Math.min(maxGy, Math.round(res.nearestY / UNIT_PX))));
      bestWireDist = res.distance;
      bestWireTarget = {
        kind: 'wire',
        gridPoint: { x: gx, y: gy },
        worldX: gx * UNIT_PX,
        worldY: gy * UNIT_PX,
        wireId: wire.id,
      };
    }
  }
  if (bestWireTarget !== null) {
    return bestWireTarget;
  }

  // 3. Empty integer grid fallback
  const gx = asGridX(Math.round(worldX / UNIT_PX));
  const gy = asGridY(Math.round(worldY / UNIT_PX));
  return {
    kind: 'grid',
    gridPoint: { x: gx, y: gy },
    worldX: gx * UNIT_PX,
    worldY: gy * UNIT_PX,
  };
}

export interface MarqueeSelectionResult {
  readonly componentIds: readonly ComponentId[];
  readonly wireIds: readonly WireId[];
}

export function marqueeSelect(
  rawRect: WorldRect,
  schematic: SchematicDocument,
  customIcs?: CustomIcRegistry,
): MarqueeSelectionResult {
  const norm = normalizeWorldRect(rawRect);
  const componentIds: ComponentId[] = [];
  const wireIds: WireId[] = [];

  for (const comp of schematic.components) {
    const bounds = getComponentWorldBounds(comp, customIcs);
    if (isResizableAnnotationTypeId(comp.typeId)) {
      const headerRect = getAnnotationBoxHeaderRect(comp);
      const hitsHeader = headerRect !== null && rectsIntersect(headerRect, norm);
      const hitsPerimeter =
        segmentIntersectsRect(bounds.minX, bounds.minY, bounds.maxX, bounds.minY, norm) ||
        segmentIntersectsRect(bounds.maxX, bounds.minY, bounds.maxX, bounds.maxY, norm) ||
        segmentIntersectsRect(bounds.maxX, bounds.maxY, bounds.minX, bounds.maxY, norm) ||
        segmentIntersectsRect(bounds.minX, bounds.maxY, bounds.minX, bounds.minY, norm);
      if (hitsHeader || hitsPerimeter) {
        componentIds.push(comp.id);
      }
      continue;
    }
    if (rectsIntersect(bounds, norm)) {
      componentIds.push(comp.id);
    }
  }

  for (const wire of schematic.wires) {
    if (
      segmentIntersectsRect(
        wire.x1 * UNIT_PX,
        wire.y1 * UNIT_PX,
        wire.x2 * UNIT_PX,
        wire.y2 * UNIT_PX,
        norm,
      )
    ) {
      wireIds.push(wire.id);
    }
  }

  return { componentIds, wireIds };
}

export interface ComponentLabelAnchor {
  readonly x: number;
  readonly y: number;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly rotation: 0;
}

export function getComponentLabelAnchor(
  comp: PlacedComponent,
  isSelected: boolean,
  customIcs?: CustomIcRegistry,
): ComponentLabelAnchor {
  const bounds = getComponentWorldBounds(comp, customIcs);
  const boxW = bounds.maxX - bounds.minX;
  const boxH = bounds.maxY - bounds.minY;
  const margin =
    comp.typeId === 'io_led'
      ? RENDERER_TYPOGRAPHY.labelMarginLedPx
      : isSelected
        ? RENDERER_TYPOGRAPHY.labelMarginSelectedPx
        : RENDERER_TYPOGRAPHY.labelMarginDefaultPx;

  if (comp.typeId === 'anno_note') {
    return {
      x: bounds.minX + boxW / 2,
      y: bounds.maxY + margin,
      anchorX: 0.5,
      anchorY: 0.0,
      rotation: 0,
    };
  }

  if (comp.rotation === 90 || comp.rotation === 270) {
    return {
      x: bounds.maxX + margin,
      y: bounds.minY + boxH / 2,
      anchorX: 0.0,
      anchorY: 0.5,
      rotation: 0,
    };
  }

  return {
    x: bounds.minX + boxW / 2,
    y: bounds.minY - margin,
    anchorX: 0.5,
    anchorY: 1.0,
    rotation: 0,
  };
}
