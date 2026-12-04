import { Container, Sprite } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ComponentId,
  type CustomComponentTypeId,
  PINNABLE_IO_TYPE_IDS,
  type PlacedComponent,
  type SchematicDocument,
  asGridX,
  asGridY,
  asNodeId,
  asWireId,
  compileSchematic,
  createCustomIcRegistry,
  isPinnableIoType,
} from '../core';
import {
  FIT_MAX_ZOOM,
  FIT_MIN_ZOOM,
  MAX_CAMERA_ZOOM,
  MIN_CAMERA_ZOOM,
  PINNED_HUD_LAYOUT,
  type PixiSchematicRenderer,
  RENDERER_ALPHAS,
  RENDERER_LED_COLORS,
  RENDERER_TYPOGRAPHY,
  SchematicScene,
  UNIT_PX,
  computeFitCamera,
  computeGridLod,
  computePinnedHudLayout,
  createCanvasInteractionController,
  createRendererAssets,
  destroyRendererAssets,
  getComponentLabelAnchor,
  getComponentWorldBounds,
  getEffectiveComponentWorldBounds,
  hitTestCanvasPoint,
  hitTestPinnedHudPoint,
} from '../renderer';
import {
  DEFAULT_UI_PREFERENCES,
  MAX_ZOOM_PERCENT,
  MIN_ZOOM_PERCENT,
  UI_PREFERENCES_STORAGE_KEY,
  ZOOM_STOPS,
  importProjectBundle,
  loadPreferences,
  parseSampleManifest,
} from '../storage';
import storageIndexRaw from '../storage/index.ts?raw';
import storageManagerRaw from '../storage/manager.ts?raw';
import storageTypesRaw from '../storage/types.ts?raw';
import appSvelteRaw from '../ui/App.svelte?raw';
import pixiCanvasRaw from '../ui/components/PixiCanvas.svelte?raw';
import propertyInspectorRaw from '../ui/components/PropertyInspector.svelte?raw';
import schematicViewportRaw from '../ui/components/SchematicViewport.svelte?raw';
import statusStripRaw from '../ui/components/StatusStrip.svelte?raw';
import projectManagerModalRaw from '../ui/modals/ProjectManagerModal.svelte?raw';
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
  SAMPLE_BUNDLE_RAW_BY_SLUG,
  SAMPLE_MANIFEST_RAW,
  buildRendererStateFromWorkspace,
  createSampleFetchFn,
  createSampleRenderer,
  findComponentByLabel,
  readLedLevel,
  readScopeByte,
} from './sampleFixtures';

const activeHarnesses: E2EWorkspaceHarness[] = [];
const activeRenderers: PixiSchematicRenderer[] = [];
const activeBackends: SimBackend[] = [];

function pt(
  x: number,
  y: number,
): { readonly x: ReturnType<typeof asGridX>; readonly y: ReturnType<typeof asGridY> } {
  return { x: asGridX(x), y: asGridY(y) };
}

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

afterEach(() => {
  while (activeRenderers.length > 0) {
    activeRenderers.pop()?.destroy();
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

describe('Phase 10 R1–R5 Acceptance E2E Suite', () => {
  // =========================================================================
  // R1 — IndexedDB-only project persistence
  // =========================================================================
  it('P10-R1-01: codebase has zero localStorage project-save code or backend-switch UI and StatusStrip shows IndexedDB', () => {
    const forbiddenProjectStorageTokens = [
      'LocalStorageProjectStore',
      'QuotaExceededStorageError',
      'QuotaExceededModal',
      'StorageBackend',
      'DEFAULT_STORAGE_BACKEND',
      'ACTIVE STORAGE BACKEND',
      '<th>BACKEND</th>',
      'STORAGE PREFERENCE',
    ];
    const inspectedSources = [
      appSvelteRaw,
      projectManagerModalRaw,
      propertyInspectorRaw,
      statusStripRaw,
      storageIndexRaw,
      storageTypesRaw,
      storageManagerRaw,
    ];
    for (const src of inspectedSources) {
      for (const token of forbiddenProjectStorageTokens) {
        expect(src).not.toContain(token);
      }
    }
    expect(statusStripRaw).toContain('Storage: IndexedDB');
  });

  it('P10-R1-02: projects save, load, duplicate, delete, and import strictly via IndexedDB without touching localStorage project keys', async () => {
    const sharedStorage = new MemoryStorage({ maxBytes: 512 });
    const sharedIdbFactory = new MemoryIDBFactory();

    // Seed legacy localStorage UI preferences containing removed defaultBackend key
    sharedStorage.setItem(
      UI_PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        ...DEFAULT_UI_PREFERENCES,
        defaultBackend: 'localstorage',
        zoomPercent: 50,
      }),
    );

    const h1 = await makeHarness({
      sharedStorage,
      sharedIdbFactory,
    });
    expect(h1.workspace.preferences.zoomPercent).toBe(50);

    // Build a large circuit (>1KB serialized) to prove MemoryStorage 512B cap never blocks IndexedDB saves
    h1.workspace.renameProject('IndexedDB Only Design');
    const sw = h1.workspace.placeComponent('io_switch', pt(2, 2), { label: 'SW_MAIN' });
    const led = h1.workspace.placeComponent('io_led', pt(10, 2), {
      label: 'LED_MAIN',
      params: { color: 'green', pinned: true },
    });
    expect(sw && led).toBeTruthy();
    if (!sw || !led) return;
    h1.workspace.commitWireRoute([pt(4, 3), pt(10, 3)]);
    for (let i = 0; i < 12; i++) {
      h1.workspace.placeComponent('gate_and', pt(2 + i * 4, 8), { label: `G_${i}` });
    }

    const saved = await h1.workspace.saveActiveProject();
    expect(saved).toBe(true);
    expect(h1.workspace.isDirty).toBe(false);
    const savedId = h1.workspace.activeProject.id;

    // Verify localStorage has zero project keys (only UI preferences key)
    expect([...sharedStorage.snapshot().keys()]).toEqual([UI_PREFERENCES_STORAGE_KEY]);

    // Update UI pref to rewrite preferences without legacy defaultBackend
    h1.workspace.setZoomPercent(75);
    const parsedPrefs = loadPreferences(sharedStorage);
    expect(parsedPrefs.zoomPercent).toBe(75);
    expect(sharedStorage.getItem(UI_PREFERENCES_STORAGE_KEY)).not.toContain('defaultBackend');

    // Reload from shared IndexedDB in a second harness instance
    const h2 = await makeHarness({
      sharedStorage,
      sharedIdbFactory,
    });
    const list = await h2.storageService.listProjects();
    expect(list.map((p) => p.id)).toContain(savedId);

    await h2.workspace.requestOpenProject(savedId);
    expect(h2.workspace.activeProject.id).toBe(savedId);
    expect(h2.workspace.activeProject.title).toBe('IndexedDB Only Design');
    expect(h2.workspace.activeProject.schematic.components).toHaveLength(14);
    expect(h2.workspace.activeProject.schematic.wires).toHaveLength(1);
    const reloadedLed = findComponentByLabel(
      h2.workspace.activeProject.schematic,
      'LED_MAIN',
      'io_led',
    );
    expect(reloadedLed.params.pinned).toBe(true);

    // Duplicate, delete, and bundle-import strictly via IndexedDB
    expect(await h2.workspace.duplicateStoredProject(savedId)).toBe(true);
    const listAfterDup = await h2.storageService.listProjects();
    expect(listAfterDup).toHaveLength(2);
    const dupSummary = listAfterDup.find((p) => p.id !== savedId);
    expect(dupSummary).toBeDefined();
    if (dupSummary) {
      h2.workspace.requestDeleteProject(dupSummary);
      await h2.workspace.confirmDeleteProject();
    }
    expect(await h2.storageService.listProjects()).toHaveLength(1);

    await h2.workspace.requestImportBundle(SAMPLE_BUNDLE_RAW_BY_SLUG['simple-8-bit-alu']);
    expect(h2.workspace.activeProject.title).toBe('Simple 8-Bit ALU');
    expect([...sharedStorage.snapshot().keys()]).toEqual([UI_PREFERENCES_STORAGE_KEY]);
  });

  // =========================================================================
  // R2 — Extended zoom-out range (1%–400%) & grid LOD
  // =========================================================================
  it('P10-R2-01: zoom range spans 1%..400% with adaptive ZOOM_STOPS and persists in PreferencesStore', async () => {
    expect(MIN_CAMERA_ZOOM).toBe(0.01);
    expect(FIT_MIN_ZOOM).toBe(0.01);
    expect(MIN_ZOOM_PERCENT).toBe(1);
    expect(MAX_CAMERA_ZOOM).toBe(4.0);
    expect(MAX_ZOOM_PERCENT).toBe(400);
    expect(FIT_MAX_ZOOM).toBe(1.5);

    const sharedStorage = new MemoryStorage();
    const h = await makeHarness({ sharedStorage });

    expect(h.workspace.preferences.zoomPercent).toBe(100);
    const expectedDown = [75, 50, 25, 20, 15, 10, 5, 2, 1];
    const observedDown: number[] = [];
    for (let i = 0; i < expectedDown.length; i++) {
      h.workspace.zoomOut();
      observedDown.push(h.workspace.preferences.zoomPercent);
    }
    expect(observedDown).toEqual(expectedDown);
    // Clamps at 1%
    h.workspace.zoomOut();
    expect(h.workspace.preferences.zoomPercent).toBe(1);

    // Step back up through ZOOM_STOPS to 400% and verify clamp
    for (let i = 0; i < ZOOM_STOPS.length + 2; i++) {
      h.workspace.zoomIn();
    }
    expect(h.workspace.preferences.zoomPercent).toBe(400);

    h.workspace.setZoomPercent(-50);
    expect(h.workspace.preferences.zoomPercent).toBe(1);
    h.workspace.setZoomPercent(999);
    expect(h.workspace.preferences.zoomPercent).toBe(400);
    h.workspace.setZoomPercent(2);
    expect(h.workspace.preferences.zoomPercent).toBe(2);

    const hReloaded = await makeHarness({ sharedStorage });
    expect(hReloaded.workspace.preferences.zoomPercent).toBe(2);
  });

  it('P10-R2-02: computeFitCamera, PixiSchematicRenderer, and computeGridLod scale cleanly from 1% to 400%', async () => {
    const h = await makeHarness();
    h.workspace.placeComponent('io_switch', pt(0, 0), { label: 'NW' });
    h.workspace.placeComponent('io_led', pt(4500, 2500), { label: 'SE' });

    const hugeFit = computeFitCamera(h.workspace.activeProject.schematic, {
      width: 1000,
      height: 700,
    });
    expect(hugeFit.zoom).toBe(0.01);

    const mediumDoc: SchematicDocument = {
      components: [
        {
          id: 1 as ComponentId,
          typeId: 'io_switch',
          x: asGridX(0),
          y: asGridY(0),
          rotation: 0,
          label: '',
          params: { defaultState: 0 },
        },
        {
          id: 2 as ComponentId,
          typeId: 'io_led',
          x: asGridX(400),
          y: asGridY(200),
          rotation: 0,
          label: '',
          params: { color: 'red' },
        },
      ],
      wires: [],
    };
    const mediumFit = computeFitCamera(mediumDoc, { width: 1000, height: 700 });
    expect(mediumFit.zoom).toBeGreaterThan(0.05);
    expect(mediumFit.zoom).toBeLessThan(0.25);

    const { renderer } = await createSampleRenderer(h.workspace, undefined, 1000, 700);
    activeRenderers.push(renderer);
    for (const pct of [1, 10, 25, 100, 400]) {
      h.workspace.setZoomPercent(pct);
      renderer.syncState(buildRendererStateFromWorkspace(h.workspace, pct));
      expect(renderer.getCamera().zoom).toBeCloseTo(pct / 100, 5);
    }

    expect(computeGridLod(1.0, true)).toMatchObject({
      showGrid: true,
      majorGridStepUnits: 5,
      majorLineAlpha: RENDERER_ALPHAS.gridMajorLine,
    });
    expect(computeGridLod(0.1, true)).toMatchObject({
      showGrid: true,
      majorGridStepUnits: 25,
      majorLineAlpha: RENDERER_ALPHAS.gridMajorLineMid,
    });
    expect(computeGridLod(0.01, true)).toMatchObject({
      showGrid: true,
      majorGridStepUnits: 125,
      majorLineAlpha: RENDERER_ALPHAS.gridMajorLineFar,
    });
  });

  // =========================================================================
  // R3 — Zoom-pinned interactive IO components
  // =========================================================================
  it('P10-R3-01: pinning is restricted to the 10 eligible IO types, gated in Inspector, undoable, stripped from netlist, and persisted', async () => {
    const expectedEligible = [
      'io_button',
      'io_switch',
      'io_input_8',
      'io_ascii_input',
      'io_led',
      'io_7seg',
      'io_color_led',
      'io_scope_8',
      'io_ascii_display',
      'io_dot_matrix_16',
    ];
    expect([...PINNABLE_IO_TYPE_IDS]).toEqual(expectedEligible);
    for (const typeId of expectedEligible) {
      expect(isPinnableIoType(typeId)).toBe(true);
    }
    for (const ineligible of [
      'io_clock',
      'io_const_1',
      'gate_and',
      'arith_alu_8',
      'mem_rw_64k',
      'port_input',
      'anno_tunnel',
      'anno_box',
      'custom_test',
    ]) {
      expect(isPinnableIoType(ineligible)).toBe(false);
    }

    expect(propertyInspectorRaw).toContain('isPinnableIoType(selectedComp.typeId)');
    expect(propertyInspectorRaw).toContain('disabled={workspace.activePeekIc !== null}');

    const sharedIdbFactory = new MemoryIDBFactory();
    const h = await makeHarness({ sharedIdbFactory });
    const sw = h.workspace.placeComponent('io_switch', pt(2, 2), { label: 'SW_P' });
    const clk = h.workspace.placeComponent('io_clock', pt(6, 2), { label: 'CLK_N' });
    const gate = h.workspace.placeComponent('gate_not', pt(10, 2), { label: 'INV_N' });
    expect(sw && clk && gate).toBeTruthy();
    if (!sw || !clk || !gate) return;

    // Attempting to pin ineligible types is ignored
    h.workspace.updateComponentProps(clk.id, { params: { pinned: true } });
    h.workspace.updateComponentProps(gate.id, { params: { pinned: true } });
    expect(
      h.workspace.activeProject.schematic.components.find((c) => c.id === clk.id)?.params.pinned,
    ).toBeUndefined();
    expect(
      h.workspace.activeProject.schematic.components.find((c) => c.id === gate.id)?.params.pinned,
    ).toBeUndefined();

    // Toggling pinned on eligible io_switch is undoable/redoable
    h.workspace.updateComponentProps(sw.id, { params: { pinned: true } });
    expect(
      h.workspace.activeProject.schematic.components.find((c) => c.id === sw.id)?.params.pinned,
    ).toBe(true);
    expect(h.workspace.undo()).toBe(true);
    expect(
      h.workspace.activeProject.schematic.components.find((c) => c.id === sw.id)?.params.pinned,
    ).toBeUndefined();
    expect(h.workspace.redo()).toBe(true);
    expect(
      h.workspace.activeProject.schematic.components.find((c) => c.id === sw.id)?.params.pinned,
    ).toBe(true);

    // Omitted from FlattenedNetlist
    const compiled = compileSchematic(h.workspace.activeProject.schematic, {
      netlistGeneration: 1,
      customIcs: h.workspace.customIcRegistry,
    });
    expect(compiled.ok).toBe(true);
    if (compiled.ok) {
      for (const comp of compiled.netlist.components) {
        expect('pinned' in comp.params).toBe(false);
      }
    }

    // Rejected if forced onto ineligible type in ProjectBundleV1
    const rawInvalidBundle = JSON.stringify({
      format: 'circuits-project-bundle',
      schemaVersion: 1,
      exportedAt: '2026-11-28T00:00:00.000Z',
      project: {
        schemaVersion: 1,
        id: 'invalid-pinned',
        title: 'Invalid Pinned',
        schematic: {
          components: [
            {
              id: 1,
              typeId: 'gate_not',
              x: 0,
              y: 0,
              rotation: 0,
              label: '',
              params: { pinned: true },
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
    expect(() => importProjectBundle(rawInvalidBundle)).toThrow();

    // Persists across IndexedDB save/load
    await h.workspace.saveActiveProject();
    const projectId = h.workspace.activeProject.id;
    const hReloaded = await makeHarness({ sharedIdbFactory });
    await hReloaded.workspace.requestOpenProject(projectId);
    expect(hReloaded.workspace.activeProject.id).toBe(projectId);
    const reloadedSw = findComponentByLabel(
      hReloaded.workspace.activeProject.schematic,
      'SW_P',
      'io_switch',
    );
    expect(reloadedSw.params.pinned).toBe(true);
  });

  it('P10-R3-02: corner-anchored pinnedHudLayer stays 100% across 1%–400% zooms, preserves world components, updates off-screen HUD + shared dot-matrix texture, and respects hudTopInset/pinnedEnabled', () => {
    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);
    try {
      const sw: PlacedComponent = {
        id: 1 as ComponentId,
        typeId: 'io_switch',
        x: asGridX(10),
        y: asGridY(10),
        rotation: 90,
        label: 'SW_PIN',
        params: { defaultState: 0, pinned: true },
      };
      const led: PlacedComponent = {
        id: 2 as ComponentId,
        typeId: 'io_led',
        x: asGridX(20),
        y: asGridY(10),
        rotation: 0,
        label: 'LED_PIN',
        params: { color: 'blue', pinned: true },
      };
      const matrix: PlacedComponent = {
        id: 4 as ComponentId,
        typeId: 'io_dot_matrix_16',
        x: asGridX(30),
        y: asGridY(10),
        rotation: 0,
        label: 'DOT_PIN',
        params: { color: 'red', pinned: true },
      };
      const clk: PlacedComponent = {
        id: 3 as ComponentId,
        typeId: 'io_clock',
        x: asGridX(2),
        y: asGridY(10),
        rotation: 0,
        label: 'CLK',
        params: { halfPeriodTicks: 5 },
      };
      const wire = {
        id: asWireId('w1'),
        x1: asGridX(11),
        y1: asGridY(12),
        x2: asGridX(20),
        y2: asGridY(11),
        bitWidth: 1 as const,
      };
      const viewport = { width: 1400, height: 900 };
      const syncBase = {
        components: [sw, led, matrix, clk],
        wires: [wire],
        customIcs: createCustomIcRegistry(),
        selectedComponentIds: [],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes: new Map([
          [sw.id, { out: asNodeId(0) }],
          [led.id, { in: asNodeId(0) }],
        ]),
        wireNodes: new Map([[wire.id, asNodeId(0)]]),
        junctionPoints: [],
        gridVisible: true,
        pinnedEnabled: true,
        hudTopInset: PINNED_HUD_LAYOUT.marginTop,
      };

      scene.setCamera({ panX: 0, panY: 0, zoom: 0.25 }, viewport);
      scene.syncState(syncBase);

      expect(stage.children).toHaveLength(3);
      expect(stage.children[2]).toBe(scene.pinnedHudLayer);
      expect(scene.worldContainer.children).toHaveLength(6);
      expect(scene.overlayLayer.children).toHaveLength(4);
      expect(scene.pinnedHudLayer.visible).toBe(true);
      expect(scene.pinnedHudLayer.children).toHaveLength(4); // pinnedTrayGfx + 3 HUD cards
      // World components, rotated body, and wires remain intact in worldContainer
      expect(scene.componentLayer.children).toHaveLength(4);
      expect(scene.wireLayer.children).toHaveLength(1);
      expect(scene.componentLayer.children[0]?.children[0]?.rotation).toBeCloseTo(Math.PI / 2, 4);

      const firstWrapper = scene.pinnedHudLayer.children[1] as Container;
      expect(firstWrapper.scale.x).toBeCloseTo(1, 4);
      expect(firstWrapper.children[2]?.alpha).toBeCloseTo(RENDERER_ALPHAS.pinnedBorderIdle, 4);
      const firstDisplay = firstWrapper.children[4] as Container;
      expect(firstDisplay.rotation).toBe(0);

      // Shared BufferImageSource + Texture between world io_dot_matrix_16 and HUD card
      const worldMatrixOuter = scene.componentLayer.children[2] as Container;
      const worldMatrixBody = worldMatrixOuter.children[0] as Container;
      const hudMatrixWrapper = scene.pinnedHudLayer.children[3] as Container;
      const hudMatrixDisplay = hudMatrixWrapper.children[4] as Container;
      const worldMatrixSprite = worldMatrixBody.children.find((ch) => ch instanceof Sprite);
      const hudMatrixSprite = hudMatrixDisplay.children.find((ch) => ch instanceof Sprite);
      expect(worldMatrixSprite).toBeInstanceOf(Sprite);
      expect(hudMatrixSprite).toBeInstanceOf(Sprite);
      if (worldMatrixSprite && hudMatrixSprite) {
        expect(hudMatrixSprite.texture).toBe(worldMatrixSprite.texture);
        expect(hudMatrixSprite.texture.source).toBe(worldMatrixSprite.texture.source);
      }

      // Active across all zoom levels (1%..400%)
      for (const zoom of [0.01, 0.25, 1.0, 4.0]) {
        scene.setCamera({ panX: 0, panY: 0, zoom }, viewport);
        expect(scene.pinnedHudLayer.visible).toBe(true);
        expect(firstWrapper.visible).toBe(true);
        expect(firstWrapper.scale.x).toBeCloseTo(1, 4);
      }

      // Pan world components far off-screen -> HUD remains visible and updateLiveSignals updates HUD + shared dot-matrix BufferImageSource
      scene.setCamera({ panX: -5000, panY: -5000, zoom: 0.25 }, viewport);
      expect(scene.pinnedHudLayer.children[1]?.visible).toBe(true);
      expect(scene.pinnedHudLayer.children[2]?.visible).toBe(true);
      expect(scene.pinnedHudLayer.children[3]?.visible).toBe(true);

      const sourceUpdateSpy = hudMatrixSprite
        ? vi.spyOn(hudMatrixSprite.texture.source, 'update')
        : null;
      scene.updateLiveSignals(
        new Uint8Array([1]),
        1,
        new Set(),
        () => undefined,
        undefined,
        (id, out) => {
          if (id === matrix.id && out !== undefined) {
            out.fill(0);
            out[0] = 1;
            return { data: out, dirtyGeneration: 1 };
          }
          return null;
        },
      );
      expect(sourceUpdateSpy).toHaveBeenCalledTimes(1);
      if (hudMatrixSprite) {
        const rgba = hudMatrixSprite.texture.source.resource as Uint8Array;
        expect(Array.from(rgba.slice(0, 8))).toEqual([255, 255, 255, 255, 0, 0, 0, 0]);
      }
      const hudLedWrapper = scene.pinnedHudLayer.children[2] as Container;
      const hudLedDisplay = hudLedWrapper.children[4] as Container;
      expect(hudLedDisplay.children[1]?.tint).toBe(RENDERER_LED_COLORS.blue.lit);

      // hudTopInset shifts cards cleanly below .hud-top-left / error-banner
      const initialCardY = firstWrapper.y;
      scene.syncState({ ...syncBase, hudTopInset: 60 });
      expect(firstWrapper.y - initialCardY).toBeCloseTo(60 - PINNED_HUD_LAYOUT.marginTop, 4);

      // Disabling global pinnedEnabled hides HUD non-destructively without altering world components
      scene.syncState({ ...syncBase, pinnedEnabled: false });
      expect(scene.pinnedHudLayer.visible).toBe(false);
      expect(scene.componentLayer.children).toHaveLength(4);
      expect(scene.componentLayer.children[0]?.children[0]?.rotation).toBeCloseTo(Math.PI / 2, 4);
    } finally {
      scene.destroy();
      destroyRendererAssets(assets);
    }
  });

  it('P10-R3-03: screen-space HUD actuator click, card select, double-click pan, and non-destructive P toggle + activePeekIc suppression work end-to-end with Wasm', async () => {
    const h = await makeHarness();
    const swPinned = h.workspace.placeComponent('io_switch', pt(4, 4), {
      label: 'SW_PIN',
      params: { defaultState: 0, pinned: true },
    });
    const ledSw = h.workspace.placeComponent('io_led', pt(10, 4), {
      label: 'LED_SW',
      params: { color: 'green' },
    });
    const btnPinned = h.workspace.placeComponent('io_button', pt(4, 14), {
      label: 'BTN_PIN',
      params: { pinned: true },
    });
    const ledBtn = h.workspace.placeComponent('io_led', pt(10, 14), {
      label: 'LED_BTN',
      params: { color: 'blue' },
    });
    const swUnpinned = h.workspace.placeComponent('io_switch', pt(24, 4), {
      label: 'SW_UNPIN',
      params: { defaultState: 0 },
    });
    expect(swPinned && ledSw && btnPinned && ledBtn && swUnpinned).toBeTruthy();
    if (!swPinned || !ledSw || !btnPinned || !ledBtn || !swUnpinned) return;

    h.workspace.commitWireRoute([pt(6, 5), pt(10, 5)]);
    h.workspace.commitWireRoute([pt(6, 15), pt(10, 15)]);
    await runWorkerTicksAndPoll(h, 2);
    expect(readLedLevel(h.workspace, ledSw.id)).toBe(0);
    expect(readLedLevel(h.workspace, ledBtn.id)).toBe(0);

    const viewport = { width: 1200, height: 800 };
    let camera = { panX: -4000, panY: -4000, zoom: 0.2 };
    const makeCtx = () => ({
      schematic: h.workspace.activeProject.schematic,
      customIcs: h.workspace.customIcRegistry,
      toolMode: h.workspace.effectiveToolMode,
      armedComponentTypeId: h.workspace.armedComponentTypeId,
      ghostRotation: h.workspace.ghostRotation,
      selectedComponentIds: h.workspace.selectedComponentIds,
      selectedWireIds: h.workspace.selectedWireIds,
      snapToGrid: h.workspace.preferences.snapToGrid,
      readOnly: h.workspace.activePeekIc !== null,
      camera,
      viewport,
      pinnedEnabled:
        h.workspace.activePeekIc !== null ? false : h.workspace.preferences.pinnedEnabled,
      hudTopInset: 16,
    });

    const ctrl = createCanvasInteractionController(makeCtx());
    const applyEffects = (effs: ReturnType<typeof ctrl.handlePointerDown>): void => {
      for (const eff of effs) {
        if (eff.type === 'toggle-switch') {
          h.workspace.toggleSwitch(eff.componentId);
        } else if (eff.type === 'press-button') {
          h.workspace.pressButton(eff.componentId);
        } else if (eff.type === 'release-button') {
          h.workspace.releaseButton(eff.componentId);
        } else if (eff.type === 'select') {
          h.workspace.selectComponents(eff.componentIds, eff.wireIds);
        } else if (eff.type === 'clear-selection') {
          h.workspace.clearSelection();
        } else if (eff.type === 'camera-changed') {
          camera = eff.camera;
        }
      }
      ctrl.updateContext(makeCtx());
    };

    const hudLayout = computePinnedHudLayout(
      h.workspace.activeProject.schematic.components,
      viewport,
      h.workspace.preferences.pinnedEnabled,
      16,
    );
    expect(hudLayout.hudScale).toBe(1);
    expect(hudLayout.cards).toHaveLength(2);
    const swCard = hudLayout.cards.find((c) => c.component.id === swPinned.id);
    const btnCard = hudLayout.cards.find((c) => c.component.id === btnPinned.id);
    expect(swCard && btnCard).toBeTruthy();
    if (!swCard || !btnCard) return;

    // 1. Screen-space HUD actuator click toggles switch & drives Wasm simulation
    const swActHit = hitTestPinnedHudPoint(
      swCard.cardCenterX,
      swCard.cardCenterY,
      h.workspace.activeProject.schematic,
      viewport,
      h.workspace.preferences.pinnedEnabled,
    );
    expect(swActHit).toMatchObject({
      kind: 'inner-actuator',
      component: swPinned,
      actuatorId: 'switch',
    });
    applyEffects(
      ctrl.handlePointerDown({
        pointerId: 1,
        button: 0,
        screenX: swCard.cardCenterX,
        screenY: swCard.cardCenterY,
        detail: 1,
      }),
    );
    applyEffects(
      ctrl.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: swCard.cardCenterX,
        screenY: swCard.cardCenterY,
        detail: 1,
      }),
    );
    await runWorkerTicksAndPoll(h, 2);
    expect(readLedLevel(h.workspace, ledSw.id)).toBe(1);

    // 2. Screen-space HUD button press & release drives Wasm simulation
    applyEffects(
      ctrl.handlePointerDown({
        pointerId: 2,
        button: 0,
        screenX: btnCard.cardCenterX,
        screenY: btnCard.cardCenterY,
        detail: 1,
      }),
    );
    await runWorkerTicksAndPoll(h, 2);
    expect(readLedLevel(h.workspace, ledBtn.id)).toBe(1);
    applyEffects(
      ctrl.handlePointerUp({
        pointerId: 2,
        button: 0,
        screenX: btnCard.cardCenterX,
        screenY: btnCard.cardCenterY,
        detail: 1,
      }),
    );
    await runWorkerTicksAndPoll(h, 2);
    expect(readLedLevel(h.workspace, ledBtn.id)).toBe(0);

    // 3. Card body single-click selects without dragging or starting marquee; Shift+Click toggles multi-select
    const swBorderX = swCard.screenRect.minX + 2;
    const swBorderY = swCard.screenRect.minY + 2;
    expect(
      hitTestPinnedHudPoint(
        swBorderX,
        swBorderY,
        h.workspace.activeProject.schematic,
        viewport,
        true,
      )?.kind,
    ).toBe('hud-component');

    applyEffects(
      ctrl.handlePointerDown({
        pointerId: 3,
        button: 0,
        screenX: swBorderX,
        screenY: swBorderY,
        detail: 1,
      }),
    );
    const moveEffs = ctrl.handlePointerMove({
      pointerId: 3,
      button: 0,
      screenX: swBorderX + 12,
      screenY: swBorderY + 12,
      detail: 1,
    });
    expect(moveEffs).toEqual([]);
    expect(ctrl.getSnapshot().mode).toBe('idle');
    expect(ctrl.getSnapshot().marqueeRect).toBeNull();
    applyEffects(
      ctrl.handlePointerUp({
        pointerId: 3,
        button: 0,
        screenX: swBorderX + 12,
        screenY: swBorderY + 12,
        detail: 1,
      }),
    );
    expect(h.workspace.selectedComponentIds).toEqual([swPinned.id]);

    const btnBorderX = btnCard.screenRect.minX + 2;
    const btnBorderY = btnCard.screenRect.minY + 2;
    applyEffects(
      ctrl.handlePointerDown({
        pointerId: 4,
        button: 0,
        screenX: btnBorderX,
        screenY: btnBorderY,
        shiftKey: true,
        detail: 1,
      }),
    );
    applyEffects(
      ctrl.handlePointerUp({
        pointerId: 4,
        button: 0,
        screenX: btnBorderX,
        screenY: btnBorderY,
        shiftKey: true,
        detail: 1,
      }),
    );
    expect(h.workspace.selectedComponentIds).toEqual([swPinned.id, btnPinned.id]);

    // 4. Double-click HUD card pans camera to center the component in viewport
    applyEffects(
      ctrl.handlePointerDown({
        pointerId: 5,
        button: 0,
        screenX: swBorderX,
        screenY: swBorderY,
        detail: 2,
      }),
    );
    applyEffects(
      ctrl.handlePointerUp({
        pointerId: 5,
        button: 0,
        screenX: swBorderX,
        screenY: swBorderY,
        detail: 2,
      }),
    );
    const swBounds = getComponentWorldBounds(swPinned, h.workspace.customIcRegistry);
    const swWorldCx = (swBounds.minX + swBounds.maxX) / 2;
    const swWorldCy = (swBounds.minY + swBounds.maxY) / 2;
    expect(camera.zoom).toBe(0.2);
    expect(swWorldCx * camera.zoom + camera.panX).toBeCloseTo(viewport.width / 2, 4);
    expect(swWorldCy * camera.zoom + camera.panY).toBeCloseTo(viewport.height / 2, 4);

    // 5. Non-destructive global Pinned toggle (UIPreferences, togglePinnedEnabled, P shortcut, UI chrome, activePeekIc suppression)
    expect(DEFAULT_UI_PREFERENCES.pinnedEnabled).toBe(true);
    expect(h.workspace.preferences.pinnedEnabled).toBe(true);
    await h.workspace.saveActiveProject();
    expect(h.workspace.isDirty).toBe(false);

    const pKeyOff = h.dispatchKeydown({ key: 'p', targetTagName: 'BODY' });
    expect(pKeyOff.handled).toBe(true);
    expect(h.workspace.preferences.pinnedEnabled).toBe(false);
    expect(h.workspace.isDirty).toBe(false);
    expect(
      h.workspace.activeProject.schematic.components.find((c) => c.id === swPinned.id)?.params
        .pinned,
    ).toBe(true);
    expect(
      hitTestPinnedHudPoint(
        swCard.cardCenterX,
        swCard.cardCenterY,
        h.workspace.activeProject.schematic,
        viewport,
        h.workspace.preferences.pinnedEnabled,
      ),
    ).toBeNull();
    // Undo does not mutate UIPreferences.pinnedEnabled
    h.workspace.undo();
    expect(h.workspace.preferences.pinnedEnabled).toBe(false);

    h.workspace.togglePinnedEnabled();
    expect(h.workspace.preferences.pinnedEnabled).toBe(true);

    expect(schematicViewportRaw).toContain('.pinned-pill');
    expect(schematicViewportRaw).toContain('workspace.togglePinnedEnabled()');
    expect(schematicViewportRaw).toContain('Pinned: {workspace.preferences.pinnedEnabled');
    expect(schematicViewportRaw).toContain('disabled={workspace.activePeekIc !== null}');
    expect(propertyInspectorRaw).toContain('PINNED HUD DISPLAY');
    expect(propertyInspectorRaw).toContain('Pin to corner HUD');
    expect(pixiCanvasRaw).toContain('pinnedEnabled: false');

    // activePeekIc suppresses P shortcut & HUD
    const pIn = h.workspace.placeComponent('port_input', pt(0, 30), { label: 'in0' });
    const pOut = h.workspace.placeComponent('port_output', pt(6, 30), { label: 'out0' });
    expect(pIn && pOut).toBeTruthy();
    if (!pIn || !pOut) return;
    h.workspace.commitWireRoute([pt(2, 31), pt(6, 31)]);
    h.workspace.openPackageIcModal();
    h.workspace.setPackageIcName('HudPeekChip');
    expect(h.workspace.confirmPackageIc()).toBe(true);
    const icDef = [...h.workspace.customIcRegistry.values()][0];
    expect(icDef).toBeDefined();
    if (!icDef) return;
    const icComp = h.workspace.placeComponent(icDef.typeId as CustomComponentTypeId, pt(10, 30));
    expect(icComp).toBeTruthy();
    if (!icComp) return;
    h.workspace.enterIcPeek(icComp.typeId as CustomComponentTypeId);
    expect(h.workspace.activePeekIc).not.toBeNull();
    expect(h.dispatchKeydown({ key: 'p', targetTagName: 'BODY' }).handled).toBe(false);
    expect(h.workspace.preferences.pinnedEnabled).toBe(true);
  });

  it('P10-R3-04: dot-matrix-switch-scanner pins solely io_dot_matrix_16 (id 366) in the corner HUD while all 256 switches stay unpinned and clickable', async () => {
    const h = await makeHarness();
    await h.workspace.openProjectManagerModal();
    h.workspace.setProjectManagerTab('samples');
    await vi.waitFor(() => {
      expect(h.workspace.samplesManifestStatus).toBe('ready');
    });
    const sample = h.workspace.samplesList.find((s) => s.id === 'dot-matrix-switch-scanner');
    expect(sample).toBeDefined();
    if (!sample) return;

    await h.workspace.requestLoadSample(sample);
    await h.workspace.waitForWorkerSync();

    const schematic = h.workspace.activeProject.schematic;
    const switches = schematic.components.filter((c) => c.typeId === 'io_switch');
    const displays = schematic.components.filter((c) => c.typeId === 'io_dot_matrix_16');
    const clocks = schematic.components.filter((c) => c.typeId === 'io_clock');

    expect(switches).toHaveLength(256);
    expect(displays).toHaveLength(1);
    expect(clocks).toHaveLength(1);
    expect(switches.every((sw) => sw.params.pinned !== true)).toBe(true);
    expect(displays[0]?.id).toBe(366 as ComponentId);
    expect(displays[0]?.params.pinned).toBe(true);
    expect(clocks[0]?.params.pinned).toBeUndefined();

    const viewport = { width: 1280, height: 800 };
    const hudLayout = computePinnedHudLayout(schematic.components, viewport, true, 16);
    expect(hudLayout.hudScale).toBe(1);
    expect(hudLayout.cards).toHaveLength(1);
    expect(hudLayout.cards[0]?.component.id).toBe(366 as ComponentId);

    const { renderer, stage } = await createSampleRenderer(h.workspace, undefined, 1280, 800);
    activeRenderers.push(renderer);
    renderer.syncState(buildRendererStateFromWorkspace(h.workspace, 50));
    expect(stage.children).toHaveLength(3);
    const pinnedHudLayer = stage.children?.[2];
    expect(pinnedHudLayer?.visible).toBe(true);
    expect(pinnedHudLayer?.children).toHaveLength(2); // pinnedTrayGfx + 1 dot-matrix card

    // Switches remain unpinned and directly clickable at comfortable 50% zoom
    const firstSwitch = switches[0];
    expect(firstSwitch).toBeDefined();
    if (firstSwitch) {
      const swHit = hitTestCanvasPoint(
        (firstSwitch.x + 1) * UNIT_PX,
        (firstSwitch.y + 1) * UNIT_PX,
        schematic,
        0.5,
      );
      expect(swHit).toMatchObject({
        kind: 'inner-actuator',
        component: firstSwitch,
        actuatorId: 'switch',
      });
    }
    const fit = computeFitCamera(schematic, viewport);
    expect(fit.zoom).toBeLessThan(0.25);
    expect(
      displays[0] ? getEffectiveComponentWorldBounds(displays[0], fit.zoom) : null,
    ).not.toBeNull();
  });

  // =========================================================================
  // R4 — Disable auto-connect on duplicate & canvas drop; preserve drag-move
  // =========================================================================
  it('P10-R4-01: dropping a component onto existing wires or overlapping pins leaves it isolated with zero connections', async () => {
    const h = await makeHarness();
    const sw = h.workspace.placeComponent('io_switch', pt(0, 0), {
      label: 'SW',
      params: { defaultState: 1 },
    });
    const ledEnd = h.workspace.placeComponent('io_led', pt(12, 0), { label: 'LED_END' });
    expect(sw && ledEnd).toBeTruthy();
    if (!sw || !ledEnd) return;

    h.workspace.commitWireRoute([pt(2, 1), pt(12, 1)]);
    await runWorkerTicksAndPoll(h, 2);
    expect(readLedLevel(h.workspace, ledEnd.id)).toBe(1);

    // Drop an LED directly onto the live horizontal wire at (6, 1) and a NOT gate overlapping sw.out at (2, 1)
    const droppedLed = h.workspace.placeComponent('io_led', pt(6, 0), { label: 'LED_DROP' });
    const droppedNot = h.workspace.placeComponent('gate_not', pt(2, 0), { label: 'NOT_DROP' });
    expect(droppedLed && droppedNot).toBeTruthy();
    if (!droppedLed || !droppedNot) return;

    expect(droppedLed.isolatedPins).toEqual(['in']);
    expect(droppedNot.isolatedPins).toEqual(['in', 'out']);
    expect(h.workspace.compileDiagnostics).toEqual([]);

    await runWorkerTicksAndPoll(h, 2);
    expect(readLedLevel(h.workspace, droppedLed.id)).toBe(0);
    assertComponentPinSignals(h.workspace, droppedNot.id, { in: 0, out: 1 });
  });

  it('P10-R4-02: duplicating components clones zero wires and leaves overlapping pins isolated across save/reload', async () => {
    const sharedIdbFactory = new MemoryIDBFactory();
    const h = await makeHarness({ sharedIdbFactory });

    const sw = h.workspace.placeComponent('io_switch', pt(0, 0), {
      label: 'SRC_SW',
      params: { defaultState: 1 },
    });
    const led = h.workspace.placeComponent('io_led', pt(12, 0), { label: 'SRC_LED' });
    expect(sw && led).toBeTruthy();
    if (!sw || !led) return;

    // Live 1-driven wire along y=1 (x=2..12) AND y=3 (x=2..12) where (+2,+2) duplicate lands
    h.workspace.commitWireRoute([pt(2, 1), pt(12, 1)]);
    const sw2 = h.workspace.placeComponent('io_switch', pt(0, 2), {
      label: 'RAIL_SW',
      params: { defaultState: 1 },
    });
    expect(sw2).toBeTruthy();
    if (!sw2) return;
    h.workspace.commitWireRoute([pt(2, 3), pt(12, 3)]);

    // Place an LED at (4, 0) without connecting, then move to (4,0)? Actually test duplicate of sw & wired LED
    h.workspace.selectComponent(led.id);
    const wireCountBefore = h.workspace.activeProject.schematic.wires.length;
    const dupComps = h.workspace.duplicateSelected();
    expect(dupComps).toHaveLength(1);
    expect(h.workspace.activeProject.schematic.wires).toHaveLength(wireCountBefore);

    const dupLed = dupComps[0];
    expect(dupLed).toBeDefined();
    if (!dupLed) return;
    // Duplicated LED lands at (14, 2) -> in pin at (14, 3); also duplicate a component overlapping y=3 rail
    const railLed = h.workspace.placeComponent('io_led', pt(4, 0), { label: 'RAIL_LED' });
    expect(railLed).toBeTruthy();
    if (!railLed) return;
    h.workspace.selectComponent(railLed.id);
    const dupOverlapping = h.workspace.duplicateSelected();
    const dupRailLed = dupOverlapping[0];
    expect(dupRailLed).toBeDefined();
    if (!dupRailLed) return;
    // Placed at (4,0) -> (+2,+2) = (6,2), pin in at (6,3) overlapping the y=3 live wire!
    expect(dupRailLed.isolatedPins).toEqual(['in']);

    await runWorkerTicksAndPoll(h, 2);
    expect(readLedLevel(h.workspace, dupRailLed.id)).toBe(0);

    // Pure wire selection still duplicates wires cleanly
    const wireId = h.workspace.activeProject.schematic.wires[0]?.id;
    expect(wireId).toBeDefined();
    if (wireId) {
      h.workspace.selectWire(wireId);
      const wiresBeforePureDup = h.workspace.activeProject.schematic.wires.length;
      h.workspace.duplicateSelected();
      expect(h.workspace.activeProject.schematic.wires.length).toBeGreaterThan(wiresBeforePureDup);
    }

    // isolatedPins persists through IndexedDB save + reload
    await h.workspace.saveActiveProject();
    const pid = h.workspace.activeProject.id;
    const hReloaded = await makeHarness({ sharedIdbFactory });
    await hReloaded.workspace.requestOpenProject(pid);
    expect(hReloaded.workspace.activeProject.id).toBe(pid);
    const reloadedDup = hReloaded.workspace.activeProject.schematic.components.find(
      (c) => c.id === dupRailLed.id,
    );
    expect(reloadedDup?.isolatedPins).toEqual(['in']);
  });

  it('P10-R4-03: dragging an existing or isolated component over wires preserves auto-connect and commitWireRoute clears endpoint isolation with Undo/Redo', async () => {
    const h = await makeHarness();
    const sw = h.workspace.placeComponent('io_switch', pt(0, 0), {
      label: 'SW',
      params: { defaultState: 1 },
    });
    const endLed = h.workspace.placeComponent('io_led', pt(16, 0), { label: 'END' });
    expect(sw && endLed).toBeTruthy();
    if (!sw || !endLed) return;

    h.workspace.commitWireRoute([pt(2, 1), pt(16, 1)]);
    await runWorkerTicksAndPoll(h, 2);

    // Case A: Drop isolated LED on wire, then drag-move onto (8, 1) -> auto-connects & undo restores isolation
    const droppedLed = h.workspace.placeComponent('io_led', pt(6, 0), { label: 'DRAG_LED' });
    expect(droppedLed?.isolatedPins).toEqual(['in']);
    if (!droppedLed) return;
    await runWorkerTicksAndPoll(h, 2);
    expect(readLedLevel(h.workspace, droppedLed.id)).toBe(0);

    h.workspace.moveComponentsWithRubberBand([droppedLed.id], 2, 0);
    const movedLed = h.workspace.activeProject.schematic.components.find(
      (c) => c.id === droppedLed.id,
    );
    expect(movedLed?.isolatedPins).toBeUndefined();
    await runWorkerTicksAndPoll(h, 2);
    expect(readLedLevel(h.workspace, droppedLed.id)).toBe(1);

    expect(h.workspace.undo()).toBe(true);
    const undoneLed = h.workspace.activeProject.schematic.components.find(
      (c) => c.id === droppedLed.id,
    );
    expect(undoneLed?.isolatedPins).toEqual(['in']);
    await runWorkerTicksAndPoll(h, 2);
    expect(readLedLevel(h.workspace, droppedLed.id)).toBe(0);

    expect(h.workspace.redo()).toBe(true);
    await runWorkerTicksAndPoll(h, 2);
    expect(readLedLevel(h.workspace, droppedLed.id)).toBe(1);

    // Case B: Existing non-isolated LED dragged onto wire auto-connects
    const existingLed = h.workspace.placeComponent('io_led', pt(10, 4), { label: 'EXIST_LED' });
    expect(existingLed?.isolatedPins).toBeUndefined();
    if (!existingLed) return;
    h.workspace.moveComponentsWithRubberBand([existingLed.id], 0, -4);
    await runWorkerTicksAndPoll(h, 2);
    expect(readLedLevel(h.workspace, existingLed.id)).toBe(1);

    // Case C: commitWireRoute clears isolatedPins only for the targeted endpoint pin
    const droppedNot = h.workspace.placeComponent('gate_not', pt(2, 0), { label: 'ROUTE_NOT' });
    expect(droppedNot?.isolatedPins).toEqual(['in', 'out']);
    if (!droppedNot) return;
    // Zero-length route is a no-op; route from (2, 1) to (2, 2) to connect droppedNot.in explicitly
    h.workspace.commitWireRoute([pt(2, 1), pt(2, 2)]);
    const clearedNot = h.workspace.activeProject.schematic.components.find(
      (c) => c.id === droppedNot.id,
    );
    expect(clearedNot?.isolatedPins).toEqual(['out']);
    await runWorkerTicksAndPoll(h, 2);
    assertComponentPinSignals(h.workspace, droppedNot.id, { in: 1, out: 0 });
    expect(h.workspace.undo()).toBe(true);
    const reIsolatedNot = h.workspace.activeProject.schematic.components.find(
      (c) => c.id === droppedNot.id,
    );
    expect(reIsolatedNot?.isolatedPins).toEqual(['in', 'out']);
  });

  // =========================================================================
  // R5 — Simple 8-Bit ALU Sample (SAMPLE-07)
  // =========================================================================
  it('P10-R5-01: Simple 8-Bit ALU manifest entry and bundle load cleanly with 3 inputs, 1 scope, 4 status LEDs, and zero wire crossings', async () => {
    const manifest = parseSampleManifest(SAMPLE_MANIFEST_RAW);
    expect(manifest.samples).toHaveLength(8);
    expect(manifest.samples[6]).toMatchObject({
      id: 'simple-8-bit-alu',
      title: 'Simple 8-Bit ALU',
      path: '/samples/simple-8-bit-alu.json',
      docPath: 'docs/samples/simple-8-bit-alu.md',
    });

    const raw = SAMPLE_BUNDLE_RAW_BY_SLUG['simple-8-bit-alu'];
    const imported = importProjectBundle(raw, { preserveId: false });
    expect(imported.customIcs).toEqual([]);
    assertAllWiresOrthogonal(imported.schematic.wires);

    const h = await makeHarness();
    await h.workspace.openProjectManagerModal();
    h.workspace.setProjectManagerTab('samples');
    await vi.waitFor(() => {
      expect(h.workspace.samplesManifestStatus).toBe('ready');
    });
    const entry = h.workspace.samplesList.find((s) => s.id === 'simple-8-bit-alu');
    expect(entry).toBeDefined();
    if (!entry) return;

    await h.workspace.requestLoadSample(entry);
    await h.workspace.waitForWorkerSync();
    expect(h.workspace.compileDiagnostics).toEqual([]);

    const s = h.workspace.activeProject.schematic;
    expect(s.components.filter((c) => c.typeId === 'io_input_8')).toHaveLength(3);
    expect(s.components.filter((c) => c.typeId === 'arith_alu_8')).toHaveLength(1);
    const scopes = s.components.filter((c) => c.typeId === 'io_scope_8');
    const leds = s.components.filter((c) => c.typeId === 'io_led');
    expect(scopes).toHaveLength(1);
    expect(leds).toHaveLength(4);

    // Verify 4 status LEDs at (32, 19/23/27/31), anno_box id: 3 height 30, >= 20px label clearance, and zero wire crossings
    expect(leds.map((l) => ({ label: l.label, x: l.x, y: l.y }))).toEqual([
      { label: 'ZERO', x: 32, y: 19 },
      { label: 'CARRY', x: 32, y: 23 },
      { label: 'NEG', x: 32, y: 27 },
      { label: 'OVF', x: 32, y: 31 },
    ]);
    const outputBox = s.components.find(
      (c) => c.id === (3 as ComponentId) && c.typeId === 'anno_box',
    );
    expect(outputBox?.params.height).toBe(30);

    const maxLabelHeightPx = RENDERER_TYPOGRAPHY.primaryLabelSizePx + 3;
    if (scopes[0]) {
      let prevUpperBounds = getComponentWorldBounds(scopes[0]);
      for (const led of leds) {
        const anchor = getComponentLabelAnchor(led, false);
        const labelTopPx = anchor.y - maxLabelHeightPx;
        expect(labelTopPx - prevUpperBounds.maxY).toBeGreaterThanOrEqual(20);
        prevUpperBounds = getComponentWorldBounds(led);
      }
    }

    // Zero wire crossings across all orthogonal segments
    for (let i = 0; i < s.wires.length; i++) {
      const a = s.wires[i];
      if (!a) continue;
      for (let j = i + 1; j < s.wires.length; j++) {
        const b = s.wires[j];
        if (!b) continue;
        const aHoriz = a.y1 === a.y2;
        const bHoriz = b.y1 === b.y2;
        if (aHoriz === bHoriz) continue;
        const hWire = aHoriz ? a : b;
        const vWire = aHoriz ? b : a;
        const hMinX = Math.min(hWire.x1, hWire.x2);
        const hMaxX = Math.max(hWire.x1, hWire.x2);
        const vMinY = Math.min(vWire.y1, vWire.y2);
        const vMaxY = Math.max(vWire.y1, vWire.y2);
        const crossesInterior =
          vWire.x1 > hMinX && vWire.x1 < hMaxX && hWire.y1 > vMinY && hWire.y1 < vMaxY;
        expect(crossesInterior).toBe(false);
      }
    }
  });

  it('P10-R5-02: Simple 8-Bit ALU simulates all 8 opcodes, flags, unwired selector bits, and Wasm/Mock parity', async () => {
    const h = await makeHarness();
    await h.workspace.openProjectManagerModal();
    h.workspace.setProjectManagerTab('samples');
    await vi.waitFor(() => {
      expect(h.workspace.samplesManifestStatus).toBe('ready');
    });
    const entry = h.workspace.samplesList.find((s) => s.id === 'simple-8-bit-alu');
    expect(entry).toBeDefined();
    if (!entry) return;
    await h.workspace.requestLoadSample(entry);
    await h.workspace.waitForWorkerSync();

    const s = h.workspace.activeProject.schematic;
    const opA = findComponentByLabel(s, 'Operand A', 'io_input_8');
    const opB = findComponentByLabel(s, 'Operand B', 'io_input_8');
    const opcode = findComponentByLabel(s, 'Opcode [2:0]', 'io_input_8');
    const resultScope = findComponentByLabel(s, 'Result', 'io_scope_8');
    const ledZero = findComponentByLabel(s, 'ZERO', 'io_led');
    const ledCarry = findComponentByLabel(s, 'CARRY', 'io_led');
    const ledNeg = findComponentByLabel(s, 'NEG', 'io_led');
    const ledOvf = findComponentByLabel(s, 'OVF', 'io_led');

    await runWorkerTicksAndPoll(h, 1);
    expect(readScopeByte(h.workspace, resultScope.id)).toBe(8);
    expect(readLedLevel(h.workspace, ledZero.id)).toBe(0);
    expect(readLedLevel(h.workspace, ledCarry.id)).toBe(0);
    expect(readLedLevel(h.workspace, ledNeg.id)).toBe(0);
    expect(readLedLevel(h.workspace, ledOvf.id)).toBe(0);

    // All 8 opcodes + status flags + bit-3 ignore + reset
    const vectors: ReadonlyArray<{
      readonly op: number;
      readonly a: number;
      readonly b: number;
      readonly result: number;
      readonly zero: 0 | 1;
      readonly carry: 0 | 1;
      readonly neg: 0 | 1;
      readonly ovf: 0 | 1;
    }> = [
      { op: 1, a: 5, b: 5, result: 0, zero: 1, carry: 0, neg: 0, ovf: 0 },
      { op: 0, a: 200, b: 100, result: 44, zero: 0, carry: 1, neg: 0, ovf: 0 },
      { op: 0, a: 127, b: 1, result: 128, zero: 0, carry: 0, neg: 1, ovf: 1 },
      { op: 2, a: 0x81, b: 0, result: 0x03, zero: 0, carry: 1, neg: 0, ovf: 0 },
      { op: 3, a: 0x81, b: 0, result: 0xc0, zero: 0, carry: 1, neg: 1, ovf: 0 },
      { op: 4, a: 0xaa, b: 0x55, result: 0x00, zero: 1, carry: 0, neg: 0, ovf: 0 },
      { op: 5, a: 0xaa, b: 0x55, result: 0xff, zero: 0, carry: 0, neg: 1, ovf: 0 },
      { op: 6, a: 0xaa, b: 0x55, result: 0xff, zero: 0, carry: 0, neg: 1, ovf: 0 },
      { op: 7, a: 0x80, b: 0, result: 0x80, zero: 0, carry: 1, neg: 1, ovf: 1 },
      { op: 8, a: 5, b: 3, result: 8, zero: 0, carry: 0, neg: 0, ovf: 0 },
    ];
    for (const v of vectors) {
      h.workspace.pokeByteInput(opcode.id, v.op);
      h.workspace.pokeByteInput(opA.id, v.a);
      h.workspace.pokeByteInput(opB.id, v.b);
      await runWorkerTicksAndPoll(h, 1);
      expect(readScopeByte(h.workspace, resultScope.id)).toBe(v.result);
      expect(readLedLevel(h.workspace, ledZero.id)).toBe(v.zero);
      expect(readLedLevel(h.workspace, ledCarry.id)).toBe(v.carry);
      expect(readLedLevel(h.workspace, ledNeg.id)).toBe(v.neg);
      expect(readLedLevel(h.workspace, ledOvf.id)).toBe(v.ovf);
    }

    await h.workspace.reset();
    await h.workspace.waitForWorkerSync();
    await runWorkerTicksAndPoll(h, 1);
    expect(readScopeByte(h.workspace, resultScope.id)).toBe(8);
    expect(readLedLevel(h.workspace, ledZero.id)).toBe(0);

    // WasmSimBackend vs MockSimBackend parity on NEG (OP=7, A=0x80)
    const compiled = compileSchematic(s, {
      netlistGeneration: 1,
      customIcs: h.workspace.customIcRegistry,
    });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const wasm = await createDefaultSimBackend();
    const mock = new MockSimBackend();
    activeBackends.push(wasm, mock);
    const nlJson = JSON.stringify(compiled.netlist);
    wasm.loadNetlist(nlJson, 'coldReset', [], compiled.netlist.nodeCount);
    mock.loadNetlist(nlJson, 'coldReset', [], compiled.netlist.nodeCount);

    wasm.applyInputPoke(opcode.id, INPUT_KIND_BYTE_SET, 7);
    wasm.applyInputPoke(opA.id, INPUT_KIND_BYTE_SET, 0x80);
    mock.applyInputPoke(opcode.id, INPUT_KIND_BYTE_SET, 7);
    mock.applyInputPoke(opA.id, INPUT_KIND_BYTE_SET, 0x80);
    wasm.advanceTicks(1n);
    mock.advanceTicks(1n);
    const wStates = new Uint8Array(compiled.netlist.nodeCount);
    const mStates = new Uint8Array(compiled.netlist.nodeCount);
    wasm.copyNodeStatesTo(wStates);
    mock.copyNodeStatesTo(mStates);
    expect(Array.from(wStates)).toEqual(Array.from(mStates));
  });
});
