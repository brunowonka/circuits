import { afterEach, describe, expect, it, vi } from 'vitest';
import { type GridX, type GridY, asGridX, asGridY } from '../core';
import { type PixiSchematicRenderer, RENDERER_LED_COLORS } from '../renderer';
import { createProjectStorageService, createSampleCatalogService } from '../storage';
import { createWorkspaceStore } from '../ui/state/workspace.svelte';
import { SIM_STATUS_PAUSED, SIM_STATUS_RUNNING, SimulationClient } from '../worker';
import {
  type E2EWorkspaceHarness,
  createE2EWorkspaceHarness,
  runWorkerTicksAndPoll,
} from './harness';
import {
  InMemoryWorkerTransport,
  MemoryIDBFactory,
  MemoryStorage,
  MockRafScheduler,
} from './mocks';
import {
  SEVEN_SEG_BLANK_VECTOR,
  SEVEN_SEG_DIGIT_TRUTH_TABLE,
  buildRendererStateFromWorkspace,
  collectDisplayTexts,
  createSampleFetchFn,
  createSampleRenderer,
  findComponentByLabel,
  findComponentInBox,
  getWorldLayers,
  readLedLevel,
  readScopeByte,
  readSevenSegPins,
  walkDisplayTree,
} from './sampleFixtures';

const activeHarnesses: E2EWorkspaceHarness[] = [];
const activeRenderers: PixiSchematicRenderer[] = [];
const activeStores: ReturnType<typeof createWorkspaceStore>[] = [];

async function makeHarness(
  options: Parameters<typeof createE2EWorkspaceHarness>[0] = {},
): Promise<E2EWorkspaceHarness> {
  const h = await createE2EWorkspaceHarness({
    manualStepping: true,
    autoStartPolling: false,
    fetchFn: createSampleFetchFn(),
    ...options,
  });
  activeHarnesses.push(h);
  return h;
}

function pt(x: number, y: number): { readonly x: GridX; readonly y: GridY } {
  return { x: asGridX(x), y: asGridY(y) };
}

async function loadSampleSlug(
  h: E2EWorkspaceHarness,
  slug:
    | '8-bit-adder-with-gates'
    | '8-bit-counter-with-gates'
    | 'flip-flops-with-gates'
    | '7-segment-encoder',
): Promise<void> {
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

afterEach(() => {
  while (activeStores.length > 0) {
    activeStores.pop()?.dispose();
  }
  while (activeRenderers.length > 0) {
    activeRenderers.pop()?.destroy();
  }
  while (activeHarnesses.length > 0) {
    activeHarnesses.pop()?.dispose();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Phase 7 Tier 3: Pairwise Feature Interaction Tests (14 Tests)', () => {
  it('T3-P7-01: F1 x F2 — subpath BASE_URL resolution combined with manifest error retry & sample load', async () => {
    let failFirstManifest = true;
    const requestedUrls: string[] = [];
    const baseFetch = createSampleFetchFn({
      basePathPrefix: '/circuits',
      onRequest: (url) => requestedUrls.push(url),
    });

    const service = createSampleCatalogService({
      baseUrl: '/circuits/',
      fetchFn: async (url, init) => {
        if (url === '/circuits/samples/manifest.json' && failFirstManifest) {
          requestedUrls.push(url);
          return new Response('Gateway Timeout', { status: 504 });
        }
        return baseFetch(url, init);
      },
    });

    await expect(service.fetchManifest()).rejects.toMatchObject({ code: 'SAMPLE_FETCH_FAILED' });
    failFirstManifest = false;
    const manifest = await service.fetchManifest();
    expect(manifest.samples).toHaveLength(4);
    const first = manifest.samples[0];
    expect(first).toBeDefined();
    if (!first) return;
    const project = await service.fetchSampleProject(first);
    expect(project.title).toBe('8-Bit Adder with Gates');
    expect(requestedUrls).toEqual([
      '/circuits/samples/manifest.json',
      '/circuits/samples/manifest.json',
      '/circuits/samples/8-bit-adder-with-gates.json',
    ]);
  });

  it('T3-P7-02: F2 x F3 — dirty canvas + Save & Continue -> sample load -> fitToView via createWorkspaceStore', async () => {
    const storage = new MemoryStorage();
    const idbFactory = new MemoryIDBFactory();
    const raf = new MockRafScheduler();
    const transport = new InMemoryWorkerTransport({ manualStepping: true });
    vi.stubGlobal('crossOriginIsolated', true);
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('requestAnimationFrame', raf.requestFrame);
    vi.stubGlobal('cancelAnimationFrame', raf.cancelFrame);

    const storageService = createProjectStorageService({
      localStorage: storage,
      idbFactory,
      defaultBackend: 'localstorage',
    });
    const simClient = new SimulationClient({
      workerFactory: () => transport,
      initialMaxNodes: 256,
      ringCapacity: 256,
    });
    const store = createWorkspaceStore({
      simClient,
      storageService,
      rafScheduler: raf,
      fetchFn: createSampleFetchFn(),
      autoStartPolling: false,
    });
    activeStores.push(store);
    await store.init();

    const { renderer } = await createSampleRenderer(store.logic);
    activeRenderers.push(renderer);
    store.logic.subscribe(() => {
      renderer.syncState(buildRendererStateFromWorkspace(store.logic));
    });
    let fitInvoked = 0;
    store.logic.registerFitHandler(() => {
      fitInvoked += 1;
      renderer.fitToView();
    });

    store.placeComponent('gate_not', pt(2, 2), { label: 'SavedBeforeSample' });
    store.renameProject('Student Pre-Sample');
    expect(store.isDirty).toBe(true);

    await store.openProjectManagerModal();
    store.setProjectManagerTab('samples');
    await vi.waitFor(() => expect(store.samplesManifestStatus).toBe('ready'));
    const entry = store.samplesList[0];
    expect(entry).toBeDefined();
    if (!entry) return;

    await store.requestLoadSample(entry);
    expect(store.pendingUnsavedAction?.type).toBe('load-sample');
    await store.resolvePendingUnsavedAction('save');
    await store.waitForWorkerSync();

    expect(store.activeProject.title).toBe('8-Bit Adder with Gates');
    expect(store.isDirty).toBe(false);
    expect(store.lastSavedAt).toBeNull();
    expect(fitInvoked).toBe(1);
    expect(store.preferences.zoomPercent).toBeLessThan(100);
    const saved = await storageService.listProjects();
    expect(saved.map((p) => p.title)).toEqual(['Student Pre-Sample']);

    transport.terminate();
  });

  it('T3-P7-03: F2 x F3 — Discard Edits on dirty workspace -> clean sample load -> edit -> explicit save to IndexedDB', async () => {
    const h = await makeHarness({ defaultBackend: 'indexeddb' });
    h.workspace.placeComponent('gate_or', pt(3, 3), { label: 'TempDraft' });
    expect(h.workspace.isDirty).toBe(true);

    await h.workspace.openProjectManagerModal();
    h.workspace.setProjectManagerTab('samples');
    await vi.waitFor(() => expect(h.workspace.samplesManifestStatus).toBe('ready'));
    const sample = h.workspace.samplesList[3];
    expect(sample).toBeDefined();
    if (!sample) return;

    await h.workspace.requestLoadSample(sample);
    await h.workspace.resolvePendingUnsavedAction('discard');
    expect(h.workspace.activeProject.title).toBe('7-Segment Encoder');
    expect(h.workspace.isDirty).toBe(false);
    expect(await h.storageService.listProjects()).toEqual([]);

    h.workspace.placeComponent('anno_label', pt(8, 8), { label: 'Lab Note' });
    expect(h.workspace.isDirty).toBe(true);
    expect(await h.workspace.saveActiveProject('indexeddb')).toBe(true);
    const saved = await h.storageService.listProjects();
    expect(saved).toHaveLength(1);
    expect(saved[0]?.title).toBe('7-Segment Encoder');
  });

  it('T3-P7-04: F1 x F4 — manifest fetch -> 8-bit-adder-with-gates -> real Wasm SimEngine', async () => {
    const h = await makeHarness();
    await loadSampleSlug(h, '8-bit-adder-with-gates');
    await runWorkerTicksAndPoll(h, 15);
    const schematic = h.workspace.activeProject.schematic;
    const inA = findComponentByLabel(schematic, 'A', 'io_input_8');
    const inB = findComponentByLabel(schematic, 'B', 'io_input_8');
    const gateSum = findComponentByLabel(schematic, 'Gate Sum', 'io_scope_8');
    const overflowLed = findComponentByLabel(schematic, 'Overflow', 'io_led');
    expect(readScopeByte(h.workspace, gateSum.id)).toBe(14);
    expect(readLedLevel(h.workspace, overflowLed.id)).toBe(1);

    h.workspace.pokeByteInput(inA.id, 255);
    h.workspace.pokeByteInput(inB.id, 1);
    await runWorkerTicksAndPoll(h, 15);
    expect(readScopeByte(h.workspace, gateSum.id)).toBe(0);
    expect(readLedLevel(h.workspace, overflowLed.id)).toBe(1);
  });

  it('T3-P7-05: F1 x F5 — manifest fetch -> 8-bit-counter-with-gates with initialMaxNodes: 64 SAB arena growth', async () => {
    const h = await makeHarness({ initialMaxNodes: 64 });
    const initialSabSize = h.getActiveSab()?.byteLength ?? 0;
    await loadSampleSlug(h, '8-bit-counter-with-gates');
    const schematic = h.workspace.activeProject.schematic;
    expect(h.workspace.lastValidNetlist?.nodeCount ?? 0).toBeGreaterThan(64);
    expect(h.getActiveSab()?.byteLength ?? 0).toBeGreaterThanOrEqual(initialSabSize);

    const clockBtn = findComponentByLabel(schematic, 'Clock', 'io_button');
    const gateCounter = findComponentByLabel(schematic, 'Gate Counter', 'io_scope_8');
    const icCounter = findComponentByLabel(schematic, 'IC Counter', 'io_scope_8');

    await runWorkerTicksAndPoll(h, 5);
    for (let k = 1; k <= 10; k++) {
      h.workspace.pressButton(clockBtn.id);
      await runWorkerTicksAndPoll(h, 4);
      h.workspace.releaseButton(clockBtn.id);
      await runWorkerTicksAndPoll(h, 10);
    }
    expect(readScopeByte(h.workspace, gateCounter.id)).toBe(10);
    expect(readScopeByte(h.workspace, icCounter.id)).toBe(10);
  });

  it('T3-P7-06: F1 x F6 — manifest fetch -> flip-flops-with-gates -> all 4 FF families + COMP-012 RS 11 Hold', async () => {
    const h = await makeHarness();
    await loadSampleSlug(h, 'flip-flops-with-gates');
    const schematic = h.workspace.activeProject.schematic;
    const clockBtn = findComponentByLabel(schematic, 'Clock', 'io_button');
    const sSw = findComponentInBox(schematic, 'RS Flip-Flop', 'S', 'io_switch');
    const rSw = findComponentInBox(schematic, 'RS Flip-Flop', 'R', 'io_switch');
    const jSw = findComponentInBox(schematic, 'JK Flip-Flop', 'J', 'io_switch');
    const dSw = findComponentInBox(schematic, 'D Flip-Flop', 'D', 'io_switch');
    const tSw = findComponentInBox(schematic, 'T Flip-Flop', 'T', 'io_switch');

    await runWorkerTicksAndPoll(h, 2);
    h.workspace.toggleSwitch(sSw.id);
    h.workspace.toggleSwitch(jSw.id);
    h.workspace.toggleSwitch(dSw.id);
    h.workspace.toggleSwitch(tSw.id);
    await runWorkerTicksAndPoll(h, 7);

    h.workspace.pressButton(clockBtn.id);
    await runWorkerTicksAndPoll(h, 5);
    h.workspace.releaseButton(clockBtn.id);
    await runWorkerTicksAndPoll(h, 7);

    for (const box of ['RS Flip-Flop', 'JK Flip-Flop', 'D Flip-Flop', 'T Flip-Flop']) {
      expect(readLedLevel(h.workspace, findComponentInBox(schematic, box, 'Q', 'io_led').id)).toBe(
        1,
      );
    }

    // RS = 11 holds Q=1
    h.workspace.toggleSwitch(rSw.id);
    await runWorkerTicksAndPoll(h, 7);
    h.workspace.pressButton(clockBtn.id);
    await runWorkerTicksAndPoll(h, 5);
    expect(
      readLedLevel(h.workspace, findComponentInBox(schematic, 'RS Flip-Flop', 'Q', 'io_led').id),
    ).toBe(1);
  });

  it('T3-P7-07: F1 x F7 — manifest fetch -> 7-segment-encoder -> Wasm SimEngine digits and > 9 blanking', async () => {
    const h = await makeHarness();
    await loadSampleSlug(h, '7-segment-encoder');
    const schematic = h.workspace.activeProject.schematic;
    const input8 = findComponentByLabel(schematic, 'Input', 'io_input_8');
    const digit7Seg = findComponentByLabel(schematic, 'Digit', 'io_7seg');
    const gt9Led = findComponentByLabel(schematic, '> 9', 'io_led');

    for (const [val, expected] of [
      [0, SEVEN_SEG_DIGIT_TRUTH_TABLE[0]],
      [5, SEVEN_SEG_DIGIT_TRUTH_TABLE[5]],
      [9, SEVEN_SEG_DIGIT_TRUTH_TABLE[9]],
      [10, SEVEN_SEG_BLANK_VECTOR],
      [255, SEVEN_SEG_BLANK_VECTOR],
    ] as const) {
      h.workspace.pokeByteInput(input8.id, val);
      await runWorkerTicksAndPoll(h, 6);
      expect(readSevenSegPins(h.workspace, digit7Seg.id)).toEqual(expected);
      expect(readLedLevel(h.workspace, gt9Led.id)).toBe(val > 9 ? 1 : 0);
    }
  });

  it('T3-P7-08: F3 x F4 — running simulation interrupted by Sample 1 load + fitToView + PixiSchematicRenderer verification', async () => {
    const h = await makeHarness();
    const clk = h.workspace.placeComponent('io_clock', pt(0, 0), {
      params: { halfPeriodTicks: 2 },
    });
    expect(clk).not.toBeNull();
    await h.workspace.saveActiveProject();
    await h.workspace.setRunState(true);
    h.workerTransport.stepScheduledSlice(16);
    h.workspace.pollTelemetryNow();
    expect(h.workspace.telemetry.simStatus).toBe(SIM_STATUS_RUNNING);

    const { renderer, stage } = await createSampleRenderer(h.workspace);
    activeRenderers.push(renderer);
    h.workspace.subscribe(() => {
      renderer.syncState(buildRendererStateFromWorkspace(h.workspace));
    });
    h.workspace.registerFitHandler(() => renderer.fitToView());

    await loadSampleSlug(h, '8-bit-adder-with-gates');
    expect(h.workspace.telemetry.simStatus).toBe(SIM_STATUS_PAUSED);

    await runWorkerTicksAndPoll(h, 15);
    renderer.updateLiveSignals({
      nodeStates: h.workspace.nodeStates,
      activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
      heldButtons: h.workspace.heldButtons,
      getPendingSwitchLevel: h.workspace.getPendingSwitchLevel,
      getPendingByteInput: h.workspace.getPendingByteInput,
    });

    const layers = getWorldLayers(stage);
    expect(layers.annotationBackLayer?.children).toHaveLength(3);
    expect(layers.wireLayer?.children).toHaveLength(334);
    const texts = collectDisplayTexts(stage);
    expect(texts).toContain('14');
    expect(texts).toContain('15-tick ripple vs 1-tick IC');
  });

  it('T3-P7-09: F3 x F5 — Sample 2 load -> save & export .json bundle -> re-import into fresh harness & simulate', async () => {
    const h1 = await makeHarness({ defaultBackend: 'indexeddb' });
    await loadSampleSlug(h1, '8-bit-counter-with-gates');
    expect(await h1.workspace.saveActiveProject()).toBe(true);
    const exported = await h1.workspace.exportProjectBundle();
    expect(exported).not.toBeNull();
    if (!exported) return;

    const h2 = await makeHarness();
    await h2.workspace.requestImportBundle(exported.jsonText, 'indexeddb');
    await h2.workspace.waitForWorkerSync();
    const schematic = h2.workspace.activeProject.schematic;
    const clockBtn = findComponentByLabel(schematic, 'Clock', 'io_button');
    const gateCounter = findComponentByLabel(schematic, 'Gate Counter', 'io_scope_8');
    const icCounter = findComponentByLabel(schematic, 'IC Counter', 'io_scope_8');

    await runWorkerTicksAndPoll(h2, 5);
    for (let k = 1; k <= 5; k++) {
      h2.workspace.pressButton(clockBtn.id);
      await runWorkerTicksAndPoll(h2, 4);
      h2.workspace.releaseButton(clockBtn.id);
      await runWorkerTicksAndPoll(h2, 10);
    }
    expect(readScopeByte(h2.workspace, gateCounter.id)).toBe(5);
    expect(readScopeByte(h2.workspace, icCounter.id)).toBe(5);
  });

  it('T3-P7-10: F3 x F6 — Sample 3 live annotation edit while running preserves Q state (REQ-SIM-011) & undo/redo', async () => {
    const h = await makeHarness();
    await loadSampleSlug(h, 'flip-flops-with-gates');
    const schematic = h.workspace.activeProject.schematic;
    const clockBtn = findComponentByLabel(schematic, 'Clock', 'io_button');
    const dSw = findComponentInBox(schematic, 'D Flip-Flop', 'D', 'io_switch');
    const dQ = findComponentInBox(schematic, 'D Flip-Flop', 'Q', 'io_led');

    await runWorkerTicksAndPoll(h, 2);
    h.workspace.toggleSwitch(dSw.id);
    await runWorkerTicksAndPoll(h, 7);
    h.workspace.pressButton(clockBtn.id);
    await runWorkerTicksAndPoll(h, 5);
    h.workspace.releaseButton(clockBtn.id);
    await runWorkerTicksAndPoll(h, 7);
    expect(readLedLevel(h.workspace, dQ.id)).toBe(1);

    await h.workspace.setRunState(true);
    h.workerTransport.stepScheduledSlice(16);
    const added = h.workspace.placeComponent('anno_label', pt(10, 10), {
      label: 'Live Annotation',
    });
    expect(added).not.toBeNull();
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();
    expect(h.workspace.isDirty).toBe(true);
    expect(readLedLevel(h.workspace, dQ.id)).toBe(1);

    expect(h.workspace.undo()).toBe(true);
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();
    expect(
      h.workspace.activeProject.schematic.components.some((c) => c.label === 'Live Annotation'),
    ).toBe(false);
    expect(readLedLevel(h.workspace, dQ.id)).toBe(1);
  });

  it('T3-P7-11: F3 x F7 — Sample 4 load -> PixiSchematicRenderer io_7seg & > 9 io_led live visuals (8 vs 16)', async () => {
    const h = await makeHarness();
    await loadSampleSlug(h, '7-segment-encoder');
    const schematic = h.workspace.activeProject.schematic;
    const input8 = findComponentByLabel(schematic, 'Input', 'io_input_8');
    const { renderer, stage } = await createSampleRenderer(h.workspace);
    activeRenderers.push(renderer);

    h.workspace.pokeByteInput(input8.id, 8);
    await runWorkerTicksAndPoll(h, 6);
    renderer.syncState(buildRendererStateFromWorkspace(h.workspace));
    renderer.fitToView();
    renderer.updateLiveSignals({
      nodeStates: h.workspace.nodeStates,
      activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
      heldButtons: h.workspace.heldButtons,
      getPendingSwitchLevel: h.workspace.getPendingSwitchLevel,
      getPendingByteInput: h.workspace.getPendingByteInput,
    });

    const layers = getWorldLayers(stage);
    const countLitPrimitives = (): { lit: number; unlit: number; halos: number } => {
      let lit = 0;
      let unlit = 0;
      let halos = 0;
      if (layers.componentLayer) {
        walkDisplayTree(layers.componentLayer, (node) => {
          if (node.blendMode === 'add') {
            if (node.visible !== false && (node.alpha ?? 1) > 0) halos += 1;
            return;
          }
          if (node.tint === RENDERER_LED_COLORS.red.lit) lit += 1;
          if (node.tint === RENDERER_LED_COLORS.red.unlit) unlit += 1;
        });
      }
      return { lit, unlit, halos };
    };

    // At 8: 7 segments lit (a..g), dp unlit, > 9 LED unlit => 7 lit, 2 unlit
    const atEight = countLitPrimitives();
    expect(atEight.lit).toBe(7);
    expect(atEight.unlit).toBe(2);

    // At 16: 0 segments lit, > 9 LED lit => 1 lit, 8 unlit
    h.workspace.pokeByteInput(input8.id, 16);
    await runWorkerTicksAndPoll(h, 6);
    renderer.updateLiveSignals({
      nodeStates: h.workspace.nodeStates,
      activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
      heldButtons: h.workspace.heldButtons,
      getPendingSwitchLevel: h.workspace.getPendingSwitchLevel,
      getPendingByteInput: h.workspace.getPendingByteInput,
    });
    const atSixteen = countLitPrimitives();
    expect(atSixteen.lit).toBe(1);
    expect(atSixteen.unlit).toBe(8);
    expect(atSixteen.halos).toBeGreaterThanOrEqual(1);
  });

  it('T3-P7-12: F4 x F5 — sequential switching between Sample 1 and Sample 2 leaves zero stale components or pokes', async () => {
    const h = await makeHarness();
    await loadSampleSlug(h, '8-bit-adder-with-gates');
    await runWorkerTicksAndPoll(h, 15);
    const gateSum = findComponentByLabel(
      h.workspace.activeProject.schematic,
      'Gate Sum',
      'io_scope_8',
    );
    expect(readScopeByte(h.workspace, gateSum.id)).toBe(14);

    await loadSampleSlug(h, '8-bit-counter-with-gates');
    expect(h.workspace.activeProject.schematic.components).toHaveLength(106);
    expect(h.workspace.activeProject.schematic.components.some((c) => c.label === 'Gate Sum')).toBe(
      false,
    );
    await runWorkerTicksAndPoll(h, 5);
    const gateCounter = findComponentByLabel(
      h.workspace.activeProject.schematic,
      'Gate Counter',
      'io_scope_8',
    );
    expect(readScopeByte(h.workspace, gateCounter.id)).toBe(0);
  });

  it('T3-P7-13: F5 x F6 — shared io_button hold-safety parity across Sample 2 and Sample 3', async () => {
    const h = await makeHarness();
    await loadSampleSlug(h, '8-bit-counter-with-gates');
    const cBtn = findComponentByLabel(h.workspace.activeProject.schematic, 'Clock', 'io_button');
    const gateCounter = findComponentByLabel(
      h.workspace.activeProject.schematic,
      'Gate Counter',
      'io_scope_8',
    );
    await runWorkerTicksAndPoll(h, 5);
    h.workspace.pressButton(cBtn.id);
    await runWorkerTicksAndPoll(h, 20);
    expect(readScopeByte(h.workspace, gateCounter.id)).toBe(1);

    await loadSampleSlug(h, 'flip-flops-with-gates');
    const ffSchematic = h.workspace.activeProject.schematic;
    const ffBtn = findComponentByLabel(ffSchematic, 'Clock', 'io_button');
    const tSw = findComponentInBox(ffSchematic, 'T Flip-Flop', 'T', 'io_switch');
    const jSw = findComponentInBox(ffSchematic, 'JK Flip-Flop', 'J', 'io_switch');
    const kSw = findComponentInBox(ffSchematic, 'JK Flip-Flop', 'K', 'io_switch');
    const tQ = findComponentInBox(ffSchematic, 'T Flip-Flop', 'Q', 'io_led');
    const jkQ = findComponentInBox(ffSchematic, 'JK Flip-Flop', 'Q', 'io_led');

    await runWorkerTicksAndPoll(h, 2);
    h.workspace.toggleSwitch(tSw.id);
    h.workspace.toggleSwitch(jSw.id);
    h.workspace.toggleSwitch(kSw.id);
    await runWorkerTicksAndPoll(h, 7);
    h.workspace.pressButton(ffBtn.id);
    await runWorkerTicksAndPoll(h, 20);
    expect(readLedLevel(h.workspace, tQ.id)).toBe(1);
    expect(readLedLevel(h.workspace, jkQ.id)).toBe(1);
  });

  it('T3-P7-14: F2 x F7 — Sample 4 fetch HTTP 500 preserves dirty Sample 1 after Discard -> Dismiss -> Retry succeeds', async () => {
    let failSevenSeg = true;
    const baseFetch = createSampleFetchFn();
    const h = await makeHarness({
      fetchFn: async (url, init) => {
        if (url.endsWith('/7-segment-encoder.json') && failSevenSeg) {
          return new Response('Internal Server Error', { status: 500 });
        }
        return baseFetch(url, init);
      },
    });

    await loadSampleSlug(h, '8-bit-adder-with-gates');
    h.workspace.placeComponent('anno_label', pt(4, 4), { label: 'Unsaved Edit' });
    expect(h.workspace.isDirty).toBe(true);

    await h.workspace.openProjectManagerModal();
    h.workspace.setProjectManagerTab('samples');
    await vi.waitFor(() => expect(h.workspace.samplesManifestStatus).toBe('ready'));
    const segEntry = h.workspace.samplesList[3];
    expect(segEntry).toBeDefined();
    if (!segEntry) return;

    await h.workspace.requestLoadSample(segEntry);
    await h.workspace.resolvePendingUnsavedAction('discard');
    expect(h.workspace.modalError).toContain('500');
    expect(h.workspace.activeProject.title).toBe('8-Bit Adder with Gates');
    expect(
      h.workspace.activeProject.schematic.components.some((c) => c.label === 'Unsaved Edit'),
    ).toBe(true);

    h.workspace.clearModalError();
    expect(h.workspace.modalError).toBeNull();

    failSevenSeg = false;
    await h.workspace.requestLoadSample(segEntry);
    expect(h.workspace.pendingUnsavedAction?.type).toBe('load-sample');
    await h.workspace.resolvePendingUnsavedAction('discard');
    expect(h.workspace.activeProject.title).toBe('7-Segment Encoder');
    expect(h.workspace.activeModal).toBe('none');
  });
});
