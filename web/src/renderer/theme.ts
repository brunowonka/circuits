import type { LedColor } from '../core';

/** Canonical world-space grid unit in pixels at 100% zoom (`tokens.css: --grid-unit-px: 24px`). */
export const UNIT_PX = 24 as const;

/** Canonical geometric & stroke metrics for the PixiJS v8 schematic renderer (`decision-log/002 §1.2`). */
export const RENDERER_METRICS = {
  unitPx: UNIT_PX,
  gridMinorDotRadiusPx: 1.2,
  gridMajorLineWidthPx: 1,
  primaryStrokePx: 2,
  ledBezelStrokePx: 1.5,
  wireLowStrokePx: 2,
  wireHighStrokePx: 3,
  wireHoverHaloPx: 4,
  wireSelectedCorePx: 3,
  wireSelectedGlowPx: 7,
  wirePreviewStrokePx: 2.25,
  wireContentionStrokePx: 3.25,
  wireContentionGlowPx: 7,
  junctionDotRadiusPx: 4.5,
  junctionContentionRadiusPx: 5,
  pinDotRadiusPx: 3,
  pinHoverRingRadiusPx: 7,
  pinSnapRadiusUnits: 0.45,
  inversionBubbleRadiusPx: 4.5,
  buttonPlungerRadiusPx: 14,
  buttonCapRadiusPx: 8.5,
  switchRockerWidthPx: 32,
  switchRockerHeightPx: 20,
  switchRockerRxPx: 10,
  switchThumbRadiusPx: 6.5,
  ledLensRadiusPx: 12.5,
  ledHaloRadiusPx: 32,
  icCornerRadiusPx: 4,
  colorLedBezelRadiusPx: 24,
  colorLedLensRadiusPx: 18,
  colorLedHaloRadiusPx: 38,
  scopePipSizePx: 6,
  selectionCornerSizePx: 6,
  hitTolerancePx: 6,
} as const;

/** Dark Hardware CAD 24-bit RGB hex tokens synchronized 1:1 with `web/src/ui/styles/tokens.css`. */
export const RENDERER_COLORS = {
  white: 0xffffff,
  // Surfaces (tokens.css:3-8)
  backdrop: 0x0d1117,
  bodyFill: 0x161b22,
  panelSubtle: 0x1c2128,
  recessWell: 0x21262d,
  ctrlHover: 0x30363d,
  // Grid (tokens.css:12-13, Wireframe 05:27-28)
  gridMinorDot: 0x30363d,
  gridMajorLine: 0x21262d,
  // Component outlines & typography (tokens.css:14, 17-19)
  symbolStroke: 0xb1bac4,
  ledBezel: 0x484f58,
  labelPrimary: 0xe6edf3,
  labelSelected: 0x93c5fd,
  labelSecondary: 0x8b949e,
  labelIcPin: 0xb1bac4,
  // Digital logic signals (tokens.css:49-51)
  signalLow: 0x6e7681,
  signalHigh: 0x3b82f6,
  // Accents / Hover / Selection / Ghost / Marquee (tokens.css:22-27, Wireframe 05:33-48)
  accentPrimary: 0x2563eb,
  accentBright: 0x3b82f6,
  accentText: 0x93c5fd,
  wireHover: 0x93c5fd,
  wireSelectedCore: 0x93c5fd,
  wireSelectedGlow: 0x3b82f6,
  wirePreview: 0x3b82f6,
  waypointFill: 0x3b82f6,
  waypointStroke: 0xe6edf3,
  pinUnconnected: 0x8b949e,
  pinUnconnectedFill: 0x161b22,
  pinLowFill: 0x21262d,
  pinHighRing: 0x93c5fd,
  pinHoverStroke: 0x3b82f6,
  pinHoverFill: 0x2563eb,
  pinHoverDot: 0x93c5fd,
  selectionHandleFill: 0x3b82f6,
  selectionHandleBorder: 0x0d1117,
  // Semantic status: Danger / Warning / Success (tokens.css:30-46, Wireframe 05:45, 51)
  dangerBase: 0xdc2626,
  dangerBright: 0xf85149,
  dangerText: 0xfca5a5,
  warningBase: 0xd97706,
  warningBright: 0xf59e0b,
  warningText: 0xfcd34d,
  successBase: 0x16a34a,
  successBright: 0x22c55e,
  successText: 0x86efac,
  // Interactive actuators (Wireframe 05:52)
  actuatorIdleStroke: 0x6e7681,
  actuatorActiveStroke: 0x3b82f6,
  actuatorActiveFill: 0x2563eb,
  // Expanded catalog peripherals (`COMP-011`..`COMP-021`, `decision-log/005 §2.7`)
  colorLedUnlit: 0x1e2430,
  dividerStroke: 0x30363d,
  oledWellFill: 0x0d1117,
  badgeBg: 0x1c2128,
  scopePipOff: 0x484f58,
  // Visual organizational annotations (`REQ-EDIT-009`, `08-visual-annotations.md`)
  annoBoxFill: 0x161b22,
  annoBoxStroke: 0x6e7681,
  annoLabelDefault: 0xe6edf3,
  annoLabelSelected: 0x93c5fd,
  annoLabelPlaceholder: 0x8b949e,
} as const;

/** Alpha float tokens matching `docs/wireframes/05-renderer-theme-and-canvas-spec.md`. */
export const RENDERER_ALPHAS = {
  opaque: 1.0,
  gridMinorFull: 0.75,
  gridMinorMid: 0.35,
  gridMajorLine: 0.85,
  hoverFrameFill: 0.1,
  hoverFrameStroke: 0.9,
  selectionFrameFill: 0.08,
  selectionFrameStroke: 1.0,
  pinHoverFill: 0.22,
  wireHoverCore: 0.95,
  wireHoverHalo: 0.45,
  wireSelectedGlow: 0.38,
  wirePreview: 0.92,
  wireContentionGlow: 0.2,
  contentionPillFill: 0.24,
  ghostFill: 0.18,
  ghostStroke: 0.85,
  marqueeFill: 0.14,
  marqueeStroke: 0.95,
  warningBadgeFill: 0.22,
  actuatorActiveFill: 0.35,
  input8HoverFill: 0.14,
  ledLens: 1.0,
  ledHaloLit: 0.65,
  ledHaloUnlit: 0.0,
  ledSpecularLit: 0.85,
  ledSpecularUnlit: 0.25,
  annoBoxFill: 0.25,
  annoLabelPlaceholder: 0.65,
  annoResizePreviewFill: 0.08,
} as const;

/** Stroke, dash, and screen-space clamping constants (`05-renderer-theme-and-canvas-spec.md`). */
export const RENDERER_STROKES = {
  hoverFramePx: 1.5,
  hoverFrameOutsetPx: 3,
  selectionFramePx: 1.5,
  selectionFrameOutsetPx: 6,
  selectionFrameDash: [5, 3] as readonly [number, number],
  selectionHandleBorderPx: 1,
  pinDotStrokePx: 1.5,
  pinHoverRingStrokePx: 2,
  pinHoverDotRadiusPx: 3.5,
  wireMinScreenWidthPx: 1.25,
  wirePreviewDash: [5, 3] as readonly [number, number],
  waypointHalfDiagPx: 5,
  waypointStrokePx: 1.25,
  wireContentionDash: [6, 3] as readonly [number, number],
  contentionDriverPinRadiusPx: 3.5,
  contentionDriverRingRadiusPx: 7,
  contentionDriverRingStrokePx: 1.5,
  ghostStrokePx: 1.5,
  ghostDash: [5, 3] as readonly [number, number],
  marqueeStrokePx: 1.5,
  warningBadgeStrokePx: 1,
  warningBadgeRxPx: 3,
  actuatorZoneDash: [3, 2] as readonly [number, number],
  ledSpecularRadiusPx: 3.5,
  colorLedSpecularRadiusPx: 4.5,
  qBarOverbarPx: 1.25,
  clkChevronStrokePx: 1.75,
  selectionHandleMinScreenPx: 5,
  pinSnapMinScreenPx: 10,
  annoBoxStrokePx: 1.5,
  annoBoxDash: [6, 4] as readonly [number, number],
  annoBoxCornerRadiusPx: 4,
} as const;

export interface RendererLedColorPair {
  readonly lit: number;
  readonly unlit: number;
}

/** Numeric `0xRRGGBB` LED palette matching `LED_COLOR_TOKENS` in `web/src/core/catalog.ts`. */
export const RENDERER_LED_COLORS: Readonly<Record<LedColor, RendererLedColorPair>> = {
  red: { lit: 0xff2e4c, unlit: 0x3d1018 },
  green: { lit: 0x22ff66, unlit: 0x0e3b1d },
  yellow: { lit: 0xffd426, unlit: 0x3d330d },
  blue: { lit: 0x2ea8ff, unlit: 0x0e2a40 },
};

/** Typography tokens synchronized with `tokens.css` & `05-renderer-theme-and-canvas-spec.md`. */
export const RENDERER_TYPOGRAPHY = {
  fontSans:
    'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  fontMono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
  primaryLabelSizePx: 11,
  primaryLabelWeight: '600',
  secondaryLabelSizePx: 9,
  secondaryLabelWeight: '500',
  badgeLabelSizePx: 10,
  badgeLabelWeight: '700',
  byteReadoutSizePx: 12,
  byteReadoutWeight: '700',
  badgeMicroSizePx: 8,
  badgeMicroWeight: '700',
  labelMarginDefaultPx: 8,
  labelMarginSelectedPx: 12,
  labelMarginLedPx: 14,
  annoBoxHeaderSizePx: 11,
  annoBoxHeaderWeight: '600',
  annoLabelSizes: {
    sm: 12,
    md: 14,
    lg: 18,
  } as const,
} as const;
