import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ComponentId,
  type GridX,
  type GridY,
  type SubcircuitDefinition,
  asComponentId,
  asGridX,
  asGridY,
  asSubcircuitId,
  asWireId,
  compileSchematic,
  createCustomIcRegistry,
  createEmptyProject,
  getComponentPinWorldPositions,
  normalizeCustomIcTypeId,
} from '../core';
import {
  type PixiSchematicRenderer,
  UNIT_PX,
  computeFitCamera,
  getInnerActuatorZones,
  hitTestCanvasPoint,
  marqueeSelect,
} from '../renderer';
import {
  type ProjectSummary,
  type SampleCatalogEntry,
  type SampleFetchFn,
  StorageError,
  createSampleCatalogService,
  exportProjectBundle,
  parseSampleManifest,
  resolvePublicAssetUrl,
} from '../storage';
import {
  type E2EWorkspaceHarness,
  createE2EWorkspaceHarness,
  runWorkerTicksAndPoll,
} from './harness';
import {
  SAMPLE_BUNDLE_RAW_BY_SLUG,
  SAMPLE_MANIFEST_RAW,
  SAMPLE_SLUGS,
  SEVEN_SEG_DIGIT_TRUTH_TABLE,
  collectDisplayTexts,
  createSampleFetchFn,
  createSampleRenderer,
  findComponentByLabel,
  findComponentInBox,
  getWorldLayers,
  readLedLevel,
  readScopeByte,
  readSevenSegPins,
  subscribeSampleRenderer,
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

describe('Phase 7 Tier 5: Sample Project Picker & Curated Samples Adversarial Hardening', () => {
  it('T5-P7-01: switching tabs clears pendingDeleteTarget and modalError so Saved banners never leak onto Samples tab', async () => {
    const h = await makeHarness();
    h.workspace.renameProject('Project To Delete');
    await h.workspace.saveActiveProject();

    await h.workspace.openProjectManagerModal();
    const savedSummary = h.workspace.projectsList[0];
    expect(savedSummary).toBeDefined();
    if (!savedSummary) return;

    h.workspace.requestDeleteProject(savedSummary);
    expect(h.workspace.pendingDeleteTarget?.id).toBe(savedSummary.id);

    h.workspace.setProjectManagerTab('samples');
    expect(h.workspace.projectManagerTab).toBe('samples');
    expect(h.workspace.pendingDeleteTarget).toBeNull();
    expect(h.workspace.modalError).toBeNull();

    // Corrupt sample error on Samples tab is likewise cleared when switching back to Saved tab
    const hErr = await makeHarness({
      fetchFn: createSampleFetchFn({
        sampleTextOverrides: { '8-bit-adder-with-gates': '{bad-json' },
      }),
    });
    await hErr.workspace.openProjectManagerModal();
    hErr.workspace.setProjectManagerTab('samples');
    await vi.waitFor(() => expect(hErr.workspace.samplesManifestStatus).toBe('ready'));
    const adder = hErr.workspace.samplesList[0];
    expect(adder).toBeDefined();
    if (!adder) return;
    await hErr.workspace.requestLoadSample(adder);
    expect(hErr.workspace.modalError).toBeTruthy();

    hErr.workspace.setProjectManagerTab('saved');
    expect(hErr.workspace.modalError).toBeNull();
  });

  it('T5-P7-02: concurrent resolvePendingUnsavedAction double-click and save-then-discard race are serialized cleanly', async () => {
    let saveCalls = 0;
    let releaseSave: (() => void) | undefined;
    const h = await makeHarness();
    const realSave = h.storageService.saveProject.bind(h.storageService);
    vi.spyOn(h.storageService, 'saveProject').mockImplementation(async (proj) => {
      saveCalls += 1;
      await new Promise<void>((resolve) => {
        releaseSave = resolve;
      });
      return realSave(proj);
    });

    h.workspace.placeComponent('gate_not', pt(2, 2));
    h.workspace.renameProject('DoubleClickSaveGuard');
    await h.workspace.openProjectManagerModal();
    h.workspace.setProjectManagerTab('samples');
    await vi.waitFor(() => expect(h.workspace.samplesManifestStatus).toBe('ready'));
    const entry = h.workspace.samplesList[0];
    expect(entry).toBeDefined();
    if (!entry) return;

    await h.workspace.requestLoadSample(entry);
    expect(h.workspace.isResolvingUnsavedAction).toBe(false);
    const p1 = h.workspace.resolvePendingUnsavedAction('save');
    expect(h.workspace.isResolvingUnsavedAction).toBe(true);
    const p2 = h.workspace.resolvePendingUnsavedAction('save');
    const pDiscard = h.workspace.resolvePendingUnsavedAction('discard');

    await vi.waitFor(() => expect(saveCalls).toBe(1));
    releaseSave?.();
    await Promise.all([p1, p2, pDiscard]);

    expect(saveCalls).toBe(1);
    expect(h.workspace.isResolvingUnsavedAction).toBe(false);
    expect(h.workspace.activeProject.title).toBe('8-Bit Adder with Gates');
    expect(h.workspace.activeModal).toBe('none');
    expect((await h.storageService.listProjects()).map((p) => p.title)).toEqual([
      'DoubleClickSaveGuard',
    ]);
  });

  it('T5-P7-03: stale refreshProjectsList rejection or late resolution after tab switch or modal reopen is ignored', async () => {
    let rejectFirstList: ((err: Error) => void) | undefined;
    const h = await makeHarness();
    const realList = h.storageService.listProjects.bind(h.storageService);
    let callIdx = 0;
    vi.spyOn(h.storageService, 'listProjects').mockImplementation(() => {
      callIdx += 1;
      if (callIdx === 1) {
        return new Promise((_resolve, reject) => {
          rejectFirstList = reject;
        });
      }
      return realList();
    });

    const open1 = h.workspace.openProjectManagerModal();
    h.workspace.setProjectManagerTab('samples');
    rejectFirstList?.(new Error('Stale IDB failure'));
    await open1;

    expect(h.workspace.projectManagerTab).toBe('samples');
    expect(h.workspace.modalError).toBeNull();
    expect(h.workspace.projectsLoading).toBe(false);

    // Close modal before saving so saveActiveProject does not invoke mocked listProjects yet
    h.workspace.closeModal();
    await h.workspace.saveActiveProject();

    // Reopen modal while slow list resolves -> newer call wins cleanly
    let resolveSlowList: ((list: readonly ProjectSummary[]) => void) | undefined;
    callIdx = 0;
    vi.spyOn(h.storageService, 'listProjects').mockImplementation(() => {
      callIdx += 1;
      if (callIdx === 1) {
        return new Promise((resolve) => {
          resolveSlowList = resolve;
        });
      }
      return realList();
    });
    const openA = h.workspace.openProjectManagerModal();
    h.workspace.closeModal();
    const openB = h.workspace.openProjectManagerModal();
    await openB;
    expect(h.workspace.projectsList).toHaveLength(1);
    resolveSlowList?.([]);
    await openA;
    expect(h.workspace.projectsList).toHaveLength(1);
  });

  it('T5-P7-04: IndexedDB save failure and tab switch cancel in-flight sample fetch, and requestNewBlankProject clears modalError', async () => {
    let releaseSampleFetch: (() => void) | undefined;
    let releaseSave: (() => void) | undefined;
    const abortedUrls: string[] = [];
    const baseFetch = createSampleFetchFn({
      onAbort: (url) => abortedUrls.push(url),
    });

    const h = await makeHarness({
      fetchFn: async (url, init) => {
        if (url === '/samples/8-bit-adder-with-gates.json') {
          await new Promise<void>((resolve, reject) => {
            releaseSampleFetch = resolve;
            init?.signal?.addEventListener(
              'abort',
              () => {
                abortedUrls.push(url);
                reject(new DOMException('Aborted', 'AbortError'));
              },
              { once: true },
            );
          });
        }
        return baseFetch(url, init);
      },
    });
    vi.spyOn(h.storageService, 'saveProject').mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        releaseSave = resolve;
      });
      throw new StorageError('INDEXEDDB_ERROR', 'Simulated IDB write failure');
    });

    for (let i = 0; i < 6; i++) {
      h.workspace.placeComponent('gate_xor', pt(2, 2 + i * 4));
    }
    h.workspace.renameProject('IdbOverlapCircuit');

    const savePromise = h.workspace.saveActiveProject();
    await h.workspace.openProjectManagerModal();
    h.workspace.setProjectManagerTab('samples');
    await vi.waitFor(() => expect(h.workspace.samplesManifestStatus).toBe('ready'));
    const entry = h.workspace.samplesList[0];
    expect(entry).toBeDefined();
    if (!entry) return;

    await h.workspace.requestLoadSample(entry);
    const loadPromise = h.workspace.resolvePendingUnsavedAction('discard');
    await vi.waitFor(() => expect(h.workspace.loadingSampleId).toBe(entry.id));

    releaseSave?.();
    expect(await savePromise).toBe(false);
    expect(h.workspace.activeModal).toBe('project-manager');
    expect(h.workspace.modalError).toContain('Simulated IDB write failure');

    // Opening Package IC modal (or closing modal) cancels the in-flight sample fetch cleanly
    h.workspace.setProjectManagerTab('saved');
    expect(h.workspace.loadingSampleId).toBeNull();
    expect(abortedUrls).toContain('/samples/8-bit-adder-with-gates.json');

    releaseSampleFetch?.();
    await loadPromise;
    expect(h.workspace.activeProject.title).toBe('IdbOverlapCircuit');

    // Re-trigger IndexedDB save error, then verify requestNewBlankProject clears modalError cleanly
    const failedSave = h.workspace.saveActiveProject();
    await vi.waitFor(() => expect(releaseSave).toBeDefined());
    releaseSave?.();
    expect(await failedSave).toBe(false);
    expect(h.workspace.modalError).toContain('Simulated IDB write failure');

    await h.workspace.requestNewBlankProject();
    if (h.workspace.pendingUnsavedAction !== null) {
      await h.workspace.resolvePendingUnsavedAction('discard');
    }
    expect(h.workspace.modalError).toBeNull();
    expect(h.workspace.activeModal).toBe('none');
  });

  it('T5-P7-05: exotic manifest/URL payloads and post-abort response.text() non-abort errors are handled safely', async () => {
    const exoticBadPaths = [
      '/samples/bad\u00a0space.json',
      '/samples/bad\u2028line.json',
      '/samples/sub/nested.json',
      '/samples/a..b.json',
      '/samples/a.json/',
      'samples/.json',
    ];
    for (const bad of exoticBadPaths) {
      expect(() =>
        parseSampleManifest(
          JSON.stringify({
            schemaVersion: 1,
            samples: [{ id: 'exotic-id', title: 'T', description: 'D', path: bad }],
          }),
        ),
      ).toThrow(StorageError);
    }

    const badDocPaths: readonly unknown[] = [null, 'docs/a.md/', 'docs/a\u00a0b.md', 42];
    for (const badDoc of badDocPaths) {
      expect(() =>
        parseSampleManifest(
          JSON.stringify({
            schemaVersion: 1,
            samples: [
              {
                id: 'doc-id',
                title: 'T',
                description: 'D',
                path: '/samples/doc-id.json',
                docPath: badDoc,
              },
            ],
          }),
        ),
      ).toThrow(StorageError);
    }

    expect(() => parseSampleManifest('')).toThrow(StorageError);
    expect(() => parseSampleManifest('   ')).toThrow(StorageError);
    expect(resolvePublicAssetUrl('/samples/manifest.json', '   ')).toBe('/samples/manifest.json');
    expect(resolvePublicAssetUrl('samples/manifest.json', '.')).toBe('./samples/manifest.json');

    // __proto__ own-key in JSON.parse does not pollute parsed entry
    const protoJson =
      '{"schemaVersion":1,"samples":[{"id":"safe-id","title":"Safe","description":"Desc","path":"/samples/safe-id.json","__proto__":{"polluted":true}}]}';
    const parsedProto = parseSampleManifest(protoJson);
    expect(parsedProto.samples).toHaveLength(1);
    expect(({} as { readonly polluted?: unknown }).polluted).toBeUndefined();

    // Non-AbortError from response.text() AFTER AbortSignal aborted still surfaces as AbortError
    const controller = new AbortController();
    const svc = createSampleCatalogService({
      fetchFn: async () =>
        ({
          ok: true,
          status: 200,
          text: async () => {
            controller.abort();
            throw new TypeError('Stream closed abruptly');
          },
        }) as unknown as Response,
    });
    const caught = await svc.fetchManifest({ signal: controller.signal }).catch((e: unknown) => e);
    expect(caught).not.toBeInstanceOf(StorageError);
    expect((caught as { readonly name?: unknown }).name).toBe('AbortError');
  });

  it('T5-P7-06: direct unsafe sample.path in requestLoadSample rejects before calling fetchFn and keeps project intact', async () => {
    const fetchSpy = vi.fn<SampleFetchFn>(createSampleFetchFn());
    const h = await makeHarness({ fetchFn: fetchSpy });
    const origId = h.workspace.activeProject.id;
    await h.workspace.openProjectManagerModal();

    const unsafeEntries: readonly SampleCatalogEntry[] = [
      { id: 'evil-https', title: 'Evil', description: 'Bad', path: 'https://evil.example/x.json' },
      { id: 'evil-trav', title: 'Evil', description: 'Bad', path: '../secret.json' },
      { id: 'evil-pct', title: 'Evil', description: 'Bad', path: '/samples/%2e%2e/secret.json' },
      { id: 'evil-q', title: 'Evil', description: 'Bad', path: '/samples/x.json?leak=1' },
    ];

    for (const entry of unsafeEntries) {
      await h.workspace.requestLoadSample(entry);
      expect(h.workspace.modalError).toBeTruthy();
      expect(h.workspace.loadingSampleId).toBeNull();
      expect(h.workspace.activeProject.id).toBe(origId);
      expect(h.workspace.activeModal).toBe('project-manager');
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('T5-P7-07: empty manifest retry cancel re-fetches on reopen, and dispose() mid-fetch/mid-save emits zero post-dispose notifications', async () => {
    // 1) Empty manifest -> retryLoadSamplesManifest -> closeModal mid-flight -> reopen re-fetches
    let manifestCalls = 0;
    let releaseRetry: (() => void) | undefined;
    const hEmpty = await makeHarness({
      fetchFn: async (url, init) => {
        if (url === '/samples/manifest.json') {
          manifestCalls += 1;
          if (manifestCalls === 1) {
            return new Response(JSON.stringify({ schemaVersion: 1, samples: [] }), { status: 200 });
          }
          if (manifestCalls === 2) {
            await new Promise<void>((resolve, reject) => {
              releaseRetry = resolve;
              init?.signal?.addEventListener(
                'abort',
                () => reject(new DOMException('Aborted', 'AbortError')),
                { once: true },
              );
            });
          }
          return new Response(SAMPLE_MANIFEST_RAW, { status: 200 });
        }
        return createSampleFetchFn()(url, init);
      },
    });
    await hEmpty.workspace.openProjectManagerModal();
    hEmpty.workspace.setProjectManagerTab('samples');
    await vi.waitFor(() => expect(hEmpty.workspace.samplesManifestStatus).toBe('ready'));
    expect(hEmpty.workspace.samplesList).toEqual([]);

    const retryPromise = hEmpty.workspace.retryLoadSamplesManifest();
    hEmpty.workspace.closeModal();
    releaseRetry?.();
    await retryPromise;
    expect(hEmpty.workspace.samplesManifestStatus).toBe('idle');

    await hEmpty.workspace.openProjectManagerModal();
    hEmpty.workspace.setProjectManagerTab('samples');
    await vi.waitFor(() => expect(hEmpty.workspace.samplesManifestStatus).toBe('ready'));
    expect(hEmpty.workspace.samplesList).toHaveLength(8);

    // 2) dispose() mid-save during resolvePendingUnsavedAction('save') emits zero post-dispose notifications
    let releaseSave: (() => void) | undefined;
    const hDisp = await makeHarness();
    const realSave = hDisp.storageService.saveProject.bind(hDisp.storageService);
    vi.spyOn(hDisp.storageService, 'saveProject').mockImplementation(async (proj) => {
      await new Promise<void>((resolve) => {
        releaseSave = resolve;
      });
      return realSave(proj);
    });
    hDisp.workspace.placeComponent('gate_and', pt(2, 2));
    await hDisp.workspace.openProjectManagerModal();
    hDisp.workspace.setProjectManagerTab('samples');
    await vi.waitFor(() => expect(hDisp.workspace.samplesManifestStatus).toBe('ready'));
    const entry = hDisp.workspace.samplesList[0];
    expect(entry).toBeDefined();
    if (!entry) return;
    await hDisp.workspace.requestLoadSample(entry);
    const pendingSave = hDisp.workspace.resolvePendingUnsavedAction('save');

    let postDisposeNotifications = 0;
    const unsub = hDisp.workspace.subscribe(() => {
      postDisposeNotifications += 1;
    });
    hDisp.workspace.dispose();
    postDisposeNotifications = 0;
    releaseSave?.();
    await pendingSave;
    hDisp.workspace.setProjectManagerTab('saved');
    await hDisp.workspace.retryLoadSamplesManifest();
    expect(postDisposeNotifications).toBe(0);
    unsub();
  });

  it('T5-P7-08: custom-IC sample bundles load and simulate cleanly; cyclic or missing-IC bundles fail safely into modalError', async () => {
    const icTypeId = normalizeCustomIcTypeId('Adversarial Inv');
    const icDef: SubcircuitDefinition = {
      id: asSubcircuitId('sub-adv-inv'),
      typeId: icTypeId,
      name: 'Adversarial Inv',
      inputs: [{ name: 'A', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 }],
      outputs: [{ name: 'Y', direction: 'output', x: asGridX(8), y: asGridY(0), bitWidth: 1 }],
      schematic: {
        components: [
          {
            id: asComponentId(1),
            typeId: 'port_input',
            x: asGridX(0),
            y: asGridY(0),
            rotation: 0,
            label: 'A',
            params: {},
          },
          {
            id: asComponentId(2),
            typeId: 'gate_not',
            x: asGridX(4),
            y: asGridY(0),
            rotation: 0,
            label: '',
            params: {},
          },
          {
            id: asComponentId(3),
            typeId: 'port_output',
            x: asGridX(8),
            y: asGridY(0),
            rotation: 0,
            label: 'Y',
            params: {},
          },
        ],
        wires: [
          {
            id: asWireId('w1'),
            x1: asGridX(2),
            y1: asGridY(1),
            x2: asGridX(4),
            y2: asGridY(1),
            bitWidth: 1,
          },
          {
            id: asWireId('w2'),
            x1: asGridX(6),
            y1: asGridY(1),
            x2: asGridX(8),
            y2: asGridY(1),
            bitWidth: 1,
          },
        ],
      },
      updatedAt: '2026-11-26T00:00:00Z',
    };

    const hostBase = createEmptyProject(
      'ic-sample-host',
      'Custom IC Sample',
      '2026-11-26T00:00:00Z',
    );
    const icHostProject = {
      ...hostBase,
      schematic: {
        components: [
          {
            id: asComponentId(10),
            typeId: 'io_switch' as const,
            x: asGridX(0),
            y: asGridY(0),
            rotation: 0 as const,
            label: 'SW',
            params: { defaultState: 0 as const },
          },
          {
            id: asComponentId(11),
            typeId: icTypeId,
            x: asGridX(4),
            y: asGridY(0),
            rotation: 0 as const,
            label: 'U1',
            params: {},
          },
          {
            id: asComponentId(12),
            typeId: 'io_led' as const,
            x: asGridX(10),
            y: asGridY(0),
            rotation: 0 as const,
            label: 'OUT',
            params: { color: 'green' as const },
          },
        ],
        wires: [
          {
            id: asWireId('hw1'),
            x1: asGridX(2),
            y1: asGridY(1),
            x2: asGridX(4),
            y2: asGridY(1),
            bitWidth: 1 as const,
          },
          {
            id: asWireId('hw2'),
            x1: asGridX(8),
            y1: asGridY(1),
            x2: asGridX(10),
            y2: asGridY(1),
            bitWidth: 1 as const,
          },
        ],
      },
      customIcs: [icDef],
    };
    const validIcBundle = exportProjectBundle(icHostProject, (t) =>
      t === icTypeId ? icDef : undefined,
    );
    const missingIcBundle = JSON.stringify({
      format: 'circuits-project-bundle',
      schemaVersion: 1,
      exportedAt: '2026-11-26T00:00:00Z',
      project: { ...icHostProject, customIcs: [] },
      customIcs: [],
    });

    const cycleATypeId = normalizeCustomIcTypeId('Cycle Alpha');
    const cycleBTypeId = normalizeCustomIcTypeId('Cycle Beta');
    const cycleADef: SubcircuitDefinition = {
      id: asSubcircuitId('sub-cycle-a'),
      typeId: cycleATypeId,
      name: 'Cycle Alpha',
      inputs: [{ name: 'A', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 }],
      outputs: [{ name: 'Y', direction: 'output', x: asGridX(10), y: asGridY(0), bitWidth: 1 }],
      schematic: {
        components: [
          {
            id: asComponentId(1),
            typeId: 'port_input',
            x: asGridX(0),
            y: asGridY(0),
            rotation: 0,
            label: 'A',
            params: {},
          },
          {
            id: asComponentId(2),
            typeId: cycleBTypeId,
            x: asGridX(4),
            y: asGridY(0),
            rotation: 0,
            label: 'B',
            params: {},
          },
          {
            id: asComponentId(3),
            typeId: 'port_output',
            x: asGridX(10),
            y: asGridY(0),
            rotation: 0,
            label: 'Y',
            params: {},
          },
        ],
        wires: [],
      },
      updatedAt: '2026-11-26T00:00:00Z',
    };
    const cycleBDef: SubcircuitDefinition = {
      id: asSubcircuitId('sub-cycle-b'),
      typeId: cycleBTypeId,
      name: 'Cycle Beta',
      inputs: [{ name: 'A', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 }],
      outputs: [{ name: 'Y', direction: 'output', x: asGridX(10), y: asGridY(0), bitWidth: 1 }],
      schematic: {
        components: [
          {
            id: asComponentId(1),
            typeId: 'port_input',
            x: asGridX(0),
            y: asGridY(0),
            rotation: 0,
            label: 'A',
            params: {},
          },
          {
            id: asComponentId(2),
            typeId: cycleATypeId,
            x: asGridX(4),
            y: asGridY(0),
            rotation: 0,
            label: 'A_ref',
            params: {},
          },
          {
            id: asComponentId(3),
            typeId: 'port_output',
            x: asGridX(10),
            y: asGridY(0),
            rotation: 0,
            label: 'Y',
            params: {},
          },
        ],
        wires: [],
      },
      updatedAt: '2026-11-26T00:00:00Z',
    };
    const cycleBundle = JSON.stringify({
      format: 'circuits-project-bundle',
      schemaVersion: 1,
      exportedAt: '2026-11-26T00:00:00Z',
      project: {
        ...hostBase,
        title: 'Cyclic IC Sample',
        schematic: {
          components: [
            {
              id: asComponentId(10),
              typeId: cycleATypeId,
              x: asGridX(4),
              y: asGridY(0),
              rotation: 0,
              label: 'U_CYC',
              params: {},
            },
          ],
          wires: [],
        },
        customIcs: [cycleADef, cycleBDef],
      },
      customIcs: [cycleADef, cycleBDef],
    });

    const icOkEntry: SampleCatalogEntry = {
      id: 'ic-ok',
      title: 'Custom IC Sample',
      description: 'Valid custom IC.',
      path: '/samples/ic-ok.json',
    };
    const icMissingEntry: SampleCatalogEntry = {
      id: 'ic-missing',
      title: 'Broken IC Sample',
      description: 'Missing IC.',
      path: '/samples/ic-missing.json',
    };
    const icCycleEntry: SampleCatalogEntry = {
      id: 'ic-cycle',
      title: 'Cyclic IC Sample',
      description: 'Subcircuit cycle.',
      path: '/samples/ic-cycle.json',
    };

    const h = await makeHarness({
      fetchFn: async (url) => {
        if (url === '/samples/manifest.json') {
          return new Response(
            JSON.stringify({
              schemaVersion: 1,
              samples: [icOkEntry, icMissingEntry, icCycleEntry],
            }),
            { status: 200 },
          );
        }
        if (url === '/samples/ic-ok.json') {
          return new Response(validIcBundle, { status: 200 });
        }
        if (url === '/samples/ic-missing.json') {
          return new Response(missingIcBundle, { status: 200 });
        }
        if (url === '/samples/ic-cycle.json') {
          return new Response(cycleBundle, { status: 200 });
        }
        return new Response('Not Found', { status: 404 });
      },
    });

    await h.workspace.openProjectManagerModal();
    h.workspace.setProjectManagerTab('samples');
    await vi.waitFor(() => expect(h.workspace.samplesManifestStatus).toBe('ready'));

    await h.workspace.requestLoadSample(icMissingEntry);
    expect(h.workspace.modalError).toBeTruthy();
    expect(h.workspace.activeProject.title).toBe('Untitled Circuit');

    h.workspace.clearModalError();
    await h.workspace.requestLoadSample(icCycleEntry);
    expect(h.workspace.modalError).toBeTruthy();
    expect(h.workspace.activeProject.title).toBe('Untitled Circuit');

    h.workspace.clearModalError();
    await h.workspace.requestLoadSample(icOkEntry);
    await h.workspace.waitForWorkerSync();
    await runWorkerTicksAndPoll(h, 2);
    expect(h.workspace.activeProject.customIcs).toHaveLength(1);
    expect(readLedLevel(h.workspace, asComponentId(12))).toBe(1);
  });

  it('T5-P7-09: pre-sync pokes issued before waitForWorkerSync() replay accurately on loaded samples', async () => {
    const h = await makeHarness();
    await h.workspace.openProjectManagerModal();
    h.workspace.setProjectManagerTab('samples');
    await vi.waitFor(() => expect(h.workspace.samplesManifestStatus).toBe('ready'));
    const adder = h.workspace.samplesList.find((s) => s.id === '8-bit-adder-with-gates');
    expect(adder).toBeDefined();
    if (!adder) return;

    await h.workspace.requestLoadSample(adder);
    const schematic = h.workspace.activeProject.schematic;
    const inA = findComponentByLabel(schematic, 'A', 'io_input_8');
    const inB = findComponentByLabel(schematic, 'B', 'io_input_8');
    const gateSum = findComponentByLabel(schematic, 'Gate Sum', 'io_scope_8');
    const icSum = findComponentByLabel(schematic, 'IC Sum', 'io_scope_8');

    // Byte pokes BEFORE waitForWorkerSync() finishes
    h.workspace.pokeByteInput(inA.id, 11);
    h.workspace.pokeByteInput(inB.id, 22);
    await h.workspace.waitForWorkerSync();
    await runWorkerTicksAndPoll(h, 15);
    expect(readScopeByte(h.workspace, gateSum.id)).toBe(33);
    expect(readScopeByte(h.workspace, icSum.id)).toBe(33);

    // Pre-sync toggleSwitch on flip-flops-with-gates
    await h.workspace.openProjectManagerModal();
    h.workspace.setProjectManagerTab('samples');
    const ffSample = h.workspace.samplesList.find((s) => s.id === 'flip-flops-with-gates');
    expect(ffSample).toBeDefined();
    if (!ffSample) return;

    await h.workspace.requestLoadSample(ffSample);
    const ffSchematic = h.workspace.activeProject.schematic;
    const dSw = findComponentInBox(ffSchematic, 'D Flip-Flop', 'D', 'io_switch');
    const clockBtn = findComponentByLabel(ffSchematic, 'Clock', 'io_button');
    const dQ = findComponentInBox(ffSchematic, 'D Flip-Flop', 'Q', 'io_led');

    h.workspace.toggleSwitch(dSw.id);
    await h.workspace.waitForWorkerSync();
    await runWorkerTicksAndPoll(h, 7);
    h.workspace.pressButton(clockBtn.id);
    await runWorkerTicksAndPoll(h, 5);
    h.workspace.releaseButton(clockBtn.id);
    await runWorkerTicksAndPoll(h, 7);
    expect(readLedLevel(h.workspace, dQ.id)).toBe(1);

    // Pre-sync pressButton on 8-bit-counter-with-gates
    await h.workspace.openProjectManagerModal();
    h.workspace.setProjectManagerTab('samples');
    const counterSample = h.workspace.samplesList.find((s) => s.id === '8-bit-counter-with-gates');
    expect(counterSample).toBeDefined();
    if (!counterSample) return;

    await h.workspace.requestLoadSample(counterSample);
    const counterClockBtn = findComponentByLabel(
      h.workspace.activeProject.schematic,
      'Clock',
      'io_button',
    );
    h.workspace.pressButton(counterClockBtn.id);
    await h.workspace.waitForWorkerSync();
    await runWorkerTicksAndPoll(h, 1);
    expect(h.workspace.isButtonHeld(counterClockBtn.id)).toBe(true);
    expect(h.workspace.getComponentPinStates(counterClockBtn.id).out).toBe(1);
    h.workspace.releaseButton(counterClockBtn.id);
    await runWorkerTicksAndPoll(h, 1);
    expect(h.workspace.isButtonHeld(counterClockBtn.id)).toBe(false);
    expect(h.workspace.getComponentPinStates(counterClockBtn.id).out).toBe(0);
  });

  it('T5-P7-10: Sample 1 64-pair pseudo-random + critical carry stress and live running annotation edit/undo', async () => {
    const h = await makeHarness();
    await loadSampleSlug(h, '8-bit-adder-with-gates');
    const schematic = h.workspace.activeProject.schematic;
    const inA = findComponentByLabel(schematic, 'A', 'io_input_8');
    const inB = findComponentByLabel(schematic, 'B', 'io_input_8');
    const gateSum = findComponentByLabel(schematic, 'Gate Sum', 'io_scope_8');
    const icSum = findComponentByLabel(schematic, 'IC Sum', 'io_scope_8');
    const overflowLed = findComponentByLabel(schematic, 'Overflow', 'io_led');
    const carryLed = findComponentByLabel(schematic, 'Carry Out', 'io_led');

    const pairs: Array<readonly [number, number]> = [
      [0x55, 0xaa],
      [0x55, 0xab],
      [0x7f, 0x01],
      [0x80, 0x80],
      [0xff, 0x01],
      [0xff, 0xff],
    ];
    for (let i = 0; i < 64; i++) {
      pairs.push([(i * 37 + 13) & 0xff, (i * 73 + 91) & 0xff]);
    }

    for (const [a, b] of pairs) {
      h.workspace.pokeByteInput(inA.id, a);
      h.workspace.pokeByteInput(inB.id, b);
      await runWorkerTicksAndPoll(h, 15);
      const expectedSum = (a + b) & 0xff;
      const expectedCarry = a + b > 255 ? 1 : 0;
      expect(readScopeByte(h.workspace, gateSum.id)).toBe(expectedSum);
      expect(readScopeByte(h.workspace, icSum.id)).toBe(expectedSum);
      expect(readLedLevel(h.workspace, overflowLed.id)).toBe(expectedCarry);
      expect(readLedLevel(h.workspace, carryLed.id)).toBe(expectedCarry);
    }

    // Live annotation resize while running preserves parity
    await h.workspace.setRunState(true);
    const box = findComponentByLabel(schematic, 'Shared 8-Bit Inputs', 'anno_box');
    h.workspace.updateComponentProps(box.id, { params: { width: 14, lineStyle: 'solid' } });
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();
    expect(readScopeByte(h.workspace, gateSum.id)).toBe(readScopeByte(h.workspace, icSum.id));
    expect(h.workspace.undo()).toBe(true);
    await h.workspace.waitForWorkerSync();
    expect(readScopeByte(h.workspace, gateSum.id)).toBe(readScopeByte(h.workspace, icSum.id));
  });

  it('T5-P7-11: Sample 2 live annotation edit + undo/redo at count=5 preserves Gate Counter and IC Counter (REQ-SIM-011)', async () => {
    const h = await makeHarness();
    await loadSampleSlug(h, '8-bit-counter-with-gates');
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

    h.workspace.placeComponent('anno_label', pt(4, 4), { label: 'Count=5 Note' });
    await h.workspace.waitForWorkerSync();
    await runWorkerTicksAndPoll(h, 5);
    expect(readScopeByte(h.workspace, gateCounter.id)).toBe(5);
    expect(readScopeByte(h.workspace, icCounter.id)).toBe(5);

    expect(h.workspace.undo()).toBe(true);
    await h.workspace.waitForWorkerSync();
    await runWorkerTicksAndPoll(h, 5);
    expect(readScopeByte(h.workspace, gateCounter.id)).toBe(5);
    expect(readScopeByte(h.workspace, icCounter.id)).toBe(5);

    expect(h.workspace.redo()).toBe(true);
    await h.workspace.waitForWorkerSync();
    await runWorkerTicksAndPoll(h, 5);
    expect(readScopeByte(h.workspace, gateCounter.id)).toBe(5);
    expect(readScopeByte(h.workspace, icCounter.id)).toBe(5);
  });

  it('T5-P7-12: Sample 3 Q/Q_bar complement invariant under simultaneous FF transitions and Sample 4 rapid 1-tick input convergence', async () => {
    const h3 = await makeHarness();
    await loadSampleSlug(h3, 'flip-flops-with-gates');
    const s3 = h3.workspace.activeProject.schematic;
    const clockBtn = findComponentByLabel(s3, 'Clock', 'io_button');
    const switches = [
      findComponentInBox(s3, 'RS Flip-Flop', 'S', 'io_switch'),
      findComponentInBox(s3, 'RS Flip-Flop', 'R', 'io_switch'),
      findComponentInBox(s3, 'JK Flip-Flop', 'J', 'io_switch'),
      findComponentInBox(s3, 'JK Flip-Flop', 'K', 'io_switch'),
      findComponentInBox(s3, 'D Flip-Flop', 'D', 'io_switch'),
      findComponentInBox(s3, 'T Flip-Flop', 'T', 'io_switch'),
    ];
    await runWorkerTicksAndPoll(h3, 2);

    for (let step = 0; step < 8; step++) {
      for (const [b, sw] of switches.entries()) {
        if (((step >> b) & 1) === 1) {
          h3.workspace.toggleSwitch(sw.id);
        }
      }
      await runWorkerTicksAndPoll(h3, 7);
      h3.workspace.pressButton(clockBtn.id);
      await runWorkerTicksAndPoll(h3, 5);
      h3.workspace.releaseButton(clockBtn.id);
      await runWorkerTicksAndPoll(h3, 7);
      for (const box of ['RS Flip-Flop', 'JK Flip-Flop', 'D Flip-Flop', 'T Flip-Flop']) {
        const q = readLedLevel(h3.workspace, findComponentInBox(s3, box, 'Q', 'io_led').id);
        const qb = readLedLevel(h3.workspace, findComponentInBox(s3, box, 'Q_bar', 'io_led').id);
        expect(q ^ qb).toBe(1);
      }
    }

    // Sample 4 rapid 1-tick input sequence without intermediate settling converges cleanly in 6 ticks
    const h4 = await makeHarness();
    await loadSampleSlug(h4, '7-segment-encoder');
    const s4 = h4.workspace.activeProject.schematic;
    const input8 = findComponentByLabel(s4, 'Input', 'io_input_8');
    const digit7Seg = findComponentByLabel(s4, 'Digit', 'io_7seg');
    const gt9Led = findComponentByLabel(s4, '> 9', 'io_led');

    for (const val of [0, 10, 1, 15, 8, 16, 9]) {
      h4.workspace.pokeByteInput(input8.id, val);
      await runWorkerTicksAndPoll(h4, 1);
    }
    await runWorkerTicksAndPoll(h4, 5);
    expect(readSevenSegPins(h4.workspace, digit7Seg.id)).toEqual(SEVEN_SEG_DIGIT_TRUTH_TABLE[9]);
    expect(readLedLevel(h4.workspace, gt9Led.id)).toBe(0);
  });

  it('T5-P7-13: all 8 sample circuits have 0 compiler diagnostics and 0 mid-wire unconnected pin pass-throughs', async () => {
    const h = await makeHarness();
    for (const slug of SAMPLE_SLUGS) {
      await loadSampleSlug(h, slug);
      expect(h.workspace.compileDiagnostics).toEqual([]);
      const schematic = h.workspace.activeProject.schematic;
      const compiled = compileSchematic(schematic, {
        netlistGeneration: 1,
        customIcs: createCustomIcRegistry(h.workspace.activeProject.customIcs),
      });
      expect(compiled.ok).toBe(true);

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
      for (const wire of schematic.wires) {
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
        } else if (wire.x1 === wire.x2) {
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
        } else {
          const minX = Math.min(wire.x1, wire.x2);
          const maxX = Math.max(wire.x1, wire.x2);
          const minY = Math.min(wire.y1, wire.y2);
          const maxY = Math.max(wire.y1, wire.y2);
          for (let x = minX; x <= maxX; x++) {
            for (let y = minY; y <= maxY; y++) {
              const isEndpoint =
                (x === wire.x1 && y === wire.y1) || (x === wire.x2 && y === wire.y2);
              if (!isEndpoint && pinsByY.get(y)?.some((pin) => pin.coord === x)) {
                crossings.push(`${wire.id}@(${x},${y})`);
              }
            }
          }
        }
      }
      expect(crossings).toEqual([]);
    }
  });

  it('T5-P7-14: computeFitCamera actuator hit-testing, hollow anno_box marquee, and multi-sample PixiSchematicRenderer cycling', async () => {
    const h = await makeHarness();
    const { renderer, stage } = await createSampleRenderer(h.workspace);
    activeRenderers.push(renderer);
    subscribeSampleRenderer(h.workspace, renderer);
    h.workspace.registerFitHandler(() => renderer.fitToView());

    for (const slug of SAMPLE_SLUGS) {
      await loadSampleSlug(h, slug);
      const schematic = h.workspace.activeProject.schematic;

      const actuatorMismatches: string[] = [];
      for (const vp of [
        { width: 1000, height: 700 },
        { width: 600, height: 400 },
      ]) {
        const cam = computeFitCamera(schematic, vp);
        const testZoom = slug === 'dot-matrix-switch-scanner' ? Math.max(0.5, cam.zoom) : cam.zoom;
        for (const comp of schematic.components) {
          for (const zone of getInnerActuatorZones(comp)) {
            const cx = (zone.zone.bounds.minX + zone.zone.bounds.maxX) / 2;
            const cy = (zone.zone.bounds.minY + zone.zone.bounds.maxY) / 2;
            const hit = hitTestCanvasPoint(cx, cy, schematic, testZoom);
            if (hit?.kind !== 'inner-actuator') {
              actuatorMismatches.push(
                `${slug}@${vp.width}x${vp.height} comp#${comp.id} zone=${zone.id} kind=${String(hit?.kind)}`,
              );
            } else if (hit.component.id !== comp.id || hit.actuatorId !== zone.id) {
              actuatorMismatches.push(
                `${slug}@${vp.width}x${vp.height} comp#${comp.id} zone=${zone.id} got=${hit.component.id}:${String(hit.actuatorId)}`,
              );
            }
          }
        }
        if (slug === 'dot-matrix-switch-scanner') {
          const switches = schematic.components.filter((c) => c.typeId === 'io_switch');
          const firstSwitch = switches[0];
          const topmostSwitch = switches[switches.length - 1];
          const dotMatrix = schematic.components.find((c) => c.typeId === 'io_dot_matrix_16');
          const pinnedComponents = schematic.components.filter((c) => c.params.pinned === true);
          expect(switches.every((sw) => sw.params.pinned !== true)).toBe(true);
          expect(dotMatrix?.params.pinned).toBe(true);
          expect(pinnedComponents.map((c) => c.id)).toEqual(
            dotMatrix !== undefined ? [dotMatrix.id] : [],
          );
          for (const sampleSwitch of [firstSwitch, topmostSwitch]) {
            if (sampleSwitch === undefined) continue;
            const zone = getInnerActuatorZones(sampleSwitch)[0];
            if (zone !== undefined) {
              const tcx = (zone.zone.bounds.minX + zone.zone.bounds.maxX) / 2;
              const tcy = (zone.zone.bounds.minY + zone.zone.bounds.maxY) / 2;
              const fitSwitchHit = hitTestCanvasPoint(tcx, tcy, schematic, cam.zoom);
              expect(fitSwitchHit?.kind).toBe('inner-actuator');
              if (fitSwitchHit?.kind === 'inner-actuator') {
                expect(fitSwitchHit.component.id).toBe(sampleSwitch.id);
              }
            }
          }
          if (dotMatrix !== undefined) {
            const dmx = dotMatrix.x * 24 + 187;
            const dmy = dotMatrix.y * 24 + 153;
            const worldMatrixHit = hitTestCanvasPoint(dmx, dmy, schematic, testZoom);
            expect(worldMatrixHit?.kind).toBe('component');
            if (worldMatrixHit?.kind === 'component') {
              expect(worldMatrixHit.component.id).toBe(dotMatrix.id);
            }
          }
        }
      }
      expect(actuatorMismatches).toEqual([]);

      const firstBox = schematic.components.find((c) => c.typeId === 'anno_box');
      expect(firstBox).toBeDefined();
      if (firstBox) {
        const boxW = firstBox.params.width ?? 8;
        const boxH = firstBox.params.height ?? 6;
        const innerMarquee = marqueeSelect(
          {
            minX: (firstBox.x + 2) * UNIT_PX,
            minY: (firstBox.y + 2) * UNIT_PX,
            maxX: (firstBox.x + Math.max(3, boxW - 2)) * UNIT_PX,
            maxY: (firstBox.y + Math.max(3, boxH - 2)) * UNIT_PX,
          },
          schematic,
        );
        expect(innerMarquee.componentIds).not.toContain(firstBox.id);
      }
    }

    // Cycle back to Sample 1 and verify zero stale layer children or labels from Sample 4
    await loadSampleSlug(h, '8-bit-adder-with-gates');
    const layers = getWorldLayers(stage);
    expect(layers.annotationBackLayer?.children).toHaveLength(3);
    expect(layers.wireLayer?.children).toHaveLength(334);
    const texts = collectDisplayTexts(stage);
    expect(texts).not.toContain('Out-of-Range (> 9) Detector');
    expect(texts).toContain('Shared 8-Bit Inputs');
    expect(SAMPLE_BUNDLE_RAW_BY_SLUG['8-bit-adder-with-gates']).toBeTruthy();
  });
});
