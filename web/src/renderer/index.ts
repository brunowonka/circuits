/** PixiJS v8 schematic & hardware canvas renderer module boundary (`ARCH-005`, Phase 3). */
export const RENDERER_TARGET_FPS = 60 as const;

export {
  RENDERER_ALPHAS,
  RENDERER_COLORS,
  RENDERER_LED_COLORS,
  RENDERER_METRICS,
  RENDERER_STROKES,
  RENDERER_TYPOGRAPHY,
  UNIT_PX,
  type RendererLedColorPair,
} from './theme';

export {
  DEFAULT_CAMERA_ZOOM,
  EMPTY_FIT_CAMERA,
  FIT_COMPONENT_MARGIN_PX,
  FIT_MAX_ZOOM,
  FIT_MIN_ZOOM,
  FIT_PADDING,
  MAX_CAMERA_ZOOM,
  MIN_CAMERA_ZOOM,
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
  type CameraLodState,
  type CameraLodTier,
  type CameraState,
  type FitPadding,
  type ViewportSize,
  type WorldPoint,
  type WorldRect,
} from './camera';

export {
  distanceToSegment,
  getComponentLabelAnchor,
  getComponentWorldBounds,
  getInnerActuatorBounds,
  getInnerActuatorZones,
  getPinHitRadiusWorld,
  getRotatedFootprint,
  getWireHitToleranceWorld,
  hitTestCanvasPoint,
  marqueeSelect,
  normalizeWorldRect,
  pointInActuatorZone,
  resolveWireSnapTarget,
  segmentIntersectsRect,
  transformLocalPoint,
  type ActuatorHitZone,
  type ActuatorZoneId,
  type CanvasHitResult,
  type ComponentLabelAnchor,
  type MarqueeSelectionResult,
  type TaggedActuatorHitZone,
  type WireSnapTarget,
} from './hitTest';

export {
  createRendererAssets,
  destroyRendererAssets,
  getOrCreateCustomIcBodyContext,
  type RendererAssets,
} from './assets';

export {
  SchematicScene,
  computeGridLod,
  diffIdKeys,
  resolveSignalLevel,
  resolveWireVisualState,
  type GridLodState,
  type SceneSyncInput,
  type WireVisualState,
} from './SchematicScene';

export {
  DRAG_THRESHOLD_SCREEN_PX,
  createCanvasInteractionController,
  type CanvasInteractionController,
  type DragPreviewState,
  type GhostPreviewState,
  type InteractionContext,
  type InteractionCursor,
  type InteractionEffect,
  type InteractionHoverState,
  type InteractionMode,
  type InteractionSnapshot,
  type KeyInputEvent,
  type PointerInputEvent,
  type RendererToolMode,
  type WheelInputEvent,
  type WiringPreviewState,
} from './interaction';

export {
  PixiSchematicRenderer,
  type LiveSignalSnapshot,
  type PixiApplicationLike,
  type PixiSchematicRendererOptions,
  type RendererLifecycle,
  type SchematicRendererCallbacks,
  type SchematicRendererState,
} from './PixiSchematicRenderer';
