import {
  type ComponentId,
  type ComponentTypeId,
  type CustomIcRegistry,
  type GridPoint,
  type GridX,
  type GridY,
  type OrientationPreference,
  type PlacedComponent,
  type RotationDeg,
  type RubberBandPlan,
  type SchematicDocument,
  type WireId,
  asGridX,
  asGridY,
  asWireId,
  buildManhattanPath,
  computeRubberBandPlan,
  getComponentDescriptor,
  isAnnotationTypeId,
  isNoteAnnotationTypeId,
  isResizableAnnotationTypeId,
} from '../core';
import {
  type CameraState,
  type ViewportSize,
  type WorldRect,
  clampZoom,
  computeWheelNextZoomPercent,
  percentToZoom,
  screenToWorld,
  zoomAtPoint,
  zoomToPercent,
} from './camera';
import {
  type ActuatorZoneId,
  type PinnedHudHitResult,
  type ResizeCorner,
  type WireSnapTarget,
  clampAnnotationBoxDim,
  getAnnotationBoxGridSize,
  getComponentWorldBounds,
  getRotatedFootprint,
  hitTestCanvasPoint,
  hitTestPinnedHudPoint,
  marqueeSelect,
  normalizeWorldRect,
  resolveWireSnapTarget,
} from './hitTest';
import { PINNED_HUD_LAYOUT, UNIT_PX } from './theme';

export const DRAG_THRESHOLD_SCREEN_PX = 4 as const;

const BUTTON_LEFT = 0;
const BUTTON_MIDDLE = 1;
const BUTTON_RIGHT = 2;

export type RendererToolMode = 'select' | 'wire' | 'pan';

export type InteractionMode =
  | 'idle'
  | 'panning'
  | 'marquee'
  | 'dragging-components'
  | 'resizing-annotation'
  | 'wiring'
  | 'pressing-button'
  | 'placing-ghost';

export type InteractionCursor =
  | 'default'
  | 'pointer'
  | 'grab'
  | 'grabbing'
  | 'crosshair'
  | 'move'
  | 'nwse-resize'
  | 'nesw-resize';

export interface InteractionContext {
  readonly schematic: SchematicDocument;
  readonly customIcs?: CustomIcRegistry;
  readonly toolMode: RendererToolMode;
  readonly armedComponentTypeId: ComponentTypeId | null;
  readonly ghostRotation: RotationDeg;
  readonly selectedComponentIds: readonly ComponentId[];
  readonly selectedWireIds: readonly WireId[];
  readonly snapToGrid: boolean;
  readonly readOnly: boolean;
  readonly camera: CameraState;
  readonly viewport: ViewportSize;
  readonly pinnedEnabled?: boolean;
  readonly hudTopInset?: number;
}

export interface PointerInputEvent {
  readonly pointerId: number;
  readonly button: number;
  readonly screenX: number;
  readonly screenY: number;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly detail?: number;
}

export interface WheelInputEvent {
  readonly screenX: number;
  readonly screenY: number;
  readonly deltaY: number;
}

export interface KeyInputEvent {
  readonly key: string;
  readonly code?: string;
}

export type InteractionEffect =
  | { readonly type: 'camera-changed'; readonly camera: CameraState }
  | {
      readonly type: 'zoom-percent-changed';
      readonly zoomPercent: number;
      readonly camera: CameraState;
    }
  | {
      readonly type: 'select';
      readonly componentIds: readonly ComponentId[];
      readonly wireIds: readonly WireId[];
    }
  | { readonly type: 'clear-selection' }
  | {
      readonly type: 'place-component';
      readonly typeId: ComponentTypeId;
      readonly x: GridX;
      readonly y: GridY;
      readonly rotation: RotationDeg;
    }
  | { readonly type: 'cancel-armed-placement' }
  | {
      readonly type: 'move-components-rubberband';
      readonly componentIds: readonly ComponentId[];
      readonly dx: number;
      readonly dy: number;
    }
  | {
      readonly type: 'commit-wire-route';
      readonly points: readonly GridPoint[];
    }
  | { readonly type: 'press-button'; readonly componentId: ComponentId }
  | { readonly type: 'release-button'; readonly componentId: ComponentId }
  | { readonly type: 'toggle-switch'; readonly componentId: ComponentId }
  | {
      readonly type: 'step-byte-input';
      readonly componentId: ComponentId;
      readonly delta: 1 | -1;
    }
  | {
      readonly type: 'resize-annotation-box';
      readonly componentId: ComponentId;
      readonly x: GridX;
      readonly y: GridY;
      readonly width: number;
      readonly height: number;
    }
  | { readonly type: 'open-memory-detail'; readonly componentId: ComponentId }
  | { readonly type: 'open-note-editor'; readonly componentId: ComponentId }
  | {
      readonly type: 'toggle-ascii-capture';
      readonly componentId: ComponentId;
    };

export interface InteractionHoverState {
  readonly kind: 'none' | 'component' | 'pin' | 'wire' | 'inner-actuator' | 'resize-handle';
  readonly componentId?: ComponentId;
  readonly wireId?: WireId;
  readonly pinName?: string;
  readonly pinWorldX?: number;
  readonly pinWorldY?: number;
  readonly actuatorId?: ActuatorZoneId;
  readonly corner?: ResizeCorner;
  readonly isHud?: boolean;
}

export interface DragPreviewState {
  readonly componentIds: readonly ComponentId[];
  readonly visualOffsetX: number;
  readonly visualOffsetY: number;
  readonly landingGridDx: number;
  readonly landingGridDy: number;
  readonly showLandingOutline: boolean;
  readonly rubberBandPlan: RubberBandPlan | null;
}

export interface WiringPreviewState {
  readonly start: GridPoint;
  readonly currentEnd: GridPoint;
  readonly waypoints: readonly GridPoint[];
  readonly previewPoints: readonly GridPoint[];
  readonly snapTarget: WireSnapTarget;
  readonly orientation: OrientationPreference;
}

export interface GhostPreviewState {
  readonly typeId: ComponentTypeId;
  readonly rotation: RotationDeg;
  readonly visualWorldX: number;
  readonly visualWorldY: number;
  readonly landingGridX: GridX;
  readonly landingGridY: GridY;
  readonly showLandingOutline: boolean;
}

export interface ResizePreviewState {
  readonly componentId: ComponentId;
  readonly corner: ResizeCorner;
  readonly x: GridX;
  readonly y: GridY;
  readonly width: number;
  readonly height: number;
}

export interface InteractionSnapshot {
  readonly mode: InteractionMode;
  readonly cursor: InteractionCursor;
  readonly hover: InteractionHoverState;
  readonly marqueeRect: WorldRect | null;
  readonly dragPreview: DragPreviewState | null;
  readonly resizePreview?: ResizePreviewState | null;
  readonly wiringPreview: WiringPreviewState | null;
  readonly ghostPreview: GhostPreviewState | null;
  readonly pressedActuator?: {
    readonly componentId: ComponentId;
    readonly actuatorId: ActuatorZoneId;
  } | null;
}

interface InternalPanState {
  readonly pointerId: number;
  readonly button: number;
  readonly startScreenX: number;
  readonly startScreenY: number;
  readonly lastScreenX: number;
  readonly lastScreenY: number;
  readonly movedBeyondThreshold: boolean;
  readonly openableNoteId: ComponentId | null;
}

interface InternalMarqueeState {
  readonly pointerId: number;
  readonly startScreenX: number;
  readonly startScreenY: number;
  readonly startWorldX: number;
  readonly startWorldY: number;
  readonly currentWorldX: number;
  readonly currentWorldY: number;
  readonly thresholdExceeded: boolean;
  readonly additive: boolean;
}

interface InternalDragState {
  readonly pointerId: number;
  readonly componentIds: readonly ComponentId[];
  readonly openableMemoryId: ComponentId | null;
  readonly openableNoteId: ComponentId | null;
  readonly interruptedByPan: boolean;
  readonly startScreenX: number;
  readonly startScreenY: number;
  readonly startWorldX: number;
  readonly startWorldY: number;
  readonly thresholdExceeded: boolean;
  readonly pendingAdditiveDeselectId: ComponentId | null;
  readonly visualOffsetX: number;
  readonly visualOffsetY: number;
  readonly gridDx: number;
  readonly gridDy: number;
  readonly lastPlanDx: number;
  readonly lastPlanDy: number;
  readonly rubberBandPlan: RubberBandPlan | null;
}

interface InternalWiringState {
  readonly start: GridPoint;
  readonly currentEnd: GridPoint;
  readonly waypoints: readonly GridPoint[];
  readonly orientation: OrientationPreference;
  readonly snapTarget: WireSnapTarget;
  readonly activePointerId: number | null;
  readonly pressStartScreenX: number;
  readonly pressStartScreenY: number;
  readonly dragMovedBeyondThreshold: boolean;
}

interface InternalResizeState {
  readonly pointerId: number;
  readonly componentId: ComponentId;
  readonly corner: ResizeCorner;
  readonly origX: GridX;
  readonly origY: GridY;
  readonly origW: number;
  readonly origH: number;
  readonly startWorldX: number;
  readonly startWorldY: number;
  readonly currentX: GridX;
  readonly currentY: GridY;
  readonly currentW: number;
  readonly currentH: number;
}

export interface CanvasInteractionController {
  updateContext(nextCtx: InteractionContext): InteractionEffect[];
  handlePointerDown(ev: PointerInputEvent): InteractionEffect[];
  handlePointerMove(ev: PointerInputEvent): InteractionEffect[];
  handlePointerUp(ev: PointerInputEvent, outside?: boolean): InteractionEffect[];
  handleDoubleClick(ev: PointerInputEvent): InteractionEffect[];
  handlePointerCancel(ev: PointerInputEvent): InteractionEffect[];
  handleWheel(ev: WheelInputEvent): InteractionEffect[];
  handleKeyDown(ev: KeyInputEvent): InteractionEffect[];
  toggleWiringOrientation(): InteractionSnapshot;
  handleWindowBlur(): InteractionEffect[];
  dispose(): InteractionEffect[];
  getSnapshot(): InteractionSnapshot;
}

const NO_HOVER: InteractionHoverState = { kind: 'none' };

function samePoint(a: GridPoint, b: GridPoint): boolean {
  return a.x === b.x && a.y === b.y;
}

function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

function resizeCursorForCorner(corner: ResizeCorner): InteractionCursor {
  return corner === 'nw' || corner === 'se' ? 'nwse-resize' : 'nesw-resize';
}

function computeResizedBoxGeometry(
  r: InternalResizeState,
  gridDx: number,
  gridDy: number,
): {
  readonly x: GridX;
  readonly y: GridY;
  readonly width: number;
  readonly height: number;
} {
  const anchorRight = r.origX + r.origW;
  const anchorBottom = r.origY + r.origH;
  const deltaW = r.corner === 'ne' || r.corner === 'se' ? gridDx : -gridDx;
  const deltaH = r.corner === 'sw' || r.corner === 'se' ? gridDy : -gridDy;
  const width = clampAnnotationBoxDim(r.origW + deltaW, r.origW);
  const height = clampAnnotationBoxDim(r.origH + deltaH, r.origH);
  const rawX = r.corner === 'nw' || r.corner === 'sw' ? anchorRight - width : r.origX;
  const rawY = r.corner === 'nw' || r.corner === 'ne' ? anchorBottom - height : r.origY;
  return {
    x: asGridX(normalizeZero(rawX)),
    y: asGridY(normalizeZero(rawY)),
    width,
    height,
  };
}

export function createCanvasInteractionController(
  initialContext: InteractionContext,
): CanvasInteractionController {
  let ctx: InteractionContext = initialContext;
  let panState: InternalPanState | null = null;
  let marqueeState: InternalMarqueeState | null = null;
  let dragState: InternalDragState | null = null;
  let resizeState: InternalResizeState | null = null;
  let wiringState: InternalWiringState | null = null;
  let suspendedWiringState: InternalWiringState | null = null;
  let pressingButton: {
    readonly pointerId: number;
    readonly componentId: ComponentId;
    readonly fromHud?: boolean;
  } | null = null;
  let pressedActuator: {
    readonly pointerId: number;
    readonly componentId: ComponentId;
    readonly actuatorId: ActuatorZoneId;
    readonly fromHud?: boolean;
  } | null = null;
  let hudCardClickPending: {
    readonly pointerId: number;
    readonly componentId: ComponentId;
  } | null = null;
  let swallowedPointerId: number | null = null;
  let suppressNextDoubleClick = false;
  let preferredOrientation: OrientationPreference = 'horizontal-first';
  let hoverState: InteractionHoverState = NO_HOVER;
  let lastPointerScreen: { readonly x: number; readonly y: number } | null = null;

  const isPinnedEnabled = (): boolean => ctx.pinnedEnabled ?? true;
  const getHudTopInset = (): number => ctx.hudTopInset ?? PINNED_HUD_LAYOUT.marginTop;
  const hitHudAtScreen = (screenX: number, screenY: number): PinnedHudHitResult | null =>
    hitTestPinnedHudPoint(
      screenX,
      screenY,
      ctx.schematic,
      ctx.viewport,
      isPinnedEnabled(),
      ctx.selectedComponentIds,
      getHudTopInset(),
    );

  const panCameraToComponent = (comp: PlacedComponent): CameraState => {
    const bounds = getComponentWorldBounds(comp, ctx.customIcs);
    const worldCx = (bounds.minX + bounds.maxX) / 2;
    const worldCy = (bounds.minY + bounds.maxY) / 2;
    return {
      panX: ctx.viewport.width / 2 - worldCx * ctx.camera.zoom,
      panY: ctx.viewport.height / 2 - worldCy * ctx.camera.zoom,
      zoom: ctx.camera.zoom,
    };
  };

  const buildRubberBandPreview = (
    componentIds: readonly ComponentId[],
    dx: number,
    dy: number,
  ): RubberBandPlan | null => {
    if (dx === 0 && dy === 0) {
      return null;
    }
    let counter = 0;
    return computeRubberBandPlan(ctx.schematic, componentIds, dx, dy, ctx.customIcs, () => {
      counter += 1;
      return asWireId(`__rb_preview_${counter}`);
    });
  };

  const computeGhostPreview = (): GhostPreviewState | null => {
    if (
      ctx.readOnly ||
      ctx.armedComponentTypeId === null ||
      ctx.toolMode === 'pan' ||
      panState !== null ||
      lastPointerScreen === null
    ) {
      return null;
    }
    if (hitHudAtScreen(lastPointerScreen.x, lastPointerScreen.y) !== null) {
      return null;
    }
    const world = screenToWorld(lastPointerScreen.x, lastPointerScreen.y, ctx.camera);
    const desc = getComponentDescriptor(ctx.armedComponentTypeId, ctx.customIcs);
    const effectiveRotation: RotationDeg = isAnnotationTypeId(ctx.armedComponentTypeId)
      ? 0
      : ctx.ghostRotation;
    const fp = getRotatedFootprint(desc ?? { gridWidth: 2, gridHeight: 2 }, effectiveRotation);
    // Align component center or top-left cleanly so landing grid matches Math.round
    const rawGridX = world.x / UNIT_PX - fp.gridWidth / 2;
    const rawGridY = world.y / UNIT_PX - fp.gridHeight / 2;
    const landingGridX = asGridX(Math.round(rawGridX));
    const landingGridY = asGridY(Math.round(rawGridY));

    return {
      typeId: ctx.armedComponentTypeId,
      rotation: effectiveRotation,
      visualWorldX: ctx.snapToGrid ? landingGridX * UNIT_PX : rawGridX * UNIT_PX,
      visualWorldY: ctx.snapToGrid ? landingGridY * UNIT_PX : rawGridY * UNIT_PX,
      landingGridX,
      landingGridY,
      showLandingOutline: !ctx.snapToGrid,
    };
  };

  const releaseActiveButtonIfAny = (effects: InteractionEffect[]): void => {
    if (pressingButton !== null) {
      const id = pressingButton.componentId;
      pressingButton = null;
      effects.push({ type: 'release-button', componentId: id });
    }
  };

  const hitMemoryBodyForOpen = (ev: PointerInputEvent): ComponentId | null => {
    if (
      ctx.readOnly ||
      ctx.toolMode !== 'select' ||
      ctx.armedComponentTypeId !== null ||
      panState !== null ||
      ev.button !== BUTTON_LEFT ||
      Boolean(ev.shiftKey) ||
      Boolean(ev.ctrlKey) ||
      Boolean(ev.metaKey)
    ) {
      return null;
    }
    const world = screenToWorld(ev.screenX, ev.screenY, ctx.camera);
    const hit = hitTestCanvasPoint(
      world.x,
      world.y,
      ctx.schematic,
      ctx.camera.zoom,
      ctx.customIcs,
      {
        selectedComponentIds: ctx.selectedComponentIds,
        readOnly: ctx.readOnly,
      },
    );
    if (hit?.kind === 'component' && hit.component.typeId === 'mem_rw_64k') {
      return hit.component.id;
    }
    return null;
  };

  const hitNoteBodyForOpen = (ev: PointerInputEvent): ComponentId | null => {
    if (
      ctx.toolMode !== 'select' ||
      ctx.armedComponentTypeId !== null ||
      panState !== null ||
      ev.button !== BUTTON_LEFT ||
      Boolean(ev.shiftKey) ||
      Boolean(ev.ctrlKey) ||
      Boolean(ev.metaKey)
    ) {
      return null;
    }
    const world = screenToWorld(ev.screenX, ev.screenY, ctx.camera);
    const hit = hitTestCanvasPoint(
      world.x,
      world.y,
      ctx.schematic,
      ctx.camera.zoom,
      ctx.customIcs,
      {
        selectedComponentIds: ctx.selectedComponentIds,
        readOnly: ctx.readOnly,
      },
    );
    if (hit?.kind === 'component' && isNoteAnnotationTypeId(hit.component.typeId)) {
      return hit.component.id;
    }
    return null;
  };

  const updateHoverAtScreen = (screenX: number, screenY: number): void => {
    if (ctx.readOnly || ctx.toolMode === 'pan' || panState !== null) {
      hoverState = NO_HOVER;
      return;
    }
    const hudHit = hitHudAtScreen(screenX, screenY);
    if (hudHit !== null) {
      if (ctx.armedComponentTypeId !== null) {
        hoverState = NO_HOVER;
        return;
      }
      if (ctx.toolMode === 'wire') {
        if (hudHit.kind === 'inner-actuator' && wiringState === null) {
          hoverState = {
            kind: 'inner-actuator',
            componentId: hudHit.component.id,
            actuatorId: hudHit.actuatorId,
            isHud: true,
          };
        } else {
          hoverState = NO_HOVER;
        }
        return;
      }
      if (hudHit.kind === 'inner-actuator') {
        hoverState = {
          kind: 'inner-actuator',
          componentId: hudHit.component.id,
          actuatorId: hudHit.actuatorId,
          isHud: true,
        };
      } else {
        hoverState = {
          kind: 'component',
          componentId: hudHit.component.id,
          isHud: true,
        };
      }
      return;
    }
    const world = screenToWorld(screenX, screenY, ctx.camera);
    if (ctx.toolMode === 'wire' && ctx.armedComponentTypeId === null) {
      const snap = resolveWireSnapTarget(
        world.x,
        world.y,
        ctx.schematic,
        ctx.camera.zoom,
        ctx.customIcs,
      );
      if (snap.kind === 'pin') {
        hoverState = {
          kind: 'pin',
          componentId: snap.componentId,
          pinName: snap.pinName,
          pinWorldX: snap.worldX,
          pinWorldY: snap.worldY,
        };
      } else if (snap.kind === 'wire') {
        hoverState = { kind: 'wire', wireId: snap.wireId };
      } else if (wiringState === null) {
        const worldHit = hitTestCanvasPoint(
          world.x,
          world.y,
          ctx.schematic,
          ctx.camera.zoom,
          ctx.customIcs,
          {
            selectedComponentIds: ctx.selectedComponentIds,
            readOnly: ctx.readOnly,
          },
        );
        if (
          worldHit !== null &&
          worldHit.kind === 'inner-actuator' &&
          worldHit.component.typeId === 'io_ascii_input'
        ) {
          hoverState = {
            kind: 'inner-actuator',
            componentId: worldHit.component.id,
            ...(worldHit.actuatorId !== undefined ? { actuatorId: worldHit.actuatorId } : {}),
          };
        } else {
          hoverState = NO_HOVER;
        }
      } else {
        hoverState = NO_HOVER;
      }
      return;
    }

    if (ctx.armedComponentTypeId !== null) {
      hoverState = NO_HOVER;
      return;
    }

    const hit = hitTestCanvasPoint(
      world.x,
      world.y,
      ctx.schematic,
      ctx.camera.zoom,
      ctx.customIcs,
      {
        selectedComponentIds: ctx.selectedComponentIds,
        readOnly: ctx.readOnly,
      },
    );
    if (hit === null) {
      hoverState = NO_HOVER;
    } else if (hit.kind === 'resize-handle') {
      hoverState = {
        kind: 'resize-handle',
        componentId: hit.component.id,
        corner: hit.corner,
      };
    } else if (hit.kind === 'inner-actuator') {
      hoverState = {
        kind: 'inner-actuator',
        componentId: hit.component.id,
        ...(hit.actuatorId !== undefined ? { actuatorId: hit.actuatorId } : {}),
      };
    } else if (hit.kind === 'pin') {
      hoverState = {
        kind: 'pin',
        componentId: hit.component.id,
        pinName: hit.pin.name,
        pinWorldX: hit.worldX,
        pinWorldY: hit.worldY,
      };
    } else if (hit.kind === 'component') {
      hoverState = { kind: 'component', componentId: hit.component.id };
    } else if (hit.kind === 'hud-component') {
      hoverState = {
        kind: 'component',
        componentId: hit.component.id,
        isHud: true,
      };
    } else {
      hoverState = { kind: 'wire', wireId: hit.wire.id };
    }
  };

  const getCursor = (mode: InteractionMode): InteractionCursor => {
    if (mode === 'panning') return 'grabbing';
    if (ctx.readOnly || ctx.toolMode === 'pan') return 'grab';
    if (mode === 'resizing-annotation' && resizeState !== null) {
      return resizeCursorForCorner(resizeState.corner);
    }
    if (mode === 'dragging-components') return 'move';
    if (mode !== 'wiring' && hoverState.kind === 'inner-actuator') return 'pointer';
    if (mode === 'wiring' || mode === 'placing-ghost' || ctx.toolMode === 'wire') {
      return 'crosshair';
    }
    if (hoverState.kind === 'resize-handle' && hoverState.corner !== undefined) {
      return resizeCursorForCorner(hoverState.corner);
    }
    if (hoverState.kind === 'inner-actuator' || hoverState.kind === 'wire') {
      return 'pointer';
    }
    if (hoverState.kind === 'component' && hoverState.isHud === true) {
      return 'pointer';
    }
    if (hoverState.kind === 'component' || hoverState.kind === 'pin') {
      return 'move';
    }
    return 'default';
  };

  const getSnapshot = (): InteractionSnapshot => {
    let mode: InteractionMode = 'idle';
    if (panState !== null) {
      mode = 'panning';
    } else if (pressingButton !== null) {
      mode = 'pressing-button';
    } else if (resizeState !== null) {
      mode = 'resizing-annotation';
    } else if (dragState !== null) {
      mode = 'dragging-components';
    } else if (marqueeState !== null) {
      mode = 'marquee';
    } else if (wiringState !== null) {
      mode = 'wiring';
    } else if (!ctx.readOnly && ctx.toolMode !== 'pan' && ctx.armedComponentTypeId !== null) {
      mode = 'placing-ghost';
    }

    const marqueeRect = marqueeState?.thresholdExceeded
      ? normalizeWorldRect({
          minX: marqueeState.startWorldX,
          minY: marqueeState.startWorldY,
          maxX: marqueeState.currentWorldX,
          maxY: marqueeState.currentWorldY,
        })
      : null;

    const dragPreview: DragPreviewState | null = dragState?.thresholdExceeded
      ? {
          componentIds: dragState.componentIds,
          visualOffsetX: dragState.visualOffsetX,
          visualOffsetY: dragState.visualOffsetY,
          landingGridDx: dragState.gridDx,
          landingGridDy: dragState.gridDy,
          showLandingOutline: !ctx.snapToGrid,
          rubberBandPlan: dragState.rubberBandPlan,
        }
      : null;

    const wiringPreview: WiringPreviewState | null =
      wiringState !== null
        ? {
            start: wiringState.start,
            currentEnd: wiringState.currentEnd,
            waypoints: wiringState.waypoints,
            previewPoints: buildManhattanPath(
              wiringState.start,
              wiringState.currentEnd,
              wiringState.waypoints,
              wiringState.orientation,
            ),
            snapTarget: wiringState.snapTarget,
            orientation: wiringState.orientation,
          }
        : null;

    const resizePreview: ResizePreviewState | null =
      resizeState !== null
        ? {
            componentId: resizeState.componentId,
            corner: resizeState.corner,
            x: resizeState.currentX,
            y: resizeState.currentY,
            width: resizeState.currentW,
            height: resizeState.currentH,
          }
        : null;

    return {
      mode,
      cursor: getCursor(mode),
      hover: hoverState,
      marqueeRect,
      dragPreview,
      resizePreview,
      wiringPreview,
      ghostPreview: mode === 'placing-ghost' ? computeGhostPreview() : null,
      pressedActuator:
        pressedActuator !== null
          ? {
              componentId: pressedActuator.componentId,
              actuatorId: pressedActuator.actuatorId,
            }
          : null,
    };
  };

  const commitWiringRoute = (w: InternalWiringState, effects: InteractionEffect[]): void => {
    const points = buildManhattanPath(w.start, w.currentEnd, w.waypoints, w.orientation);
    if (points.length >= 2) {
      effects.push({ type: 'commit-wire-route', points });
    }
    wiringState = null;
    suspendedWiringState = null;
  };

  return {
    updateContext(nextCtx: InteractionContext): InteractionEffect[] {
      const effects: InteractionEffect[] = [];
      const prevCtx = ctx;
      ctx = nextCtx;

      if (pressingButton !== null) {
        const comp = nextCtx.schematic.components.find((c) => c.id === pressingButton?.componentId);
        const hudValid =
          !pressingButton.fromHud ||
          ((nextCtx.pinnedEnabled ?? true) && comp?.params.pinned === true);
        const stillExists = !nextCtx.readOnly && comp !== undefined && hudValid;
        if (!stillExists) {
          const orphanPointerId = pressingButton.pointerId;
          releaseActiveButtonIfAny(effects);
          swallowedPointerId = orphanPointerId;
          suppressNextDoubleClick = true;
        }
      }

      if (pressedActuator !== null) {
        const comp = nextCtx.schematic.components.find(
          (c) => c.id === pressedActuator?.componentId,
        );
        const hudValid =
          !pressedActuator.fromHud ||
          ((nextCtx.pinnedEnabled ?? true) && comp?.params.pinned === true);
        const stillExists =
          !nextCtx.readOnly &&
          nextCtx.toolMode === prevCtx.toolMode &&
          nextCtx.armedComponentTypeId === null &&
          comp !== undefined &&
          hudValid;
        if (!stillExists) {
          pressedActuator = null;
        }
      }

      if (hudCardClickPending !== null) {
        const hudValid =
          !nextCtx.readOnly &&
          nextCtx.toolMode === 'select' &&
          nextCtx.armedComponentTypeId === null &&
          (nextCtx.pinnedEnabled ?? true) &&
          nextCtx.schematic.components.some(
            (c) => c.id === hudCardClickPending?.componentId && c.params.pinned === true,
          );
        if (!hudValid) {
          hudCardClickPending = null;
        }
      }

      if (nextCtx.readOnly) {
        marqueeState = null;
        dragState = null;
        resizeState = null;
        wiringState = null;
        suspendedWiringState = null;
        pressedActuator = null;
        hudCardClickPending = null;
        swallowedPointerId = null;
        hoverState = NO_HOVER;
        return effects;
      }

      if (resizeState !== null) {
        const stillValid =
          nextCtx.toolMode === 'select' &&
          nextCtx.armedComponentTypeId === null &&
          nextCtx.selectedComponentIds.length === 1 &&
          nextCtx.selectedComponentIds[0] === resizeState.componentId &&
          nextCtx.schematic.components.some(
            (c) => c.id === resizeState?.componentId && isResizableAnnotationTypeId(c.typeId),
          );
        if (!stillValid) {
          resizeState = null;
        }
      }

      if (nextCtx.armedComponentTypeId !== null) {
        wiringState = null;
        suspendedWiringState = null;
      }

      if (nextCtx.toolMode === 'pan') {
        if (wiringState !== null && suspendedWiringState === null) {
          suspendedWiringState = wiringState;
          wiringState = null;
        }
      } else if (nextCtx.toolMode === 'wire') {
        if (wiringState === null && suspendedWiringState !== null && panState === null) {
          wiringState = suspendedWiringState;
          suspendedWiringState = null;
        }
      } else {
        // toolMode === 'select'
        wiringState = null;
        suspendedWiringState = null;
      }

      return effects;
    },

    handlePointerDown(ev: PointerInputEvent): InteractionEffect[] {
      const effects: InteractionEffect[] = [];
      suppressNextDoubleClick = false;
      lastPointerScreen = { x: ev.screenX, y: ev.screenY };

      // Middle mouse button always pans in any mode, preserving suspended wiring
      if (ev.button === BUTTON_MIDDLE) {
        if (wiringState !== null && suspendedWiringState === null) {
          suspendedWiringState = wiringState;
          wiringState = null;
        }
        if (dragState !== null) {
          dragState = { ...dragState, interruptedByPan: true };
        }
        panState = {
          pointerId: ev.pointerId,
          button: ev.button,
          startScreenX: ev.screenX,
          startScreenY: ev.screenY,
          lastScreenX: ev.screenX,
          lastScreenY: ev.screenY,
          movedBeyondThreshold: false,
          openableNoteId: null,
        };
        return effects;
      }

      // Right click cancels active/suspended wiring, armed placement, drag, resize, or marquee
      if (ev.button === BUTTON_RIGHT) {
        if (wiringState !== null || suspendedWiringState !== null) {
          wiringState = null;
          suspendedWiringState = null;
          suppressNextDoubleClick = true;
          return effects;
        }
        if (dragState !== null || marqueeState !== null || resizeState !== null) {
          dragState = null;
          marqueeState = null;
          resizeState = null;
          suppressNextDoubleClick = true;
          return effects;
        }
        if (!ctx.readOnly && ctx.armedComponentTypeId !== null) {
          effects.push({ type: 'cancel-armed-placement' });
          return effects;
        }
        return effects;
      }

      if (ev.button !== BUTTON_LEFT) {
        return effects;
      }

      if (panState !== null) {
        suppressNextDoubleClick = true;
        return effects;
      }

      // Clear any stale swallowed pointer/actuator state from a missed pointerup
      swallowedPointerId = null;
      pressedActuator = null;
      hudCardClickPending = null;

      // ReadOnly Mode A2 or Pan tool (including Space-pan) -> left-drag pans
      if (ctx.readOnly || ctx.toolMode === 'pan') {
        if (dragState !== null) {
          dragState = { ...dragState, interruptedByPan: true };
        }
        panState = {
          pointerId: ev.pointerId,
          button: ev.button,
          startScreenX: ev.screenX,
          startScreenY: ev.screenY,
          lastScreenX: ev.screenX,
          lastScreenY: ev.screenY,
          movedBeyondThreshold: false,
          openableNoteId: ctx.readOnly ? hitNoteBodyForOpen(ev) : null,
        };
        return effects;
      }

      // Corner-anchored Pinned HUD priority across placement, wire, and select modes
      const hudHit = hitHudAtScreen(ev.screenX, ev.screenY);

      // Ghost placement mode (block placement behind HUD cards)
      if (ctx.armedComponentTypeId !== null) {
        if (hudHit !== null) {
          swallowedPointerId = ev.pointerId;
          suppressNextDoubleClick = true;
          return effects;
        }
        const ghost = computeGhostPreview();
        if (ghost !== null) {
          effects.push({
            type: 'place-component',
            typeId: ghost.typeId,
            x: ghost.landingGridX,
            y: ghost.landingGridY,
            rotation: ghost.rotation,
          });
          swallowedPointerId = ev.pointerId;
        }
        return effects;
      }

      const dispatchHudActuator = (
        hit: Extract<PinnedHudHitResult, { readonly kind: 'inner-actuator' }>,
      ): void => {
        if (hit.component.typeId === 'io_button') {
          pressingButton = {
            pointerId: ev.pointerId,
            componentId: hit.component.id,
            fromHud: true,
          };
          effects.push({ type: 'press-button', componentId: hit.component.id });
        } else if (hit.component.typeId === 'io_switch') {
          swallowedPointerId = ev.pointerId;
          effects.push({
            type: 'toggle-switch',
            componentId: hit.component.id,
          });
        } else if (hit.component.typeId === 'io_input_8') {
          const actuatorId: ActuatorZoneId =
            hit.actuatorId === 'input8-dec' ? 'input8-dec' : 'input8-inc';
          const delta: 1 | -1 = actuatorId === 'input8-dec' ? -1 : 1;
          swallowedPointerId = ev.pointerId;
          pressedActuator = {
            pointerId: ev.pointerId,
            componentId: hit.component.id,
            actuatorId,
            fromHud: true,
          };
          effects.push({
            type: 'step-byte-input',
            componentId: hit.component.id,
            delta,
          });
        } else if (hit.component.typeId === 'io_ascii_input') {
          swallowedPointerId = ev.pointerId;
          effects.push({
            type: 'toggle-ascii-capture',
            componentId: hit.component.id,
          });
        }
      };

      // Wire tool mode (allow HUD actuators when not wiring; block wire start/waypoint behind HUD cards)
      if (ctx.toolMode === 'wire') {
        if (hudHit !== null) {
          if (hudHit.kind === 'inner-actuator' && wiringState === null) {
            dispatchHudActuator(hudHit);
          } else {
            swallowedPointerId = ev.pointerId;
            suppressNextDoubleClick = true;
          }
          return effects;
        }
        const world = screenToWorld(ev.screenX, ev.screenY, ctx.camera);
        const snap = resolveWireSnapTarget(
          world.x,
          world.y,
          ctx.schematic,
          ctx.camera.zoom,
          ctx.customIcs,
        );
        if (wiringState === null) {
          if (snap.kind !== 'pin' && snap.kind !== 'wire') {
            const worldHit = hitTestCanvasPoint(
              world.x,
              world.y,
              ctx.schematic,
              ctx.camera.zoom,
              ctx.customIcs,
              {
                selectedComponentIds: ctx.selectedComponentIds,
                readOnly: ctx.readOnly,
              },
            );
            if (
              worldHit !== null &&
              worldHit.kind === 'inner-actuator' &&
              worldHit.component.typeId === 'io_ascii_input'
            ) {
              swallowedPointerId = ev.pointerId;
              suppressNextDoubleClick = true;
              effects.push({
                type: 'toggle-ascii-capture',
                componentId: worldHit.component.id,
              });
              return effects;
            }
          }
          wiringState = {
            start: snap.gridPoint,
            currentEnd: snap.gridPoint,
            waypoints: [],
            orientation: preferredOrientation,
            snapTarget: snap,
            activePointerId: ev.pointerId,
            pressStartScreenX: ev.screenX,
            pressStartScreenY: ev.screenY,
            dragMovedBeyondThreshold: false,
          };
        } else {
          wiringState = {
            ...wiringState,
            currentEnd: snap.gridPoint,
            snapTarget: snap,
            activePointerId: ev.pointerId,
            pressStartScreenX: ev.screenX,
            pressStartScreenY: ev.screenY,
            dragMovedBeyondThreshold: false,
          };
        }
        return effects;
      }

      // Select tool mode: screen-space HUD priority first
      if (hudHit !== null) {
        if (hudHit.kind === 'inner-actuator') {
          dispatchHudActuator(hudHit);
          return effects;
        }
        const clickedId = hudHit.component.id;
        const additive = Boolean(ev.shiftKey || ev.ctrlKey || ev.metaKey);
        const alreadySelected = ctx.selectedComponentIds.includes(clickedId);
        if (additive) {
          const nextCompIds = alreadySelected
            ? ctx.selectedComponentIds.filter((id) => id !== clickedId)
            : [...ctx.selectedComponentIds, clickedId];
          effects.push({
            type: 'select',
            componentIds: nextCompIds,
            wireIds: ctx.selectedWireIds,
          });
        } else {
          effects.push({
            type: 'select',
            componentIds: [clickedId],
            wireIds: [],
          });
        }
        hudCardClickPending = {
          pointerId: ev.pointerId,
          componentId: clickedId,
        };
        return effects;
      }

      const world = screenToWorld(ev.screenX, ev.screenY, ctx.camera);

      // Select tool mode: hybrid hit-testing (resize-handle > inner-actuator > pin > component > wire > anno_label > anno_box)
      const hit = hitTestCanvasPoint(
        world.x,
        world.y,
        ctx.schematic,
        ctx.camera.zoom,
        ctx.customIcs,
        {
          selectedComponentIds: ctx.selectedComponentIds,
          readOnly: ctx.readOnly,
        },
      );

      if (hit === null) {
        marqueeState = {
          pointerId: ev.pointerId,
          startScreenX: ev.screenX,
          startScreenY: ev.screenY,
          startWorldX: world.x,
          startWorldY: world.y,
          currentWorldX: world.x,
          currentWorldY: world.y,
          thresholdExceeded: false,
          additive: Boolean(ev.shiftKey || ev.ctrlKey || ev.metaKey),
        };
        return effects;
      }

      if (hit.kind === 'resize-handle') {
        const size = getAnnotationBoxGridSize(hit.component);
        resizeState = {
          pointerId: ev.pointerId,
          componentId: hit.component.id,
          corner: hit.corner,
          origX: hit.component.x,
          origY: hit.component.y,
          origW: size.width,
          origH: size.height,
          startWorldX: world.x,
          startWorldY: world.y,
          currentX: hit.component.x,
          currentY: hit.component.y,
          currentW: size.width,
          currentH: size.height,
        };
        return effects;
      }

      if (hit.kind === 'inner-actuator') {
        if (hit.component.typeId === 'io_button') {
          pressingButton = {
            pointerId: ev.pointerId,
            componentId: hit.component.id,
          };
          effects.push({ type: 'press-button', componentId: hit.component.id });
        } else if (hit.component.typeId === 'io_switch') {
          swallowedPointerId = ev.pointerId;
          effects.push({
            type: 'toggle-switch',
            componentId: hit.component.id,
          });
        } else if (hit.component.typeId === 'io_input_8') {
          const actuatorId: ActuatorZoneId =
            hit.actuatorId === 'input8-dec' ? 'input8-dec' : 'input8-inc';
          const delta: 1 | -1 = actuatorId === 'input8-dec' ? -1 : 1;
          swallowedPointerId = ev.pointerId;
          pressedActuator = {
            pointerId: ev.pointerId,
            componentId: hit.component.id,
            actuatorId,
          };
          effects.push({
            type: 'step-byte-input',
            componentId: hit.component.id,
            delta,
          });
        } else if (hit.component.typeId === 'io_ascii_input') {
          swallowedPointerId = ev.pointerId;
          effects.push({
            type: 'toggle-ascii-capture',
            componentId: hit.component.id,
          });
        }
        return effects;
      }

      if (hit.kind === 'wire') {
        swallowedPointerId = ev.pointerId;
        const additive = Boolean(ev.shiftKey || ev.ctrlKey || ev.metaKey);
        if (additive) {
          const exists = ctx.selectedWireIds.includes(hit.wire.id);
          const nextWireIds = exists
            ? ctx.selectedWireIds.filter((id) => id !== hit.wire.id)
            : [...ctx.selectedWireIds, hit.wire.id];
          effects.push({
            type: 'select',
            componentIds: ctx.selectedComponentIds,
            wireIds: nextWireIds,
          });
        } else {
          effects.push({
            type: 'select',
            componentIds: [],
            wireIds: [hit.wire.id],
          });
        }
        return effects;
      }

      // pin or component -> select & begin component drag
      const clickedId = hit.component.id;
      const additive = Boolean(ev.shiftKey || ev.ctrlKey || ev.metaKey);
      const alreadySelected = ctx.selectedComponentIds.includes(clickedId);
      let activeDragIds: readonly ComponentId[];
      let pendingAdditiveDeselectId: ComponentId | null = null;

      if (alreadySelected) {
        activeDragIds = ctx.selectedComponentIds;
        if (additive) {
          pendingAdditiveDeselectId = clickedId;
        }
      } else if (additive) {
        const nextCompIds = [...ctx.selectedComponentIds, clickedId];
        activeDragIds = nextCompIds;
        effects.push({
          type: 'select',
          componentIds: nextCompIds,
          wireIds: ctx.selectedWireIds,
        });
      } else {
        activeDragIds = [clickedId];
        effects.push({
          type: 'select',
          componentIds: [clickedId],
          wireIds: [],
        });
      }

      dragState = {
        pointerId: ev.pointerId,
        componentIds: activeDragIds,
        openableMemoryId: hitMemoryBodyForOpen(ev),
        openableNoteId: hitNoteBodyForOpen(ev),
        interruptedByPan: false,
        startScreenX: ev.screenX,
        startScreenY: ev.screenY,
        startWorldX: world.x,
        startWorldY: world.y,
        thresholdExceeded: false,
        pendingAdditiveDeselectId,
        visualOffsetX: 0,
        visualOffsetY: 0,
        gridDx: 0,
        gridDy: 0,
        lastPlanDx: 0,
        lastPlanDy: 0,
        rubberBandPlan: null,
      };
      return effects;
    },

    handlePointerMove(ev: PointerInputEvent): InteractionEffect[] {
      const effects: InteractionEffect[] = [];
      lastPointerScreen = { x: ev.screenX, y: ev.screenY };

      if (panState !== null && panState.pointerId === ev.pointerId) {
        const dx = ev.screenX - panState.lastScreenX;
        const dy = ev.screenY - panState.lastScreenY;
        const distFromStart = Math.hypot(
          ev.screenX - panState.startScreenX,
          ev.screenY - panState.startScreenY,
        );
        const movedBeyondThreshold =
          panState.movedBeyondThreshold || distFromStart > DRAG_THRESHOLD_SCREEN_PX;
        panState = {
          ...panState,
          lastScreenX: ev.screenX,
          lastScreenY: ev.screenY,
          movedBeyondThreshold,
        };
        if (dx !== 0 || dy !== 0) {
          const nextCam: CameraState = {
            panX: ctx.camera.panX + dx,
            panY: ctx.camera.panY + dy,
            zoom: ctx.camera.zoom,
          };
          ctx = { ...ctx, camera: nextCam };
          effects.push({ type: 'camera-changed', camera: nextCam });
        }
        return effects;
      }

      if (
        pressingButton !== null ||
        swallowedPointerId === ev.pointerId ||
        (hudCardClickPending !== null && hudCardClickPending.pointerId === ev.pointerId)
      ) {
        return effects;
      }

      if (resizeState !== null && resizeState.pointerId === ev.pointerId) {
        const world = screenToWorld(ev.screenX, ev.screenY, ctx.camera);
        const gridDx = normalizeZero(Math.round((world.x - resizeState.startWorldX) / UNIT_PX));
        const gridDy = normalizeZero(Math.round((world.y - resizeState.startWorldY) / UNIT_PX));
        const nextGeom = computeResizedBoxGeometry(resizeState, gridDx, gridDy);
        resizeState = {
          ...resizeState,
          currentX: nextGeom.x,
          currentY: nextGeom.y,
          currentW: nextGeom.width,
          currentH: nextGeom.height,
        };
        return effects;
      }

      if (dragState !== null && dragState.pointerId === ev.pointerId) {
        const world = screenToWorld(ev.screenX, ev.screenY, ctx.camera);
        const dist = Math.hypot(
          ev.screenX - dragState.startScreenX,
          ev.screenY - dragState.startScreenY,
        );
        const thresholdExceeded = dragState.thresholdExceeded || dist > DRAG_THRESHOLD_SCREEN_PX;

        if (!thresholdExceeded) {
          return effects;
        }

        const rawDxWorld = world.x - dragState.startWorldX;
        const rawDyWorld = world.y - dragState.startWorldY;
        const gridDx = normalizeZero(Math.round(rawDxWorld / UNIT_PX));
        const gridDy = normalizeZero(Math.round(rawDyWorld / UNIT_PX));
        const visualOffsetX = ctx.snapToGrid ? gridDx * UNIT_PX : rawDxWorld;
        const visualOffsetY = ctx.snapToGrid ? gridDy * UNIT_PX : rawDyWorld;

        let rubberBandPlan = dragState.rubberBandPlan;
        let lastPlanDx = dragState.lastPlanDx;
        let lastPlanDy = dragState.lastPlanDy;
        if (gridDx !== lastPlanDx || gridDy !== lastPlanDy) {
          rubberBandPlan = buildRubberBandPreview(dragState.componentIds, gridDx, gridDy);
          lastPlanDx = gridDx;
          lastPlanDy = gridDy;
        }

        dragState = {
          ...dragState,
          thresholdExceeded: true,
          visualOffsetX,
          visualOffsetY,
          gridDx,
          gridDy,
          lastPlanDx,
          lastPlanDy,
          rubberBandPlan,
        };
        return effects;
      }

      if (marqueeState !== null && marqueeState.pointerId === ev.pointerId) {
        const world = screenToWorld(ev.screenX, ev.screenY, ctx.camera);
        const dist = Math.hypot(
          ev.screenX - marqueeState.startScreenX,
          ev.screenY - marqueeState.startScreenY,
        );
        const thresholdExceeded = marqueeState.thresholdExceeded || dist > DRAG_THRESHOLD_SCREEN_PX;
        marqueeState = {
          ...marqueeState,
          currentWorldX: world.x,
          currentWorldY: world.y,
          thresholdExceeded,
        };
        return effects;
      }

      if (wiringState !== null) {
        const world = screenToWorld(ev.screenX, ev.screenY, ctx.camera);
        const snap = resolveWireSnapTarget(
          world.x,
          world.y,
          ctx.schematic,
          ctx.camera.zoom,
          ctx.customIcs,
        );
        let dragMovedBeyondThreshold = wiringState.dragMovedBeyondThreshold;
        if (wiringState.activePointerId === ev.pointerId) {
          const dist = Math.hypot(
            ev.screenX - wiringState.pressStartScreenX,
            ev.screenY - wiringState.pressStartScreenY,
          );
          if (dist > DRAG_THRESHOLD_SCREEN_PX) {
            dragMovedBeyondThreshold = true;
          }
        }
        wiringState = {
          ...wiringState,
          currentEnd: snap.gridPoint,
          snapTarget: snap,
          dragMovedBeyondThreshold,
        };
      }

      updateHoverAtScreen(ev.screenX, ev.screenY);
      return effects;
    },

    handlePointerUp(ev: PointerInputEvent, outside = false): InteractionEffect[] {
      const effects: InteractionEffect[] = [];
      lastPointerScreen = { x: ev.screenX, y: ev.screenY };

      if (panState !== null && panState.pointerId === ev.pointerId) {
        if (panState.button === ev.button) {
          const finishedPan = panState;
          panState = null;
          const movedOnRelease =
            finishedPan.movedBeyondThreshold ||
            Math.hypot(
              ev.screenX - finishedPan.startScreenX,
              ev.screenY - finishedPan.startScreenY,
            ) > DRAG_THRESHOLD_SCREEN_PX;
          const releaseNoteId =
            ctx.readOnly &&
            finishedPan.button === BUTTON_LEFT &&
            !outside &&
            !movedOnRelease &&
            finishedPan.openableNoteId !== null
              ? hitNoteBodyForOpen(ev)
              : null;
          const validNote = releaseNoteId !== null && releaseNoteId === finishedPan.openableNoteId;
          if (validNote) {
            if ((ev.detail ?? 1) >= 2) {
              effects.push({
                type: 'open-note-editor',
                componentId: releaseNoteId,
              });
            }
          } else {
            suppressNextDoubleClick = true;
          }
          if (
            suspendedWiringState !== null &&
            ctx.toolMode === 'wire' &&
            !ctx.readOnly &&
            ctx.armedComponentTypeId === null
          ) {
            wiringState = suspendedWiringState;
            suspendedWiringState = null;
          }
          updateHoverAtScreen(ev.screenX, ev.screenY);
          return effects;
        }
        if (ev.button !== BUTTON_LEFT) {
          return effects;
        }
      }

      if (
        panState !== null &&
        ev.button === BUTTON_LEFT &&
        suspendedWiringState !== null &&
        suspendedWiringState.activePointerId === ev.pointerId
      ) {
        suspendedWiringState = {
          ...suspendedWiringState,
          activePointerId: null,
        };
      }

      if (pressingButton !== null && pressingButton.pointerId === ev.pointerId) {
        releaseActiveButtonIfAny(effects);
        suppressNextDoubleClick = true;
        updateHoverAtScreen(ev.screenX, ev.screenY);
        return effects;
      }

      if (swallowedPointerId === ev.pointerId) {
        swallowedPointerId = null;
        if (pressedActuator !== null && pressedActuator.pointerId === ev.pointerId) {
          pressedActuator = null;
        }
        suppressNextDoubleClick = true;
        updateHoverAtScreen(ev.screenX, ev.screenY);
        return effects;
      }

      if (hudCardClickPending !== null && hudCardClickPending.pointerId === ev.pointerId) {
        const pending = hudCardClickPending;
        hudCardClickPending = null;
        if (outside || panState !== null || Boolean(ev.shiftKey || ev.ctrlKey || ev.metaKey)) {
          suppressNextDoubleClick = true;
        } else if ((ev.detail ?? 1) >= 2) {
          const releaseHudHit = hitHudAtScreen(ev.screenX, ev.screenY);
          if (
            releaseHudHit?.kind === 'hud-component' &&
            releaseHudHit.component.id === pending.componentId
          ) {
            const nextCam = panCameraToComponent(releaseHudHit.component);
            ctx = { ...ctx, camera: nextCam };
            effects.push({ type: 'camera-changed', camera: nextCam });
          } else {
            suppressNextDoubleClick = true;
          }
        }
        updateHoverAtScreen(ev.screenX, ev.screenY);
        return effects;
      }

      if (resizeState !== null && resizeState.pointerId === ev.pointerId) {
        const r = resizeState;
        resizeState = null;
        suppressNextDoubleClick = true;
        if (
          r.currentX !== r.origX ||
          r.currentY !== r.origY ||
          r.currentW !== r.origW ||
          r.currentH !== r.origH
        ) {
          effects.push({
            type: 'resize-annotation-box',
            componentId: r.componentId,
            x: r.currentX,
            y: r.currentY,
            width: r.currentW,
            height: r.currentH,
          });
        }
        updateHoverAtScreen(ev.screenX, ev.screenY);
        return effects;
      }

      if (dragState !== null && dragState.pointerId === ev.pointerId) {
        const d = dragState;
        dragState = null;
        if (d.thresholdExceeded) {
          suppressNextDoubleClick = true;
          if (d.gridDx !== 0 || d.gridDy !== 0) {
            effects.push({
              type: 'move-components-rubberband',
              componentIds: d.componentIds,
              dx: d.gridDx,
              dy: d.gridDy,
            });
          }
        } else if (d.pendingAdditiveDeselectId !== null) {
          suppressNextDoubleClick = true;
          const removeId = d.pendingAdditiveDeselectId;
          effects.push({
            type: 'select',
            componentIds: ctx.selectedComponentIds.filter((id) => id !== removeId),
            wireIds: ctx.selectedWireIds,
          });
        } else if (outside || panState !== null || d.interruptedByPan) {
          suppressNextDoubleClick = true;
        } else {
          const releaseMemId = hitMemoryBodyForOpen(ev);
          const releaseNoteId = hitNoteBodyForOpen(ev);
          const validMem = d.openableMemoryId !== null && releaseMemId === d.openableMemoryId;
          const validNote = d.openableNoteId !== null && releaseNoteId === d.openableNoteId;
          if (!validMem && !validNote) {
            suppressNextDoubleClick = true;
          } else if ((ev.detail ?? 1) >= 2) {
            if (validMem) {
              effects.push({
                type: 'open-memory-detail',
                componentId: releaseMemId,
              });
            } else if (validNote) {
              effects.push({
                type: 'open-note-editor',
                componentId: releaseNoteId,
              });
            }
          }
        }
        updateHoverAtScreen(ev.screenX, ev.screenY);
        return effects;
      }

      if (marqueeState !== null && marqueeState.pointerId === ev.pointerId) {
        const m = marqueeState;
        marqueeState = null;
        suppressNextDoubleClick = true;
        if (m.thresholdExceeded) {
          const rect = normalizeWorldRect({
            minX: m.startWorldX,
            minY: m.startWorldY,
            maxX: m.currentWorldX,
            maxY: m.currentWorldY,
          });
          const hit = marqueeSelect(rect, ctx.schematic, ctx.customIcs);
          if (m.additive) {
            const compSet = new Set<ComponentId>(ctx.selectedComponentIds);
            for (const cid of hit.componentIds) compSet.add(cid);
            const wireSet = new Set<WireId>(ctx.selectedWireIds);
            for (const wid of hit.wireIds) wireSet.add(wid);
            effects.push({
              type: 'select',
              componentIds: [...compSet],
              wireIds: [...wireSet],
            });
          } else if (hit.componentIds.length === 0 && hit.wireIds.length === 0) {
            if (ctx.selectedComponentIds.length > 0 || ctx.selectedWireIds.length > 0) {
              effects.push({ type: 'clear-selection' });
            }
          } else {
            effects.push({
              type: 'select',
              componentIds: hit.componentIds,
              wireIds: hit.wireIds,
            });
          }
        } else if (!m.additive) {
          if (ctx.selectedComponentIds.length > 0 || ctx.selectedWireIds.length > 0) {
            effects.push({ type: 'clear-selection' });
          }
        }
        updateHoverAtScreen(ev.screenX, ev.screenY);
        return effects;
      }

      if (
        panState === null &&
        wiringState !== null &&
        wiringState.activePointerId === ev.pointerId
      ) {
        suppressNextDoubleClick = true;
        const world = screenToWorld(ev.screenX, ev.screenY, ctx.camera);
        const snap = resolveWireSnapTarget(
          world.x,
          world.y,
          ctx.schematic,
          ctx.camera.zoom,
          ctx.customIcs,
        );
        const w: InternalWiringState = {
          ...wiringState,
          currentEnd: snap.gridPoint,
          snapTarget: snap,
          activePointerId: null,
        };
        wiringState = w;

        const isPinOrWire = snap.kind === 'pin' || snap.kind === 'wire';
        const movedFromStart = !samePoint(snap.gridPoint, w.start) || w.waypoints.length > 0;

        if (w.dragMovedBeyondThreshold) {
          // Click-and-drag release onto a pin or wire commits immediately
          if (isPinOrWire && movedFromStart) {
            commitWiringRoute(w, effects);
          }
        } else {
          // Click-by-click
          if ((ev.detail ?? 1) >= 2 && movedFromStart) {
            commitWiringRoute(w, effects);
          } else if (isPinOrWire && movedFromStart) {
            commitWiringRoute(w, effects);
          } else if (snap.kind === 'grid') {
            const lastAnchor = w.waypoints[w.waypoints.length - 1] ?? w.start;
            if (!samePoint(snap.gridPoint, lastAnchor)) {
              wiringState = {
                ...w,
                waypoints: [...w.waypoints, snap.gridPoint],
              };
            }
          }
        }
      } else if (panState !== null) {
        suppressNextDoubleClick = true;
      }

      updateHoverAtScreen(ev.screenX, ev.screenY);
      return effects;
    },

    handleDoubleClick(ev: PointerInputEvent): InteractionEffect[] {
      lastPointerScreen = { x: ev.screenX, y: ev.screenY };
      if (suppressNextDoubleClick) {
        suppressNextDoubleClick = false;
        return [];
      }
      if (
        !ctx.readOnly &&
        ctx.toolMode === 'select' &&
        ctx.armedComponentTypeId === null &&
        panState === null &&
        ev.button === BUTTON_LEFT &&
        !ev.shiftKey &&
        !ev.ctrlKey &&
        !ev.metaKey
      ) {
        const hudHit = hitHudAtScreen(ev.screenX, ev.screenY);
        if (hudHit !== null) {
          if (hudHit.kind === 'hud-component') {
            const nextCam = panCameraToComponent(hudHit.component);
            ctx = { ...ctx, camera: nextCam };
            return [{ type: 'camera-changed', camera: nextCam }];
          }
          return [];
        }
      }
      const memId = hitMemoryBodyForOpen(ev);
      if (memId !== null) {
        return [{ type: 'open-memory-detail', componentId: memId }];
      }
      const noteId = hitNoteBodyForOpen(ev);
      if (noteId !== null) {
        return [{ type: 'open-note-editor', componentId: noteId }];
      }
      return [];
    },

    handlePointerCancel(ev: PointerInputEvent): InteractionEffect[] {
      const effects: InteractionEffect[] = [];
      let cancelledGesture = false;
      if (panState !== null && panState.pointerId === ev.pointerId) {
        panState = null;
        cancelledGesture = true;
        if (
          suspendedWiringState !== null &&
          ctx.toolMode === 'wire' &&
          !ctx.readOnly &&
          ctx.armedComponentTypeId === null
        ) {
          wiringState = { ...suspendedWiringState, activePointerId: null };
          suspendedWiringState = null;
        }
      }
      if (pressingButton !== null && pressingButton.pointerId === ev.pointerId) {
        releaseActiveButtonIfAny(effects);
        cancelledGesture = true;
      }
      if (swallowedPointerId === ev.pointerId) {
        swallowedPointerId = null;
        cancelledGesture = true;
      }
      if (hudCardClickPending !== null && hudCardClickPending.pointerId === ev.pointerId) {
        hudCardClickPending = null;
        cancelledGesture = true;
      }
      if (pressedActuator !== null && pressedActuator.pointerId === ev.pointerId) {
        pressedActuator = null;
        cancelledGesture = true;
      }
      if (dragState !== null && dragState.pointerId === ev.pointerId) {
        dragState = null;
        cancelledGesture = true;
      }
      if (resizeState !== null && resizeState.pointerId === ev.pointerId) {
        resizeState = null;
        cancelledGesture = true;
      }
      if (marqueeState !== null && marqueeState.pointerId === ev.pointerId) {
        marqueeState = null;
        cancelledGesture = true;
      }
      if (wiringState !== null && wiringState.activePointerId === ev.pointerId) {
        wiringState = { ...wiringState, activePointerId: null };
        cancelledGesture = true;
      }
      if (cancelledGesture) {
        suppressNextDoubleClick = true;
      }
      return effects;
    },

    handleWheel(ev: WheelInputEvent): InteractionEffect[] {
      if (!Number.isFinite(ev.deltaY) || ev.deltaY === 0) {
        return [];
      }
      const prevCam = ctx.camera;
      const currentPct = zoomToPercent(prevCam.zoom);
      const nextPct = computeWheelNextZoomPercent(currentPct, ev.deltaY);
      const nextZoom = clampZoom(percentToZoom(nextPct));
      const nextCam = zoomAtPoint(prevCam, nextZoom, ev.screenX, ev.screenY);
      if (nextPct === currentPct && nextCam === prevCam) {
        return [];
      }
      ctx = { ...ctx, camera: nextCam };
      if (nextPct !== currentPct) {
        return [
          {
            type: 'zoom-percent-changed',
            zoomPercent: nextPct,
            camera: nextCam,
          },
        ];
      }
      return [
        {
          type: 'camera-changed',
          camera: nextCam,
        },
      ];
    },

    handleKeyDown(ev: KeyInputEvent): InteractionEffect[] {
      const effects: InteractionEffect[] = [];
      // Note: Space is strictly bound to Pan in WorkspaceLogic, never wire orientation!
      if (ev.key === 'Escape') {
        if (wiringState !== null || suspendedWiringState !== null) {
          wiringState = null;
          suspendedWiringState = null;
          suppressNextDoubleClick = true;
          return effects;
        }
        if (dragState !== null || marqueeState !== null || resizeState !== null) {
          dragState = null;
          marqueeState = null;
          resizeState = null;
          suppressNextDoubleClick = true;
          return effects;
        }
        if (ctx.armedComponentTypeId !== null) {
          effects.push({ type: 'cancel-armed-placement' });
          return effects;
        }
      }
      return effects;
    },

    toggleWiringOrientation(): InteractionSnapshot {
      preferredOrientation =
        preferredOrientation === 'horizontal-first' ? 'vertical-first' : 'horizontal-first';
      if (wiringState !== null) {
        wiringState = {
          ...wiringState,
          orientation: preferredOrientation,
        };
      }
      return getSnapshot();
    },

    handleWindowBlur(): InteractionEffect[] {
      const effects: InteractionEffect[] = [];
      const cancelledGesture =
        pressingButton !== null ||
        panState !== null ||
        marqueeState !== null ||
        dragState !== null ||
        resizeState !== null ||
        pressedActuator !== null ||
        hudCardClickPending !== null ||
        swallowedPointerId !== null ||
        (wiringState !== null && wiringState.activePointerId !== null);
      releaseActiveButtonIfAny(effects);
      panState = null;
      marqueeState = null;
      dragState = null;
      resizeState = null;
      pressedActuator = null;
      hudCardClickPending = null;
      swallowedPointerId = null;
      if (wiringState !== null) {
        wiringState = { ...wiringState, activePointerId: null };
        suspendedWiringState = null;
      } else if (suspendedWiringState !== null) {
        if (ctx.toolMode === 'wire' && !ctx.readOnly && ctx.armedComponentTypeId === null) {
          wiringState = { ...suspendedWiringState, activePointerId: null };
          suspendedWiringState = null;
        } else {
          suspendedWiringState = {
            ...suspendedWiringState,
            activePointerId: null,
          };
        }
      }
      if (cancelledGesture) {
        suppressNextDoubleClick = true;
      }
      return effects;
    },

    dispose(): InteractionEffect[] {
      const effects: InteractionEffect[] = [];
      releaseActiveButtonIfAny(effects);
      panState = null;
      marqueeState = null;
      dragState = null;
      resizeState = null;
      wiringState = null;
      suspendedWiringState = null;
      pressedActuator = null;
      hudCardClickPending = null;
      swallowedPointerId = null;
      suppressNextDoubleClick = false;
      hoverState = NO_HOVER;
      return effects;
    },

    getSnapshot,
  };
}
