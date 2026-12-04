import { Container, Graphics, Text, TextStyle } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ANNOTATION_CATALOG,
  type AnnotationFontSize,
  type AnnotationLineStyle,
  type ComponentId,
  ComponentIdAllocator,
  type GridX,
  type GridY,
  MAX_NOTE_TEXT_LENGTH,
  PALETTE_CATEGORY_ORDER,
  type PlacedComponent,
  type ProjectDocument,
  RotateComponentsCommand,
  UpdateComponentPropsCommand,
  asComponentId,
  asGridX,
  asGridY,
  asSubcircuitId,
  asWireId,
  compileSchematic,
  createCustomIcRegistry,
  createDuplicateComponentsCommand,
  createEmptyProject,
  createPlaceComponentCommand,
  getAllCatalogDescriptors,
  getComponentDescriptor,
  getComponentPinWorldPositions,
  isAnnotationTypeId,
  isNoteAnnotationTypeId,
  isPinnableIoType,
  isResizableAnnotationTypeId,
  mergeComponentParams,
  normalizeCustomIcTypeId,
  normalizeNoteText,
  searchCatalog,
  validateCustomIcForPackaging,
} from '../core';
import {
  DRAG_THRESHOLD_SCREEN_PX,
  type InteractionContext,
  type PixiApplicationLike,
  PixiSchematicRenderer,
  RENDERER_ALPHAS,
  RENDERER_COLORS,
  RENDERER_METRICS,
  RENDERER_TYPOGRAPHY,
  type SchematicRendererCallbacks,
  type SchematicRendererState,
  SchematicScene,
  UNIT_PX,
  computePinnedHudLayout,
  createCanvasInteractionController,
  createRendererAssets,
  destroyRendererAssets,
  getAnnotationBoxHeaderRect,
  getAnnotationResizeHandles,
  getComponentLabelAnchor,
  getComponentWorldBounds,
  getInlineNoteBodyHitRect,
  hitTestCanvasPoint,
  marqueeSelect,
  worldToScreen,
} from '../renderer';
import {
  StorageError,
  exportProjectBundle,
  importProjectBundle,
  parseProjectDocument,
  toPlainProjectDocument,
} from '../storage';
import appSvelteRaw from '../ui/App.svelte?raw';
import partsPaletteSvelteRaw from '../ui/components/PartsPalette.svelte?raw';
import pixiCanvasSvelteRaw from '../ui/components/PixiCanvas.svelte?raw';
import propertyInspectorSvelteRaw from '../ui/components/PropertyInspector.svelte?raw';
import NoteEditorModalRaw from '../ui/modals/NoteEditorModal.svelte?raw';
import modalFocusRaw from '../ui/modals/modalFocus.ts?raw';
import type { WorkspaceLogic } from '../ui/state/workspaceLogic';
import {
  INPUT_KIND_BYTE_SET,
  MockSimBackend,
  type SimBackend,
  createDefaultSimBackend,
} from '../worker';
import {
  type E2EWorkspaceHarness,
  assertAllWiresOrthogonal,
  assertComponentPinSignals,
  createE2EWorkspaceHarness,
  runWorkerTicksAndPoll,
} from './harness';
import { MemoryIDBFactory, MemoryStorage } from './mocks';
import {
  type DisplayNodeLike,
  SAMPLE_BUNDLE_RAW_BY_SLUG,
  type SampleSlug,
  buildRendererStateFromWorkspace,
  collectDisplayTexts,
  createMockHost,
  createSampleFetchFn,
  findComponentByLabel,
  getWorldLayers,
  readLedLevel,
  readScopeByte,
  walkDisplayTree,
} from './sampleFixtures';

const activeHarnesses: E2EWorkspaceHarness[] = [];
const activeRenderers: PixiSchematicRenderer[] = [];
const activeScenes: SchematicScene[] = [];
const activeAssets: ReturnType<typeof createRendererAssets>[] = [];
const activeBackends: SimBackend[] = [];

async function makeHarness(
  options: Parameters<typeof createE2EWorkspaceHarness>[0] = {},
): Promise<E2EWorkspaceHarness> {
  const h = await createE2EWorkspaceHarness({
    manualStepping: true,
    autoStartPolling: false,
    fetchFn: createSampleFetchFn(),
    ringCapacity: 512,
    ...options,
  });
  activeHarnesses.push(h);
  return h;
}

function pt(x: number, y: number): { readonly x: GridX; readonly y: GridY } {
  return { x: asGridX(x), y: asGridY(y) };
}

function wirePinToPin(
  h: E2EWorkspaceHarness,
  fromComp: PlacedComponent,
  fromPinName: string,
  toComp: PlacedComponent,
  toPinName: string,
  midOffsetX?: number,
): void {
  const fromPin = getComponentPinWorldPositions(fromComp, h.workspace.customIcRegistry).find(
    (p) => p.name === fromPinName,
  );
  const toPin = getComponentPinWorldPositions(toComp, h.workspace.customIcRegistry).find(
    (p) => p.name === toPinName,
  );
  if (fromPin === undefined || toPin === undefined) {
    throw new Error(`Missing pin ${fromPinName} or ${toPinName} while wiring schematic.`);
  }
  if (fromPin.x === toPin.x || fromPin.y === toPin.y) {
    h.workspace.commitWireRoute([
      { x: fromPin.x, y: fromPin.y },
      { x: toPin.x, y: toPin.y },
    ]);
    return;
  }
  const midX = asGridX(
    midOffsetX !== undefined ? fromPin.x + midOffsetX : Math.trunc((fromPin.x + toPin.x) / 2),
  );
  if (midX === fromPin.x || midX === toPin.x) {
    h.workspace.commitWireRoute([
      { x: fromPin.x, y: fromPin.y },
      { x: toPin.x, y: fromPin.y },
      { x: toPin.x, y: toPin.y },
    ]);
    return;
  }
  h.workspace.commitWireRoute([
    { x: fromPin.x, y: fromPin.y },
    { x: midX, y: fromPin.y },
    { x: midX, y: toPin.y },
    { x: toPin.x, y: toPin.y },
  ]);
}

function wireBitBus(
  h: E2EWorkspaceHarness,
  fromComp: PlacedComponent,
  fromPrefix: string,
  toComp: PlacedComponent,
  toPrefix: string,
  width: number,
  fromStart = 0,
  toStart = 0,
  laneBaseOffsetX = 1,
): void {
  const fromPins = getComponentPinWorldPositions(fromComp, h.workspace.customIcRegistry);
  const toPins = getComponentPinWorldPositions(toComp, h.workspace.customIcRegistry);
  const fromPin0 = fromPins.find((p) => p.name === `${fromPrefix}${fromStart}`);
  const toPin0 = toPins.find((p) => p.name === `${toPrefix}${toStart}`);
  if (fromPin0 === undefined || toPin0 === undefined) {
    throw new Error(`Missing bus start pin ${fromPrefix}${fromStart} or ${toPrefix}${toStart}.`);
  }
  const descending = toPin0.y > fromPin0.y;
  const dirSign = toPin0.x >= fromPin0.x ? 1 : -1;
  const pinCols = new Set<number>();
  for (const comp of h.workspace.activeProject.schematic.components) {
    for (const pin of getComponentPinWorldPositions(comp, h.workspace.customIcRegistry)) {
      pinCols.add(pin.x);
    }
  }
  const laneOffsets: number[] = [];
  let offset = laneBaseOffsetX;
  while (laneOffsets.length < width) {
    const candidateX = fromPin0.x + dirSign * offset;
    if (!pinCols.has(candidateX)) {
      laneOffsets.push(dirSign * offset);
    }
    offset += 1;
  }
  for (let i = 0; i < width; i++) {
    const laneIdx = descending ? width - 1 - i : i;
    wirePinToPin(
      h,
      fromComp,
      `${fromPrefix}${fromStart + i}`,
      toComp,
      `${toPrefix}${toStart + i}`,
      laneOffsets[laneIdx],
    );
  }
}

async function loadSampleViaPicker(h: E2EWorkspaceHarness, slug: SampleSlug): Promise<void> {
  await h.workspace.openProjectManagerModal();
  h.workspace.setProjectManagerTab('samples');
  await vi.waitFor(() => {
    expect(h.workspace.samplesManifestStatus).toBe('ready');
  });
  const entry = h.workspace.samplesList.find((s) => s.id === slug);
  expect(entry).toBeDefined();
  if (!entry) return;
  await h.workspace.requestLoadSample(entry);
  await h.workspace.waitForWorkerSync();
  h.workspace.pollTelemetryNow();
}

function assertZeroPinCrossingsAndOverlaps(h: E2EWorkspaceHarness): void {
  const schematic = h.workspace.activeProject.schematic;
  const wires = schematic.wires;
  assertAllWiresOrthogonal(wires);

  const horizByY = new Map<number, Array<{ id: string; start: number; end: number }>>();
  const vertByX = new Map<number, Array<{ id: string; start: number; end: number }>>();
  for (const wire of wires) {
    if (wire.y1 === wire.y2) {
      const start = Math.min(wire.x1, wire.x2);
      const end = Math.max(wire.x1, wire.x2);
      if (end > start) {
        const bucket = horizByY.get(wire.y1) ?? [];
        bucket.push({ id: wire.id, start, end });
        horizByY.set(wire.y1, bucket);
      }
    } else {
      const start = Math.min(wire.y1, wire.y2);
      const end = Math.max(wire.y1, wire.y2);
      if (end > start) {
        const bucket = vertByX.get(wire.x1) ?? [];
        bucket.push({ id: wire.id, start, end });
        vertByX.set(wire.x1, bucket);
      }
    }
  }

  const overlaps: string[] = [];
  const checkBucket = (
    axisLabel: 'y' | 'x',
    buckets: Map<number, Array<{ id: string; start: number; end: number }>>,
  ): void => {
    for (const [coord, segs] of buckets) {
      if (segs.length < 2) continue;
      segs.sort((a, b) => a.start - b.start || a.end - b.end);
      let prev = segs[0];
      if (!prev) continue;
      for (let i = 1; i < segs.length; i++) {
        const cur = segs[i];
        if (!cur) continue;
        if (cur.start < prev.end) {
          overlaps.push(
            `${axisLabel}=${coord}: ${prev.id}[${prev.start},${prev.end}] vs ${cur.id}[${cur.start},${cur.end}]`,
          );
        }
        if (cur.end > prev.end) {
          prev = cur;
        }
      }
    }
  };
  checkBucket('y', horizByY);
  checkBucket('x', vertByX);
  expect(overlaps).toEqual([]);

  const pinsByY = new Map<number, Array<{ coord: number; compId: ComponentId }>>();
  const pinsByX = new Map<number, Array<{ coord: number; compId: ComponentId }>>();
  for (const comp of schematic.components) {
    for (const pin of getComponentPinWorldPositions(comp, h.workspace.customIcRegistry)) {
      if (!Number.isInteger(pin.x) || !Number.isInteger(pin.y)) continue;
      const row = pinsByY.get(pin.y) ?? [];
      row.push({ coord: pin.x, compId: comp.id });
      pinsByY.set(pin.y, row);
      const col = pinsByX.get(pin.x) ?? [];
      col.push({ coord: pin.y, compId: comp.id });
      pinsByX.set(pin.x, col);
    }
  }

  const crossings: string[] = [];
  for (const wire of wires) {
    if (wire.y1 === wire.y2) {
      const minX = Math.min(wire.x1, wire.x2);
      const maxX = Math.max(wire.x1, wire.x2);
      const rowPins = pinsByY.get(wire.y1);
      if (rowPins) {
        for (const pin of rowPins) {
          if (pin.coord > minX && pin.coord < maxX) {
            crossings.push(`${wire.id}->${pin.compId}@(${pin.coord},${wire.y1})`);
          }
        }
      }
    } else {
      const minY = Math.min(wire.y1, wire.y2);
      const maxY = Math.max(wire.y1, wire.y2);
      const colPins = pinsByX.get(wire.x1);
      if (colPins) {
        for (const pin of colPins) {
          if (pin.coord > minY && pin.coord < maxY) {
            crossings.push(`${wire.id}->${pin.compId}@(${wire.x1},${pin.coord})`);
          }
        }
      }
    }
  }
  expect(crossings).toEqual([]);
}

function makeSceneInput(
  components: readonly PlacedComponent[],
  overrides: Partial<Parameters<SchematicScene['syncState']>[0]> = {},
) {
  return {
    components,
    wires: [],
    customIcs: createCustomIcRegistry(),
    selectedComponentIds: [],
    selectedWireIds: [],
    compileDiagnostics: [],
    componentNodes: new Map(),
    wireNodes: new Map(),
    junctionPoints: [],
    gridVisible: true,
    ...overrides,
  };
}

function createSceneHarness(): {
  readonly stage: Container;
  readonly assets: ReturnType<typeof createRendererAssets>;
  readonly scene: SchematicScene;
} {
  const stage = new Container();
  const assets = createRendererAssets();
  activeAssets.push(assets);
  const scene = new SchematicScene(stage, assets);
  activeScenes.push(scene);
  scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 1200, height: 900 });
  return { stage, assets, scene };
}

function makeInteractionCtx(
  h: E2EWorkspaceHarness,
  overrides: Partial<InteractionContext> = {},
): InteractionContext {
  const peek = h.workspace.activePeekIc;
  return {
    schematic: peek !== null ? peek.schematic : h.workspace.activeProject.schematic,
    customIcs: h.workspace.customIcRegistry,
    selectedComponentIds: peek !== null ? [] : h.workspace.selectedComponentIds,
    selectedWireIds: peek !== null ? [] : h.workspace.selectedWireIds,
    camera: { panX: 0, panY: 0, zoom: 1.0 },
    viewport: { width: 1200, height: 900 },
    toolMode: h.workspace.effectiveToolMode,
    armedComponentTypeId: h.workspace.armedComponentTypeId,
    ghostRotation: h.workspace.ghostRotation,
    snapToGrid: h.workspace.preferences.snapToGrid,
    readOnly: peek !== null,
    ...overrides,
  };
}

interface SyntheticCanvasEventInit {
  readonly pointerId?: number;
  readonly button?: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly detail?: number;
}

async function createInteractiveCanvasRenderer(
  workspace: WorkspaceLogic,
  options: {
    readonly viewportWidth?: number;
    readonly viewportHeight?: number;
    readonly onOpenNoteEditorSpy?: (id: ComponentId) => void;
  } = {},
): Promise<{
  readonly renderer: PixiSchematicRenderer;
  readonly stage: DisplayNodeLike;
  readonly dispatchCanvasEvent: (type: string, init: SyntheticCanvasEventInit) => void;
  readonly syncFromWorkspace: () => void;
}> {
  const viewportWidth = options.viewportWidth ?? 1200;
  const viewportHeight = options.viewportHeight ?? 900;
  const listeners = new Map<string, Set<(ev: unknown) => void>>();
  const stageChildren: DisplayNodeLike[] = [];
  const stageObj = {
    children: stageChildren,
    addChild: (...items: DisplayNodeLike[]) => {
      stageChildren.push(...items);
      return items[0];
    },
    removeChild: (...items: DisplayNodeLike[]) => {
      for (const item of items) {
        const idx = stageChildren.indexOf(item);
        if (idx >= 0) stageChildren.splice(idx, 1);
      }
      return items[0];
    },
  };
  const canvas = {
    style: {} as CSSStyleDeclaration,
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const set = listeners.get(type) ?? new Set<(ev: unknown) => void>();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      listeners.get(type)?.delete(fn);
    },
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width: viewportWidth,
      height: viewportHeight,
      right: viewportWidth,
      bottom: viewportHeight,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
  } as unknown as HTMLCanvasElement;

  const app: PixiApplicationLike = {
    stage: stageObj as unknown as PixiApplicationLike['stage'],
    canvas,
    renderer: { resize: vi.fn() },
    init: vi.fn(async () => {}),
    render: vi.fn(),
    destroy: vi.fn(),
  };

  const callbacks: SchematicRendererCallbacks = {
    onZoomPercentChange: (pct) => workspace.setZoomPercent(pct),
    onCursorGridPos: (pos) => {
      if (pos === null) workspace.clearCursorGridPos();
      else workspace.setCursorGridPos(pos.x, pos.y);
    },
    onSelect: (cIds, wIds) => workspace.selectComponents(cIds, wIds),
    onClearSelection: () => workspace.clearSelection(),
    onPlaceArmedComponent: (typeId, x, y, rotation) => {
      workspace.placeComponent(typeId, { x, y }, { rotation });
    },
    onCancelArmedPlacement: () => workspace.armPlacement(null),
    onMoveComponentsRubberBand: (ids, dx, dy) =>
      workspace.moveComponentsWithRubberBand(ids, dx, dy),
    onCommitWireRoute: (points) => workspace.commitWireRoute(points),
    onPressButton: (id) => workspace.pressButton(id),
    onReleaseButton: (id) => workspace.releaseButton(id),
    onReleaseAllButtons: () => workspace.releaseAllButtons(),
    onToggleSwitch: (id) => workspace.toggleSwitch(id),
    onStepByteInput: (id, delta) => workspace.stepByteInput(id, delta),
    onResizeAnnotationBox: (componentId, x, y, width, height) => {
      workspace.updateComponentProps(componentId, {
        x,
        y,
        params: { width, height },
      });
    },
    onOpenMemoryDetail: (id) => {
      if (workspace.activePeekIc !== null) return;
      workspace.openMemoryDetail(id);
    },
    onOpenNoteEditor: (id) => {
      options.onOpenNoteEditorSpy?.(id);
      workspace.openNoteEditor(id);
    },
  };

  const buildPeekOrMainState = (): SchematicRendererState => {
    const peek = workspace.activePeekIc;
    if (peek !== null) {
      return {
        components: peek.schematic.components,
        wires: peek.schematic.wires,
        customIcs: workspace.customIcRegistry,
        selectedComponentIds: [],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes: new Map(),
        wireNodes: new Map(),
        junctionPoints: workspace.activePeekJunctionPoints,
        nodeStates: new Uint8Array(0),
        activeNodeCount: 0,
        heldButtons: new Set(),
        getPendingSwitchLevel: () => undefined,
        getPendingByteInput: () => undefined,
        toolMode: workspace.effectiveToolMode === 'pan' ? 'pan' : 'select',
        armedTypeId: null,
        ghostRotation: workspace.ghostRotation,
        gridVisible: workspace.preferences.gridVisible,
        snapToGrid: workspace.preferences.snapToGrid,
        zoomPercent: workspace.preferences.zoomPercent,
        pinnedEnabled: false,
        readOnly: true,
      };
    }
    return buildRendererStateFromWorkspace(workspace);
  };

  const renderer = new PixiSchematicRenderer(callbacks, {
    createApplication: () => app,
  });
  activeRenderers.push(renderer);
  await renderer.init(createMockHost(viewportWidth, viewportHeight));
  const syncFromWorkspace = () => {
    renderer.syncState(buildPeekOrMainState());
  };
  syncFromWorkspace();
  workspace.subscribe(() => {
    syncFromWorkspace();
  });

  const dispatchCanvasEvent = (type: string, init: SyntheticCanvasEventInit): void => {
    const ev = {
      pointerId: init.pointerId ?? 1,
      button: init.button ?? 0,
      clientX: init.clientX,
      clientY: init.clientY,
      shiftKey: init.shiftKey ?? false,
      ctrlKey: init.ctrlKey ?? false,
      metaKey: init.metaKey ?? false,
      detail: init.detail ?? 1,
      preventDefault: vi.fn(),
    };
    const handlers = listeners.get(type);
    if (handlers !== undefined) {
      for (const fn of handlers) {
        fn(ev);
      }
    }
  };

  return { renderer, stage: stageObj, dispatchCanvasEvent, syncFromWorkspace };
}

function findTextInstances(root: DisplayNodeLike): Text[] {
  const found: Text[] = [];
  walkDisplayTree(root, (node) => {
    if (node instanceof Text) {
      found.push(node);
    }
  });
  return found;
}

function findGraphicsInstances(root: DisplayNodeLike): Graphics[] {
  const found: Graphics[] = [];
  walkDisplayTree(root, (node) => {
    if (node instanceof Graphics) {
      found.push(node);
    }
  });
  return found;
}

afterEach(() => {
  while (activeRenderers.length > 0) {
    activeRenderers.pop()?.destroy();
  }
  while (activeScenes.length > 0) {
    activeScenes.pop()?.destroy();
  }
  while (activeAssets.length > 0) {
    const asset = activeAssets.pop();
    if (asset !== undefined) {
      destroyRendererAssets(asset);
    }
  }
  while (activeHarnesses.length > 0) {
    activeHarnesses.pop()?.dispose();
  }
  while (activeBackends.length > 0) {
    activeBackends.pop()?.dispose?.();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Phase 11 E2E: Multiline Note & Inline Note Elements (71 Cases)', () => {
  // =========================================================================
  // TIER 1: Feature Coverage (24 tests)
  // =========================================================================
  describe('Tier 1 — Feature Coverage', () => {
    describe('Feature A: Compact Note (anno_note)', () => {
      it('T1-P11-N01: catalog descriptor and placement produce 2x2 upright card with 0 pins and empty default text', async () => {
        const inAnnoCatalog = ANNOTATION_CATALOG.find((d) => d.typeId === 'anno_note');
        const inAllCatalog = getAllCatalogDescriptors().find((d) => d.typeId === 'anno_note');
        expect(inAnnoCatalog).toBeDefined();
        expect(inAllCatalog).toEqual(inAnnoCatalog);
        expect(inAnnoCatalog).toMatchObject({
          typeId: 'anno_note',
          reqId: 'REQ-EDIT-010',
          name: 'Note',
          category: 'Annotations',
          gridWidth: 2,
          gridHeight: 2,
          inputs: [],
          outputs: [],
          hasInnerActuator: false,
          isAnnotation: true,
          defaultLabel: 'Note',
          defaultParams: { text: '' },
        });
        expect(isAnnotationTypeId('anno_note')).toBe(true);
        expect(isNoteAnnotationTypeId('anno_note')).toBe(true);
        expect(isResizableAnnotationTypeId('anno_note')).toBe(false);

        const h = await makeHarness();
        const placed = h.workspace.placeComponent('anno_note', pt(4, 6), {
          rotation: 90,
        });
        expect(placed).not.toBeNull();
        if (!placed) return;
        expect(placed.typeId).toBe('anno_note');
        expect(placed.x).toBe(4);
        expect(placed.y).toBe(6);
        expect(placed.rotation).toBe(0);
        expect(placed.label).toBe('Note');
        expect(placed.params).toEqual({ text: '' });
        expect(getComponentPinWorldPositions(placed)).toEqual([]);
        expect(getComponentWorldBounds(placed)).toEqual({
          minX: 4 * UNIT_PX,
          minY: 6 * UNIT_PX,
          maxX: 6 * UNIT_PX,
          maxY: 8 * UNIT_PX,
        });
        expect(UNIT_PX).toBe(24);
      });

      it('T1-P11-N02: SchematicScene renders empty vs populated card indicator in componentLayer and caption in labelLayer', () => {
        const { scene } = createSceneHarness();
        const emptyNote: PlacedComponent = {
          id: asComponentId(1),
          typeId: 'anno_note',
          x: asGridX(4),
          y: asGridY(6),
          rotation: 0,
          label: 'Design Note',
          params: { text: '' },
        };
        scene.syncState(makeSceneInput([emptyNote]));
        expect(scene.componentLayer.children).toHaveLength(1);
        expect(scene.annotationBackLayer.children).toHaveLength(0);
        expect(scene.labelLayer.children).toHaveLength(1);

        const emptyGraphics = findGraphicsInstances(scene.componentLayer);
        expect(emptyGraphics.some((g) => g.tint === RENDERER_COLORS.annoNoteLineEmpty)).toBe(true);
        expect(emptyGraphics.some((g) => g.tint === RENDERER_COLORS.annoNoteLinePopulated)).toBe(
          false,
        );
        expect(collectDisplayTexts(scene.componentLayer)).toContain('NOTE');
        expect(collectDisplayTexts(scene.labelLayer)).toEqual(['Design Note']);
        const captionNodes = findTextInstances(scene.labelLayer);
        expect(captionNodes).toHaveLength(1);
        expect(captionNodes[0]?.y).toBeGreaterThan(getComponentWorldBounds(emptyNote).maxY);

        const populatedNote: PlacedComponent = {
          ...emptyNote,
          params: { text: 'Line 1\nLine 2' },
        };
        scene.syncState(makeSceneInput([populatedNote]));
        const popGraphics = findGraphicsInstances(scene.componentLayer);
        expect(popGraphics.some((g) => g.tint === RENDERER_COLORS.annoNoteLinePopulated)).toBe(
          true,
        );
        expect(popGraphics.some((g) => g.tint === RENDERER_COLORS.annoNoteLineEmpty)).toBe(false);
      });

      it('T1-P11-N03: hitTestCanvasPoint evaluates anno_note at Priority 3 above overlapping wires', async () => {
        const h = await makeHarness();
        h.workspace.addWires([
          {
            id: asWireId('w_under_note'),
            x1: asGridX(2),
            y1: asGridY(5),
            x2: asGridX(8),
            y2: asGridY(5),
            bitWidth: 1,
          },
        ]);
        const note = h.workspace.placeComponent('anno_note', pt(4, 4), {
          label: 'Over Wire',
        });
        expect(note).not.toBeNull();
        if (!note) return;

        const hit = hitTestCanvasPoint(
          5 * UNIT_PX,
          5 * UNIT_PX,
          h.workspace.activeProject.schematic,
          1.0,
          h.workspace.customIcRegistry,
        );
        expect(hit?.kind).toBe('component');
        if (hit?.kind === 'component') {
          expect(hit.component.id).toBe(note.id);
        }
      });

      it('T1-P11-N04: double-clicking anno_note opens NoteEditorModal once and sets activeNoteComponentId', async () => {
        const h = await makeHarness();
        const note = h.workspace.placeComponent('anno_note', pt(4, 4), {
          label: 'Click Note',
          params: { text: 'Line A\nLine B' },
        });
        expect(note).not.toBeNull();
        if (!note) return;

        const openSpy = vi.fn();
        const { renderer, dispatchCanvasEvent } = await createInteractiveCanvasRenderer(
          h.workspace,
          {
            onOpenNoteEditorSpy: openSpy,
          },
        );
        const centerScreen = worldToScreen(5 * UNIT_PX, 5 * UNIT_PX, renderer.getCamera());

        dispatchCanvasEvent('pointerdown', {
          pointerId: 1,
          button: 0,
          clientX: centerScreen.x,
          clientY: centerScreen.y,
          detail: 1,
        });
        dispatchCanvasEvent('pointerup', {
          pointerId: 1,
          button: 0,
          clientX: centerScreen.x + 2,
          clientY: centerScreen.y + 1,
          detail: 1,
        });
        dispatchCanvasEvent('pointerdown', {
          pointerId: 1,
          button: 0,
          clientX: centerScreen.x + 2,
          clientY: centerScreen.y + 1,
          detail: 2,
        });
        dispatchCanvasEvent('pointerup', {
          pointerId: 1,
          button: 0,
          clientX: centerScreen.x + 2,
          clientY: centerScreen.y + 1,
          detail: 2,
        });
        dispatchCanvasEvent('dblclick', {
          button: 0,
          clientX: centerScreen.x + 2,
          clientY: centerScreen.y + 1,
          detail: 2,
        });

        expect(openSpy).toHaveBeenCalledTimes(1);
        expect(openSpy).toHaveBeenCalledWith(note.id);
        expect(h.workspace.activeModal).toBe('note-editor');
        expect(h.workspace.activeNoteComponentId).toBe(note.id);
      });

      it('T1-P11-N05: drag-moving anno_note preserves zero simulation impact (ARCH-003)', async () => {
        const hBase = await makeHarness();
        const swBase = hBase.workspace.placeComponent('io_switch', pt(2, 2), {
          params: { defaultState: 0 },
        });
        const invBase = hBase.workspace.placeComponent('gate_not', pt(8, 2));
        const ledBase = hBase.workspace.placeComponent('io_led', pt(14, 2));
        expect(swBase && invBase && ledBase).toBeTruthy();
        if (!swBase || !invBase || !ledBase) return;
        wirePinToPin(hBase, swBase, 'out', invBase, 'in');
        wirePinToPin(hBase, invBase, 'out', ledBase, 'in');
        const compiledBase = compileSchematic(hBase.workspace.activeProject.schematic, {
          netlistGeneration: 1,
        });
        expect(compiledBase.ok).toBe(true);
        if (!compiledBase.ok) return;

        const hNote = await makeHarness();
        const swNote = hNote.workspace.placeComponent('io_switch', pt(2, 2), {
          params: { defaultState: 0 },
        });
        const invNote = hNote.workspace.placeComponent('gate_not', pt(8, 2));
        const ledNote = hNote.workspace.placeComponent('io_led', pt(14, 2));
        const note = hNote.workspace.placeComponent('anno_note', pt(6, 6), {
          label: 'Checklist',
          params: { text: 'Verify inverter polarity' },
        });
        expect(swNote && invNote && ledNote && note).toBeTruthy();
        if (!swNote || !invNote || !ledNote || !note) return;
        wirePinToPin(hNote, swNote, 'out', invNote, 'in');
        wirePinToPin(hNote, invNote, 'out', ledNote, 'in');

        // Drag-move anno_note via interaction controller
        const ctrl = createCanvasInteractionController(makeInteractionCtx(hNote));
        const startScreen = worldToScreen(7 * UNIT_PX, 7 * UNIT_PX, {
          panX: 0,
          panY: 0,
          zoom: 1,
        });
        const endScreen = worldToScreen(11 * UNIT_PX, 9 * UNIT_PX, {
          panX: 0,
          panY: 0,
          zoom: 1,
        });
        ctrl.handlePointerDown({
          pointerId: 1,
          button: 0,
          screenX: startScreen.x,
          screenY: startScreen.y,
        });
        ctrl.handlePointerMove({
          pointerId: 1,
          button: 0,
          screenX: endScreen.x,
          screenY: endScreen.y,
        });
        const upEffects = ctrl.handlePointerUp({
          pointerId: 1,
          button: 0,
          screenX: endScreen.x,
          screenY: endScreen.y,
        });
        const moveEff = upEffects.find((e) => e.type === 'move-components-rubberband');
        expect(moveEff).toBeDefined();
        if (moveEff?.type === 'move-components-rubberband') {
          hNote.workspace.moveComponentsWithRubberBand(
            moveEff.componentIds,
            moveEff.dx,
            moveEff.dy,
          );
        }
        const movedNote = hNote.workspace.activeProject.schematic.components.find(
          (c) => c.id === note.id,
        );
        expect(movedNote?.x).toBe(10);
        expect(movedNote?.y).toBe(8);

        const compiledNote = compileSchematic(hNote.workspace.activeProject.schematic, {
          netlistGeneration: 1,
        });
        expect(compiledNote.ok).toBe(true);
        if (!compiledNote.ok) return;
        expect(compiledNote.netlist.nodeCount).toBe(compiledBase.netlist.nodeCount);
        expect(compiledNote.netlist.components).toHaveLength(
          compiledBase.netlist.components.length,
        );
        expect(
          compiledNote.netlist.components.some((c) => (c.typeId as string) === 'anno_note'),
        ).toBe(false);

        await runWorkerTicksAndPoll(hBase, 2);
        await runWorkerTicksAndPoll(hNote, 2);
        expect(readLedLevel(hNote.workspace, ledNote.id)).toBe(
          readLedLevel(hBase.workspace, ledBase.id),
        );
        expect(readLedLevel(hNote.workspace, ledNote.id)).toBe(1);

        hBase.workspace.toggleSwitch(swBase.id);
        hNote.workspace.toggleSwitch(swNote.id);
        await runWorkerTicksAndPoll(hBase, 2);
        await runWorkerTicksAndPoll(hNote, 2);
        expect(readLedLevel(hNote.workspace, ledNote.id)).toBe(
          readLedLevel(hBase.workspace, ledBase.id),
        );
        expect(readLedLevel(hNote.workspace, ledNote.id)).toBe(0);
      });

      it('T1-P11-N06: selecting anno_note exposes plain-text Inspector preview, modal button, and hides Rotation & Pins', async () => {
        const h = await makeHarness();
        const note = h.workspace.placeComponent('anno_note', pt(3, 3), {
          label: 'Timing',
          params: { text: 'Alpha\nBeta' },
        });
        expect(note).not.toBeNull();
        if (!note) return;

        expect(h.workspace.inspectorMode).toBe('single');
        expect(h.workspace.selectedComponents[0]?.params.text).toBe('Alpha\nBeta');
        expect(propertyInspectorSvelteRaw).toContain("selectedComp.typeId === 'anno_note'");
        expect(propertyInspectorSvelteRaw).toContain('note-preview-text');
        expect(propertyInspectorSvelteRaw).toContain('Edit Note Text...');
        expect(propertyInspectorSvelteRaw).toContain('Duplicate (&#8984;D)');
        expect(propertyInspectorSvelteRaw).toContain('Delete (&#9003;)');
        expect(propertyInspectorSvelteRaw).toContain('{#if !isSelectedAnnotation}');
        expect(propertyInspectorSvelteRaw).toContain('Rotation (R)');
        expect(propertyInspectorSvelteRaw).toContain('LIVE PINS &amp; NETS');
      });
    });

    describe('Feature B: Inline Note (anno_inline_note)', () => {
      it('T1-P11-I01: placement defaults to 10x6 dashed sm empty Inline Note with 0 rotation and 0 pins', async () => {
        const desc = ANNOTATION_CATALOG.find((d) => d.typeId === 'anno_inline_note');
        expect(desc).toMatchObject({
          typeId: 'anno_inline_note',
          reqId: 'REQ-EDIT-010',
          name: 'Inline Note',
          category: 'Annotations',
          gridWidth: 10,
          gridHeight: 6,
          inputs: [],
          outputs: [],
          isAnnotation: true,
          defaultLabel: 'Inline Note',
          defaultParams: {
            width: 10,
            height: 6,
            lineStyle: 'dashed',
            fontSize: 'sm',
            text: '',
          },
        });
        expect(isAnnotationTypeId('anno_inline_note')).toBe(true);
        expect(isNoteAnnotationTypeId('anno_inline_note')).toBe(true);
        expect(isResizableAnnotationTypeId('anno_inline_note')).toBe(true);

        const h = await makeHarness();
        const placed = h.workspace.placeComponent('anno_inline_note', pt(2, 2), { rotation: 180 });
        expect(placed).not.toBeNull();
        if (!placed) return;
        expect(placed.label).toBe('Inline Note');
        expect(placed.rotation).toBe(0);
        expect(placed.params).toEqual({
          width: 10,
          height: 6,
          lineStyle: 'dashed',
          fontSize: 'sm',
          text: '',
        });
        expect(getComponentPinWorldPositions(placed)).toEqual([]);
        expect(getComponentWorldBounds(placed)).toEqual({
          minX: 2 * UNIT_PX,
          minY: 2 * UNIT_PX,
          maxX: 12 * UNIT_PX,
          maxY: 8 * UNIT_PX,
        });
      });

      it('T1-P11-I02: renders frame, header, divider, 14px mono body text, and clip mask inside annotationBackLayer', () => {
        const { stage, scene } = createSceneHarness();
        const inlineNote: PlacedComponent = {
          id: asComponentId(10),
          typeId: 'anno_inline_note',
          x: asGridX(2),
          y: asGridY(2),
          rotation: 0,
          label: 'Header',
          params: {
            width: 10,
            height: 6,
            lineStyle: 'solid',
            fontSize: 'md',
            text: 'Row 1\nRow 2\nRow 3',
          },
        };
        scene.syncState(makeSceneInput([inlineNote]));
        const layers = getWorldLayers(stage);
        expect(layers.annotationBackLayer).toBe(scene.annotationBackLayer);
        expect(scene.worldContainer.children[0]).toBe(scene.annotationBackLayer);
        expect(scene.worldContainer.children[1]).toBe(scene.wireLayer);
        expect(scene.worldContainer.children[3]).toBe(scene.componentLayer);

        expect(scene.annotationBackLayer.children).toHaveLength(1);
        expect(scene.componentLayer.children).toHaveLength(0);

        const backTexts = findTextInstances(scene.annotationBackLayer);
        const headerText = backTexts.find((t) => t.text === 'Header');
        const bodyText = backTexts.find((t) => t.text === 'Row 1\nRow 2\nRow 3');
        expect(headerText).toBeDefined();
        expect(bodyText).toBeDefined();
        if (!headerText || !bodyText) return;
        expect(headerText.style.fontSize).toBe(RENDERER_TYPOGRAPHY.annoBoxHeaderSizePx);
        expect(bodyText.style.fontSize).toBe(RENDERER_TYPOGRAPHY.annoLabelSizes.md);
        expect(bodyText.style.wordWrap).toBe(true);
        expect(bodyText.style.breakWords).toBe(true);
        expect(bodyText.mask).not.toBeNull();
        expect(bodyText.mask).toBeInstanceOf(Graphics);
      });

      it('T1-P11-I03: 4-corner resize handles adjust width/height/origin atomically and support Undo/Redo', async () => {
        const h = await makeHarness();
        const inlineNote = h.workspace.placeComponent('anno_inline_note', pt(4, 4), {
          label: 'Resizable',
          params: {
            width: 10,
            height: 6,
            lineStyle: 'dashed',
            fontSize: 'sm',
            text: 'Body',
          },
        });
        expect(inlineNote).not.toBeNull();
        if (!inlineNote) return;

        const handles = getAnnotationResizeHandles(inlineNote);
        expect(handles.map((handle) => handle.corner)).toEqual(['nw', 'ne', 'sw', 'se']);

        const ctrl = createCanvasInteractionController(makeInteractionCtx(h));
        const applyEffects = (effects: ReturnType<typeof ctrl.handlePointerUp>) => {
          for (const eff of effects) {
            if (eff.type === 'resize-annotation-box') {
              h.workspace.updateComponentProps(eff.componentId, {
                x: eff.x,
                y: eff.y,
                params: { width: eff.width, height: eff.height },
              });
            }
          }
          ctrl.updateContext(makeInteractionCtx(h));
        };

        // Drag SE handle (+3u, +2u) -> width: 13, height: 8
        const seHandle = handles.find((handle) => handle.corner === 'se');
        expect(seHandle).toBeDefined();
        if (!seHandle) return;
        ctrl.handlePointerDown({
          pointerId: 1,
          button: 0,
          screenX: seHandle.x,
          screenY: seHandle.y,
        });
        ctrl.handlePointerMove({
          pointerId: 1,
          button: 0,
          screenX: seHandle.x + 3 * UNIT_PX,
          screenY: seHandle.y + 2 * UNIT_PX,
        });
        applyEffects(
          ctrl.handlePointerUp({
            pointerId: 1,
            button: 0,
            screenX: seHandle.x + 3 * UNIT_PX,
            screenY: seHandle.y + 2 * UNIT_PX,
          }),
        );
        const afterSe = h.workspace.activeProject.schematic.components.find(
          (c) => c.id === inlineNote.id,
        );
        expect(afterSe?.x).toBe(4);
        expect(afterSe?.y).toBe(4);
        expect(afterSe?.params.width).toBe(13);
        expect(afterSe?.params.height).toBe(8);

        // Drag NW handle (-1u, -1u) -> x: 3, y: 3, width: 14, height: 9
        if (!afterSe) return;
        const nwHandle = getAnnotationResizeHandles(afterSe).find(
          (handle) => handle.corner === 'nw',
        );
        expect(nwHandle).toBeDefined();
        if (!nwHandle) return;
        ctrl.handlePointerDown({
          pointerId: 2,
          button: 0,
          screenX: nwHandle.x,
          screenY: nwHandle.y,
        });
        ctrl.handlePointerMove({
          pointerId: 2,
          button: 0,
          screenX: nwHandle.x - UNIT_PX,
          screenY: nwHandle.y - UNIT_PX,
        });
        applyEffects(
          ctrl.handlePointerUp({
            pointerId: 2,
            button: 0,
            screenX: nwHandle.x - UNIT_PX,
            screenY: nwHandle.y - UNIT_PX,
          }),
        );
        const afterNw = h.workspace.activeProject.schematic.components.find(
          (c) => c.id === inlineNote.id,
        );
        expect(afterNw?.x).toBe(3);
        expect(afterNw?.y).toBe(3);
        expect(afterNw?.params.width).toBe(14);
        expect(afterNw?.params.height).toBe(9);

        // Atomic undo steps
        expect(h.workspace.undo()).toBe(true);
        const undo1 = h.workspace.activeProject.schematic.components.find(
          (c) => c.id === inlineNote.id,
        );
        expect(undo1?.x).toBe(4);
        expect(undo1?.y).toBe(4);
        expect(undo1?.params.width).toBe(13);
        expect(undo1?.params.height).toBe(8);

        expect(h.workspace.undo()).toBe(true);
        const undo2 = h.workspace.activeProject.schematic.components.find(
          (c) => c.id === inlineNote.id,
        );
        expect(undo2?.params.width).toBe(10);
        expect(undo2?.params.height).toBe(6);

        expect(h.workspace.redo()).toBe(true);
        expect(
          h.workspace.activeProject.schematic.components.find((c) => c.id === inlineNote.id)?.params
            .width,
        ).toBe(13);
      });

      it('T1-P11-I04: hollow-interior hit-testing & marquee select enclosed gates without selecting inline note', async () => {
        const h = await makeHarness();
        const inlineNote = h.workspace.placeComponent('anno_inline_note', pt(2, 2), {
          label: 'Stage',
          params: {
            width: 12,
            height: 8,
            lineStyle: 'dashed',
            fontSize: 'sm',
            text: 'Top line',
          },
        });
        const gate = h.workspace.placeComponent('gate_and', pt(8, 6), {
          label: 'G1',
        });
        expect(inlineNote && gate).toBeTruthy();
        if (!inlineNote || !gate) return;

        // Clicking gate center hits gate
        const gateHit = hitTestCanvasPoint(
          9.5 * UNIT_PX,
          7 * UNIT_PX,
          h.workspace.activeProject.schematic,
          1.0,
        );
        expect(gateHit?.kind).toBe('component');
        if (gateHit?.kind === 'component') {
          expect(gateHit.component.id).toBe(gate.id);
        }

        // Marquee strictly inside unoccupied lower-right interior selects only gate
        const innerMarquee = marqueeSelect(
          {
            minX: 7 * UNIT_PX,
            minY: 5.5 * UNIT_PX,
            maxX: 12 * UNIT_PX,
            maxY: 9 * UNIT_PX,
          },
          h.workspace.activeProject.schematic,
        );
        expect(innerMarquee.componentIds).toEqual([gate.id]);

        // Clicking border, header, or body hit rect hits anno_inline_note
        const borderHit = hitTestCanvasPoint(
          14 * UNIT_PX,
          6 * UNIT_PX,
          h.workspace.activeProject.schematic,
          1.0,
        );
        expect(borderHit?.kind === 'component' && borderHit.component.id === inlineNote.id).toBe(
          true,
        );

        const headerRect = getAnnotationBoxHeaderRect(inlineNote);
        expect(headerRect).not.toBeNull();
        if (headerRect) {
          const headerHit = hitTestCanvasPoint(
            (headerRect.minX + headerRect.maxX) / 2,
            (headerRect.minY + headerRect.maxY) / 2,
            h.workspace.activeProject.schematic,
            1.0,
          );
          expect(headerHit?.kind === 'component' && headerHit.component.id === inlineNote.id).toBe(
            true,
          );
        }

        const bodyRect = getInlineNoteBodyHitRect(inlineNote);
        expect(bodyRect).not.toBeNull();
        if (bodyRect) {
          const bodyHit = hitTestCanvasPoint(
            (bodyRect.minX + bodyRect.maxX) / 2,
            (bodyRect.minY + bodyRect.maxY) / 2,
            h.workspace.activeProject.schematic,
            1.0,
          );
          expect(bodyHit?.kind === 'component' && bodyHit.component.id === inlineNote.id).toBe(
            true,
          );
        }

        // Marquee crossing right border selects inlineNote
        const borderMarquee = marqueeSelect(
          {
            minX: 13.5 * UNIT_PX,
            minY: 5 * UNIT_PX,
            maxX: 15 * UNIT_PX,
            maxY: 7 * UNIT_PX,
          },
          h.workspace.activeProject.schematic,
        );
        expect(borderMarquee.componentIds).toEqual([inlineNote.id]);
      });

      it('T1-P11-I05: double-clicking header, border, or body text opens Modal E; hollow interior does not', async () => {
        const h = await makeHarness();
        const inlineNote = h.workspace.placeComponent('anno_inline_note', pt(2, 2), {
          label: 'Header Title',
          params: {
            width: 12,
            height: 8,
            lineStyle: 'solid',
            fontSize: 'sm',
            text: 'Line one',
          },
        });
        expect(inlineNote).not.toBeNull();
        if (!inlineNote) return;

        const openSpy = vi.fn();
        const { renderer, dispatchCanvasEvent } = await createInteractiveCanvasRenderer(
          h.workspace,
          {
            onOpenNoteEditorSpy: openSpy,
          },
        );

        const triggerDblClickAtWorld = (wx: number, wy: number) => {
          const s = worldToScreen(wx, wy, renderer.getCamera());
          dispatchCanvasEvent('pointerdown', {
            pointerId: 1,
            button: 0,
            clientX: s.x,
            clientY: s.y,
            detail: 1,
          });
          dispatchCanvasEvent('pointerup', {
            pointerId: 1,
            button: 0,
            clientX: s.x,
            clientY: s.y,
            detail: 1,
          });
          dispatchCanvasEvent('pointerdown', {
            pointerId: 1,
            button: 0,
            clientX: s.x,
            clientY: s.y,
            detail: 2,
          });
          dispatchCanvasEvent('pointerup', {
            pointerId: 1,
            button: 0,
            clientX: s.x,
            clientY: s.y,
            detail: 2,
          });
          dispatchCanvasEvent('dblclick', {
            button: 0,
            clientX: s.x,
            clientY: s.y,
            detail: 2,
          });
        };

        const headerRect = getAnnotationBoxHeaderRect(inlineNote);
        const bodyRect = getInlineNoteBodyHitRect(inlineNote);
        expect(headerRect && bodyRect).toBeTruthy();
        if (!headerRect || !bodyRect) return;

        // (a) Header
        triggerDblClickAtWorld(
          (headerRect.minX + headerRect.maxX) / 2,
          (headerRect.minY + headerRect.maxY) / 2,
        );
        expect(openSpy).toHaveBeenCalledTimes(1);
        expect(h.workspace.activeModal).toBe('note-editor');
        h.workspace.closeModal();

        // (b) Border edge
        triggerDblClickAtWorld(14 * UNIT_PX, 6 * UNIT_PX);
        expect(openSpy).toHaveBeenCalledTimes(2);
        expect(h.workspace.activeModal).toBe('note-editor');
        h.workspace.closeModal();

        // (c) Body text rect
        triggerDblClickAtWorld(
          (bodyRect.minX + bodyRect.maxX) / 2,
          (bodyRect.minY + bodyRect.maxY) / 2,
        );
        expect(openSpy).toHaveBeenCalledTimes(3);
        expect(h.workspace.activeModal).toBe('note-editor');
        h.workspace.closeModal();

        // (d) Unoccupied lower-right hollow interior -> does NOT open modal
        triggerDblClickAtWorld(10 * UNIT_PX, 8.5 * UNIT_PX);
        expect(openSpy).toHaveBeenCalledTimes(3);
        expect(h.workspace.activeModal).toBe('none');
      });

      it('T1-P11-I06: Inspector properties update width, height, lineStyle, and fontSize cleanly in SchematicScene', async () => {
        const h = await makeHarness();
        const inlineNote = h.workspace.placeComponent('anno_inline_note', pt(2, 2), {
          label: 'Props',
          params: {
            width: 10,
            height: 6,
            lineStyle: 'dashed',
            fontSize: 'sm',
            text: 'Configured body',
          },
        });
        expect(inlineNote).not.toBeNull();
        if (!inlineNote) return;

        h.workspace.updateComponentProps(inlineNote.id, {
          params: { width: 14, height: 8, lineStyle: 'solid', fontSize: 'lg' },
        });
        const updated = h.workspace.activeProject.schematic.components.find(
          (c) => c.id === inlineNote.id,
        );
        expect(updated).toBeDefined();
        if (!updated) return;
        expect(getComponentWorldBounds(updated)).toEqual({
          minX: 2 * UNIT_PX,
          minY: 2 * UNIT_PX,
          maxX: 16 * UNIT_PX,
          maxY: 10 * UNIT_PX,
        });

        const { scene } = createSceneHarness();
        scene.syncState(makeSceneInput([updated]));
        const bodyText = findTextInstances(scene.annotationBackLayer).find(
          (t) => t.text === 'Configured body',
        );
        expect(bodyText?.style.fontSize).toBe(18);

        expect(propertyInspectorSvelteRaw).toContain("selectedComp.typeId === 'anno_inline_note'");
        expect(propertyInspectorSvelteRaw).toContain('Header Label');
        expect(propertyInspectorSvelteRaw).toContain('Width (u)');
        expect(propertyInspectorSvelteRaw).toContain('Height (u)');
        expect(propertyInspectorSvelteRaw).toContain('Line Style');
        expect(propertyInspectorSvelteRaw).toContain('Text Size');
        expect(propertyInspectorSvelteRaw).toContain('Edit Note Text...');
        expect(propertyInspectorSvelteRaw).toContain('{#if !isSelectedAnnotation}');
      });
    });

    describe('Feature C: NoteEditorModal, Inspector & Palette Integration', () => {
      it('T1-P11-M01: Palette Annotations category exposes 4 items, search matches notes and REQ-EDIT-010, and order is after Subcircuit Ports', () => {
        expect(ANNOTATION_CATALOG).toHaveLength(4);
        expect(getAllCatalogDescriptors()).toHaveLength(54);
        expect(searchCatalog('Annotations').map((d) => d.typeId)).toEqual([
          'anno_box',
          'anno_label',
          'anno_note',
          'anno_inline_note',
        ]);
        expect(searchCatalog('note').map((d) => d.typeId)).toEqual([
          'anno_note',
          'anno_inline_note',
        ]);
        expect(searchCatalog('REQ-EDIT-009').map((d) => d.typeId)).toEqual([
          'anno_box',
          'anno_label',
        ]);
        expect(searchCatalog('REQ-EDIT-010').map((d) => d.typeId)).toEqual([
          'anno_note',
          'anno_inline_note',
        ]);
        const subIdx = PALETTE_CATEGORY_ORDER.indexOf('Subcircuit Ports');
        const annoIdx = PALETTE_CATEGORY_ORDER.indexOf('Annotations');
        expect(annoIdx).toBe(subIdx + 1);
        expect(partsPaletteSvelteRaw.indexOf("'Annotations'")).toBeGreaterThan(
          partsPaletteSvelteRaw.indexOf("'Subcircuit Ports'"),
        );
        expect(partsPaletteSvelteRaw).toContain("item.typeId === 'anno_note'");
        expect(partsPaletteSvelteRaw).toContain("item.typeId === 'anno_inline_note'");
      });

      it('T1-P11-M02: openNoteEditor sets Modal E state and NoteEditorModal.svelte exposes accessible dialog & plain textarea', async () => {
        const h = await makeHarness();
        const note = h.workspace.placeComponent('anno_note', pt(2, 2));
        expect(note).not.toBeNull();
        if (!note) return;

        h.workspace.openNoteEditor(note.id);
        expect(h.workspace.activeModal).toBe('note-editor');
        expect(h.workspace.activeNoteComponentId).toBe(note.id);

        expect(propertyInspectorSvelteRaw).toContain('workspace.openNoteEditor(selectedComp.id)');
        expect(appSvelteRaw).toContain("workspace.activeModal === 'note-editor'");
        expect(appSvelteRaw).toContain('<NoteEditorModal {workspace} />');
        expect(NoteEditorModalRaw).toContain('role="dialog"');
        expect(NoteEditorModalRaw).toContain('aria-modal="true"');
        expect(NoteEditorModalRaw).toContain('id="note-header-title"');
        expect(NoteEditorModalRaw).toContain('<textarea');
        expect(NoteEditorModalRaw).toContain('maxlength={MAX_NOTE_TEXT_LENGTH}');
      });

      it('T1-P11-M03: NoteEditorModal wires setupModalFocus to textarea and traps Tab/Shift+Tab', () => {
        expect(NoteEditorModalRaw).toContain(
          "import { setupModalFocus, trapModalTabKey } from './modalFocus';",
        );
        expect(NoteEditorModalRaw).toContain('setupModalFocus(');
        expect(NoteEditorModalRaw).toContain('() => dialogEl');
        expect(NoteEditorModalRaw).toContain('() => textareaEl');
        expect(NoteEditorModalRaw).toContain('trapModalTabKey(dialogEl, event);');
        expect(modalFocusRaw).toContain('prevFocused?.isConnected');
      });

      it('T1-P11-M04: Enter inserts newline in textarea and Save commits single UpdateComponentPropsCommand', async () => {
        // Title input prevents Enter submit; textarea has no Enter submit blocker so Enter inserts \n
        expect(NoteEditorModalRaw).toContain('onkeydown={handleTitleKeydown}');
        const textareaOpenTag = NoteEditorModalRaw.match(/<textarea\b[^>]*>/)?.[0] ?? '';
        expect(textareaOpenTag).toContain('<textarea');
        expect(textareaOpenTag).not.toContain('onkeydown=');
        expect(NoteEditorModalRaw).toContain('onclick={handleSave}');

        const h = await makeHarness();
        const note = h.workspace.placeComponent('anno_note', pt(4, 4), {
          label: 'Initial',
          params: { text: '' },
        });
        expect(note).not.toBeNull();
        if (!note) return;
        await h.workspace.saveActiveProject();
        expect(h.workspace.isDirty).toBe(false);

        h.workspace.openNoteEditor(note.id);
        h.workspace.updateComponentProps(note.id, {
          label: 'Updated Title',
          params: { text: 'Line 1\nLine 2\nLine 3' },
        });
        h.workspace.closeModal();

        expect(h.workspace.activeModal).toBe('none');
        expect(h.workspace.activeNoteComponentId).toBeNull();
        expect(h.workspace.isDirty).toBe(true);
        expect(h.workspace.canUndo).toBe(true);
        const updated = h.workspace.activeProject.schematic.components.find(
          (c) => c.id === note.id,
        );
        expect(updated?.label).toBe('Updated Title');
        expect(updated?.params.text).toBe('Line 1\nLine 2\nLine 3');
      });

      it('T1-P11-M05: Ctrl+Enter / Cmd+Enter saves normalized note text & closes modal with one Undo entry', async () => {
        expect(NoteEditorModalRaw).toContain(
          "if ((event.ctrlKey || event.metaKey) && event.key === 'Enter')",
        );
        expect(NoteEditorModalRaw).toMatch(/if\s*\(\s*!isPeekMode\s*\)\s*\{\s*handleSave\(\)/);

        const h = await makeHarness();
        const inlineNote = h.workspace.placeComponent('anno_inline_note', pt(2, 2));
        expect(inlineNote).not.toBeNull();
        if (!inlineNote) return;

        // Baseline: 1 undo entry (placeComponent)
        expect(h.workspace.undo()).toBe(true);
        expect(h.workspace.redo()).toBe(true);
        const restored = h.workspace.activeProject.schematic.components[0];
        expect(restored).toBeDefined();
        if (!restored) return;

        h.workspace.openNoteEditor(restored.id);
        h.workspace.updateComponentProps(restored.id, {
          label: 'Shortcut Header',
          params: { text: 'A\r\nB' },
        });
        h.workspace.closeModal();
        expect(h.workspace.activeModal).toBe('none');
        const saved = h.workspace.activeProject.schematic.components.find(
          (c) => c.id === restored.id,
        );
        expect(saved?.params.text).toBe('A\nB');
        expect(h.workspace.undo()).toBe(true);
        const reverted = h.workspace.activeProject.schematic.components.find(
          (c) => c.id === restored.id,
        );
        expect(reverted?.label).toBe('Inline Note');
        expect(reverted?.params.text).toBe('');
      });

      it('T1-P11-M06: preserves verbatim plain-text Markdown/HTML tokens with zero rich-text formatting UI', async () => {
        const rawLiteral = '# Heading\n**bold** <b>html</b>';
        const h = await makeHarness();
        const inlineNote = h.workspace.placeComponent('anno_inline_note', pt(1, 1), {
          label: 'Literal',
          params: { text: rawLiteral },
        });
        expect(inlineNote).not.toBeNull();
        if (!inlineNote) return;
        expect(inlineNote.params.text).toBe(rawLiteral);

        const { scene } = createSceneHarness();
        scene.syncState(makeSceneInput([inlineNote]));
        expect(collectDisplayTexts(scene.annotationBackLayer)).toContain(rawLiteral);

        for (const forbidden of [
          'contenteditable',
          'execCommand',
          'innerHTML',
          'marked',
          'markdown',
          'rich-text',
          'toolbar',
        ]) {
          expect(NoteEditorModalRaw.toLowerCase()).not.toContain(forbidden.toLowerCase());
        }
      });
    });

    describe('Feature D: ALU Sampler (SAMPLE-07, simple-8-bit-alu.json)', () => {
      it('T1-P11-S01: SAMPLE-07 loads cleanly with consolidated anno_inline_note id:4 and zero legacy labels 15..22', async () => {
        const h = await makeHarness();
        await loadSampleViaPicker(h, 'simple-8-bit-alu');

        expect(h.workspace.isDirty).toBe(false);
        expect(h.workspace.lastSavedAt).toBeNull();
        expect(h.workspace.activeProject.customIcs).toEqual([]);
        expect(h.workspace.compileDiagnostics).toEqual([]);

        const comps = h.workspace.activeProject.schematic.components;
        expect(comps.filter((c) => c.typeId === 'anno_box')).toHaveLength(3);
        const labels = comps.filter((c) => c.typeId === 'anno_label');
        expect(labels).toHaveLength(1);
        expect(labels[0]?.id).toBe(14);
        const inlineNotes = comps.filter((c) => c.typeId === 'anno_inline_note');
        expect(inlineNotes).toHaveLength(1);
        expect(inlineNotes[0]).toMatchObject({
          id: 4,
          typeId: 'anno_inline_note',
          x: 42,
          y: 5,
          rotation: 0,
          label: 'Opcode Reference (op[2:0])',
          params: {
            width: 18,
            height: 10,
            lineStyle: 'solid',
            fontSize: 'sm',
            text: [
              '000 ADD : A + B',
              '001 SUB : A - B',
              '010 ROL : Rotate A Left',
              '011 ROR : Rotate A Right',
              '100 AND : A & B',
              '101 OR  : A | B',
              '110 XOR : A ^ B',
              "111 NEG : -A (2's comp)",
            ].join('\n'),
          },
        });
        for (let legacyId = 15; legacyId <= 22; legacyId++) {
          expect(comps.some((c) => c.id === legacyId)).toBe(false);
        }
      });

      it('T1-P11-S02: SAMPLE-07 wires are orthogonal with zero crossings/overlaps, 4u LED pitch, and unconnected out3..out7', async () => {
        const h = await makeHarness();
        await loadSampleViaPicker(h, 'simple-8-bit-alu');
        assertZeroPinCrossingsAndOverlaps(h);

        const schematic = h.workspace.activeProject.schematic;
        const outputBox = findComponentByLabel(schematic, 'Output & Status Flags', 'anno_box');
        expect(outputBox).toMatchObject({
          id: 3,
          x: 30,
          y: 5,
          params: { width: 10, height: 30 },
        });
        const statusLabels = ['ZERO', 'CARRY', 'NEG', 'OVF'] as const;
        expect(
          statusLabels.map((lbl) => {
            const led = findComponentByLabel(schematic, lbl, 'io_led');
            return { x: led.x, y: led.y };
          }),
        ).toEqual([
          { x: 32, y: 19 },
          { x: 32, y: 23 },
          { x: 32, y: 27 },
          { x: 32, y: 31 },
        ]);

        const opcode = findComponentByLabel(schematic, 'Opcode [2:0]', 'io_input_8');
        const alu = findComponentByLabel(schematic, 'ALU', 'arith_alu_8');
        const opcodePins = h.workspace.lastValidComponentNodes.get(opcode.id);
        const aluPins = h.workspace.lastValidComponentNodes.get(alu.id);
        const opNodes = new Set([aluPins?.op0, aluPins?.op1, aluPins?.op2]);
        for (let b = 3; b < 8; b++) {
          expect(opcodePins?.[`out${b}`]).toBeDefined();
          expect(opNodes.has(opcodePins?.[`out${b}`])).toBe(false);
        }
      });

      it('T1-P11-S03: SAMPLE-07 default load vector (A=5, B=3, OP=0) computes Result=8 with all flags 0', async () => {
        const h = await makeHarness();
        await loadSampleViaPicker(h, 'simple-8-bit-alu');

        const resultScope = findComponentByLabel(
          h.workspace.activeProject.schematic,
          'Result',
          'io_scope_8',
        );
        const ledZero = findComponentByLabel(h.workspace.activeProject.schematic, 'ZERO', 'io_led');
        const ledCarry = findComponentByLabel(
          h.workspace.activeProject.schematic,
          'CARRY',
          'io_led',
        );
        const ledNeg = findComponentByLabel(h.workspace.activeProject.schematic, 'NEG', 'io_led');
        const ledOvf = findComponentByLabel(h.workspace.activeProject.schematic, 'OVF', 'io_led');

        await runWorkerTicksAndPoll(h, 1);
        expect(readScopeByte(h.workspace, resultScope.id)).toBe(8);
        expect(readLedLevel(h.workspace, ledZero.id)).toBe(0);
        expect(readLedLevel(h.workspace, ledCarry.id)).toBe(0);
        expect(readLedLevel(h.workspace, ledNeg.id)).toBe(0);
        expect(readLedLevel(h.workspace, ledOvf.id)).toBe(0);
      });

      it('T1-P11-S04: SAMPLE-07 exhaustive 8-opcode & flag truth table matches COMP-033', async () => {
        const h = await makeHarness();
        await loadSampleViaPicker(h, 'simple-8-bit-alu');
        const schematic = h.workspace.activeProject.schematic;
        const opA = findComponentByLabel(schematic, 'Operand A', 'io_input_8');
        const opB = findComponentByLabel(schematic, 'Operand B', 'io_input_8');
        const opcode = findComponentByLabel(schematic, 'Opcode [2:0]', 'io_input_8');
        const resultScope = findComponentByLabel(schematic, 'Result', 'io_scope_8');
        const ledZero = findComponentByLabel(schematic, 'ZERO', 'io_led');
        const ledCarry = findComponentByLabel(schematic, 'CARRY', 'io_led');
        const ledNeg = findComponentByLabel(schematic, 'NEG', 'io_led');
        const ledOvf = findComponentByLabel(schematic, 'OVF', 'io_led');

        const vectors: ReadonlyArray<{
          readonly op: number;
          readonly a: number;
          readonly b: number;
          readonly result: number;
          readonly z: 0 | 1;
          readonly c: 0 | 1;
          readonly n: 0 | 1;
          readonly v: 0 | 1;
        }> = [
          { op: 0, a: 200, b: 100, result: 44, z: 0, c: 1, n: 0, v: 0 },
          { op: 0, a: 127, b: 1, result: 128, z: 0, c: 0, n: 1, v: 1 },
          { op: 1, a: 5, b: 5, result: 0, z: 1, c: 0, n: 0, v: 0 },
          { op: 1, a: 3, b: 5, result: 254, z: 0, c: 1, n: 1, v: 0 },
          { op: 2, a: 0x81, b: 0, result: 0x03, z: 0, c: 1, n: 0, v: 0 },
          { op: 3, a: 0x81, b: 0, result: 0xc0, z: 0, c: 1, n: 1, v: 0 },
          { op: 4, a: 0xaa, b: 0x55, result: 0x00, z: 1, c: 0, n: 0, v: 0 },
          { op: 5, a: 0xaa, b: 0x55, result: 0xff, z: 0, c: 0, n: 1, v: 0 },
          { op: 6, a: 0xaa, b: 0x55, result: 0xff, z: 0, c: 0, n: 1, v: 0 },
          { op: 7, a: 0x05, b: 0, result: 0xfb, z: 0, c: 1, n: 1, v: 0 },
          { op: 7, a: 0x80, b: 0, result: 0x80, z: 0, c: 1, n: 1, v: 1 },
        ];

        for (const vec of vectors) {
          h.workspace.pokeByteInput(opcode.id, vec.op);
          h.workspace.pokeByteInput(opA.id, vec.a);
          h.workspace.pokeByteInput(opB.id, vec.b);
          await runWorkerTicksAndPoll(h, 1);
          expect(readScopeByte(h.workspace, resultScope.id)).toBe(vec.result);
          expect(readLedLevel(h.workspace, ledZero.id)).toBe(vec.z);
          expect(readLedLevel(h.workspace, ledCarry.id)).toBe(vec.c);
          expect(readLedLevel(h.workspace, ledNeg.id)).toBe(vec.n);
          expect(readLedLevel(h.workspace, ledOvf.id)).toBe(vec.v);
        }
      });

      it('T1-P11-S05: SAMPLE-07 ignores upper opcode bits [7:3] and workspace.reset() restores A=5, B=3, OP=0', async () => {
        const h = await makeHarness();
        await loadSampleViaPicker(h, 'simple-8-bit-alu');
        const schematic = h.workspace.activeProject.schematic;
        const opA = findComponentByLabel(schematic, 'Operand A', 'io_input_8');
        const opB = findComponentByLabel(schematic, 'Operand B', 'io_input_8');
        const opcode = findComponentByLabel(schematic, 'Opcode [2:0]', 'io_input_8');
        const resultScope = findComponentByLabel(schematic, 'Result', 'io_scope_8');
        const ledZero = findComponentByLabel(schematic, 'ZERO', 'io_led');
        const ledCarry = findComponentByLabel(schematic, 'CARRY', 'io_led');
        const ledNeg = findComponentByLabel(schematic, 'NEG', 'io_led');
        const ledOvf = findComponentByLabel(schematic, 'OVF', 'io_led');

        h.workspace.pokeByteInput(opcode.id, 8); // binary 00001000 -> op[2:0] = 000 (ADD)
        h.workspace.pokeByteInput(opA.id, 5);
        h.workspace.pokeByteInput(opB.id, 3);
        await runWorkerTicksAndPoll(h, 1);
        expect(readScopeByte(h.workspace, resultScope.id)).toBe(8);

        h.workspace.pokeByteInput(opcode.id, 7);
        h.workspace.pokeByteInput(opA.id, 0x80);
        await runWorkerTicksAndPoll(h, 1);
        expect(readLedLevel(h.workspace, ledOvf.id)).toBe(1);

        await h.workspace.reset();
        await h.workspace.waitForWorkerSync();
        await runWorkerTicksAndPoll(h, 1);
        expect(readScopeByte(h.workspace, resultScope.id)).toBe(8);
        expect(readLedLevel(h.workspace, ledZero.id)).toBe(0);
        expect(readLedLevel(h.workspace, ledCarry.id)).toBe(0);
        expect(readLedLevel(h.workspace, ledNeg.id)).toBe(0);
        expect(readLedLevel(h.workspace, ledOvf.id)).toBe(0);
      });

      it('T1-P11-S06: WasmSimBackend vs MockSimBackend parity and interactive double-click on Opcode Reference id:4', async () => {
        const imported = importProjectBundle(SAMPLE_BUNDLE_RAW_BY_SLUG['simple-8-bit-alu'], {
          preserveId: false,
        });
        const compiled = compileSchematic(imported.schematic, {
          netlistGeneration: 1,
          customIcs: createCustomIcRegistry(imported.customIcs),
        });
        expect(compiled.ok).toBe(true);
        if (!compiled.ok) return;

        const opA = findComponentByLabel(imported.schematic, 'Operand A', 'io_input_8');
        const opB = findComponentByLabel(imported.schematic, 'Operand B', 'io_input_8');
        const opcode = findComponentByLabel(imported.schematic, 'Opcode [2:0]', 'io_input_8');
        const resultScope = findComponentByLabel(imported.schematic, 'Result', 'io_scope_8');

        const wasm = await createDefaultSimBackend();
        const mock = new MockSimBackend();
        activeBackends.push(wasm, mock);
        const nlJson = JSON.stringify(compiled.netlist);
        expect(wasm.loadNetlist(nlJson, 'coldReset', [], compiled.netlist.nodeCount).ok).toBe(true);
        expect(mock.loadNetlist(nlJson, 'coldReset', [], compiled.netlist.nodeCount).ok).toBe(true);

        for (let op = 0; op < 8; op++) {
          wasm.applyInputPoke(opcode.id, INPUT_KIND_BYTE_SET, op);
          wasm.applyInputPoke(opA.id, INPUT_KIND_BYTE_SET, 0x35);
          wasm.applyInputPoke(opB.id, INPUT_KIND_BYTE_SET, 0x1a);
          mock.applyInputPoke(opcode.id, INPUT_KIND_BYTE_SET, op);
          mock.applyInputPoke(opA.id, INPUT_KIND_BYTE_SET, 0x35);
          mock.applyInputPoke(opB.id, INPUT_KIND_BYTE_SET, 0x1a);
          wasm.advanceTicks(1n);
          mock.advanceTicks(1n);

          const wNodes = new Uint8Array(compiled.netlist.nodeCount);
          const mNodes = new Uint8Array(compiled.netlist.nodeCount);
          wasm.copyNodeStatesTo(wNodes);
          mock.copyNodeStatesTo(mNodes);
          const pins = compiled.componentNodes.get(resultScope.id);
          let wVal = 0;
          let mVal = 0;
          for (let b = 0; b < 8; b++) {
            const nid = pins?.[`in${b}`];
            if (nid !== undefined) {
              if (wNodes[nid] === 1) wVal |= 1 << b;
              if (mNodes[nid] === 1) mVal |= 1 << b;
            }
          }
          expect(wVal).toBe(mVal);
        }

        // Interactive double-click on Opcode Reference id:4 does not disturb simulation state
        const h = await makeHarness();
        await loadSampleViaPicker(h, 'simple-8-bit-alu');
        await runWorkerTicksAndPoll(h, 1);
        const scope = findComponentByLabel(
          h.workspace.activeProject.schematic,
          'Result',
          'io_scope_8',
        );
        expect(readScopeByte(h.workspace, scope.id)).toBe(8);

        const opcodeNote = h.workspace.activeProject.schematic.components.find(
          (c) => c.id === 4 && c.typeId === 'anno_inline_note',
        );
        expect(opcodeNote).toBeDefined();
        if (!opcodeNote) return;

        const { renderer, dispatchCanvasEvent } = await createInteractiveCanvasRenderer(
          h.workspace,
        );
        const headerRect = getAnnotationBoxHeaderRect(opcodeNote);
        expect(headerRect).not.toBeNull();
        if (!headerRect) return;
        const s = worldToScreen(
          (headerRect.minX + headerRect.maxX) / 2,
          (headerRect.minY + headerRect.maxY) / 2,
          renderer.getCamera(),
        );
        dispatchCanvasEvent('pointerdown', {
          pointerId: 1,
          button: 0,
          clientX: s.x,
          clientY: s.y,
          detail: 1,
        });
        dispatchCanvasEvent('pointerup', {
          pointerId: 1,
          button: 0,
          clientX: s.x,
          clientY: s.y,
          detail: 1,
        });
        dispatchCanvasEvent('pointerdown', {
          pointerId: 1,
          button: 0,
          clientX: s.x,
          clientY: s.y,
          detail: 2,
        });
        dispatchCanvasEvent('pointerup', {
          pointerId: 1,
          button: 0,
          clientX: s.x,
          clientY: s.y,
          detail: 2,
        });
        dispatchCanvasEvent('dblclick', {
          button: 0,
          clientX: s.x,
          clientY: s.y,
          detail: 2,
        });

        expect(h.workspace.activeModal).toBe('note-editor');
        expect(h.workspace.activeNoteComponentId).toBe(opcodeNote.id);
        expect(opcodeNote.label).toBe('Opcode Reference (op[2:0])');
        expect(opcodeNote.params.text?.split('\n')).toHaveLength(8);
        expect(readScopeByte(h.workspace, scope.id)).toBe(8);
        expect(h.workspace.isDirty).toBe(false);
      });
    });
  });

  // =========================================================================
  // TIER 2: Boundary & Corner Cases (26 tests)
  // =========================================================================
  describe('Tier 2 — Boundary & Corner Cases', () => {
    describe('Feature A: anno_note Boundaries (6 tests)', () => {
      it('T2-P11-N01: empty, whitespace-only, and tab-only text render empty indicator; single char switches to populated', () => {
        const { assets, scene } = createSceneHarness();
        const base: PlacedComponent = {
          id: asComponentId(1),
          typeId: 'anno_note',
          x: asGridX(2),
          y: asGridY(2),
          rotation: 0,
          label: 'WS',
          params: { text: '' },
        };
        for (const wsText of ['', '   \n\t  ', '\t\t\n']) {
          scene.syncState(makeSceneInput([{ ...base, params: { text: wsText } }]));
          const gfxList = findGraphicsInstances(scene.componentLayer);
          expect(gfxList.some((g) => g.context === assets.annoNoteLinesEmpty)).toBe(true);
          expect(gfxList.some((g) => g.tint === RENDERER_COLORS.annoNoteLineEmpty)).toBe(true);
        }

        scene.syncState(makeSceneInput([{ ...base, params: { text: 'a' } }]));
        const popList = findGraphicsInstances(scene.componentLayer);
        expect(popList.some((g) => g.context === assets.annoNoteLinesPopulated)).toBe(true);
        expect(popList.some((g) => g.tint === RENDERER_COLORS.annoNoteLinePopulated)).toBe(true);
      });

      it('T2-P11-N02: normalizeNoteText converts CRLF/CR to LF and strips control chars except LF and TAB', async () => {
        const dirty = 'line1\r\nline2\rline3\u0000\u0007\t\u001F\u007Fend';
        const expected = 'line1\nline2\nline3\tend';
        expect(normalizeNoteText(dirty)).toBe(expected);

        const merged = mergeComponentParams({}, { text: dirty });
        expect(merged.text).toBe(expected);

        const h = await makeHarness();
        const note = h.workspace.placeComponent('anno_note', pt(1, 1));
        expect(note).not.toBeNull();
        if (!note) return;
        h.workspace.updateComponentProps(note.id, { params: { text: dirty } });
        const stored = h.workspace.activeProject.schematic.components.find((c) => c.id === note.id);
        expect(stored?.params.text).toBe(expected);
      });

      it('T2-P11-N03: 16384 max length accepted and 16385 post-normalization rejected across workspaceLogic and codec', async () => {
        expect(MAX_NOTE_TEXT_LENGTH).toBe(16_384);
        const h = await makeHarness();
        const note = h.workspace.placeComponent('anno_note', pt(2, 2), {
          label: 'Cap',
          params: { text: 'init' },
        });
        expect(note).not.toBeNull();
        if (!note) return;

        // Exactly 16384 accepted
        const maxText = 'x'.repeat(16_384);
        h.workspace.updateComponentProps(note.id, {
          params: { text: maxText },
        });
        expect(
          h.workspace.activeProject.schematic.components.find((c) => c.id === note.id)?.params.text,
        ).toBe(maxText);

        // CRLF string whose raw length > 16384 but normalized length === 16384 accepted
        const crlfAtCap = `${'\r\n'.repeat(10)}${'a'.repeat(16_374)}`;
        expect(crlfAtCap.length).toBe(16_394);
        expect(normalizeNoteText(crlfAtCap).length).toBe(16_384);
        h.workspace.updateComponentProps(note.id, {
          params: { text: crlfAtCap },
        });
        expect(
          h.workspace.activeProject.schematic.components.find((c) => c.id === note.id)?.params.text
            ?.length,
        ).toBe(16_384);

        // 16385 rejected without mutating state
        const overCap = 'y'.repeat(16_385);
        h.workspace.updateComponentProps(note.id, {
          params: { text: overCap },
        });
        expect(
          h.workspace.activeProject.schematic.components.find((c) => c.id === note.id)?.params.text
            ?.length,
        ).toBe(16_384);

        // Bundle codec accepts 16384 and rejects 16385 with INVALID_PROJECT_DATA
        const validJson = exportProjectBundle(h.workspace.activeProject, () => undefined);
        expect(() => importProjectBundle(validJson)).not.toThrow();

        const badBundle = JSON.parse(validJson) as {
          project: {
            schematic: {
              components: Array<{ params: Record<string, unknown> }>;
            };
          };
        };
        const comp0 = badBundle.project.schematic.components[0];
        expect(comp0).toBeDefined();
        if (comp0) {
          comp0.params.text = overCap;
        }
        let caught: unknown;
        try {
          importProjectBundle(JSON.stringify(badBundle));
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(StorageError);
        expect((caught as StorageError).code).toBe('INVALID_PROJECT_DATA');
      });

      it('T2-P11-N04: anno_note locks rotation at 0 deg across RotateComponentsCommand and rejects rotation: 90 in codec', async () => {
        const h = await makeHarness();
        const gate = h.workspace.placeComponent('gate_and', pt(2, 2));
        const note = h.workspace.placeComponent('anno_note', pt(8, 2));
        expect(gate && note).toBeTruthy();
        if (!gate || !note) return;

        h.workspace.executeCommand(new RotateComponentsCommand([gate.id, note.id], 90));
        const rotGate = h.workspace.activeProject.schematic.components.find(
          (c) => c.id === gate.id,
        );
        const rotNote = h.workspace.activeProject.schematic.components.find(
          (c) => c.id === note.id,
        );
        expect(rotGate?.rotation).toBe(90);
        expect(rotNote?.rotation).toBe(0);

        h.workspace.executeCommand(new UpdateComponentPropsCommand(note.id, { rotation: 180 }));
        expect(
          h.workspace.activeProject.schematic.components.find((c) => c.id === note.id)?.rotation,
        ).toBe(0);

        const rawJson = exportProjectBundle(h.workspace.activeProject, () => undefined);
        const parsed = JSON.parse(rawJson) as {
          project: {
            schematic: {
              components: Array<{ typeId: string; rotation: number }>;
            };
          };
        };
        const rawNote = parsed.project.schematic.components.find((c) => c.typeId === 'anno_note');
        expect(rawNote).toBeDefined();
        if (rawNote) {
          rawNote.rotation = 90;
        }
        expect(() => importProjectBundle(JSON.stringify(parsed))).toThrow(StorageError);
      });

      it('T2-P11-N05: empty label hides caption in labelLayer and zoom < 0.35 hides unselected caption while keeping selected visible', () => {
        const { scene } = createSceneHarness();
        const emptyLabelNote: PlacedComponent = {
          id: asComponentId(1),
          typeId: 'anno_note',
          x: asGridX(2),
          y: asGridY(2),
          rotation: 0,
          label: '',
          params: { text: 'Body' },
        };
        scene.syncState(makeSceneInput([emptyLabelNote]));
        expect(findTextInstances(scene.labelLayer)).toHaveLength(0);

        const titledNote: PlacedComponent = {
          ...emptyLabelNote,
          label: 'Caption',
        };
        scene.setCamera({ panX: 0, panY: 0, zoom: 0.25 }, { width: 1200, height: 900 });
        scene.syncState(makeSceneInput([titledNote]));
        const unselectedText = findTextInstances(scene.labelLayer)[0];
        expect(unselectedText?.text).toBe('Caption');
        expect(unselectedText?.visible).toBe(false);

        scene.syncState(
          makeSceneInput([titledNote], {
            selectedComponentIds: [titledNote.id],
          }),
        );
        const selectedText = findTextInstances(scene.labelLayer)[0];
        expect(selectedText?.visible).toBe(true);
      });

      it('T2-P11-N06: pointer drift exceeding DRAG_THRESHOLD_SCREEN_PX drags note and suppresses double-click modal', async () => {
        const h = await makeHarness();
        const note = h.workspace.placeComponent('anno_note', pt(4, 4), {
          label: 'Drag Me',
          params: { text: 'Do not open' },
        });
        expect(note).not.toBeNull();
        if (!note) return;

        const openSpy = vi.fn();
        const { renderer, dispatchCanvasEvent } = await createInteractiveCanvasRenderer(
          h.workspace,
          {
            onOpenNoteEditorSpy: openSpy,
          },
        );
        const startScreen = worldToScreen(5 * UNIT_PX, 5 * UNIT_PX, renderer.getCamera());
        const driftPx = UNIT_PX + DRAG_THRESHOLD_SCREEN_PX;

        dispatchCanvasEvent('pointerdown', {
          pointerId: 1,
          button: 0,
          clientX: startScreen.x,
          clientY: startScreen.y,
          detail: 2,
        });
        dispatchCanvasEvent('pointermove', {
          pointerId: 1,
          button: 0,
          clientX: startScreen.x + driftPx,
          clientY: startScreen.y,
          detail: 2,
        });
        dispatchCanvasEvent('pointerup', {
          pointerId: 1,
          button: 0,
          clientX: startScreen.x + driftPx,
          clientY: startScreen.y,
          detail: 2,
        });
        dispatchCanvasEvent('dblclick', {
          button: 0,
          clientX: startScreen.x + driftPx,
          clientY: startScreen.y,
          detail: 2,
        });

        expect(openSpy).not.toHaveBeenCalled();
        expect(h.workspace.activeModal).toBe('none');
        const moved = h.workspace.activeProject.schematic.components.find((c) => c.id === note.id);
        expect(moved?.x).toBeGreaterThan(4);
      });
    });

    describe('Feature B: anno_inline_note Boundaries (7 tests)', () => {
      it('T2-P11-I01: resize drag clamps to 2..100u and invalid dimensions are rejected by workspaceLogic & codec', async () => {
        const h = await makeHarness();
        const inlineNote = h.workspace.placeComponent('anno_inline_note', pt(50, 50), {
          params: {
            width: 10,
            height: 6,
            lineStyle: 'dashed',
            fontSize: 'sm',
            text: '',
          },
        });
        expect(inlineNote).not.toBeNull();
        if (!inlineNote) return;

        const ctrl = createCanvasInteractionController(makeInteractionCtx(h));
        const nw = getAnnotationResizeHandles(inlineNote).find((handle) => handle.corner === 'nw');
        expect(nw).toBeDefined();
        if (!nw) return;

        // Drag NW far past SE corner -> clamps to minimum 2x2
        ctrl.handlePointerDown({
          pointerId: 1,
          button: 0,
          screenX: nw.x,
          screenY: nw.y,
        });
        ctrl.handlePointerMove({
          pointerId: 1,
          button: 0,
          screenX: nw.x + 20 * UNIT_PX,
          screenY: nw.y + 20 * UNIT_PX,
        });
        const minUp = ctrl.handlePointerUp({
          pointerId: 1,
          button: 0,
          screenX: nw.x + 20 * UNIT_PX,
          screenY: nw.y + 20 * UNIT_PX,
        });
        const minEff = minUp.find((e) => e.type === 'resize-annotation-box');
        expect(minEff).toMatchObject({ width: 2, height: 2 });

        // Drag SE far beyond 100 -> clamps to maximum 100x100
        const se = getAnnotationResizeHandles(inlineNote).find((handle) => handle.corner === 'se');
        expect(se).toBeDefined();
        if (!se) return;
        ctrl.handlePointerDown({
          pointerId: 2,
          button: 0,
          screenX: se.x,
          screenY: se.y,
        });
        ctrl.handlePointerMove({
          pointerId: 2,
          button: 0,
          screenX: se.x + 150 * UNIT_PX,
          screenY: se.y + 150 * UNIT_PX,
        });
        const maxUp = ctrl.handlePointerUp({
          pointerId: 2,
          button: 0,
          screenX: se.x + 150 * UNIT_PX,
          screenY: se.y + 150 * UNIT_PX,
        });
        const maxEff = maxUp.find((e) => e.type === 'resize-annotation-box');
        expect(maxEff).toMatchObject({ width: 100, height: 100 });

        // Invalid dimensions rejected in workspaceLogic
        for (const badPatch of [
          { width: 1 },
          { width: 101 },
          { height: 1 },
          { height: 101 },
          { width: 4.5 },
          { height: 2.25 },
        ]) {
          h.workspace.updateComponentProps(inlineNote.id, { params: badPatch });
          const curr = h.workspace.activeProject.schematic.components.find(
            (c) => c.id === inlineNote.id,
          );
          expect(curr?.params.width).toBe(10);
          expect(curr?.params.height).toBe(6);
        }

        // Invalid dimensions rejected in codec
        const validRaw = exportProjectBundle(h.workspace.activeProject, () => undefined);
        for (const [field, val] of [
          ['width', 1],
          ['width', 101],
          ['width', 3.5],
          ['height', 0],
          ['height', 105],
          ['height', 5.5],
        ] as const) {
          const cloned = JSON.parse(validRaw) as {
            project: {
              schematic: {
                components: Array<{ params: Record<string, unknown> }>;
              };
            };
          };
          const comp = cloned.project.schematic.components[0];
          if (comp) comp.params[field] = val;
          expect(() => importProjectBundle(JSON.stringify(cloned))).toThrow(StorageError);
        }
      });

      it('T2-P11-I02: overflowing 40-line + 200-char unbroken word wraps and clips inside min 2x2 inline note', () => {
        const { scene } = createSceneHarness();
        const longText = [
          'A'.repeat(200),
          ...Array.from({ length: 39 }, (_, i) => `Overflow line ${i + 2}`),
        ].join('\n');
        const minBox: PlacedComponent = {
          id: asComponentId(1),
          typeId: 'anno_inline_note',
          x: asGridX(2),
          y: asGridY(2),
          rotation: 0,
          label: '',
          params: {
            width: 2,
            height: 2,
            lineStyle: 'dashed',
            fontSize: 'sm',
            text: longText,
          },
        };
        scene.syncState(makeSceneInput([minBox]));
        const bodyText = findTextInstances(scene.annotationBackLayer).find(
          (t) => t.text === longText,
        );
        expect(bodyText).toBeDefined();
        if (!bodyText) return;
        const boxW = 2 * UNIT_PX;
        expect(bodyText.style.wordWrap).toBe(true);
        expect(bodyText.style.breakWords).toBe(true);
        expect(bodyText.style.wordWrapWidth).toBe(Math.max(16, boxW - 16));
        expect(bodyText.mask).toBeInstanceOf(Graphics);
      });

      it('T2-P11-I03: empty or whitespace label collapses header and divider, shifting bodyTopY to 8px', () => {
        const { scene } = createSceneHarness();
        const withTitle: PlacedComponent = {
          id: asComponentId(1),
          typeId: 'anno_inline_note',
          x: asGridX(2),
          y: asGridY(2),
          rotation: 0,
          label: 'Title',
          params: {
            width: 10,
            height: 6,
            lineStyle: 'dashed',
            fontSize: 'sm',
            text: 'Body',
          },
        };
        scene.syncState(makeSceneInput([withTitle]));
        const textsWithTitle = findTextInstances(scene.annotationBackLayer);
        expect(textsWithTitle.some((t) => t.text === 'Title')).toBe(true);
        const bodyWithTitle = textsWithTitle.find((t) => t.text === 'Body');
        expect(bodyWithTitle?.y).toBe(RENDERER_METRICS.annoInlineNoteBodyTopWithHeaderPx);

        for (const emptyLabel of ['', '   ']) {
          scene.syncState(makeSceneInput([{ ...withTitle, label: emptyLabel }]));
          const textsNoTitle = findTextInstances(scene.annotationBackLayer);
          expect(textsNoTitle).toHaveLength(1);
          expect(textsNoTitle[0]?.text).toBe('Body');
          expect(textsNoTitle[0]?.y).toBe(RENDERER_METRICS.annoInlineNoteBodyTopNoHeaderPx);
          expect(getAnnotationBoxHeaderRect({ ...withTitle, label: emptyLabel })).toBeNull();
        }
      });

      it('T2-P11-I04: empty inline note shows prompt only when selected and keeps lower interior hollow', () => {
        const { scene } = createSceneHarness();
        const emptyInline: PlacedComponent = {
          id: asComponentId(1),
          typeId: 'anno_inline_note',
          x: asGridX(2),
          y: asGridY(2),
          rotation: 0,
          label: 'Section',
          params: {
            width: 12,
            height: 8,
            lineStyle: 'dashed',
            fontSize: 'sm',
            text: '',
          },
        };
        // Unselected -> no prompt Text
        scene.syncState(makeSceneInput([emptyInline]));
        expect(collectDisplayTexts(scene.annotationBackLayer)).toEqual(['Section']);

        // Selected -> prompt shown at placeholder alpha
        scene.syncState(
          makeSceneInput([emptyInline], {
            selectedComponentIds: [emptyInline.id],
          }),
        );
        const promptText = findTextInstances(scene.annotationBackLayer).find(
          (t) => t.text === '[Double-click to edit note...]',
        );
        expect(promptText).toBeDefined();
        expect(promptText?.alpha).toBeCloseTo(RENDERER_ALPHAS.annoLabelPlaceholder, 4);

        // Hit-testing prompt rect hits Priority 6, while lower interior remains hollow (null)
        const promptRect = getInlineNoteBodyHitRect(emptyInline);
        expect(promptRect).not.toBeNull();
        if (!promptRect) return;
        const hitPrompt = hitTestCanvasPoint(
          (promptRect.minX + promptRect.maxX) / 2,
          (promptRect.minY + promptRect.maxY) / 2,
          { components: [emptyInline], wires: [] },
          1.0,
        );
        expect(hitPrompt?.kind === 'component' && hitPrompt.component.id === emptyInline.id).toBe(
          true,
        );

        const hitLowerHollow = hitTestCanvasPoint(
          8 * UNIT_PX,
          8 * UNIT_PX,
          { components: [emptyInline], wires: [] },
          1.0,
        );
        expect(hitLowerHollow).toBeNull();
      });

      it('T2-P11-I05: zoom LOD hides unselected header & body text below 0.35 and keeps selected or >= 0.35 visible', () => {
        const { scene } = createSceneHarness();
        const note: PlacedComponent = {
          id: asComponentId(1),
          typeId: 'anno_inline_note',
          x: asGridX(2),
          y: asGridY(2),
          rotation: 0,
          label: 'LOD Header',
          params: {
            width: 10,
            height: 6,
            lineStyle: 'solid',
            fontSize: 'sm',
            text: 'LOD Body',
          },
        };
        scene.setCamera({ panX: 0, panY: 0, zoom: 0.2 }, { width: 1200, height: 900 });
        scene.syncState(makeSceneInput([note]));
        for (const t of findTextInstances(scene.annotationBackLayer)) {
          expect(t.visible).toBe(false);
        }

        // Selecting at 0.20 shows both
        scene.syncState(makeSceneInput([note], { selectedComponentIds: [note.id] }));
        for (const t of findTextInstances(scene.annotationBackLayer)) {
          expect(t.visible).toBe(true);
        }

        // Unselected at 0.35 shows both
        scene.setCamera({ panX: 0, panY: 0, zoom: 0.35 }, { width: 1200, height: 900 });
        scene.syncState(makeSceneInput([note]));
        for (const t of findTextInstances(scene.annotationBackLayer)) {
          expect(t.visible).toBe(true);
        }
      });

      it('T2-P11-I06: anno_inline_note locks rotation at 0 deg and rejects invalid lineStyle / fontSize', async () => {
        const h = await makeHarness();
        const inlineNote = h.workspace.placeComponent('anno_inline_note', pt(4, 4));
        expect(inlineNote).not.toBeNull();
        if (!inlineNote) return;

        h.workspace.executeCommand(new RotateComponentsCommand([inlineNote.id], 90));
        expect(
          h.workspace.activeProject.schematic.components.find((c) => c.id === inlineNote.id)
            ?.rotation,
        ).toBe(0);

        // WorkspaceLogic rejects invalid lineStyle / fontSize
        h.workspace.updateComponentProps(inlineNote.id, {
          params: { lineStyle: 'dotted' as unknown as 'dashed' },
        });
        h.workspace.updateComponentProps(inlineNote.id, {
          params: { fontSize: 'xl' as unknown as 'sm' },
        });
        const curr = h.workspace.activeProject.schematic.components.find(
          (c) => c.id === inlineNote.id,
        );
        expect(curr?.params.lineStyle).toBe('dashed');
        expect(curr?.params.fontSize).toBe('sm');

        // Storage codec rejects invalid lineStyle / fontSize
        const validRaw = exportProjectBundle(h.workspace.activeProject, () => undefined);
        for (const [k, v] of [
          ['lineStyle', 'dotted'],
          ['fontSize', 'xl'],
        ] as const) {
          const parsed = JSON.parse(validRaw) as {
            project: {
              schematic: {
                components: Array<{ params: Record<string, unknown> }>;
              };
            };
          };
          const comp = parsed.project.schematic.components[0];
          if (comp) comp.params[k] = v;
          expect(() => importProjectBundle(JSON.stringify(parsed))).toThrow(StorageError);
        }
      });

      it('T2-P11-I07: right-click, modifier double-click, and Wire tool double-click do not open Modal E', async () => {
        const h = await makeHarness();
        const inlineNote = h.workspace.placeComponent('anno_inline_note', pt(2, 2), {
          label: 'Guarded',
          params: {
            width: 10,
            height: 6,
            lineStyle: 'solid',
            fontSize: 'sm',
            text: 'Body',
          },
        });
        expect(inlineNote).not.toBeNull();
        if (!inlineNote) return;

        const openSpy = vi.fn();
        const { renderer, dispatchCanvasEvent } = await createInteractiveCanvasRenderer(
          h.workspace,
          {
            onOpenNoteEditorSpy: openSpy,
          },
        );
        const headerRect = getAnnotationBoxHeaderRect(inlineNote);
        expect(headerRect).not.toBeNull();
        if (!headerRect) return;
        const s = worldToScreen(
          (headerRect.minX + headerRect.maxX) / 2,
          (headerRect.minY + headerRect.maxY) / 2,
          renderer.getCamera(),
        );

        // Right-click dblclick
        dispatchCanvasEvent('dblclick', {
          button: 2,
          clientX: s.x,
          clientY: s.y,
          detail: 2,
        });
        // Shift+dblclick & Ctrl+dblclick
        dispatchCanvasEvent('dblclick', {
          button: 0,
          clientX: s.x,
          clientY: s.y,
          shiftKey: true,
          detail: 2,
        });
        dispatchCanvasEvent('dblclick', {
          button: 0,
          clientX: s.x,
          clientY: s.y,
          ctrlKey: true,
          detail: 2,
        });

        // Wire tool dblclick
        h.workspace.setToolMode('wire');
        dispatchCanvasEvent('pointerdown', {
          pointerId: 1,
          button: 0,
          clientX: s.x,
          clientY: s.y,
          detail: 2,
        });
        dispatchCanvasEvent('pointerup', {
          pointerId: 1,
          button: 0,
          clientX: s.x,
          clientY: s.y,
          detail: 2,
        });
        dispatchCanvasEvent('dblclick', {
          button: 0,
          clientX: s.x,
          clientY: s.y,
          detail: 2,
        });

        expect(openSpy).not.toHaveBeenCalled();
        expect(h.workspace.activeModal).toBe('none');
      });
    });

    describe('Feature C: NoteEditorModal & Storage Boundaries (7 tests)', () => {
      it('T2-P11-M01: Escape / Cancel / Backdrop discard modal without mutating note or pushing Undo', async () => {
        const h = await makeHarness();
        const note = h.workspace.placeComponent('anno_note', pt(2, 2), {
          label: 'Keep',
          params: { text: 'Original' },
        });
        expect(note).not.toBeNull();
        if (!note) return;
        await h.workspace.saveActiveProject();
        expect(h.workspace.isDirty).toBe(false);

        h.workspace.openNoteEditor(note.id);
        expect(h.workspace.activeModal).toBe('note-editor');
        const escResult = h.dispatchKeydown({
          key: 'Escape',
          targetTagName: 'TEXTAREA',
        });
        expect(escResult.handled).toBe(true);
        expect(h.workspace.activeModal).toBe('none');
        expect(h.workspace.activeNoteComponentId).toBeNull();
        expect(h.workspace.isDirty).toBe(false);

        const unchanged = h.workspace.activeProject.schematic.components.find(
          (c) => c.id === note.id,
        );
        expect(unchanged?.label).toBe('Keep');
        expect(unchanged?.params.text).toBe('Original');
        expect(NoteEditorModalRaw).toContain('handleBackdropClick');
        expect(NoteEditorModalRaw).toContain("{isPeekMode ? 'Close' : 'Cancel'}");
      });

      it('T2-P11-M02: no-op save guard avoids spurious Undo/dirty on undefined vs "" or CRLF-equivalent text', async () => {
        const h = await makeHarness();
        const note = h.workspace.placeComponent('anno_note', pt(2, 2), {
          label: 'Note',
          params: { text: 'a\nb' },
        });
        expect(note).not.toBeNull();
        if (!note) return;
        await h.workspace.saveActiveProject();

        // Equivalent CRLF text does not push undo or dirty
        h.workspace.updateComponentProps(note.id, {
          label: 'Note',
          params: { text: 'a\r\nb' },
        });
        expect(h.workspace.isDirty).toBe(false);

        // Legacy imported note lacking params.text saved as '' is also a no-op
        const raw = exportProjectBundle(h.workspace.activeProject, () => undefined);
        const parsed = JSON.parse(raw) as {
          project: {
            schematic: {
              components: Array<{ params: Record<string, unknown> }>;
            };
          };
        };
        const comp0 = parsed.project.schematic.components[0];
        if (comp0) comp0.params = {};
        await h.workspace.requestImportBundle(JSON.stringify(parsed));
        const importedNote = h.workspace.activeProject.schematic.components[0];
        expect(importedNote?.params.text).toBeUndefined();
        expect(h.workspace.canUndo).toBe(false);
        expect(h.workspace.isDirty).toBe(false);

        if (!importedNote) return;
        h.workspace.updateComponentProps(importedNote.id, {
          label: importedNote.label,
          params: { text: '' },
        });
        expect(h.workspace.canUndo).toBe(false);
        expect(h.workspace.isDirty).toBe(false);
      });

      it('T2-P11-M03: Custom IC Peek allows read-only NoteEditorModal inspection and blocks all mutations', async () => {
        const h = await makeHarness();
        const inPort = h.workspace.placeComponent('port_input', pt(2, 4), {
          label: 'A',
        });
        const outPort = h.workspace.placeComponent('port_output', pt(8, 4), {
          label: 'Y',
        });
        const innerNote = h.workspace.placeComponent('anno_note', pt(4, 2), {
          label: 'Inner Note',
          params: { text: 'Line 1\nLine 2' },
        });
        const innerInline = h.workspace.placeComponent('anno_inline_note', pt(2, 6), {
          label: 'Inner Inline',
          params: {
            width: 10,
            height: 6,
            lineStyle: 'dashed',
            fontSize: 'sm',
            text: 'Inline body',
          },
        });
        expect(inPort && outPort && innerNote && innerInline).toBeTruthy();
        if (!inPort || !outPort || !innerNote || !innerInline) return;
        wirePinToPin(h, inPort, 'out', outPort, 'in');

        h.workspace.openPackageIcModal();
        h.workspace.setPackageIcName('ReadOnlyNoteIc');
        expect(h.workspace.confirmPackageIc()).toBe(true);
        const icTypeId = normalizeCustomIcTypeId('ReadOnlyNoteIc');

        h.workspace.enterIcPeek(icTypeId);
        expect(h.workspace.activePeekIc).not.toBeNull();
        h.workspace.openNoteEditor(innerNote.id);
        expect(h.workspace.activeModal).toBe('note-editor');
        expect(h.workspace.activeNoteComponentId).toBe(innerNote.id);

        // Mutations are guarded while in Peek
        h.workspace.updateComponentProps(innerNote.id, {
          label: 'Hacked',
          params: { text: 'Hacked' },
        });
        const peekNote = h.workspace.activePeekIc?.schematic.components.find(
          (c) => c.id === innerNote.id,
        );
        expect(peekNote?.label).toBe('Inner Note');
        expect(peekNote?.params.text).toBe('Line 1\nLine 2');

        // Modal E read-only template assertions
        expect(NoteEditorModalRaw).toContain('Custom IC Peek Mode (Read-Only)');
        expect(NoteEditorModalRaw).toContain('disabled={isPeekMode}');
        expect(NoteEditorModalRaw).toContain('readonly={isPeekMode}');
        expect(NoteEditorModalRaw).toContain('if (!isPeekMode)');

        h.workspace.openNoteEditor(innerInline.id);
        expect(h.workspace.activeNoteComponentId).toBe(innerInline.id);
      });

      it('T2-P11-M04: legacy schemaVersion:1 bundle with anno_box, anno_label, and anno_note omitting params.text imports cleanly', () => {
        const legacyBundle = JSON.stringify({
          format: 'circuits-project-bundle',
          schemaVersion: 1,
          exportedAt: '2026-11-28T00:00:00.000Z',
          project: {
            schemaVersion: 1,
            id: 'legacy-notes',
            title: 'Legacy Notes Project',
            schematic: {
              components: [
                {
                  id: 1,
                  typeId: 'anno_box',
                  x: 0,
                  y: 0,
                  rotation: 0,
                  label: 'Box',
                  params: { width: 8, height: 6, lineStyle: 'dashed' },
                },
                {
                  id: 2,
                  typeId: 'anno_label',
                  x: 1,
                  y: 1,
                  rotation: 0,
                  label: 'Legacy Label',
                  params: { fontSize: 'md' },
                },
                {
                  id: 3,
                  typeId: 'anno_note',
                  x: 10,
                  y: 2,
                  rotation: 0,
                  label: 'Legacy Note',
                  params: {},
                },
              ],
              wires: [],
            },
            customIcs: [],
            createdAt: '2026-11-28T00:00:00.000Z',
            updatedAt: '2026-11-28T00:00:00.000Z',
          },
          customIcs: [],
        });

        const imported = importProjectBundle(legacyBundle);
        expect(imported.schematic.components).toHaveLength(3);
        expect(imported.schematic.components[2]?.params.text).toBeUndefined();
      });

      it('T2-P11-M05: non-string params.text (number or null) is rejected by storage codec with StorageError', () => {
        for (const badText of [123, null, ['line'], { body: 'x' }]) {
          const badBundle = JSON.stringify({
            format: 'circuits-project-bundle',
            schemaVersion: 1,
            exportedAt: '2026-11-28T00:00:00.000Z',
            project: {
              schemaVersion: 1,
              id: 'bad-note-text',
              title: 'Bad Text',
              schematic: {
                components: [
                  {
                    id: 1,
                    typeId: 'anno_note',
                    x: 2,
                    y: 2,
                    rotation: 0,
                    label: 'Bad',
                    params: { text: badText },
                  },
                ],
                wires: [],
              },
              customIcs: [],
              createdAt: '2026-11-28T00:00:00.000Z',
              updatedAt: '2026-11-28T00:00:00.000Z',
            },
            customIcs: [],
          });
          let caught: unknown;
          try {
            importProjectBundle(badBundle);
          } catch (err) {
            caught = err;
          }
          expect(caught).toBeInstanceOf(StorageError);
          expect((caught as StorageError).code).toBe('INVALID_PROJECT_DATA');
        }
      });

      it('T2-P11-M06: Modal E auto-closes on undo target removal, IC Peek switch, and project load', async () => {
        const h = await makeHarness();
        const inPort = h.workspace.placeComponent('port_input', pt(2, 4), {
          label: 'A',
        });
        const outPort = h.workspace.placeComponent('port_output', pt(8, 4), {
          label: 'Y',
        });
        expect(inPort && outPort).toBeTruthy();
        if (!inPort || !outPort) return;
        wirePinToPin(h, inPort, 'out', outPort, 'in');
        h.workspace.openPackageIcModal();
        h.workspace.setPackageIcName('PeekResetIc');
        expect(h.workspace.confirmPackageIc()).toBe(true);
        const icTypeId = normalizeCustomIcTypeId('PeekResetIc');

        // 1) Undo removing note closes Modal E
        const note1 = h.workspace.placeComponent('anno_note', pt(4, 8));
        expect(note1).not.toBeNull();
        if (!note1) return;
        h.workspace.openNoteEditor(note1.id);
        expect(h.workspace.activeModal).toBe('note-editor');
        expect(h.workspace.undo()).toBe(true);
        expect(h.workspace.activeModal).toBe('none');
        expect(h.workspace.activeNoteComponentId).toBeNull();

        // 2) Entering IC Peek closes Modal E
        const note2 = h.workspace.placeComponent('anno_note', pt(4, 10));
        expect(note2).not.toBeNull();
        if (!note2) return;
        h.workspace.openNoteEditor(note2.id);
        expect(h.workspace.activeModal).toBe('note-editor');
        h.workspace.enterIcPeek(icTypeId);
        expect(h.workspace.activeModal).toBe('none');
        expect(h.workspace.activeNoteComponentId).toBeNull();
        h.workspace.exitIcPeek();

        // 3) Loading sample / resetting project closes Modal E
        await h.workspace.saveActiveProject();
        h.workspace.openNoteEditor(note2.id);
        expect(h.workspace.activeModal).toBe('note-editor');
        await loadSampleViaPicker(h, 'simple-8-bit-alu');
        expect(h.workspace.activeModal).toBe('none');
        expect(h.workspace.activeNoteComponentId).toBeNull();
      });

      it('T2-P11-M07: rapid pointerup(detail:2) + dblclick deduplicates onOpenNoteEditor to exactly 1 call', async () => {
        const h = await makeHarness();
        const note = h.workspace.placeComponent('anno_note', pt(4, 4));
        const inlineNote = h.workspace.placeComponent('anno_inline_note', pt(10, 4), {
          label: 'Inline',
          params: {
            width: 10,
            height: 6,
            lineStyle: 'dashed',
            fontSize: 'sm',
            text: 'Body',
          },
        });
        expect(note && inlineNote).toBeTruthy();
        if (!note || !inlineNote) return;

        const openSpy = vi.fn();
        const { renderer, dispatchCanvasEvent } = await createInteractiveCanvasRenderer(
          h.workspace,
          {
            onOpenNoteEditorSpy: openSpy,
          },
        );

        const fireRapidDouble = (wx: number, wy: number) => {
          const s = worldToScreen(wx, wy, renderer.getCamera());
          dispatchCanvasEvent('pointerdown', {
            pointerId: 1,
            button: 0,
            clientX: s.x,
            clientY: s.y,
            detail: 2,
          });
          dispatchCanvasEvent('pointerup', {
            pointerId: 1,
            button: 0,
            clientX: s.x,
            clientY: s.y,
            detail: 2,
          });
          dispatchCanvasEvent('dblclick', {
            button: 0,
            clientX: s.x,
            clientY: s.y,
            detail: 2,
          });
        };

        fireRapidDouble(5 * UNIT_PX, 5 * UNIT_PX);
        expect(openSpy).toHaveBeenCalledTimes(1);
        expect(openSpy).toHaveBeenLastCalledWith(note.id);
        h.workspace.closeModal();

        const headerRect = getAnnotationBoxHeaderRect(inlineNote);
        expect(headerRect).not.toBeNull();
        if (!headerRect) return;
        fireRapidDouble(
          (headerRect.minX + headerRect.maxX) / 2,
          (headerRect.minY + headerRect.maxY) / 2,
        );
        expect(openSpy).toHaveBeenCalledTimes(2);
        expect(openSpy).toHaveBeenLastCalledWith(inlineNote.id);
      });
    });

    describe('Feature D: SAMPLE-07 Boundaries (6 tests)', () => {
      it('T2-P11-S01: SAMPLE-07 arithmetic wraparound (255 + 1 = 0, 0 - 1 = 255) on WasmSimBackend', async () => {
        const h = await makeHarness();
        await loadSampleViaPicker(h, 'simple-8-bit-alu');
        const schematic = h.workspace.activeProject.schematic;
        const opA = findComponentByLabel(schematic, 'Operand A', 'io_input_8');
        const opB = findComponentByLabel(schematic, 'Operand B', 'io_input_8');
        const opcode = findComponentByLabel(schematic, 'Opcode [2:0]', 'io_input_8');
        const resultScope = findComponentByLabel(schematic, 'Result', 'io_scope_8');
        const ledZero = findComponentByLabel(schematic, 'ZERO', 'io_led');
        const ledCarry = findComponentByLabel(schematic, 'CARRY', 'io_led');
        const ledNeg = findComponentByLabel(schematic, 'NEG', 'io_led');
        const ledOvf = findComponentByLabel(schematic, 'OVF', 'io_led');

        h.workspace.pokeByteInput(opcode.id, 0);
        h.workspace.pokeByteInput(opA.id, 255);
        h.workspace.pokeByteInput(opB.id, 1);
        await runWorkerTicksAndPoll(h, 1);
        expect(readScopeByte(h.workspace, resultScope.id)).toBe(0);
        expect(readLedLevel(h.workspace, ledZero.id)).toBe(1);
        expect(readLedLevel(h.workspace, ledCarry.id)).toBe(1);
        expect(readLedLevel(h.workspace, ledNeg.id)).toBe(0);
        expect(readLedLevel(h.workspace, ledOvf.id)).toBe(0);

        h.workspace.pokeByteInput(opcode.id, 1);
        h.workspace.pokeByteInput(opA.id, 0);
        h.workspace.pokeByteInput(opB.id, 1);
        await runWorkerTicksAndPoll(h, 1);
        expect(readScopeByte(h.workspace, resultScope.id)).toBe(255);
        expect(readLedLevel(h.workspace, ledZero.id)).toBe(0);
        expect(readLedLevel(h.workspace, ledCarry.id)).toBe(1);
        expect(readLedLevel(h.workspace, ledNeg.id)).toBe(1);
        expect(readLedLevel(h.workspace, ledOvf.id)).toBe(0);
      });

      it('T2-P11-S02: SAMPLE-07 signed overflow boundaries (127+1, -128-1, NEG 0x80, NEG 0x00)', async () => {
        const h = await makeHarness();
        await loadSampleViaPicker(h, 'simple-8-bit-alu');
        const schematic = h.workspace.activeProject.schematic;
        const opA = findComponentByLabel(schematic, 'Operand A', 'io_input_8');
        const opB = findComponentByLabel(schematic, 'Operand B', 'io_input_8');
        const opcode = findComponentByLabel(schematic, 'Opcode [2:0]', 'io_input_8');
        const resultScope = findComponentByLabel(schematic, 'Result', 'io_scope_8');
        const ledZero = findComponentByLabel(schematic, 'ZERO', 'io_led');
        const ledCarry = findComponentByLabel(schematic, 'CARRY', 'io_led');
        const ledNeg = findComponentByLabel(schematic, 'NEG', 'io_led');
        const ledOvf = findComponentByLabel(schematic, 'OVF', 'io_led');

        const cases: ReadonlyArray<{
          readonly op: number;
          readonly a: number;
          readonly b: number;
          readonly res: number;
          readonly z: 0 | 1;
          readonly c: 0 | 1;
          readonly n: 0 | 1;
          readonly v: 0 | 1;
        }> = [
          { op: 0, a: 127, b: 1, res: 128, z: 0, c: 0, n: 1, v: 1 },
          { op: 1, a: 128, b: 1, res: 127, z: 0, c: 0, n: 0, v: 1 },
          { op: 7, a: 0x80, b: 0, res: 0x80, z: 0, c: 1, n: 1, v: 1 },
          { op: 7, a: 0x00, b: 0, res: 0x00, z: 1, c: 0, n: 0, v: 0 },
        ];
        for (const c of cases) {
          h.workspace.pokeByteInput(opcode.id, c.op);
          h.workspace.pokeByteInput(opA.id, c.a);
          h.workspace.pokeByteInput(opB.id, c.b);
          await runWorkerTicksAndPoll(h, 1);
          expect(readScopeByte(h.workspace, resultScope.id)).toBe(c.res);
          expect(readLedLevel(h.workspace, ledZero.id)).toBe(c.z);
          expect(readLedLevel(h.workspace, ledCarry.id)).toBe(c.c);
          expect(readLedLevel(h.workspace, ledNeg.id)).toBe(c.n);
          expect(readLedLevel(h.workspace, ledOvf.id)).toBe(c.v);
        }
      });

      it('T2-P11-S03: SAMPLE-07 ROL and ROR are independent of Operand B', async () => {
        const h = await makeHarness();
        await loadSampleViaPicker(h, 'simple-8-bit-alu');
        const schematic = h.workspace.activeProject.schematic;
        const opA = findComponentByLabel(schematic, 'Operand A', 'io_input_8');
        const opB = findComponentByLabel(schematic, 'Operand B', 'io_input_8');
        const opcode = findComponentByLabel(schematic, 'Opcode [2:0]', 'io_input_8');
        const resultScope = findComponentByLabel(schematic, 'Result', 'io_scope_8');
        const ledCarry = findComponentByLabel(schematic, 'CARRY', 'io_led');

        for (const op of [2, 3]) {
          h.workspace.pokeByteInput(opcode.id, op);
          h.workspace.pokeByteInput(opA.id, 0xa3);
          h.workspace.pokeByteInput(opB.id, 0x00);
          await runWorkerTicksAndPoll(h, 1);
          const r0 = readScopeByte(h.workspace, resultScope.id);
          const c0 = readLedLevel(h.workspace, ledCarry.id);

          h.workspace.pokeByteInput(opB.id, 0xff);
          await runWorkerTicksAndPoll(h, 1);
          expect(readScopeByte(h.workspace, resultScope.id)).toBe(r0);
          expect(readLedLevel(h.workspace, ledCarry.id)).toBe(c0);
        }
      });

      it('T2-P11-S04: SAMPLE-07 anno_inline_note id:4 preserves 2u horizontal gap from anno_box id:3', async () => {
        const h = await makeHarness();
        await loadSampleViaPicker(h, 'simple-8-bit-alu');
        const schematic = h.workspace.activeProject.schematic;
        const outputBox = schematic.components.find((c) => c.id === 3 && c.typeId === 'anno_box');
        const opcodeNote = schematic.components.find(
          (c) => c.id === 4 && c.typeId === 'anno_inline_note',
        );
        expect(outputBox && opcodeNote).toBeTruthy();
        if (!outputBox || !opcodeNote) return;

        const outBounds = getComponentWorldBounds(outputBox);
        const noteBounds = getComponentWorldBounds(opcodeNote);
        expect(outBounds.maxX / UNIT_PX).toBe(40);
        expect(noteBounds.minX / UNIT_PX).toBe(42);
        expect(noteBounds.maxX / UNIT_PX).toBe(60);
        expect(noteBounds.minY / UNIT_PX).toBe(5);
        expect(noteBounds.maxY / UNIT_PX).toBe(15);
        expect(noteBounds.minX - outBounds.maxX).toBe(2 * UNIT_PX);
      });

      it('T2-P11-S05: deleting or editing anno_inline_note id:4 preserves ALU netlist and simulation result', async () => {
        const h = await makeHarness();
        await loadSampleViaPicker(h, 'simple-8-bit-alu');
        const baselineNetlist = h.workspace.lastValidNetlist;
        const resultScope = findComponentByLabel(
          h.workspace.activeProject.schematic,
          'Result',
          'io_scope_8',
        );
        await runWorkerTicksAndPoll(h, 1);
        expect(readScopeByte(h.workspace, resultScope.id)).toBe(8);

        h.workspace.updateComponentProps(asComponentId(4), {
          label: 'Custom Header',
          params: { text: 'Edited note text' },
        });
        await runWorkerTicksAndPoll(h, 1);
        expect(readScopeByte(h.workspace, resultScope.id)).toBe(8);
        expect(h.workspace.lastValidNetlist?.nodeCount).toBe(baselineNetlist?.nodeCount);
        expect(h.workspace.lastValidNetlist?.components).toEqual(baselineNetlist?.components);

        h.workspace.deleteComponents([asComponentId(4)]);
        await runWorkerTicksAndPoll(h, 1);
        expect(readScopeByte(h.workspace, resultScope.id)).toBe(8);
        expect(h.workspace.lastValidNetlist?.nodeCount).toBe(baselineNetlist?.nodeCount);
      });

      it('T2-P11-S06: loading SAMPLE-07 writes nothing to IndexedDB until explicit Save', async () => {
        const sharedIdbFactory = new MemoryIDBFactory();
        const h = await makeHarness({ sharedIdbFactory });
        await loadSampleViaPicker(h, 'simple-8-bit-alu');
        expect(await h.storageService.listProjects()).toHaveLength(0);

        expect(await h.workspace.saveActiveProject()).toBe(true);
        const list = await h.storageService.listProjects();
        expect(list).toHaveLength(1);
        expect(list[0]?.title).toBe('Simple 8-Bit ALU');
      });
    });
  });

  // =========================================================================
  // TIER 3: Cross-Feature Combinations (14 pairwise integration tests)
  // =========================================================================
  describe('Tier 3 — Cross-Feature Combinations', () => {
    it('T3-P11-01: anno_inline_note framing wired gate circuit keeps wires in wireLayer in front of annotationBackLayer and simulates accurately', async () => {
      const h = await makeHarness();
      const frame = h.workspace.placeComponent('anno_inline_note', pt(1, 1), {
        label: 'AND Stage',
        params: {
          width: 16,
          height: 10,
          lineStyle: 'dashed',
          fontSize: 'sm',
          text: 'A & B -> LED',
        },
      });
      const swA = h.workspace.placeComponent('io_switch', pt(3, 4), {
        params: { defaultState: 1 },
      });
      const swB = h.workspace.placeComponent('io_switch', pt(3, 7), {
        params: { defaultState: 0 },
      });
      const gate = h.workspace.placeComponent('gate_and', pt(8, 5));
      const led = h.workspace.placeComponent('io_led', pt(13, 5));
      expect(frame && swA && swB && gate && led).toBeTruthy();
      if (!frame || !swA || !swB || !gate || !led) return;

      wirePinToPin(h, swA, 'out', gate, 'a');
      wirePinToPin(h, swB, 'out', gate, 'b');
      wirePinToPin(h, gate, 'out', led, 'in');
      expect(h.workspace.compileDiagnostics).toEqual([]);

      const { stage, scene } = createSceneHarness();
      scene.syncState({
        components: h.workspace.activeProject.schematic.components,
        wires: h.workspace.activeProject.schematic.wires,
        customIcs: h.workspace.customIcRegistry,
        selectedComponentIds: [],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes: h.workspace.lastValidComponentNodes,
        wireNodes: h.workspace.lastValidWireNodes,
        junctionPoints: h.workspace.lastValidJunctionPoints,
        gridVisible: true,
      });
      const layers = getWorldLayers(stage);
      expect(layers.annotationBackLayer).toBe(scene.annotationBackLayer);
      expect(layers.wireLayer).toBe(scene.wireLayer);
      expect(scene.worldContainer.children.indexOf(scene.wireLayer)).toBeGreaterThan(
        scene.worldContainer.children.indexOf(scene.annotationBackLayer),
      );
      expect(scene.annotationBackLayer.children).toHaveLength(1);
      expect(scene.wireLayer.children.length).toBeGreaterThan(0);

      await runWorkerTicksAndPoll(h, 2);
      expect(readLedLevel(h.workspace, led.id)).toBe(0);
      h.workspace.toggleSwitch(swB.id);
      await runWorkerTicksAndPoll(h, 2);
      expect(readLedLevel(h.workspace, led.id)).toBe(1);
    });

    it('T3-P11-02: hit-test Z-order across stacked anno_note (3) > wire (4) > anno_label (5) > anno_box/anno_inline_note (6)', async () => {
      const h = await makeHarness();
      const box = h.workspace.placeComponent('anno_box', pt(1, 1), {
        label: 'BoxHeader',
        params: { width: 14, height: 10, lineStyle: 'dashed' },
      });
      const inlineNote = h.workspace.placeComponent('anno_inline_note', pt(2, 2), {
        label: 'InlineHeader',
        params: {
          width: 12,
          height: 8,
          lineStyle: 'solid',
          fontSize: 'sm',
          text: 'Stacked body',
        },
      });
      const lbl = h.workspace.placeComponent('anno_label', pt(4, 4), {
        label: 'StackedLabel',
        params: { fontSize: 'md' },
      });
      h.workspace.addWires([
        {
          id: asWireId('w_stack'),
          x1: asGridX(2),
          y1: asGridY(4),
          x2: asGridX(12),
          y2: asGridY(4),
          bitWidth: 1,
        },
      ]);
      const note = h.workspace.placeComponent('anno_note', pt(6, 3), {
        label: 'TopNote',
        params: { text: 'Top' },
      });
      expect(box && inlineNote && lbl && note).toBeTruthy();
      if (!box || !inlineNote || !lbl || !note) return;

      const sch = h.workspace.activeProject.schematic;
      // At (7, 4): note (Priority 3) beats wire (4), anno_label (5), inline/box (6)
      const hitNote = hitTestCanvasPoint(7 * UNIT_PX, 4 * UNIT_PX, sch, 1.0);
      expect(hitNote?.kind === 'component' && hitNote.component.id === note.id).toBe(true);

      // At (10, 4): wire (Priority 4) beats anno_label (5) & inline (6)
      const hitWire = hitTestCanvasPoint(10 * UNIT_PX, 4 * UNIT_PX, sch, 1.0);
      expect(hitWire?.kind).toBe('wire');

      // At (4.5, 4.5): anno_label (Priority 5) beats inlineNote body/border (6)
      const hitLbl = hitTestCanvasPoint(4.5 * UNIT_PX, 4.5 * UNIT_PX, sch, 1.0);
      expect(hitLbl?.kind === 'component' && hitLbl.component.id === lbl.id).toBe(true);

      // At inlineNote header (3, 2.3): top-most resizable (inlineNote) beats box
      const inlineHdr = getAnnotationBoxHeaderRect(inlineNote);
      expect(inlineHdr).not.toBeNull();
      if (inlineHdr) {
        const hitInline = hitTestCanvasPoint(
          (inlineHdr.minX + inlineHdr.maxX) / 2,
          (inlineHdr.minY + inlineHdr.maxY) / 2,
          sch,
          1.0,
        );
        expect(hitInline?.kind === 'component' && hitInline.component.id === inlineNote.id).toBe(
          true,
        );
      }
    });

    it('T3-P11-03: duplicating anno_note and anno_inline_note deep-clones properties with fresh IDs and 0 rotation', async () => {
      const h = await makeHarness();
      const note = h.workspace.placeComponent('anno_note', pt(2, 2), {
        label: 'OrigNote',
        params: { text: 'Orig\nBody' },
      });
      const inlineNote = h.workspace.placeComponent('anno_inline_note', pt(6, 2), {
        label: 'OrigInline',
        params: {
          width: 14,
          height: 8,
          lineStyle: 'solid',
          fontSize: 'lg',
          text: 'Inline\nDetails',
        },
      });
      expect(note && inlineNote).toBeTruthy();
      if (!note || !inlineNote) return;

      h.workspace.selectComponents([note.id, inlineNote.id]);
      const clones = h.workspace.duplicateSelected();
      expect(clones).toHaveLength(2);
      const cloneNote = clones.find((c) => c.typeId === 'anno_note');
      const cloneInline = clones.find((c) => c.typeId === 'anno_inline_note');
      expect(cloneNote && cloneInline).toBeTruthy();
      if (!cloneNote || !cloneInline) return;

      expect(cloneNote.id).not.toBe(note.id);
      expect(cloneNote.x).toBe(note.x + 2);
      expect(cloneNote.y).toBe(note.y + 2);
      expect(cloneNote.rotation).toBe(0);
      expect(cloneNote.label).toBe('OrigNote');
      expect(cloneNote.params.text).toBe('Orig\nBody');

      expect(cloneInline.id).not.toBe(inlineNote.id);
      expect(cloneInline.x).toBe(inlineNote.x + 2);
      expect(cloneInline.y).toBe(inlineNote.y + 2);
      expect(cloneInline.rotation).toBe(0);
      expect(cloneInline.label).toBe('OrigInline');
      expect(cloneInline.params).toEqual({
        width: 14,
        height: 8,
        lineStyle: 'solid',
        fontSize: 'lg',
        text: 'Inline\nDetails',
      });

      // Mutating clone leaves original untouched
      h.workspace.updateComponentProps(cloneNote.id, {
        label: 'CloneOnly',
        params: { text: 'Mutated' },
      });
      const origAfter = h.workspace.activeProject.schematic.components.find(
        (c) => c.id === note.id,
      );
      expect(origAfter?.label).toBe('OrigNote');
      expect(origAfter?.params.text).toBe('Orig\nBody');
    });

    it('T3-P11-04: NoteEditorModal x UpdateComponentPropsCommand Undo/Redo updates SchematicScene consistently at every step', async () => {
      const h = await makeHarness();
      const note = h.workspace.placeComponent('anno_note', pt(2, 2), {
        label: 'N',
        params: { text: 'V1' },
      });
      const inlineNote = h.workspace.placeComponent('anno_inline_note', pt(8, 2), {
        label: 'IN',
        params: {
          width: 10,
          height: 6,
          lineStyle: 'dashed',
          fontSize: 'sm',
          text: 'I1',
        },
      });
      expect(note && inlineNote).toBeTruthy();
      if (!note || !inlineNote) return;

      const { scene } = createSceneHarness();
      const syncNow = () => {
        scene.syncState(makeSceneInput(h.workspace.activeProject.schematic.components));
      };

      h.workspace.updateComponentProps(note.id, { params: { text: 'V2' } });
      h.workspace.updateComponentProps(note.id, { params: { text: 'V3' } });
      h.workspace.updateComponentProps(inlineNote.id, {
        params: { width: 14, height: 9, text: 'I2\nLine2' },
      });
      syncNow();
      expect(collectDisplayTexts(scene.annotationBackLayer)).toContain('I2\nLine2');

      expect(h.workspace.undo()).toBe(true);
      syncNow();
      expect(collectDisplayTexts(scene.annotationBackLayer)).toContain('I1');
      expect(
        h.workspace.activeProject.schematic.components.find((c) => c.id === inlineNote.id)?.params
          .width,
      ).toBe(10);

      expect(h.workspace.undo()).toBe(true);
      syncNow();
      expect(
        h.workspace.activeProject.schematic.components.find((c) => c.id === note.id)?.params.text,
      ).toBe('V2');

      expect(h.workspace.redo()).toBe(true);
      syncNow();
      expect(
        h.workspace.activeProject.schematic.components.find((c) => c.id === note.id)?.params.text,
      ).toBe('V3');
    });

    it('T3-P11-05: Custom IC packaging strips internal anno_note & anno_inline_note during flattening and simulates accurately', async () => {
      const h2 = await makeHarness();
      const pIn = h2.workspace.placeComponent('port_input', pt(2, 4), {
        label: 'X',
      });
      const pNot = h2.workspace.placeComponent('gate_not', pt(6, 4));
      const pOut = h2.workspace.placeComponent('port_output', pt(10, 4), {
        label: 'Y',
      });
      const pNote = h2.workspace.placeComponent('anno_note', pt(4, 1), {
        label: 'InternalNote',
        params: { text: 'Inverts X' },
      });
      const pInline = h2.workspace.placeComponent('anno_inline_note', pt(1, 2), {
        label: 'DocRegion',
        params: {
          width: 12,
          height: 6,
          lineStyle: 'dashed',
          fontSize: 'sm',
          text: 'Y = !X',
        },
      });
      expect(pIn && pNot && pOut && pNote && pInline).toBeTruthy();
      if (!pIn || !pNot || !pOut || !pNote || !pInline) return;
      wirePinToPin(h2, pIn, 'out', pNot, 'in');
      wirePinToPin(h2, pNot, 'out', pOut, 'in');

      const pkgCheck = validateCustomIcForPackaging(
        h2.workspace.activeProject.schematic,
        normalizeCustomIcTypeId('DocInv'),
        h2.workspace.customIcRegistry,
      );
      expect(pkgCheck.ok).toBe(true);
      h2.workspace.openPackageIcModal();
      h2.workspace.setPackageIcName('DocInv');
      expect(h2.workspace.confirmPackageIc()).toBe(true);
      const icTypeId = normalizeCustomIcTypeId('DocInv');

      // Clear root schematic and instantiate DocInv
      h2.workspace.deleteComponents(
        h2.workspace.activeProject.schematic.components.map((c) => c.id),
      );
      const sw = h2.workspace.placeComponent('io_switch', pt(2, 4), {
        params: { defaultState: 1 },
      });
      const icInst = h2.workspace.placeComponent(icTypeId, pt(6, 3));
      const led = h2.workspace.placeComponent('io_led', pt(12, 4));
      expect(sw && icInst && led).toBeTruthy();
      if (!sw || !icInst || !led) return;
      wirePinToPin(h2, sw, 'out', icInst, 'X');
      wirePinToPin(h2, icInst, 'Y', led, 'in');

      expect(h2.workspace.compileDiagnostics).toEqual([]);
      expect(
        h2.workspace.lastValidNetlist?.components.some(
          (c) =>
            (c.typeId as string) === 'anno_note' || (c.typeId as string) === 'anno_inline_note',
        ),
      ).toBe(false);

      await runWorkerTicksAndPoll(h2, 3);
      expect(readLedLevel(h2.workspace, led.id)).toBe(0);
      h2.workspace.toggleSwitch(sw.id);
      await runWorkerTicksAndPoll(h2, 3);
      expect(readLedLevel(h2.workspace, led.id)).toBe(1);
    });

    it('T3-P11-06: Custom IC Peek opens read-only Modal E via canvas double-click & Inspector, and exit clears modal', async () => {
      const h = await makeHarness();
      const pIn = h.workspace.placeComponent('port_input', pt(2, 4), {
        label: 'A',
      });
      const pOut = h.workspace.placeComponent('port_output', pt(10, 4), {
        label: 'Y',
      });
      const note = h.workspace.placeComponent('anno_note', pt(4, 1), {
        label: 'PeekNote',
        params: { text: 'Internal card' },
      });
      const inlineNote = h.workspace.placeComponent('anno_inline_note', pt(1, 3), {
        label: 'PeekInline',
        params: {
          width: 12,
          height: 6,
          lineStyle: 'solid',
          fontSize: 'sm',
          text: 'Internal region',
        },
      });
      expect(pIn && pOut && note && inlineNote).toBeTruthy();
      if (!pIn || !pOut || !note || !inlineNote) return;
      wirePinToPin(h, pIn, 'out', pOut, 'in');
      h.workspace.openPackageIcModal();
      h.workspace.setPackageIcName('PeekDocs');
      expect(h.workspace.confirmPackageIc()).toBe(true);
      const icTypeId = normalizeCustomIcTypeId('PeekDocs');

      h.workspace.enterIcPeek(icTypeId);
      const { renderer, dispatchCanvasEvent } = await createInteractiveCanvasRenderer(h.workspace);
      const noteCenter = worldToScreen(5 * UNIT_PX, 2 * UNIT_PX, renderer.getCamera());

      // Double-click internal anno_note in readOnly Peek mode
      dispatchCanvasEvent('pointerdown', {
        pointerId: 1,
        button: 0,
        clientX: noteCenter.x,
        clientY: noteCenter.y,
        detail: 1,
      });
      dispatchCanvasEvent('pointerup', {
        pointerId: 1,
        button: 0,
        clientX: noteCenter.x,
        clientY: noteCenter.y,
        detail: 1,
      });
      dispatchCanvasEvent('pointerdown', {
        pointerId: 1,
        button: 0,
        clientX: noteCenter.x,
        clientY: noteCenter.y,
        detail: 2,
      });
      dispatchCanvasEvent('pointerup', {
        pointerId: 1,
        button: 0,
        clientX: noteCenter.x,
        clientY: noteCenter.y,
        detail: 2,
      });
      dispatchCanvasEvent('dblclick', {
        button: 0,
        clientX: noteCenter.x,
        clientY: noteCenter.y,
        detail: 2,
      });

      expect(h.workspace.activeModal).toBe('note-editor');
      expect(h.workspace.activeNoteComponentId).toBe(note.id);

      // Open internal anno_inline_note via Inspector action
      h.workspace.openNoteEditor(inlineNote.id);
      expect(h.workspace.activeModal).toBe('note-editor');
      expect(h.workspace.activeNoteComponentId).toBe(inlineNote.id);

      // Exiting Peek clears modal
      h.workspace.exitIcPeek();
      expect(h.workspace.activeModal).toBe('none');
      expect(h.workspace.activeNoteComponentId).toBeNull();
    });

    it('T3-P11-07: IndexedDB save/load and JSON bundle export/import roundtrip notes, tabs, newlines, and 16384 chars', async () => {
      const sharedIdbFactory = new MemoryIDBFactory();
      const h1 = await makeHarness({ sharedIdbFactory });
      const max16k = `${'Z\t'.repeat(8191)}XY`;
      expect(max16k.length).toBe(16_384);

      const pIn = h1.workspace.placeComponent('port_input', pt(2, 4), {
        label: 'I',
      });
      const pOut = h1.workspace.placeComponent('port_output', pt(8, 4), {
        label: 'O',
      });
      const icNote = h1.workspace.placeComponent('anno_note', pt(4, 1), {
        label: 'IC Note',
        params: { text: 'Inside IC\tline' },
      });
      expect(pIn && pOut && icNote).toBeTruthy();
      if (!pIn || !pOut || !icNote) return;
      wirePinToPin(h1, pIn, 'out', pOut, 'in');
      h1.workspace.openPackageIcModal();
      h1.workspace.setPackageIcName('RoundtripIc');
      expect(h1.workspace.confirmPackageIc()).toBe(true);

      const rootNote = h1.workspace.placeComponent('anno_note', pt(12, 2), {
        label: 'Max Note',
        params: { text: max16k },
      });
      const rootInline = h1.workspace.placeComponent('anno_inline_note', pt(16, 2), {
        label: 'Specs',
        params: {
          width: 20,
          height: 12,
          lineStyle: 'solid',
          fontSize: 'lg',
          text: 'Line 1\n\tIndented Line 2\nUnicode: Ω Σ ±',
        },
      });
      expect(rootNote && rootInline).toBeTruthy();
      if (!rootNote || !rootInline) return;

      expect(await h1.workspace.saveActiveProject()).toBe(true);
      const savedId = h1.workspace.activeProject.id;
      const exported = await h1.workspace.exportProjectBundle(savedId);
      expect(exported).not.toBeNull();
      if (!exported) return;

      // Load from IndexedDB in second harness
      const h2 = await makeHarness({ sharedIdbFactory });
      await h2.workspace.requestOpenProject(savedId);
      const idbNote = findComponentByLabel(
        h2.workspace.activeProject.schematic,
        'Max Note',
        'anno_note',
      );
      const idbInline = findComponentByLabel(
        h2.workspace.activeProject.schematic,
        'Specs',
        'anno_inline_note',
      );
      expect(idbNote.params.text).toBe(max16k);
      expect(idbInline.params).toEqual({
        width: 20,
        height: 12,
        lineStyle: 'solid',
        fontSize: 'lg',
        text: 'Line 1\n\tIndented Line 2\nUnicode: Ω Σ ±',
      });
      expect(h2.workspace.activeProject.customIcs[0]?.schematic.components).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            typeId: 'anno_note',
            label: 'IC Note',
            params: { text: 'Inside IC\tline' },
          }),
        ]),
      );

      // Import exported JSON into fresh workspace
      const h3 = await makeHarness();
      await h3.workspace.requestImportBundle(exported.jsonText);
      const jsonInline = findComponentByLabel(
        h3.workspace.activeProject.schematic,
        'Specs',
        'anno_inline_note',
      );
      expect(jsonInline.params.text).toBe('Line 1\n\tIndented Line 2\nUnicode: Ω Σ ±');
    });

    it('T3-P11-08: placing, editing, and resizing notes while simulation runs preserves live counter state', async () => {
      const h = await makeHarness();
      const clk = h.workspace.placeComponent('io_clock', pt(2, 6), {
        params: { halfPeriodTicks: 1 },
      });
      const ctr = h.workspace.placeComponent('seq_counter_8', pt(6, 4));
      const scope = h.workspace.placeComponent('io_scope_8', pt(12, 4));
      expect(clk && ctr && scope).toBeTruthy();
      if (!clk || !ctr || !scope) return;
      wirePinToPin(h, clk, 'out', ctr, 'clk');
      wireBitBus(h, ctr, 'q', scope, 'in', 8);

      await runWorkerTicksAndPoll(h, 6);
      const countBefore = readScopeByte(h.workspace, scope.id);
      expect(countBefore).toBeGreaterThan(0);

      // Place anno_note, edit anno_inline_note, resize while preserving simulation state
      const note = h.workspace.placeComponent('anno_note', pt(20, 2), {
        params: { text: 'Live note' },
      });
      const inlineNote = h.workspace.placeComponent('anno_inline_note', pt(1, 1), {
        params: {
          width: 16,
          height: 14,
          lineStyle: 'dashed',
          fontSize: 'sm',
          text: 'Counter',
        },
      });
      expect(note && inlineNote).toBeTruthy();
      if (!note || !inlineNote) return;

      h.workspace.updateComponentProps(inlineNote.id, {
        params: { width: 18, height: 15, text: 'Counter running' },
      });
      await runWorkerTicksAndPoll(h, 4);
      const countAfter = readScopeByte(h.workspace, scope.id);
      expect(countAfter).toBeGreaterThan(countBefore);
    });

    it('T3-P11-09: mixed multi-select Rotate, Move, Delete, and Undo preserves atomic integrity and 0 deg note lock', async () => {
      const h = await makeHarness();
      const gate = h.workspace.placeComponent('gate_and', pt(2, 2));
      const note = h.workspace.placeComponent('anno_note', pt(8, 2), {
        params: { text: 'M' },
      });
      const inlineNote = h.workspace.placeComponent('anno_inline_note', pt(12, 2));
      expect(gate && note && inlineNote).toBeTruthy();
      if (!gate || !note || !inlineNote) return;

      h.workspace.selectComponents([gate.id, note.id, inlineNote.id]);
      h.workspace.rotateComponents([gate.id, note.id, inlineNote.id], 90);
      expect(
        h.workspace.activeProject.schematic.components.find((c) => c.id === gate.id)?.rotation,
      ).toBe(90);
      expect(
        h.workspace.activeProject.schematic.components.find((c) => c.id === note.id)?.rotation,
      ).toBe(0);
      expect(
        h.workspace.activeProject.schematic.components.find((c) => c.id === inlineNote.id)
          ?.rotation,
      ).toBe(0);

      h.workspace.moveComponents([gate.id, note.id, inlineNote.id], 3, 2);
      expect(h.workspace.activeProject.schematic.components.find((c) => c.id === note.id)?.x).toBe(
        11,
      );
      expect(
        h.workspace.activeProject.schematic.components.find((c) => c.id === inlineNote.id)?.y,
      ).toBe(4);

      h.workspace.deleteSelected();
      expect(h.workspace.activeProject.schematic.components).toHaveLength(0);

      expect(h.workspace.undo()).toBe(true);
      expect(h.workspace.activeProject.schematic.components).toHaveLength(3);
      expect(h.workspace.undo()).toBe(true);
      expect(h.workspace.activeProject.schematic.components.find((c) => c.id === note.id)?.x).toBe(
        8,
      );
    });

    it('T3-P11-10: opening NoteEditorModal on dirty workspace then loading sample resets modal cleanly', async () => {
      const h = await makeHarness();
      const note = h.workspace.placeComponent('anno_note', pt(2, 2), {
        label: 'Dirty',
        params: { text: 'Unsaved note' },
      });
      expect(note).not.toBeNull();
      if (!note) return;
      expect(h.workspace.isDirty).toBe(true);
      h.workspace.openNoteEditor(note.id);
      expect(h.workspace.activeModal).toBe('note-editor');

      // Request sample load -> triggers pendingUnsavedAction -> discard -> loads cleanly
      await h.workspace.loadSamplesManifest();
      const aluEntry = h.workspace.samplesList.find((s) => s.id === 'simple-8-bit-alu');
      expect(aluEntry).toBeDefined();
      if (!aluEntry) return;
      await h.workspace.requestLoadSample(aluEntry);
      expect(h.workspace.pendingUnsavedAction?.type).toBe('load-sample');
      await h.workspace.resolvePendingUnsavedAction('discard');
      await h.workspace.waitForWorkerSync();

      expect(h.workspace.activeModal).toBe('none');
      expect(h.workspace.activeNoteComponentId).toBeNull();
      expect(h.workspace.activeProject.title).toBe('Simple 8-Bit ALU');
    });

    it('T3-P11-11: notes are non-pinnable and screen-first pinned HUD card beats overlapping anno_inline_note on click', async () => {
      expect(isPinnableIoType('anno_note')).toBe(false);
      expect(isPinnableIoType('anno_inline_note')).toBe(false);

      const h = await makeHarness();
      const note = h.workspace.placeComponent('anno_note', pt(2, 2));
      const inlineNote = h.workspace.placeComponent('anno_inline_note', pt(0, 0), {
        label: 'Under HUD',
        params: {
          width: 60,
          height: 40,
          lineStyle: 'solid',
          fontSize: 'sm',
          text: 'Large frame',
        },
      });
      const led = h.workspace.placeComponent('io_led', pt(6, 6), {
        label: 'HUD_LED',
        params: { color: 'green', pinned: true },
      });
      expect(note && inlineNote && led).toBeTruthy();
      if (!note || !inlineNote || !led) return;

      h.workspace.updateComponentProps(note.id, { params: { pinned: true } });
      h.workspace.updateComponentProps(inlineNote.id, {
        params: { pinned: true },
      });
      expect(
        h.workspace.activeProject.schematic.components.find((c) => c.id === note.id)?.params.pinned,
      ).toBeUndefined();
      expect(
        h.workspace.activeProject.schematic.components.find((c) => c.id === inlineNote.id)?.params
          .pinned,
      ).toBeUndefined();

      const viewport = { width: 1000, height: 700 };
      const camera = { panX: 0, panY: 0, zoom: 1.0 };
      const hudLayout = computePinnedHudLayout(
        h.workspace.activeProject.schematic.components,
        viewport,
        true,
      );
      expect(hudLayout.cards).toHaveLength(1);
      const card = hudLayout.cards[0];
      expect(card).toBeDefined();
      if (!card) return;
      const hit = hitTestCanvasPoint(
        card.cardCenterX,
        card.cardCenterY,
        h.workspace.activeProject.schematic,
        camera.zoom,
        h.workspace.customIcRegistry,
        {
          hud: { camera, viewport, pinnedEnabled: true },
        },
      );
      expect(hit?.kind).toBe('hud-component');
      if (hit?.kind === 'hud-component') {
        expect(hit.component.id).toBe(led.id);
      }
    });

    it('T3-P11-12: NoteEditorModal and MemoryDetailModal transitions are mutually exclusive', async () => {
      const h = await makeHarness();
      const note = h.workspace.placeComponent('anno_note', pt(2, 2), {
        params: { text: 'Note' },
      });
      const mem = h.workspace.placeComponent('mem_rw_64k', pt(10, 2));
      expect(note && mem).toBeTruthy();
      if (!note || !mem) return;

      h.workspace.openNoteEditor(note.id);
      expect(h.workspace.activeModal).toBe('note-editor');
      expect(h.workspace.activeNoteComponentId).toBe(note.id);
      expect(h.workspace.activeMemoryComponentId).toBeNull();

      h.workspace.openMemoryDetail(mem.id);
      expect(h.workspace.activeModal).toBe('memory-detail');
      expect(h.workspace.activeMemoryComponentId).toBe(mem.id);
      expect(h.workspace.activeNoteComponentId).toBeNull();

      h.workspace.openNoteEditor(note.id);
      expect(h.workspace.activeModal).toBe('note-editor');
      expect(h.workspace.activeNoteComponentId).toBe(note.id);
      expect(h.workspace.activeMemoryComponentId).toBeNull();
    });

    it('T3-P11-13: SchematicScene deterministically disposes mask and TextStyle across repeated inline note edits, delete, undo, and destroy', async () => {
      const h = await makeHarness();
      const inlineNote = h.workspace.placeComponent('anno_inline_note', pt(2, 2), {
        label: 'Lifecycle',
        params: {
          width: 10,
          height: 6,
          lineStyle: 'dashed',
          fontSize: 'sm',
          text: 'v0',
        },
      });
      expect(inlineNote).not.toBeNull();
      if (!inlineNote) return;

      const { scene } = createSceneHarness();
      const sync = () =>
        scene.syncState(makeSceneInput(h.workspace.activeProject.schematic.components));
      sync();

      const sizes = ['sm', 'md', 'lg', 'sm', 'md'] as const;
      for (let i = 0; i < 5; i++) {
        h.workspace.updateComponentProps(inlineNote.id, {
          params: {
            width: 10 + i,
            height: 6 + i,
            fontSize: sizes[i] ?? 'sm',
            text: `Revision ${i + 1}\nLine 2`,
          },
        });
        sync();
      }
      const beforeDeleteText = findTextInstances(scene.annotationBackLayer).find((t) =>
        t.text.startsWith('Revision 5'),
      );
      expect(beforeDeleteText).toBeDefined();
      expect(beforeDeleteText?.mask).not.toBeNull();

      h.workspace.deleteComponents([inlineNote.id]);
      sync();
      expect(scene.annotationBackLayer.children).toHaveLength(0);
      expect(beforeDeleteText?.destroyed).toBe(true);
      expect(beforeDeleteText?.mask ?? null).toBeNull();

      expect(h.workspace.undo()).toBe(true);
      sync();
      expect(scene.annotationBackLayer.children).toHaveLength(1);
      const restoredText = findTextInstances(scene.annotationBackLayer).find((t) =>
        t.text.startsWith('Revision 5'),
      );
      expect(restoredText?.mask).not.toBeNull();

      scene.destroy();
      expect(restoredText?.destroyed).toBe(true);
      expect(restoredText?.mask ?? null).toBeNull();
    });

    it('T3-P11-14: SAMPLE-07 resized Opcode Note + pinned Result HUD + 25% zoom LOD + live OP=1 poke', async () => {
      const h = await makeHarness();
      await loadSampleViaPicker(h, 'simple-8-bit-alu');

      const opcodeNote = h.workspace.activeProject.schematic.components.find(
        (c) => c.id === 4 && c.typeId === 'anno_inline_note',
      );
      const resultScope = findComponentByLabel(
        h.workspace.activeProject.schematic,
        'Result',
        'io_scope_8',
      );
      const opcode = findComponentByLabel(
        h.workspace.activeProject.schematic,
        'Opcode [2:0]',
        'io_input_8',
      );
      expect(opcodeNote).toBeDefined();
      if (!opcodeNote) return;

      h.workspace.updateComponentProps(opcodeNote.id, {
        params: { width: 22, height: 12, fontSize: 'md' },
      });
      h.workspace.updateComponentProps(resultScope.id, {
        params: { pinned: true },
      });
      h.workspace.clearSelection();
      h.workspace.setZoomPercent(25);

      const { renderer, stage } = await createInteractiveCanvasRenderer(h.workspace);
      const layers = getWorldLayers(stage);
      const opcodeTexts = layers.annotationBackLayer
        ? findTextInstances(layers.annotationBackLayer)
        : [];
      // At 25% zoom (< 0.35), unselected opcode note text hides
      expect(opcodeTexts.length).toBeGreaterThan(0);
      for (const t of opcodeTexts) {
        expect(t.visible).toBe(false);
      }

      // Poke OP=1 (5 - 3 = 2) and verify pinned HUD stays visible and reads 2
      h.workspace.pokeByteInput(opcode.id, 1);
      await runWorkerTicksAndPoll(h, 1);
      renderer.updateLiveSignals({
        nodeStates: h.workspace.nodeStates,
        activeNodeCount: h.workspace.telemetry.activeNodeCount,
        heldButtons: h.workspace.heldButtons,
        getPendingSwitchLevel: h.workspace.getPendingSwitchLevel,
        getPendingByteInput: h.workspace.getPendingByteInput,
      });

      expect(readScopeByte(h.workspace, resultScope.id)).toBe(2);
      const hudLayer = stage.children?.[2];
      expect(hudLayer?.visible).toBe(true);
      expect(collectDisplayTexts(hudLayer ?? {})).toContain('2');
    });
  });

  // =========================================================================
  // TIER 4: Real-World Application Scenarios (7 workflows)
  // =========================================================================
  describe('Tier 4 — Real-World Application Scenarios', () => {
    it('T4-P11-01: ALU Sampler end-to-end exploration, Modal E inspect via Esc, 5-opcode simulation, and Reset', async () => {
      const h = await makeHarness();
      await loadSampleViaPicker(h, 'simple-8-bit-alu');
      const schematic = h.workspace.activeProject.schematic;
      const opcodeNote = schematic.components.find(
        (c) => c.id === 4 && c.typeId === 'anno_inline_note',
      );
      expect(opcodeNote).toBeDefined();
      if (!opcodeNote) return;

      const { renderer, dispatchCanvasEvent } = await createInteractiveCanvasRenderer(h.workspace);
      const bodyRect = getInlineNoteBodyHitRect(opcodeNote);
      expect(bodyRect).not.toBeNull();
      if (!bodyRect) return;
      const clickPos = worldToScreen(
        (bodyRect.minX + bodyRect.maxX) / 2,
        (bodyRect.minY + bodyRect.maxY) / 2,
        renderer.getCamera(),
      );
      dispatchCanvasEvent('pointerdown', {
        pointerId: 1,
        button: 0,
        clientX: clickPos.x,
        clientY: clickPos.y,
        detail: 2,
      });
      dispatchCanvasEvent('pointerup', {
        pointerId: 1,
        button: 0,
        clientX: clickPos.x,
        clientY: clickPos.y,
        detail: 2,
      });
      expect(h.workspace.activeModal).toBe('note-editor');
      expect(h.workspace.activeNoteComponentId).toBe(opcodeNote.id);

      h.dispatchKeydown({ key: 'Escape', targetTagName: 'TEXTAREA' });
      expect(h.workspace.activeModal).toBe('none');
      expect(h.workspace.isDirty).toBe(false);

      const opA = findComponentByLabel(schematic, 'Operand A', 'io_input_8');
      const opB = findComponentByLabel(schematic, 'Operand B', 'io_input_8');
      const opcode = findComponentByLabel(schematic, 'Opcode [2:0]', 'io_input_8');
      const resultScope = findComponentByLabel(schematic, 'Result', 'io_scope_8');

      const sequence: ReadonlyArray<{
        readonly op: number;
        readonly a: number;
        readonly b: number;
        readonly expected: number;
      }> = [
        { op: 0, a: 10, b: 15, expected: 25 }, // ADD
        { op: 1, a: 25, b: 10, expected: 15 }, // SUB
        { op: 2, a: 0x80, b: 0, expected: 0x01 }, // ROL
        { op: 6, a: 0xf0, b: 0x0f, expected: 0xff }, // XOR
        { op: 7, a: 0x01, b: 0, expected: 0xff }, // NEG
      ];
      for (const step of sequence) {
        h.workspace.pokeByteInput(opcode.id, step.op);
        h.workspace.pokeByteInput(opA.id, step.a);
        h.workspace.pokeByteInput(opB.id, step.b);
        await runWorkerTicksAndPoll(h, 1);
        expect(readScopeByte(h.workspace, resultScope.id)).toBe(step.expected);
      }

      await h.workspace.reset();
      await h.workspace.waitForWorkerSync();
      await runWorkerTicksAndPoll(h, 1);
      expect(readScopeByte(h.workspace, resultScope.id)).toBe(8);
    });

    it('T4-P11-02: documented multi-stage sequential circuit (Clock -> Counter -> Adder -> Scope) framed with notes', async () => {
      const h = await makeHarness();
      const stageDoc = h.workspace.placeComponent('anno_inline_note', pt(1, 2), {
        label: 'Stage 1: Synchronous Counter',
        params: {
          width: 16,
          height: 14,
          lineStyle: 'solid',
          fontSize: 'sm',
          text: 'Clock half-period = 1 tick\nCounter increments on rising edge',
        },
      });
      const clk = h.workspace.placeComponent('io_clock', pt(2, 6), {
        label: 'SYS_CLK',
        params: { halfPeriodTicks: 2 },
      });
      const ctr = h.workspace.placeComponent('seq_counter_8', pt(6, 4), {
        label: 'CNT',
      });
      const constB = h.workspace.placeComponent('io_input_8', pt(6, 16), {
        label: 'OFFSET',
        params: { value: 5, radix: 'dec' },
      });
      const adder = h.workspace.placeComponent('arith_adder_8', pt(18, 4), {
        label: 'ADD5',
      });
      const scope = h.workspace.placeComponent('io_scope_8', pt(30, 9), {
        label: 'OUT',
      });
      const checklist = h.workspace.placeComponent('anno_note', pt(30, 20), {
        label: 'Checklist',
        params: { text: '1. Verify zero warnings\n2. Confirm OUT == CNT + 5' },
      });
      expect(stageDoc && clk && ctr && constB && adder && scope && checklist).toBeTruthy();
      if (!stageDoc || !clk || !ctr || !constB || !adder || !scope || !checklist) return;

      wirePinToPin(h, clk, 'out', ctr, 'clk');
      wireBitBus(h, ctr, 'q', adder, 'a', 8);
      wireBitBus(h, constB, 'out', adder, 'b', 8);
      wireBitBus(h, adder, 'sum', scope, 'in', 8);

      expect(h.workspace.compileDiagnostics).toEqual([]);
      assertZeroPinCrossingsAndOverlaps(h);

      await runWorkerTicksAndPoll(h, 20);
      const qPins = h.workspace.getComponentPinStates(ctr.id);
      let cntVal = 0;
      for (let b = 0; b < 8; b++) {
        if (qPins[`q${b}`] === 1) cntVal |= 1 << b;
      }
      expect(cntVal).toBeGreaterThan(0);
      expect(readScopeByte(h.workspace, scope.id)).toBe((cntVal + 5) & 0xff);
    });

    it('T4-P11-03: Custom IC HalfAdder with internal anno_note & anno_inline_note, 2 instances truth table, and Peek inspection', async () => {
      const h = await makeHarness();
      const portA = h.workspace.placeComponent('port_input', pt(2, 2), {
        label: 'A',
      });
      const portB = h.workspace.placeComponent('port_input', pt(2, 6), {
        label: 'B',
      });
      const xorGate = h.workspace.placeComponent('gate_xor', pt(10, 3), {
        label: 'XOR1',
      });
      const andGate = h.workspace.placeComponent('gate_and', pt(10, 9), {
        label: 'AND1',
      });
      const portSum = h.workspace.placeComponent('port_output', pt(18, 3), {
        label: 'SUM',
      });
      const portCarry = h.workspace.placeComponent('port_output', pt(18, 9), {
        label: 'CARRY',
      });
      const truthNote = h.workspace.placeComponent('anno_note', pt(22, 2), {
        label: 'Truth Table',
        params: { text: '00->00\n01->10\n10->10\n11->01' },
      });
      const summaryInline = h.workspace.placeComponent('anno_inline_note', pt(1, 13), {
        label: 'HalfAdder Spec',
        params: {
          width: 20,
          height: 6,
          lineStyle: 'dashed',
          fontSize: 'sm',
          text: 'SUM = A ^ B\nCARRY = A & B',
        },
      });
      expect(
        portA && portB && xorGate && andGate && portSum && portCarry && truthNote && summaryInline,
      ).toBeTruthy();
      if (
        !portA ||
        !portB ||
        !xorGate ||
        !andGate ||
        !portSum ||
        !portCarry ||
        !truthNote ||
        !summaryInline
      ) {
        return;
      }

      // Wire A(4,3) -> xor.a(10,3) and and.a(10,9) via x=6
      h.workspace.commitWireRoute([pt(4, 3), pt(10, 3)]);
      h.workspace.commitWireRoute([pt(6, 3), pt(6, 9), pt(10, 9)]);
      // Wire B(4,7) -> xor.b(10,5) and and.b(10,11) via x=8
      h.workspace.commitWireRoute([pt(4, 7), pt(8, 7), pt(8, 5), pt(10, 5)]);
      h.workspace.commitWireRoute([pt(8, 7), pt(8, 11), pt(10, 11)]);
      // Outputs
      wirePinToPin(h, xorGate, 'out', portSum, 'in');
      wirePinToPin(h, andGate, 'out', portCarry, 'in');

      h.workspace.openPackageIcModal();
      h.workspace.setPackageIcName('HalfAdder');
      expect(h.workspace.confirmPackageIc()).toBe(true);
      const icTypeId = normalizeCustomIcTypeId('HalfAdder');

      // Clear root schematic and instantiate 2 HalfAdder copies
      h.workspace.deleteComponents(h.workspace.activeProject.schematic.components.map((c) => c.id));

      const swA1 = h.workspace.placeComponent('io_switch', pt(2, 2));
      const swB1 = h.workspace.placeComponent('io_switch', pt(2, 6));
      const ha1 = h.workspace.placeComponent(icTypeId, pt(8, 2));
      const ledSum1 = h.workspace.placeComponent('io_led', pt(16, 2));
      const ledCar1 = h.workspace.placeComponent('io_led', pt(16, 6));

      const swA2 = h.workspace.placeComponent('io_switch', pt(2, 12));
      const swB2 = h.workspace.placeComponent('io_switch', pt(2, 16));
      const ha2 = h.workspace.placeComponent(icTypeId, pt(8, 12));
      const ledSum2 = h.workspace.placeComponent('io_led', pt(16, 12));
      const ledCar2 = h.workspace.placeComponent('io_led', pt(16, 16));
      expect(
        swA1 && swB1 && ha1 && ledSum1 && ledCar1 && swA2 && swB2 && ha2 && ledSum2 && ledCar2,
      ).toBeTruthy();
      if (
        !swA1 ||
        !swB1 ||
        !ha1 ||
        !ledSum1 ||
        !ledCar1 ||
        !swA2 ||
        !swB2 ||
        !ha2 ||
        !ledSum2 ||
        !ledCar2
      ) {
        return;
      }

      wirePinToPin(h, swA1, 'out', ha1, 'A', 2);
      wirePinToPin(h, swB1, 'out', ha1, 'B', 3);
      wirePinToPin(h, ha1, 'SUM', ledSum1, 'in', 2);
      wirePinToPin(h, ha1, 'CARRY', ledCar1, 'in', 3);

      wirePinToPin(h, swA2, 'out', ha2, 'A', 2);
      wirePinToPin(h, swB2, 'out', ha2, 'B', 3);
      wirePinToPin(h, ha2, 'SUM', ledSum2, 'in', 2);
      wirePinToPin(h, ha2, 'CARRY', ledCar2, 'in', 3);

      expect(h.workspace.compileDiagnostics).toEqual([]);

      // Test all 4 truth table rows across ha1 (00, 10, 11, 01) and ha2 (01, 11)
      await runWorkerTicksAndPoll(h, 4);
      expect(readLedLevel(h.workspace, ledSum1.id)).toBe(0);
      expect(readLedLevel(h.workspace, ledCar1.id)).toBe(0);

      h.workspace.toggleSwitch(swA1.id); // 10 -> SUM=1, CARRY=0
      h.workspace.toggleSwitch(swB2.id); // 01 -> SUM=1, CARRY=0
      await runWorkerTicksAndPoll(h, 4);
      expect(readLedLevel(h.workspace, ledSum1.id)).toBe(1);
      expect(readLedLevel(h.workspace, ledCar1.id)).toBe(0);
      expect(readLedLevel(h.workspace, ledSum2.id)).toBe(1);
      expect(readLedLevel(h.workspace, ledCar2.id)).toBe(0);

      h.workspace.toggleSwitch(swB1.id); // 11 -> SUM=0, CARRY=1
      await runWorkerTicksAndPoll(h, 4);
      expect(readLedLevel(h.workspace, ledSum1.id)).toBe(0);
      expect(readLedLevel(h.workspace, ledCar1.id)).toBe(1);

      h.workspace.toggleSwitch(swA1.id); // 01 -> SUM=1, CARRY=0
      await runWorkerTicksAndPoll(h, 4);
      expect(readLedLevel(h.workspace, ledSum1.id)).toBe(1);
      expect(readLedLevel(h.workspace, ledCar1.id)).toBe(0);

      // Peek HalfAdder and inspect both internal notes read-only
      h.workspace.enterIcPeek(icTypeId);
      expect(h.workspace.activePeekIc?.name).toBe('HalfAdder');
      h.workspace.openNoteEditor(truthNote.id);
      expect(h.workspace.activeModal).toBe('note-editor');
      h.workspace.updateComponentProps(truthNote.id, {
        params: { text: 'Blocked' },
      });
      expect(
        h.workspace.activePeekIc?.schematic.components.find((c) => c.id === truthNote.id)?.params
          .text,
      ).toBe('00->00\n01->10\n10->10\n11->01');
      h.workspace.openNoteEditor(summaryInline.id);
      expect(h.workspace.activeNoteComponentId).toBe(summaryInline.id);
      h.workspace.exitIcPeek();
      expect(h.workspace.activeModal).toBe('none');
    });

    it('T4-P11-04: project export, clean import into fresh workspace, Ctrl+Enter re-edit, undo, and re-save', async () => {
      const sharedIdbFactory = new MemoryIDBFactory();
      const h1 = await makeHarness({ sharedIdbFactory });
      h1.workspace.renameProject('Annotated Lifecycle');

      const pIn = h1.workspace.placeComponent('port_input', pt(2, 2), {
        label: 'IN',
      });
      const pOut = h1.workspace.placeComponent('port_output', pt(6, 2), {
        label: 'OUT',
      });
      const icNote = h1.workspace.placeComponent('anno_note', pt(4, 4), {
        label: 'ICDoc',
        params: { text: 'Pass-through\tbuffer' },
      });
      expect(pIn && pOut && icNote).toBeTruthy();
      if (!pIn || !pOut || !icNote) return;
      wirePinToPin(h1, pIn, 'out', pOut, 'in');
      h1.workspace.openPackageIcModal();
      h1.workspace.setPackageIcName('BufDoc');
      expect(h1.workspace.confirmPackageIc()).toBe(true);

      const note = h1.workspace.placeComponent('anno_note', pt(10, 2), {
        label: 'Unicode Note',
        params: { text: 'Line1\tCol2\nSignal: Δt ≥ 1ns' },
      });
      const inlineNote = h1.workspace.placeComponent('anno_inline_note', pt(14, 2), {
        label: '',
        params: {
          width: 14,
          height: 8,
          lineStyle: 'solid',
          fontSize: 'lg',
          text: 'Headerless solid lg note',
        },
      });
      expect(note && inlineNote).toBeTruthy();
      if (!note || !inlineNote) return;

      expect(await h1.workspace.saveActiveProject()).toBe(true);
      const bundle = await h1.workspace.exportProjectBundle();
      expect(bundle).not.toBeNull();
      if (!bundle) return;

      // Clean import into second workspace
      const h2 = await makeHarness({
        sharedIdbFactory: new MemoryIDBFactory(),
      });
      await h2.workspace.requestImportBundle(bundle.jsonText);
      const impNote = findComponentByLabel(
        h2.workspace.activeProject.schematic,
        'Unicode Note',
        'anno_note',
      );
      const impInline = h2.workspace.activeProject.schematic.components.find(
        (c) => c.typeId === 'anno_inline_note',
      );
      expect(impNote.params.text).toBe('Line1\tCol2\nSignal: Δt ≥ 1ns');
      expect(impInline?.label).toBe('');
      expect(impInline?.params).toEqual({
        width: 14,
        height: 8,
        lineStyle: 'solid',
        fontSize: 'lg',
        text: 'Headerless solid lg note',
      });

      // Re-edit, undo, and re-save
      h2.workspace.openNoteEditor(impNote.id);
      h2.workspace.updateComponentProps(impNote.id, {
        params: { text: 'Edited v2' },
      });
      h2.workspace.closeModal();
      expect(
        h2.workspace.activeProject.schematic.components.find((c) => c.id === impNote.id)?.params
          .text,
      ).toBe('Edited v2');
      expect(h2.workspace.undo()).toBe(true);
      expect(
        h2.workspace.activeProject.schematic.components.find((c) => c.id === impNote.id)?.params
          .text,
      ).toBe('Line1\tCol2\nSignal: Δt ≥ 1ns');
      expect(await h2.workspace.saveActiveProject()).toBe(true);
    });

    it('T4-P11-05: live-running simulation continuity across 16384-char note edit, 3x resize, style/font changes, and Undo/Redo', async () => {
      const h = await makeHarness();
      const sw = h.workspace.placeComponent('io_switch', pt(2, 4), {
        params: { defaultState: 1 },
      });
      const clk = h.workspace.placeComponent('io_clock', pt(2, 8), {
        params: { halfPeriodTicks: 1 },
      });
      const fft = h.workspace.placeComponent('ff_t', pt(8, 4));
      const led = h.workspace.placeComponent('io_led', pt(14, 4));
      expect(sw && clk && fft && led).toBeTruthy();
      if (!sw || !clk || !fft || !led) return;
      wirePinToPin(h, sw, 'out', fft, 't');
      wirePinToPin(h, clk, 'out', fft, 'clk');
      wirePinToPin(h, fft, 'q', led, 'in');

      await runWorkerTicksAndPoll(h, 4);
      const qBefore = readLedLevel(h.workspace, led.id);

      const note = h.workspace.placeComponent('anno_note', pt(20, 2));
      expect(note).not.toBeNull();
      if (!note) return;
      const hugeText = 'M'.repeat(16_384);
      h.workspace.updateComponentProps(note.id, { params: { text: hugeText } });

      const inlineNote = h.workspace.placeComponent('anno_inline_note', pt(1, 1));
      expect(inlineNote).not.toBeNull();
      if (!inlineNote) return;

      for (const dim of [
        { width: 12, height: 8 },
        { width: 16, height: 10 },
        { width: 20, height: 12 },
      ]) {
        h.workspace.updateComponentProps(inlineNote.id, { params: dim });
      }
      h.workspace.updateComponentProps(inlineNote.id, {
        params: { lineStyle: 'solid', fontSize: 'lg' },
      });

      // Undo/redo stress while preserving live flip-flop toggle
      expect(h.workspace.undo()).toBe(true);
      expect(h.workspace.undo()).toBe(true);
      expect(h.workspace.redo()).toBe(true);
      expect(
        h.workspace.activeProject.schematic.components.find((c) => c.id === inlineNote.id)?.params
          .width,
      ).toBe(20);

      // Advance 2 ticks (1 full clock toggle) -> Q toggles cleanly
      await runWorkerTicksAndPoll(h, 2);
      const qAfter = readLedLevel(h.workspace, led.id);
      expect(qAfter).toBe(qBefore === 1 ? 0 : 1);
    });

    it('T4-P11-06: zoom LOD, pan, and corner-HUD workflow with 30x20 framing inline note and pinned scope', async () => {
      const h = await makeHarness();
      const bigInline = h.workspace.placeComponent('anno_inline_note', pt(0, 0), {
        label: 'Architecture Overview',
        params: {
          width: 30,
          height: 20,
          lineStyle: 'solid',
          fontSize: 'md',
          text: 'Datapath section\nControl section',
        },
      });
      const note = h.workspace.placeComponent('anno_note', pt(4, 10), {
        label: 'Clock Spec',
        params: { text: '10 Hz nominal' },
      });
      const scope = h.workspace.placeComponent('io_scope_8', pt(18, 6), {
        label: 'BUS',
        params: { pinned: true, radix: 'hex' },
      });
      expect(bigInline && note && scope).toBeTruthy();
      if (!bigInline || !note || !scope) return;

      const { stage, syncFromWorkspace } = await createInteractiveCanvasRenderer(h.workspace);
      h.workspace.clearSelection();
      h.workspace.setZoomPercent(20);
      syncFromWorkspace();

      const layers = getWorldLayers(stage);
      const backTexts = layers.annotationBackLayer
        ? findTextInstances(layers.annotationBackLayer)
        : [];
      const noteCaption = layers.labelLayer
        ? findTextInstances(layers.labelLayer).find((t) => t.text === 'Clock Spec')
        : undefined;
      expect(noteCaption).toBeDefined();
      for (const t of backTexts) expect(t.visible).toBe(false);
      expect(noteCaption?.visible).toBe(false);

      // Selecting bigInline at 20% shows its header & body text while HUD stays visible
      h.workspace.selectComponents([bigInline.id]);
      syncFromWorkspace();
      const selectedBackTexts = layers.annotationBackLayer
        ? findTextInstances(layers.annotationBackLayer)
        : [];
      expect(selectedBackTexts.length).toBeGreaterThan(0);
      for (const t of selectedBackTexts) expect(t.visible).toBe(true);
      const hudLayer = stage.children?.[2];
      expect(hudLayer?.visible).toBe(true);

      // Zooming back to 100% restores all unselected text
      h.workspace.clearSelection();
      h.workspace.setZoomPercent(100);
      syncFromWorkspace();
      const restoredBackTexts = layers.annotationBackLayer
        ? findTextInstances(layers.annotationBackLayer)
        : [];
      const restoredCaption = layers.labelLayer
        ? findTextInstances(layers.labelLayer).find((t) => t.text === 'Clock Spec')
        : undefined;
      expect(restoredBackTexts.length).toBeGreaterThan(0);
      for (const t of restoredBackTexts) expect(t.visible).toBe(true);
      expect(restoredCaption?.visible).toBe(true);
    });

    it('T4-P11-07: keyboard-only accessibility & modal cancellation vs Ctrl+Enter commit workflow', async () => {
      expect(NoteEditorModalRaw).toContain('setupModalFocus');
      expect(NoteEditorModalRaw).toContain('trapModalTabKey');
      expect(NoteEditorModalRaw).toContain('aria-modal="true"');

      const h = await makeHarness();
      const note = h.workspace.placeComponent('anno_note', pt(3, 3), {
        label: 'A11y',
        params: { text: 'Initial' },
      });
      expect(note).not.toBeNull();
      if (!note) return;
      await h.workspace.saveActiveProject();
      expect(h.workspace.isDirty).toBe(false);

      // Open Modal E, cancel with Escape -> 0 undo entries pushed and note unchanged
      h.workspace.openNoteEditor(note.id);
      expect(h.workspace.activeModal).toBe('note-editor');
      const escRes = h.dispatchKeydown({
        key: 'Escape',
        targetTagName: 'TEXTAREA',
      });
      expect(escRes.handled).toBe(true);
      expect(h.workspace.activeModal).toBe('none');
      expect(h.workspace.isDirty).toBe(false);

      // Reopen, commit multiline text (Ctrl+Enter in NoteEditorModal commits normalized text)
      h.workspace.openNoteEditor(note.id);
      h.workspace.updateComponentProps(note.id, {
        label: 'A11y Updated',
        params: { text: 'Line 1\nLine 2\nLine 3' },
      });
      h.workspace.closeModal();

      expect(h.workspace.activeModal).toBe('none');
      expect(h.workspace.isDirty).toBe(true);
      expect(h.workspace.canUndo).toBe(true);
      const saved = h.workspace.activeProject.schematic.components.find((c) => c.id === note.id);
      expect(saved?.label).toBe('A11y Updated');
      expect(saved?.params.text).toBe('Line 1\nLine 2\nLine 3');
    });
  });

  // =========================================================================
  // Tier 5 — Adversarial Coverage Hardening
  // =========================================================================
  describe('Tier 5 — Adversarial Coverage Hardening', () => {
    it('T5-P11-01: global keyboard shortcut suppression & Escape handling while NoteEditorModal is open', async () => {
      const h = await makeHarness();
      const gate = h.workspace.placeComponent('gate_and', pt(2, 2));
      const note = h.workspace.placeComponent('anno_note', pt(8, 2), {
        label: 'Guard Note',
        params: { text: 'Initial body' },
      });
      expect(gate && note).toBeTruthy();
      if (!gate || !note) return;

      h.workspace.selectComponents([note.id]);
      const initialCompCount = h.workspace.activeProject.schematic.components.length;
      const initialPinnedEnabled = h.workspace.preferences.pinnedEnabled;

      h.workspace.openNoteEditor(note.id);
      expect(h.workspace.activeModal).toBe('note-editor');
      expect(h.workspace.activeNoteComponentId).toBe(note.id);

      const blockedKeys: Array<{
        readonly key: string;
        readonly code?: string;
        readonly ctrlKey?: boolean;
      }> = [
        { key: 'Delete' },
        { key: 'Backspace' },
        { key: 'r' },
        { key: 'w' },
        { key: 'v' },
        { key: 'f' },
        { key: 'p' },
        { key: ' ', code: 'Space' },
        { key: 'z', ctrlKey: true },
        { key: 'y', ctrlKey: true },
        { key: 'd', ctrlKey: true },
        { key: 's', ctrlKey: true },
      ];

      for (const tag of ['TEXTAREA', 'INPUT', 'BUTTON'] as const) {
        for (const k of blockedKeys) {
          const res = h.dispatchKeydown({
            key: k.key,
            ...(k.code !== undefined ? { code: k.code } : {}),
            ...(k.ctrlKey !== undefined ? { ctrlKey: k.ctrlKey } : {}),
            targetTagName: tag,
          });
          expect(res.handled, `${tag} key=${k.key} ctrl=${Boolean(k.ctrlKey)}`).toBe(false);
          expect(res.preventDefault).toBe(false);
          expect(res.defaultPrevented).toBe(false);
          expect(h.workspace.activeProject.schematic.components).toHaveLength(initialCompCount);
          expect(h.workspace.selectedComponentIds).toEqual([note.id]);
          expect(h.workspace.toolMode).toBe('select');
          expect(h.workspace.effectiveToolMode).toBe('select');
          expect(h.workspace.isSpacePanning).toBe(false);
          expect(h.workspace.preferences.pinnedEnabled).toBe(initialPinnedEnabled);
          expect(h.workspace.activeModal).toBe('note-editor');
          expect(h.workspace.activeNoteComponentId).toBe(note.id);
        }
      }

      for (const tag of ['TEXTAREA', 'INPUT', 'BUTTON'] as const) {
        if (h.workspace.activeModal !== 'note-editor') {
          h.workspace.openNoteEditor(note.id);
        }
        const escRes = h.dispatchKeydown({ key: 'Escape', targetTagName: tag });
        expect(escRes.handled).toBe(true);
        expect(escRes.preventDefault).toBe(true);
        expect(escRes.defaultPrevented).toBe(true);
        expect(h.workspace.activeModal).toBe('none');
        expect(h.workspace.activeNoteComponentId).toBeNull();
      }
    });

    it('T5-P11-02: activeNoteComponentId lifecycle across unrelated deletes, active delete/undo, invalid targets, and Peek transitions', async () => {
      const h = await makeHarness();
      const pIn = h.workspace.placeComponent('port_input', pt(1, 2), { label: 'A' });
      const pOut = h.workspace.placeComponent('port_output', pt(7, 2), { label: 'Y' });
      const icNote = h.workspace.placeComponent('anno_note', pt(3, 5), {
        label: 'Inside Note',
        params: { text: 'IC note text' },
      });
      expect(pIn && pOut && icNote).toBeTruthy();
      if (!pIn || !pOut || !icNote) return;
      wirePinToPin(h, pIn, 'out', pOut, 'in');

      h.workspace.openPackageIcModal();
      h.workspace.setPackageIcName('NotePeekSub');
      expect(h.workspace.confirmPackageIc()).toBe(true);
      const icTypeId = normalizeCustomIcTypeId('NotePeekSub');

      const gate = h.workspace.placeComponent('gate_and', pt(12, 2));
      const box = h.workspace.placeComponent('anno_box', pt(18, 2));
      const rootNote = h.workspace.placeComponent('anno_note', pt(12, 8), {
        label: 'Root Note',
        params: { text: 'Root body' },
      });
      expect(gate && box && rootNote).toBeTruthy();
      if (!gate || !box || !rootNote) return;

      // Rejects non-note IDs and missing IDs as no-ops
      h.workspace.openNoteEditor(box.id);
      expect(h.workspace.activeModal).toBe('none');
      expect(h.workspace.activeNoteComponentId).toBeNull();
      h.workspace.openNoteEditor(gate.id);
      expect(h.workspace.activeModal).toBe('none');
      expect(h.workspace.activeNoteComponentId).toBeNull();
      h.workspace.openNoteEditor(asComponentId(999_999));
      expect(h.workspace.activeModal).toBe('none');
      expect(h.workspace.activeNoteComponentId).toBeNull();

      // Deleting unrelated component keeps NoteEditorModal open
      h.workspace.openNoteEditor(rootNote.id);
      expect(h.workspace.activeModal).toBe('note-editor');
      expect(h.workspace.activeNoteComponentId).toBe(rootNote.id);
      h.workspace.deleteComponents([gate.id]);
      expect(h.workspace.activeModal).toBe('note-editor');
      expect(h.workspace.activeNoteComponentId).toBe(rootNote.id);

      // Deleting active note closes modal; undo restores note without re-opening modal
      h.workspace.deleteComponents([rootNote.id]);
      expect(h.workspace.activeModal).toBe('none');
      expect(h.workspace.activeNoteComponentId).toBeNull();
      expect(h.workspace.undo()).toBe(true);
      expect(h.workspace.activeProject.schematic.components.some((c) => c.id === rootNote.id)).toBe(
        true,
      );
      expect(h.workspace.activeModal).toBe('none');
      expect(h.workspace.activeNoteComponentId).toBeNull();

      // enterIcPeek closes open root note-editor; exitAllIcPeek closes open Peek note-editor
      h.workspace.openNoteEditor(rootNote.id);
      expect(h.workspace.activeModal).toBe('note-editor');
      h.workspace.enterIcPeek(icTypeId);
      expect(h.workspace.activePeekIc?.typeId).toBe(icTypeId);
      expect(h.workspace.activeModal).toBe('none');
      expect(h.workspace.activeNoteComponentId).toBeNull();

      const peekNote = h.workspace.activePeekIc?.schematic.components.find(
        (c) => c.typeId === 'anno_note',
      );
      expect(peekNote).toBeDefined();
      if (!peekNote) return;
      h.workspace.openNoteEditor(peekNote.id);
      expect(h.workspace.activeModal).toBe('note-editor');
      expect(h.workspace.activeNoteComponentId).toBe(peekNote.id);

      h.workspace.exitAllIcPeek();
      expect(h.workspace.activePeekIc).toBeNull();
      expect(h.workspace.activeModal).toBe('none');
      expect(h.workspace.activeNoteComponentId).toBeNull();
    });

    it('T5-P11-03: anno_inline_note resize-handle vs border/header/body double-click precedence & hollow-interior wire priority', async () => {
      const h = await makeHarness();
      const inlineNote = h.workspace.placeComponent('anno_inline_note', pt(10, 10), {
        label: 'Precedence Header',
        params: {
          width: 10,
          height: 6,
          lineStyle: 'solid',
          fontSize: 'sm',
          text: 'Line 1\nLine 2\nLine 3',
        },
      });
      const noteCard = h.workspace.placeComponent('anno_note', pt(2, 2), {
        label: 'Card',
        params: { text: 'Front priority' },
      });
      expect(inlineNote && noteCard).toBeTruthy();
      if (!inlineNote || !noteCard) return;

      // Wire passing behind anno_note card at y=3 (screen y=72) and behind anno_inline_note body at y=12 (screen y=288)
      h.workspace.addWires([
        {
          id: asWireId('w_behind_note'),
          x1: asGridX(0),
          y1: asGridY(3),
          x2: asGridX(6),
          y2: asGridY(3),
          bitWidth: 1,
        },
        {
          id: asWireId('w_behind_inline_body'),
          x1: asGridX(8),
          y1: asGridY(12),
          x2: asGridX(22),
          y2: asGridY(12),
          bitWidth: 1,
        },
      ]);

      h.workspace.selectComponents([inlineNote.id]);
      const ctrl = createCanvasInteractionController(makeInteractionCtx(h));

      // 1. Selected resize handle double-click suppresses open-note-editor
      const handles = getAnnotationResizeHandles(inlineNote);
      const nwHandle = handles[0];
      expect(nwHandle).toBeDefined();
      if (!nwHandle) return;
      ctrl.handlePointerDown({
        pointerId: 1,
        button: 0,
        screenX: nwHandle.x,
        screenY: nwHandle.y,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        detail: 2,
      });
      const handleUpEffects = ctrl.handlePointerUp(
        {
          pointerId: 1,
          button: 0,
          screenX: nwHandle.x,
          screenY: nwHandle.y,
          shiftKey: false,
          ctrlKey: false,
          metaKey: false,
          detail: 2,
        },
        false,
      );
      const handleDblEffects = ctrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: nwHandle.x,
        screenY: nwHandle.y,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        detail: 2,
      });
      expect(handleUpEffects.some((e) => e.type === 'open-note-editor')).toBe(false);
      expect(handleDblEffects.some((e) => e.type === 'open-note-editor')).toBe(false);

      // 2. Border perimeter, header rect, and body rect each emit open-note-editor
      const headerRect = getAnnotationBoxHeaderRect(inlineNote);
      const bodyRect = getInlineNoteBodyHitRect(inlineNote);
      expect(headerRect).not.toBeNull();
      expect(bodyRect).not.toBeNull();
      if (!headerRect || !bodyRect) return;

      const clickTargets = [
        { name: 'border', x: inlineNote.x * UNIT_PX + 60, y: inlineNote.y * UNIT_PX },
        {
          name: 'header',
          x: (headerRect.minX + headerRect.maxX) / 2,
          y: (headerRect.minY + headerRect.maxY) / 2,
        },
        {
          name: 'body',
          x: (bodyRect.minX + bodyRect.maxX) / 2,
          y: (bodyRect.minY + bodyRect.maxY) / 2,
        },
      ];
      for (const target of clickTargets) {
        ctrl.handlePointerDown({
          pointerId: 2,
          button: 0,
          screenX: target.x,
          screenY: target.y,
          shiftKey: false,
          ctrlKey: false,
          metaKey: false,
          detail: 2,
        });
        const upEffects = ctrl.handlePointerUp(
          {
            pointerId: 2,
            button: 0,
            screenX: target.x,
            screenY: target.y,
            shiftKey: false,
            ctrlKey: false,
            metaKey: false,
            detail: 2,
          },
          false,
        );
        expect(upEffects, `Target ${target.name} should emit open-note-editor`).toEqual([
          { type: 'open-note-editor', componentId: inlineNote.id },
        ]);
      }

      // 3. Priority check: wire behind anno_note loses (Priority 3 > 4), wire behind anno_inline_note body wins (Priority 4 > 6)
      const hitOverNote = hitTestCanvasPoint(
        3 * UNIT_PX,
        3 * UNIT_PX,
        h.workspace.activeProject.schematic,
        1.0,
        h.workspace.customIcRegistry,
      );
      expect(hitOverNote?.kind).toBe('component');
      if (hitOverNote?.kind === 'component') {
        expect(hitOverNote.component.id).toBe(noteCard.id);
      }

      const hitOverInlineWire = hitTestCanvasPoint(
        11 * UNIT_PX,
        12 * UNIT_PX,
        h.workspace.activeProject.schematic,
        1.0,
        h.workspace.customIcRegistry,
      );
      expect(hitOverInlineWire?.kind).toBe('wire');
      if (hitOverInlineWire?.kind === 'wire') {
        expect(hitOverInlineWire.wire.id).toBe(asWireId('w_behind_inline_body'));
      }
    });

    it('T5-P11-04: PixiSchematicRenderer DOM dblclick (detail: 0) fallback, bubbling window.pointerup, and readOnly Peek double-click on BOTH anno_note and anno_inline_note', async () => {
      const winListeners = new Map<string, Set<(ev: unknown) => void>>();
      vi.stubGlobal('window', {
        addEventListener: (type: string, cb: (ev: unknown) => void) => {
          const set = winListeners.get(type) ?? new Set<(ev: unknown) => void>();
          set.add(cb);
          winListeners.set(type, set);
        },
        removeEventListener: (type: string, cb: (ev: unknown) => void) => {
          winListeners.get(type)?.delete(cb);
        },
      });

      try {
        const h = await makeHarness();
        const pIn = h.workspace.placeComponent('port_input', pt(1, 2), { label: 'IN' });
        const pOut = h.workspace.placeComponent('port_output', pt(7, 2), { label: 'OUT' });
        const icNote = h.workspace.placeComponent('anno_note', pt(2, 6), {
          label: 'Peek Card',
          params: { text: 'Peek note card text' },
        });
        const icInline = h.workspace.placeComponent('anno_inline_note', pt(10, 4), {
          label: 'Peek Inline',
          params: {
            width: 10,
            height: 6,
            lineStyle: 'solid',
            fontSize: 'sm',
            text: 'Peek inline line 1\nPeek inline line 2',
          },
        });
        expect(pIn && pOut && icNote && icInline).toBeTruthy();
        if (!pIn || !pOut || !icNote || !icInline) return;
        wirePinToPin(h, pIn, 'out', pOut, 'in');

        h.workspace.openPackageIcModal();
        h.workspace.setPackageIcName('DualNotePeek');
        expect(h.workspace.confirmPackageIc()).toBe(true);
        const icTypeId = normalizeCustomIcTypeId('DualNotePeek');

        // Place root notes at clean non-overlapping coordinates
        const rootNote = h.workspace.placeComponent('anno_note', pt(24, 2), {
          label: 'Root Card',
          params: { text: 'Root card body' },
        });
        const rootInline = h.workspace.placeComponent('anno_inline_note', pt(28, 2), {
          label: 'Root Inline',
          params: {
            width: 10,
            height: 6,
            lineStyle: 'dashed',
            fontSize: 'sm',
            text: 'Root inline body',
          },
        });
        expect(rootNote && rootInline).toBeTruthy();
        if (!rootNote || !rootInline) return;

        const openSpy = vi.fn();
        const { renderer, dispatchCanvasEvent } = await createInteractiveCanvasRenderer(
          h.workspace,
          { onOpenNoteEditorSpy: openSpy },
        );

        const dispatchWindowEvent = (type: string, init: SyntheticCanvasEventInit) => {
          const ev = {
            pointerId: init.pointerId ?? 1,
            button: init.button ?? 0,
            clientX: init.clientX,
            clientY: init.clientY,
            shiftKey: init.shiftKey ?? false,
            ctrlKey: init.ctrlKey ?? false,
            metaKey: init.metaKey ?? false,
            detail: init.detail ?? 1,
          };
          for (const fn of winListeners.get(type) ?? []) {
            fn(ev);
          }
        };

        const toClient = (wx: number, wy: number) => {
          const cam = renderer.getCamera();
          return { x: cam.panX + wx * cam.zoom, y: cam.panY + wy * cam.zoom };
        };

        const rootInlineBody = getInlineNoteBodyHitRect(rootInline);
        expect(rootInlineBody).not.toBeNull();
        if (!rootInlineBody) return;
        const rootInlinePt = toClient(
          (rootInlineBody.minX + rootInlineBody.maxX) / 2,
          (rootInlineBody.minY + rootInlineBody.maxY) / 2,
        );
        const rootCardPt = toClient(rootNote.x * UNIT_PX + 24, rootNote.y * UNIT_PX + 24);

        // 1. Editable dblclick(detail: 0) fallback with bubbling window.pointerup
        dispatchCanvasEvent('pointerdown', {
          pointerId: 1,
          button: 0,
          clientX: rootInlinePt.x,
          clientY: rootInlinePt.y,
          detail: 1,
        });
        dispatchCanvasEvent('pointerup', {
          pointerId: 1,
          button: 0,
          clientX: rootInlinePt.x,
          clientY: rootInlinePt.y,
          detail: 1,
        });
        dispatchWindowEvent('pointerup', {
          pointerId: 1,
          button: 0,
          clientX: rootInlinePt.x,
          clientY: rootInlinePt.y,
          detail: 1,
        });
        dispatchCanvasEvent('dblclick', {
          button: 0,
          clientX: rootInlinePt.x,
          clientY: rootInlinePt.y,
          detail: 0,
        });
        expect(openSpy).toHaveBeenCalledTimes(1);
        expect(openSpy).toHaveBeenCalledWith(rootInline.id);
        expect(h.workspace.activeModal).toBe('note-editor');
        expect(h.workspace.activeNoteComponentId).toBe(rootInline.id);
        h.workspace.closeModal();

        // 2. Deduplication when pointerup(detail: 2) + window.pointerup(detail: 2) + dblclick(detail: 2) fire
        openSpy.mockClear();
        dispatchCanvasEvent('pointerdown', {
          pointerId: 2,
          button: 0,
          clientX: rootCardPt.x,
          clientY: rootCardPt.y,
          detail: 2,
        });
        dispatchCanvasEvent('pointerup', {
          pointerId: 2,
          button: 0,
          clientX: rootCardPt.x,
          clientY: rootCardPt.y,
          detail: 2,
        });
        dispatchWindowEvent('pointerup', {
          pointerId: 2,
          button: 0,
          clientX: rootCardPt.x,
          clientY: rootCardPt.y,
          detail: 2,
        });
        dispatchCanvasEvent('dblclick', {
          button: 0,
          clientX: rootCardPt.x,
          clientY: rootCardPt.y,
          detail: 2,
        });
        expect(openSpy).toHaveBeenCalledTimes(1);
        expect(openSpy).toHaveBeenCalledWith(rootNote.id);
        h.workspace.closeModal();

        // 3. Modifiers (shift/ctrl/meta), non-left button, and >4px drag suppress open-note-editor
        for (const mod of [
          { shiftKey: true },
          { ctrlKey: true },
          { metaKey: true },
          { button: 2 },
        ]) {
          openSpy.mockClear();
          dispatchCanvasEvent('pointerdown', {
            pointerId: 3,
            clientX: rootCardPt.x,
            clientY: rootCardPt.y,
            detail: 2,
            ...mod,
          });
          dispatchCanvasEvent('pointerup', {
            pointerId: 3,
            clientX: rootCardPt.x,
            clientY: rootCardPt.y,
            detail: 2,
            ...mod,
          });
          dispatchCanvasEvent('dblclick', {
            clientX: rootCardPt.x,
            clientY: rootCardPt.y,
            detail: 0,
            ...mod,
          });
          expect(openSpy).not.toHaveBeenCalled();
          expect(h.workspace.activeModal).toBe('none');
        }

        // > 4px drag suppresses open-note-editor
        openSpy.mockClear();
        dispatchCanvasEvent('pointerdown', {
          pointerId: 4,
          button: 0,
          clientX: rootCardPt.x,
          clientY: rootCardPt.y,
          detail: 2,
        });
        dispatchCanvasEvent('pointermove', {
          pointerId: 4,
          button: 0,
          clientX: rootCardPt.x + 12,
          clientY: rootCardPt.y,
        });
        dispatchCanvasEvent('pointerup', {
          pointerId: 4,
          button: 0,
          clientX: rootCardPt.x + 12,
          clientY: rootCardPt.y,
          detail: 2,
        });
        dispatchCanvasEvent('dblclick', {
          button: 0,
          clientX: rootCardPt.x + 12,
          clientY: rootCardPt.y,
          detail: 0,
        });
        expect(openSpy).not.toHaveBeenCalled();

        // 4. Custom IC Peek (readOnly: true): BOTH anno_note and anno_inline_note open via canvas double-click
        h.workspace.enterIcPeek(icTypeId);
        expect(h.workspace.activePeekIc).not.toBeNull();
        const peekNote = h.workspace.activePeekIc?.schematic.components.find(
          (c) => c.typeId === 'anno_note',
        );
        const peekInline = h.workspace.activePeekIc?.schematic.components.find(
          (c) => c.typeId === 'anno_inline_note',
        );
        expect(peekNote && peekInline).toBeTruthy();
        if (!peekNote || !peekInline) return;

        const peekCardPt = toClient(peekNote.x * UNIT_PX + 24, peekNote.y * UNIT_PX + 24);
        const peekInlineBody = getInlineNoteBodyHitRect(peekInline);
        expect(peekInlineBody).not.toBeNull();
        if (!peekInlineBody) return;
        const peekInlinePt = toClient(
          (peekInlineBody.minX + peekInlineBody.maxX) / 2,
          (peekInlineBody.minY + peekInlineBody.maxY) / 2,
        );

        // Peek anno_note via pointerup(detail: 2) + window.pointerup + dblclick(detail: 2)
        openSpy.mockClear();
        dispatchCanvasEvent('pointerdown', {
          pointerId: 5,
          button: 0,
          clientX: peekCardPt.x,
          clientY: peekCardPt.y,
          detail: 2,
        });
        dispatchCanvasEvent('pointerup', {
          pointerId: 5,
          button: 0,
          clientX: peekCardPt.x,
          clientY: peekCardPt.y,
          detail: 2,
        });
        dispatchWindowEvent('pointerup', {
          pointerId: 5,
          button: 0,
          clientX: peekCardPt.x,
          clientY: peekCardPt.y,
          detail: 2,
        });
        dispatchCanvasEvent('dblclick', {
          button: 0,
          clientX: peekCardPt.x,
          clientY: peekCardPt.y,
          detail: 2,
        });
        expect(openSpy).toHaveBeenCalledTimes(1);
        expect(openSpy).toHaveBeenCalledWith(peekNote.id);
        expect(h.workspace.activeModal).toBe('note-editor');
        expect(h.workspace.activeNoteComponentId).toBe(peekNote.id);
        h.workspace.closeModal();

        // Peek anno_inline_note via dblclick(detail: 0) fallback
        openSpy.mockClear();
        dispatchCanvasEvent('pointerdown', {
          pointerId: 6,
          button: 0,
          clientX: peekInlinePt.x,
          clientY: peekInlinePt.y,
          detail: 1,
        });
        dispatchCanvasEvent('pointerup', {
          pointerId: 6,
          button: 0,
          clientX: peekInlinePt.x,
          clientY: peekInlinePt.y,
          detail: 1,
        });
        dispatchWindowEvent('pointerup', {
          pointerId: 6,
          button: 0,
          clientX: peekInlinePt.x,
          clientY: peekInlinePt.y,
          detail: 1,
        });
        dispatchCanvasEvent('dblclick', {
          button: 0,
          clientX: peekInlinePt.x,
          clientY: peekInlinePt.y,
          detail: 0,
        });
        expect(openSpy).toHaveBeenCalledTimes(1);
        expect(openSpy).toHaveBeenCalledWith(peekInline.id);
        expect(h.workspace.activeModal).toBe('note-editor');
        expect(h.workspace.activeNoteComponentId).toBe(peekInline.id);
        h.workspace.closeModal();

        // > 4px pan in readOnly Peek suppresses open-note-editor on anno_inline_note
        openSpy.mockClear();
        dispatchCanvasEvent('pointerdown', {
          pointerId: 7,
          button: 0,
          clientX: peekInlinePt.x,
          clientY: peekInlinePt.y,
          detail: 2,
        });
        dispatchCanvasEvent('pointermove', {
          pointerId: 7,
          button: 0,
          clientX: peekInlinePt.x + 10,
          clientY: peekInlinePt.y,
        });
        dispatchCanvasEvent('pointerup', {
          pointerId: 7,
          button: 0,
          clientX: peekInlinePt.x + 10,
          clientY: peekInlinePt.y,
          detail: 2,
        });
        dispatchCanvasEvent('dblclick', {
          button: 0,
          clientX: peekInlinePt.x + 10,
          clientY: peekInlinePt.y,
          detail: 2,
        });
        expect(openSpy).not.toHaveBeenCalled();
        expect(h.workspace.activeModal).toBe('none');
        renderer.destroy();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('T5-P11-05: normalization order, surrogate-pair clamping, codec.ts adversarial rejections, and UpdateComponentPropsCommand undo/redo', async () => {
      // 1. codec.ts normalizes \r\n, \r, and control chars BEFORE enforcing MAX_NOTE_TEXT_LENGTH
      const base = createEmptyProject('proj-t5-norm', 'Norm Test', '2026-11-29T00:00:00Z');
      const normTextInput = `${'\r\n'.repeat(10_000)}${'\u0000'.repeat(1_000)}`;
      expect(normTextInput.length).toBe(21_000);
      const validRawDoc: ProjectDocument = {
        ...base,
        schematic: {
          components: [
            {
              id: asComponentId(1),
              typeId: 'anno_note',
              x: asGridX(2),
              y: asGridY(2),
              rotation: 0,
              label: 'Norm',
              params: { text: normTextInput },
            },
          ],
          wires: [],
        },
      };
      const parsedValid = parseProjectDocument(validRawDoc);
      expect(parsedValid.schematic.components[0]?.params.text).toBe('\n'.repeat(10_000));
      expect(parsedValid.schematic.components[0]?.params.text?.length).toBe(10_000);

      // Overlong post-normalization text throws StorageError
      const overlongDoc = {
        ...base,
        schematic: {
          components: [
            {
              id: 1,
              typeId: 'anno_note',
              x: 2,
              y: 2,
              rotation: 0,
              label: 'Too long',
              params: { text: 'a'.repeat(MAX_NOTE_TEXT_LENGTH + 1) },
            },
          ],
          wires: [],
        },
      };
      expect(() => parseProjectDocument(overlongDoc)).toThrow(StorageError);

      // 2. Adversarial rejections in root schematic & customIcs
      const makeCompWithBad = (
        typeId: 'anno_note' | 'anno_inline_note',
        rotation: number,
        params: Record<string, unknown>,
      ) => ({
        id: 1,
        typeId,
        x: 2,
        y: 2,
        rotation,
        label: 'Bad',
        params,
      });

      const badCases = [
        makeCompWithBad('anno_note', 0, { text: 123 }),
        makeCompWithBad('anno_note', 0, { text: null }),
        makeCompWithBad('anno_note', 0, { text: { nested: true } }),
        makeCompWithBad('anno_note', 90, { text: 'ok' }),
        makeCompWithBad('anno_inline_note', 90, { width: 10, height: 6, text: 'ok' }),
        makeCompWithBad('anno_inline_note', 0, { width: 1, height: 6 }),
        makeCompWithBad('anno_inline_note', 0, { width: 101, height: 6 }),
        makeCompWithBad('anno_inline_note', 0, { width: 3.5, height: 6 }),
        makeCompWithBad('anno_inline_note', 0, { width: Number.NaN, height: 6 }),
        makeCompWithBad('anno_inline_note', 0, { width: 10, height: 1 }),
        makeCompWithBad('anno_inline_note', 0, { width: 10, height: 101 }),
        makeCompWithBad('anno_inline_note', 0, { width: 10, height: 4.2 }),
        makeCompWithBad('anno_inline_note', 0, { width: 10, height: Number.NaN }),
      ];

      for (const badComp of badCases) {
        expect(() =>
          parseProjectDocument({
            ...base,
            schematic: { components: [badComp], wires: [] },
          }),
        ).toThrow(StorageError);

        expect(() =>
          parseProjectDocument({
            ...base,
            customIcs: [
              {
                id: 'sub-1',
                typeId: 'custom_bad_note_ic',
                name: 'Bad Note IC',
                inputs: [],
                outputs: [],
                schematic: { components: [badComp], wires: [] },
                updatedAt: '2026-11-29T00:00:00Z',
              },
            ],
          }),
        ).toThrow(StorageError);
      }

      // 3. workspace.updateComponentProps rejects overlong text without pushing Undo/dirty, and normalizes before checking length
      const h = await makeHarness();
      const note = h.workspace.placeComponent('anno_note', pt(2, 2), {
        label: 'Note',
        params: { text: 'Initial' },
      });
      expect(note).not.toBeNull();
      if (!note) return;
      await h.workspace.saveActiveProject();
      // Clear undo stack by reloading saved state? Instead test fresh initialProject so canUndo === false
      const hClean = await makeHarness({
        initialProject: {
          ...base,
          schematic: {
            components: [
              {
                id: asComponentId(1),
                typeId: 'anno_note',
                x: asGridX(2),
                y: asGridY(2),
                rotation: 0,
                label: 'Clean',
                params: { text: 'Initial' },
              },
            ],
            wires: [],
          },
        },
      });
      hClean.workspace.updateComponentProps(asComponentId(1), {
        params: { text: 'b'.repeat(MAX_NOTE_TEXT_LENGTH + 1) },
      });
      expect(hClean.workspace.canUndo).toBe(false);
      expect(hClean.workspace.isDirty).toBe(false);
      expect(hClean.workspace.activeProject.schematic.components[0]?.params.text).toBe('Initial');

      hClean.workspace.updateComponentProps(asComponentId(1), {
        params: { text: `${'\r\n'.repeat(10_000)}${'\u0001'.repeat(500)}` },
      });
      expect(hClean.workspace.canUndo).toBe(true);
      expect(hClean.workspace.activeProject.schematic.components[0]?.params.text?.length).toBe(
        10_000,
      );

      // 4. Surrogate-pair boundary clamping in mergeComponentParams & DuplicateComponentsCommand
      const boundaryEmojiText = `${'A'.repeat(MAX_NOTE_TEXT_LENGTH - 1)}😀`;
      expect(boundaryEmojiText.length).toBe(MAX_NOTE_TEXT_LENGTH + 1);
      const mergedClamped = mergeComponentParams({}, { text: boundaryEmojiText });
      expect(mergedClamped.text?.length).toBe(MAX_NOTE_TEXT_LENGTH - 1);
      expect(mergedClamped.text?.charCodeAt(MAX_NOTE_TEXT_LENGTH - 2)).toBe('A'.charCodeAt(0));

      const dupAlloc = new ComponentIdAllocator();
      const dupSourceDoc: ProjectDocument = {
        ...base,
        schematic: {
          components: [
            {
              id: dupAlloc.allocate(),
              typeId: 'anno_note',
              x: asGridX(2),
              y: asGridY(2),
              rotation: 0,
              label: 'Emoji',
              params: { text: boundaryEmojiText },
            },
          ],
          wires: [],
        },
      };
      const dupCmd = createDuplicateComponentsCommand(
        dupSourceDoc.schematic,
        [asComponentId(1)],
        dupAlloc,
        () => asWireId('w_dup'),
      );
      const dupResult = dupCmd.execute(dupSourceDoc);
      const dupedNote = dupResult.schematic.components[1];
      expect(dupedNote?.params.text?.length).toBe(MAX_NOTE_TEXT_LENGTH - 1);
      expect(dupedNote?.params.text?.endsWith('A')).toBe(true);

      // 5. UpdateComponentPropsCommand undo/redo faithfully restores omitted vs empty text: ''
      const omittedDoc: ProjectDocument = {
        ...base,
        schematic: {
          components: [
            {
              id: asComponentId(10),
              typeId: 'anno_note',
              x: asGridX(2),
              y: asGridY(2),
              rotation: 0,
              label: 'Omitted',
              params: {},
            },
            {
              id: asComponentId(11),
              typeId: 'anno_note',
              x: asGridX(6),
              y: asGridY(2),
              rotation: 0,
              label: 'Empty',
              params: { text: '' },
            },
          ],
          wires: [],
        },
      };
      const cmdOmitted = new UpdateComponentPropsCommand(asComponentId(10), {
        params: { text: 'Hello' },
      });
      const afterOmitted = cmdOmitted.execute(omittedDoc);
      expect(afterOmitted.schematic.components[0]?.params.text).toBe('Hello');
      const undoneOmitted = cmdOmitted.undo(afterOmitted);
      expect('text' in (undoneOmitted.schematic.components[0]?.params ?? {})).toBe(false);
      expect(undoneOmitted.schematic.components[0]?.params.text).toBeUndefined();
      const redoneOmitted = cmdOmitted.execute(undoneOmitted);
      expect(redoneOmitted.schematic.components[0]?.params.text).toBe('Hello');

      const cmdEmpty = new UpdateComponentPropsCommand(asComponentId(11), {
        params: { text: 'Hello' },
      });
      const afterEmpty = cmdEmpty.execute(omittedDoc);
      expect(afterEmpty.schematic.components[1]?.params.text).toBe('Hello');
      const undoneEmpty = cmdEmpty.undo(afterEmpty);
      expect('text' in (undoneEmpty.schematic.components[1]?.params ?? {})).toBe(true);
      expect(undoneEmpty.schematic.components[1]?.params.text).toBe('');
    });

    it('T5-P11-06: anno_inline_note extreme 2x2 and 100x100 geometry/wrapping, LOD visibility, sig cache invalidation, and GPU resource disposal', () => {
      const tinyWithHeaderLg: PlacedComponent = {
        id: asComponentId(801),
        typeId: 'anno_inline_note',
        x: asGridX(0),
        y: asGridY(0),
        rotation: 0,
        label: 'H',
        params: {
          width: 2,
          height: 2,
          lineStyle: 'solid',
          fontSize: 'lg',
          text: 'A'.repeat(120),
        },
      };
      const tinyBodyRect = getInlineNoteBodyHitRect(tinyWithHeaderLg);
      expect(tinyBodyRect).not.toBeNull();
      if (tinyBodyRect) {
        expect(tinyBodyRect.minX).toBeGreaterThanOrEqual(8);
        expect(tinyBodyRect.minY).toBeGreaterThanOrEqual(30);
        expect(tinyBodyRect.maxX).toBeLessThanOrEqual(40);
        expect(tinyBodyRect.maxY).toBeLessThanOrEqual(40);
        expect(tinyBodyRect.minX).toBeLessThan(tinyBodyRect.maxX);
        expect(tinyBodyRect.minY).toBeLessThan(tinyBodyRect.maxY);
      }

      const hugeNote: PlacedComponent = {
        id: asComponentId(802),
        typeId: 'anno_inline_note',
        x: asGridX(0),
        y: asGridY(0),
        rotation: 0,
        label: 'Huge',
        params: {
          width: 100,
          height: 100,
          lineStyle: 'dashed',
          fontSize: 'md',
          text: `${'A'.repeat(120)}\n\n\n\tIndented line`,
        },
      };
      const hugeBodyRect = getInlineNoteBodyHitRect(hugeNote);
      expect(hugeBodyRect).not.toBeNull();
      if (hugeBodyRect) {
        expect(hugeBodyRect.minX).toBeGreaterThanOrEqual(8);
        expect(hugeBodyRect.maxX).toBeLessThanOrEqual(100 * UNIT_PX - 8);
        expect(hugeBodyRect.maxY).toBeLessThanOrEqual(100 * UNIT_PX - 8);
        expect(hugeBodyRect.minY).toBeLessThan(hugeBodyRect.maxY);
      }

      // LOD visibility, sig invalidation across every parameter, and GPU resource disposal
      const styleDestroySpy = vi.spyOn(TextStyle.prototype, 'destroy');
      const { scene } = createSceneHarness();
      try {
        const selectedComp: PlacedComponent = {
          id: asComponentId(810),
          typeId: 'anno_inline_note',
          x: asGridX(2),
          y: asGridY(2),
          rotation: 0,
          label: 'Selected Note',
          params: {
            width: 10,
            height: 6,
            lineStyle: 'dashed',
            fontSize: 'sm',
            text: 'Visible at low zoom',
          },
        };
        let targetComp: PlacedComponent = {
          id: asComponentId(811),
          typeId: 'anno_inline_note',
          x: asGridX(16),
          y: asGridY(2),
          rotation: 0,
          label: 'Initial Header',
          params: {
            width: 10,
            height: 6,
            lineStyle: 'dashed',
            fontSize: 'sm',
            text: 'Initial Body',
          },
        };

        scene.syncState(
          makeSceneInput([selectedComp, targetComp], {
            selectedComponentIds: [selectedComp.id],
          }),
        );

        // LOD at zoom = 0.25 hides unselected body & header while keeping selected visible
        const getTargetBody = () =>
          (scene.annotationBackLayer.children[1] as Container).children[0] as Container;
        const selBody = (scene.annotationBackLayer.children[0] as Container)
          .children[0] as Container;
        const initialTargetBody = getTargetBody();
        const initialHeader = initialTargetBody.children[1] as Text;
        const initialBodyText = initialTargetBody.children[3] as Text;
        const selHeader = selBody.children[1] as Text;
        const selBodyText = selBody.children[3] as Text;

        scene.setCamera({ panX: 0, panY: 0, zoom: 0.25 }, { width: 1200, height: 900 });
        expect(initialHeader.visible).toBe(false);
        expect(initialBodyText.visible).toBe(false);
        expect(selHeader.visible).toBe(true);
        expect(selBodyText.visible).toBe(true);

        scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 1200, height: 900 });
        expect(initialHeader.visible).toBe(true);
        expect(initialBodyText.visible).toBe(true);

        // Each parameter change rebuilds sig and disposes old Graphics + TextStyle
        const mutations: Array<{
          readonly name: string;
          readonly next: PlacedComponent;
          readonly selected: readonly ComponentId[];
        }> = [
          {
            name: 'label',
            next: { ...targetComp, label: 'Updated Header' },
            selected: [selectedComp.id],
          },
          {
            name: 'text',
            next: {
              ...targetComp,
              label: 'Updated Header',
              params: { ...targetComp.params, text: 'New Body' },
            },
            selected: [selectedComp.id],
          },
          {
            name: 'width',
            next: {
              ...targetComp,
              label: 'Updated Header',
              params: { ...targetComp.params, text: 'New Body', width: 14 },
            },
            selected: [selectedComp.id],
          },
          {
            name: 'height',
            next: {
              ...targetComp,
              label: 'Updated Header',
              params: { ...targetComp.params, text: 'New Body', width: 14, height: 8 },
            },
            selected: [selectedComp.id],
          },
          {
            name: 'lineStyle',
            next: {
              ...targetComp,
              label: 'Updated Header',
              params: {
                ...targetComp.params,
                text: 'New Body',
                width: 14,
                height: 8,
                lineStyle: 'solid',
              },
            },
            selected: [selectedComp.id],
          },
          {
            name: 'fontSize',
            next: {
              ...targetComp,
              label: 'Updated Header',
              params: {
                ...targetComp.params,
                text: 'New Body',
                width: 14,
                height: 8,
                lineStyle: 'solid',
                fontSize: 'lg',
              },
            },
            selected: [selectedComp.id],
          },
          {
            name: 'isSelected',
            next: {
              ...targetComp,
              label: 'Updated Header',
              params: {
                ...targetComp.params,
                text: 'New Body',
                width: 14,
                height: 8,
                lineStyle: 'solid',
                fontSize: 'lg',
              },
            },
            selected: [selectedComp.id, targetComp.id],
          },
        ];

        let prevOuter = scene.annotationBackLayer.children[1] as Container;
        let expectedDestroyCalls = 0;
        for (const mut of mutations) {
          const prevBody = prevOuter.children[0] as Container;
          const prevGfx = prevBody.children[0] as Graphics;
          const prevMask = prevBody.children[2] as Graphics;
          const prevText = prevBody.children[3] as Text;

          targetComp = mut.next;
          scene.syncState(
            makeSceneInput([selectedComp, targetComp], {
              selectedComponentIds: mut.selected,
            }),
          );
          const nextOuter = scene.annotationBackLayer.children[1] as Container;
          expect(nextOuter, `sig rebuild expected on ${mut.name}`).not.toBe(prevOuter);
          expect(prevText.mask ?? null).toBeNull();
          expect(prevText.destroyed).toBe(true);
          expect(prevMask.destroyed).toBe(true);
          expect(prevGfx.destroyed).toBe(true);
          expectedDestroyCalls += 1;
          expect(styleDestroySpy).toHaveBeenCalledTimes(expectedDestroyCalls);
          prevOuter = nextOuter;
        }

        const finalBody = prevOuter.children[0] as Container;
        const finalGfx = finalBody.children[0] as Graphics;
        const finalMask = finalBody.children[2] as Graphics;
        const finalText = finalBody.children[3] as Text;
        scene.destroy();
        expect(finalText.mask ?? null).toBeNull();
        expect(finalText.destroyed).toBe(true);
        expect(finalMask.destroyed).toBe(true);
        expect(finalGfx.destroyed).toBe(true);
        expect(styleDestroySpy).toHaveBeenCalledTimes(expectedDestroyCalls + 2);
      } finally {
        styleDestroySpy.mockRestore();
      }
    });

    it('T5-P11-07: mixed-selection RotateComponentsCommand, default-param idempotency (Bug 1), and placeComponent param validation (Bug 2)', async () => {
      // 1. Mixed-selection RotateComponentsCommand [gate_and, anno_note, anno_inline_note]
      const h = await makeHarness();
      const gate = h.workspace.placeComponent('gate_and', pt(2, 2));
      const note = h.workspace.placeComponent('anno_note', pt(8, 2));
      const inlineNote = h.workspace.placeComponent('anno_inline_note', pt(14, 2));
      expect(gate && note && inlineNote).toBeTruthy();
      if (!gate || !note || !inlineNote) return;

      h.workspace.selectComponents([gate.id, note.id, inlineNote.id]);
      h.workspace.rotateSelectedOrGhost(90);

      const findComp = (id: ComponentId) =>
        h.workspace.activeProject.schematic.components.find((c) => c.id === id);
      expect(findComp(gate.id)?.rotation).toBe(90);
      expect(findComp(note.id)?.rotation).toBe(0);
      expect(findComp(inlineNote.id)?.rotation).toBe(0);

      expect(h.workspace.undo()).toBe(true);
      expect(findComp(gate.id)?.rotation).toBe(0);
      expect(findComp(note.id)?.rotation).toBe(0);
      expect(findComp(inlineNote.id)?.rotation).toBe(0);

      // Direct RotateComponentsCommand also leaves notes at 0 and rotates gate
      h.workspace.executeCommand(
        new RotateComponentsCommand([gate.id, note.id, inlineNote.id], 90),
      );
      expect(findComp(gate.id)?.rotation).toBe(90);
      expect(findComp(note.id)?.rotation).toBe(0);
      expect(findComp(inlineNote.id)?.rotation).toBe(0);

      // 2. Bug 1 regression check: committing displayed default params on imported components with params: {}
      const emptyProj = createEmptyProject('proj-bug1', 'Legacy Defaults', '2026-11-29T00:00:00Z');
      const legacyProject: ProjectDocument = {
        ...emptyProj,
        schematic: {
          components: [
            {
              id: asComponentId(1),
              typeId: 'anno_inline_note',
              x: asGridX(2),
              y: asGridY(2),
              rotation: 0,
              label: 'Legacy Inline',
              params: {},
            },
            {
              id: asComponentId(2),
              typeId: 'anno_box',
              x: asGridX(16),
              y: asGridY(2),
              rotation: 0,
              label: 'Legacy Box',
              params: {},
            },
            {
              id: asComponentId(3),
              typeId: 'anno_label',
              x: asGridX(2),
              y: asGridY(12),
              rotation: 0,
              label: 'Legacy Label',
              params: {},
            },
          ],
          wires: [],
        },
      };
      const hBug1 = await makeHarness({ initialProject: legacyProject });
      expect(hBug1.workspace.canUndo).toBe(false);
      expect(hBug1.workspace.isDirty).toBe(false);

      hBug1.workspace.updateComponentProps(asComponentId(1), { params: { width: 10 } });
      hBug1.workspace.updateComponentProps(asComponentId(1), { params: { height: 6 } });
      hBug1.workspace.updateComponentProps(asComponentId(1), { params: { lineStyle: 'dashed' } });
      hBug1.workspace.updateComponentProps(asComponentId(1), { params: { fontSize: 'sm' } });
      hBug1.workspace.updateComponentProps(asComponentId(1), { params: { text: '' } });

      hBug1.workspace.updateComponentProps(asComponentId(2), { params: { width: 8 } });
      hBug1.workspace.updateComponentProps(asComponentId(2), { params: { height: 6 } });
      hBug1.workspace.updateComponentProps(asComponentId(2), { params: { lineStyle: 'dashed' } });

      hBug1.workspace.updateComponentProps(asComponentId(3), { params: { fontSize: 'md' } });

      expect(hBug1.workspace.canUndo).toBe(false);
      expect(hBug1.workspace.isDirty).toBe(false);

      // Real change still records Undo and sets dirty
      hBug1.workspace.updateComponentProps(asComponentId(1), { params: { width: 12 } });
      expect(hBug1.workspace.canUndo).toBe(true);
      expect(hBug1.workspace.isDirty).toBe(true);

      // 3. Bug 2 regression check: placeComponent validates params and normalizes text
      const hBug2 = await makeHarness();
      const invalidPlacements: Array<Parameters<WorkspaceLogic['placeComponent']>[2]> = [
        { params: { width: 200 } },
        { params: { width: 1 } },
        { params: { width: Number.NaN } },
        { params: { width: 4.5 } },
        { params: { height: 0 } },
        { params: { height: 101 } },
        { params: { height: Number.POSITIVE_INFINITY } },
        { params: { lineStyle: 'dotted' as unknown as AnnotationLineStyle } },
        { params: { fontSize: 'xl' as unknown as AnnotationFontSize } },
        { params: { text: 'a'.repeat(MAX_NOTE_TEXT_LENGTH + 1) } },
        { params: { pinned: true } },
      ];
      for (const badOpts of invalidPlacements) {
        const res = hBug2.workspace.placeComponent('anno_inline_note', pt(2, 2), badOpts);
        expect(res).toBeNull();
        expect(hBug2.workspace.activeProject.schematic.components).toHaveLength(0);
        expect(hBug2.workspace.canUndo).toBe(false);
        expect(hBug2.workspace.isDirty).toBe(false);
      }

      const validPlaced = hBug2.workspace.placeComponent('anno_inline_note', pt(2, 2), {
        label: 'Valid Note',
        params: { width: 14, height: 8, text: 'Line 1\r\nLine 2\u0000' },
      });
      expect(validPlaced).not.toBeNull();
      expect(validPlaced?.params.text).toBe('Line 1\nLine 2');
      expect(() => toPlainProjectDocument(hBug2.workspace.activeProject)).not.toThrow();
    });
  });
});
