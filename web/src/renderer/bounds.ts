import {
  type AnnotationFontSize,
  type ComponentDescriptor,
  type ComponentId,
  type CustomIcRegistry,
  type PlacedComponent,
  type RotationDeg,
  type SchematicDocument,
  getComponentDescriptor,
  isPinnableIoType,
  isResizableAnnotationTypeId,
  normalizeNoteText,
} from '../core';
import type { ViewportSize } from './camera';
import { PINNED_HUD_LAYOUT, RENDERER_METRICS, RENDERER_TYPOGRAPHY, UNIT_PX } from './theme';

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

export function clampAnnotationBoxDim(raw: number | undefined, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return fallback;
  }
  const rounded = Math.round(raw);
  return Math.min(100, Math.max(2, rounded));
}

export function getAnnotationBoxGridSize(comp: PlacedComponent): {
  readonly width: number;
  readonly height: number;
} {
  const defaultW = comp.typeId === 'anno_inline_note' ? 10 : 8;
  return {
    width: clampAnnotationBoxDim(comp.params.width, defaultW),
    height: clampAnnotationBoxDim(comp.params.height, 6),
  };
}

export function estimateAnnotationLabelWidthPx(
  label: string,
  fontSize: AnnotationFontSize = 'md',
): number {
  const px =
    fontSize === 'sm'
      ? RENDERER_TYPOGRAPHY.annoLabelSizes.sm
      : fontSize === 'lg'
        ? RENDERER_TYPOGRAPHY.annoLabelSizes.lg
        : RENDERER_TYPOGRAPHY.annoLabelSizes.md;
  const trimmed = label.trim();
  if (trimmed.length === 0) {
    return 2 * UNIT_PX;
  }
  const maxLineChars = Math.max(...trimmed.split(/\r?\n/).map((line) => line.length));
  return Math.max(2 * UNIT_PX, Math.ceil(maxLineChars * (px * 0.62) + 12));
}

export function getRotatedFootprint(
  desc: Pick<ComponentDescriptor, 'gridWidth' | 'gridHeight'>,
  rotation: RotationDeg,
): { readonly gridWidth: number; readonly gridHeight: number } {
  if (rotation === 90 || rotation === 270) {
    return {
      gridWidth: desc.gridHeight,
      gridHeight: desc.gridWidth,
    };
  }
  return {
    gridWidth: desc.gridWidth,
    gridHeight: desc.gridHeight,
  };
}

export function getComponentWorldBounds(
  comp: PlacedComponent,
  customIcs?: CustomIcRegistry,
  overrideGridPos?: { readonly x: number; readonly y: number },
): WorldRect {
  const gx = overrideGridPos?.x ?? comp.x;
  const gy = overrideGridPos?.y ?? comp.y;

  if (isResizableAnnotationTypeId(comp.typeId)) {
    const { width, height } = getAnnotationBoxGridSize(comp);
    return {
      minX: gx * UNIT_PX,
      minY: gy * UNIT_PX,
      maxX: (gx + width) * UNIT_PX,
      maxY: (gy + height) * UNIT_PX,
    };
  }

  if (comp.typeId === 'anno_note') {
    return {
      minX: gx * UNIT_PX,
      minY: gy * UNIT_PX,
      maxX: (gx + 2) * UNIT_PX,
      maxY: (gy + 2) * UNIT_PX,
    };
  }

  if (comp.typeId === 'anno_label') {
    const fontSize: AnnotationFontSize =
      comp.params.fontSize === 'sm' || comp.params.fontSize === 'lg' ? comp.params.fontSize : 'md';
    const widthPx = estimateAnnotationLabelWidthPx(comp.label, fontSize);
    return {
      minX: gx * UNIT_PX,
      minY: gy * UNIT_PX,
      maxX: gx * UNIT_PX + widthPx,
      maxY: (gy + 1) * UNIT_PX,
    };
  }

  const desc = getComponentDescriptor(comp.typeId, customIcs);
  const fp = getRotatedFootprint(
    desc ?? {
      gridWidth: 2,
      gridHeight: 2,
    },
    comp.rotation,
  );
  return {
    minX: gx * UNIT_PX,
    minY: gy * UNIT_PX,
    maxX: (gx + fp.gridWidth) * UNIT_PX,
    maxY: (gy + fp.gridHeight) * UNIT_PX,
  };
}

export function getAnnotationBoxHeaderRect(
  comp: PlacedComponent,
  overrideGridPos?: { readonly x: number; readonly y: number },
): WorldRect | null {
  if (!isResizableAnnotationTypeId(comp.typeId)) {
    return null;
  }
  const trimmed = comp.label.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const bounds = getComponentWorldBounds(comp, undefined, overrideGridPos);
  const textW = Math.ceil(trimmed.length * (RENDERER_TYPOGRAPHY.annoBoxHeaderSizePx * 0.62) + 8);
  return {
    minX: bounds.minX + 4,
    minY: bounds.minY + 2,
    maxX: Math.min(bounds.maxX - 4, bounds.minX + 8 + textW + 4),
    maxY: Math.min(bounds.maxY - 4, bounds.minY + RENDERER_METRICS.annoInlineNoteHeaderHeightPx),
  };
}

const INLINE_NOTE_EMPTY_PROMPT = '[Double-click to edit note...]';

export function getInlineNoteBodyHitRect(
  comp: PlacedComponent,
  overrideGridPos?: { readonly x: number; readonly y: number },
): WorldRect | null {
  if (comp.typeId !== 'anno_inline_note') {
    return null;
  }
  const bounds = getComponentWorldBounds(comp, undefined, overrideGridPos);
  const boxW = bounds.maxX - bounds.minX;
  const padX = RENDERER_METRICS.annoInlineNotePadXPx;
  const innerW = Math.max(16, boxW - padX * 2);
  const hasHeader = comp.label.trim().length > 0;
  const bodyTopOffset = hasHeader
    ? RENDERER_METRICS.annoInlineNoteBodyTopWithHeaderPx
    : RENDERER_METRICS.annoInlineNoteBodyTopNoHeaderPx;
  const bodyMinY = bounds.minY + bodyTopOffset;
  const bodyMaxY = bounds.maxY - RENDERER_METRICS.annoInlineNoteBottomPadPx;
  if (bodyMaxY <= bodyMinY) {
    return null;
  }

  const fontSize: AnnotationFontSize =
    comp.params.fontSize === 'md' || comp.params.fontSize === 'lg' ? comp.params.fontSize : 'sm';
  const px = RENDERER_TYPOGRAPHY.annoLabelSizes[fontSize];
  const lineHeight = Math.round(px * RENDERER_TYPOGRAPHY.annoInlineNoteLineHeightFactor);
  const charW = px * 0.62;
  const normalizedText = normalizeNoteText(comp.params.text ?? '');

  if (normalizedText.trim().length === 0) {
    const promptW = Math.min(innerW, Math.ceil(INLINE_NOTE_EMPTY_PROMPT.length * charW));
    return {
      minX: bounds.minX + padX,
      minY: bodyMinY,
      maxX: Math.min(bounds.maxX - padX, bounds.minX + padX + promptW),
      maxY: Math.min(bodyMaxY, bodyMinY + lineHeight),
    };
  }

  const maxChars = Math.max(1, Math.floor(innerW / charW));
  const paragraphs = normalizedText.split('\n');
  let totalLines = 0;
  let maxLineChars = 0;

  for (const paragraph of paragraphs) {
    let currentLen = 0;
    const tokens = paragraph.split(' ');
    for (let t = 0; t < tokens.length; t++) {
      const token = tokens[t];
      if (token === undefined) continue;
      if (t > 0) {
        if (currentLen + 1 <= maxChars) {
          currentLen += 1;
          if (currentLen > maxLineChars) {
            maxLineChars = currentLen;
          }
        } else {
          totalLines += 1;
          currentLen = 0;
        }
      }
      if (token.length === 0) {
        continue;
      }
      if (currentLen > 0 && currentLen + token.length <= maxChars) {
        currentLen += token.length;
        if (currentLen > maxLineChars) {
          maxLineChars = currentLen;
        }
      } else {
        if (currentLen > 0) {
          totalLines += 1;
          currentLen = 0;
        }
        let remaining = token.length;
        while (remaining > maxChars) {
          totalLines += 1;
          maxLineChars = maxChars;
          remaining -= maxChars;
        }
        currentLen = remaining;
        if (currentLen > maxLineChars) {
          maxLineChars = currentLen;
        }
      }
    }
    totalLines += 1;
  }

  const contentW = Math.min(innerW, Math.max(24, Math.ceil(maxLineChars * charW)));
  const contentH = Math.max(lineHeight, totalLines * lineHeight);
  return {
    minX: bounds.minX + padX,
    minY: bodyMinY,
    maxX: Math.min(bounds.maxX - padX, bounds.minX + padX + contentW),
    maxY: Math.min(bodyMaxY, bodyMinY + contentH),
  };
}

export interface PinnedDisplaySpec {
  readonly dispCx: number;
  readonly dispCy: number;
  readonly cardW: number;
  readonly cardH: number;
}

const PINNED_DISPLAY_SPECS: Readonly<Record<string, PinnedDisplaySpec>> = {
  io_button: { dispCx: 22, dispCy: 24, cardW: 46, cardH: 46 },
  io_switch: { dispCx: 22, dispCy: 24, cardW: 46, cardH: 46 },
  io_led: { dispCx: 26, dispCy: 24, cardW: 46, cardH: 46 },
  io_input_8: { dispCx: 52, dispCy: 108, cardW: 96, cardH: 200 },
  io_ascii_input: { dispCx: 52, dispCy: 108, cardW: 96, cardH: 148 },
  io_7seg: { dispCx: 68, dispCy: 108, cardW: 92, cardH: 200 },
  io_color_led: { dispCx: 56, dispCy: 108, cardW: 68, cardH: 68 },
  io_scope_8: { dispCx: 68, dispCy: 108, cardW: 92, cardH: 196 },
  io_ascii_display: { dispCx: 199, dispCy: 64, cardW: 302, cardH: 108 },
  io_dot_matrix_16: { dispCx: 187, dispCy: 153, cardW: 278, cardH: 286 },
};

export function getPinnedDisplaySpec(typeId: string): PinnedDisplaySpec | null {
  return PINNED_DISPLAY_SPECS[typeId] ?? null;
}

export function isPinnedComponentActive(
  comp: PlacedComponent,
  zoom = 1,
  pinnedEnabled = true,
): boolean {
  return (
    pinnedEnabled &&
    Number.isFinite(zoom) &&
    zoom > 0 &&
    comp.params.pinned === true &&
    isPinnableIoType(comp.typeId)
  );
}

export function getEffectiveComponentWorldBounds(
  comp: PlacedComponent,
  _zoom: number,
  customIcs?: CustomIcRegistry,
  overrideGridPos?: { readonly x: number; readonly y: number },
): WorldRect {
  return getComponentWorldBounds(comp, customIcs, overrideGridPos);
}

export function worldToPinnedLocal(
  worldX: number,
  worldY: number,
  bounds: WorldRect,
  zoom: number,
): WorldPoint {
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  return {
    x: (worldX - cx) * zoom,
    y: (worldY - cy) * zoom,
  };
}

export type ActuatorHitZone =
  | {
      readonly kind: 'circle';
      readonly cx: number;
      readonly cy: number;
      readonly r: number;
      readonly bounds: WorldRect;
    }
  | {
      readonly kind: 'rounded-rect';
      readonly bounds: WorldRect;
      readonly rx: number;
    };

export type ActuatorZoneId = 'button' | 'switch' | 'input8-inc' | 'input8-dec' | 'ascii-capture';

export function pointInActuatorZone(px: number, py: number, zone: ActuatorHitZone): boolean {
  if (zone.kind === 'circle') {
    const dx = px - zone.cx;
    const dy = py - zone.cy;
    return dx * dx + dy * dy <= zone.r * zone.r;
  }

  const { minX, minY, maxX, maxY } = zone.bounds;
  if (px < minX || px > maxX || py < minY || py > maxY) {
    return false;
  }
  const rx = Math.min(zone.rx, (maxX - minX) / 2, (maxY - minY) / 2);
  const innerMinX = minX + rx;
  const innerMaxX = maxX - rx;
  const innerMinY = minY + rx;
  const innerMaxY = maxY - rx;

  if ((px >= innerMinX && px <= innerMaxX) || (py >= innerMinY && py <= innerMaxY)) {
    return true;
  }

  const cornerX = px < innerMinX ? innerMinX : innerMaxX;
  const cornerY = py < innerMinY ? innerMinY : innerMaxY;
  const dx = px - cornerX;
  const dy = py - cornerY;
  return dx * dx + dy * dy <= rx * rx;
}

export interface PinnedHudCardLayout {
  readonly component: PlacedComponent;
  readonly spec: PinnedDisplaySpec;
  readonly cardCenterX: number;
  readonly cardCenterY: number;
  readonly screenRect: WorldRect;
  readonly slotRect: WorldRect;
  readonly hasLabel: boolean;
}

export interface PinnedHudLayout {
  readonly hudScale: number;
  readonly cards: readonly PinnedHudCardLayout[];
  readonly trayRect: WorldRect | null;
}

export type PinnedHudHitResult =
  | {
      readonly kind: 'inner-actuator';
      readonly component: PlacedComponent;
      readonly actuator: ActuatorHitZone;
      readonly actuatorId: ActuatorZoneId;
      readonly card: PinnedHudCardLayout;
    }
  | {
      readonly kind: 'hud-component';
      readonly component: PlacedComponent;
      readonly bounds: WorldRect;
      readonly card: PinnedHudCardLayout;
    };

export function computePinnedHudLayout(
  components: readonly PlacedComponent[],
  viewport: ViewportSize,
  pinnedEnabled = true,
  hudTopInset: number = PINNED_HUD_LAYOUT.marginTop,
): PinnedHudLayout {
  if (
    !pinnedEnabled ||
    !Number.isFinite(viewport.width) ||
    !Number.isFinite(viewport.height) ||
    viewport.width <= 0 ||
    viewport.height <= 0
  ) {
    return { hudScale: 1, cards: [], trayRect: null };
  }

  const marginTop =
    Number.isFinite(hudTopInset) && hudTopInset >= 0 ? hudTopInset : PINNED_HUD_LAYOUT.marginTop;
  const availW = Math.max(
    1,
    viewport.width - PINNED_HUD_LAYOUT.marginLeft - PINNED_HUD_LAYOUT.marginRight,
  );
  const availH = Math.max(1, viewport.height - marginTop - PINNED_HUD_LAYOUT.marginBottom);
  const gap = PINNED_HUD_LAYOUT.gap;

  interface ColumnItem {
    readonly component: PlacedComponent;
    readonly spec: PinnedDisplaySpec;
    readonly hasLabel: boolean;
    readonly slotW: number;
    readonly slotH: number;
    readonly localY: number;
  }
  interface Column {
    readonly items: ColumnItem[];
    width: number;
    height: number;
  }

  const columns: Column[] = [];
  let currentCol: Column | null = null;

  for (const comp of components) {
    if (comp.params.pinned !== true || !isPinnableIoType(comp.typeId)) {
      continue;
    }
    const spec = getPinnedDisplaySpec(comp.typeId);
    if (spec === null) {
      continue;
    }
    const hasLabel = comp.label.trim().length > 0;
    const slotW = spec.cardW;
    const slotH = spec.cardH + (hasLabel ? PINNED_HUD_LAYOUT.labelReservePx : 0);

    if (currentCol === null) {
      currentCol = { items: [], width: 0, height: 0 };
      columns.push(currentCol);
    } else if (currentCol.items.length > 0 && currentCol.height + gap + slotH > availH) {
      currentCol = { items: [], width: 0, height: 0 };
      columns.push(currentCol);
    }

    const localY = currentCol.items.length === 0 ? 0 : currentCol.height + gap;
    currentCol.items.push({
      component: comp,
      spec,
      hasLabel,
      slotW,
      slotH,
      localY,
    });
    currentCol.height = localY + slotH;
    if (slotW > currentCol.width) {
      currentCol.width = slotW;
    }
  }

  if (columns.length === 0) {
    return { hudScale: 1, cards: [], trayRect: null };
  }

  let totalW = 0;
  let maxColH = 0;
  for (let i = 0; i < columns.length; i++) {
    const col = columns[i];
    if (col === undefined) continue;
    if (i > 0) {
      totalW += gap;
    }
    totalW += col.width;
    if (col.height > maxColH) {
      maxColH = col.height;
    }
  }

  const fitsUnscaled = totalW <= availW && maxColH <= availH;
  const rawScale = Math.min(1, availW / Math.max(1, totalW), availH / Math.max(1, maxColH));
  const hudScale = fitsUnscaled ? 1 : Math.max(PINNED_HUD_LAYOUT.minHudScale, rawScale);

  const rightEdge = viewport.width - PINNED_HUD_LAYOUT.marginRight;
  const topEdge = marginTop;
  const cards: PinnedHudCardLayout[] = [];

  let colRight = rightEdge;
  for (let cIdx = 0; cIdx < columns.length; cIdx++) {
    const col = columns[cIdx];
    if (col === undefined) continue;
    const colWidthScaled = col.width * hudScale;
    const colCenterX = colRight - colWidthScaled / 2;

    for (const item of col.items) {
      const cardCenterX = colCenterX;
      const cardTopY = topEdge + item.localY * hudScale;
      const halfW = (item.spec.cardW * hudScale) / 2;
      const halfH = (item.spec.cardH * hudScale) / 2;
      const cardCenterY = cardTopY + halfH;
      const slotH = item.slotH * hudScale;

      cards.push({
        component: item.component,
        spec: item.spec,
        cardCenterX,
        cardCenterY,
        screenRect: {
          minX: cardCenterX - halfW,
          minY: cardCenterY - halfH,
          maxX: cardCenterX + halfW,
          maxY: cardCenterY + halfH,
        },
        slotRect: {
          minX: cardCenterX - halfW,
          minY: cardCenterY - halfH,
          maxX: cardCenterX + halfW,
          maxY: cardTopY + slotH,
        },
        hasLabel: item.hasLabel,
      });
    }

    colRight -= colWidthScaled + gap * hudScale;
  }

  const pad = PINNED_HUD_LAYOUT.trayPadPx * hudScale;
  const trayRect: WorldRect = {
    minX: rightEdge - totalW * hudScale - pad,
    minY: topEdge - pad,
    maxX: rightEdge + pad,
    maxY: topEdge + maxColH * hudScale + pad,
  };

  return { hudScale, cards, trayRect };
}

function getPinnedHudActuatorHit(
  card: PinnedHudCardLayout,
  hudScale: number,
  localX: number,
  localY: number,
): {
  readonly actuator: ActuatorHitZone;
  readonly actuatorId: ActuatorZoneId;
} | null {
  const { component: comp, spec, cardCenterX, cardCenterY } = card;

  if (comp.typeId === 'io_button') {
    const r = RENDERER_METRICS.buttonPlungerRadiusPx;
    if (localX * localX + localY * localY <= r * r) {
      const sr = r * hudScale;
      return {
        actuatorId: 'button',
        actuator: {
          kind: 'circle',
          cx: cardCenterX,
          cy: cardCenterY,
          r: sr,
          bounds: {
            minX: cardCenterX - sr,
            minY: cardCenterY - sr,
            maxX: cardCenterX + sr,
            maxY: cardCenterY + sr,
          },
        },
      };
    }
    return null;
  }

  if (comp.typeId === 'io_switch') {
    const hw = RENDERER_METRICS.switchRockerWidthPx / 2;
    const hh = RENDERER_METRICS.switchRockerHeightPx / 2;
    const rx = RENDERER_METRICS.switchRockerRxPx;
    const localZone: ActuatorHitZone = {
      kind: 'rounded-rect',
      bounds: { minX: -hw, minY: -hh, maxX: hw, maxY: hh },
      rx,
    };
    if (pointInActuatorZone(localX, localY, localZone)) {
      return {
        actuatorId: 'switch',
        actuator: {
          kind: 'rounded-rect',
          bounds: {
            minX: cardCenterX - hw * hudScale,
            minY: cardCenterY - hh * hudScale,
            maxX: cardCenterX + hw * hudScale,
            maxY: cardCenterY + hh * hudScale,
          },
          rx: rx * hudScale,
        },
      };
    }
    return null;
  }

  if (comp.typeId === 'io_input_8') {
    const rx = RENDERER_METRICS.icCornerRadiusPx;
    const incMinX = 14 - spec.dispCx;
    const incMaxX = 90 - spec.dispCx;
    const incMinY = 20 - spec.dispCy;
    const incMaxY = 66 - spec.dispCy;
    const incZone: ActuatorHitZone = {
      kind: 'rounded-rect',
      bounds: { minX: incMinX, minY: incMinY, maxX: incMaxX, maxY: incMaxY },
      rx,
    };
    if (pointInActuatorZone(localX, localY, incZone)) {
      return {
        actuatorId: 'input8-inc',
        actuator: {
          kind: 'rounded-rect',
          bounds: {
            minX: cardCenterX + incMinX * hudScale,
            minY: cardCenterY + incMinY * hudScale,
            maxX: cardCenterX + incMaxX * hudScale,
            maxY: cardCenterY + incMaxY * hudScale,
          },
          rx: rx * hudScale,
        },
      };
    }

    const decMinY = 150 - spec.dispCy;
    const decMaxY = 196 - spec.dispCy;
    const decZone: ActuatorHitZone = {
      kind: 'rounded-rect',
      bounds: { minX: incMinX, minY: decMinY, maxX: incMaxX, maxY: decMaxY },
      rx,
    };
    if (pointInActuatorZone(localX, localY, decZone)) {
      return {
        actuatorId: 'input8-dec',
        actuator: {
          kind: 'rounded-rect',
          bounds: {
            minX: cardCenterX + incMinX * hudScale,
            minY: cardCenterY + decMinY * hudScale,
            maxX: cardCenterX + incMaxX * hudScale,
            maxY: cardCenterY + decMaxY * hudScale,
          },
          rx: rx * hudScale,
        },
      };
    }
  }

  if (comp.typeId === 'io_ascii_input') {
    const rx = RENDERER_METRICS.icCornerRadiusPx;
    const minX = 14 - spec.dispCx;
    const maxX = 90 - spec.dispCx;
    const minY = 42 - spec.dispCy;
    const maxY = 148 - spec.dispCy;
    const keyZone: ActuatorHitZone = {
      kind: 'rounded-rect',
      bounds: { minX, minY, maxX, maxY },
      rx,
    };
    if (pointInActuatorZone(localX, localY, keyZone)) {
      return {
        actuatorId: 'ascii-capture',
        actuator: {
          kind: 'rounded-rect',
          bounds: {
            minX: cardCenterX + minX * hudScale,
            minY: cardCenterY + minY * hudScale,
            maxX: cardCenterX + maxX * hudScale,
            maxY: cardCenterY + maxY * hudScale,
          },
          rx: rx * hudScale,
        },
      };
    }
  }

  return null;
}

export function hitTestPinnedHudPoint(
  screenX: number,
  screenY: number,
  schematic: SchematicDocument,
  viewport: ViewportSize,
  pinnedEnabled = true,
  selectedComponentIds?: readonly ComponentId[],
  hudTopInset: number = PINNED_HUD_LAYOUT.marginTop,
): PinnedHudHitResult | null {
  if (!Number.isFinite(screenX) || !Number.isFinite(screenY)) {
    return null;
  }
  const layout = computePinnedHudLayout(schematic.components, viewport, pinnedEnabled, hudTopInset);
  if (layout.cards.length === 0) {
    return null;
  }

  const selectedSet =
    selectedComponentIds !== undefined && selectedComponentIds.length > 0
      ? new Set<ComponentId>(selectedComponentIds)
      : null;

  const checkCard = (card: PinnedHudCardLayout): PinnedHudHitResult | null => {
    const r = card.screenRect;
    if (screenX < r.minX || screenX > r.maxX || screenY < r.minY || screenY > r.maxY) {
      return null;
    }
    const localX = (screenX - card.cardCenterX) / layout.hudScale;
    const localY = (screenY - card.cardCenterY) / layout.hudScale;
    const act = getPinnedHudActuatorHit(card, layout.hudScale, localX, localY);
    if (act !== null) {
      return {
        kind: 'inner-actuator',
        component: card.component,
        actuator: act.actuator,
        actuatorId: act.actuatorId,
        card,
      };
    }
    return {
      kind: 'hud-component',
      component: card.component,
      bounds: card.screenRect,
      card,
    };
  };

  if (selectedSet !== null) {
    for (let i = layout.cards.length - 1; i >= 0; i--) {
      const card = layout.cards[i];
      if (card === undefined || !selectedSet.has(card.component.id)) continue;
      const res = checkCard(card);
      if (res !== null) return res;
    }
  }

  for (let i = layout.cards.length - 1; i >= 0; i--) {
    const card = layout.cards[i];
    if (card === undefined || selectedSet?.has(card.component.id)) continue;
    const res = checkCard(card);
    if (res !== null) return res;
  }

  return null;
}
