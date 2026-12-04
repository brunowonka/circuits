import { Application, type Container } from 'pixi.js';
import type {
  CompilerDiagnostic,
  ComponentId,
  ComponentTypeId,
  CustomIcRegistry,
  GridPoint,
  GridX,
  GridY,
  LogicLevel,
  NodeId,
  PlacedComponent,
  RotationDeg,
  WireId,
  WireSegment,
} from '../core';
import { createEmptySchematic } from '../core';
import { type ReadVramRegionFn, SchematicScene, type VramRegionSnapshot } from './SchematicScene';
import {
  type RendererAssets,
  clearRendererAssetListeners,
  createRendererAssets,
  destroyRendererAssets,
} from './assets';
import {
  type CameraState,
  EMPTY_FIT_CAMERA,
  MAX_CAMERA_ZOOM_PERCENT,
  MIN_CAMERA_ZOOM_PERCENT,
  type ViewportSize,
  screenToGrid as cameraScreenToGrid,
  computeFitCamera,
  percentToZoom,
  zoomAtPoint,
  zoomToPercent,
} from './camera';
import {
  type CanvasInteractionController,
  type InteractionContext,
  type InteractionEffect,
  type RendererToolMode,
  createCanvasInteractionController,
} from './interaction';
import { RENDERER_COLORS } from './theme';

export type { ReadVramRegionFn, VramRegionSnapshot };

export type RendererLifecycle = 'idle' | 'initializing' | 'ready' | 'destroyed';

export interface SchematicRendererState {
  readonly components: readonly PlacedComponent[];
  readonly wires: readonly WireSegment[];
  readonly customIcs: CustomIcRegistry;
  readonly selectedComponentIds: readonly ComponentId[];
  readonly selectedWireIds: readonly WireId[];
  readonly compileDiagnostics: readonly CompilerDiagnostic[];
  readonly componentNodes: ReadonlyMap<ComponentId, Readonly<Record<string, NodeId>>>;
  readonly wireNodes: ReadonlyMap<WireId, NodeId>;
  readonly junctionPoints: readonly {
    readonly x: number;
    readonly y: number;
    readonly nodeId: NodeId;
  }[];
  readonly nodeStates: Uint8Array;
  readonly activeNodeCount: number;
  readonly heldButtons: ReadonlySet<ComponentId>;
  readonly getPendingSwitchLevel: (componentId: ComponentId) => LogicLevel | undefined;
  readonly getPendingByteInput?: (componentId: ComponentId) => number | undefined;
  readonly readVramRegion?: ReadVramRegionFn;
  readonly toolMode: RendererToolMode;
  readonly armedTypeId: ComponentTypeId | null;
  readonly ghostRotation: RotationDeg;
  readonly gridVisible: boolean;
  readonly snapToGrid: boolean;
  readonly zoomPercent: number;
  readonly readOnly?: boolean;
  readonly pinnedEnabled?: boolean;
  readonly hudTopInset?: number;
  readonly armedAsciiInputId?: ComponentId | null;
}

export type LiveSignalSnapshot = Pick<
  SchematicRendererState,
  | 'nodeStates'
  | 'activeNodeCount'
  | 'heldButtons'
  | 'getPendingSwitchLevel'
  | 'getPendingByteInput'
  | 'readVramRegion'
>;

export interface SchematicRendererCallbacks {
  readonly onZoomPercentChange: (zoomPercent: number) => void;
  readonly onCursorGridPos: (pos: { readonly x: GridX; readonly y: GridY } | null) => void;
  readonly onSelect: (componentIds: readonly ComponentId[], wireIds: readonly WireId[]) => void;
  readonly onClearSelection: () => void;
  readonly onPlaceArmedComponent: (
    typeId: ComponentTypeId,
    x: GridX,
    y: GridY,
    rotation: RotationDeg,
  ) => void;
  readonly onCancelArmedPlacement: () => void;
  readonly onMoveComponentsRubberBand: (
    ids: readonly ComponentId[],
    dx: number,
    dy: number,
  ) => void;
  readonly onCommitWireRoute: (points: readonly GridPoint[]) => void;
  readonly onPressButton: (componentId: ComponentId) => void;
  readonly onReleaseButton: (componentId: ComponentId) => void;
  readonly onReleaseAllButtons: () => void;
  readonly onToggleSwitch: (componentId: ComponentId) => void;
  readonly onStepByteInput?: (componentId: ComponentId, delta: 1 | -1) => void;
  readonly onResizeAnnotationBox?: (
    componentId: ComponentId,
    x: GridX,
    y: GridY,
    width: number,
    height: number,
  ) => void;
  /** Invoked when the user double-clicks a `mem_rw_64k` component body in Select mode. */
  readonly onOpenMemoryDetail?: (componentId: ComponentId) => void;
  /** Invoked when the user double-clicks an `anno_note` or `anno_inline_note` in Select mode. */
  readonly onOpenNoteEditor?: (componentId: ComponentId) => void;
  /** Invoked when the user clicks an `io_ascii_input` keycap actuator to toggle keyboard capture. */
  readonly onToggleAsciiCapture?: (componentId: ComponentId) => void;
}

export interface PixiApplicationLike {
  readonly stage: Container;
  readonly canvas: HTMLCanvasElement;
  readonly renderer: {
    resize(width: number, height: number): void;
  };
  init(options: Record<string, unknown>): Promise<void>;
  render(): void;
  destroy(
    rendererDestroyOptions?: boolean | { readonly removeView?: boolean },
    options?: boolean | { readonly children?: boolean },
  ): void;
}

export interface PixiSchematicRendererOptions {
  readonly createApplication?: () => PixiApplicationLike;
}

export class PixiSchematicRenderer {
  private readonly callbacks: SchematicRendererCallbacks;
  private readonly createApplication: () => PixiApplicationLike;
  private readonly interaction: CanvasInteractionController;

  private lifecycle: RendererLifecycle = 'idle';
  private app: PixiApplicationLike | null = null;
  private assets: RendererAssets | null = null;
  private scene: SchematicScene | null = null;
  private camera: CameraState = EMPTY_FIT_CAMERA;
  private viewport: ViewportSize = { width: 800, height: 600 };
  private lastState: SchematicRendererState | null = null;
  private lastLiveSignals: LiveSignalSnapshot | null = null;
  private liveSignalsUpdatedDuringInit = false;
  private initPromise: Promise<void> | null = null;
  private detachListeners: (() => void) | null = null;

  constructor(callbacks: SchematicRendererCallbacks, options: PixiSchematicRendererOptions = {}) {
    this.callbacks = callbacks;
    this.createApplication =
      options.createApplication ?? (() => new Application() as unknown as PixiApplicationLike);
    this.interaction = createCanvasInteractionController({
      schematic: createEmptySchematic(),
      toolMode: 'select',
      armedComponentTypeId: null,
      ghostRotation: 0,
      selectedComponentIds: [],
      selectedWireIds: [],
      snapToGrid: true,
      readOnly: false,
      camera: this.camera,
      viewport: this.viewport,
    });
  }

  getLifecycle(): RendererLifecycle {
    return this.lifecycle;
  }

  getCamera(): CameraState {
    return this.camera;
  }

  getViewport(): ViewportSize {
    return this.viewport;
  }

  init(containerElement: HTMLElement): Promise<void> {
    if (this.lifecycle === 'initializing' && this.initPromise !== null) {
      return this.initPromise;
    }
    if (this.lifecycle !== 'idle') {
      return Promise.resolve();
    }
    this.lifecycle = 'initializing';

    const promise = this.runInit(containerElement).finally(() => {
      if (this.initPromise === promise) {
        this.initPromise = null;
      }
    });
    this.initPromise = promise;
    return promise;
  }

  private async runInit(containerElement: HTMLElement): Promise<void> {
    const rawW = Number.isFinite(containerElement.clientWidth) ? containerElement.clientWidth : 800;
    const rawH = Number.isFinite(containerElement.clientHeight)
      ? containerElement.clientHeight
      : 600;
    const width = Math.max(1, Math.round(rawW || 800));
    const height = Math.max(1, Math.round(rawH || 600));
    this.viewport = { width, height };

    const app = this.createApplication();
    const dpr =
      typeof globalThis.devicePixelRatio === 'number' && globalThis.devicePixelRatio > 0
        ? Math.min(2, globalThis.devicePixelRatio)
        : 1;

    try {
      await app.init({
        preference: 'webgl',
        backgroundColor: RENDERER_COLORS.backdrop,
        antialias: true,
        resolution: dpr,
        autoDensity: true,
        width,
        height,
        autoStart: false,
        sharedTicker: false,
      });
    } catch (err) {
      if (!this.isDestroyed()) {
        this.destroy();
      }
      try {
        app.destroy({ removeView: true }, { children: true });
      } catch {
        // Ignore secondary cleanup error if app.init() failed mid-setup
      }
      throw err;
    }

    // Guard against destroy() called while async app.init() was awaiting
    if (this.isDestroyed()) {
      app.destroy({ removeView: true }, { children: true });
      return;
    }

    this.app = app;
    const canvas = app.canvas;
    if (canvas.style !== undefined) {
      canvas.style.display = 'block';
      canvas.style.width = '100%';
      canvas.style.height = '100%';
    }
    if (typeof containerElement.appendChild === 'function') {
      containerElement.appendChild(canvas);
    }

    const assets = createRendererAssets();
    this.assets = assets;
    this.scene = new SchematicScene(app.stage, assets);
    this.lifecycle = 'ready';

    if (this.viewport.width !== width || this.viewport.height !== height) {
      app.renderer.resize(this.viewport.width, this.viewport.height);
    }

    this.attachDomListeners(canvas);

    const pendingLive = this.liveSignalsUpdatedDuringInit ? this.lastLiveSignals : null;
    this.liveSignalsUpdatedDuringInit = false;

    if (this.lastState !== null) {
      this.syncState(this.lastState);
      if (pendingLive !== null) {
        this.updateLiveSignals(pendingLive);
      }
    } else {
      this.scene.setCamera(this.camera, this.viewport);
      app.render();
    }
  }

  syncState(snapshot: SchematicRendererState): void {
    if (this.lifecycle === 'destroyed') {
      return;
    }
    this.lastState = snapshot;
    this.lastLiveSignals = {
      nodeStates: snapshot.nodeStates,
      activeNodeCount: snapshot.activeNodeCount,
      heldButtons: snapshot.heldButtons,
      getPendingSwitchLevel: snapshot.getPendingSwitchLevel,
      ...(snapshot.getPendingByteInput !== undefined
        ? { getPendingByteInput: snapshot.getPendingByteInput }
        : {}),
      ...(snapshot.readVramRegion !== undefined ? { readVramRegion: snapshot.readVramRegion } : {}),
    };
    this.liveSignalsUpdatedDuringInit = false;

    const currentPct = zoomToPercent(this.camera.zoom);
    const targetPct = Number.isFinite(snapshot.zoomPercent)
      ? Math.min(
          MAX_CAMERA_ZOOM_PERCENT,
          Math.max(MIN_CAMERA_ZOOM_PERCENT, Math.round(snapshot.zoomPercent)),
        )
      : zoomToPercent(1);
    if (targetPct !== currentPct) {
      this.camera = zoomAtPoint(
        this.camera,
        percentToZoom(targetPct),
        this.viewport.width / 2,
        this.viewport.height / 2,
      );
    }

    const effects = this.interaction.updateContext(this.buildInteractionContext(snapshot));
    this.dispatchEffects(effects);

    if (this.lifecycle === 'ready' && this.scene !== null && this.app !== null) {
      this.scene.setCamera(this.camera, this.viewport);
      this.scene.syncState({
        components: snapshot.components,
        wires: snapshot.wires,
        customIcs: snapshot.customIcs,
        selectedComponentIds: snapshot.selectedComponentIds,
        selectedWireIds: snapshot.selectedWireIds,
        compileDiagnostics: snapshot.compileDiagnostics,
        componentNodes: snapshot.componentNodes,
        wireNodes: snapshot.wireNodes,
        junctionPoints: snapshot.junctionPoints,
        gridVisible: snapshot.gridVisible,
        ...(snapshot.pinnedEnabled !== undefined ? { pinnedEnabled: snapshot.pinnedEnabled } : {}),
        ...(snapshot.hudTopInset !== undefined ? { hudTopInset: snapshot.hudTopInset } : {}),
        ...(snapshot.armedAsciiInputId !== undefined
          ? { armedAsciiInputId: snapshot.armedAsciiInputId }
          : {}),
      });
      this.scene.syncInteraction(this.interaction.getSnapshot());
      this.scene.updateLiveSignals(
        snapshot.nodeStates,
        snapshot.activeNodeCount,
        snapshot.heldButtons,
        snapshot.getPendingSwitchLevel,
        snapshot.getPendingByteInput,
        snapshot.readVramRegion,
      );
      this.updateCanvasCursor();
      this.app.render();
    }
  }

  updateLiveSignals(snapshot: LiveSignalSnapshot): void {
    if (this.lifecycle === 'destroyed') {
      return;
    }
    this.lastLiveSignals = snapshot;
    if (this.lifecycle === 'initializing') {
      this.liveSignalsUpdatedDuringInit = true;
    }
    if (this.lifecycle !== 'ready' || this.scene === null || this.app === null) {
      return;
    }
    this.scene.updateLiveSignals(
      snapshot.nodeStates,
      snapshot.activeNodeCount,
      snapshot.heldButtons,
      snapshot.getPendingSwitchLevel,
      snapshot.getPendingByteInput,
      snapshot.readVramRegion,
    );
    this.app.render();
  }

  fitToView(): CameraState {
    if (this.lifecycle === 'destroyed') {
      return this.camera;
    }
    const schematic =
      this.lastState !== null
        ? { components: this.lastState.components, wires: this.lastState.wires }
        : createEmptySchematic();
    const prevPct = zoomToPercent(this.camera.zoom);
    this.camera = computeFitCamera(schematic, this.viewport, this.lastState?.customIcs);
    const nextPct = zoomToPercent(this.camera.zoom);

    if (this.lastState !== null) {
      this.interaction.updateContext(this.buildInteractionContext(this.lastState));
    }

    if (nextPct !== prevPct) {
      this.callbacks.onZoomPercentChange(nextPct);
    }
    this.renderSceneCameraUpdate();
    return this.camera;
  }

  setZoomPercent(
    zoomPercent: number,
    anchor?: { readonly screenX: number; readonly screenY: number },
  ): CameraState {
    if (this.lifecycle === 'destroyed') {
      return this.camera;
    }
    const ax = anchor?.screenX ?? this.viewport.width / 2;
    const ay = anchor?.screenY ?? this.viewport.height / 2;
    this.camera = zoomAtPoint(this.camera, percentToZoom(zoomPercent), ax, ay);

    if (this.lastState !== null) {
      this.interaction.updateContext(this.buildInteractionContext(this.lastState));
    }

    this.renderSceneCameraUpdate();
    return this.camera;
  }

  resize(width: number, height: number): void {
    if (this.lifecycle === 'destroyed') {
      return;
    }
    if (!Number.isFinite(width) || !Number.isFinite(height)) {
      return;
    }
    const nextW = Math.max(1, Math.round(width));
    const nextH = Math.max(1, Math.round(height));
    if (nextW === this.viewport.width && nextH === this.viewport.height) {
      return;
    }
    this.viewport = { width: nextW, height: nextH };
    if (this.lastState !== null) {
      this.interaction.updateContext(this.buildInteractionContext(this.lastState));
    }
    if (this.lifecycle === 'ready' && this.app !== null && this.scene !== null) {
      this.app.renderer.resize(nextW, nextH);
      this.renderSceneCameraUpdate();
    }
  }

  screenToGrid(clientX: number, clientY: number): { readonly x: GridX; readonly y: GridY } | null {
    if (this.lifecycle === 'destroyed') {
      return null;
    }
    const local = this.clientToLocal(clientX, clientY);
    return cameraScreenToGrid(local.x, local.y, this.camera);
  }

  toggleWiringOrientation(): void {
    const snapshot = this.interaction.toggleWiringOrientation();
    if (this.lifecycle === 'ready' && this.scene !== null && this.app !== null) {
      this.scene.syncInteraction(snapshot);
      this.app.render();
    }
  }

  destroy(): void {
    if (this.lifecycle === 'destroyed') {
      return;
    }
    this.lifecycle = 'destroyed';
    this.lastState = null;
    this.lastLiveSignals = null;
    this.liveSignalsUpdatedDuringInit = false;

    if (this.detachListeners !== null) {
      this.detachListeners();
      this.detachListeners = null;
    }

    const effects = this.interaction.dispose();
    this.dispatchEffects(effects);
    this.callbacks.onReleaseAllButtons();

    if (this.assets !== null) {
      clearRendererAssetListeners(this.assets);
    }
    if (this.scene !== null) {
      this.scene.destroy();
      this.scene = null;
    }
    if (this.assets !== null) {
      destroyRendererAssets(this.assets);
      this.assets = null;
    }
    if (this.app !== null) {
      this.app.destroy({ removeView: true }, { children: true });
      this.app = null;
    }
  }

  private isDestroyed(): boolean {
    return this.lifecycle === 'destroyed';
  }

  private buildInteractionContext(state: SchematicRendererState): InteractionContext {
    return {
      schematic: { components: state.components, wires: state.wires },
      customIcs: state.customIcs,
      toolMode: state.toolMode,
      armedComponentTypeId: state.armedTypeId,
      ghostRotation: state.ghostRotation,
      selectedComponentIds: state.selectedComponentIds,
      selectedWireIds: state.selectedWireIds,
      snapToGrid: state.snapToGrid,
      readOnly: state.readOnly ?? false,
      camera: this.camera,
      viewport: this.viewport,
      ...(state.pinnedEnabled !== undefined ? { pinnedEnabled: state.pinnedEnabled } : {}),
      ...(state.hudTopInset !== undefined ? { hudTopInset: state.hudTopInset } : {}),
    };
  }

  private renderSceneCameraUpdate(): void {
    if (this.lifecycle !== 'ready' || this.scene === null || this.app === null) {
      return;
    }
    this.scene.setCamera(this.camera, this.viewport);
    const live = this.lastLiveSignals ?? this.lastState;
    if (live !== null) {
      this.scene.updateLiveSignals(
        live.nodeStates,
        live.activeNodeCount,
        live.heldButtons,
        live.getPendingSwitchLevel,
        live.getPendingByteInput,
        live.readVramRegion,
      );
    }
    this.app.render();
  }

  private clientToLocal(
    clientX: number,
    clientY: number,
  ): { readonly x: number; readonly y: number } {
    const canvas = this.app?.canvas;
    if (canvas !== undefined && typeof canvas.getBoundingClientRect === 'function') {
      const rect = canvas.getBoundingClientRect();
      return {
        x: clientX - rect.left,
        y: clientY - rect.top,
      };
    }
    return { x: clientX, y: clientY };
  }

  private dispatchEffects(effects: readonly InteractionEffect[]): void {
    for (const eff of effects) {
      switch (eff.type) {
        case 'camera-changed':
          this.camera = eff.camera;
          break;
        case 'zoom-percent-changed':
          this.camera = eff.camera;
          this.callbacks.onZoomPercentChange(eff.zoomPercent);
          break;
        case 'select':
          this.callbacks.onSelect(eff.componentIds, eff.wireIds);
          break;
        case 'clear-selection':
          this.callbacks.onClearSelection();
          break;
        case 'place-component':
          this.callbacks.onPlaceArmedComponent(eff.typeId, eff.x, eff.y, eff.rotation);
          break;
        case 'cancel-armed-placement':
          this.callbacks.onCancelArmedPlacement();
          break;
        case 'move-components-rubberband':
          this.callbacks.onMoveComponentsRubberBand(eff.componentIds, eff.dx, eff.dy);
          break;
        case 'commit-wire-route':
          this.callbacks.onCommitWireRoute(eff.points);
          break;
        case 'press-button':
          this.callbacks.onPressButton(eff.componentId);
          break;
        case 'release-button':
          this.callbacks.onReleaseButton(eff.componentId);
          break;
        case 'toggle-switch':
          this.callbacks.onToggleSwitch(eff.componentId);
          break;
        case 'step-byte-input':
          this.callbacks.onStepByteInput?.(eff.componentId, eff.delta);
          break;
        case 'resize-annotation-box':
          this.callbacks.onResizeAnnotationBox?.(
            eff.componentId,
            eff.x,
            eff.y,
            eff.width,
            eff.height,
          );
          break;
        case 'open-memory-detail':
          this.callbacks.onOpenMemoryDetail?.(eff.componentId);
          break;
        case 'open-note-editor':
          this.callbacks.onOpenNoteEditor?.(eff.componentId);
          break;
        case 'toggle-ascii-capture':
          this.callbacks.onToggleAsciiCapture?.(eff.componentId);
          break;
      }
    }
  }

  private applyInteractionPass(effects: readonly InteractionEffect[]): void {
    this.dispatchEffects(effects);
    if (this.lifecycle !== 'ready' || this.scene === null || this.app === null) {
      return;
    }
    const snapshot = this.interaction.getSnapshot();
    this.scene.setCamera(this.camera, this.viewport);
    this.scene.syncInteraction(snapshot);
    const live = this.lastLiveSignals ?? this.lastState;
    if (live !== null) {
      this.scene.updateLiveSignals(
        live.nodeStates,
        live.activeNodeCount,
        live.heldButtons,
        live.getPendingSwitchLevel,
        live.getPendingByteInput,
        live.readVramRegion,
      );
    }
    this.updateCanvasCursor();
    this.app.render();
  }

  private updateCanvasCursor(): void {
    const canvas = this.app?.canvas;
    if (canvas !== undefined && canvas.style !== undefined) {
      canvas.style.cursor = this.interaction.getSnapshot().cursor;
    }
  }

  private attachDomListeners(canvas: HTMLCanvasElement): void {
    if (typeof canvas.addEventListener !== 'function') {
      return;
    }

    const toPointerInput = (ev: PointerEvent) => {
      const local = this.clientToLocal(ev.clientX, ev.clientY);
      return {
        pointerId: ev.pointerId,
        button: ev.button,
        screenX: local.x,
        screenY: local.y,
        shiftKey: ev.shiftKey,
        ctrlKey: ev.ctrlKey,
        metaKey: ev.metaKey,
        detail: ev.detail,
      };
    };

    let handledDoubleClickInPointerUp = false;

    const onPointerDown = (ev: PointerEvent): void => {
      handledDoubleClickInPointerUp = false;
      if (typeof canvas.setPointerCapture === 'function') {
        try {
          canvas.setPointerCapture(ev.pointerId);
        } catch {
          // Ignore synthetic events where pointerId is not active
        }
      }
      const input = toPointerInput(ev);
      const effects = this.interaction.handlePointerDown(input);
      this.applyInteractionPass(effects);
    };

    const onPointerMove = (ev: PointerEvent): void => {
      const input = toPointerInput(ev);
      this.callbacks.onCursorGridPos(cameraScreenToGrid(input.screenX, input.screenY, this.camera));
      const effects = this.interaction.handlePointerMove(input);
      this.applyInteractionPass(effects);
    };

    const onPointerUp = (ev: PointerEvent): void => {
      if (typeof canvas.releasePointerCapture === 'function') {
        try {
          canvas.releasePointerCapture(ev.pointerId);
        } catch {
          // Ignore if not captured
        }
      }
      const input = toPointerInput(ev);
      const effects = this.interaction.handlePointerUp(input, false);
      handledDoubleClickInPointerUp = effects.some(
        (eff) =>
          eff.type === 'open-memory-detail' ||
          eff.type === 'open-note-editor' ||
          eff.type === 'camera-changed',
      );
      this.applyInteractionPass(effects);
    };

    const onDoubleClick = (ev: MouseEvent): void => {
      if (handledDoubleClickInPointerUp) {
        handledDoubleClickInPointerUp = false;
        return;
      }
      const local = this.clientToLocal(ev.clientX, ev.clientY);
      const effects = this.interaction.handleDoubleClick({
        pointerId: 0,
        button: ev.button,
        screenX: local.x,
        screenY: local.y,
        shiftKey: ev.shiftKey,
        ctrlKey: ev.ctrlKey,
        metaKey: ev.metaKey,
        detail: ev.detail,
      });
      this.applyInteractionPass(effects);
    };

    const onWindowPointerUp = (ev: PointerEvent): void => {
      const prevSnap = this.interaction.getSnapshot();
      const input = toPointerInput(ev);
      const effects = this.interaction.handlePointerUp(input, true);
      const nextSnap = this.interaction.getSnapshot();
      if (
        effects.length > 0 ||
        nextSnap.mode !== prevSnap.mode ||
        nextSnap.cursor !== prevSnap.cursor ||
        nextSnap.marqueeRect !== null ||
        prevSnap.marqueeRect !== null ||
        nextSnap.dragPreview !== null ||
        prevSnap.dragPreview !== null ||
        (nextSnap.resizePreview ?? null) !== (prevSnap.resizePreview ?? null) ||
        nextSnap.wiringPreview !== prevSnap.wiringPreview ||
        nextSnap.pressedActuator !== prevSnap.pressedActuator
      ) {
        this.applyInteractionPass(effects);
      }
    };

    const onPointerCancel = (ev: PointerEvent): void => {
      const input = toPointerInput(ev);
      const effects = this.interaction.handlePointerCancel(input);
      this.applyInteractionPass(effects);
    };

    const onPointerLeave = (): void => {
      this.callbacks.onCursorGridPos(null);
    };

    const onWheel = (ev: WheelEvent): void => {
      ev.preventDefault();
      const local = this.clientToLocal(ev.clientX, ev.clientY);
      const effects = this.interaction.handleWheel({
        screenX: local.x,
        screenY: local.y,
        deltaY: ev.deltaY,
      });
      this.applyInteractionPass(effects);
    };

    const onContextMenu = (ev: MouseEvent): void => {
      ev.preventDefault();
    };

    const onWindowBlur = (): void => {
      const effects = this.interaction.handleWindowBlur();
      this.callbacks.onReleaseAllButtons();
      this.applyInteractionPass(effects);
    };

    const onWindowKeyDown = (ev: KeyboardEvent): void => {
      const effects = this.interaction.handleKeyDown({
        key: ev.key,
        code: ev.code,
      });
      if (effects.length > 0 || ev.key === 'Escape') {
        this.applyInteractionPass(effects);
      }
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('dblclick', onDoubleClick);
    canvas.addEventListener('pointercancel', onPointerCancel);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('contextmenu', onContextMenu);

    const hasWindow = typeof globalThis.window !== 'undefined';
    if (hasWindow) {
      globalThis.window.addEventListener('pointerup', onWindowPointerUp);
      globalThis.window.addEventListener('blur', onWindowBlur);
      globalThis.window.addEventListener('keydown', onWindowKeyDown);
    }

    this.detachListeners = () => {
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('dblclick', onDoubleClick);
      canvas.removeEventListener('pointercancel', onPointerCancel);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', onContextMenu);
      if (hasWindow) {
        globalThis.window.removeEventListener('pointerup', onWindowPointerUp);
        globalThis.window.removeEventListener('blur', onWindowBlur);
        globalThis.window.removeEventListener('keydown', onWindowKeyDown);
      }
    };
  }
}
