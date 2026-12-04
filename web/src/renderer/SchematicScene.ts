import {
  BufferImageSource,
  Container,
  Graphics,
  type GraphicsContext,
  Sprite,
  Text,
  TextStyle,
  Texture,
  TilingSprite,
} from 'pixi.js';
import {
  ALU_OPCODE_TABLE,
  type AnnotationFontSize,
  type CompilerDiagnostic,
  type ComponentId,
  type CustomIcRegistry,
  type DisplayRadix,
  type GridPoint,
  type LogicLevel,
  type NodeId,
  type PlacedComponent,
  type RotationDeg,
  type WireId,
  type WireSegment,
  formatByteValue,
  getComponentDescriptor,
  getComponentPinWorldPositions,
  isAnnotationTypeId,
  isCustomComponentTypeId,
  isPinnableIoType,
  normalizeNoteText,
} from '../core';
import {
  type RendererAssets,
  getOrCreateCustomIcBodyContext,
  getOrCreatePinnedCardContexts,
} from './assets';
import {
  type CameraState,
  type ViewportSize,
  type WorldRect,
  clampZoom,
  getCameraLod,
  getClampedHandleWorldSize,
  getClampedWireWorldWidth,
  getViewportWorldBounds,
  worldToScreen,
} from './camera';
import {
  type PinnedDisplaySpec,
  computePinnedHudLayout,
  getAnnotationBoxGridSize,
  getComponentLabelAnchor,
  getComponentWorldBounds,
  getPinnedDisplaySpec,
  getRotatedFootprint,
  transformLocalPoint,
} from './hitTest';
import type {
  DragPreviewState,
  GhostPreviewState,
  InteractionSnapshot,
  ResizePreviewState,
  WiringPreviewState,
} from './interaction';
import {
  PINNED_HUD_LAYOUT,
  RENDERER_ALPHAS,
  RENDERER_COLORS,
  RENDERER_LED_COLORS,
  RENDERER_METRICS,
  RENDERER_STROKES,
  RENDERER_TYPOGRAPHY,
  UNIT_PX,
} from './theme';

export interface VramRegionSnapshot {
  readonly dirtyGeneration: number;
  readonly data: Uint8Array;
}

export type ReadVramRegionFn = (
  componentId: ComponentId,
  out?: Uint8Array,
) => VramRegionSnapshot | null;

export interface GridLodState {
  readonly showGrid: boolean;
  readonly showMinorDots: boolean;
  readonly minorDotAlpha: number;
  readonly showMajorLines: boolean;
  readonly majorGridStepUnits: number;
  readonly majorLineAlpha: number;
  readonly showMicroLabels: boolean;
  readonly showPinDots: boolean;
  readonly showUnselectedPrimaryLabels: boolean;
  readonly minWireWidthWorld: number;
  readonly handleScale: number;
}

export function computeGridLod(zoom: number, gridVisible: boolean): GridLodState {
  const z = clampZoom(zoom);
  const lod = getCameraLod(z);
  const minWireWidthWorld = getClampedWireWorldWidth(0, z);
  const clampedHandleWorld = getClampedHandleWorldSize(RENDERER_METRICS.selectionCornerSizePx, z);
  const majorGridStepUnits = z >= 0.2 ? 5 : z >= 0.04 ? 25 : 125;
  const majorLineAlpha = !gridVisible
    ? 0
    : z >= 0.25
      ? RENDERER_ALPHAS.gridMajorLine
      : z >= 0.04
        ? RENDERER_ALPHAS.gridMajorLineMid
        : RENDERER_ALPHAS.gridMajorLineFar;
  return {
    showGrid: gridVisible,
    showMinorDots: gridVisible && lod.showMinorGridDots,
    minorDotAlpha: gridVisible ? lod.minorGridAlpha : 0,
    showMajorLines: gridVisible && lod.showMajorGridLines,
    majorGridStepUnits,
    majorLineAlpha,
    showMicroLabels: lod.showMicroLabels,
    showPinDots: lod.showPinDots,
    showUnselectedPrimaryLabels: lod.showPrimaryLabels,
    minWireWidthWorld,
    handleScale: clampedHandleWorld / RENDERER_METRICS.selectionCornerSizePx,
  };
}

export function resolveSignalLevel(
  nodeId: NodeId | undefined,
  nodeStates: Uint8Array,
  activeNodeCount: number,
  overrideLevel?: LogicLevel,
): LogicLevel | null {
  if (overrideLevel !== undefined) {
    return overrideLevel;
  }
  if (
    nodeId === undefined ||
    nodeId < 0 ||
    nodeId >= activeNodeCount ||
    nodeId >= nodeStates.length
  ) {
    return null;
  }
  return ((nodeStates[nodeId] ?? 0) & 1) === 1 ? 1 : 0;
}

export interface WireVisualState {
  readonly coreTint: number;
  readonly coreAlpha: number;
  readonly coreWidthPx: number;
  readonly glowVisible: boolean;
  readonly glowTint: number;
  readonly glowAlpha: number;
  readonly glowWidthPx: number;
}

export function resolveWireVisualState(
  nodeId: NodeId | undefined,
  nodeStates: Uint8Array,
  activeNodeCount: number,
  isSelected: boolean,
  isHovered: boolean,
  isConflicted: boolean,
  zoom: number,
): WireVisualState {
  const level = resolveSignalLevel(nodeId, nodeStates, activeNodeCount);
  const baseWidth = isConflicted
    ? RENDERER_METRICS.wireContentionStrokePx
    : isSelected || level === 1
      ? RENDERER_METRICS.wireHighStrokePx
      : RENDERER_METRICS.wireLowStrokePx;

  const coreWidthPx = getClampedWireWorldWidth(baseWidth, zoom);

  let coreTint: number;
  let coreAlpha: number = RENDERER_ALPHAS.opaque;
  if (isConflicted) {
    coreTint = RENDERER_COLORS.dangerBright;
  } else if (isSelected) {
    coreTint = RENDERER_COLORS.wireSelectedCore;
  } else if (isHovered) {
    coreTint = RENDERER_COLORS.wireHover;
    coreAlpha = RENDERER_ALPHAS.wireHoverCore;
  } else if (level === 1) {
    coreTint = RENDERER_COLORS.signalHigh;
  } else {
    coreTint = RENDERER_COLORS.signalLow;
  }

  let glowVisible = false;
  let glowTint: number = RENDERER_COLORS.wireSelectedGlow;
  let glowAlpha: number = RENDERER_ALPHAS.wireSelectedGlow;
  let glowWidthPx = getClampedWireWorldWidth(RENDERER_METRICS.wireSelectedGlowPx, zoom);

  if (isSelected) {
    glowVisible = true;
    glowTint = RENDERER_COLORS.wireSelectedGlow;
    glowAlpha = RENDERER_ALPHAS.wireSelectedGlow;
    glowWidthPx = getClampedWireWorldWidth(RENDERER_METRICS.wireSelectedGlowPx, zoom);
  } else if (isHovered) {
    glowVisible = true;
    glowTint = RENDERER_COLORS.wireHover;
    glowAlpha = RENDERER_ALPHAS.wireHoverHalo;
    glowWidthPx = getClampedWireWorldWidth(RENDERER_METRICS.wireHoverHaloPx, zoom);
  }

  return {
    coreTint,
    coreAlpha,
    coreWidthPx,
    glowVisible,
    glowTint,
    glowAlpha,
    glowWidthPx,
  };
}

export function diffIdKeys<K>(
  existingKeys: Iterable<K>,
  nextKeys: Iterable<K>,
): { readonly toRemove: K[]; readonly nextSet: Set<K> } {
  const nextSet = new Set<K>(nextKeys);
  const toRemove: K[] = [];
  for (const key of existingKeys) {
    if (!nextSet.has(key)) {
      toRemove.push(key);
    }
  }
  return { toRemove, nextSet };
}

function drawDashedLine(
  gfx: Graphics,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  dashLen: number,
  gapLen: number,
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const totalLen = Math.hypot(dx, dy);
  if (totalLen === 0) {
    return;
  }
  const ux = dx / totalLen;
  const uy = dy / totalLen;
  let cursor = 0;
  while (cursor < totalLen) {
    const segEnd = Math.min(totalLen, cursor + dashLen);
    gfx.moveTo(x1 + ux * cursor, y1 + uy * cursor);
    gfx.lineTo(x1 + ux * segEnd, y1 + uy * segEnd);
    cursor = segEnd + gapLen;
  }
}

function drawDashedRect(
  gfx: Graphics,
  x: number,
  y: number,
  w: number,
  h: number,
  dashLen: number,
  gapLen: number,
): void {
  drawDashedLine(gfx, x, y, x + w, y, dashLen, gapLen);
  drawDashedLine(gfx, x + w, y, x + w, y + h, dashLen, gapLen);
  drawDashedLine(gfx, x + w, y + h, x, y + h, dashLen, gapLen);
  drawDashedLine(gfx, x, y + h, x, y, dashLen, gapLen);
}

function formatAsciiKeycapChar(byte: number): string {
  const b = byte & 0xff;
  if (b === 0x00) return 'NUL';
  if (b === 0x08) return 'BS';
  if (b === 0x0a) return '\\n';
  if (b === 0x20) return 'SPC';
  if (b === 0x7f) return 'DEL';
  if (b >= 0x21 && b <= 0x7e) return String.fromCharCode(b);
  return `0x${b.toString(16).toUpperCase().padStart(2, '0')}`;
}

function formatAsciiHexByte(byte: number): string {
  return `0x${(byte & 0xff).toString(16).toUpperCase().padStart(2, '0')}`;
}

function readPinByte(
  pinNodeIds: readonly (NodeId | undefined)[],
  offset: number,
  count: number,
  nodeStates: Uint8Array,
  activeNodeCount: number,
): number {
  let val = 0;
  for (let bit = 0; bit < count; bit++) {
    const nid = pinNodeIds[offset + bit];
    if (nid !== undefined && nid >= 0 && nid < activeNodeCount && nid < nodeStates.length) {
      if (((nodeStates[nid] ?? 0) & 1) === 1) {
        val |= 1 << bit;
      }
    }
  }
  return val;
}

interface SceneWireEntry {
  readonly id: WireId;
  readonly signature: string;
  readonly wire: WireSegment;
  readonly isHorizontal: boolean;
  readonly lengthPx: number;
  readonly bounds: WorldRect;
  nodeId: NodeId | undefined;
  isSelected: boolean;
  isHovered: boolean;
  isConflicted: boolean;
  readonly container: Container;
  readonly glowGfx: Graphics;
  readonly coreGfx: Graphics;
}

interface SceneJunctionEntry {
  readonly key: string;
  readonly x: number;
  readonly y: number;
  readonly bounds: WorldRect;
  nodeId: NodeId | undefined;
  isContended: boolean;
  readonly dotGfx: Graphics;
}

interface ScenePinEntry {
  readonly pinName: string;
  readonly direction: 'input' | 'output';
  nodeId: NodeId | undefined;
  readonly stubGfx: Graphics;
  readonly dotContainer: Container;
  readonly dotFillGfx: Graphics;
  readonly dotRingGfx: Graphics;
}

interface PinnedHudCardEntry {
  readonly wrapper: Container;
  readonly borderGfx: Graphics;
  readonly selectedBorderGfx: Graphics;
  readonly hoverFillGfx: Graphics;
  readonly labelPillGfx: Graphics | null;
  readonly ledLensGfx: Graphics | null;
  readonly ledSpecularGfx: Graphics | null;
  readonly ledHaloSprite: Sprite | null;
  readonly sevenSegGfx: readonly Graphics[];
  readonly sevenSegHaloGfx: readonly Graphics[];
  readonly colorLedLensGfx: Graphics | null;
  readonly colorLedSpecularGfx: Graphics | null;
  readonly colorLedHaloSprite: Sprite | null;
  readonly scopePipGfx: readonly Graphics[];
  readonly input8IncFillGfx: Graphics | null;
  readonly input8IncBorderGfx: Graphics | null;
  readonly input8DecFillGfx: Graphics | null;
  readonly input8DecBorderGfx: Graphics | null;
  readonly valueReadoutText: Text | null;
  lastDisplayedByte: number;
  lastDisplayedRadix: DisplayRadix | '';
  lastDisplayedSigned: boolean;
  readonly switchThumbGfx: Graphics | null;
  readonly switchBorderGfx: Graphics | null;
  readonly buttonCapGfx: Graphics | null;
  readonly buttonZoneGfx: Graphics | null;
  readonly asciiDisplayText: Text | null;
  lastAsciiString: string;
  readonly asciiKeyCharText: Text | null;
  readonly asciiHexText: Text | null;
  readonly asciiKeycapFillGfx: Graphics | null;
  readonly asciiKeycapBorderGfx: Graphics | null;
  readonly asciiArmedRingGfx: Graphics | null;
  readonly asciiArmedPillBgGfx: Graphics | null;
  readonly asciiArmedPillText: Text | null;
}

interface SceneComponentEntry {
  readonly id: ComponentId;
  readonly typeId: string;
  readonly signature: string;
  readonly baseX: number;
  readonly baseY: number;
  readonly bounds: WorldRect;
  readonly isSelected: boolean;
  readonly hasError: boolean;
  readonly outerContainer: Container;
  readonly bodyContainer: Container;
  readonly labelContainer: Container;
  readonly primaryLabelText: Text | null;
  readonly primaryLabelIsWarning: boolean;
  readonly warningPillGfx: Graphics | null;
  readonly ownedAnnoBoxGfx: Graphics | null;
  readonly ownedNoteBodyText: Text | null;
  readonly ownedNoteTextStyle: TextStyle | null;
  readonly ownedAnnoClipMaskGfx: Graphics | null;
  readonly microObjects: readonly Container[];
  readonly pinEntries: readonly ScenePinEntry[];
  readonly ledLensGfx: Graphics | null;
  readonly ledSpecularGfx: Graphics | null;
  readonly ledHaloSprite: Sprite | null;
  readonly ledLitHex: number;
  readonly ledUnlitHex: number;
  readonly sevenSegGfx: readonly Graphics[];
  readonly sevenSegHaloGfx: readonly Graphics[];
  readonly sevenSegActiveLow: boolean;
  readonly colorLedLensGfx: Graphics | null;
  readonly colorLedSpecularGfx: Graphics | null;
  readonly colorLedHaloSprite: Sprite | null;
  readonly scopePipGfx: readonly Graphics[];
  readonly input8IncFillGfx: Graphics | null;
  readonly input8IncBorderGfx: Graphics | null;
  readonly input8DecFillGfx: Graphics | null;
  readonly input8DecBorderGfx: Graphics | null;
  readonly valueReadoutText: Text | null;
  readonly defaultByteValue: number;
  readonly displayRadix: DisplayRadix;
  readonly displaySigned: boolean;
  lastDisplayedByte: number;
  lastDisplayedRadix: DisplayRadix | '';
  lastDisplayedSigned: boolean;
  readonly switchThumbGfx: Graphics | null;
  readonly switchBorderGfx: Graphics | null;
  readonly defaultSwitchState: LogicLevel;
  readonly buttonCapGfx: Graphics | null;
  readonly buttonZoneGfx: Graphics | null;
  readonly clockWaveGfx: Graphics | null;
  readonly portOutlineGfx: Graphics | null;
  readonly aluOpText: Text | null;
  aluOpNodeIds: readonly [NodeId | undefined, NodeId | undefined, NodeId | undefined] | null;
  lastDisplayedAluOp: number;
  readonly asciiDisplayText: Text | null;
  readonly asciiStagingBuf: Uint8Array | null;
  lastAsciiString: string;
  lastWorldAsciiString: string;
  readonly dotMatrixSource: BufferImageSource | null;
  readonly dotMatrixTexture: Texture | null;
  readonly dotMatrixRgbaBuffer: Uint8Array | null;
  readonly dotMatrixVramStaging: Uint8Array | null;
  lastVramDirtyGen: number;
  readonly isPinned: boolean;
  readonly hudCard: PinnedHudCardEntry | null;
  readonly asciiKeyCharText: Text | null;
  readonly asciiHexText: Text | null;
  readonly asciiKeycapFillGfx: Graphics | null;
  readonly asciiKeycapBorderGfx: Graphics | null;
  readonly asciiArmedRingGfx: Graphics | null;
  readonly asciiArmedPillBgGfx: Graphics | null;
  readonly asciiArmedPillText: Text | null;
  isAsciiArmed: boolean;
  readoutPinNodeIds: readonly (NodeId | undefined)[] | null;
  readoutPinNodeIdsB: readonly (NodeId | undefined)[] | null;
  readonly regfileQbText: Text | null;
}

interface PooledWireEntry {
  readonly container: Container;
  readonly glowGfx: Graphics;
  readonly coreGfx: Graphics;
}

interface PooledPinDotEntry {
  readonly dotContainer: Container;
  readonly dotFillGfx: Graphics;
  readonly dotRingGfx: Graphics;
}

const MAX_WIRE_POOL_SIZE = 2500;
const MAX_PIN_DOT_POOL_SIZE = 1500;

export interface SceneSyncInput {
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
  readonly gridVisible: boolean;
  readonly pinnedEnabled?: boolean;
  readonly hudTopInset?: number;
  readonly armedAsciiInputId?: ComponentId | null;
}

export class SchematicScene {
  readonly stage: Container;
  readonly gridLayer: Container;
  readonly worldContainer: Container;
  readonly annotationBackLayer: Container;
  readonly wireLayer: Container;
  readonly junctionLayer: Container;
  readonly componentLayer: Container;
  readonly labelLayer: Container;
  readonly overlayLayer: Container;
  readonly pinnedHudLayer: Container;

  private readonly assets: RendererAssets;
  private readonly gridMinorDots: TilingSprite;
  private readonly gridMajorLines: Graphics;
  private readonly contentionContainer: Container;
  private readonly contentionLinesGfx: Graphics;
  private readonly contentionDotsGfx: Graphics;
  private readonly contentionPillsContainer: Container;
  private readonly selectionOverlayGfx: Graphics;
  private readonly selectionHandlesContainer: Container;
  private readonly selectionHandlePool: Graphics[] = [];
  private readonly interactiveOverlayGfx: Graphics;
  private readonly pinnedTrayGfx: Graphics;

  private readonly wireMap = new Map<WireId, SceneWireEntry>();
  private wireList: SceneWireEntry[] = [];
  private readonly wirePool: PooledWireEntry[] = [];
  private readonly pinDotPool: PooledPinDotEntry[] = [];
  private readonly junctionMap = new Map<string, SceneJunctionEntry>();
  private junctionList: SceneJunctionEntry[] = [];
  private readonly componentMap = new Map<ComponentId, SceneComponentEntry>();
  private componentList: SceneComponentEntry[] = [];
  private readonly contentionOwnedPillGfx: Graphics[] = [];

  private camera: CameraState = { panX: 48, panY: 72, zoom: 1 };
  private viewport: ViewportSize = { width: 800, height: 600 };
  private gridVisible = true;
  private pinnedEnabled = true;
  private hudTopInset: number = PINNED_HUD_LAYOUT.marginTop;
  private lastGridKey = '';
  private lastDiagnosticsKey = '';
  private lastSyncInput: SceneSyncInput | null = null;
  private lastInteraction: InteractionSnapshot | null = null;
  private conflictedWireIds = new Set<WireId>();
  private conflictedNodeIds = new Set<NodeId>();
  private erroredComponentIds = new Set<ComponentId>();
  private hoveredWireId: WireId | null = null;
  private hoveredComponentId: ComponentId | null = null;
  private hoveredPinKey: string | null = null;
  private snapPinKey: string | null = null;
  private armedAsciiInputId: ComponentId | null = null;
  private destroyed = false;

  constructor(stage: Container, assets: RendererAssets) {
    this.stage = stage;
    this.assets = assets;

    this.gridLayer = new Container();
    this.gridMinorDots = new TilingSprite({
      texture: assets.gridDotTexture,
      width: 800,
      height: 600,
    });
    this.gridMinorDots.tint = RENDERER_COLORS.gridMinorDot;
    this.gridMajorLines = new Graphics();
    this.gridLayer.addChild(this.gridMinorDots, this.gridMajorLines);

    this.worldContainer = new Container();
    this.annotationBackLayer = new Container();
    this.wireLayer = new Container();
    this.junctionLayer = new Container();
    this.componentLayer = new Container();
    this.labelLayer = new Container();
    this.overlayLayer = new Container();

    this.contentionContainer = new Container();
    this.contentionLinesGfx = new Graphics();
    this.contentionDotsGfx = new Graphics();
    this.contentionPillsContainer = new Container();
    this.contentionContainer.addChild(
      this.contentionLinesGfx,
      this.contentionDotsGfx,
      this.contentionPillsContainer,
    );

    this.selectionOverlayGfx = new Graphics();
    this.selectionHandlesContainer = new Container();
    this.interactiveOverlayGfx = new Graphics();

    this.overlayLayer.addChild(
      this.contentionContainer,
      this.selectionOverlayGfx,
      this.selectionHandlesContainer,
      this.interactiveOverlayGfx,
    );

    this.worldContainer.addChild(
      this.annotationBackLayer,
      this.wireLayer,
      this.junctionLayer,
      this.componentLayer,
      this.labelLayer,
      this.overlayLayer,
    );

    this.pinnedHudLayer = new Container();
    this.pinnedTrayGfx = new Graphics();
    this.pinnedTrayGfx.visible = false;
    this.pinnedHudLayer.visible = false;
    this.pinnedHudLayer.addChild(this.pinnedTrayGfx);

    this.stage.addChild(this.gridLayer, this.worldContainer, this.pinnedHudLayer);
    this.updateCameraTransform();
  }

  getWireCount(): number {
    return this.wireList.length;
  }

  getComponentCount(): number {
    return this.componentList.length;
  }

  getJunctionCount(): number {
    return this.junctionList.length;
  }

  setCamera(camera: CameraState, viewport: ViewportSize): void {
    if (this.destroyed) return;
    this.camera = camera;
    this.viewport = viewport;
    this.updateCameraTransform();
    this.refreshSelectionAndHoverOverlay();
  }

  syncState(input: SceneSyncInput): void {
    if (this.destroyed) return;
    const nextPinnedEnabled = input.pinnedEnabled ?? true;
    const nextHudTopInset = input.hudTopInset ?? PINNED_HUD_LAYOUT.marginTop;
    const nextArmedAsciiInputId = input.armedAsciiInputId ?? null;
    const prev = this.lastSyncInput;
    if (
      prev !== null &&
      prev.components === input.components &&
      prev.wires === input.wires &&
      prev.customIcs === input.customIcs &&
      prev.selectedComponentIds === input.selectedComponentIds &&
      prev.selectedWireIds === input.selectedWireIds &&
      prev.compileDiagnostics === input.compileDiagnostics &&
      prev.componentNodes === input.componentNodes &&
      prev.wireNodes === input.wireNodes &&
      prev.junctionPoints === input.junctionPoints &&
      prev.gridVisible === input.gridVisible &&
      (prev.pinnedEnabled ?? true) === nextPinnedEnabled &&
      (prev.hudTopInset ?? PINNED_HUD_LAYOUT.marginTop) === nextHudTopInset &&
      (prev.armedAsciiInputId ?? null) === nextArmedAsciiInputId
    ) {
      return;
    }
    this.lastSyncInput = input;
    const prevGridVisible = this.gridVisible;
    this.gridVisible = input.gridVisible;
    this.pinnedEnabled = nextPinnedEnabled;
    this.hudTopInset = nextHudTopInset;
    this.armedAsciiInputId = nextArmedAsciiInputId;
    if (prevGridVisible !== this.gridVisible) {
      this.updateGridLayer();
    }

    const selectedCompSet = new Set<ComponentId>(input.selectedComponentIds);
    const selectedWireSet = new Set<WireId>(input.selectedWireIds);

    // Collect diagnostics / contention metadata
    this.conflictedWireIds = new Set<WireId>();
    this.conflictedNodeIds = new Set<NodeId>();
    this.erroredComponentIds = new Set<ComponentId>();
    for (const diag of input.compileDiagnostics) {
      if (diag.componentId !== undefined) {
        this.erroredComponentIds.add(diag.componentId);
      }
      if (diag.secondaryComponentId !== undefined) {
        this.erroredComponentIds.add(diag.secondaryComponentId);
      }
      if (diag.code === 'MULTI_DRIVER_CONTENTION') {
        if (diag.nodeId !== undefined) {
          this.conflictedNodeIds.add(diag.nodeId);
        }
        if (diag.conflictedWireIds !== undefined) {
          for (const wid of diag.conflictedWireIds) {
            this.conflictedWireIds.add(wid);
          }
        }
      }
    }

    this.reconcileWires(input.wires, input.wireNodes, selectedWireSet);
    this.reconcileJunctions(input.junctionPoints);
    this.reconcileComponents(input, selectedCompSet);
    this.reconcileContentionOverlay(input);
    this.layoutPinnedHud();
    this.applyLodVisibility();
    if (this.lastInteraction !== null) {
      this.syncInput8ActuatorHighlight(this.lastInteraction);
    }
    this.refreshSelectionAndHoverOverlay();
  }

  syncInteraction(snapshot: InteractionSnapshot): void {
    if (this.destroyed) return;
    const prevHoveredWire = this.hoveredWireId;
    const prevHoveredComp = this.hoveredComponentId;
    const prevHoveredPin = this.hoveredPinKey;
    const prevSnapPin = this.snapPinKey;

    this.lastInteraction = snapshot;
    this.hoveredWireId = snapshot.hover.kind === 'wire' ? (snapshot.hover.wireId ?? null) : null;
    this.hoveredComponentId =
      snapshot.hover.kind === 'component' || snapshot.hover.kind === 'inner-actuator'
        ? (snapshot.hover.componentId ?? null)
        : null;
    this.hoveredPinKey =
      snapshot.hover.kind === 'pin' && snapshot.hover.componentId !== undefined
        ? `${snapshot.hover.componentId}:${snapshot.hover.pinName ?? ''}`
        : null;
    this.snapPinKey =
      snapshot.wiringPreview?.snapTarget.kind === 'pin'
        ? `${snapshot.wiringPreview.snapTarget.componentId}:${snapshot.wiringPreview.snapTarget.pinName}`
        : null;

    for (const w of this.wireList) {
      w.isHovered = w.id === this.hoveredWireId;
    }

    if (
      prevHoveredWire !== this.hoveredWireId ||
      prevHoveredComp !== this.hoveredComponentId ||
      prevHoveredPin !== this.hoveredPinKey ||
      prevSnapPin !== this.snapPinKey
    ) {
      this.applyLodVisibility();
    }

    this.updateHudCardHoverAndSelection();
    this.applyDragPreviewTransforms(snapshot.dragPreview);
    this.syncInput8ActuatorHighlight(snapshot);
    this.refreshSelectionAndHoverOverlay();
    this.refreshInteractiveOverlay(snapshot);
  }

  /**
   * Zero-allocation 60fps per-frame signal update (`ARCH-005`, `REQ-REND-001`, `REQ-REND-005`).
   * Mutates only `.tint`, `.alpha`, `.visible`, `.x`, and `.scale` on pre-allocated objects.
   */
  updateLiveSignals(
    nodeStates: Uint8Array,
    activeNodeCount: number,
    heldButtons: ReadonlySet<ComponentId>,
    getPendingSwitchLevel: (id: ComponentId) => LogicLevel | undefined,
    getPendingByteInput?: (id: ComponentId) => number | undefined,
    readVramRegion?: ReadVramRegionFn,
  ): void {
    if (this.destroyed) return;

    const zoom = this.camera.zoom;
    const x0 = -this.camera.panX / zoom;
    const y0 = -this.camera.panY / zoom;
    const x1 = (this.viewport.width - this.camera.panX) / zoom;
    const y1 = (this.viewport.height - this.camera.panY) / zoom;
    const vMinX = (x0 < x1 ? x0 : x1) - 48;
    const vMinY = (y0 < y1 ? y0 : y1) - 48;
    const vMaxX = (x0 > x1 ? x0 : x1) + 48;
    const vMaxY = (y0 > y1 ? y0 : y1) + 48;

    const minWireScreen = RENDERER_STROKES.wireMinScreenWidthPx / zoom;
    const wireLowW =
      RENDERER_METRICS.wireLowStrokePx > minWireScreen
        ? RENDERER_METRICS.wireLowStrokePx
        : minWireScreen;
    const wireHighW =
      RENDERER_METRICS.wireHighStrokePx > minWireScreen
        ? RENDERER_METRICS.wireHighStrokePx
        : minWireScreen;
    const wireSelGlowW =
      RENDERER_METRICS.wireSelectedGlowPx > minWireScreen
        ? RENDERER_METRICS.wireSelectedGlowPx
        : minWireScreen;
    const wireHoverGlowW =
      RENDERER_METRICS.wireHoverHaloPx > minWireScreen
        ? RENDERER_METRICS.wireHoverHaloPx
        : minWireScreen;
    const wireContendW =
      RENDERER_METRICS.wireContentionStrokePx > minWireScreen
        ? RENDERER_METRICS.wireContentionStrokePx
        : minWireScreen;

    // 1. Wires
    const wires = this.wireList;
    for (let i = 0; i < wires.length; i++) {
      const w = wires[i];
      if (w === undefined) continue;
      if (
        w.bounds.maxX < vMinX ||
        w.bounds.minX > vMaxX ||
        w.bounds.maxY < vMinY ||
        w.bounds.minY > vMaxY
      ) {
        continue;
      }

      const nid = w.nodeId;
      const isHigh =
        nid !== undefined && nid >= 0 && nid < activeNodeCount && nid < nodeStates.length
          ? ((nodeStates[nid] ?? 0) & 1) === 1
          : false;

      let thickness = isHigh ? wireHighW : wireLowW;
      if (w.isConflicted) {
        thickness = wireContendW;
        w.coreGfx.tint = RENDERER_COLORS.dangerBright;
        w.coreGfx.alpha = RENDERER_ALPHAS.opaque;
      } else if (w.isSelected) {
        thickness = wireHighW;
        w.coreGfx.tint = RENDERER_COLORS.wireSelectedCore;
        w.coreGfx.alpha = RENDERER_ALPHAS.opaque;
      } else if (w.isHovered) {
        w.coreGfx.tint = RENDERER_COLORS.wireHover;
        w.coreGfx.alpha = RENDERER_ALPHAS.wireHoverCore;
      } else if (isHigh) {
        w.coreGfx.tint = RENDERER_COLORS.signalHigh;
        w.coreGfx.alpha = RENDERER_ALPHAS.opaque;
      } else {
        w.coreGfx.tint = RENDERER_COLORS.signalLow;
        w.coreGfx.alpha = RENDERER_ALPHAS.opaque;
      }

      const coreSpan = w.lengthPx + thickness;
      if (w.isHorizontal) {
        w.coreGfx.scale.set(coreSpan, thickness);
      } else {
        w.coreGfx.scale.set(thickness, coreSpan);
      }

      if (w.isSelected) {
        w.glowGfx.visible = true;
        w.glowGfx.tint = RENDERER_COLORS.wireSelectedGlow;
        w.glowGfx.alpha = RENDERER_ALPHAS.wireSelectedGlow;
        const glowSpan = w.lengthPx + wireSelGlowW;
        if (w.isHorizontal) {
          w.glowGfx.scale.set(glowSpan, wireSelGlowW);
        } else {
          w.glowGfx.scale.set(wireSelGlowW, glowSpan);
        }
      } else if (w.isHovered) {
        w.glowGfx.visible = true;
        w.glowGfx.tint = RENDERER_COLORS.wireHover;
        w.glowGfx.alpha = RENDERER_ALPHAS.wireHoverHalo;
        const glowSpan = w.lengthPx + wireHoverGlowW;
        if (w.isHorizontal) {
          w.glowGfx.scale.set(glowSpan, wireHoverGlowW);
        } else {
          w.glowGfx.scale.set(wireHoverGlowW, glowSpan);
        }
      } else {
        w.glowGfx.visible = false;
      }
    }

    // 2. Junction dots
    const junctions = this.junctionList;
    for (let i = 0; i < junctions.length; i++) {
      const j = junctions[i];
      if (j === undefined) continue;
      if (
        j.bounds.maxX < vMinX ||
        j.bounds.minX > vMaxX ||
        j.bounds.maxY < vMinY ||
        j.bounds.minY > vMaxY
      ) {
        continue;
      }
      if (j.isContended) {
        j.dotGfx.tint = RENDERER_COLORS.dangerBright;
      } else {
        const nid = j.nodeId;
        const isHigh =
          nid !== undefined && nid >= 0 && nid < activeNodeCount && nid < nodeStates.length
            ? ((nodeStates[nid] ?? 0) & 1) === 1
            : false;
        j.dotGfx.tint = isHigh ? RENDERER_COLORS.signalHigh : RENDERER_COLORS.signalLow;
      }
    }

    // 3. Components (pins, LEDs, switches, buttons, clocks) + PiP Corner Pinned HUD Cards
    const comps = this.componentList;
    for (let i = 0; i < comps.length; i++) {
      const c = comps[i];
      if (c === undefined) continue;
      const worldVisible = !(
        c.bounds.maxX < vMinX ||
        c.bounds.minX > vMaxX ||
        c.bounds.maxY < vMinY ||
        c.bounds.minY > vMaxY
      );
      const hud = c.hudCard;
      const hudVisible = this.pinnedEnabled && hud !== null && hud.wrapper.visible;
      if (!worldVisible && !hudVisible) {
        continue;
      }

      let primaryLevel = -1; // -1 = uncompiled, 0 = low, 1 = high
      let pendingByte: number | undefined;
      if (c.typeId === 'io_button' && heldButtons.has(c.id)) {
        primaryLevel = 1;
      } else if (c.typeId === 'io_switch') {
        const pending = getPendingSwitchLevel(c.id);
        if (pending !== undefined) {
          primaryLevel = pending;
        }
      } else if (
        (c.typeId === 'io_input_8' || c.typeId === 'io_ascii_input') &&
        getPendingByteInput !== undefined
      ) {
        pendingByte = getPendingByteInput(c.id);
      }

      let rawByte = 0;
      let anyCompiled = false;
      const pins = c.pinEntries;
      for (let p = 0; p < pins.length; p++) {
        const pin = pins[p];
        if (pin === undefined) continue;

        let pinLevel = -1;
        if (
          primaryLevel !== -1 &&
          (c.typeId === 'io_button' || c.typeId === 'io_switch') &&
          pin.direction === 'output'
        ) {
          pinLevel = primaryLevel;
        } else if (
          pendingByte !== undefined &&
          (c.typeId === 'io_input_8' || c.typeId === 'io_ascii_input') &&
          pin.direction === 'output'
        ) {
          pinLevel = (pendingByte >>> p) & 1;
        } else {
          const nid = pin.nodeId;
          if (nid !== undefined && nid >= 0 && nid < activeNodeCount && nid < nodeStates.length) {
            pinLevel = (nodeStates[nid] ?? 0) & 1;
          }
        }

        if (pinLevel !== -1) {
          anyCompiled = true;
          if (pinLevel === 1 && p < 8) {
            rawByte |= 1 << p;
          }
        }

        if (p === 0 && primaryLevel === -1) {
          primaryLevel = pinLevel;
        }

        if (worldVisible) {
          if (pinLevel === 1) {
            pin.stubGfx.tint = RENDERER_COLORS.signalHigh;
            pin.dotFillGfx.tint = RENDERER_COLORS.signalHigh;
            pin.dotRingGfx.tint = RENDERER_COLORS.pinHighRing;
          } else if (pinLevel === 0) {
            pin.stubGfx.tint = RENDERER_COLORS.signalLow;
            pin.dotFillGfx.tint = RENDERER_COLORS.pinLowFill;
            pin.dotRingGfx.tint = RENDERER_COLORS.signalLow;
          } else {
            pin.stubGfx.tint = RENDERER_COLORS.pinUnconnected;
            pin.dotFillGfx.tint = RENDERER_COLORS.pinUnconnectedFill;
            pin.dotRingGfx.tint = RENDERER_COLORS.pinUnconnected;
          }
        }
      }

      const isLit =
        primaryLevel === -1 && c.typeId === 'io_switch'
          ? c.defaultSwitchState === 1
          : primaryLevel === 1;

      if (c.ledLensGfx !== null) {
        const lensTint = isLit ? c.ledLitHex : c.ledUnlitHex;
        const specAlpha = isLit ? RENDERER_ALPHAS.ledSpecularLit : RENDERER_ALPHAS.ledSpecularUnlit;
        const haloAlpha = isLit ? RENDERER_ALPHAS.ledHaloLit : RENDERER_ALPHAS.ledHaloUnlit;
        if (worldVisible) {
          c.ledLensGfx.tint = lensTint;
          if (c.ledSpecularGfx !== null) {
            c.ledSpecularGfx.alpha = specAlpha;
          }
          if (c.ledHaloSprite !== null) {
            c.ledHaloSprite.tint = c.ledLitHex;
            c.ledHaloSprite.alpha = haloAlpha;
            c.ledHaloSprite.visible = isLit;
          }
        }
        if (hudVisible && hud.ledLensGfx !== null) {
          hud.ledLensGfx.tint = lensTint;
          if (hud.ledSpecularGfx !== null) {
            hud.ledSpecularGfx.alpha = specAlpha;
          }
          if (hud.ledHaloSprite !== null) {
            hud.ledHaloSprite.tint = c.ledLitHex;
            hud.ledHaloSprite.alpha = haloAlpha;
            hud.ledHaloSprite.visible = isLit;
          }
        }
      } else if (c.sevenSegGfx.length === 8) {
        for (let p = 0; p < 8; p++) {
          const bit = (rawByte >>> p) & 1;
          const segLit = c.sevenSegActiveLow ? bit === 0 : bit === 1;
          const segTint = segLit ? c.ledLitHex : c.ledUnlitHex;
          const haloAlpha = segLit ? RENDERER_ALPHAS.ledHaloLit : RENDERER_ALPHAS.ledHaloUnlit;
          if (worldVisible) {
            const segGfx = c.sevenSegGfx[p];
            if (segGfx !== undefined) {
              segGfx.tint = segTint;
            }
            const haloGfx = c.sevenSegHaloGfx[p];
            if (haloGfx !== undefined) {
              haloGfx.visible = segLit;
              haloGfx.tint = c.ledLitHex;
              haloGfx.alpha = haloAlpha;
            }
          }
          if (hudVisible && hud.sevenSegGfx.length === 8) {
            const hudSegGfx = hud.sevenSegGfx[p];
            if (hudSegGfx !== undefined) {
              hudSegGfx.tint = segTint;
            }
            const hudHaloGfx = hud.sevenSegHaloGfx[p];
            if (hudHaloGfx !== undefined) {
              hudHaloGfx.visible = segLit;
              hudHaloGfx.tint = c.ledLitHex;
              hudHaloGfx.alpha = haloAlpha;
            }
          }
        }
      } else if (c.colorLedLensGfx !== null) {
        let lensTint: number = RENDERER_COLORS.colorLedUnlit;
        let specAlpha: number = RENDERER_ALPHAS.ledSpecularUnlit;
        let haloVisible = false;
        let haloAlpha: number = RENDERER_ALPHAS.ledHaloUnlit;
        let haloTint = 0;
        if (rawByte !== 0) {
          const r3 = (rawByte >>> 5) & 0x07;
          const g3 = (rawByte >>> 2) & 0x07;
          const b2 = rawByte & 0x03;
          const r8 = (r3 << 5) | (r3 << 2) | (r3 >>> 1);
          const g8 = (g3 << 5) | (g3 << 2) | (g3 >>> 1);
          const b8 = b2 * 85;
          const hex = ((r8 << 16) | (g8 << 8) | b8) >>> 0;
          lensTint = hex;
          specAlpha = RENDERER_ALPHAS.ledSpecularLit;
          haloVisible = true;
          haloAlpha = RENDERER_ALPHAS.ledHaloLit;
          haloTint = hex;
        }
        if (worldVisible) {
          c.colorLedLensGfx.tint = lensTint;
          if (c.colorLedSpecularGfx !== null) {
            c.colorLedSpecularGfx.alpha = specAlpha;
          }
          if (c.colorLedHaloSprite !== null) {
            c.colorLedHaloSprite.visible = haloVisible;
            c.colorLedHaloSprite.alpha = haloAlpha;
            if (haloVisible) {
              c.colorLedHaloSprite.tint = haloTint;
            }
          }
        }
        if (hudVisible && hud.colorLedLensGfx !== null) {
          hud.colorLedLensGfx.tint = lensTint;
          if (hud.colorLedSpecularGfx !== null) {
            hud.colorLedSpecularGfx.alpha = specAlpha;
          }
          if (hud.colorLedHaloSprite !== null) {
            hud.colorLedHaloSprite.visible = haloVisible;
            hud.colorLedHaloSprite.alpha = haloAlpha;
            if (haloVisible) {
              hud.colorLedHaloSprite.tint = haloTint;
            }
          }
        }
      } else if (c.typeId === 'io_input_8') {
        const byte =
          pendingByte !== undefined
            ? pendingByte & 0xff
            : anyCompiled
              ? rawByte
              : c.defaultByteValue;
        const worldDirty =
          worldVisible &&
          c.valueReadoutText !== null &&
          (byte !== c.lastDisplayedByte || c.displayRadix !== c.lastDisplayedRadix);
        const hudDirty =
          hudVisible &&
          hud.valueReadoutText !== null &&
          (byte !== hud.lastDisplayedByte || c.displayRadix !== hud.lastDisplayedRadix);
        if (worldDirty || hudDirty) {
          const formatted = formatByteValue(byte, c.displayRadix, false);
          if (worldDirty && c.valueReadoutText !== null) {
            c.lastDisplayedByte = byte;
            c.lastDisplayedRadix = c.displayRadix;
            c.valueReadoutText.text = formatted;
          }
          if (hudDirty && hud.valueReadoutText !== null) {
            hud.lastDisplayedByte = byte;
            hud.lastDisplayedRadix = c.displayRadix;
            hud.valueReadoutText.text = formatted;
          }
        }
      } else if (c.typeId === 'io_ascii_input') {
        const byte =
          pendingByte !== undefined
            ? pendingByte & 0xff
            : anyCompiled
              ? rawByte
              : c.defaultByteValue;
        const worldDirty =
          worldVisible && c.asciiKeyCharText !== null && byte !== c.lastDisplayedByte;
        const hudDirty =
          hudVisible && hud.asciiKeyCharText !== null && byte !== hud.lastDisplayedByte;
        if (worldDirty || hudDirty) {
          const charStr = formatAsciiKeycapChar(byte);
          const hexStr = formatAsciiHexByte(byte);
          if (worldDirty && c.asciiKeyCharText !== null) {
            c.lastDisplayedByte = byte;
            c.asciiKeyCharText.text = charStr;
            if (c.asciiHexText !== null) {
              c.asciiHexText.text = hexStr;
            }
          }
          if (hudDirty && hud.asciiKeyCharText !== null) {
            hud.lastDisplayedByte = byte;
            hud.asciiKeyCharText.text = charStr;
            if (hud.asciiHexText !== null) {
              hud.asciiHexText.text = hexStr;
            }
          }
        }
      } else if (c.typeId === 'io_scope_8') {
        const byte = anyCompiled ? rawByte : 0;
        if (worldVisible) {
          for (let p = 0; p < c.scopePipGfx.length; p++) {
            const pip = c.scopePipGfx[p];
            if (pip !== undefined) {
              pip.tint =
                ((byte >>> p) & 1) === 1 ? RENDERER_COLORS.signalHigh : RENDERER_COLORS.scopePipOff;
            }
          }
        }
        if (hudVisible) {
          for (let p = 0; p < hud.scopePipGfx.length; p++) {
            const pip = hud.scopePipGfx[p];
            if (pip !== undefined) {
              pip.tint =
                ((byte >>> p) & 1) === 1 ? RENDERER_COLORS.signalHigh : RENDERER_COLORS.scopePipOff;
            }
          }
        }
        const worldDirty =
          worldVisible &&
          c.valueReadoutText !== null &&
          (byte !== c.lastDisplayedByte ||
            c.displayRadix !== c.lastDisplayedRadix ||
            c.displaySigned !== c.lastDisplayedSigned);
        const hudDirty =
          hudVisible &&
          hud.valueReadoutText !== null &&
          (byte !== hud.lastDisplayedByte ||
            c.displayRadix !== hud.lastDisplayedRadix ||
            c.displaySigned !== hud.lastDisplayedSigned);
        if (worldDirty || hudDirty) {
          const formatted = formatByteValue(byte, c.displayRadix, c.displaySigned);
          if (worldDirty && c.valueReadoutText !== null) {
            c.lastDisplayedByte = byte;
            c.lastDisplayedRadix = c.displayRadix;
            c.lastDisplayedSigned = c.displaySigned;
            c.valueReadoutText.text = formatted;
          }
          if (hudDirty && hud.valueReadoutText !== null) {
            hud.lastDisplayedByte = byte;
            hud.lastDisplayedRadix = c.displayRadix;
            hud.lastDisplayedSigned = c.displaySigned;
            hud.valueReadoutText.text = formatted;
          }
        }
      } else if (c.switchThumbGfx !== null) {
        const thumbX = isLit ? 28 : 16;
        const thumbTint = isLit
          ? RENDERER_COLORS.actuatorActiveStroke
          : RENDERER_COLORS.labelSecondary;
        const borderTint = isLit
          ? RENDERER_COLORS.actuatorActiveStroke
          : RENDERER_COLORS.actuatorIdleStroke;
        if (worldVisible) {
          c.switchThumbGfx.x = thumbX;
          c.switchThumbGfx.tint = thumbTint;
          if (c.switchBorderGfx !== null) {
            c.switchBorderGfx.tint = borderTint;
          }
        }
        if (hudVisible && hud.switchThumbGfx !== null) {
          hud.switchThumbGfx.x = thumbX;
          hud.switchThumbGfx.tint = thumbTint;
          if (hud.switchBorderGfx !== null) {
            hud.switchBorderGfx.tint = borderTint;
          }
        }
      } else if (c.buttonCapGfx !== null) {
        const btnTint = isLit
          ? RENDERER_COLORS.actuatorActiveStroke
          : RENDERER_COLORS.actuatorIdleStroke;
        const capScale = isLit ? 0.9 : 1.0;
        if (worldVisible) {
          c.buttonCapGfx.tint = btnTint;
          c.buttonCapGfx.scale.set(capScale);
          if (c.buttonZoneGfx !== null) {
            c.buttonZoneGfx.tint = btnTint;
          }
        }
        if (hudVisible && hud.buttonCapGfx !== null) {
          hud.buttonCapGfx.tint = btnTint;
          hud.buttonCapGfx.scale.set(capScale);
          if (hud.buttonZoneGfx !== null) {
            hud.buttonZoneGfx.tint = btnTint;
          }
        }
      } else if (c.clockWaveGfx !== null) {
        if (worldVisible) {
          c.clockWaveGfx.tint = isLit ? RENDERER_COLORS.signalHigh : RENDERER_COLORS.signalLow;
        }
      } else if (c.aluOpText !== null && c.aluOpNodeIds !== null) {
        if (worldVisible) {
          const b0 =
            resolveSignalLevel(c.aluOpNodeIds[0], nodeStates, activeNodeCount) === 1 ? 1 : 0;
          const b1 =
            resolveSignalLevel(c.aluOpNodeIds[1], nodeStates, activeNodeCount) === 1 ? 1 : 0;
          const b2 =
            resolveSignalLevel(c.aluOpNodeIds[2], nodeStates, activeNodeCount) === 1 ? 1 : 0;
          const op = (b2 << 2) | (b1 << 1) | b0;
          if (op !== c.lastDisplayedAluOp) {
            c.lastDisplayedAluOp = op;
            c.aluOpText.text = ALU_OPCODE_TABLE[op]?.mnemonic ?? 'ADD';
          }
        }
      } else if (c.readoutPinNodeIds !== null && c.valueReadoutText !== null) {
        if (worldVisible) {
          if (c.typeId === 'seq_reg_8' || c.typeId === 'seq_pc_8') {
            const val = readPinByte(c.readoutPinNodeIds, 0, 8, nodeStates, activeNodeCount);
            if (val !== c.lastDisplayedByte) {
              c.lastDisplayedByte = val;
              c.valueReadoutText.text = formatAsciiHexByte(val);
            }
          } else if (c.typeId === 'seq_reg_4') {
            const val = readPinByte(c.readoutPinNodeIds, 0, 4, nodeStates, activeNodeCount);
            if (val !== c.lastDisplayedByte) {
              c.lastDisplayedByte = val;
              c.valueReadoutText.text = `0x${val.toString(16).toUpperCase()}`;
            }
          } else if (c.typeId === 'seq_regfile_4x8' && c.readoutPinNodeIdsB !== null) {
            const qa = readPinByte(c.readoutPinNodeIds, 0, 8, nodeStates, activeNodeCount);
            const qb = readPinByte(c.readoutPinNodeIdsB, 0, 8, nodeStates, activeNodeCount);
            const ra = readPinByte(c.readoutPinNodeIdsB, 8, 2, nodeStates, activeNodeCount);
            const rb = readPinByte(c.readoutPinNodeIdsB, 10, 2, nodeStates, activeNodeCount);
            const packed = ((ra << 18) | (rb << 16) | (qa << 8) | qb) >>> 0;
            if (packed !== c.lastDisplayedByte) {
              c.lastDisplayedByte = packed;
              c.valueReadoutText.text = `QA[R${ra}]: ${formatAsciiHexByte(qa)}`;
              if (c.regfileQbText !== null) {
                c.regfileQbText.text = `QB[R${rb}]: ${formatAsciiHexByte(qb)}`;
              }
            }
          } else if (c.typeId === 'seq_ring_4') {
            const mask = readPinByte(c.readoutPinNodeIds, 0, 4, nodeStates, activeNodeCount);
            const compiledFlag = anyCompiled ? 16 : 0;
            const packed = compiledFlag | mask;
            if (packed !== c.lastDisplayedByte) {
              c.lastDisplayedByte = packed;
              c.valueReadoutText.text =
                (mask & 1) !== 0
                  ? 'T0'
                  : (mask & 2) !== 0
                    ? 'T1'
                    : (mask & 4) !== 0
                      ? 'T2'
                      : (mask & 8) !== 0
                        ? 'T3'
                        : anyCompiled
                          ? '--'
                          : 'T0';
            }
          }
        }
      } else if (c.asciiDisplayText !== null && c.asciiStagingBuf !== null) {
        if (readVramRegion !== undefined) {
          const vram = readVramRegion(c.id, c.asciiStagingBuf);
          if (vram !== null && vram.dirtyGeneration !== c.lastVramDirtyGen) {
            c.lastVramDirtyGen = vram.dirtyGeneration;
            const len = Math.min(25, vram.data.length);
            let decoded = '';
            for (let k = 0; k < len; k++) {
              const byte = vram.data[k] ?? 0x20;
              decoded += byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : '?';
            }
            if (len < 25) {
              decoded = decoded.padEnd(25, ' ');
            }
            c.lastAsciiString = decoded;
          } else if (vram === null && c.lastVramDirtyGen !== -1) {
            c.lastVramDirtyGen = -1;
            c.lastAsciiString = '                         ';
          }
        }
        if (worldVisible && c.lastWorldAsciiString !== c.lastAsciiString) {
          c.lastWorldAsciiString = c.lastAsciiString;
          c.asciiDisplayText.text = c.lastAsciiString;
        }
        if (
          hudVisible &&
          hud.asciiDisplayText !== null &&
          hud.lastAsciiString !== c.lastAsciiString
        ) {
          hud.lastAsciiString = c.lastAsciiString;
          hud.asciiDisplayText.text = c.lastAsciiString;
        }
      } else if (
        c.dotMatrixSource !== null &&
        c.dotMatrixRgbaBuffer !== null &&
        c.dotMatrixVramStaging !== null
      ) {
        if (readVramRegion !== undefined) {
          const vram = readVramRegion(c.id, c.dotMatrixVramStaging);
          if (vram !== null && vram.dirtyGeneration !== c.lastVramDirtyGen) {
            c.lastVramDirtyGen = vram.dirtyGeneration;
            const src = vram.data;
            const dst = c.dotMatrixRgbaBuffer;
            const pixelCount = Math.min(256, src.length);
            for (let px = 0; px < pixelCount; px++) {
              const v = (src[px] ?? 0) !== 0 ? 255 : 0;
              const off = px * 4;
              dst[off] = v;
              dst[off + 1] = v;
              dst[off + 2] = v;
              dst[off + 3] = v;
            }
            if (pixelCount < 256) {
              dst.fill(0, pixelCount * 4);
            }
            c.dotMatrixSource.update();
          } else if (vram === null && c.lastVramDirtyGen !== -1) {
            c.lastVramDirtyGen = -1;
            c.dotMatrixRgbaBuffer.fill(0);
            c.dotMatrixSource.update();
          }
        }
      }
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    for (const pillGfx of this.contentionOwnedPillGfx) {
      if (!pillGfx.destroyed) {
        pillGfx.destroy({ context: true });
      }
    }
    this.contentionOwnedPillGfx.length = 0;

    for (const c of this.componentList) {
      if (c.ownedNoteBodyText !== null && !c.ownedNoteBodyText.destroyed) {
        c.ownedNoteBodyText.mask = null;
      }
      if (c.ownedAnnoClipMaskGfx !== null && !c.ownedAnnoClipMaskGfx.destroyed) {
        c.ownedAnnoClipMaskGfx.destroy({ context: true });
      }
      if (c.ownedNoteTextStyle !== null) {
        c.ownedNoteTextStyle.destroy();
      }
      if (c.warningPillGfx !== null && !c.warningPillGfx.destroyed) {
        c.warningPillGfx.destroy({ context: true });
      }
      if (c.ownedAnnoBoxGfx !== null && !c.ownedAnnoBoxGfx.destroyed) {
        c.ownedAnnoBoxGfx.destroy({ context: true });
      }
      if (c.hudCard !== null) {
        if (c.hudCard.labelPillGfx !== null && !c.hudCard.labelPillGfx.destroyed) {
          c.hudCard.labelPillGfx.destroy({ context: true });
        }
        if (!c.hudCard.wrapper.destroyed) {
          c.hudCard.wrapper.destroy({ children: true });
        }
      }
      if (c.dotMatrixTexture !== null && !c.dotMatrixTexture.destroyed) {
        c.dotMatrixTexture.destroy(true);
      }
    }

    this.gridMajorLines.destroy({ context: true });
    this.contentionLinesGfx.destroy({ context: true });
    this.contentionDotsGfx.destroy({ context: true });
    this.selectionOverlayGfx.destroy({ context: true });
    this.interactiveOverlayGfx.destroy({ context: true });
    this.pinnedTrayGfx.destroy({ context: true });

    this.gridLayer.destroy({ children: true });
    this.worldContainer.destroy({ children: true });
    this.pinnedHudLayer.destroy({ children: true });

    for (const pooled of this.wirePool) {
      if (!pooled.container.destroyed) {
        pooled.container.destroy({ children: true });
      }
    }
    this.wirePool.length = 0;

    for (const pooled of this.pinDotPool) {
      if (!pooled.dotContainer.destroyed) {
        pooled.dotContainer.destroy({ children: true });
      }
    }
    this.pinDotPool.length = 0;

    this.wireMap.clear();
    this.wireList = [];
    this.junctionMap.clear();
    this.junctionList = [];
    this.componentMap.clear();
    this.componentList = [];
    this.selectionHandlePool.length = 0;
  }

  private updateCameraTransform(): void {
    this.worldContainer.position.set(this.camera.panX, this.camera.panY);
    this.worldContainer.scale.set(this.camera.zoom);
    this.updateGridLayer();
    this.layoutPinnedHud();
    this.applyLodVisibility();
  }

  private updateGridLayer(): void {
    if (
      !Number.isFinite(this.camera.zoom) ||
      this.camera.zoom <= 0 ||
      !Number.isFinite(this.camera.panX) ||
      !Number.isFinite(this.camera.panY)
    ) {
      this.gridMajorLines.clear();
      this.lastGridKey = '';
      return;
    }

    const lod = computeGridLod(this.camera.zoom, this.gridVisible);
    const width = Number.isFinite(this.viewport.width) ? Math.max(1, this.viewport.width) : 800;
    const height = Number.isFinite(this.viewport.height) ? Math.max(1, this.viewport.height) : 600;

    this.gridLayer.visible = lod.showGrid;
    this.gridMinorDots.visible = lod.showMinorDots;
    this.gridMinorDots.alpha = lod.minorDotAlpha;
    this.gridMinorDots.width = width;
    this.gridMinorDots.height = height;
    const tileHalfOffset = (UNIT_PX / 2) * this.camera.zoom;
    this.gridMinorDots.tilePosition.set(
      this.camera.panX - tileHalfOffset,
      this.camera.panY - tileHalfOffset,
    );
    this.gridMinorDots.tileScale.set(this.camera.zoom, this.camera.zoom);

    const gridKey = `${this.gridVisible}:${this.camera.panX}:${this.camera.panY}:${this.camera.zoom}:${width}:${height}`;
    if (gridKey === this.lastGridKey) {
      return;
    }
    this.lastGridKey = gridKey;

    this.gridMajorLines.clear();
    if (!lod.showMajorLines) {
      return;
    }

    const majorStepUnits = lod.majorGridStepUnits;
    const majorStepWorld = majorStepUnits * UNIT_PX;
    const viewBounds = getViewportWorldBounds(this.camera, this.viewport, majorStepWorld);
    const startMajorX = Math.floor(viewBounds.minX / majorStepWorld) * majorStepWorld;
    const endMajorX = Math.ceil(viewBounds.maxX / majorStepWorld) * majorStepWorld;
    const startMajorY = Math.floor(viewBounds.minY / majorStepWorld) * majorStepWorld;
    const endMajorY = Math.ceil(viewBounds.maxY / majorStepWorld) * majorStepWorld;

    for (let wx = startMajorX; wx <= endMajorX; wx += majorStepWorld) {
      const sx = Math.round(worldToScreen(wx, 0, this.camera).x) + 0.5;
      this.gridMajorLines.moveTo(sx, 0).lineTo(sx, height);
    }
    for (let wy = startMajorY; wy <= endMajorY; wy += majorStepWorld) {
      const sy = Math.round(worldToScreen(0, wy, this.camera).y) + 0.5;
      this.gridMajorLines.moveTo(0, sy).lineTo(width, sy);
    }
    this.gridMajorLines.stroke({
      width: RENDERER_METRICS.gridMajorLineWidthPx,
      color: RENDERER_COLORS.gridMajorLine,
      alpha: lod.majorLineAlpha,
    });
  }

  private applyLodVisibility(): void {
    const lod = computeGridLod(this.camera.zoom, this.gridVisible);

    for (const c of this.componentList) {
      if (c.primaryLabelText !== null) {
        c.primaryLabelText.visible =
          c.primaryLabelIsWarning || lod.showUnselectedPrimaryLabels || c.isSelected || c.hasError;
      }
      if (c.ownedNoteBodyText !== null) {
        c.ownedNoteBodyText.visible = lod.showUnselectedPrimaryLabels || c.isSelected || c.hasError;
      }
      for (const m of c.microObjects) {
        m.visible = lod.showMicroLabels;
      }
      for (const p of c.pinEntries) {
        const pinKey = `${c.id}:${p.pinName}`;
        p.dotContainer.visible =
          lod.showPinDots || pinKey === this.hoveredPinKey || pinKey === this.snapPinKey;
      }
    }

    this.contentionPillsContainer.visible = lod.showMicroLabels;
  }

  private releaseWireContainer(entry: SceneWireEntry): void {
    if (this.wirePool.length < MAX_WIRE_POOL_SIZE) {
      this.wirePool.push({
        container: entry.container,
        glowGfx: entry.glowGfx,
        coreGfx: entry.coreGfx,
      });
    } else {
      entry.container.destroy({ children: true });
    }
  }

  private reconcileWires(
    wires: readonly WireSegment[],
    wireNodes: ReadonlyMap<WireId, NodeId>,
    selectedWireSet: ReadonlySet<WireId>,
  ): void {
    const nextIds = wires.map((w) => w.id);
    const { toRemove } = diffIdKeys(this.wireMap.keys(), nextIds);
    if (toRemove.length === this.wireMap.size && toRemove.length > 0) {
      this.wireLayer.removeChildren();
      for (const entry of this.wireMap.values()) {
        this.releaseWireContainer(entry);
      }
      this.wireMap.clear();
    } else {
      for (const id of toRemove) {
        const entry = this.wireMap.get(id);
        if (entry !== undefined) {
          this.wireLayer.removeChild(entry.container);
          this.releaseWireContainer(entry);
          this.wireMap.delete(id);
        }
      }
    }

    const nextList: SceneWireEntry[] = [];
    for (const wire of wires) {
      const nodeId = wireNodes.get(wire.id);
      const isSelected = selectedWireSet.has(wire.id);
      const isConflicted = this.conflictedWireIds.has(wire.id);
      const isHovered = wire.id === this.hoveredWireId;
      const sig = `${wire.x1},${wire.y1},${wire.x2},${wire.y2}`;

      const existing = this.wireMap.get(wire.id);
      if (existing !== undefined && existing.signature === sig) {
        existing.nodeId = nodeId;
        existing.isSelected = isSelected;
        existing.isConflicted = isConflicted;
        existing.isHovered = isHovered;
        nextList.push(existing);
        continue;
      }

      if (existing !== undefined) {
        this.wireLayer.removeChild(existing.container);
        this.releaseWireContainer(existing);
        this.wireMap.delete(wire.id);
      }

      const x1Px = wire.x1 * UNIT_PX;
      const y1Px = wire.y1 * UNIT_PX;
      const x2Px = wire.x2 * UNIT_PX;
      const y2Px = wire.y2 * UNIT_PX;
      const isHorizontal = wire.y1 === wire.y2;
      const lengthPx = isHorizontal ? Math.abs(x2Px - x1Px) : Math.abs(y2Px - y1Px);
      const midX = (x1Px + x2Px) / 2;
      const midY = (y1Px + y2Px) / 2;

      const pooled = this.wirePool.pop();
      let container: Container;
      let glowGfx: Graphics;
      let coreGfx: Graphics;
      if (pooled !== undefined) {
        container = pooled.container;
        glowGfx = pooled.glowGfx;
        coreGfx = pooled.coreGfx;
        container.visible = true;
        container.alpha = 1;
        glowGfx.visible = false;
        glowGfx.tint = 0xffffff;
        glowGfx.alpha = 1;
        glowGfx.scale.set(1, 1);
        coreGfx.visible = true;
        coreGfx.alpha = RENDERER_ALPHAS.opaque;
      } else {
        container = new Container();
        glowGfx = new Graphics(this.assets.unitWireContext);
        glowGfx.visible = false;
        coreGfx = new Graphics(this.assets.unitWireContext);
        container.addChild(glowGfx, coreGfx);
      }

      container.position.set(midX, midY);
      coreGfx.tint = RENDERER_COLORS.signalLow;
      if (isHorizontal) {
        coreGfx.scale.set(
          lengthPx + RENDERER_METRICS.wireLowStrokePx,
          RENDERER_METRICS.wireLowStrokePx,
        );
      } else {
        coreGfx.scale.set(
          RENDERER_METRICS.wireLowStrokePx,
          lengthPx + RENDERER_METRICS.wireLowStrokePx,
        );
      }

      this.wireLayer.addChild(container);

      const entry: SceneWireEntry = {
        id: wire.id,
        signature: sig,
        wire,
        isHorizontal,
        lengthPx,
        bounds: {
          minX: Math.min(x1Px, x2Px) - 6,
          minY: Math.min(y1Px, y2Px) - 6,
          maxX: Math.max(x1Px, x2Px) + 6,
          maxY: Math.max(y1Px, y2Px) + 6,
        },
        nodeId,
        isSelected,
        isHovered,
        isConflicted,
        container,
        glowGfx,
        coreGfx,
      };
      this.wireMap.set(wire.id, entry);
      nextList.push(entry);
    }

    this.wireList = nextList;
  }

  private reconcileJunctions(
    junctionPoints: readonly {
      readonly x: number;
      readonly y: number;
      readonly nodeId: NodeId;
    }[],
  ): void {
    const keys = junctionPoints.map((j) => `${j.x},${j.y}`);
    const { toRemove } = diffIdKeys(this.junctionMap.keys(), keys);
    if (toRemove.length === this.junctionMap.size && toRemove.length > 0) {
      this.junctionLayer.removeChildren();
      for (const entry of this.junctionMap.values()) {
        entry.dotGfx.destroy({ children: true });
      }
      this.junctionMap.clear();
    } else {
      for (const key of toRemove) {
        const entry = this.junctionMap.get(key);
        if (entry !== undefined) {
          this.junctionLayer.removeChild(entry.dotGfx);
          entry.dotGfx.destroy({ children: true });
          this.junctionMap.delete(key);
        }
      }
    }

    const nextList: SceneJunctionEntry[] = [];
    for (const jp of junctionPoints) {
      const key = `${jp.x},${jp.y}`;
      const isContended = this.conflictedNodeIds.has(jp.nodeId);
      const existing = this.junctionMap.get(key);
      if (existing !== undefined) {
        existing.nodeId = jp.nodeId;
        existing.isContended = isContended;
        nextList.push(existing);
        continue;
      }

      const wx = jp.x * UNIT_PX;
      const wy = jp.y * UNIT_PX;
      const r = RENDERER_METRICS.junctionDotRadiusPx;
      const dotGfx = new Graphics(this.assets.junctionDotContext);
      dotGfx.position.set(wx, wy);
      dotGfx.tint = RENDERER_COLORS.signalLow;
      this.junctionLayer.addChild(dotGfx);

      const entry: SceneJunctionEntry = {
        key,
        x: jp.x,
        y: jp.y,
        bounds: { minX: wx - r, minY: wy - r, maxX: wx + r, maxY: wy + r },
        nodeId: jp.nodeId,
        isContended,
        dotGfx,
      };
      this.junctionMap.set(key, entry);
      nextList.push(entry);
    }

    this.junctionList = nextList;
  }

  private reconcileComponents(
    input: SceneSyncInput,
    selectedCompSet: ReadonlySet<ComponentId>,
  ): void {
    const nextIds = input.components.map((c) => c.id);
    const { toRemove } = diffIdKeys(this.componentMap.keys(), nextIds);
    if (toRemove.length === this.componentMap.size && toRemove.length > 0) {
      this.annotationBackLayer.removeChildren();
      this.componentLayer.removeChildren();
      this.labelLayer.removeChildren();
      this.pinnedHudLayer.removeChildren();
      this.pinnedHudLayer.addChild(this.pinnedTrayGfx);
      for (const entry of this.componentMap.values()) {
        this.destroyComponentEntryResources(entry);
      }
      this.componentMap.clear();
    } else {
      for (const id of toRemove) {
        const entry = this.componentMap.get(id);
        if (entry !== undefined) {
          this.removeComponentEntry(entry);
          this.componentMap.delete(id);
        }
      }
    }

    const nextList: SceneComponentEntry[] = [];
    for (const comp of input.components) {
      const isSelected = selectedCompSet.has(comp.id);
      const hasError = this.erroredComponentIds.has(comp.id);
      const pinNodes = input.componentNodes.get(comp.id);
      const customDef = isCustomComponentTypeId(comp.typeId)
        ? input.customIcs.get(comp.typeId)
        : undefined;
      const customFp =
        customDef === undefined
          ? ''
          : `${customDef.name}:${customDef.inputs.map((p) => p.name).join(',')}:${customDef.outputs.map((p) => p.name).join(',')}`;
      const noteText = comp.params.text ?? '';
      const sig = `${comp.typeId}|${comp.x},${comp.y}|${comp.rotation}|${comp.label}|${comp.params.color ?? ''}|${comp.params.readOnly ?? ''}|${comp.params.defaultState ?? ''}|${comp.params.halfPeriodTicks ?? ''}|${comp.params.value ?? ''}|${comp.params.radix ?? ''}|${comp.params.signed ?? ''}|${comp.params.activeLow ?? ''}|${comp.params.width ?? ''}|${comp.params.height ?? ''}|${comp.params.lineStyle ?? ''}|${comp.params.fontSize ?? ''}|${noteText.length}:${noteText}|${comp.params.pinned === true}|${isSelected}|${hasError}|${customFp}`;

      const existing = this.componentMap.get(comp.id);
      if (existing !== undefined && existing.signature === sig) {
        for (const p of existing.pinEntries) {
          p.nodeId = pinNodes?.[p.pinName];
        }
        if (existing.typeId === 'arith_alu_8') {
          existing.aluOpNodeIds = [pinNodes?.op0, pinNodes?.op1, pinNodes?.op2];
        } else if (existing.typeId === 'seq_reg_8' || existing.typeId === 'seq_pc_8') {
          existing.readoutPinNodeIds = [
            pinNodes?.q0,
            pinNodes?.q1,
            pinNodes?.q2,
            pinNodes?.q3,
            pinNodes?.q4,
            pinNodes?.q5,
            pinNodes?.q6,
            pinNodes?.q7,
          ];
        } else if (existing.typeId === 'seq_reg_4') {
          existing.readoutPinNodeIds = [pinNodes?.q0, pinNodes?.q1, pinNodes?.q2, pinNodes?.q3];
        } else if (existing.typeId === 'seq_regfile_4x8') {
          existing.readoutPinNodeIds = [
            pinNodes?.qa0,
            pinNodes?.qa1,
            pinNodes?.qa2,
            pinNodes?.qa3,
            pinNodes?.qa4,
            pinNodes?.qa5,
            pinNodes?.qa6,
            pinNodes?.qa7,
          ];
          existing.readoutPinNodeIdsB = [
            pinNodes?.qb0,
            pinNodes?.qb1,
            pinNodes?.qb2,
            pinNodes?.qb3,
            pinNodes?.qb4,
            pinNodes?.qb5,
            pinNodes?.qb6,
            pinNodes?.qb7,
            pinNodes?.ra0,
            pinNodes?.ra1,
            pinNodes?.rb0,
            pinNodes?.rb1,
          ];
        } else if (existing.typeId === 'seq_ring_4') {
          existing.readoutPinNodeIds = [pinNodes?.t0, pinNodes?.t1, pinNodes?.t2, pinNodes?.t3];
        } else if (existing.typeId === 'io_ascii_input') {
          const nextArmed = this.armedAsciiInputId === comp.id;
          if (existing.isAsciiArmed !== nextArmed) {
            this.applyAsciiArmedVisuals(existing, nextArmed);
          }
        }
        nextList.push(existing);
        continue;
      }

      if (existing !== undefined) {
        this.removeComponentEntry(existing);
        this.componentMap.delete(comp.id);
      }

      const created = this.buildComponentEntry(
        comp,
        sig,
        isSelected,
        hasError,
        pinNodes,
        input.customIcs,
      );
      this.componentMap.set(comp.id, created);
      nextList.push(created);
    }

    this.componentList = nextList;
  }

  private destroyComponentEntryResources(entry: SceneComponentEntry): void {
    if (entry.hudCard !== null) {
      if (entry.hudCard.wrapper.parent !== null) {
        entry.hudCard.wrapper.parent.removeChild(entry.hudCard.wrapper);
      }
      if (entry.hudCard.labelPillGfx !== null && !entry.hudCard.labelPillGfx.destroyed) {
        entry.hudCard.labelPillGfx.destroy({ context: true });
      }
      if (!entry.hudCard.wrapper.destroyed) {
        entry.hudCard.wrapper.destroy({ children: true });
      }
    }
    for (const p of entry.pinEntries) {
      if (this.pinDotPool.length < MAX_PIN_DOT_POOL_SIZE) {
        entry.bodyContainer.removeChild(p.dotContainer);
        this.pinDotPool.push({
          dotContainer: p.dotContainer,
          dotFillGfx: p.dotFillGfx,
          dotRingGfx: p.dotRingGfx,
        });
      }
    }
    if (entry.ownedNoteBodyText !== null && !entry.ownedNoteBodyText.destroyed) {
      entry.ownedNoteBodyText.mask = null;
    }
    if (entry.ownedAnnoClipMaskGfx !== null && !entry.ownedAnnoClipMaskGfx.destroyed) {
      entry.ownedAnnoClipMaskGfx.destroy({ context: true });
    }
    if (entry.ownedNoteTextStyle !== null) {
      entry.ownedNoteTextStyle.destroy();
    }
    if (entry.warningPillGfx !== null && !entry.warningPillGfx.destroyed) {
      entry.warningPillGfx.destroy({ context: true });
    }
    if (entry.ownedAnnoBoxGfx !== null && !entry.ownedAnnoBoxGfx.destroyed) {
      entry.ownedAnnoBoxGfx.destroy({ context: true });
    }
    entry.outerContainer.destroy({ children: true });
    entry.labelContainer.destroy({ children: true });
    if (entry.dotMatrixTexture !== null && !entry.dotMatrixTexture.destroyed) {
      entry.dotMatrixTexture.destroy(true);
    }
  }

  private removeComponentEntry(entry: SceneComponentEntry): void {
    if (entry.outerContainer.parent !== null) {
      entry.outerContainer.parent.removeChild(entry.outerContainer);
    }
    if (entry.labelContainer.parent !== null) {
      entry.labelContainer.parent.removeChild(entry.labelContainer);
    }
    this.destroyComponentEntryResources(entry);
  }

  private buildComponentEntry(
    comp: PlacedComponent,
    signature: string,
    isSelected: boolean,
    hasError: boolean,
    pinNodes: Readonly<Record<string, NodeId>> | undefined,
    customIcs: CustomIcRegistry,
  ): SceneComponentEntry {
    const desc = getComponentDescriptor(comp.typeId, customIcs);
    const baseW = desc?.gridWidth ?? 2;
    const baseH = desc?.gridHeight ?? 2;
    const baseX = comp.x * UNIT_PX;
    const baseY = comp.y * UNIT_PX;
    const bounds = getComponentWorldBounds(comp, customIcs);

    const outerContainer = new Container();
    outerContainer.position.set(baseX, baseY);

    const bodyContainer = new Container();
    if (!isAnnotationTypeId(comp.typeId)) {
      applyTopLeftRotationTransform(bodyContainer, baseW * UNIT_PX, baseH * UNIT_PX, comp.rotation);
    }
    outerContainer.addChild(bodyContainer);

    const labelContainer = new Container();
    if (comp.typeId === 'anno_box' || comp.typeId === 'anno_inline_note') {
      this.annotationBackLayer.addChild(outerContainer);
    } else if (comp.typeId !== 'anno_label') {
      this.componentLayer.addChild(outerContainer);
    }
    this.labelLayer.addChild(labelContainer);

    const microObjects: Container[] = [];
    const pinEntries: ScenePinEntry[] = [];
    const isPinned = isPinnableIoType(comp.typeId) && comp.params.pinned === true;
    const pinnedSpec = isPinned ? getPinnedDisplaySpec(comp.typeId) : null;

    let ledLensGfx: Graphics | null = null;
    let ledSpecularGfx: Graphics | null = null;
    let ledHaloSprite: Sprite | null = null;
    let ledLitHex: number = RENDERER_LED_COLORS.red.lit;
    let ledUnlitHex: number = RENDERER_LED_COLORS.red.unlit;
    const sevenSegGfx: Graphics[] = [];
    const sevenSegHaloGfx: Graphics[] = [];
    const sevenSegActiveLow = comp.params.activeLow === true;
    let colorLedLensGfx: Graphics | null = null;
    let colorLedSpecularGfx: Graphics | null = null;
    let colorLedHaloSprite: Sprite | null = null;
    const scopePipGfx: Graphics[] = [];
    let input8IncFillGfx: Graphics | null = null;
    let input8IncBorderGfx: Graphics | null = null;
    let input8DecFillGfx: Graphics | null = null;
    let input8DecBorderGfx: Graphics | null = null;
    let valueReadoutText: Text | null = null;
    const defaultByteValue =
      (comp.params.value ?? (comp.typeId === 'io_ascii_input' ? 65 : 0)) & 0xff;
    const displayRadix: DisplayRadix = comp.params.radix ?? 'dec';
    const displaySigned = comp.params.signed === true;
    const lastDisplayedByte =
      comp.typeId === 'io_input_8' || comp.typeId === 'io_ascii_input' ? defaultByteValue : 0;
    const lastDisplayedRadix: DisplayRadix | '' =
      comp.typeId === 'io_input_8' || comp.typeId === 'io_scope_8' ? displayRadix : '';
    const lastDisplayedSigned = comp.typeId === 'io_scope_8' ? displaySigned : false;
    let asciiKeyCharText: Text | null = null;
    let asciiHexText: Text | null = null;
    let asciiKeycapFillGfx: Graphics | null = null;
    let asciiKeycapBorderGfx: Graphics | null = null;
    let asciiArmedRingGfx: Graphics | null = null;
    let asciiArmedPillBgGfx: Graphics | null = null;
    let asciiArmedPillText: Text | null = null;
    const isAsciiArmed = this.armedAsciiInputId === comp.id;
    let readoutPinNodeIds: readonly (NodeId | undefined)[] | null = null;
    let readoutPinNodeIdsB: readonly (NodeId | undefined)[] | null = null;
    let regfileQbText: Text | null = null;
    let switchThumbGfx: Graphics | null = null;
    let switchBorderGfx: Graphics | null = null;
    const defaultSwitchState: LogicLevel = comp.params.defaultState === 1 ? 1 : 0;
    let buttonCapGfx: Graphics | null = null;
    let buttonZoneGfx: Graphics | null = null;
    let clockWaveGfx: Graphics | null = null;
    let portOutlineGfx: Graphics | null = null;
    let aluOpText: Text | null = null;
    let aluOpNodeIds: readonly [NodeId | undefined, NodeId | undefined, NodeId | undefined] | null =
      null;
    const lastDisplayedAluOp = 0;
    let asciiDisplayText: Text | null = null;
    let asciiStagingBuf: Uint8Array | null = null;
    let lastAsciiString = '';
    let lastWorldAsciiString = '';
    let dotMatrixSource: BufferImageSource | null = null;
    let dotMatrixTexture: Texture | null = null;
    let dotMatrixRgbaBuffer: Uint8Array | null = null;
    let dotMatrixVramStaging: Uint8Array | null = null;
    const lastVramDirtyGen = -1;
    let ownedAnnoBoxGfx: Graphics | null = null;
    let ownedNoteBodyText: Text | null = null;
    let ownedNoteTextStyle: TextStyle | null = null;
    let ownedAnnoClipMaskGfx: Graphics | null = null;
    let primaryLabelText: Text | null = null;
    let primaryLabelIsWarning = false;
    let warningPillGfx: Graphics | null = null;
    const trimmedLabel = comp.label.trim();

    const bw = baseW * UNIT_PX;
    const bh = baseH * UNIT_PX;
    const addUprightText = (
      text: string,
      localX: number,
      localY: number,
      anchor: { readonly x: number; readonly y: number },
      tint: number,
      style = this.assets.microLabelStyle,
      isMicro = true,
    ): Text => {
      const pt = transformLocalPoint(localX, localY, bw, bh, comp.rotation);
      const unpinnedX = baseX + pt.x;
      const unpinnedY = baseY + pt.y;
      const label = new Text({ text, style, anchor });
      label.position.set(unpinnedX, unpinnedY);
      label.tint = tint;
      labelContainer.addChild(label);
      if (isMicro) {
        microObjects.push(label);
      }
      return label;
    };
    const addComponentLayerUprightText = (
      text: string,
      localX: number,
      localY: number,
      anchor: { readonly x: number; readonly y: number },
      tint: number,
      style = this.assets.microLabelStyle,
      isMicro = true,
    ): Text => {
      const pt = transformLocalPoint(localX, localY, bw, bh, comp.rotation);
      const label = new Text({ text, style, anchor });
      label.position.set(pt.x, pt.y);
      label.rotation = 0;
      label.tint = tint;
      outerContainer.addChild(label);
      if (isMicro) {
        microObjects.push(label);
      }
      return label;
    };

    // 1. Component body & internal actuators
    if (comp.typeId === 'gate_not') {
      bodyContainer.addChild(new Graphics(this.assets.gateNotBody));
    } else if (comp.typeId === 'gate_and') {
      bodyContainer.addChild(new Graphics(this.assets.gateAndBody));
    } else if (comp.typeId === 'gate_nand') {
      bodyContainer.addChild(new Graphics(this.assets.gateNandBody));
    } else if (comp.typeId === 'gate_or') {
      bodyContainer.addChild(new Graphics(this.assets.gateOrBody));
    } else if (comp.typeId === 'gate_nor') {
      bodyContainer.addChild(new Graphics(this.assets.gateNorBody));
    } else if (comp.typeId === 'gate_xor') {
      bodyContainer.addChild(new Graphics(this.assets.gateXorBody));
    } else if (comp.typeId === 'gate_xnor') {
      bodyContainer.addChild(new Graphics(this.assets.gateXnorBody));
    } else if (comp.typeId === 'gate_and_4') {
      bodyContainer.addChild(new Graphics(this.assets.gateAnd4Body));
    } else if (comp.typeId === 'gate_and_8') {
      bodyContainer.addChild(new Graphics(this.assets.gateAnd8Body));
    } else if (comp.typeId === 'gate_nor_4') {
      bodyContainer.addChild(new Graphics(this.assets.gateNor4Body));
    } else if (comp.typeId === 'gate_nor_8') {
      bodyContainer.addChild(new Graphics(this.assets.gateNor8Body));
    } else if (
      (comp.typeId === 'mux_2to1_1' ||
        comp.typeId === 'mux_2to1_4' ||
        comp.typeId === 'mux_2to1_8' ||
        comp.typeId === 'mux_4to1_1' ||
        comp.typeId === 'mux_4to1_4' ||
        comp.typeId === 'mux_4to1_8' ||
        comp.typeId === 'mux_8to1_1') &&
      desc !== undefined
    ) {
      const muxCtx =
        comp.typeId === 'mux_2to1_1'
          ? this.assets.mux2to1_1Body
          : comp.typeId === 'mux_2to1_4'
            ? this.assets.mux2to1_4Body
            : comp.typeId === 'mux_2to1_8'
              ? this.assets.mux2to1_8Body
              : comp.typeId === 'mux_4to1_1'
                ? this.assets.mux4to1_1Body
                : comp.typeId === 'mux_4to1_4'
                  ? this.assets.mux4to1_4Body
                  : comp.typeId === 'mux_4to1_8'
                    ? this.assets.mux4to1_8Body
                    : this.assets.mux8to1_1Body;
      bodyContainer.addChild(new Graphics(muxCtx));
      const badgeLabel =
        comp.typeId === 'mux_8to1_1'
          ? '8:1'
          : comp.typeId === 'mux_4to1_1' ||
              comp.typeId === 'mux_4to1_4' ||
              comp.typeId === 'mux_4to1_8'
            ? '4:1'
            : '2:1';
      const badgePos =
        comp.typeId === 'mux_2to1_1'
          ? { x: 36, y: 36 }
          : comp.typeId === 'mux_2to1_4'
            ? { x: 44, y: 132 }
            : comp.typeId === 'mux_2to1_8'
              ? { x: 46, y: 228 }
              : comp.typeId === 'mux_4to1_1'
                ? { x: 38, y: 60 }
                : comp.typeId === 'mux_4to1_4'
                  ? { x: 46, y: 252 }
                  : comp.typeId === 'mux_4to1_8'
                    ? { x: 58, y: 444 }
                    : { x: 46, y: 120 };
      addComponentLayerUprightText(
        badgeLabel,
        badgePos.x,
        badgePos.y,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.labelPrimary,
        this.assets.icTitleStyle,
      );
      const inAnchor = getRotatedPinTextAnchor('input', comp.rotation);
      const outAnchor = getRotatedPinTextAnchor('output', comp.rotation);
      for (const pin of desc.inputs) {
        addUprightText(pin.name, 12, pin.localY * UNIT_PX, inAnchor, RENDERER_COLORS.labelIcPin);
      }
      for (const pin of desc.outputs) {
        addUprightText(
          pin.name,
          bw - 12,
          pin.localY * UNIT_PX,
          outAnchor,
          RENDERER_COLORS.labelIcPin,
        );
      }
    } else if ((comp.typeId === 'dec_2to4' || comp.typeId === 'dec_3to8') && desc !== undefined) {
      bodyContainer.addChild(
        new Graphics(
          comp.typeId === 'dec_2to4' ? this.assets.dec2to4Body : this.assets.dec3to8Body,
        ),
      );
      addComponentLayerUprightText(
        comp.typeId === 'dec_2to4' ? '2:4' : '3:8',
        bw / 2,
        bh / 2,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.labelPrimary,
        this.assets.icTitleStyle,
      );
      const inAnchor = getRotatedPinTextAnchor('input', comp.rotation);
      const outAnchor = getRotatedPinTextAnchor('output', comp.rotation);
      for (const pin of desc.inputs) {
        const label = pin.name === 'en' ? 'EN' : pin.name;
        addUprightText(label, 12, pin.localY * UNIT_PX, inAnchor, RENDERER_COLORS.labelIcPin);
      }
      for (const pin of desc.outputs) {
        addUprightText(
          pin.name,
          bw - 12,
          pin.localY * UNIT_PX,
          outAnchor,
          RENDERER_COLORS.labelIcPin,
        );
      }
    } else if (comp.typeId === 'seq_reg_8' && desc !== undefined) {
      bodyContainer.addChild(new Graphics(this.assets.seqReg8Body));
      const chevron = new Graphics(this.assets.clkChevron);
      chevron.position.set(8, 11 * UNIT_PX);
      bodyContainer.addChild(chevron);
      addComponentLayerUprightText(
        '8-BIT REG',
        bw / 2,
        92,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.labelSecondary,
        this.assets.badgeMicroStyle,
      );
      valueReadoutText = addComponentLayerUprightText(
        '0x00',
        bw / 2,
        120,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.accentText,
        this.assets.byteReadoutStyle,
        false,
      );
      readoutPinNodeIds = [
        pinNodes?.q0,
        pinNodes?.q1,
        pinNodes?.q2,
        pinNodes?.q3,
        pinNodes?.q4,
        pinNodes?.q5,
        pinNodes?.q6,
        pinNodes?.q7,
      ];
      const inAnchor = getRotatedPinTextAnchor('input', comp.rotation);
      const outAnchor = getRotatedPinTextAnchor('output', comp.rotation);
      for (const pin of desc.inputs) {
        const isClk = pin.name === 'clk';
        const label =
          pin.name === 'we' || pin.name === 'clk' || pin.name === 'rst'
            ? pin.name.toUpperCase()
            : pin.name;
        addUprightText(
          label,
          isClk ? 18 : 12,
          pin.localY * UNIT_PX,
          inAnchor,
          RENDERER_COLORS.labelIcPin,
        );
      }
      for (const pin of desc.outputs) {
        addUprightText(
          pin.name,
          bw - 12,
          pin.localY * UNIT_PX,
          outAnchor,
          RENDERER_COLORS.labelIcPin,
        );
      }
    } else if (comp.typeId === 'seq_reg_4' && desc !== undefined) {
      bodyContainer.addChild(new Graphics(this.assets.seqReg4Body));
      const chevron = new Graphics(this.assets.clkChevron);
      chevron.position.set(8, 7 * UNIT_PX);
      bodyContainer.addChild(chevron);
      addComponentLayerUprightText(
        '4-BIT REG',
        bw / 2,
        46,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.labelSecondary,
        this.assets.badgeMicroStyle,
      );
      valueReadoutText = addComponentLayerUprightText(
        '0x0',
        bw / 2,
        74,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.accentText,
        this.assets.byteReadoutStyle,
        false,
      );
      readoutPinNodeIds = [pinNodes?.q0, pinNodes?.q1, pinNodes?.q2, pinNodes?.q3];
      const inAnchor = getRotatedPinTextAnchor('input', comp.rotation);
      const outAnchor = getRotatedPinTextAnchor('output', comp.rotation);
      for (const pin of desc.inputs) {
        const isClk = pin.name === 'clk';
        const label =
          pin.name === 'we' || pin.name === 'clk' || pin.name === 'rst'
            ? pin.name.toUpperCase()
            : pin.name;
        addUprightText(
          label,
          isClk ? 18 : 12,
          pin.localY * UNIT_PX,
          inAnchor,
          RENDERER_COLORS.labelIcPin,
        );
      }
      for (const pin of desc.outputs) {
        addUprightText(
          pin.name,
          bw - 12,
          pin.localY * UNIT_PX,
          outAnchor,
          RENDERER_COLORS.labelIcPin,
        );
      }
    } else if (comp.typeId === 'seq_pc_8' && desc !== undefined) {
      bodyContainer.addChild(new Graphics(this.assets.seqPc8Body));
      const chevron = new Graphics(this.assets.clkChevron);
      chevron.position.set(8, 12 * UNIT_PX);
      bodyContainer.addChild(chevron);
      addComponentLayerUprightText(
        '8-BIT PC',
        bw / 2,
        92,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.labelSecondary,
        this.assets.badgeMicroStyle,
      );
      valueReadoutText = addComponentLayerUprightText(
        '0x00',
        bw / 2,
        120,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.accentText,
        this.assets.byteReadoutStyle,
        false,
      );
      readoutPinNodeIds = [
        pinNodes?.q0,
        pinNodes?.q1,
        pinNodes?.q2,
        pinNodes?.q3,
        pinNodes?.q4,
        pinNodes?.q5,
        pinNodes?.q6,
        pinNodes?.q7,
      ];
      const inAnchor = getRotatedPinTextAnchor('input', comp.rotation);
      const outAnchor = getRotatedPinTextAnchor('output', comp.rotation);
      for (const pin of desc.inputs) {
        const isClk = pin.name === 'clk';
        const label =
          pin.name === 'load' || pin.name === 'inc' || pin.name === 'clk' || pin.name === 'rst'
            ? pin.name.toUpperCase()
            : pin.name;
        addUprightText(
          label,
          isClk ? 18 : 12,
          pin.localY * UNIT_PX,
          inAnchor,
          RENDERER_COLORS.labelIcPin,
        );
      }
      for (const pin of desc.outputs) {
        const label = pin.name === 'cout' ? 'COUT' : pin.name;
        addUprightText(label, bw - 12, pin.localY * UNIT_PX, outAnchor, RENDERER_COLORS.labelIcPin);
      }
    } else if (comp.typeId === 'seq_regfile_4x8' && desc !== undefined) {
      bodyContainer.addChild(new Graphics(this.assets.seqRegfile4x8Body));
      const chevron = new Graphics(this.assets.clkChevron);
      chevron.position.set(8, 20 * UNIT_PX);
      bodyContainer.addChild(chevron);
      addComponentLayerUprightText(
        'REGFILE 4×8',
        bw / 2,
        56,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.labelSecondary,
        this.assets.badgeMicroStyle,
      );
      valueReadoutText = addComponentLayerUprightText(
        'QA[R0]: 0x00',
        bw / 2,
        104,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.accentText,
        this.assets.badgeMicroStyle,
        false,
      );
      regfileQbText = addComponentLayerUprightText(
        'QB[R0]: 0x00',
        bw / 2,
        312,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.accentText,
        this.assets.badgeMicroStyle,
        false,
      );
      readoutPinNodeIds = [
        pinNodes?.qa0,
        pinNodes?.qa1,
        pinNodes?.qa2,
        pinNodes?.qa3,
        pinNodes?.qa4,
        pinNodes?.qa5,
        pinNodes?.qa6,
        pinNodes?.qa7,
      ];
      readoutPinNodeIdsB = [
        pinNodes?.qb0,
        pinNodes?.qb1,
        pinNodes?.qb2,
        pinNodes?.qb3,
        pinNodes?.qb4,
        pinNodes?.qb5,
        pinNodes?.qb6,
        pinNodes?.qb7,
        pinNodes?.ra0,
        pinNodes?.ra1,
        pinNodes?.rb0,
        pinNodes?.rb1,
      ];
      const inAnchor = getRotatedPinTextAnchor('input', comp.rotation);
      const outAnchor = getRotatedPinTextAnchor('output', comp.rotation);
      for (const pin of desc.inputs) {
        const isClk = pin.name === 'clk';
        const label =
          pin.name === 'we' || pin.name === 'clk' || pin.name === 'rst'
            ? pin.name.toUpperCase()
            : pin.name;
        addUprightText(
          label,
          isClk ? 18 : 12,
          pin.localY * UNIT_PX,
          inAnchor,
          RENDERER_COLORS.labelIcPin,
        );
      }
      for (const pin of desc.outputs) {
        addUprightText(
          pin.name,
          bw - 12,
          pin.localY * UNIT_PX,
          outAnchor,
          RENDERER_COLORS.labelIcPin,
        );
      }
    } else if (comp.typeId === 'seq_ring_4' && desc !== undefined) {
      bodyContainer.addChild(new Graphics(this.assets.seqRing4Body));
      const chevron = new Graphics(this.assets.clkChevron);
      chevron.position.set(8, 1 * UNIT_PX);
      bodyContainer.addChild(chevron);
      addComponentLayerUprightText(
        '4-STEP',
        bw / 2,
        48,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.labelSecondary,
        this.assets.badgeMicroStyle,
      );
      valueReadoutText = addComponentLayerUprightText(
        'T0',
        bw / 2,
        80,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.accentText,
        this.assets.byteReadoutStyle,
        false,
      );
      readoutPinNodeIds = [pinNodes?.t0, pinNodes?.t1, pinNodes?.t2, pinNodes?.t3];
      const inAnchor = getRotatedPinTextAnchor('input', comp.rotation);
      const outAnchor = getRotatedPinTextAnchor('output', comp.rotation);
      for (const pin of desc.inputs) {
        const isClk = pin.name === 'clk';
        addUprightText(
          pin.name.toUpperCase(),
          isClk ? 18 : 12,
          pin.localY * UNIT_PX,
          inAnchor,
          RENDERER_COLORS.labelIcPin,
        );
      }
      for (const pin of desc.outputs) {
        addUprightText(
          pin.name,
          bw - 12,
          pin.localY * UNIT_PX,
          outAnchor,
          RENDERER_COLORS.labelIcPin,
        );
      }
    } else if (comp.typeId === 'seq_roll_latch_8' && desc !== undefined) {
      bodyContainer.addChild(new Graphics(this.assets.rollLatch8Body));
      const chevron = new Graphics(this.assets.clkChevron);
      chevron.position.set(8, 14 * UNIT_PX);
      bodyContainer.addChild(chevron);
      addUprightText('ROLL', bw / 2, 108, { x: 0.5, y: 0.5 }, RENDERER_COLORS.labelSecondary);
      addUprightText('LATCH 8b', bw / 2, 122, { x: 0.5, y: 0.5 }, RENDERER_COLORS.labelSecondary);
      const inAnchor = getRotatedPinTextAnchor('input', comp.rotation);
      const outAnchor = getRotatedPinTextAnchor('output', comp.rotation);
      for (const pin of desc.inputs) {
        const isClk = pin.name === 'clk';
        const label =
          pin.name === 'load' ||
          pin.name === 'dir' ||
          pin.name === 'cin' ||
          pin.name === 'thru_c' ||
          pin.name === 'clk' ||
          pin.name === 'rst'
            ? pin.name.toUpperCase()
            : pin.name;
        addUprightText(
          label,
          isClk ? 18 : 12,
          pin.localY * UNIT_PX,
          inAnchor,
          RENDERER_COLORS.labelIcPin,
        );
      }
      for (const pin of desc.outputs) {
        const label = pin.name === 'cout' ? 'COUT' : pin.name;
        addUprightText(label, bw - 12, pin.localY * UNIT_PX, outAnchor, RENDERER_COLORS.labelIcPin);
      }
    } else if (comp.typeId === 'arith_alu_8' && desc !== undefined) {
      bodyContainer.addChild(new Graphics(this.assets.alu8Body));
      addComponentLayerUprightText(
        'ALU 8b',
        102,
        26,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.labelPrimary,
        this.assets.icTitleStyle,
      );
      aluOpText = addComponentLayerUprightText(
        'ADD',
        102,
        53,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.aluPillText,
        this.assets.icTitleStyle,
        false,
      );
      aluOpNodeIds = [pinNodes?.op0, pinNodes?.op1, pinNodes?.op2];
      const inAnchor = getRotatedPinTextAnchor('input', comp.rotation);
      const outAnchor = getRotatedPinTextAnchor('output', comp.rotation);
      for (const pin of desc.inputs) {
        addUprightText(pin.name, 12, pin.localY * UNIT_PX, inAnchor, RENDERER_COLORS.labelIcPin);
      }
      for (const pin of desc.outputs) {
        const label =
          pin.name === 'zero'
            ? 'Z'
            : pin.name === 'carry'
              ? 'C'
              : pin.name === 'neg'
                ? 'N'
                : pin.name === 'ovf'
                  ? 'V'
                  : pin.name;
        addUprightText(label, bw - 12, pin.localY * UNIT_PX, outAnchor, RENDERER_COLORS.labelIcPin);
      }
    } else if (comp.typeId === 'mem_rw_64k' && desc !== undefined) {
      const isReadOnly = comp.params.readOnly === true;
      bodyContainer.addChild(new Graphics(this.assets.mem64kBody));
      const chevron = new Graphics(this.assets.clkChevron);
      chevron.position.set(8, 28 * UNIT_PX);
      const modeFill = new Graphics(this.assets.memModeBadgeFill);
      modeFill.tint = isReadOnly
        ? RENDERER_COLORS.memRomBadgeFill
        : RENDERER_COLORS.memRamBadgeFill;
      modeFill.alpha = RENDERER_ALPHAS.memBadgeFill;
      const modeBorder = new Graphics(this.assets.memModeBadgeBorder);
      modeBorder.tint = isReadOnly
        ? RENDERER_COLORS.memRomBadgeStroke
        : RENDERER_COLORS.memRamBadgeStroke;
      bodyContainer.addChild(chevron, modeFill, modeBorder);
      addComponentLayerUprightText(
        '64 KiB MEM',
        112,
        32,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.labelPrimary,
        this.assets.icTitleStyle,
      );
      addComponentLayerUprightText(
        isReadOnly ? 'ROM (RO)' : 'RAM (R/W)',
        112,
        59,
        { x: 0.5, y: 0.5 },
        isReadOnly ? RENDERER_COLORS.memRomBadgeText : RENDERER_COLORS.memRamBadgeText,
        this.assets.badgeMicroStyle,
        false,
      );
      const inAnchor = getRotatedPinTextAnchor('input', comp.rotation);
      const outAnchor = getRotatedPinTextAnchor('output', comp.rotation);
      for (const pin of desc.inputs) {
        const isClk = pin.name === 'clk';
        const label = pin.name === 'clk' ? 'CLK' : pin.name === 'rw' ? 'RW' : pin.name;
        addUprightText(
          label,
          isClk ? 18 : 12,
          pin.localY * UNIT_PX,
          inAnchor,
          RENDERER_COLORS.labelIcPin,
        );
      }
      for (const pin of desc.outputs) {
        addUprightText(
          pin.name,
          bw - 12,
          pin.localY * UNIT_PX,
          outAnchor,
          RENDERER_COLORS.labelIcPin,
        );
      }
    } else if (comp.typeId === 'io_ascii_display' && desc !== undefined) {
      bodyContainer.addChild(new Graphics(this.assets.asciiDisplayHousing));
      const chevron = new Graphics(this.assets.clkChevron);
      chevron.position.set(8, 10 * UNIT_PX);
      bodyContainer.addChild(chevron);
      addComponentLayerUprightText(
        'ASCII DISPLAY',
        118,
        32,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.labelSecondary,
        this.assets.badgeMicroStyle,
      );
      addComponentLayerUprightText(
        '25x1',
        308,
        32,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.accentText,
        this.assets.badgeMicroStyle,
      );
      const blankAscii = ' '.repeat(25);
      asciiDisplayText = addComponentLayerUprightText(
        blankAscii,
        199,
        139,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.asciiTextLit,
        this.assets.asciiDisplayStyle,
        false,
      );
      asciiStagingBuf = new Uint8Array(25);
      lastAsciiString = blankAscii;
      lastWorldAsciiString = blankAscii;
      const inAnchor = getRotatedPinTextAnchor('input', comp.rotation);
      for (const pin of desc.inputs) {
        const isClk = pin.name === 'clk';
        const label = pin.name === 'clk' ? 'CLK' : pin.name === 'rst' ? 'RST' : pin.name;
        addUprightText(
          label,
          isClk ? 18 : 12,
          pin.localY * UNIT_PX,
          inAnchor,
          RENDERER_COLORS.labelIcPin,
        );
      }
    } else if (comp.typeId === 'io_dot_matrix_16' && desc !== undefined) {
      const ledColor = comp.params.color ?? 'red';
      const pair = RENDERER_LED_COLORS[ledColor];
      bodyContainer.addChild(new Graphics(this.assets.dotMatrixHousing));
      const chevron = new Graphics(this.assets.clkChevron);
      chevron.position.set(8, 11 * UNIT_PX);
      bodyContainer.addChild(chevron);

      dotMatrixVramStaging = new Uint8Array(256);
      dotMatrixRgbaBuffer = new Uint8Array(16 * 16 * 4);
      dotMatrixSource = new BufferImageSource({
        resource: dotMatrixRgbaBuffer,
        width: 16,
        height: 16,
        format: 'rgba8unorm',
        alphaMode: 'premultiplied-alpha',
        scaleMode: 'nearest',
      });
      dotMatrixTexture = new Texture({ source: dotMatrixSource });
      const dotMatrixSprite = new Sprite({
        texture: dotMatrixTexture,
        x: 75,
        y: 50,
        width: RENDERER_METRICS.dotMatrixViewportPx,
        height: RENDERER_METRICS.dotMatrixViewportPx,
      });
      dotMatrixSprite.tint = pair.lit;
      const dotMatrixGrid = new Graphics(this.assets.dotMatrixGridOverlay);
      dotMatrixGrid.position.set(75, 50);
      bodyContainer.addChild(dotMatrixSprite, dotMatrixGrid);

      addUprightText(
        '16x16 MATRIX',
        187,
        30,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.labelSecondary,
        this.assets.badgeMicroStyle,
      );
      const inAnchor = getRotatedPinTextAnchor('input', comp.rotation);
      for (const pin of desc.inputs) {
        const isClk = pin.name === 'clk';
        const label =
          pin.name === 'clk'
            ? 'CLK'
            : pin.name === 'val'
              ? 'VAL'
              : pin.name === 'rst'
                ? 'RST'
                : pin.name;
        addUprightText(
          label,
          isClk ? 18 : 12,
          pin.localY * UNIT_PX,
          inAnchor,
          RENDERER_COLORS.labelIcPin,
        );
      }
    } else if (comp.typeId === 'io_button') {
      bodyContainer.addChild(new Graphics(this.assets.buttonHousing));
      buttonZoneGfx = new Graphics(this.assets.buttonPlungerZone);
      buttonZoneGfx.position.set(22, 24);
      buttonZoneGfx.tint = RENDERER_COLORS.actuatorIdleStroke;
      buttonCapGfx = new Graphics(this.assets.buttonCap);
      buttonCapGfx.position.set(22, 24);
      buttonCapGfx.tint = RENDERER_COLORS.actuatorIdleStroke;
      bodyContainer.addChild(buttonZoneGfx, buttonCapGfx);
    } else if (comp.typeId === 'io_switch') {
      bodyContainer.addChild(new Graphics(this.assets.switchHousing));
      switchBorderGfx = new Graphics(this.assets.switchRockerBorder);
      switchBorderGfx.tint =
        defaultSwitchState === 1
          ? RENDERER_COLORS.actuatorActiveStroke
          : RENDERER_COLORS.actuatorIdleStroke;
      switchThumbGfx = new Graphics(this.assets.switchThumb);
      switchThumbGfx.position.set(defaultSwitchState === 1 ? 28 : 16, 24);
      switchThumbGfx.tint =
        defaultSwitchState === 1
          ? RENDERER_COLORS.actuatorActiveStroke
          : RENDERER_COLORS.labelSecondary;
      bodyContainer.addChild(switchBorderGfx, switchThumbGfx);
    } else if (comp.typeId === 'io_clock') {
      bodyContainer.addChild(new Graphics(this.assets.clockHousing));
      clockWaveGfx = new Graphics(this.assets.clockWaveGlyph);
      clockWaveGfx.tint = RENDERER_COLORS.signalLow;
      bodyContainer.addChild(clockWaveGfx);

      const ticks = comp.params.halfPeriodTicks ?? 10;
      const pos = transformLocalPoint(22, 33, 48, 48, comp.rotation);
      const clockText = new Text({
        text: `${ticks}t`,
        style: this.assets.microLabelStyle,
        anchor: { x: 0.5, y: 0.5 },
      });
      clockText.position.set(baseX + pos.x, baseY + pos.y);
      clockText.tint = RENDERER_COLORS.labelSecondary;
      labelContainer.addChild(clockText);
      microObjects.push(clockText);
    } else if (comp.typeId === 'io_led') {
      const ledColor = comp.params.color ?? 'red';
      const pair = RENDERER_LED_COLORS[ledColor];
      ledLitHex = pair.lit;
      ledUnlitHex = pair.unlit;

      bodyContainer.addChild(new Graphics(this.assets.ledBezel));
      ledLensGfx = new Graphics(this.assets.ledLens);
      ledLensGfx.tint = ledUnlitHex;
      ledSpecularGfx = new Graphics(this.assets.ledSpecular);
      ledSpecularGfx.alpha = RENDERER_ALPHAS.ledSpecularUnlit;
      ledHaloSprite = new Sprite({
        texture: this.assets.ledHaloTexture,
        anchor: 0.5,
        x: 26,
        y: 24,
        width: RENDERER_METRICS.ledHaloRadiusPx * 2,
        height: RENDERER_METRICS.ledHaloRadiusPx * 2,
        blendMode: 'add',
      });
      ledHaloSprite.tint = ledLitHex;
      ledHaloSprite.alpha = RENDERER_ALPHAS.ledHaloUnlit;
      ledHaloSprite.visible = false;
      bodyContainer.addChild(ledLensGfx, ledSpecularGfx, ledHaloSprite);
    } else if (comp.typeId === 'port_input' || comp.typeId === 'port_output') {
      const isInput = comp.typeId === 'port_input';
      const unlabeled = comp.label.trim().length === 0;
      bodyContainer.addChild(
        new Graphics(isInput ? this.assets.portInputFill : this.assets.portOutputFill),
      );
      portOutlineGfx = new Graphics(
        isInput ? this.assets.portInputOutline : this.assets.portOutputOutline,
      );
      portOutlineGfx.tint = unlabeled
        ? RENDERER_COLORS.warningBright
        : RENDERER_COLORS.symbolStroke;
      bodyContainer.addChild(portOutlineGfx);

      const pos = transformLocalPoint(isInput ? 19 : 27, 24, 48, 48, comp.rotation);
      const tagText = new Text({
        text: isInput ? 'IN' : 'OUT',
        style: this.assets.microLabelStyle,
        anchor: { x: 0.5, y: 0.5 },
      });
      tagText.position.set(baseX + pos.x, baseY + pos.y);
      tagText.tint = RENDERER_COLORS.labelSecondary;
      labelContainer.addChild(tagText);
      microObjects.push(tagText);
    } else if (comp.typeId === 'anno_tunnel') {
      const unlabeled = trimmedLabel.length === 0;
      bodyContainer.addChild(new Graphics(this.assets.annoTunnelFill));
      portOutlineGfx = new Graphics(this.assets.annoTunnelOutline);
      portOutlineGfx.tint = unlabeled
        ? RENDERER_COLORS.warningBright
        : RENDERER_COLORS.symbolStroke;
      bodyContainer.addChild(portOutlineGfx);
      const pos = transformLocalPoint(25, 24, 48, 48, comp.rotation);
      const tagText = new Text({
        text: 'NET',
        style: this.assets.microLabelStyle,
        anchor: { x: 0.5, y: 0.5 },
      });
      tagText.position.set(baseX + pos.x, baseY + pos.y);
      tagText.tint = RENDERER_COLORS.labelSecondary;
      labelContainer.addChild(tagText);
      microObjects.push(tagText);
    } else if (comp.typeId === 'io_const_1') {
      bodyContainer.addChild(new Graphics(this.assets.constOneBody));
      addUprightText('VCC', 22, 22, { x: 0.5, y: 0.5 }, RENDERER_COLORS.labelSecondary);
      addUprightText(
        '1',
        22,
        33,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.accentText,
        this.assets.icTitleStyle,
      );
    } else if (
      comp.typeId === 'ff_d' ||
      comp.typeId === 'ff_t' ||
      comp.typeId === 'ff_sr' ||
      comp.typeId === 'ff_jk'
    ) {
      const isCompact = comp.typeId === 'ff_d' || comp.typeId === 'ff_t';
      bodyContainer.addChild(
        new Graphics(isCompact ? this.assets.ffBody3x3 : this.assets.ffBody3x4),
      );
      const chevron = new Graphics(this.assets.clkChevron);
      chevron.position.set(8, 2 * UNIT_PX);
      bodyContainer.addChild(chevron);

      const centerBadge =
        comp.typeId === 'ff_d'
          ? 'DFF'
          : comp.typeId === 'ff_t'
            ? 'TFF'
            : comp.typeId === 'ff_sr'
              ? 'SR'
              : 'JK';
      addUprightText(
        centerBadge,
        isCompact ? 36 : 44,
        isCompact ? 36 : 48,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.labelSecondary,
      );

      const inAnchor = getRotatedPinTextAnchor('input', comp.rotation);
      const outAnchor = getRotatedPinTextAnchor('output', comp.rotation);
      const topInName =
        comp.typeId === 'ff_d'
          ? 'D'
          : comp.typeId === 'ff_t'
            ? 'T'
            : comp.typeId === 'ff_sr'
              ? 'S'
              : 'J';
      addUprightText(topInName, 12, 1 * UNIT_PX, inAnchor, RENDERER_COLORS.labelIcPin);
      addUprightText('CLK', 18, 2 * UNIT_PX, inAnchor, RENDERER_COLORS.labelIcPin);
      if (!isCompact) {
        addUprightText(
          comp.typeId === 'ff_sr' ? 'R' : 'K',
          12,
          3 * UNIT_PX,
          inAnchor,
          RENDERER_COLORS.labelIcPin,
        );
      }

      addUprightText('Q', bw - 12, 1 * UNIT_PX, outAnchor, RENDERER_COLORS.labelIcPin);
      const qBarY = (isCompact ? 2 : 3) * UNIT_PX;
      const qBarPt = transformLocalPoint(bw - 16, qBarY, bw, bh, comp.rotation);
      const qBarText = new Text({
        text: 'Q',
        style: this.assets.microLabelStyle,
        anchor: { x: 0.5, y: 0.5 },
      });
      qBarText.position.set(baseX + qBarPt.x, baseY + qBarPt.y);
      qBarText.tint = RENDERER_COLORS.labelIcPin;
      const qBarOverbar = new Graphics(this.assets.qBarOverbar);
      qBarOverbar.position.set(baseX + qBarPt.x, baseY + qBarPt.y - 5.5);
      qBarOverbar.tint = RENDERER_COLORS.labelIcPin;
      labelContainer.addChild(qBarText, qBarOverbar);
      microObjects.push(qBarText, qBarOverbar);
    } else if (comp.typeId === 'seq_latch_8' && desc !== undefined) {
      bodyContainer.addChild(new Graphics(this.assets.latch8Body));
      addUprightText('LATCH', bw / 2, 108, { x: 0.5, y: 0.5 }, RENDERER_COLORS.labelSecondary);
      addUprightText('8-bit', bw / 2, 122, { x: 0.5, y: 0.5 }, RENDERER_COLORS.labelSecondary);

      const inAnchor = getRotatedPinTextAnchor('input', comp.rotation);
      const outAnchor = getRotatedPinTextAnchor('output', comp.rotation);
      for (const pin of desc.inputs) {
        const label = pin.name === 'en' ? 'EN' : pin.name;
        addUprightText(label, 12, pin.localY * UNIT_PX, inAnchor, RENDERER_COLORS.labelIcPin);
      }
      for (const pin of desc.outputs) {
        addUprightText(
          pin.name,
          bw - 12,
          pin.localY * UNIT_PX,
          outAnchor,
          RENDERER_COLORS.labelIcPin,
        );
      }
    } else if (comp.typeId === 'seq_counter_8' && desc !== undefined) {
      bodyContainer.addChild(new Graphics(this.assets.counter8Body));
      const chevron = new Graphics(this.assets.clkChevron);
      chevron.position.set(8, 3 * UNIT_PX);
      bodyContainer.addChild(chevron);

      addUprightText('CTR', bw / 2, 42, { x: 0.5, y: 0.5 }, RENDERER_COLORS.labelSecondary);
      addUprightText('8-bit', bw / 2, 56, { x: 0.5, y: 0.5 }, RENDERER_COLORS.labelSecondary);

      const inAnchor = getRotatedPinTextAnchor('input', comp.rotation);
      const outAnchor = getRotatedPinTextAnchor('output', comp.rotation);
      addUprightText('CLK', 18, 3 * UNIT_PX, inAnchor, RENDERER_COLORS.labelIcPin);
      addUprightText('RST', 12, 5 * UNIT_PX, inAnchor, RENDERER_COLORS.labelIcPin);
      for (const pin of desc.outputs) {
        addUprightText(
          pin.name,
          bw - 12,
          pin.localY * UNIT_PX,
          outAnchor,
          RENDERER_COLORS.labelIcPin,
        );
      }
    } else if (comp.typeId === 'arith_adder_8' && desc !== undefined) {
      bodyContainer.addChild(new Graphics(this.assets.adder8Body));
      addUprightText('Σ 8-BIT', 78, 52, { x: 0.5, y: 0.5 }, RENDERER_COLORS.labelPrimary);
      addUprightText('ADDER', 78, 66, { x: 0.5, y: 0.5 }, RENDERER_COLORS.labelSecondary);

      const inAnchor = getRotatedPinTextAnchor('input', comp.rotation);
      const outAnchor = getRotatedPinTextAnchor('output', comp.rotation);
      for (const pin of desc.inputs) {
        const label = pin.name === 'cin' ? 'Cin' : pin.name;
        addUprightText(label, 12, pin.localY * UNIT_PX, inAnchor, RENDERER_COLORS.labelIcPin);
      }
      for (const pin of desc.outputs) {
        const label = pin.name === 'cout' ? 'Cout' : pin.name;
        addUprightText(label, bw - 12, pin.localY * UNIT_PX, outAnchor, RENDERER_COLORS.labelIcPin);
      }
    } else if (comp.typeId === 'io_input_8' && desc !== undefined) {
      bodyContainer.addChild(new Graphics(this.assets.input8Housing));

      input8IncFillGfx = new Graphics(this.assets.input8ZoneFill);
      input8IncFillGfx.position.set(14, 20);
      input8IncFillGfx.alpha = 0;
      input8IncBorderGfx = new Graphics(this.assets.input8ZoneBorder);
      input8IncBorderGfx.position.set(14, 20);
      input8IncBorderGfx.tint = RENDERER_COLORS.actuatorIdleStroke;
      const upArrow = new Graphics(this.assets.input8ArrowUp);
      upArrow.position.set(52, 43);
      upArrow.tint = RENDERER_COLORS.accentText;

      input8DecFillGfx = new Graphics(this.assets.input8ZoneFill);
      input8DecFillGfx.position.set(14, 150);
      input8DecFillGfx.alpha = 0;
      input8DecBorderGfx = new Graphics(this.assets.input8ZoneBorder);
      input8DecBorderGfx.position.set(14, 150);
      input8DecBorderGfx.tint = RENDERER_COLORS.actuatorIdleStroke;
      const downArrow = new Graphics(this.assets.input8ArrowDown);
      downArrow.position.set(52, 173);
      downArrow.tint = RENDERER_COLORS.labelSecondary;

      bodyContainer.addChild(
        input8IncFillGfx,
        input8IncBorderGfx,
        upArrow,
        input8DecFillGfx,
        input8DecBorderGfx,
        downArrow,
      );

      addUprightText(
        displayRadix.toUpperCase(),
        52,
        87,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.accentText,
        this.assets.badgeMicroStyle,
      );
      valueReadoutText = addUprightText(
        formatByteValue(defaultByteValue, displayRadix, false),
        52,
        118,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.labelPrimary,
        this.assets.byteReadoutStyle,
        false,
      );

      const outAnchor = getRotatedPinTextAnchor('output', comp.rotation);
      for (const pin of desc.outputs) {
        addUprightText(
          `o${pin.index}`,
          bw - 12,
          pin.localY * UNIT_PX,
          outAnchor,
          RENDERER_COLORS.labelIcPin,
        );
      }
    } else if (comp.typeId === 'io_ascii_input' && desc !== undefined) {
      bodyContainer.addChild(new Graphics(this.assets.asciiInputHousing));
      asciiArmedRingGfx = new Graphics(this.assets.asciiInputArmedRing);
      asciiArmedRingGfx.visible = isAsciiArmed;
      asciiKeycapFillGfx = new Graphics(this.assets.asciiInputKeycapFill);
      asciiKeycapFillGfx.tint = isAsciiArmed
        ? RENDERER_COLORS.aluPillFill
        : RENDERER_COLORS.recessWell;
      asciiKeycapBorderGfx = new Graphics(this.assets.asciiInputKeycapBorder);
      asciiKeycapBorderGfx.tint = isAsciiArmed
        ? RENDERER_COLORS.actuatorActiveStroke
        : RENDERER_COLORS.ledBezel;
      asciiArmedPillBgGfx = new Graphics(this.assets.asciiInputArmedPillBg);
      asciiArmedPillBgGfx.position.set(52, 22);
      asciiArmedPillBgGfx.visible = isAsciiArmed;
      bodyContainer.addChild(
        asciiArmedRingGfx,
        asciiKeycapFillGfx,
        asciiKeycapBorderGfx,
        asciiArmedPillBgGfx,
      );

      addUprightText(
        'KEY',
        52,
        22,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.labelSecondary,
        this.assets.badgeMicroStyle,
      );
      asciiArmedPillText = addComponentLayerUprightText(
        'ARMED',
        52,
        22,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.labelPrimary,
        this.assets.badgeMicroStyle,
        false,
      );
      asciiArmedPillText.visible = isAsciiArmed;
      asciiKeyCharText = addComponentLayerUprightText(
        formatAsciiKeycapChar(defaultByteValue),
        52,
        95,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.labelPrimary,
        this.assets.byteReadoutStyle,
        false,
      );
      asciiHexText = addComponentLayerUprightText(
        formatAsciiHexByte(defaultByteValue),
        52,
        180,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.accentText,
        this.assets.icTitleStyle,
        false,
      );

      const outAnchor = getRotatedPinTextAnchor('output', comp.rotation);
      for (const pin of desc.outputs) {
        addUprightText(
          `o${pin.index}`,
          bw - 12,
          pin.localY * UNIT_PX,
          outAnchor,
          RENDERER_COLORS.labelIcPin,
        );
      }
    } else if (comp.typeId === 'io_7seg' && desc !== undefined) {
      const segColor = comp.params.color ?? 'red';
      const pair = RENDERER_LED_COLORS[segColor];
      ledLitHex = pair.lit;
      ledUnlitHex = pair.unlit;

      bodyContainer.addChild(new Graphics(this.assets.sevenSegHousing));
      const segmentLayout: readonly {
        readonly ctx: GraphicsContext;
        readonly haloCtx: GraphicsContext;
        readonly x: number;
        readonly y: number;
      }[] = [
        {
          ctx: this.assets.seg7Horiz,
          haloCtx: this.assets.seg7HorizHalo,
          x: 64,
          y: 32,
        },
        {
          ctx: this.assets.seg7Vert,
          haloCtx: this.assets.seg7VertHalo,
          x: 84,
          y: 68,
        },
        {
          ctx: this.assets.seg7Vert,
          haloCtx: this.assets.seg7VertHalo,
          x: 84,
          y: 140,
        },
        {
          ctx: this.assets.seg7Horiz,
          haloCtx: this.assets.seg7HorizHalo,
          x: 64,
          y: 176,
        },
        {
          ctx: this.assets.seg7Vert,
          haloCtx: this.assets.seg7VertHalo,
          x: 44,
          y: 140,
        },
        {
          ctx: this.assets.seg7Vert,
          haloCtx: this.assets.seg7VertHalo,
          x: 44,
          y: 68,
        },
        {
          ctx: this.assets.seg7Horiz,
          haloCtx: this.assets.seg7HorizHalo,
          x: 64,
          y: 104,
        },
        {
          ctx: this.assets.seg7Dp,
          haloCtx: this.assets.seg7DpHalo,
          x: 97,
          y: 178,
        },
      ];
      for (const item of segmentLayout) {
        const halo = new Graphics(item.haloCtx);
        halo.position.set(item.x, item.y);
        halo.blendMode = 'add';
        halo.tint = ledLitHex;
        halo.alpha = RENDERER_ALPHAS.ledHaloUnlit;
        halo.visible = false;
        const seg = new Graphics(item.ctx);
        seg.position.set(item.x, item.y);
        seg.tint = ledUnlitHex;
        bodyContainer.addChild(halo, seg);
        sevenSegHaloGfx.push(halo);
        sevenSegGfx.push(seg);
      }

      const inAnchor = getRotatedPinTextAnchor('input', comp.rotation);
      for (const pin of desc.inputs) {
        addUprightText(pin.name, 12, pin.localY * UNIT_PX, inAnchor, RENDERER_COLORS.labelIcPin);
      }
    } else if (comp.typeId === 'io_color_led' && desc !== undefined) {
      bodyContainer.addChild(new Graphics(this.assets.colorLedHousing));
      colorLedLensGfx = new Graphics(this.assets.colorLedLens);
      colorLedLensGfx.tint = RENDERER_COLORS.colorLedUnlit;
      colorLedSpecularGfx = new Graphics(this.assets.colorLedSpecular);
      colorLedSpecularGfx.alpha = RENDERER_ALPHAS.ledSpecularUnlit;
      colorLedHaloSprite = new Sprite({
        texture: this.assets.ledHaloTexture,
        anchor: 0.5,
        x: 56,
        y: 108,
        width: RENDERER_METRICS.colorLedHaloRadiusPx * 2,
        height: RENDERER_METRICS.colorLedHaloRadiusPx * 2,
        blendMode: 'add',
      });
      colorLedHaloSprite.alpha = RENDERER_ALPHAS.ledHaloUnlit;
      colorLedHaloSprite.visible = false;
      bodyContainer.addChild(colorLedLensGfx, colorLedSpecularGfx, colorLedHaloSprite);

      addUprightText(
        'RGB332',
        56,
        146,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.labelSecondary,
        this.assets.badgeMicroStyle,
      );
      const inAnchor = getRotatedPinTextAnchor('input', comp.rotation);
      for (const pin of desc.inputs) {
        addUprightText(pin.name, 12, pin.localY * UNIT_PX, inAnchor, RENDERER_COLORS.labelIcPin);
      }
    } else if (comp.typeId === 'io_scope_8' && desc !== undefined) {
      bodyContainer.addChild(new Graphics(this.assets.scope8Housing));
      for (let bit = 0; bit < 8; bit++) {
        const pip = new Graphics(this.assets.scopeBitPip);
        pip.position.set(37 + (7 - bit) * 9, 174);
        pip.tint = RENDERER_COLORS.scopePipOff;
        bodyContainer.addChild(pip);
        scopePipGfx.push(pip);
      }

      addUprightText(
        'SCOPE',
        48,
        29,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.labelSecondary,
        this.assets.badgeMicroStyle,
      );
      const badgeLabel =
        displayRadix === 'dec' && displaySigned ? 'DEC±' : displayRadix.toUpperCase();
      addUprightText(
        badgeLabel,
        86,
        29,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.accentText,
        this.assets.badgeMicroStyle,
      );
      valueReadoutText = addUprightText(
        formatByteValue(0, displayRadix, displaySigned),
        68,
        96,
        { x: 0.5, y: 0.5 },
        RENDERER_COLORS.labelPrimary,
        this.assets.byteReadoutStyle,
        false,
      );

      const inAnchor = getRotatedPinTextAnchor('input', comp.rotation);
      for (const pin of desc.inputs) {
        addUprightText(
          `i${pin.index}`,
          12,
          pin.localY * UNIT_PX,
          inAnchor,
          RENDERER_COLORS.labelIcPin,
        );
      }
    } else if (isCustomComponentTypeId(comp.typeId) && desc !== undefined) {
      const icCtx = getOrCreateCustomIcBodyContext(this.assets, desc.gridHeight);
      bodyContainer.addChild(new Graphics(icCtx));

      const titlePos = transformLocalPoint(bw / 2, bh / 2, bw, bh, comp.rotation);
      const titleText = new Text({
        text: desc.name,
        style: this.assets.icTitleStyle,
        anchor: { x: 0.5, y: 0.5 },
      });
      titleText.position.set(baseX + titlePos.x, baseY + titlePos.y);
      labelContainer.addChild(titleText);
      microObjects.push(titleText);

      for (const pin of desc.inputs) {
        const pt = transformLocalPoint(13, (pin.index + 1) * UNIT_PX, bw, bh, comp.rotation);
        const anchor = getRotatedPinTextAnchor('input', comp.rotation);
        const pinLabel = new Text({
          text: pin.name,
          style: this.assets.microLabelStyle,
          anchor,
        });
        pinLabel.position.set(baseX + pt.x, baseY + pt.y);
        pinLabel.tint = RENDERER_COLORS.labelIcPin;
        labelContainer.addChild(pinLabel);
        microObjects.push(pinLabel);
      }

      for (const pin of desc.outputs) {
        const pt = transformLocalPoint(bw - 13, (pin.index + 1) * UNIT_PX, bw, bh, comp.rotation);
        const anchor = getRotatedPinTextAnchor('output', comp.rotation);
        const pinLabel = new Text({
          text: pin.name,
          style: this.assets.microLabelStyle,
          anchor,
        });
        pinLabel.position.set(baseX + pt.x, baseY + pt.y);
        pinLabel.tint = RENDERER_COLORS.labelIcPin;
        labelContainer.addChild(pinLabel);
        microObjects.push(pinLabel);
      }
    } else if (comp.typeId === 'anno_box' || comp.typeId === 'anno_inline_note') {
      const boxGrid = getAnnotationBoxGridSize(comp);
      const boxW = boxGrid.width * UNIT_PX;
      const boxH = boxGrid.height * UNIT_PX;
      const rx = RENDERER_STROKES.annoBoxCornerRadiusPx;
      const strokeColor = isSelected ? RENDERER_COLORS.accentBright : RENDERER_COLORS.annoBoxStroke;
      const annoBoxGfx = new Graphics().roundRect(0, 0, boxW, boxH, rx).fill({
        color: RENDERER_COLORS.annoBoxFill,
        alpha: RENDERER_ALPHAS.annoBoxFill,
      });
      if (comp.params.lineStyle === 'solid') {
        annoBoxGfx.roundRect(0, 0, boxW, boxH, rx).stroke({
          width: RENDERER_STROKES.annoBoxStrokePx,
          color: strokeColor,
        });
      } else {
        const [dash, gap] = RENDERER_STROKES.annoBoxDash;
        drawDashedLine(annoBoxGfx, rx, 0, boxW - rx, 0, dash, gap);
        drawDashedLine(annoBoxGfx, boxW, rx, boxW, boxH - rx, dash, gap);
        drawDashedLine(annoBoxGfx, boxW - rx, boxH, rx, boxH, dash, gap);
        drawDashedLine(annoBoxGfx, 0, boxH - rx, 0, rx, dash, gap);
        annoBoxGfx.moveTo(0, rx).arc(rx, rx, rx, Math.PI, -Math.PI / 2);
        annoBoxGfx.moveTo(boxW - rx, 0).arc(boxW - rx, rx, rx, -Math.PI / 2, 0);
        annoBoxGfx.moveTo(boxW, boxH - rx).arc(boxW - rx, boxH - rx, rx, 0, Math.PI / 2);
        annoBoxGfx.moveTo(rx, boxH).arc(rx, boxH - rx, rx, Math.PI / 2, Math.PI);
        annoBoxGfx.stroke({
          width: RENDERER_STROKES.annoBoxStrokePx,
          color: strokeColor,
          cap: 'butt',
        });
      }
      if (comp.typeId === 'anno_inline_note' && trimmedLabel.length > 0) {
        const dividerY = RENDERER_METRICS.annoInlineNoteHeaderHeightPx;
        annoBoxGfx
          .moveTo(6, dividerY)
          .lineTo(Math.max(6, boxW - 6), dividerY)
          .stroke({ width: 1, color: RENDERER_COLORS.annoNoteDivider });
      }
      bodyContainer.addChild(annoBoxGfx);
      ownedAnnoBoxGfx = annoBoxGfx;

      if (trimmedLabel.length > 0) {
        const headerText = new Text({
          text: trimmedLabel,
          style: this.assets.annoBoxHeaderStyle,
          anchor: { x: 0, y: 0 },
        });
        headerText.position.set(RENDERER_METRICS.annoInlineNotePadXPx, 6);
        headerText.tint = isSelected
          ? RENDERER_COLORS.annoLabelSelected
          : RENDERER_COLORS.labelSecondary;
        bodyContainer.addChild(headerText);
        primaryLabelText = headerText;
      }

      if (comp.typeId === 'anno_inline_note') {
        const padX = RENDERER_METRICS.annoInlineNotePadXPx;
        const bottomPad = RENDERER_METRICS.annoInlineNoteBottomPadPx;
        const bodyTopY =
          trimmedLabel.length > 0
            ? RENDERER_METRICS.annoInlineNoteBodyTopWithHeaderPx
            : RENDERER_METRICS.annoInlineNoteBodyTopNoHeaderPx;
        const normalizedText = normalizeNoteText(comp.params.text ?? '');
        const isEmptyBody = normalizedText.trim().length === 0;
        const innerW = Math.max(16, boxW - padX * 2);
        const innerH = boxH - bodyTopY - bottomPad;

        if ((!isEmptyBody || isSelected) && innerH > 0) {
          const fontSizeKey: AnnotationFontSize =
            comp.params.fontSize === 'md' || comp.params.fontSize === 'lg'
              ? comp.params.fontSize
              : 'sm';
          const px = RENDERER_TYPOGRAPHY.annoLabelSizes[fontSizeKey];
          ownedNoteTextStyle = new TextStyle({
            fontFamily: RENDERER_TYPOGRAPHY.fontMono,
            fontSize: px,
            fontWeight: '500',
            fill: RENDERER_COLORS.white,
            wordWrap: true,
            wordWrapWidth: innerW,
            breakWords: true,
            lineHeight: Math.round(px * RENDERER_TYPOGRAPHY.annoInlineNoteLineHeightFactor),
          });
          ownedNoteBodyText = new Text({
            text: isEmptyBody ? '[Double-click to edit note...]' : normalizedText,
            style: ownedNoteTextStyle,
            anchor: { x: 0, y: 0 },
          });
          ownedNoteBodyText.position.set(padX, bodyTopY);
          ownedNoteBodyText.tint = isEmptyBody
            ? RENDERER_COLORS.annoLabelPlaceholder
            : RENDERER_COLORS.annoLabelDefault;
          ownedNoteBodyText.alpha = isEmptyBody ? RENDERER_ALPHAS.annoLabelPlaceholder : 1;

          ownedAnnoClipMaskGfx = new Graphics()
            .rect(padX, bodyTopY, innerW, innerH)
            .fill(RENDERER_COLORS.white);
          ownedNoteBodyText.mask = ownedAnnoClipMaskGfx;
          bodyContainer.addChild(ownedAnnoClipMaskGfx, ownedNoteBodyText);
        }
      }
    } else if (comp.typeId === 'anno_note') {
      const isPopulated = normalizeNoteText(comp.params.text ?? '').trim().length > 0;
      bodyContainer.addChild(new Graphics(this.assets.annoNoteCardFill));
      const cardOutline = new Graphics(this.assets.annoNoteCardOutline);
      cardOutline.tint = isSelected
        ? RENDERER_COLORS.annoNoteSelected
        : RENDERER_COLORS.annoNoteCardStroke;
      bodyContainer.addChild(cardOutline);

      const flapOutline = new Graphics(this.assets.annoNoteFlapOutline);
      flapOutline.tint = isSelected
        ? RENDERER_COLORS.annoNoteSelected
        : RENDERER_COLORS.annoNoteFlapStroke;
      bodyContainer.addChild(flapOutline);

      const linesGfx = new Graphics(
        isPopulated ? this.assets.annoNoteLinesPopulated : this.assets.annoNoteLinesEmpty,
      );
      linesGfx.tint = isPopulated
        ? RENDERER_COLORS.annoNoteLinePopulated
        : RENDERER_COLORS.annoNoteLineEmpty;
      bodyContainer.addChild(linesGfx);

      addComponentLayerUprightText(
        'NOTE',
        10,
        13,
        { x: 0, y: 0.5 },
        isSelected ? RENDERER_COLORS.annoNoteSelected : RENDERER_COLORS.annoNoteBadge,
        this.assets.annoNoteBadgeStyle,
        true,
      );
    } else if (comp.typeId === 'anno_label') {
      const fontSize: AnnotationFontSize =
        comp.params.fontSize === 'sm' || comp.params.fontSize === 'lg'
          ? comp.params.fontSize
          : 'md';
      if (trimmedLabel.length > 0) {
        const labelText = new Text({
          text: trimmedLabel,
          style: this.assets.annoLabelStyles[fontSize],
          anchor: { x: 0, y: 0.5 },
        });
        labelText.position.set(baseX + 4, baseY + UNIT_PX / 2);
        labelText.tint = isSelected
          ? RENDERER_COLORS.annoLabelSelected
          : RENDERER_COLORS.annoLabelDefault;
        labelContainer.addChild(labelText);
        primaryLabelText = labelText;
      } else if (isSelected) {
        const placeholder = new Text({
          text: '[Empty Label]',
          style: this.assets.annoLabelStyles[fontSize],
          anchor: { x: 0, y: 0.5 },
        });
        placeholder.position.set(baseX + 4, baseY + UNIT_PX / 2);
        placeholder.tint = RENDERER_COLORS.annoLabelPlaceholder;
        placeholder.alpha = RENDERER_ALPHAS.annoLabelPlaceholder;
        labelContainer.addChild(placeholder);
        primaryLabelText = placeholder;
      }
    } else {
      bodyContainer.addChild(new Graphics(this.assets.unknownFallback));
    }

    // 2. Pin stubs & terminal dots
    if (desc !== undefined) {
      const allPins = [...desc.inputs, ...desc.outputs];
      for (const pin of allPins) {
        const stubPlacement = this.getStubPlacement(
          comp.typeId,
          pin.name,
          pin.direction,
          pin.localY,
          bw,
        );
        const stubGfx = new Graphics(stubPlacement.ctx);
        stubGfx.tint = RENDERER_COLORS.pinUnconnected;
        if (stubPlacement.x !== 0 || stubPlacement.y !== 0) {
          stubGfx.position.set(stubPlacement.x, stubPlacement.y);
        }
        bodyContainer.addChild(stubGfx);

        const pooledDot = this.pinDotPool.pop();
        let dotContainer: Container;
        let dotFillGfx: Graphics;
        let dotRingGfx: Graphics;
        if (pooledDot !== undefined) {
          dotContainer = pooledDot.dotContainer;
          dotFillGfx = pooledDot.dotFillGfx;
          dotRingGfx = pooledDot.dotRingGfx;
          dotContainer.visible = true;
          dotContainer.alpha = 1;
        } else {
          dotContainer = new Container();
          dotFillGfx = new Graphics(this.assets.pinDotFillContext);
          dotRingGfx = new Graphics(this.assets.pinDotRingContext);
          dotContainer.addChild(dotFillGfx, dotRingGfx);
        }
        dotContainer.position.set(pin.localX * UNIT_PX, pin.localY * UNIT_PX);
        dotFillGfx.tint = RENDERER_COLORS.pinUnconnectedFill;
        dotRingGfx.tint = RENDERER_COLORS.pinUnconnected;
        bodyContainer.addChild(dotContainer);

        pinEntries.push({
          pinName: pin.name,
          direction: pin.direction,
          nodeId: pinNodes?.[pin.name],
          stubGfx,
          dotContainer,
          dotFillGfx,
          dotRingGfx,
        });
      }
    }

    // 3. Primary upright 0-deg label or empty-port warning pill
    const isPort =
      comp.typeId === 'port_input' ||
      comp.typeId === 'port_output' ||
      comp.typeId === 'anno_tunnel';

    if (
      comp.typeId !== 'anno_box' &&
      comp.typeId !== 'anno_label' &&
      comp.typeId !== 'anno_inline_note'
    ) {
      if (trimmedLabel.length > 0) {
        const anchor = getComponentLabelAnchor(comp, isSelected, customIcs);
        primaryLabelText = new Text({
          text: trimmedLabel,
          style: this.assets.labelStyle,
          anchor: { x: anchor.anchorX, y: anchor.anchorY },
        });
        primaryLabelText.position.set(anchor.x, anchor.y);
        primaryLabelText.tint = isSelected
          ? RENDERER_COLORS.labelSelected
          : RENDERER_COLORS.labelPrimary;
        labelContainer.addChild(primaryLabelText);
      } else if (isPort) {
        primaryLabelIsWarning = true;
        const anchor = getComponentLabelAnchor(comp, isSelected, customIcs);
        const pillW = 82;
        const pillH = 16;
        const pillX = anchor.anchorX === 0.5 ? anchor.x - pillW / 2 : anchor.x;
        const pillY = anchor.anchorY === 1.0 ? anchor.y - pillH : anchor.y - pillH / 2;

        warningPillGfx = new Graphics()
          .roundRect(pillX, pillY, pillW, pillH, RENDERER_STROKES.warningBadgeRxPx)
          .fill({
            color: RENDERER_COLORS.warningBase,
            alpha: RENDERER_ALPHAS.warningBadgeFill,
          })
          .stroke({
            width: RENDERER_STROKES.warningBadgeStrokePx,
            color: RENDERER_COLORS.warningBright,
          });
        labelContainer.addChild(warningPillGfx);

        primaryLabelText = new Text({
          text: '! Needs label',
          style: this.assets.warningBadgeStyle,
          anchor: { x: 0.5, y: 0.5 },
        });
        primaryLabelText.position.set(pillX + pillW / 2, pillY + pillH / 2);
        labelContainer.addChild(primaryLabelText);
      }
    }

    const hudCard =
      isPinned && pinnedSpec !== null
        ? this.buildPinnedHudCard(
            comp,
            pinnedSpec,
            isSelected,
            trimmedLabel,
            ledLitHex,
            ledUnlitHex,
            defaultByteValue,
            displayRadix,
            displaySigned,
            defaultSwitchState,
            dotMatrixTexture,
            isAsciiArmed,
          )
        : null;

    return {
      id: comp.id,
      typeId: comp.typeId,
      signature,
      baseX,
      baseY,
      bounds,
      isSelected,
      hasError,
      outerContainer,
      bodyContainer,
      labelContainer,
      primaryLabelText,
      primaryLabelIsWarning,
      warningPillGfx,
      ownedAnnoBoxGfx,
      ownedNoteBodyText,
      ownedNoteTextStyle,
      ownedAnnoClipMaskGfx,
      microObjects,
      pinEntries,
      ledLensGfx,
      ledSpecularGfx,
      ledHaloSprite,
      ledLitHex,
      ledUnlitHex,
      sevenSegGfx,
      sevenSegHaloGfx,
      sevenSegActiveLow,
      colorLedLensGfx,
      colorLedSpecularGfx,
      colorLedHaloSprite,
      scopePipGfx,
      input8IncFillGfx,
      input8IncBorderGfx,
      input8DecFillGfx,
      input8DecBorderGfx,
      valueReadoutText,
      defaultByteValue,
      displayRadix,
      displaySigned,
      lastDisplayedByte,
      lastDisplayedRadix,
      lastDisplayedSigned,
      switchThumbGfx,
      switchBorderGfx,
      defaultSwitchState,
      buttonCapGfx,
      buttonZoneGfx,
      clockWaveGfx,
      portOutlineGfx,
      aluOpText,
      aluOpNodeIds,
      lastDisplayedAluOp,
      asciiDisplayText,
      asciiStagingBuf,
      lastAsciiString,
      lastWorldAsciiString,
      dotMatrixSource,
      dotMatrixTexture,
      dotMatrixRgbaBuffer,
      dotMatrixVramStaging,
      lastVramDirtyGen,
      isPinned,
      hudCard,
      asciiKeyCharText,
      asciiHexText,
      asciiKeycapFillGfx,
      asciiKeycapBorderGfx,
      asciiArmedRingGfx,
      asciiArmedPillBgGfx,
      asciiArmedPillText,
      isAsciiArmed,
      readoutPinNodeIds,
      readoutPinNodeIdsB,
      regfileQbText,
    };
  }

  private buildPinnedHudCard(
    comp: PlacedComponent,
    spec: PinnedDisplaySpec,
    isSelected: boolean,
    trimmedLabel: string,
    ledLitHex: number,
    ledUnlitHex: number,
    defaultByteValue: number,
    displayRadix: DisplayRadix,
    displaySigned: boolean,
    defaultSwitchState: LogicLevel,
    dotMatrixTexture: Texture | null,
    isAsciiArmed: boolean,
  ): PinnedHudCardEntry {
    const cardCtxs = getOrCreatePinnedCardContexts(this.assets, spec.cardW, spec.cardH);
    const wrapper = new Container();
    wrapper.visible = false;
    const skirtBackdropGfx = new Graphics(cardCtxs.skirtAndBackdrop);
    const hoverFillGfx = new Graphics(cardCtxs.hoverFill);
    hoverFillGfx.visible = false;
    const borderGfx = new Graphics(cardCtxs.border);
    borderGfx.tint = isSelected ? RENDERER_COLORS.accentBright : RENDERER_COLORS.accentText;
    borderGfx.alpha = RENDERER_ALPHAS.pinnedBorderIdle;
    const selectedBorderGfx = new Graphics(cardCtxs.selectedBorder);
    selectedBorderGfx.visible = isSelected;
    wrapper.addChild(skirtBackdropGfx, hoverFillGfx, borderGfx, selectedBorderGfx);

    const displayContainer = new Container();
    displayContainer.position.set(-spec.dispCx, -spec.dispCy);
    wrapper.addChild(displayContainer);

    let ledLensGfx: Graphics | null = null;
    let ledSpecularGfx: Graphics | null = null;
    let ledHaloSprite: Sprite | null = null;
    const sevenSegGfx: Graphics[] = [];
    const sevenSegHaloGfx: Graphics[] = [];
    let colorLedLensGfx: Graphics | null = null;
    let colorLedSpecularGfx: Graphics | null = null;
    let colorLedHaloSprite: Sprite | null = null;
    const scopePipGfx: Graphics[] = [];
    let input8IncFillGfx: Graphics | null = null;
    let input8IncBorderGfx: Graphics | null = null;
    let input8DecFillGfx: Graphics | null = null;
    let input8DecBorderGfx: Graphics | null = null;
    let valueReadoutText: Text | null = null;
    const lastDisplayedByte =
      comp.typeId === 'io_input_8' || comp.typeId === 'io_ascii_input' ? defaultByteValue : 0;
    const lastDisplayedRadix: DisplayRadix | '' =
      comp.typeId === 'io_input_8' || comp.typeId === 'io_scope_8' ? displayRadix : '';
    const lastDisplayedSigned = comp.typeId === 'io_scope_8' ? displaySigned : false;
    let switchThumbGfx: Graphics | null = null;
    let switchBorderGfx: Graphics | null = null;
    let buttonCapGfx: Graphics | null = null;
    let buttonZoneGfx: Graphics | null = null;
    let asciiDisplayText: Text | null = null;
    let lastAsciiString = '';
    let asciiKeyCharText: Text | null = null;
    let asciiHexText: Text | null = null;
    let asciiKeycapFillGfx: Graphics | null = null;
    let asciiKeycapBorderGfx: Graphics | null = null;
    let asciiArmedRingGfx: Graphics | null = null;
    let asciiArmedPillBgGfx: Graphics | null = null;
    let asciiArmedPillText: Text | null = null;

    if (comp.typeId === 'io_button') {
      displayContainer.addChild(new Graphics(this.assets.buttonHousing));
      buttonZoneGfx = new Graphics(this.assets.buttonPlungerZone);
      buttonZoneGfx.position.set(22, 24);
      buttonZoneGfx.tint = RENDERER_COLORS.actuatorIdleStroke;
      buttonCapGfx = new Graphics(this.assets.buttonCap);
      buttonCapGfx.position.set(22, 24);
      buttonCapGfx.tint = RENDERER_COLORS.actuatorIdleStroke;
      displayContainer.addChild(buttonZoneGfx, buttonCapGfx);
    } else if (comp.typeId === 'io_switch') {
      displayContainer.addChild(new Graphics(this.assets.switchHousing));
      switchBorderGfx = new Graphics(this.assets.switchRockerBorder);
      switchBorderGfx.tint =
        defaultSwitchState === 1
          ? RENDERER_COLORS.actuatorActiveStroke
          : RENDERER_COLORS.actuatorIdleStroke;
      switchThumbGfx = new Graphics(this.assets.switchThumb);
      switchThumbGfx.position.set(defaultSwitchState === 1 ? 28 : 16, 24);
      switchThumbGfx.tint =
        defaultSwitchState === 1
          ? RENDERER_COLORS.actuatorActiveStroke
          : RENDERER_COLORS.labelSecondary;
      displayContainer.addChild(switchBorderGfx, switchThumbGfx);
    } else if (comp.typeId === 'io_led') {
      displayContainer.addChild(new Graphics(this.assets.ledBezel));
      ledLensGfx = new Graphics(this.assets.ledLens);
      ledLensGfx.tint = ledUnlitHex;
      ledSpecularGfx = new Graphics(this.assets.ledSpecular);
      ledSpecularGfx.alpha = RENDERER_ALPHAS.ledSpecularUnlit;
      ledHaloSprite = new Sprite({
        texture: this.assets.ledHaloTexture,
        anchor: 0.5,
        x: 26,
        y: 24,
        width: RENDERER_METRICS.ledHaloRadiusPx * 2,
        height: RENDERER_METRICS.ledHaloRadiusPx * 2,
        blendMode: 'add',
      });
      ledHaloSprite.tint = ledLitHex;
      ledHaloSprite.alpha = RENDERER_ALPHAS.ledHaloUnlit;
      ledHaloSprite.visible = false;
      displayContainer.addChild(ledLensGfx, ledSpecularGfx, ledHaloSprite);
    } else if (comp.typeId === 'io_input_8') {
      displayContainer.addChild(new Graphics(this.assets.pinnedInput8Housing));
      input8IncFillGfx = new Graphics(this.assets.input8ZoneFill);
      input8IncFillGfx.position.set(14, 20);
      input8IncFillGfx.alpha = 0;
      input8IncBorderGfx = new Graphics(this.assets.input8ZoneBorder);
      input8IncBorderGfx.position.set(14, 20);
      input8IncBorderGfx.tint = RENDERER_COLORS.actuatorIdleStroke;
      const upArrow = new Graphics(this.assets.input8ArrowUp);
      upArrow.position.set(52, 43);
      upArrow.tint = RENDERER_COLORS.accentText;

      input8DecFillGfx = new Graphics(this.assets.input8ZoneFill);
      input8DecFillGfx.position.set(14, 150);
      input8DecFillGfx.alpha = 0;
      input8DecBorderGfx = new Graphics(this.assets.input8ZoneBorder);
      input8DecBorderGfx.position.set(14, 150);
      input8DecBorderGfx.tint = RENDERER_COLORS.actuatorIdleStroke;
      const downArrow = new Graphics(this.assets.input8ArrowDown);
      downArrow.position.set(52, 173);
      downArrow.tint = RENDERER_COLORS.labelSecondary;

      const radixBadge = new Text({
        text: displayRadix.toUpperCase(),
        style: this.assets.badgeMicroStyle,
        anchor: { x: 0.5, y: 0.5 },
      });
      radixBadge.position.set(52, 87);
      radixBadge.tint = RENDERER_COLORS.accentText;

      valueReadoutText = new Text({
        text: formatByteValue(defaultByteValue, displayRadix, false),
        style: this.assets.byteReadoutStyle,
        anchor: { x: 0.5, y: 0.5 },
      });
      valueReadoutText.position.set(52, 118);
      valueReadoutText.tint = RENDERER_COLORS.labelPrimary;

      displayContainer.addChild(
        input8IncFillGfx,
        input8IncBorderGfx,
        upArrow,
        input8DecFillGfx,
        input8DecBorderGfx,
        downArrow,
        radixBadge,
        valueReadoutText,
      );
    } else if (comp.typeId === 'io_7seg') {
      displayContainer.addChild(new Graphics(this.assets.pinnedSevenSegHousing));
      const segmentLayout: readonly {
        readonly ctx: GraphicsContext;
        readonly haloCtx: GraphicsContext;
        readonly x: number;
        readonly y: number;
      }[] = [
        {
          ctx: this.assets.seg7Horiz,
          haloCtx: this.assets.seg7HorizHalo,
          x: 64,
          y: 32,
        },
        {
          ctx: this.assets.seg7Vert,
          haloCtx: this.assets.seg7VertHalo,
          x: 84,
          y: 68,
        },
        {
          ctx: this.assets.seg7Vert,
          haloCtx: this.assets.seg7VertHalo,
          x: 84,
          y: 140,
        },
        {
          ctx: this.assets.seg7Horiz,
          haloCtx: this.assets.seg7HorizHalo,
          x: 64,
          y: 176,
        },
        {
          ctx: this.assets.seg7Vert,
          haloCtx: this.assets.seg7VertHalo,
          x: 44,
          y: 140,
        },
        {
          ctx: this.assets.seg7Vert,
          haloCtx: this.assets.seg7VertHalo,
          x: 44,
          y: 68,
        },
        {
          ctx: this.assets.seg7Horiz,
          haloCtx: this.assets.seg7HorizHalo,
          x: 64,
          y: 104,
        },
        {
          ctx: this.assets.seg7Dp,
          haloCtx: this.assets.seg7DpHalo,
          x: 97,
          y: 178,
        },
      ];
      for (const item of segmentLayout) {
        const halo = new Graphics(item.haloCtx);
        halo.position.set(item.x, item.y);
        halo.blendMode = 'add';
        halo.tint = ledLitHex;
        halo.alpha = RENDERER_ALPHAS.ledHaloUnlit;
        halo.visible = false;
        const seg = new Graphics(item.ctx);
        seg.position.set(item.x, item.y);
        seg.tint = ledUnlitHex;
        displayContainer.addChild(halo, seg);
        sevenSegHaloGfx.push(halo);
        sevenSegGfx.push(seg);
      }
    } else if (comp.typeId === 'io_color_led') {
      displayContainer.addChild(new Graphics(this.assets.pinnedColorLedHousing));
      colorLedLensGfx = new Graphics(this.assets.colorLedLens);
      colorLedLensGfx.tint = RENDERER_COLORS.colorLedUnlit;
      colorLedSpecularGfx = new Graphics(this.assets.colorLedSpecular);
      colorLedSpecularGfx.alpha = RENDERER_ALPHAS.ledSpecularUnlit;
      colorLedHaloSprite = new Sprite({
        texture: this.assets.ledHaloTexture,
        anchor: 0.5,
        x: 56,
        y: 108,
        width: RENDERER_METRICS.colorLedHaloRadiusPx * 2,
        height: RENDERER_METRICS.colorLedHaloRadiusPx * 2,
        blendMode: 'add',
      });
      colorLedHaloSprite.alpha = RENDERER_ALPHAS.ledHaloUnlit;
      colorLedHaloSprite.visible = false;
      displayContainer.addChild(colorLedLensGfx, colorLedSpecularGfx, colorLedHaloSprite);
    } else if (comp.typeId === 'io_scope_8') {
      displayContainer.addChild(new Graphics(this.assets.pinnedScope8Housing));
      for (let bit = 0; bit < 8; bit++) {
        const pip = new Graphics(this.assets.scopeBitPip);
        pip.position.set(37 + (7 - bit) * 9, 174);
        pip.tint = RENDERER_COLORS.scopePipOff;
        displayContainer.addChild(pip);
        scopePipGfx.push(pip);
      }
      const scopeTag = new Text({
        text: 'SCOPE',
        style: this.assets.badgeMicroStyle,
        anchor: { x: 0.5, y: 0.5 },
      });
      scopeTag.position.set(48, 29);
      scopeTag.tint = RENDERER_COLORS.labelSecondary;
      const badgeLabel =
        displayRadix === 'dec' && displaySigned ? 'DEC±' : displayRadix.toUpperCase();
      const radixBadge = new Text({
        text: badgeLabel,
        style: this.assets.badgeMicroStyle,
        anchor: { x: 0.5, y: 0.5 },
      });
      radixBadge.position.set(86, 29);
      radixBadge.tint = RENDERER_COLORS.accentText;
      valueReadoutText = new Text({
        text: formatByteValue(0, displayRadix, displaySigned),
        style: this.assets.byteReadoutStyle,
        anchor: { x: 0.5, y: 0.5 },
      });
      valueReadoutText.position.set(68, 96);
      valueReadoutText.tint = RENDERER_COLORS.labelPrimary;
      displayContainer.addChild(scopeTag, radixBadge, valueReadoutText);
    } else if (comp.typeId === 'io_ascii_display') {
      displayContainer.addChild(new Graphics(this.assets.pinnedAsciiDisplayHousing));
      const titleBadge = new Text({
        text: 'ASCII DISPLAY',
        style: this.assets.badgeMicroStyle,
        anchor: { x: 0.5, y: 0.5 },
      });
      titleBadge.position.set(118, 32);
      titleBadge.tint = RENDERER_COLORS.labelSecondary;
      const sizeBadge = new Text({
        text: '25x1',
        style: this.assets.badgeMicroStyle,
        anchor: { x: 0.5, y: 0.5 },
      });
      sizeBadge.position.set(308, 32);
      sizeBadge.tint = RENDERER_COLORS.accentText;
      const blankAscii = ' '.repeat(25);
      asciiDisplayText = new Text({
        text: blankAscii,
        style: this.assets.asciiDisplayStyle,
        anchor: { x: 0.5, y: 0.5 },
      });
      asciiDisplayText.position.set(199, 75);
      asciiDisplayText.tint = RENDERER_COLORS.asciiTextLit;
      lastAsciiString = blankAscii;
      displayContainer.addChild(titleBadge, sizeBadge, asciiDisplayText);
    } else if (comp.typeId === 'io_dot_matrix_16' && dotMatrixTexture !== null) {
      const ledColor = comp.params.color ?? 'red';
      const pair = RENDERER_LED_COLORS[ledColor];
      displayContainer.addChild(new Graphics(this.assets.pinnedDotMatrixHousing));
      const hudMatrixSprite = new Sprite({
        texture: dotMatrixTexture,
        x: 75,
        y: 50,
        width: RENDERER_METRICS.dotMatrixViewportPx,
        height: RENDERER_METRICS.dotMatrixViewportPx,
      });
      hudMatrixSprite.tint = pair.lit;
      const hudMatrixGrid = new Graphics(this.assets.dotMatrixGridOverlay);
      hudMatrixGrid.position.set(75, 50);
      const titleBadge = new Text({
        text: '16x16 MATRIX',
        style: this.assets.badgeMicroStyle,
        anchor: { x: 0.5, y: 0.5 },
      });
      titleBadge.position.set(110, 30);
      titleBadge.tint = RENDERER_COLORS.labelSecondary;
      const nearestBadge = new Text({
        text: 'NEAREST',
        style: this.assets.badgeMicroStyle,
        anchor: { x: 0.5, y: 0.5 },
      });
      nearestBadge.position.set(284, 30);
      nearestBadge.tint = RENDERER_COLORS.accentText;
      displayContainer.addChild(hudMatrixSprite, hudMatrixGrid, titleBadge, nearestBadge);
    } else if (comp.typeId === 'io_ascii_input') {
      displayContainer.addChild(new Graphics(this.assets.pinnedAsciiInputHousing));
      asciiArmedRingGfx = new Graphics(this.assets.asciiInputArmedRing);
      asciiArmedRingGfx.visible = isAsciiArmed;
      asciiKeycapFillGfx = new Graphics(this.assets.asciiInputKeycapFill);
      asciiKeycapFillGfx.tint = isAsciiArmed
        ? RENDERER_COLORS.aluPillFill
        : RENDERER_COLORS.recessWell;
      asciiKeycapBorderGfx = new Graphics(this.assets.asciiInputKeycapBorder);
      asciiKeycapBorderGfx.tint = isAsciiArmed
        ? RENDERER_COLORS.actuatorActiveStroke
        : RENDERER_COLORS.ledBezel;
      asciiArmedPillBgGfx = new Graphics(this.assets.asciiInputArmedPillBg);
      asciiArmedPillBgGfx.position.set(52, 54);
      asciiArmedPillBgGfx.visible = isAsciiArmed;
      asciiArmedPillText = new Text({
        text: 'ARMED',
        style: this.assets.badgeMicroStyle,
        anchor: { x: 0.5, y: 0.5 },
      });
      asciiArmedPillText.position.set(52, 54);
      asciiArmedPillText.tint = RENDERER_COLORS.labelPrimary;
      asciiArmedPillText.visible = isAsciiArmed;
      asciiKeyCharText = new Text({
        text: formatAsciiKeycapChar(defaultByteValue),
        style: this.assets.byteReadoutStyle,
        anchor: { x: 0.5, y: 0.5 },
      });
      asciiKeyCharText.position.set(52, 95);
      asciiKeyCharText.tint = RENDERER_COLORS.labelPrimary;
      asciiHexText = new Text({
        text: formatAsciiHexByte(defaultByteValue),
        style: this.assets.icTitleStyle,
        anchor: { x: 0.5, y: 0.5 },
      });
      asciiHexText.position.set(52, 165);
      asciiHexText.tint = RENDERER_COLORS.accentText;
      displayContainer.addChild(
        asciiArmedRingGfx,
        asciiKeycapFillGfx,
        asciiKeycapBorderGfx,
        asciiArmedPillBgGfx,
        asciiArmedPillText,
        asciiKeyCharText,
        asciiHexText,
      );
    }

    let labelPillGfx: Graphics | null = null;
    if (trimmedLabel.length > 0) {
      const maxChars = Math.max(4, Math.floor((spec.cardW - 8) / 6));
      const displayLabel =
        trimmedLabel.length > maxChars ? `${trimmedLabel.slice(0, maxChars - 1)}…` : trimmedLabel;
      const pillW = Math.min(spec.cardW, Math.max(24, displayLabel.length * 6 + 10));
      const pillH = PINNED_HUD_LAYOUT.labelPillHeightPx;
      const pillCenterY = spec.cardH / 2 + PINNED_HUD_LAYOUT.labelPillTopGapPx + pillH / 2;
      labelPillGfx = new Graphics()
        .roundRect(
          -pillW / 2,
          pillCenterY - pillH / 2,
          pillW,
          pillH,
          PINNED_HUD_LAYOUT.labelPillCornerRadiusPx,
        )
        .fill({
          color: RENDERER_COLORS.pinnedLabelPillFill,
          alpha: 0.92,
        })
        .stroke({
          width: 1,
          color: isSelected ? RENDERER_COLORS.accentBright : RENDERER_COLORS.pinnedLabelPillBorder,
        });
      const labelPillText = new Text({
        text: displayLabel,
        style: this.assets.pinnedLabelStyle,
        anchor: { x: 0.5, y: 0.5 },
      });
      labelPillText.position.set(0, pillCenterY);
      labelPillText.tint = isSelected
        ? RENDERER_COLORS.labelSelected
        : RENDERER_COLORS.labelPrimary;
      wrapper.addChild(labelPillGfx, labelPillText);
    }

    return {
      wrapper,
      borderGfx,
      selectedBorderGfx,
      hoverFillGfx,
      labelPillGfx,
      ledLensGfx,
      ledSpecularGfx,
      ledHaloSprite,
      sevenSegGfx,
      sevenSegHaloGfx,
      colorLedLensGfx,
      colorLedSpecularGfx,
      colorLedHaloSprite,
      scopePipGfx,
      input8IncFillGfx,
      input8IncBorderGfx,
      input8DecFillGfx,
      input8DecBorderGfx,
      valueReadoutText,
      lastDisplayedByte,
      lastDisplayedRadix,
      lastDisplayedSigned,
      switchThumbGfx,
      switchBorderGfx,
      buttonCapGfx,
      buttonZoneGfx,
      asciiDisplayText,
      lastAsciiString,
      asciiKeyCharText,
      asciiHexText,
      asciiKeycapFillGfx,
      asciiKeycapBorderGfx,
      asciiArmedRingGfx,
      asciiArmedPillBgGfx,
      asciiArmedPillText,
    };
  }

  private getStubPlacement(
    typeId: string,
    pinName: string,
    direction: 'input' | 'output',
    localY: number,
    bw: number,
  ): { readonly ctx: GraphicsContext; readonly x: number; readonly y: number } {
    if (typeId === 'gate_not') {
      return {
        ctx: pinName === 'in' ? this.assets.stubNotIn : this.assets.stubNotOut,
        x: 0,
        y: 0,
      };
    }
    if (typeId === 'gate_and') {
      return {
        ctx:
          pinName === 'a'
            ? this.assets.stubAndA
            : pinName === 'b'
              ? this.assets.stubAndB
              : this.assets.stubAndOut,
        x: 0,
        y: 0,
      };
    }
    if (typeId === 'gate_nand') {
      return {
        ctx:
          pinName === 'a'
            ? this.assets.stubAndA
            : pinName === 'b'
              ? this.assets.stubAndB
              : this.assets.stubNandOut,
        x: 0,
        y: 0,
      };
    }
    if (typeId === 'gate_or') {
      return {
        ctx:
          pinName === 'a'
            ? this.assets.stubOrA
            : pinName === 'b'
              ? this.assets.stubOrB
              : this.assets.stubOrOut,
        x: 0,
        y: 0,
      };
    }
    if (typeId === 'gate_nor') {
      return {
        ctx:
          pinName === 'a'
            ? this.assets.stubNorA
            : pinName === 'b'
              ? this.assets.stubNorB
              : this.assets.stubNorOut,
        x: 0,
        y: 0,
      };
    }
    if (typeId === 'gate_xor') {
      return {
        ctx:
          pinName === 'a'
            ? this.assets.stubXorA
            : pinName === 'b'
              ? this.assets.stubXorB
              : this.assets.stubXorOut,
        x: 0,
        y: 0,
      };
    }
    if (typeId === 'gate_xnor') {
      return {
        ctx:
          pinName === 'a'
            ? this.assets.stubXorA
            : pinName === 'b'
              ? this.assets.stubXorB
              : this.assets.stubNorOut,
        x: 0,
        y: 0,
      };
    }
    if (typeId === 'gate_and_4') {
      return direction === 'input'
        ? { ctx: this.assets.stubWideIn12, x: 0, y: localY * UNIT_PX }
        : { ctx: this.assets.stubAnd4Out, x: 0, y: 0 };
    }
    if (typeId === 'gate_and_8') {
      return direction === 'input'
        ? { ctx: this.assets.stubWideIn12, x: 0, y: localY * UNIT_PX }
        : { ctx: this.assets.stubAnd8Out, x: 0, y: 0 };
    }
    if (typeId === 'gate_nor_4') {
      if (direction === 'output') {
        return { ctx: this.assets.stubNor4Out, x: 0, y: 0 };
      }
      const ctx =
        pinName === 'in0' || pinName === 'in3'
          ? this.assets.stubWideIn15
          : this.assets.stubWideIn18;
      return { ctx, x: 0, y: localY * UNIT_PX };
    }
    if (typeId === 'gate_nor_8') {
      if (direction === 'output') {
        return { ctx: this.assets.stubNor8Out, x: 0, y: 0 };
      }
      const ctx =
        pinName === 'in0' || pinName === 'in7'
          ? this.assets.stubWideIn14
          : pinName === 'in1' || pinName === 'in6'
            ? this.assets.stubWideIn16
            : pinName === 'in2' || pinName === 'in5'
              ? this.assets.stubWideIn18
              : this.assets.stubWideIn19;
      return { ctx, x: 0, y: localY * UNIT_PX };
    }
    if (
      typeId === 'io_button' ||
      typeId === 'io_switch' ||
      typeId === 'io_clock' ||
      typeId === 'io_const_1'
    ) {
      return { ctx: this.assets.stubIoOut, x: 0, y: 0 };
    }
    if (typeId === 'io_ascii_input') {
      return { ctx: this.assets.stubAsciiOut, x: 0, y: localY * UNIT_PX };
    }
    if (typeId === 'io_led') {
      return { ctx: this.assets.stubLedIn, x: 0, y: 0 };
    }
    if (typeId === 'port_input') {
      return { ctx: this.assets.stubPortInputOut, x: 0, y: 0 };
    }
    if (typeId === 'port_output') {
      return { ctx: this.assets.stubPortOutputIn, x: 0, y: 0 };
    }
    if (typeId === 'anno_tunnel') {
      return { ctx: this.assets.stubTunnelIo, x: 0, y: 0 };
    }
    return {
      ctx: this.assets.stubIcPin,
      x: direction === 'input' ? 0 : bw - 8,
      y: localY * UNIT_PX,
    };
  }

  private clearContentionOverlay(): void {
    this.contentionLinesGfx.clear();
    this.contentionDotsGfx.clear();
    for (const g of this.contentionOwnedPillGfx) {
      if (!g.destroyed) {
        g.destroy({ context: true });
      }
    }
    this.contentionOwnedPillGfx.length = 0;
    for (const child of this.contentionPillsContainer.removeChildren()) {
      child.destroy({ children: true });
    }
  }

  private reconcileContentionOverlay(input: SceneSyncInput): void {
    const contentions = input.compileDiagnostics.filter(
      (d) => d.code === 'MULTI_DRIVER_CONTENTION',
    );
    if (contentions.length === 0) {
      if (this.lastDiagnosticsKey !== '') {
        this.lastDiagnosticsKey = '';
        this.clearContentionOverlay();
      }
      return;
    }

    const diagKey = contentions
      .map(
        (d) =>
          `${d.nodeId ?? ''}:${d.componentId ?? ''}:${d.secondaryComponentId ?? ''}:${(d.conflictedWireIds ?? []).join(',')}`,
      )
      .join('|');

    const wireById = new Map<WireId, WireSegment>();
    for (const w of input.wires) {
      wireById.set(w.id, w);
    }
    const compById = new Map<ComponentId, PlacedComponent>();
    for (const c of input.components) {
      compById.set(c.id, c);
    }

    // Group contention info by NodeId
    interface ContentionNetGroup {
      readonly nodeId: NodeId | undefined;
      readonly driverIds: Set<ComponentId>;
      readonly wireIds: Set<WireId>;
    }
    const groups = new Map<string, ContentionNetGroup>();
    const allWireIds = new Set<WireId>();
    const allDriverIds = new Set<ComponentId>();
    const allNodeIds = new Set<NodeId>();
    for (const d of contentions) {
      const key = d.nodeId !== undefined ? `n:${d.nodeId}` : `c:${d.componentId ?? 0}`;
      let group = groups.get(key);
      if (group === undefined) {
        group = {
          nodeId: d.nodeId,
          driverIds: new Set<ComponentId>(),
          wireIds: new Set<WireId>(),
        };
        groups.set(key, group);
      }
      if (d.nodeId !== undefined) allNodeIds.add(d.nodeId);
      if (d.componentId !== undefined) {
        group.driverIds.add(d.componentId);
        allDriverIds.add(d.componentId);
      }
      if (d.secondaryComponentId !== undefined) {
        group.driverIds.add(d.secondaryComponentId);
        allDriverIds.add(d.secondaryComponentId);
      }
      if (d.conflictedWireIds !== undefined) {
        for (const wid of d.conflictedWireIds) {
          group.wireIds.add(wid);
          allWireIds.add(wid);
        }
      }
    }

    const wireGeomKey = [...allWireIds]
      .sort()
      .map((wid) => {
        const w = wireById.get(wid);
        return w === undefined ? `${wid}:?` : `${wid}:${w.x1},${w.y1},${w.x2},${w.y2}`;
      })
      .join(';');

    const driverGeomKey = [...allDriverIds]
      .sort((a, b) => a - b)
      .map((cid) => {
        const c = compById.get(cid);
        if (c === undefined) return `${cid}:?`;
        const nodeMap = input.componentNodes.get(cid);
        const nodeSig =
          nodeMap === undefined
            ? ''
            : Object.entries(nodeMap)
                .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
                .map(([k, v]) => `${k}=${v}`)
                .join(',');
        const customDef = isCustomComponentTypeId(c.typeId)
          ? input.customIcs.get(c.typeId)
          : undefined;
        const customOutSig =
          customDef === undefined
            ? ''
            : `in=${customDef.inputs.length}:${customDef.outputs.map((p) => `${p.name}@${p.x},${p.y}`).join(',')}`;
        return `${cid}:${c.typeId}:${c.x},${c.y},${c.rotation}:${nodeSig}:${customOutSig}`;
      })
      .join(';');

    const junctionGeomKey = input.junctionPoints
      .filter((jp) => allNodeIds.has(jp.nodeId))
      .map((jp) => `${jp.nodeId}:${jp.x},${jp.y}`)
      .sort()
      .join(';');

    const wireKey = `${diagKey}#W[${wireGeomKey}]#D[${driverGeomKey}]#J[${junctionGeomKey}]`;
    if (wireKey === this.lastDiagnosticsKey) {
      return;
    }
    this.lastDiagnosticsKey = wireKey;

    this.clearContentionOverlay();

    for (const group of groups.values()) {
      let sumX = 0;
      let sumY = 0;
      let count = 0;

      // Highlight conflicted wires
      for (const wid of group.wireIds) {
        const w = wireById.get(wid);
        if (w === undefined) continue;
        const x1 = w.x1 * UNIT_PX;
        const y1 = w.y1 * UNIT_PX;
        const x2 = w.x2 * UNIT_PX;
        const y2 = w.y2 * UNIT_PX;
        this.contentionLinesGfx.moveTo(x1, y1).lineTo(x2, y2).stroke({
          width: RENDERER_METRICS.wireContentionGlowPx,
          color: RENDERER_COLORS.dangerBase,
          alpha: RENDERER_ALPHAS.wireContentionGlow,
          cap: 'round',
        });
        drawDashedLine(
          this.contentionLinesGfx,
          x1,
          y1,
          x2,
          y2,
          RENDERER_STROKES.wireContentionDash[0],
          RENDERER_STROKES.wireContentionDash[1],
        );
        this.contentionLinesGfx.stroke({
          width: RENDERER_METRICS.wireContentionStrokePx,
          color: RENDERER_COLORS.dangerBright,
          cap: 'butt',
        });
        sumX += (x1 + x2) / 2;
        sumY += (y1 + y2) / 2;
        count += 1;
      }

      // Highlight contended junctions
      if (group.nodeId !== undefined) {
        for (const jp of input.junctionPoints) {
          if (jp.nodeId === group.nodeId) {
            this.contentionDotsGfx
              .circle(jp.x * UNIT_PX, jp.y * UNIT_PX, RENDERER_METRICS.junctionContentionRadiusPx)
              .fill(RENDERER_COLORS.dangerBright);
          }
        }
      }

      // Highlight driver pins
      for (const compId of group.driverIds) {
        const comp = compById.get(compId);
        if (comp === undefined) continue;
        const pins = getComponentPinWorldPositions(comp, input.customIcs);
        const outputPins = pins.filter((p) => p.direction === 'output');
        if (outputPins.length === 0) continue;

        let pinsToHighlight = outputPins;
        if (outputPins.length > 1) {
          const geomMatched = outputPins.filter((pin) => {
            for (const wid of group.wireIds) {
              const w = wireById.get(wid);
              if (w === undefined) continue;
              if (w.x1 === w.x2) {
                if (
                  pin.x === w.x1 &&
                  pin.y >= Math.min(w.y1, w.y2) &&
                  pin.y <= Math.max(w.y1, w.y2)
                ) {
                  return true;
                }
              } else if (w.y1 === w.y2) {
                if (
                  pin.y === w.y1 &&
                  pin.x >= Math.min(w.x1, w.x2) &&
                  pin.x <= Math.max(w.x1, w.x2)
                ) {
                  return true;
                }
              } else if ((pin.x === w.x1 && pin.y === w.y1) || (pin.x === w.x2 && pin.y === w.y2)) {
                return true;
              }
            }
            if (group.wireIds.size === 0) {
              for (const otherId of group.driverIds) {
                if (otherId === compId) continue;
                const otherComp = compById.get(otherId);
                if (otherComp === undefined) continue;
                for (const op of getComponentPinWorldPositions(otherComp, input.customIcs)) {
                  if (op.direction === 'output' && op.x === pin.x && op.y === pin.y) {
                    return true;
                  }
                }
              }
            }
            return false;
          });

          if (geomMatched.length > 0) {
            pinsToHighlight = geomMatched;
          } else if (group.nodeId !== undefined) {
            const nodeMap = input.componentNodes.get(compId);
            const nodeMatched = outputPins.filter((p) => nodeMap?.[p.name] === group.nodeId);
            if (nodeMatched.length > 0) {
              pinsToHighlight = nodeMatched;
            }
          }
        }

        for (const pin of pinsToHighlight) {
          const px = pin.x * UNIT_PX;
          const py = pin.y * UNIT_PX;
          this.contentionDotsGfx
            .circle(px, py, RENDERER_STROKES.contentionDriverPinRadiusPx)
            .fill(RENDERER_COLORS.dangerBase)
            .circle(px, py, RENDERER_STROKES.contentionDriverRingRadiusPx)
            .stroke({
              width: RENDERER_STROKES.contentionDriverRingStrokePx,
              color: RENDERER_COLORS.dangerBright,
            });
          sumX += px;
          sumY += py;
          count += 1;
        }
      }

      if (count > 0) {
        const cx = sumX / count;
        const cy = sumY / count - 20;
        const driverCount = Math.max(2, group.driverIds.size);
        const label =
          group.nodeId !== undefined
            ? `! ${driverCount} Drivers on Net #${group.nodeId}`
            : `! ${driverCount} Drivers Contention`;
        const pillW = Math.max(120, label.length * 6.5 + 18);
        const pillH = 20;
        const pillGfx = new Graphics()
          .roundRect(cx - pillW / 2, cy - pillH / 2, pillW, pillH, 4)
          .fill({
            color: RENDERER_COLORS.dangerBase,
            alpha: RENDERER_ALPHAS.contentionPillFill,
          })
          .stroke({ width: 1, color: RENDERER_COLORS.dangerBright });
        this.contentionOwnedPillGfx.push(pillGfx);
        const pillText = new Text({
          text: label,
          style: this.assets.contentionBadgeStyle,
          anchor: { x: 0.5, y: 0.5 },
        });
        pillText.position.set(cx, cy);
        this.contentionPillsContainer.addChild(pillGfx, pillText);
      }
    }
  }

  private applyAsciiArmedVisuals(c: SceneComponentEntry, armed: boolean): void {
    c.isAsciiArmed = armed;
    const borderTint = armed ? RENDERER_COLORS.actuatorActiveStroke : RENDERER_COLORS.ledBezel;
    const fillTint = armed ? RENDERER_COLORS.aluPillFill : RENDERER_COLORS.recessWell;
    if (c.asciiArmedRingGfx !== null) {
      c.asciiArmedRingGfx.visible = armed;
    }
    if (c.asciiArmedPillBgGfx !== null) {
      c.asciiArmedPillBgGfx.visible = armed;
    }
    if (c.asciiArmedPillText !== null) {
      c.asciiArmedPillText.visible = armed;
    }
    if (c.asciiKeycapBorderGfx !== null) {
      c.asciiKeycapBorderGfx.tint = borderTint;
    }
    if (c.asciiKeycapFillGfx !== null) {
      c.asciiKeycapFillGfx.tint = fillTint;
    }
    const hud = c.hudCard;
    if (hud !== null) {
      if (hud.asciiArmedRingGfx !== null) {
        hud.asciiArmedRingGfx.visible = armed;
      }
      if (hud.asciiArmedPillBgGfx !== null) {
        hud.asciiArmedPillBgGfx.visible = armed;
      }
      if (hud.asciiArmedPillText !== null) {
        hud.asciiArmedPillText.visible = armed;
      }
      if (hud.asciiKeycapBorderGfx !== null) {
        hud.asciiKeycapBorderGfx.tint = borderTint;
      }
      if (hud.asciiKeycapFillGfx !== null) {
        hud.asciiKeycapFillGfx.tint = fillTint;
      }
    }
  }

  private syncInput8ActuatorHighlight(snapshot: InteractionSnapshot): void {
    const hoverCompId =
      snapshot.hover.kind === 'inner-actuator' ? snapshot.hover.componentId : undefined;
    const hoverActId =
      snapshot.hover.kind === 'inner-actuator' ? snapshot.hover.actuatorId : undefined;
    const pressedCompId = snapshot.pressedActuator?.componentId;
    const pressedActId = snapshot.pressedActuator?.actuatorId;

    for (const c of this.componentList) {
      if (c.typeId === 'io_ascii_input') {
        const keyHovered =
          !c.isAsciiArmed && hoverCompId === c.id && hoverActId === 'ascii-capture';
        const borderTint = c.isAsciiArmed
          ? RENDERER_COLORS.actuatorActiveStroke
          : keyHovered
            ? RENDERER_COLORS.actuatorActiveStroke
            : RENDERER_COLORS.ledBezel;
        const fillTint = c.isAsciiArmed
          ? RENDERER_COLORS.aluPillFill
          : keyHovered
            ? RENDERER_COLORS.ctrlHover
            : RENDERER_COLORS.recessWell;
        if (c.asciiKeycapBorderGfx !== null) {
          c.asciiKeycapBorderGfx.tint = borderTint;
        }
        if (c.asciiKeycapFillGfx !== null) {
          c.asciiKeycapFillGfx.tint = fillTint;
        }
        const hud = c.hudCard;
        if (hud !== null) {
          if (hud.asciiKeycapBorderGfx !== null) {
            hud.asciiKeycapBorderGfx.tint = borderTint;
          }
          if (hud.asciiKeycapFillGfx !== null) {
            hud.asciiKeycapFillGfx.tint = fillTint;
          }
        }
        continue;
      }
      if (c.typeId !== 'io_input_8') continue;
      const incPressed = pressedCompId === c.id && pressedActId === 'input8-inc';
      const incHovered = !incPressed && hoverCompId === c.id && hoverActId === 'input8-inc';
      const decPressed = pressedCompId === c.id && pressedActId === 'input8-dec';
      const decHovered = !decPressed && hoverCompId === c.id && hoverActId === 'input8-dec';

      const incBorderTint =
        incPressed || incHovered
          ? RENDERER_COLORS.actuatorActiveStroke
          : RENDERER_COLORS.actuatorIdleStroke;
      const incFillTint = incPressed
        ? RENDERER_COLORS.actuatorActiveFill
        : RENDERER_COLORS.accentBright;
      const incFillAlpha = incPressed
        ? RENDERER_ALPHAS.actuatorActiveFill
        : incHovered
          ? RENDERER_ALPHAS.input8HoverFill
          : 0;
      const decBorderTint =
        decPressed || decHovered
          ? RENDERER_COLORS.actuatorActiveStroke
          : RENDERER_COLORS.actuatorIdleStroke;
      const decFillTint = decPressed
        ? RENDERER_COLORS.actuatorActiveFill
        : RENDERER_COLORS.accentBright;
      const decFillAlpha = decPressed
        ? RENDERER_ALPHAS.actuatorActiveFill
        : decHovered
          ? RENDERER_ALPHAS.input8HoverFill
          : 0;

      if (c.input8IncBorderGfx !== null) {
        c.input8IncBorderGfx.tint = incBorderTint;
      }
      if (c.input8IncFillGfx !== null) {
        c.input8IncFillGfx.tint = incFillTint;
        c.input8IncFillGfx.alpha = incFillAlpha;
      }
      if (c.input8DecBorderGfx !== null) {
        c.input8DecBorderGfx.tint = decBorderTint;
      }
      if (c.input8DecFillGfx !== null) {
        c.input8DecFillGfx.tint = decFillTint;
        c.input8DecFillGfx.alpha = decFillAlpha;
      }

      const hud = c.hudCard;
      if (hud !== null) {
        if (hud.input8IncBorderGfx !== null) {
          hud.input8IncBorderGfx.tint = incBorderTint;
        }
        if (hud.input8IncFillGfx !== null) {
          hud.input8IncFillGfx.tint = incFillTint;
          hud.input8IncFillGfx.alpha = incFillAlpha;
        }
        if (hud.input8DecBorderGfx !== null) {
          hud.input8DecBorderGfx.tint = decBorderTint;
        }
        if (hud.input8DecFillGfx !== null) {
          hud.input8DecFillGfx.tint = decFillTint;
          hud.input8DecFillGfx.alpha = decFillAlpha;
        }
      }
    }
  }

  private updateHudCardHoverAndSelection(): void {
    for (const c of this.componentList) {
      const hud = c.hudCard;
      if (hud === null) continue;
      const isCardHovered = this.hoveredComponentId === c.id && !c.isSelected;
      hud.hoverFillGfx.visible = isCardHovered;
      hud.borderGfx.alpha = isCardHovered
        ? RENDERER_ALPHAS.pinnedBorderHover
        : RENDERER_ALPHAS.pinnedBorderIdle;
      hud.borderGfx.tint = c.isSelected ? RENDERER_COLORS.accentBright : RENDERER_COLORS.accentText;
      hud.selectedBorderGfx.visible = c.isSelected;
    }
  }

  private layoutPinnedHud(): void {
    for (const c of this.componentList) {
      if (c.hudCard !== null) {
        c.hudCard.wrapper.visible = false;
      }
    }

    const components = this.lastSyncInput?.components ?? [];
    const layout = computePinnedHudLayout(
      components,
      this.viewport,
      this.pinnedEnabled,
      this.hudTopInset,
    );

    if (!this.pinnedEnabled || layout.cards.length === 0) {
      this.pinnedHudLayer.visible = false;
      this.pinnedTrayGfx.visible = false;
      this.pinnedTrayGfx.clear();
      if (this.pinnedHudLayer.children.length > 1) {
        this.pinnedHudLayer.removeChildren();
        this.pinnedHudLayer.addChild(this.pinnedTrayGfx);
      }
      return;
    }

    this.pinnedHudLayer.visible = true;
    this.pinnedTrayGfx.clear();
    if (layout.trayRect !== null) {
      const tr = layout.trayRect;
      const r = PINNED_HUD_LAYOUT.trayCornerRadiusPx * layout.hudScale;
      this.pinnedTrayGfx
        .roundRect(tr.minX, tr.minY, tr.maxX - tr.minX, tr.maxY - tr.minY, r)
        .fill({
          color: PINNED_HUD_LAYOUT.trayFillColor,
          alpha: PINNED_HUD_LAYOUT.trayFillAlpha,
        })
        .stroke({
          width: PINNED_HUD_LAYOUT.trayStrokePx,
          color: PINNED_HUD_LAYOUT.trayBorderColor,
          alpha: PINNED_HUD_LAYOUT.trayBorderAlpha,
        });
      this.pinnedTrayGfx.visible = true;
    } else {
      this.pinnedTrayGfx.visible = false;
    }

    const desiredChildren: Container[] = [this.pinnedTrayGfx];
    for (const card of layout.cards) {
      const entry = this.componentMap.get(card.component.id);
      const hud = entry?.hudCard ?? null;
      if (hud === null) continue;
      hud.wrapper.visible = true;
      hud.wrapper.position.set(card.cardCenterX, card.cardCenterY);
      hud.wrapper.scale.set(layout.hudScale);
      desiredChildren.push(hud.wrapper);
    }

    const existing = this.pinnedHudLayer.children;
    let sameOrder = existing.length === desiredChildren.length;
    if (sameOrder) {
      for (let i = 0; i < desiredChildren.length; i++) {
        if (existing[i] !== desiredChildren[i]) {
          sameOrder = false;
          break;
        }
      }
    }
    if (!sameOrder) {
      this.pinnedHudLayer.removeChildren();
      for (const ch of desiredChildren) {
        this.pinnedHudLayer.addChild(ch);
      }
    }

    this.updateHudCardHoverAndSelection();
  }

  private applyDragPreviewTransforms(dragPreview: DragPreviewState | null): void {
    const draggedSet = dragPreview !== null ? new Set<ComponentId>(dragPreview.componentIds) : null;
    const offsetX = dragPreview?.visualOffsetX ?? 0;
    const offsetY = dragPreview?.visualOffsetY ?? 0;

    for (const c of this.componentList) {
      const ox = draggedSet?.has(c.id) ? offsetX : 0;
      const oy = draggedSet?.has(c.id) ? offsetY : 0;
      c.outerContainer.position.set(c.baseX + ox, c.baseY + oy);
      c.labelContainer.position.set(ox, oy);
    }

    const plan = dragPreview?.rubberBandPlan ?? null;
    if (plan === null) {
      for (const w of this.wireList) {
        w.container.visible = true;
      }
    } else {
      const hiddenIds = new Set<WireId>(plan.removedWireIds);
      for (const u of plan.updatedWires) {
        hiddenIds.add(u.id);
      }
      for (const w of this.wireList) {
        w.container.visible = !hiddenIds.has(w.id);
      }
    }
  }

  private refreshSelectionAndHoverOverlay(): void {
    this.selectionOverlayGfx.clear();

    const dragPreview = this.lastInteraction?.dragPreview ?? null;
    const draggedSet = dragPreview !== null ? new Set<ComponentId>(dragPreview.componentIds) : null;
    const dragOffsetX = dragPreview?.visualOffsetX ?? 0;
    const dragOffsetY = dragPreview?.visualOffsetY ?? 0;

    // 1. Component hover frame (only if not selected and hover is on world canvas)
    if (this.hoveredComponentId !== null && this.lastInteraction?.hover.isHud !== true) {
      const hovered = this.componentMap.get(this.hoveredComponentId);
      if (hovered !== undefined && !hovered.isSelected) {
        const outset = RENDERER_STROKES.hoverFrameOutsetPx;
        const dx = draggedSet?.has(hovered.id) ? dragOffsetX : 0;
        const dy = draggedSet?.has(hovered.id) ? dragOffsetY : 0;
        const x = hovered.bounds.minX + dx - outset;
        const y = hovered.bounds.minY + dy - outset;
        const w = hovered.bounds.maxX - hovered.bounds.minX + outset * 2;
        const h = hovered.bounds.maxY - hovered.bounds.minY + outset * 2;
        this.selectionOverlayGfx
          .rect(x, y, w, h)
          .fill({
            color: RENDERER_COLORS.accentBright,
            alpha: RENDERER_ALPHAS.hoverFrameFill,
          })
          .stroke({
            width: RENDERER_STROKES.hoverFramePx,
            color: RENDERER_COLORS.accentText,
            alpha: RENDERER_ALPHAS.hoverFrameStroke,
          });
      }
    }

    // 2. Pin hover ring
    if (
      this.lastInteraction?.hover.kind === 'pin' &&
      this.lastInteraction.hover.pinWorldX !== undefined &&
      this.lastInteraction.hover.pinWorldY !== undefined
    ) {
      const hoverCompId = this.lastInteraction.hover.componentId;
      const isDraggedPin = hoverCompId !== undefined && (draggedSet?.has(hoverCompId) ?? false);
      const px = this.lastInteraction.hover.pinWorldX + (isDraggedPin ? dragOffsetX : 0);
      const py = this.lastInteraction.hover.pinWorldY + (isDraggedPin ? dragOffsetY : 0);
      this.selectionOverlayGfx
        .circle(px, py, RENDERER_METRICS.pinHoverRingRadiusPx)
        .fill({
          color: RENDERER_COLORS.pinHoverFill,
          alpha: RENDERER_ALPHAS.pinHoverFill,
        })
        .stroke({
          width: RENDERER_STROKES.pinHoverRingStrokePx,
          color: RENDERER_COLORS.pinHoverStroke,
        })
        .circle(px, py, RENDERER_STROKES.pinHoverDotRadiusPx)
        .fill(RENDERER_COLORS.pinHoverDot);
    }

    // 3. Component selection frames + pooled 4 corner handles (>= 5px screen)
    const zoom = this.camera.zoom;
    const lod = computeGridLod(zoom, this.gridVisible);
    let handleIdx = 0;

    for (const c of this.componentList) {
      if (!c.isSelected) continue;
      const dx = draggedSet?.has(c.id) ? dragOffsetX : 0;
      const dy = draggedSet?.has(c.id) ? dragOffsetY : 0;
      const outset = RENDERER_STROKES.selectionFrameOutsetPx;
      const x = c.bounds.minX + dx - outset;
      const y = c.bounds.minY + dy - outset;
      const w = c.bounds.maxX - c.bounds.minX + outset * 2;
      const h = c.bounds.maxY - c.bounds.minY + outset * 2;
      const dashLen = RENDERER_STROKES.selectionFrameDash[0];
      const gapLen = RENDERER_STROKES.selectionFrameDash[1];
      const strokeW = RENDERER_STROKES.selectionFramePx;

      this.selectionOverlayGfx.rect(x, y, w, h).fill({
        color: RENDERER_COLORS.accentPrimary,
        alpha: RENDERER_ALPHAS.selectionFrameFill,
      });
      drawDashedRect(this.selectionOverlayGfx, x, y, w, h, dashLen, gapLen);
      this.selectionOverlayGfx.stroke({
        width: strokeW,
        color: RENDERER_COLORS.accentBright,
        alpha: RENDERER_ALPHAS.selectionFrameStroke,
      });

      const corners: readonly [number, number][] = [
        [x, y],
        [x + w, y],
        [x, y + h],
        [x + w, y + h],
      ];
      for (const [cx, cy] of corners) {
        let handle = this.selectionHandlePool[handleIdx];
        if (handle === undefined) {
          handle = new Graphics(this.assets.selectionCornerContext);
          this.selectionHandlePool.push(handle);
          this.selectionHandlesContainer.addChild(handle);
        }
        handle.visible = true;
        handle.position.set(cx, cy);
        handle.scale.set(lod.handleScale);
        handleIdx += 1;
      }
    }

    for (let i = handleIdx; i < this.selectionHandlePool.length; i++) {
      const handle = this.selectionHandlePool[i];
      if (handle !== undefined) {
        handle.visible = false;
      }
    }
  }

  private refreshInteractiveOverlay(snapshot: InteractionSnapshot): void {
    this.interactiveOverlayGfx.clear();

    // 1. Drag landing outline (Snap: OFF) + live rubber-band preview wires
    if (snapshot.dragPreview !== null) {
      const dp = snapshot.dragPreview;
      if (dp.showLandingOutline) {
        const landDxPx = dp.landingGridDx * UNIT_PX;
        const landDyPx = dp.landingGridDy * UNIT_PX;
        for (const cid of dp.componentIds) {
          const entry = this.componentMap.get(cid);
          if (entry === undefined) continue;
          const lw = entry.bounds.maxX - entry.bounds.minX;
          const lh = entry.bounds.maxY - entry.bounds.minY;
          drawDashedRect(
            this.interactiveOverlayGfx,
            entry.bounds.minX + landDxPx,
            entry.bounds.minY + landDyPx,
            lw,
            lh,
            RENDERER_STROKES.ghostDash[0],
            RENDERER_STROKES.ghostDash[1],
          );
        }
        this.interactiveOverlayGfx.stroke({
          width: RENDERER_STROKES.ghostStrokePx,
          color: RENDERER_COLORS.accentBright,
          alpha: 0.45,
        });
      }

      if (dp.rubberBandPlan !== null) {
        const previewWires = [...dp.rubberBandPlan.updatedWires, ...dp.rubberBandPlan.addedWires];
        for (const pw of previewWires) {
          this.interactiveOverlayGfx
            .moveTo(pw.x1 * UNIT_PX, pw.y1 * UNIT_PX)
            .lineTo(pw.x2 * UNIT_PX, pw.y2 * UNIT_PX);
        }
        if (previewWires.length > 0) {
          this.interactiveOverlayGfx.stroke({
            width: RENDERER_METRICS.wirePreviewStrokePx,
            color: RENDERER_COLORS.wirePreview,
            alpha: RENDERER_ALPHAS.wirePreview,
            cap: 'round',
          });
        }
      }
    }

    // 2. Wiring preview polyline + diamond waypoints + snap ring
    if (snapshot.wiringPreview !== null) {
      this.drawWiringPreview(snapshot.wiringPreview);
    }

    // 3. Ghost placement preview
    if (snapshot.ghostPreview !== null) {
      this.drawGhostPreview(snapshot.ghostPreview);
    }

    // 4. Annotation box live resize preview
    const resizePreview = snapshot.resizePreview ?? null;
    if (resizePreview !== null) {
      this.drawResizePreview(resizePreview);
    }

    // 5. Marquee selection box
    if (snapshot.marqueeRect !== null) {
      const r = snapshot.marqueeRect;
      this.interactiveOverlayGfx
        .rect(r.minX, r.minY, r.maxX - r.minX, r.maxY - r.minY)
        .fill({
          color: RENDERER_COLORS.accentPrimary,
          alpha: RENDERER_ALPHAS.marqueeFill,
        })
        .stroke({
          width: RENDERER_STROKES.marqueeStrokePx,
          color: RENDERER_COLORS.accentBright,
          alpha: RENDERER_ALPHAS.marqueeStroke,
        });
    }
  }

  private drawWiringPreview(wp: WiringPreviewState): void {
    const pts: readonly GridPoint[] = wp.previewPoints;
    if (pts.length >= 2) {
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1];
        const b = pts[i];
        if (a === undefined || b === undefined) continue;
        drawDashedLine(
          this.interactiveOverlayGfx,
          a.x * UNIT_PX,
          a.y * UNIT_PX,
          b.x * UNIT_PX,
          b.y * UNIT_PX,
          RENDERER_STROKES.wirePreviewDash[0],
          RENDERER_STROKES.wirePreviewDash[1],
        );
      }
      this.interactiveOverlayGfx.stroke({
        width: RENDERER_METRICS.wirePreviewStrokePx,
        color: RENDERER_COLORS.wirePreview,
        alpha: RENDERER_ALPHAS.wirePreview,
        cap: 'round',
      });
    }

    // Explicit bend waypoints (◆ diamond)
    const d = RENDERER_STROKES.waypointHalfDiagPx;
    for (const pt of wp.waypoints) {
      const wx = pt.x * UNIT_PX;
      const wy = pt.y * UNIT_PX;
      this.interactiveOverlayGfx
        .poly([wx, wy - d, wx + d, wy, wx, wy + d, wx - d, wy])
        .fill(RENDERER_COLORS.waypointFill)
        .stroke({
          width: RENDERER_STROKES.waypointStrokePx,
          color: RENDERER_COLORS.waypointStroke,
        });
    }

    // Snap target ring on pin or wire segment
    if (wp.snapTarget.kind === 'pin' || wp.snapTarget.kind === 'wire') {
      const sx = wp.snapTarget.worldX;
      const sy = wp.snapTarget.worldY;
      this.interactiveOverlayGfx
        .circle(sx, sy, RENDERER_METRICS.pinHoverRingRadiusPx)
        .fill({
          color: RENDERER_COLORS.pinHoverFill,
          alpha: RENDERER_ALPHAS.pinHoverFill,
        })
        .stroke({
          width: RENDERER_STROKES.pinHoverRingStrokePx,
          color: RENDERER_COLORS.pinHoverStroke,
        })
        .circle(sx, sy, RENDERER_STROKES.pinHoverDotRadiusPx)
        .fill(RENDERER_COLORS.pinHoverDot);
    }
  }

  private drawGhostPreview(gp: GhostPreviewState): void {
    const customIcs = this.lastSyncInput?.customIcs;
    const desc = getComponentDescriptor(gp.typeId, customIcs);
    const fp = getRotatedFootprint(desc ?? { gridWidth: 2, gridHeight: 2 }, gp.rotation);
    const w = fp.gridWidth * UNIT_PX;
    const h = fp.gridHeight * UNIT_PX;

    if (gp.showLandingOutline) {
      const lx = gp.landingGridX * UNIT_PX;
      const ly = gp.landingGridY * UNIT_PX;
      drawDashedRect(
        this.interactiveOverlayGfx,
        lx,
        ly,
        w,
        h,
        RENDERER_STROKES.ghostDash[0],
        RENDERER_STROKES.ghostDash[1],
      );
      this.interactiveOverlayGfx.stroke({
        width: RENDERER_STROKES.ghostStrokePx,
        color: RENDERER_COLORS.accentBright,
        alpha: 0.4,
      });
    }

    this.interactiveOverlayGfx.rect(gp.visualWorldX, gp.visualWorldY, w, h).fill({
      color: RENDERER_COLORS.accentPrimary,
      alpha: RENDERER_ALPHAS.ghostFill,
    });
    drawDashedRect(
      this.interactiveOverlayGfx,
      gp.visualWorldX,
      gp.visualWorldY,
      w,
      h,
      RENDERER_STROKES.ghostDash[0],
      RENDERER_STROKES.ghostDash[1],
    );
    this.interactiveOverlayGfx.stroke({
      width: RENDERER_STROKES.ghostStrokePx,
      color: RENDERER_COLORS.accentBright,
      alpha: RENDERER_ALPHAS.ghostStroke,
    });
  }

  private drawResizePreview(rp: ResizePreviewState): void {
    const x = rp.x * UNIT_PX;
    const y = rp.y * UNIT_PX;
    const w = rp.width * UNIT_PX;
    const h = rp.height * UNIT_PX;

    this.interactiveOverlayGfx.rect(x, y, w, h).fill({
      color: RENDERER_COLORS.accentBright,
      alpha: RENDERER_ALPHAS.annoResizePreviewFill,
    });
    drawDashedRect(
      this.interactiveOverlayGfx,
      x,
      y,
      w,
      h,
      RENDERER_STROKES.ghostDash[0],
      RENDERER_STROKES.ghostDash[1],
    );
    this.interactiveOverlayGfx.stroke({
      width: RENDERER_STROKES.ghostStrokePx,
      color: RENDERER_COLORS.accentText,
      alpha: RENDERER_ALPHAS.ghostStroke,
    });

    const handleX = rp.corner === 'ne' || rp.corner === 'se' ? x + w : x;
    const handleY = rp.corner === 'sw' || rp.corner === 'se' ? y + h : y;
    const half = (RENDERER_METRICS.selectionCornerSizePx + 1) / 2;
    this.interactiveOverlayGfx
      .rect(handleX - half, handleY - half, half * 2, half * 2)
      .fill(RENDERER_COLORS.accentText)
      .stroke({
        width: RENDERER_STROKES.selectionHandleBorderPx,
        color: RENDERER_COLORS.selectionHandleBorder,
      });
  }
}

function applyTopLeftRotationTransform(
  container: Container,
  baseWPx: number,
  baseHPx: number,
  rotation: RotationDeg,
): void {
  switch (rotation) {
    case 0:
      container.position.set(0, 0);
      container.rotation = 0;
      break;
    case 90:
      container.position.set(baseHPx, 0);
      container.rotation = Math.PI / 2;
      break;
    case 180:
      container.position.set(baseWPx, baseHPx);
      container.rotation = Math.PI;
      break;
    case 270:
      container.position.set(0, baseWPx);
      container.rotation = -Math.PI / 2;
      break;
  }
}

function getRotatedPinTextAnchor(
  direction: 'input' | 'output',
  rotation: RotationDeg,
): { readonly x: number; readonly y: number } {
  if (direction === 'input') {
    switch (rotation) {
      case 0:
        return { x: 0.0, y: 0.5 };
      case 90:
        return { x: 0.5, y: 0.0 };
      case 180:
        return { x: 1.0, y: 0.5 };
      case 270:
        return { x: 0.5, y: 1.0 };
    }
  }
  switch (rotation) {
    case 0:
      return { x: 1.0, y: 0.5 };
    case 90:
      return { x: 0.5, y: 1.0 };
    case 180:
      return { x: 0.0, y: 0.5 };
    case 270:
      return { x: 0.5, y: 0.0 };
  }
}
