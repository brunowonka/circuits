import { afterEach, describe, expect, it, vi } from 'vitest';
import { type GridX, type GridY, asGridX, asGridY } from '../core';
import { type PixiSchematicRenderer, RENDERER_LED_COLORS } from '../renderer';
import { UI_PREFERENCES_STORAGE_KEY } from '../storage';
import {
  type E2EWorkspaceHarness,
  createE2EWorkspaceHarness,
  runWorkerTicksAndPoll,
} from './harness';
import {
  SAMPLE_SLUGS,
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
  slug: (typeof SAMPLE_SLUGS)[number],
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
  while (activeRenderers.length > 0) {
    activeRenderers.pop()?.destroy();
  }
  while (activeHarnesses.length > 0) {
    activeHarnesses.pop()?.dispose();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Phase 7 Tier 4: End-to-End Realistic User Application Scenarios (7 Tests)', () => {
  it('T4-P7-01: Full sample explorer journey — manifest error -> retry -> clean browse all 4 samples with zero storage pollution', async () => {
    let failManifest = true;
    const baseFetch = createSampleFetchFn();
    const h = await makeHarness({
      fetchFn: async (url, init) => {
        if (url === '/samples/manifest.json' && failManifest) {
          return new Response('Offline', { status: 503 });
        }
        return baseFetch(url, init);
      },
    });

    const { renderer } = await createSampleRenderer(h.workspace);
    activeRenderers.push(renderer);
    let fitCount = 0;
    h.workspace.subscribe(() => {
      renderer.syncState(buildRendererStateFromWorkspace(h.workspace));
    });
    h.workspace.registerFitHandler(() => {
      fitCount += 1;
      renderer.fitToView();
    });

    await h.workspace.openProjectManagerModal();
    const beforeStorageSnapshot = new Map(h.storage.snapshot());
    expect(h.workspace.projectManagerTab).toBe('saved');
    h.workspace.setProjectManagerTab('samples');
    await vi.waitFor(() => expect(h.workspace.samplesManifestStatus).toBe('error'));
    expect(h.workspace.samplesError).toContain('503');

    failManifest = false;
    await h.workspace.retryLoadSamplesManifest();
    expect(h.workspace.samplesManifestStatus).toBe('ready');
    expect(h.workspace.samplesList).toHaveLength(4);

    for (const slug of SAMPLE_SLUGS) {
      const entry = h.workspace.samplesList.find((s) => s.id === slug);
      expect(entry).toBeDefined();
      if (!entry) return;
      if (h.workspace.activeModal === 'none') {
        await h.workspace.openProjectManagerModal();
        h.workspace.setProjectManagerTab('samples');
      }
      await h.workspace.requestLoadSample(entry);
      await h.workspace.waitForWorkerSync();
      expect(h.workspace.activeProject.title).toBe(entry.title);
      expect(h.workspace.isDirty).toBe(false);
      expect(h.workspace.lastSavedAt).toBeNull();
    }

    expect(fitCount).toBe(4);
    expect(await h.storageService.listProjects()).toEqual([]);
    const projectKeysAfter = [...h.storage.snapshot().keys()].filter(
      (k) => k !== UI_PREFERENCES_STORAGE_KEY,
    );
    const projectKeysBefore = [...beforeStorageSnapshot.keys()].filter(
      (k) => k !== UI_PREFERENCES_STORAGE_KEY,
    );
    expect(projectKeysAfter).toEqual(projectKeysBefore);
    const dbs = await h.idbFactory.databases();
    expect(dbs.every((d) => d.name === 'circuits-projects-db')).toBe(true);
  });

  it('T4-P7-02: Dirty project protection, corrupt bundle recovery (Cancel -> Save & Continue -> Corrupt -> Dismiss -> Retry)', async () => {
    let corruptFirstFetch = true;
    const baseFetch = createSampleFetchFn();
    const h = await makeHarness({
      defaultBackend: 'indexeddb',
      fetchFn: async (url, init) => {
        if (url === '/samples/8-bit-adder-with-gates.json' && corruptFirstFetch) {
          return new Response('{"not":"a bundle"}', { status: 200 });
        }
        return baseFetch(url, init);
      },
    });

    const sw = h.workspace.placeComponent('io_switch', pt(0, 0), { label: 'MySwitch' });
    expect(sw).not.toBeNull();
    h.workspace.renameProject('Homework Circuit');

    await h.workspace.openProjectManagerModal();
    h.workspace.setProjectManagerTab('samples');
    await vi.waitFor(() => expect(h.workspace.samplesManifestStatus).toBe('ready'));
    const adder = h.workspace.samplesList[0];
    expect(adder).toBeDefined();
    if (!adder) return;

    // 1) Click Load -> Cancel keeps dirty workspace intact
    await h.workspace.requestLoadSample(adder);
    expect(h.workspace.pendingUnsavedAction?.type).toBe('load-sample');
    await h.workspace.resolvePendingUnsavedAction('cancel');
    expect(h.workspace.isDirty).toBe(true);
    expect(h.workspace.activeProject.title).toBe('Homework Circuit');

    // 2) Click Load -> Save & Continue saves Homework Circuit, then corrupt bundle shows modalError
    await h.workspace.requestLoadSample(adder);
    await h.workspace.resolvePendingUnsavedAction('save');
    expect(h.workspace.modalError).toBeTruthy();
    expect(h.workspace.activeModal).toBe('project-manager');
    expect(h.workspace.activeProject.title).toBe('Homework Circuit');
    expect((await h.storageService.listProjects()).map((p) => p.title)).toEqual([
      'Homework Circuit',
    ]);

    // 3) Dismiss -> Retry succeeds cleanly
    h.workspace.clearModalError();
    expect(h.workspace.modalError).toBeNull();
    corruptFirstFetch = false;
    await h.workspace.requestLoadSample(adder);
    expect(h.workspace.activeModal).toBe('none');
    expect(h.workspace.activeProject.title).toBe('8-Bit Adder with Gates');
  });

  it('T4-P7-03: Sample 1 interactive ripple inspection, 1-tick IC vs 15-tick gate comparison & PixiSchematicRenderer verification', async () => {
    const h = await makeHarness();
    const { renderer, stage } = await createSampleRenderer(h.workspace);
    activeRenderers.push(renderer);
    h.workspace.subscribe(() => {
      renderer.syncState(buildRendererStateFromWorkspace(h.workspace));
    });
    h.workspace.registerFitHandler(() => renderer.fitToView());

    await loadSampleSlug(h, '8-bit-adder-with-gates');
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
    const texts = collectDisplayTexts(stage);
    expect(texts).toContain('Shared 8-Bit Inputs');
    expect(texts).toContain('Gate-Level 8-Bit Ripple-Carry Adder (37 Gates)');
    expect(texts).toContain('Built-In Reference IC (arith_adder_8)');
    expect(texts).toContain('14');

    const schematic = h.workspace.activeProject.schematic;
    const inA = findComponentByLabel(schematic, 'A', 'io_input_8');
    const inB = findComponentByLabel(schematic, 'B', 'io_input_8');
    const gateSum = findComponentByLabel(schematic, 'Gate Sum', 'io_scope_8');
    const icSum = findComponentByLabel(schematic, 'IC Sum', 'io_scope_8');
    const overflowLed = findComponentByLabel(schematic, 'Overflow', 'io_led');
    const carryLed = findComponentByLabel(schematic, 'Carry Out', 'io_led');

    h.workspace.pokeByteInput(inA.id, 0);
    h.workspace.pokeByteInput(inB.id, 0);
    await runWorkerTicksAndPoll(h, 15);

    h.workspace.pokeByteInput(inA.id, 255);
    h.workspace.pokeByteInput(inB.id, 1);
    await runWorkerTicksAndPoll(h, 1);
    expect(readScopeByte(h.workspace, icSum.id)).toBe(0);
    expect(readLedLevel(h.workspace, carryLed.id)).toBe(1);
    expect(readLedLevel(h.workspace, overflowLed.id)).toBe(0);

    await runWorkerTicksAndPoll(h, 14);
    expect(readScopeByte(h.workspace, gateSum.id)).toBe(0);
    expect(readLedLevel(h.workspace, overflowLed.id)).toBe(1);

    await h.workspace.reset();
    await runWorkerTicksAndPoll(h, 15);
    expect(readScopeByte(h.workspace, gateSum.id)).toBe(14);
    expect(readScopeByte(h.workspace, icSum.id)).toBe(14);
  });

  it('T4-P7-04: Sample 2 manual clocking, 30-tick sustained hold & 256-cycle rollover rendering', async () => {
    const h = await makeHarness();
    const { renderer, stage } = await createSampleRenderer(h.workspace);
    activeRenderers.push(renderer);

    await loadSampleSlug(h, '8-bit-counter-with-gates');
    const schematic = h.workspace.activeProject.schematic;
    const clockBtn = findComponentByLabel(schematic, 'Clock', 'io_button');
    const gateCounter = findComponentByLabel(schematic, 'Gate Counter', 'io_scope_8');
    const icCounter = findComponentByLabel(schematic, 'IC Counter', 'io_scope_8');

    await runWorkerTicksAndPoll(h, 5);
    renderer.syncState(buildRendererStateFromWorkspace(h.workspace));
    renderer.fitToView();
    expect(collectDisplayTexts(stage)).toContain('0');

    // Cycles 1..16 + sustained 30-tick hold on cycle 17
    for (let k = 1; k <= 16; k++) {
      h.workspace.pressButton(clockBtn.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(readScopeByte(h.workspace, icCounter.id)).toBe(k);
      await runWorkerTicksAndPoll(h, 3);
      expect(readScopeByte(h.workspace, gateCounter.id)).toBe(k);
      h.workspace.releaseButton(clockBtn.id);
      await runWorkerTicksAndPoll(h, 10);
    }

    h.workspace.pressButton(clockBtn.id);
    await runWorkerTicksAndPoll(h, 30);
    expect(readScopeByte(h.workspace, gateCounter.id)).toBe(17);
    expect(readScopeByte(h.workspace, icCounter.id)).toBe(17);
    h.workspace.releaseButton(clockBtn.id);
    await runWorkerTicksAndPoll(h, 10);

    // Advance cycles 18..255 and render "255"
    for (let k = 18; k <= 255; k++) {
      h.workspace.pressButton(clockBtn.id);
      for (let t = 0; t < 4; t++) await h.workspace.stepTick();
      h.workspace.releaseButton(clockBtn.id);
      for (let t = 0; t < 10; t++) await h.workspace.stepTick();
    }
    h.workspace.pollTelemetryNow();
    expect(readScopeByte(h.workspace, gateCounter.id)).toBe(255);
    expect(readScopeByte(h.workspace, icCounter.id)).toBe(255);
    renderer.syncState(buildRendererStateFromWorkspace(h.workspace));
    expect(collectDisplayTexts(stage)).toContain('255');

    // Cycle 256 rolls over to "0"
    h.workspace.pressButton(clockBtn.id);
    await runWorkerTicksAndPoll(h, 4);
    expect(readScopeByte(h.workspace, gateCounter.id)).toBe(0);
    expect(readScopeByte(h.workspace, icCounter.id)).toBe(0);
    renderer.updateLiveSignals({
      nodeStates: h.workspace.nodeStates,
      activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
      heldButtons: h.workspace.heldButtons,
      getPendingSwitchLevel: h.workspace.getPendingSwitchLevel,
      getPendingByteInput: h.workspace.getPendingByteInput,
    });
    expect(collectDisplayTexts(stage)).toContain('0');
  });

  it('T4-P7-05: Sample 3 classroom truth-table verification, Pixi LED colors, annotation edit, save & bundle round-trip', async () => {
    const h = await makeHarness({ defaultBackend: 'localstorage' });
    const { renderer } = await createSampleRenderer(h.workspace);
    activeRenderers.push(renderer);

    await loadSampleSlug(h, 'flip-flops-with-gates');
    const schematic = h.workspace.activeProject.schematic;
    const clockBtn = findComponentByLabel(schematic, 'Clock', 'io_button');
    const sSw = findComponentInBox(schematic, 'RS Flip-Flop', 'S', 'io_switch');
    const rSw = findComponentInBox(schematic, 'RS Flip-Flop', 'R', 'io_switch');
    const jSw = findComponentInBox(schematic, 'JK Flip-Flop', 'J', 'io_switch');
    const kSw = findComponentInBox(schematic, 'JK Flip-Flop', 'K', 'io_switch');
    const dSw = findComponentInBox(schematic, 'D Flip-Flop', 'D', 'io_switch');
    const tSw = findComponentInBox(schematic, 'T Flip-Flop', 'T', 'io_switch');

    await runWorkerTicksAndPoll(h, 2);

    // Set all 4 flip-flops to Q=1, Q_bar=0
    h.workspace.toggleSwitch(sSw.id);
    h.workspace.toggleSwitch(jSw.id);
    h.workspace.toggleSwitch(dSw.id);
    h.workspace.toggleSwitch(tSw.id);
    await runWorkerTicksAndPoll(h, 7);
    h.workspace.pressButton(clockBtn.id);
    await runWorkerTicksAndPoll(h, 20);
    h.workspace.releaseButton(clockBtn.id);
    await runWorkerTicksAndPoll(h, 7);

    // Verify green Q lit (#22FF66) and yellow Q_bar unlit (#3D330D)
    for (const box of ['RS Flip-Flop', 'JK Flip-Flop', 'D Flip-Flop', 'T Flip-Flop']) {
      const qLed = findComponentInBox(schematic, box, 'Q', 'io_led');
      const qBarLed = findComponentInBox(schematic, box, 'Q_bar', 'io_led');
      expect(h.workspace.getLedVisualState(qLed).hex).toBe('#22FF66');
      expect(h.workspace.getLedVisualState(qBarLed).hex).toBe('#3D330D');
    }

    // Exercise RS=11 Hold, JK=11 toggle (1->0), T=1 toggle (1->0), D=0 reset (1->0)
    h.workspace.toggleSwitch(rSw.id);
    h.workspace.toggleSwitch(kSw.id);
    h.workspace.toggleSwitch(dSw.id);
    await runWorkerTicksAndPoll(h, 7);
    h.workspace.pressButton(clockBtn.id);
    await runWorkerTicksAndPoll(h, 20);
    h.workspace.releaseButton(clockBtn.id);
    await runWorkerTicksAndPoll(h, 7);

    expect(
      readLedLevel(h.workspace, findComponentInBox(schematic, 'RS Flip-Flop', 'Q', 'io_led').id),
    ).toBe(1);
    expect(
      readLedLevel(h.workspace, findComponentInBox(schematic, 'JK Flip-Flop', 'Q', 'io_led').id),
    ).toBe(0);
    expect(
      readLedLevel(h.workspace, findComponentInBox(schematic, 'D Flip-Flop', 'Q', 'io_led').id),
    ).toBe(0);
    expect(
      readLedLevel(h.workspace, findComponentInBox(schematic, 'T Flip-Flop', 'Q', 'io_led').id),
    ).toBe(0);

    // Edit an annotation, save to localStorage, and export bundle
    const note = h.workspace.placeComponent('anno_label', pt(20, 90), {
      label: 'Verified Truth Table',
    });
    expect(note).not.toBeNull();
    expect(h.workspace.isDirty).toBe(true);
    expect(await h.workspace.saveActiveProject()).toBe(true);
    const exported = await h.workspace.exportProjectBundle();
    expect(exported).not.toBeNull();
    if (!exported) return;

    const h2 = await makeHarness();
    await h2.workspace.requestImportBundle(exported.jsonText, 'localstorage');
    expect(
      h2.workspace.activeProject.schematic.components.some(
        (c) => c.label === 'Verified Truth Table',
      ),
    ).toBe(true);
  });

  it('T4-P7-06: Sample 4 exhaustive 0..255 sweep and live io_7seg / > 9 PixiSchematicRenderer verification', async () => {
    const h = await makeHarness();
    const { renderer, stage } = await createSampleRenderer(h.workspace);
    activeRenderers.push(renderer);

    await loadSampleSlug(h, '7-segment-encoder');
    const schematic = h.workspace.activeProject.schematic;
    const input8 = findComponentByLabel(schematic, 'Input', 'io_input_8');
    const digit7Seg = findComponentByLabel(schematic, 'Digit', 'io_7seg');
    const gt9Led = findComponentByLabel(schematic, '> 9', 'io_led');

    renderer.syncState(buildRendererStateFromWorkspace(h.workspace));
    renderer.fitToView();

    for (let v = 0; v <= 255; v++) {
      h.workspace.pokeByteInput(input8.id, v);
      await runWorkerTicksAndPoll(h, 6);
      const expectedPins = v <= 9 ? SEVEN_SEG_DIGIT_TRUTH_TABLE[v] : SEVEN_SEG_BLANK_VECTOR;
      expect(readSevenSegPins(h.workspace, digit7Seg.id)).toEqual(expectedPins);
      expect(readLedLevel(h.workspace, gt9Led.id)).toBe(v > 9 ? 1 : 0);
    }

    const layers = getWorldLayers(stage);

    for (const sampleVal of [0, 1, 7, 8, 9, 10, 16, 255]) {
      h.workspace.pokeByteInput(input8.id, sampleVal);
      await runWorkerTicksAndPoll(h, 6);
      renderer.updateLiveSignals({
        nodeStates: h.workspace.nodeStates,
        activeNodeCount: h.workspace.lastValidNetlist?.nodeCount ?? 0,
        heldButtons: h.workspace.heldButtons,
        getPendingSwitchLevel: h.workspace.getPendingSwitchLevel,
        getPendingByteInput: h.workspace.getPendingByteInput,
      });

      let lit = 0;
      let unlit = 0;
      if (layers.componentLayer) {
        walkDisplayTree(layers.componentLayer, (node) => {
          if (node.blendMode === 'add') return;
          if (node.tint === RENDERER_LED_COLORS.red.lit) lit += 1;
          if (node.tint === RENDERER_LED_COLORS.red.unlit) unlit += 1;
        });
      }
      if (sampleVal <= 9) {
        const expected = SEVEN_SEG_DIGIT_TRUTH_TABLE[sampleVal];
        expect(expected).toBeDefined();
        if (expected) {
          const segLit =
            expected.a +
            expected.b +
            expected.c +
            expected.d +
            expected.e +
            expected.f +
            expected.g;
          expect(lit).toBe(segLit);
          expect(unlit).toBe(9 - segLit);
        }
      } else {
        expect(lit).toBe(1); // > 9 red LED lit, all 8 7-seg segments unlit
        expect(unlit).toBe(8);
      }
    }
  });

  it('T4-P7-07: Stale slow fetch Escape cancellation -> load Sample 1 -> modify & save to IndexedDB -> switch -> reopen', async () => {
    const abortedUrls: string[] = [];
    let delaySampleFetch = true;
    const baseFetch = createSampleFetchFn({
      onAbort: (url) => abortedUrls.push(url),
    });

    const h = await makeHarness({
      defaultBackend: 'indexeddb',
      fetchFn: async (url, init) => {
        if (url === '/samples/8-bit-counter-with-gates.json' && delaySampleFetch) {
          return await createSampleFetchFn({
            sampleDelayMs: 500,
            onAbort: (u) => abortedUrls.push(u),
          })(url, init);
        }
        return baseFetch(url, init);
      },
    });

    // 1) Start slow Sample 2 fetch and cancel via Escape
    await h.workspace.openProjectManagerModal();
    h.workspace.setProjectManagerTab('samples');
    await vi.waitFor(() => expect(h.workspace.samplesManifestStatus).toBe('ready'));
    const counterEntry = h.workspace.samplesList[1];
    const adderEntry = h.workspace.samplesList[0];
    expect(counterEntry).toBeDefined();
    expect(adderEntry).toBeDefined();
    if (!counterEntry || !adderEntry) return;

    const slowPromise = h.workspace.requestLoadSample(counterEntry);
    await vi.waitFor(() => expect(h.workspace.loadingSampleId).toBe(counterEntry.id));
    h.dispatchKeydown({ key: 'Escape' });
    await slowPromise;
    expect(abortedUrls).toEqual(['/samples/8-bit-counter-with-gates.json']);
    expect(h.workspace.activeModal).toBe('none');
    expect(h.workspace.modalError).toBeNull();

    // 2) Re-open, load Sample 1, modify label + add anno_label, save to IndexedDB
    delaySampleFetch = false;
    await h.workspace.openProjectManagerModal();
    h.workspace.setProjectManagerTab('samples');
    await h.workspace.requestLoadSample(adderEntry);
    await h.workspace.waitForWorkerSync();

    const inA = findComponentByLabel(h.workspace.activeProject.schematic, 'A', 'io_input_8');
    h.workspace.updateComponentProps(inA.id, { label: 'Operand_A' });
    h.workspace.placeComponent('anno_label', pt(10, 50), { label: 'Saved Adder Lab' });
    expect(await h.workspace.saveActiveProject('indexeddb')).toBe(true);
    const savedId = h.workspace.activeProject.id;

    // 3) Create new blank project, then re-open saved Sample 1 from Saved Projects tab
    await h.workspace.requestNewBlankProject();
    expect(h.workspace.activeProject.title).toBe('Untitled Circuit');

    await h.workspace.openProjectManagerModal();
    expect(h.workspace.projectManagerTab).toBe('saved');
    expect(h.workspace.projectsList.some((p) => p.id === savedId)).toBe(true);
    await h.workspace.requestOpenProject(savedId, 'indexeddb');
    await h.workspace.waitForWorkerSync();

    expect(h.workspace.activeProject.title).toBe('8-Bit Adder with Gates');
    expect(
      h.workspace.activeProject.schematic.components.some((c) => c.label === 'Operand_A'),
    ).toBe(true);
    expect(
      h.workspace.activeProject.schematic.components.some((c) => c.label === 'Saved Adder Lab'),
    ).toBe(true);

    await runWorkerTicksAndPoll(h, 15);
    const gateSum = findComponentByLabel(
      h.workspace.activeProject.schematic,
      'Gate Sum',
      'io_scope_8',
    );
    expect(readScopeByte(h.workspace, gateSum.id)).toBe(14);
  });
});
