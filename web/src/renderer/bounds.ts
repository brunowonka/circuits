import {
  type AnnotationFontSize,
  type ComponentDescriptor,
  type CustomIcRegistry,
  type PlacedComponent,
  type RotationDeg,
  getComponentDescriptor,
} from '../core';
import { RENDERER_TYPOGRAPHY, UNIT_PX } from './theme';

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
  return {
    width: clampAnnotationBoxDim(comp.params.width, 8),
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

  if (comp.typeId === 'anno_box') {
    const { width, height } = getAnnotationBoxGridSize(comp);
    return {
      minX: gx * UNIT_PX,
      minY: gy * UNIT_PX,
      maxX: (gx + width) * UNIT_PX,
      maxY: (gy + height) * UNIT_PX,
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
  if (comp.typeId !== 'anno_box') {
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
    maxY: Math.min(bounds.maxY - 4, bounds.minY + 24),
  };
}
