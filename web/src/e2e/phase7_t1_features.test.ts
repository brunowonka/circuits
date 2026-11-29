import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type GridX,
  type GridY,
  type LogicLevel,
  asGridX,
  asGridY,
  compileSchematic,
  createCustomIcRegistry,
} from '../core';
import { type PixiSchematicRenderer, RENDERER_LED_COLORS } from '../renderer';
import {
  DEFAULT_SAMPLE_MANIFEST_PATH,
  SAMPLE_MANIFEST_SCHEMA_VERSION,
  type SampleCatalogEntry,
  UI_PREFERENCES_STORAGE_KEY,
  createSampleCatalogService,
  importProjectBundle,
  parseSampleManifest,
  resolvePublicAssetUrl,
} from '../storage';
import projectManagerModalRaw from '../ui/modals/ProjectManagerModal.svelte?raw';
import modalFocusRaw from '../ui/modals/modalFocus.ts?raw';
import { SIM_STATUS_PAUSED, SIM_STATUS_RUNNING } from '../worker';
import {
  type E2EWorkspaceHarness,
  assertAllWiresOrthogonal,
  assertComponentPinSignals,
  createE2EWorkspaceHarness,
  runWorkerTicksAndPoll,
} from './harness';
import {
  SAMPLE_BUNDLE_RAW_BY_SLUG,
  SAMPLE_MANIFEST_RAW,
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

async function loadSampleViaPicker(
  h: E2EWorkspaceHarness,
  slug: (typeof SAMPLE_SLUGS)[number],
): Promise<SampleCatalogEntry> {
  await h.workspace.openProjectManagerModal();
  h.workspace.setProjectManagerTab('samples');
  await vi.waitFor(() => {
    expect(h.workspace.samplesManifestStatus).toBe('ready');
  });
  const entry = h.workspace.samplesList.find((s) => s.id === slug);
  expect(entry).toBeDefined();
  if (entry === undefined) {
    throw new Error(`Missing sample "${slug}" in manifest.`);
  }
  await h.workspace.requestLoadSample(entry);
  await h.workspace.waitForWorkerSync();
  h.workspace.pollTelemetryNow();
  return entry;
}

async function pulseFlipFlopClock(
  h: E2EWorkspaceHarness,
  clockId: ReturnType<typeof findComponentByLabel>['id'],
  holdTicks = 5,
  releaseTicks = 7,
): Promise<void> {
  h.workspace.pressButton(clockId);
  await runWorkerTicksAndPoll(h, holdTicks);
  h.workspace.releaseButton(clockId);
  await runWorkerTicksAndPoll(h, releaseTicks);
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

describe('Phase 7 Tier 1: Sample Project Picker & Curated Samples Feature Coverage (35 Tests)', () => {
  // =========================================================================
  // F1: Sample Manifest Parsing, URL Security & Catalog Service (5 tests)
  // =========================================================================
  describe('F1: Sample Manifest Parsing, URL Security & Catalog Service', () => {
    it('T1-P7-F1-01: real manifest.json parses cleanly and lists all 7 curated samples', () => {
      const manifest = parseSampleManifest(SAMPLE_MANIFEST_RAW);
      expect(manifest.schemaVersion).toBe(SAMPLE_MANIFEST_SCHEMA_VERSION);
      expect(manifest.samples).toHaveLength(7);
      expect(manifest.samples.map((s) => s.id)).toEqual([...SAMPLE_SLUGS]);

      for (const sample of manifest.samples) {
        expect(sample.title.trim().length).toBeGreaterThan(0);
        expect(sample.description.trim().length).toBeGreaterThan(0);
        expect(sample.path).toBe(`/samples/${sample.id}.json`);
        expect(sample.docPath).toBe(`docs/samples/${sample.id}.md`);
      }
    });

    it('T1-P7-F1-02: resolvePublicAssetUrl resolves root and subpath Vite BASE_URL cleanly', () => {
      expect(resolvePublicAssetUrl('/samples/manifest.json', '/')).toBe('/samples/manifest.json');
      expect(resolvePublicAssetUrl('samples/manifest.json', '/')).toBe('/samples/manifest.json');
      expect(resolvePublicAssetUrl('/samples/8-bit-adder-with-gates.json', '/circuits/')).toBe(
        '/circuits/samples/8-bit-adder-with-gates.json',
      );
      expect(resolvePublicAssetUrl('samples/8-bit-adder-with-gates.json', '/circuits')).toBe(
        '/circuits/samples/8-bit-adder-with-gates.json',
      );
      expect(resolvePublicAssetUrl('/samples/manifest.json', './')).toBe('./samples/manifest.json');
      expect(
        resolvePublicAssetUrl('/samples/7-segment-encoder.json', 'https://cdn.example.com/app/'),
      ).toBe('https://cdn.example.com/app/samples/7-segment-encoder.json');
    });

    it('T1-P7-F1-03: SampleCatalogService fetches manifest and ProjectBundleV1 via injected fetchFn without node:fs', async () => {
      const requestedUrls: string[] = [];
      const service = createSampleCatalogService({
        baseUrl: '/app/',
        fetchFn: createSampleFetchFn({
          basePathPrefix: '/app',
          onRequest: (url) => requestedUrls.push(url),
        }),
      });

      const manifest = await service.fetchManifest();
      expect(manifest.samples).toHaveLength(7);
      expect(requestedUrls).toEqual(['/app/samples/manifest.json']);

      const firstEntry = manifest.samples[0];
      expect(firstEntry).toBeDefined();
      if (!firstEntry) return;

      const project = await service.fetchSampleProject(firstEntry);
      expect(requestedUrls).toEqual([
        '/app/samples/manifest.json',
        '/app/samples/8-bit-adder-with-gates.json',
      ]);
      expect(project.title).toBe(firstEntry.title);
      expect(project.id).not.toBe(firstEntry.id);
      expect(project.schematic.components.length).toBeGreaterThan(0);
    });

    it('T1-P7-F1-04: all 7 static sample bundles satisfy ProjectBundleV1 and compileSchematic invariants', () => {
      for (const slug of SAMPLE_SLUGS) {
        const raw = SAMPLE_BUNDLE_RAW_BY_SLUG[slug];
        const imported = importProjectBundle(raw, { preserveId: false });
        expect(imported.customIcs).toEqual([]);
        expect(imported.schematic.components.length).toBeGreaterThan(0);
        expect(imported.schematic.wires.length).toBeGreaterThan(0);
        assertAllWiresOrthogonal(imported.schematic.wires);

        for (const comp of imported.schematic.components) {
          expect(comp.typeId).not.toBe('port_input');
          expect(comp.typeId).not.toBe('port_output');
        }

        const compiled = compileSchematic(imported.schematic, {
          netlistGeneration: 1,
          customIcs: createCustomIcRegistry(imported.customIcs),
        });
        expect(compiled.ok).toBe(true);
        if (compiled.ok) {
          expect(compiled.netlist.nodeCount).toBeGreaterThan(0);
        }
      }
    });

    it('T1-P7-F1-05: SampleCatalogService exposes DEFAULT_SAMPLE_MANIFEST_PATH and omits absent optional docPath', () => {
      expect(DEFAULT_SAMPLE_MANIFEST_PATH).toBe('/samples/manifest.json');
      const parsed = parseSampleManifest(
        JSON.stringify({
          schemaVersion: 1,
          samples: [
            {
              id: 'minimal-sample',
              title: 'Minimal Sample',
              description: 'No docPath field present.',
              path: '/samples/minimal-sample.json',
            },
            {
              id: 'documented-sample',
              title: 'Documented Sample',
              description: 'Has relative docPath.',
              path: 'samples/documented-sample.json',
              docPath: 'docs/samples/documented-sample.md',
            },
          ],
        }),
      );

      expect(parsed.samples[0]).toEqual({
        id: 'minimal-sample',
        title: 'Minimal Sample',
        description: 'No docPath field present.',
        path: '/samples/minimal-sample.json',
      });
      expect('docPath' in (parsed.samples[0] ?? {})).toBe(false);
      expect(parsed.samples[1]?.docPath).toBe('docs/samples/documented-sample.md');

      const service = createSampleCatalogService({ fetchFn: createSampleFetchFn() });
      expect(service.resolveAssetUrl(DEFAULT_SAMPLE_MANIFEST_PATH)).toBe('/samples/manifest.json');
    });
  });

  // =========================================================================
  // F2: Project Manager Modal "Sample Projects" Tab & Flows (5 tests)
  // =========================================================================
  describe('F2: Project Manager Modal Sample Projects Tab & Unsaved/Error/Cancel Flows', () => {
    it('T1-P7-F2-01: modal defaults to Saved Projects tab and switches to Sample Projects triggering manifest load', async () => {
      const h = await makeHarness();
      await h.workspace.openProjectManagerModal();
      expect(h.workspace.activeModal).toBe('project-manager');
      expect(h.workspace.projectManagerTab).toBe('saved');
      expect(h.workspace.samplesManifestStatus).toBe('idle');

      h.workspace.setProjectManagerTab('samples');
      expect(h.workspace.projectManagerTab).toBe('samples');
      expect(h.workspace.samplesManifestStatus).toBe('loading');

      await vi.waitFor(() => {
        expect(h.workspace.samplesManifestStatus).toBe('ready');
      });
      expect(h.workspace.samplesList).toHaveLength(7);
      expect(h.workspace.samplesList.map((s) => s.id)).toEqual([...SAMPLE_SLUGS]);
      expect(h.workspace.samplesError).toBeNull();
    });

    it('T1-P7-F2-02: ProjectManagerModal.svelte and modalFocus.ts satisfy WAI-ARIA tablist, keyboard nav, sidebar hiding & focus-trap contracts', () => {
      expect(projectManagerModalRaw).toContain('role="tablist"');
      expect(projectManagerModalRaw).toContain('id="pm-tab-saved"');
      expect(projectManagerModalRaw).toContain('aria-controls="pm-panel-saved"');
      expect(projectManagerModalRaw).toContain('id="pm-tab-samples"');
      expect(projectManagerModalRaw).toContain('aria-controls="pm-panel-samples"');
      expect(projectManagerModalRaw).toContain('id="pm-panel-saved"');
      expect(projectManagerModalRaw).toContain('id="pm-panel-samples"');
      expect(projectManagerModalRaw).toContain("'ArrowLeft'");
      expect(projectManagerModalRaw).toContain("'ArrowRight'");
      expect(projectManagerModalRaw).toContain("'Home'");
      expect(projectManagerModalRaw).toContain("'End'");
      expect(projectManagerModalRaw).toContain(
        "class:samples-active={workspace.projectManagerTab === 'samples'}",
      );
      expect(projectManagerModalRaw).toContain("{#if workspace.projectManagerTab === 'saved'}");
      expect(projectManagerModalRaw).toContain('<aside class="modal-sidebar">');
      expect(projectManagerModalRaw).toContain('role="status"');
      expect(projectManagerModalRaw).toContain('role="alert"');
      expect(projectManagerModalRaw).toContain('retryLoadSamplesManifest()');
      expect(projectManagerModalRaw).toContain('Loading...');
      expect(projectManagerModalRaw).toContain('disabled={workspace.loadingSampleId !== null}');
      expect(projectManagerModalRaw).toContain('setupModalFocus');
      expect(projectManagerModalRaw).toContain('trapModalTabKey');
      expect(modalFocusRaw).toContain('export function setupModalFocus');
      expect(modalFocusRaw).toContain('export function trapModalTabKey');
    });

    it('T1-P7-F2-03: dirty workspace triggers PendingUnsavedAction load-sample before fetching sample bundle', async () => {
      const fetchedUrls: string[] = [];
      const h = await makeHarness({
        fetchFn: createSampleFetchFn({
          onRequest: (url) => fetchedUrls.push(url),
        }),
      });
      h.workspace.placeComponent('gate_not', pt(2, 2));
      expect(h.workspace.isDirty).toBe(true);

      await h.workspace.openProjectManagerModal();
      h.workspace.setProjectManagerTab('samples');
      await vi.waitFor(() => {
        expect(h.workspace.samplesManifestStatus).toBe('ready');
      });
      expect(fetchedUrls).toEqual(['/samples/manifest.json']);

      const target = h.workspace.samplesList[0];
      expect(target).toBeDefined();
      if (!target) return;

      await h.workspace.requestLoadSample(target);
      expect(h.workspace.pendingUnsavedAction).toEqual({
        type: 'load-sample',
        sample: target,
      });
      expect(h.workspace.loadingSampleId).toBeNull();
      expect(fetchedUrls).toEqual(['/samples/manifest.json']);
    });

    it('T1-P7-F2-04: resolvePendingUnsavedAction handles save, discard, and cancel cleanly', async () => {
      // Save & Continue
      const hSave = await makeHarness();
      const gate = hSave.workspace.placeComponent('gate_and', pt(4, 4), { label: 'UserGate' });
      expect(gate).not.toBeNull();
      hSave.workspace.renameProject('User Dirty Circuit');
      await hSave.workspace.openProjectManagerModal();
      hSave.workspace.setProjectManagerTab('samples');
      await vi.waitFor(() => expect(hSave.workspace.samplesManifestStatus).toBe('ready'));
      const adderEntry = hSave.workspace.samplesList[0];
      expect(adderEntry).toBeDefined();
      if (!adderEntry) return;

      await hSave.workspace.requestLoadSample(adderEntry);
      await hSave.workspace.resolvePendingUnsavedAction('save');
      expect(hSave.workspace.activeProject.title).toBe('8-Bit Adder with Gates');
      expect(hSave.workspace.pendingUnsavedAction).toBeNull();
      expect(hSave.workspace.activeModal).toBe('none');
      const savedAfterSave = await hSave.storageService.listProjects();
      expect(savedAfterSave.map((p) => p.title)).toEqual(['User Dirty Circuit']);

      // Discard Edits
      const hDiscard = await makeHarness();
      hDiscard.workspace.placeComponent('gate_or', pt(2, 2));
      hDiscard.workspace.renameProject('Discarded Draft');
      await hDiscard.workspace.openProjectManagerModal();
      hDiscard.workspace.setProjectManagerTab('samples');
      await vi.waitFor(() => expect(hDiscard.workspace.samplesManifestStatus).toBe('ready'));
      const counterEntry = hDiscard.workspace.samplesList[1];
      expect(counterEntry).toBeDefined();
      if (!counterEntry) return;

      await hDiscard.workspace.requestLoadSample(counterEntry);
      await hDiscard.workspace.resolvePendingUnsavedAction('discard');
      expect(hDiscard.workspace.activeProject.title).toBe('8-Bit Counter with Gates');
      expect(await hDiscard.storageService.listProjects()).toEqual([]);

      // Cancel
      const hCancel = await makeHarness();
      hCancel.workspace.placeComponent('gate_xor', pt(3, 3));
      const dirtyId = hCancel.workspace.activeProject.id;
      await hCancel.workspace.openProjectManagerModal();
      hCancel.workspace.setProjectManagerTab('samples');
      await vi.waitFor(() => expect(hCancel.workspace.samplesManifestStatus).toBe('ready'));
      const ffEntry = hCancel.workspace.samplesList[2];
      expect(ffEntry).toBeDefined();
      if (!ffEntry) return;

      await hCancel.workspace.requestLoadSample(ffEntry);
      await hCancel.workspace.resolvePendingUnsavedAction('cancel');
      expect(hCancel.workspace.pendingUnsavedAction).toBeNull();
      expect(hCancel.workspace.activeModal).toBe('project-manager');
      expect(hCancel.workspace.activeProject.id).toBe(dirtyId);
      expect(hCancel.workspace.isDirty).toBe(true);
    });

    it('T1-P7-F2-05: manifest error + retryLoadSamplesManifest and bundle error keep modal open & canvas intact', async () => {
      let failManifest = true;
      let failSample = true;
      const h = await makeHarness({
        fetchFn: async (input, init) => {
          if (input.endsWith('/manifest.json') && failManifest) {
            return new Response('Service Unavailable', { status: 503 });
          }
          if (input.endsWith('/8-bit-adder-with-gates.json') && failSample) {
            return new Response('Bad Gateway', { status: 502 });
          }
          return createSampleFetchFn()(input, init);
        },
      });
      const existingGate = h.workspace.placeComponent('gate_not', pt(1, 1), { label: 'KeepMe' });
      expect(existingGate).not.toBeNull();
      await h.workspace.saveActiveProject();
      const priorId = h.workspace.activeProject.id;

      await h.workspace.openProjectManagerModal();
      h.workspace.setProjectManagerTab('samples');
      await vi.waitFor(() => {
        expect(h.workspace.samplesManifestStatus).toBe('error');
      });
      expect(h.workspace.samplesError).toContain('503');

      failManifest = false;
      await h.workspace.retryLoadSamplesManifest();
      expect(h.workspace.samplesManifestStatus).toBe('ready');
      expect(h.workspace.samplesError).toBeNull();
      expect(h.workspace.samplesList).toHaveLength(7);

      const adder = h.workspace.samplesList[0];
      expect(adder).toBeDefined();
      if (!adder) return;

      await h.workspace.requestLoadSample(adder);
      expect(h.workspace.modalError).toContain('502');
      expect(h.workspace.activeModal).toBe('project-manager');
      expect(h.workspace.loadingSampleId).toBeNull();
      expect(h.workspace.activeProject.id).toBe(priorId);
      expect(h.workspace.activeProject.schematic.components).toHaveLength(1);

      failSample = false;
      await h.workspace.requestLoadSample(adder);
      expect(h.workspace.modalError).toBeNull();
      expect(h.workspace.activeModal).toBe('none');
      expect(h.workspace.activeProject.title).toBe('8-Bit Adder with Gates');
    });
  });

  // =========================================================================
  // F3: Clean In-Memory Sample Loading & Fit-to-View Persistence Policy (5 tests)
  // =========================================================================
  describe('F3: Clean In-Memory Sample Loading & Fit-to-View Persistence Policy', () => {
    it('T1-P7-F3-01: loaded sample opens as clean in-memory working copy with zero storage writes', async () => {
      const h = await makeHarness();
      await h.workspace.openProjectManagerModal();
      const beforeStorageSnapshot = new Map(h.storage.snapshot());
      h.workspace.setProjectManagerTab('samples');
      await vi.waitFor(() => {
        expect(h.workspace.samplesManifestStatus).toBe('ready');
      });
      const entry = h.workspace.samplesList.find((s) => s.id === '8-bit-adder-with-gates');
      expect(entry).toBeDefined();
      if (!entry) return;
      await h.workspace.requestLoadSample(entry);
      await h.workspace.waitForWorkerSync();

      expect(h.workspace.isDirty).toBe(false);
      expect(h.workspace.lastSavedAt).toBeNull();
      expect(h.workspace.activeProject.title).toBe(entry.title);
      expect(h.workspace.activeProject.title).not.toContain('(Imported)');
      expect(h.workspace.activeProject.id).not.toBe(entry.id);
      expect(await h.storageService.listProjects()).toEqual([]);
      const projectKeysAfter = [...h.storage.snapshot().keys()].filter(
        (k) => k !== UI_PREFERENCES_STORAGE_KEY,
      );
      const projectKeysBefore = [...beforeStorageSnapshot.keys()].filter(
        (k) => k !== UI_PREFERENCES_STORAGE_KEY,
      );
      expect(projectKeysAfter).toEqual(projectKeysBefore);
    });

    it('T1-P7-F3-02: loading a sample pauses any running simulation, executes coldReset, and releases held buttons', async () => {
      const h = await makeHarness();
      const btn = h.workspace.placeComponent('io_button', pt(0, 0), { label: 'PriorBtn' });
      const clk = h.workspace.placeComponent('io_clock', pt(0, 4), {
        params: { halfPeriodTicks: 2 },
      });
      expect(btn && clk).toBeTruthy();
      if (!btn || !clk) return;
      await h.workspace.waitForWorkerSync();
      h.workspace.pressButton(btn.id);
      await h.workspace.setRunState(true);
      h.workerTransport.stepScheduledSlice(16);
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.simStatus).toBe(SIM_STATUS_RUNNING);
      expect(h.workspace.heldButtons.has(btn.id)).toBe(true);
      const prevGen = h.workspace.telemetry.appliedNetlistGen;

      // Save first so requestLoadSample proceeds cleanly without unsaved prompt
      await h.workspace.saveActiveProject();
      await loadSampleViaPicker(h, '7-segment-encoder');

      expect(h.workspace.telemetry.simStatus).toBe(SIM_STATUS_PAUSED);
      expect(h.workspace.telemetry.tick).toBe(0n);
      expect(h.workspace.telemetry.appliedNetlistGen).toBeGreaterThan(prevGen);
      expect(h.workspace.heldButtons.size).toBe(0);
    });

    it('T1-P7-F3-03: interactive simulation pokes keep isDirty false and perform zero storage writes', async () => {
      const h = await makeHarness();
      await loadSampleViaPicker(h, 'flip-flops-with-gates');

      const dSwitch = findComponentInBox(h.workspace.activeProject.schematic, 'D Flip-Flop', 'D');
      const clockBtn = findComponentByLabel(
        h.workspace.activeProject.schematic,
        'Clock',
        'io_button',
      );
      h.workspace.toggleSwitch(dSwitch.id);
      await pulseFlipFlopClock(h, clockBtn.id);
      expect(h.workspace.isDirty).toBe(false);

      await loadSampleViaPicker(h, '7-segment-encoder');
      const input8 = findComponentByLabel(
        h.workspace.activeProject.schematic,
        'Input',
        'io_input_8',
      );
      h.workspace.pokeByteInput(input8.id, 7);
      await runWorkerTicksAndPoll(h, 6);
      expect(h.workspace.isDirty).toBe(false);
      expect(h.workspace.lastSavedAt).toBeNull();
      expect(await h.storageService.listProjects()).toEqual([]);
    });

    it('T1-P7-F3-04: explicit saveActiveProject persists loaded sample to IndexedDB with clean title', async () => {
      const hIdb = await makeHarness();
      await loadSampleViaPicker(hIdb, '8-bit-adder-with-gates');
      expect(await hIdb.workspace.saveActiveProject()).toBe(true);
      expect(hIdb.workspace.lastSavedAt).not.toBeNull();
      expect(hIdb.workspace.isDirty).toBe(false);
      const idbList = await hIdb.storageService.listProjects();
      expect(idbList).toHaveLength(1);
      expect(idbList[0]?.title).toBe('8-Bit Adder with Gates');
      expect(
        [...hIdb.storage.snapshot().keys()].filter((k) => k !== UI_PREFERENCES_STORAGE_KEY),
      ).toEqual([]);

      hIdb.workspace.placeComponent('anno_label', pt(10, 10), { label: 'Student Note' });
      expect(hIdb.workspace.isDirty).toBe(true);

      const hSecond = await makeHarness();
      await loadSampleViaPicker(hSecond, '7-segment-encoder');
      expect(await hSecond.workspace.saveActiveProject()).toBe(true);
      const secondList = await hSecond.storageService.listProjects();
      expect(secondList).toHaveLength(1);
      expect(secondList[0]?.title).toBe('7-Segment Encoder');
      expect(
        [...hSecond.storage.snapshot().keys()].filter((k) => k !== UI_PREFERENCES_STORAGE_KEY),
      ).toEqual([]);
    });

    it('T1-P7-F3-05: successful sample load invokes fitToView after notify syncs schematic to PixiSchematicRenderer', async () => {
      const h = await makeHarness();
      const zoomHistory: number[] = [];
      const { renderer, stage } = await createSampleRenderer(h.workspace, (z) => {
        zoomHistory.push(z);
        h.workspace.setZoomPercent(z);
      });
      activeRenderers.push(renderer);

      let fitCalls = 0;
      const syncStatesDuringFit: number[] = [];
      h.workspace.subscribe(() => {
        renderer.syncState(buildRendererStateFromWorkspace(h.workspace));
      });
      h.workspace.registerFitHandler(() => {
        fitCalls += 1;
        syncStatesDuringFit.push(h.workspace.activeProject.schematic.components.length);
        renderer.fitToView();
      });

      await loadSampleViaPicker(h, '8-bit-counter-with-gates');

      expect(fitCalls).toBe(1);
      expect(syncStatesDuringFit).toEqual([106]);
      expect(zoomHistory.length).toBeGreaterThan(0);
      expect(h.workspace.preferences.zoomPercent).toBeLessThan(100);
      const layers = getWorldLayers(stage);
      expect(layers.annotationBackLayer?.children).toHaveLength(3);
      expect(collectDisplayTexts(stage)).toContain(
        'Gate-Level Synchronous 8-Bit Counter (95 Gates)',
      );
    });
  });

  // =========================================================================
  // F4: Sample 1 — 8-bit-adder-with-gates (5 tests)
  // =========================================================================
  describe('F4: Sample 1 — 8-bit-adder-with-gates', () => {
    it('T1-P7-F4-01: exact inventory and default power-on (A=150, B=120 -> Sum=14, Overflow=1)', async () => {
      const h = await makeHarness();
      await loadSampleViaPicker(h, '8-bit-adder-with-gates');
      const schematic = h.workspace.activeProject.schematic;

      expect(schematic.components).toHaveLength(51);
      expect(schematic.wires).toHaveLength(334);
      expect(schematic.components.filter((c) => c.typeId === 'anno_box')).toHaveLength(3);
      expect(schematic.components.filter((c) => c.typeId === 'anno_label')).toHaveLength(4);
      expect(schematic.components.filter((c) => c.typeId === 'gate_xor')).toHaveLength(15);
      expect(schematic.components.filter((c) => c.typeId === 'gate_and')).toHaveLength(15);
      expect(schematic.components.filter((c) => c.typeId === 'gate_or')).toHaveLength(7);

      const inA = findComponentByLabel(schematic, 'A', 'io_input_8');
      const inB = findComponentByLabel(schematic, 'B', 'io_input_8');
      const gateSum = findComponentByLabel(schematic, 'Gate Sum', 'io_scope_8');
      const overflowLed = findComponentByLabel(schematic, 'Overflow', 'io_led');
      const icSum = findComponentByLabel(schematic, 'IC Sum', 'io_scope_8');
      const carryLed = findComponentByLabel(schematic, 'Carry Out', 'io_led');

      expect(inA.params.value).toBe(150);
      expect(inB.params.value).toBe(120);

      await runWorkerTicksAndPoll(h, 1);
      expect(readScopeByte(h.workspace, icSum.id)).toBe(14);
      expect(readLedLevel(h.workspace, carryLed.id)).toBe(1);

      await runWorkerTicksAndPoll(h, 14);
      expect(readScopeByte(h.workspace, gateSum.id)).toBe(14);
      expect(readLedLevel(h.workspace, overflowLed.id)).toBe(1);
      expect(readScopeByte(h.workspace, icSum.id)).toBe(14);
      expect(readLedLevel(h.workspace, carryLed.id)).toBe(1);
    });

    it('T1-P7-F4-02: standard non-overflow and exact-max vectors match IC parity', async () => {
      const h = await makeHarness();
      await loadSampleViaPicker(h, '8-bit-adder-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const inA = findComponentByLabel(schematic, 'A', 'io_input_8');
      const inB = findComponentByLabel(schematic, 'B', 'io_input_8');
      const gateSum = findComponentByLabel(schematic, 'Gate Sum', 'io_scope_8');
      const overflowLed = findComponentByLabel(schematic, 'Overflow', 'io_led');
      const icSum = findComponentByLabel(schematic, 'IC Sum', 'io_scope_8');
      const carryLed = findComponentByLabel(schematic, 'Carry Out', 'io_led');

      const vectors: readonly (readonly [number, number, number, LogicLevel])[] = [
        [0, 0, 0, 0],
        [15, 25, 40, 0],
        [85, 170, 255, 0],
      ];

      for (const [a, b, expectedSum, expectedCarry] of vectors) {
        h.workspace.pokeByteInput(inA.id, a);
        h.workspace.pokeByteInput(inB.id, b);
        await runWorkerTicksAndPoll(h, 15);
        expect(readScopeByte(h.workspace, gateSum.id)).toBe(expectedSum);
        expect(readScopeByte(h.workspace, icSum.id)).toBe(expectedSum);
        expect(readLedLevel(h.workspace, overflowLed.id)).toBe(expectedCarry);
        expect(readLedLevel(h.workspace, carryLed.id)).toBe(expectedCarry);
      }
    });

    it('T1-P7-F4-03: overflow vectors produce matching modular sums and overflow=1 on gate and IC paths', async () => {
      const h = await makeHarness();
      await loadSampleViaPicker(h, '8-bit-adder-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const inA = findComponentByLabel(schematic, 'A', 'io_input_8');
      const inB = findComponentByLabel(schematic, 'B', 'io_input_8');
      const gateSum = findComponentByLabel(schematic, 'Gate Sum', 'io_scope_8');
      const overflowLed = findComponentByLabel(schematic, 'Overflow', 'io_led');
      const icSum = findComponentByLabel(schematic, 'IC Sum', 'io_scope_8');
      const carryLed = findComponentByLabel(schematic, 'Carry Out', 'io_led');

      const vectors: readonly (readonly [number, number, number])[] = [
        [200, 100, 44],
        [128, 128, 0],
        [255, 255, 254],
      ];

      for (const [a, b, expectedSum] of vectors) {
        h.workspace.pokeByteInput(inA.id, a);
        h.workspace.pokeByteInput(inB.id, b);
        await runWorkerTicksAndPoll(h, 15);
        expect(readScopeByte(h.workspace, gateSum.id)).toBe(expectedSum);
        expect(readScopeByte(h.workspace, icSum.id)).toBe(expectedSum);
        expect(readLedLevel(h.workspace, overflowLed.id)).toBe(1);
        expect(readLedLevel(h.workspace, carryLed.id)).toBe(1);
      }
    });

    it('T1-P7-F4-04: unit-delay comparison — arith_adder_8 settles in 1 tick while gate ripple requires 15 ticks', async () => {
      const h = await makeHarness();
      await loadSampleViaPicker(h, '8-bit-adder-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const inA = findComponentByLabel(schematic, 'A', 'io_input_8');
      const inB = findComponentByLabel(schematic, 'B', 'io_input_8');
      const gateSum = findComponentByLabel(schematic, 'Gate Sum', 'io_scope_8');
      const overflowLed = findComponentByLabel(schematic, 'Overflow', 'io_led');
      const icSum = findComponentByLabel(schematic, 'IC Sum', 'io_scope_8');
      const carryLed = findComponentByLabel(schematic, 'Carry Out', 'io_led');

      h.workspace.pokeByteInput(inA.id, 0);
      h.workspace.pokeByteInput(inB.id, 0);
      await runWorkerTicksAndPoll(h, 15);
      expect(readScopeByte(h.workspace, gateSum.id)).toBe(0);
      expect(readLedLevel(h.workspace, overflowLed.id)).toBe(0);

      h.workspace.pokeByteInput(inA.id, 255);
      h.workspace.pokeByteInput(inB.id, 1);
      await runWorkerTicksAndPoll(h, 1);
      expect(readScopeByte(h.workspace, icSum.id)).toBe(0);
      expect(readLedLevel(h.workspace, carryLed.id)).toBe(1);
      // Gate Overflow is still 0 at tick 1 while S1..S7 ripple begins at tick 2
      expect(readLedLevel(h.workspace, overflowLed.id)).toBe(0);
      await runWorkerTicksAndPoll(h, 1);
      expect(readScopeByte(h.workspace, gateSum.id)).not.toBe(0);
      expect(readLedLevel(h.workspace, overflowLed.id)).toBe(0);

      await runWorkerTicksAndPoll(h, 13);
      expect(readScopeByte(h.workspace, gateSum.id)).toBe(0);
      expect(readLedLevel(h.workspace, overflowLed.id)).toBe(1);
    });

    it('T1-P7-F4-05: simulation reset restores default A=150, B=120 -> Sum=14, Overflow=1', async () => {
      const h = await makeHarness();
      await loadSampleViaPicker(h, '8-bit-adder-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const inA = findComponentByLabel(schematic, 'A', 'io_input_8');
      const inB = findComponentByLabel(schematic, 'B', 'io_input_8');
      const gateSum = findComponentByLabel(schematic, 'Gate Sum', 'io_scope_8');
      const overflowLed = findComponentByLabel(schematic, 'Overflow', 'io_led');
      const icSum = findComponentByLabel(schematic, 'IC Sum', 'io_scope_8');
      const carryLed = findComponentByLabel(schematic, 'Carry Out', 'io_led');

      h.workspace.pokeByteInput(inA.id, 0);
      h.workspace.pokeByteInput(inB.id, 0);
      await runWorkerTicksAndPoll(h, 15);
      expect(readScopeByte(h.workspace, gateSum.id)).toBe(0);

      await h.workspace.reset();
      await runWorkerTicksAndPoll(h, 15);
      expect(readScopeByte(h.workspace, gateSum.id)).toBe(14);
      expect(readScopeByte(h.workspace, icSum.id)).toBe(14);
      expect(readLedLevel(h.workspace, overflowLed.id)).toBe(1);
      expect(readLedLevel(h.workspace, carryLed.id)).toBe(1);
    });
  });

  // =========================================================================
  // F5: Sample 2 — 8-bit-counter-with-gates (5 tests)
  // =========================================================================
  describe('F5: Sample 2 — 8-bit-counter-with-gates', () => {
    it('T1-P7-F5-01: exact inventory and ColdReset settling (5 ticks -> 0 with zero oscillation)', async () => {
      const h = await makeHarness();
      await loadSampleViaPicker(h, '8-bit-counter-with-gates');
      const schematic = h.workspace.activeProject.schematic;

      expect(schematic.components).toHaveLength(106);
      expect(schematic.wires).toHaveLength(687);
      expect(schematic.components.filter((c) => c.typeId === 'anno_box')).toHaveLength(3);
      expect(schematic.components.filter((c) => c.typeId === 'anno_label')).toHaveLength(4);
      expect(schematic.components.filter((c) => c.typeId === 'gate_not')).toHaveLength(2);
      expect(schematic.components.filter((c) => c.typeId === 'gate_and')).toHaveLength(54);
      expect(schematic.components.filter((c) => c.typeId === 'gate_or')).toHaveLength(32);
      expect(schematic.components.filter((c) => c.typeId === 'gate_xor')).toHaveLength(7);

      const gateCounter = findComponentByLabel(schematic, 'Gate Counter', 'io_scope_8');
      const icCounter = findComponentByLabel(schematic, 'IC Counter', 'io_scope_8');

      await runWorkerTicksAndPoll(h, 5);
      expect(readScopeByte(h.workspace, gateCounter.id)).toBe(0);
      expect(readScopeByte(h.workspace, icCounter.id)).toBe(0);

      for (let t = 0; t < 20; t++) {
        await runWorkerTicksAndPoll(h, 1);
        expect(readScopeByte(h.workspace, gateCounter.id)).toBe(0);
        expect(readScopeByte(h.workspace, icCounter.id)).toBe(0);
      }
    });

    it('T1-P7-F5-02: multi-pulse counting (k=1..16) matches Gate Counter and IC Counter', async () => {
      const h = await makeHarness();
      await loadSampleViaPicker(h, '8-bit-counter-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const clockBtn = findComponentByLabel(schematic, 'Clock', 'io_button');
      const gateCounter = findComponentByLabel(schematic, 'Gate Counter', 'io_scope_8');
      const icCounter = findComponentByLabel(schematic, 'IC Counter', 'io_scope_8');

      await runWorkerTicksAndPoll(h, 5);

      for (let k = 1; k <= 16; k++) {
        h.workspace.pressButton(clockBtn.id);
        await runWorkerTicksAndPoll(h, 4);
        expect(readScopeByte(h.workspace, gateCounter.id)).toBe(k);
        expect(readScopeByte(h.workspace, icCounter.id)).toBe(k);

        h.workspace.releaseButton(clockBtn.id);
        await runWorkerTicksAndPoll(h, 10);
        expect(readScopeByte(h.workspace, gateCounter.id)).toBe(k);
        expect(readScopeByte(h.workspace, icCounter.id)).toBe(k);
      }
    });

    it('T1-P7-F5-03: unit-delay comparison — seq_counter_8 increments in 1 tick vs Gate Counter 3/4 ticks', async () => {
      const h = await makeHarness();
      await loadSampleViaPicker(h, '8-bit-counter-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const clockBtn = findComponentByLabel(schematic, 'Clock', 'io_button');
      const gateCounter = findComponentByLabel(schematic, 'Gate Counter', 'io_scope_8');
      const icCounter = findComponentByLabel(schematic, 'IC Counter', 'io_scope_8');

      await runWorkerTicksAndPoll(h, 5);

      // Pulse 1 (0 -> 1): bit 0 transitions 0->1 in 3 ticks; IC updates in 1 tick
      h.workspace.pressButton(clockBtn.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(readScopeByte(h.workspace, icCounter.id)).toBe(1);
      expect(readScopeByte(h.workspace, gateCounter.id)).toBe(0);
      await runWorkerTicksAndPoll(h, 2);
      expect(readScopeByte(h.workspace, gateCounter.id)).toBe(1);
      h.workspace.releaseButton(clockBtn.id);
      await runWorkerTicksAndPoll(h, 10);

      // Pulse 2 (1 -> 2): bit 0 transitions 1->0 in 4 ticks while bit 1 transitions 0->1 in 3 ticks
      h.workspace.pressButton(clockBtn.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(readScopeByte(h.workspace, icCounter.id)).toBe(2);
      expect(readScopeByte(h.workspace, gateCounter.id)).toBe(1);
      await runWorkerTicksAndPoll(h, 2);
      // At tick 3, bit 1 is 1 while bit 0 has not cleared yet (reads 3)
      expect(readScopeByte(h.workspace, gateCounter.id)).toBe(3);
      await runWorkerTicksAndPoll(h, 1);
      expect(readScopeByte(h.workspace, gateCounter.id)).toBe(2);
    });

    it('T1-P7-F5-04: sustained io_button hold (25 ticks) increments exactly once without oscillation', async () => {
      const h = await makeHarness();
      await loadSampleViaPicker(h, '8-bit-counter-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const clockBtn = findComponentByLabel(schematic, 'Clock', 'io_button');
      const gateCounter = findComponentByLabel(schematic, 'Gate Counter', 'io_scope_8');
      const icCounter = findComponentByLabel(schematic, 'IC Counter', 'io_scope_8');

      await runWorkerTicksAndPoll(h, 5);

      // Advance to 3 first so 3 -> 4 exercises 1->0 carry clearing under sustained hold
      for (let k = 1; k <= 3; k++) {
        h.workspace.pressButton(clockBtn.id);
        await runWorkerTicksAndPoll(h, 4);
        h.workspace.releaseButton(clockBtn.id);
        await runWorkerTicksAndPoll(h, 10);
      }
      expect(readScopeByte(h.workspace, gateCounter.id)).toBe(3);

      h.workspace.pressButton(clockBtn.id);
      await runWorkerTicksAndPoll(h, 4);
      for (let holdTick = 5; holdTick <= 25; holdTick++) {
        await runWorkerTicksAndPoll(h, 1);
        expect(readScopeByte(h.workspace, gateCounter.id)).toBe(4);
        expect(readScopeByte(h.workspace, icCounter.id)).toBe(4);
      }
    });

    it('T1-P7-F5-05: simulation reset restores both counters to 0 after 5 settling ticks', async () => {
      const h = await makeHarness();
      await loadSampleViaPicker(h, '8-bit-counter-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const clockBtn = findComponentByLabel(schematic, 'Clock', 'io_button');
      const gateCounter = findComponentByLabel(schematic, 'Gate Counter', 'io_scope_8');
      const icCounter = findComponentByLabel(schematic, 'IC Counter', 'io_scope_8');

      await runWorkerTicksAndPoll(h, 5);
      for (let k = 1; k <= 5; k++) {
        h.workspace.pressButton(clockBtn.id);
        await runWorkerTicksAndPoll(h, 4);
        h.workspace.releaseButton(clockBtn.id);
        await runWorkerTicksAndPoll(h, 10);
      }
      expect(readScopeByte(h.workspace, gateCounter.id)).toBe(5);
      expect(readScopeByte(h.workspace, icCounter.id)).toBe(5);

      await h.workspace.reset();
      await runWorkerTicksAndPoll(h, 5);
      expect(readScopeByte(h.workspace, gateCounter.id)).toBe(0);
      expect(readScopeByte(h.workspace, icCounter.id)).toBe(0);
    });
  });

  // =========================================================================
  // F6: Sample 3 — flip-flops-with-gates (5 tests)
  // =========================================================================
  describe('F6: Sample 3 — flip-flops-with-gates', () => {
    it('T1-P7-F6-01: exact inventory and ColdReset settling (2 ticks -> all Q=0, Q_bar=1)', async () => {
      const h = await makeHarness();
      await loadSampleViaPicker(h, 'flip-flops-with-gates');
      const schematic = h.workspace.activeProject.schematic;

      expect(schematic.components).toHaveLength(79);
      expect(schematic.wires).toHaveLength(355);
      expect(schematic.components.filter((c) => c.typeId === 'anno_box')).toHaveLength(5);
      expect(schematic.components.filter((c) => c.typeId === 'anno_label')).toHaveLength(4);
      expect(schematic.components.filter((c) => c.typeId === 'io_button')).toHaveLength(1);
      expect(schematic.components.filter((c) => c.typeId === 'io_switch')).toHaveLength(6);
      expect(schematic.components.filter((c) => c.typeId === 'io_led')).toHaveLength(8);

      await runWorkerTicksAndPoll(h, 2);

      for (const boxName of ['RS Flip-Flop', 'JK Flip-Flop', 'D Flip-Flop', 'T Flip-Flop']) {
        const qLed = findComponentInBox(schematic, boxName, 'Q', 'io_led');
        const qBarLed = findComponentInBox(schematic, boxName, 'Q_bar', 'io_led');
        expect(readLedLevel(h.workspace, qLed.id)).toBe(0);
        expect(readLedLevel(h.workspace, qBarLed.id)).toBe(1);
      }
    });

    it('T1-P7-F6-02: D Flip-Flop captures 1 and 0 on rising clock edge with exact settling delays', async () => {
      const h = await makeHarness();
      await loadSampleViaPicker(h, 'flip-flops-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const clockBtn = findComponentByLabel(schematic, 'Clock', 'io_button');
      const dSwitch = findComponentInBox(schematic, 'D Flip-Flop', 'D', 'io_switch');
      const qLed = findComponentInBox(schematic, 'D Flip-Flop', 'Q', 'io_led');
      const qBarLed = findComponentInBox(schematic, 'D Flip-Flop', 'Q_bar', 'io_led');

      await runWorkerTicksAndPoll(h, 2);
      h.workspace.toggleSwitch(dSwitch.id); // D = 1
      await runWorkerTicksAndPoll(h, 7);

      h.workspace.pressButton(clockBtn.id);
      await runWorkerTicksAndPoll(h, 3);
      expect(readLedLevel(h.workspace, qLed.id)).toBe(1);
      await runWorkerTicksAndPoll(h, 1);
      expect(readLedLevel(h.workspace, qBarLed.id)).toBe(0);
      h.workspace.releaseButton(clockBtn.id);
      await runWorkerTicksAndPoll(h, 7);

      h.workspace.toggleSwitch(dSwitch.id); // D = 0
      await runWorkerTicksAndPoll(h, 7);
      h.workspace.pressButton(clockBtn.id);
      await runWorkerTicksAndPoll(h, 4);
      expect(readLedLevel(h.workspace, qLed.id)).toBe(0);
      await runWorkerTicksAndPoll(h, 1);
      expect(readLedLevel(h.workspace, qBarLed.id)).toBe(1);
    });

    it('T1-P7-F6-03: T Flip-Flop holds when T=0 and single-toggles under sustained hold when T=1', async () => {
      const h = await makeHarness();
      await loadSampleViaPicker(h, 'flip-flops-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const clockBtn = findComponentByLabel(schematic, 'Clock', 'io_button');
      const tSwitch = findComponentInBox(schematic, 'T Flip-Flop', 'T', 'io_switch');
      const qLed = findComponentInBox(schematic, 'T Flip-Flop', 'Q', 'io_led');
      const qBarLed = findComponentInBox(schematic, 'T Flip-Flop', 'Q_bar', 'io_led');

      await runWorkerTicksAndPoll(h, 2);
      await pulseFlipFlopClock(h, clockBtn.id);
      expect(readLedLevel(h.workspace, qLed.id)).toBe(0);
      expect(readLedLevel(h.workspace, qBarLed.id)).toBe(1);

      h.workspace.toggleSwitch(tSwitch.id); // T = 1
      await runWorkerTicksAndPoll(h, 7);
      await pulseFlipFlopClock(h, clockBtn.id, 20, 7);
      expect(readLedLevel(h.workspace, qLed.id)).toBe(1);
      expect(readLedLevel(h.workspace, qBarLed.id)).toBe(0);

      await pulseFlipFlopClock(h, clockBtn.id, 20, 7);
      expect(readLedLevel(h.workspace, qLed.id)).toBe(0);
      expect(readLedLevel(h.workspace, qBarLed.id)).toBe(1);
    });

    it('T1-P7-F6-04: JK Flip-Flop satisfies full truth table (00 Hold, 10 Set, 01 Reset, 11 single-toggle)', async () => {
      const h = await makeHarness();
      await loadSampleViaPicker(h, 'flip-flops-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const clockBtn = findComponentByLabel(schematic, 'Clock', 'io_button');
      const jSwitch = findComponentInBox(schematic, 'JK Flip-Flop', 'J', 'io_switch');
      const kSwitch = findComponentInBox(schematic, 'JK Flip-Flop', 'K', 'io_switch');
      const qLed = findComponentInBox(schematic, 'JK Flip-Flop', 'Q', 'io_led');
      const qBarLed = findComponentInBox(schematic, 'JK Flip-Flop', 'Q_bar', 'io_led');

      await runWorkerTicksAndPoll(h, 2);

      // J=1, K=0 -> Set (1)
      h.workspace.toggleSwitch(jSwitch.id);
      await runWorkerTicksAndPoll(h, 7);
      await pulseFlipFlopClock(h, clockBtn.id);
      expect(readLedLevel(h.workspace, qLed.id)).toBe(1);
      expect(readLedLevel(h.workspace, qBarLed.id)).toBe(0);

      // J=0, K=0 -> Hold (1)
      h.workspace.toggleSwitch(jSwitch.id);
      await runWorkerTicksAndPoll(h, 7);
      await pulseFlipFlopClock(h, clockBtn.id);
      expect(readLedLevel(h.workspace, qLed.id)).toBe(1);
      expect(readLedLevel(h.workspace, qBarLed.id)).toBe(0);

      // J=0, K=1 -> Reset (0)
      h.workspace.toggleSwitch(kSwitch.id);
      await runWorkerTicksAndPoll(h, 7);
      await pulseFlipFlopClock(h, clockBtn.id);
      expect(readLedLevel(h.workspace, qLed.id)).toBe(0);
      expect(readLedLevel(h.workspace, qBarLed.id)).toBe(1);

      // J=0, K=0 -> Hold (0)
      h.workspace.toggleSwitch(kSwitch.id);
      await runWorkerTicksAndPoll(h, 7);
      await pulseFlipFlopClock(h, clockBtn.id);
      expect(readLedLevel(h.workspace, qLed.id)).toBe(0);
      expect(readLedLevel(h.workspace, qBarLed.id)).toBe(1);

      // J=1, K=1 -> Toggle once under 20-tick hold (0 -> 1), then next pulse (1 -> 0)
      h.workspace.toggleSwitch(jSwitch.id);
      h.workspace.toggleSwitch(kSwitch.id);
      await runWorkerTicksAndPoll(h, 7);
      await pulseFlipFlopClock(h, clockBtn.id, 20, 7);
      expect(readLedLevel(h.workspace, qLed.id)).toBe(1);
      expect(readLedLevel(h.workspace, qBarLed.id)).toBe(0);

      await pulseFlipFlopClock(h, clockBtn.id, 20, 7);
      expect(readLedLevel(h.workspace, qLed.id)).toBe(0);
      expect(readLedLevel(h.workspace, qBarLed.id)).toBe(1);
    });

    it('T1-P7-F6-05: RS Flip-Flop satisfies full truth table including 11 -> Hold (COMP-012) and reset()', async () => {
      const h = await makeHarness();
      await loadSampleViaPicker(h, 'flip-flops-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const clockBtn = findComponentByLabel(schematic, 'Clock', 'io_button');
      const sSwitch = findComponentInBox(schematic, 'RS Flip-Flop', 'S', 'io_switch');
      const rSwitch = findComponentInBox(schematic, 'RS Flip-Flop', 'R', 'io_switch');
      const qLed = findComponentInBox(schematic, 'RS Flip-Flop', 'Q', 'io_led');
      const qBarLed = findComponentInBox(schematic, 'RS Flip-Flop', 'Q_bar', 'io_led');

      await runWorkerTicksAndPoll(h, 2);

      // S=1, R=0 -> Set (1)
      h.workspace.toggleSwitch(sSwitch.id);
      await runWorkerTicksAndPoll(h, 7);
      await pulseFlipFlopClock(h, clockBtn.id);
      expect(readLedLevel(h.workspace, qLed.id)).toBe(1);
      expect(readLedLevel(h.workspace, qBarLed.id)).toBe(0);

      // S=0, R=0 -> Hold (1)
      h.workspace.toggleSwitch(sSwitch.id);
      await runWorkerTicksAndPoll(h, 7);
      await pulseFlipFlopClock(h, clockBtn.id);
      expect(readLedLevel(h.workspace, qLed.id)).toBe(1);

      // S=1, R=1 -> Hold (1) per COMP-012
      h.workspace.toggleSwitch(sSwitch.id);
      h.workspace.toggleSwitch(rSwitch.id);
      await runWorkerTicksAndPoll(h, 7);
      await pulseFlipFlopClock(h, clockBtn.id);
      expect(readLedLevel(h.workspace, qLed.id)).toBe(1);
      expect(readLedLevel(h.workspace, qBarLed.id)).toBe(0);

      // S=0, R=1 -> Reset (0)
      h.workspace.toggleSwitch(sSwitch.id);
      await runWorkerTicksAndPoll(h, 7);
      await pulseFlipFlopClock(h, clockBtn.id);
      expect(readLedLevel(h.workspace, qLed.id)).toBe(0);
      expect(readLedLevel(h.workspace, qBarLed.id)).toBe(1);

      // S=1, R=1 -> Hold (0) per COMP-012
      h.workspace.toggleSwitch(sSwitch.id);
      await runWorkerTicksAndPoll(h, 7);
      await pulseFlipFlopClock(h, clockBtn.id);
      expect(readLedLevel(h.workspace, qLed.id)).toBe(0);
      expect(readLedLevel(h.workspace, qBarLed.id)).toBe(1);

      // Reset restores all switches to 0, Q=0, Q_bar=1 within 2 ticks
      await h.workspace.reset();
      await runWorkerTicksAndPoll(h, 2);
      assertComponentPinSignals(h.workspace, sSwitch.id, { out: 0 });
      assertComponentPinSignals(h.workspace, rSwitch.id, { out: 0 });
      expect(readLedLevel(h.workspace, qLed.id)).toBe(0);
      expect(readLedLevel(h.workspace, qBarLed.id)).toBe(1);
    });
  });

  // =========================================================================
  // F7: Sample 4 — 7-segment-encoder (5 tests)
  // =========================================================================
  describe('F7: Sample 4 — 7-segment-encoder', () => {
    it('T1-P7-F7-01: exact inventory and default value=0 shows digit 0 with > 9 LED off', async () => {
      const h = await makeHarness();
      await loadSampleViaPicker(h, '7-segment-encoder');
      const schematic = h.workspace.activeProject.schematic;

      expect(schematic.components).toHaveLength(52);
      expect(schematic.wires).toHaveLength(270);
      expect(schematic.components.filter((c) => c.typeId === 'anno_box')).toHaveLength(4);
      expect(schematic.components.filter((c) => c.typeId === 'anno_label')).toHaveLength(3);

      const input8 = findComponentByLabel(schematic, 'Input', 'io_input_8');
      const digit7Seg = findComponentByLabel(schematic, 'Digit', 'io_7seg');
      const gt9Led = findComponentByLabel(schematic, '> 9', 'io_led');

      expect(input8.params.value).toBe(0);
      expect(digit7Seg.params.activeLow).toBe(false);
      expect(gt9Led.params.color).toBe('red');

      await runWorkerTicksAndPoll(h, 6);
      expect(readSevenSegPins(h.workspace, digit7Seg.id)).toEqual(SEVEN_SEG_DIGIT_TRUTH_TABLE[0]);
      expect(readLedLevel(h.workspace, gt9Led.id)).toBe(0);
    });

    it('T1-P7-F7-02: digits 0..9 match exact 7-segment truth table with > 9 = 0 and dp = 0', async () => {
      const h = await makeHarness();
      await loadSampleViaPicker(h, '7-segment-encoder');
      const schematic = h.workspace.activeProject.schematic;
      const input8 = findComponentByLabel(schematic, 'Input', 'io_input_8');
      const digit7Seg = findComponentByLabel(schematic, 'Digit', 'io_7seg');
      const gt9Led = findComponentByLabel(schematic, '> 9', 'io_led');

      for (let d = 0; d <= 9; d++) {
        h.workspace.pokeByteInput(input8.id, d);
        await runWorkerTicksAndPoll(h, 6);
        expect(readSevenSegPins(h.workspace, digit7Seg.id)).toEqual(SEVEN_SEG_DIGIT_TRUTH_TABLE[d]);
        expect(readLedLevel(h.workspace, gt9Led.id)).toBe(0);
      }
    });

    it('T1-P7-F7-03: range 10..15 blanks all segments (a..g, dp = 0) and lights > 9 LED', async () => {
      const h = await makeHarness();
      await loadSampleViaPicker(h, '7-segment-encoder');
      const schematic = h.workspace.activeProject.schematic;
      const input8 = findComponentByLabel(schematic, 'Input', 'io_input_8');
      const digit7Seg = findComponentByLabel(schematic, 'Digit', 'io_7seg');
      const gt9Led = findComponentByLabel(schematic, '> 9', 'io_led');

      for (let v = 10; v <= 15; v++) {
        h.workspace.pokeByteInput(input8.id, v);
        await runWorkerTicksAndPoll(h, 6);
        expect(readSevenSegPins(h.workspace, digit7Seg.id)).toEqual(SEVEN_SEG_BLANK_VECTOR);
        expect(readLedLevel(h.workspace, gt9Led.id)).toBe(1);
      }
    });

    it('T1-P7-F7-04: exhaustive 0..255 sweep verifies 0..9 digit rendering and 10..255 blanking + red > 9 LED', async () => {
      const h = await makeHarness();
      await loadSampleViaPicker(h, '7-segment-encoder');
      const schematic = h.workspace.activeProject.schematic;
      const input8 = findComponentByLabel(schematic, 'Input', 'io_input_8');
      const digit7Seg = findComponentByLabel(schematic, 'Digit', 'io_7seg');
      const gt9Led = findComponentByLabel(schematic, '> 9', 'io_led');

      for (let v = 0; v <= 255; v++) {
        h.workspace.pokeByteInput(input8.id, v);
        await runWorkerTicksAndPoll(h, 6);
        const expectedPins = v <= 9 ? SEVEN_SEG_DIGIT_TRUTH_TABLE[v] : SEVEN_SEG_BLANK_VECTOR;
        expect(readSevenSegPins(h.workspace, digit7Seg.id)).toEqual(expectedPins);
        expect(readLedLevel(h.workspace, gt9Led.id)).toBe(v > 9 ? 1 : 0);
      }
    });

    it('T1-P7-F7-05: combinational timing (> 9 in <= 3 ticks, a..g in <= 6 ticks) & reset() restores 0', async () => {
      const h = await makeHarness();
      await loadSampleViaPicker(h, '7-segment-encoder');
      const schematic = h.workspace.activeProject.schematic;
      const input8 = findComponentByLabel(schematic, 'Input', 'io_input_8');
      const digit7Seg = findComponentByLabel(schematic, 'Digit', 'io_7seg');
      const gt9Led = findComponentByLabel(schematic, '> 9', 'io_led');

      await runWorkerTicksAndPoll(h, 6);
      expect(readSevenSegPins(h.workspace, digit7Seg.id)).toEqual(SEVEN_SEG_DIGIT_TRUTH_TABLE[0]);

      h.workspace.pokeByteInput(input8.id, 16);
      await runWorkerTicksAndPoll(h, 3);
      expect(readLedLevel(h.workspace, gt9Led.id)).toBe(1);

      await runWorkerTicksAndPoll(h, 3);
      expect(readSevenSegPins(h.workspace, digit7Seg.id)).toEqual(SEVEN_SEG_BLANK_VECTOR);

      // Verify LED visual token hex matches COMP-010 red lit
      expect(h.workspace.getLedVisualState(gt9Led).hex.toLowerCase()).toBe(
        `#${RENDERER_LED_COLORS.red.lit.toString(16).padStart(6, '0')}`,
      );

      await h.workspace.reset();
      await runWorkerTicksAndPoll(h, 6);
      expect(readSevenSegPins(h.workspace, digit7Seg.id)).toEqual(SEVEN_SEG_DIGIT_TRUTH_TABLE[0]);
      expect(readLedLevel(h.workspace, gt9Led.id)).toBe(0);
    });
  });
});
