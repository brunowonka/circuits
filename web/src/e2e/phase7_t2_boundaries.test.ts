import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type GridX,
  type GridY,
  asGridX,
  asGridY,
  asNodeId,
  normalizeCustomIcTypeId,
} from '../core';
import {
  QuotaExceededStorageError,
  StorageError,
  createSampleCatalogService,
  parseSampleManifest,
  resolvePublicAssetUrl,
} from '../storage';
import {
  type E2EWorkspaceHarness,
  createE2EWorkspaceHarness,
  readSabNodeLogicLevel,
  runWorkerTicksAndPoll,
} from './harness';
import {
  SAMPLE_MANIFEST_RAW,
  SEVEN_SEG_BLANK_VECTOR,
  SEVEN_SEG_DIGIT_TRUTH_TABLE,
  createSampleFetchFn,
  findComponentByLabel,
  findComponentInBox,
  readLedLevel,
  readScopeByte,
  readSevenSegPins,
} from './sampleFixtures';

const activeHarnesses: E2EWorkspaceHarness[] = [];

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

function expectInvalidManifestError(fn: () => unknown): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(StorageError);
  expect((caught as StorageError).code).toBe('INVALID_SAMPLE_MANIFEST');
}

afterEach(() => {
  while (activeHarnesses.length > 0) {
    activeHarnesses.pop()?.dispose();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Phase 7 Tier 2: Sample Project Picker & Curated Samples Boundary & Negative Cases (35 Tests)', () => {
  // =========================================================================
  // F1: Sample Manifest Parsing, URL Security & Catalog Service (5 tests)
  // =========================================================================
  describe('F1: Sample Manifest Parsing, URL Security & Catalog Service Boundaries', () => {
    it('T2-P7-F1-01: rejects malformed JSON, wrong schemaVersion, non-object roots, and non-array samples', () => {
      const invalidPayloads = [
        '{bad json',
        '[]',
        'null',
        '"string"',
        JSON.stringify({ schemaVersion: 0, samples: [] }),
        JSON.stringify({ schemaVersion: 2, samples: [] }),
        JSON.stringify({ schemaVersion: '1', samples: [] }),
        JSON.stringify({ schemaVersion: 1, samples: {} }),
        JSON.stringify({ schemaVersion: 1, samples: ['not-an-object'] }),
      ];

      for (const payload of invalidPayloads) {
        expectInvalidManifestError(() => parseSampleManifest(payload));
      }
    });

    it('T2-P7-F1-02: rejects duplicate IDs, non-kebab IDs, and empty/whitespace titles or descriptions', () => {
      const duplicateId = JSON.stringify({
        schemaVersion: 1,
        samples: [
          {
            id: 'dup-sample',
            title: 'One',
            description: 'First',
            path: '/samples/dup-sample.json',
          },
          {
            id: 'dup-sample',
            title: 'Two',
            description: 'Second',
            path: '/samples/dup-sample.json',
          },
        ],
      });
      expectInvalidManifestError(() => parseSampleManifest(duplicateId));

      for (const badId of [
        '',
        'Adder_1',
        '8-Bit',
        '-leading',
        'trailing-',
        'double--dash',
        ' space ',
      ]) {
        expectInvalidManifestError(() =>
          parseSampleManifest(
            JSON.stringify({
              schemaVersion: 1,
              samples: [
                {
                  id: badId,
                  title: 'Title',
                  description: 'Desc',
                  path: '/samples/valid.json',
                },
              ],
            }),
          ),
        );
      }

      expectInvalidManifestError(() =>
        parseSampleManifest(
          JSON.stringify({
            schemaVersion: 1,
            samples: [
              {
                id: 'empty-title',
                title: '   ',
                description: 'Desc',
                path: '/samples/empty-title.json',
              },
            ],
          }),
        ),
      );

      expectInvalidManifestError(() =>
        parseSampleManifest(
          JSON.stringify({
            schemaVersion: 1,
            samples: [
              {
                id: 'empty-desc',
                title: 'Valid',
                description: '\t\n',
                path: '/samples/empty-desc.json',
              },
            ],
          }),
        ),
      );
    });

    it('T2-P7-F1-03: rejects traversal, URL schemes, query/hash, double-encoding, backslashes, and control chars', () => {
      const dangerousCandidates = [
        '',
        '/',
        'http://evil.example/samples/x.json',
        'https://evil.example/samples/x.json',
        '//evil.example/samples/x.json',
        'javascript:alert(1)',
        '../secret.json',
        '/samples/../secret.json',
        '/samples/./x.json',
        '/samples/%2e%2e/secret.json',
        '/samples/%252e%252e/secret.json',
        '/samples/x.json?token=1',
        '/samples/x.json#frag',
        '\\samples\\x.json',
        '/samples/bad path.json',
        '/samples/bad\u0000.json',
      ];

      for (const badPath of dangerousCandidates) {
        expectInvalidManifestError(() => resolvePublicAssetUrl(badPath, '/'));
        expectInvalidManifestError(() =>
          parseSampleManifest(
            JSON.stringify({
              schemaVersion: 1,
              samples: [
                {
                  id: 'sec-test',
                  title: 'Security Test',
                  description: 'Bad path',
                  path: badPath,
                },
              ],
            }),
          ),
        );
      }

      // docPath must also be strictly relative (no leading slash) and safe
      for (const badDoc of [
        '/docs/a.md',
        '../secret.md',
        'https://x.test/doc.md',
        'docs/a.md?x=1',
      ]) {
        expectInvalidManifestError(() =>
          parseSampleManifest(
            JSON.stringify({
              schemaVersion: 1,
              samples: [
                {
                  id: 'sec-doc',
                  title: 'Security Doc',
                  description: 'Bad docPath',
                  path: '/samples/sec-doc.json',
                  docPath: badDoc,
                },
              ],
            }),
          ),
        );
      }
    });

    it('T2-P7-F1-04: empty samples array parses cleanly; HTTP 404/500, network errors, body read errors & missing fetch throw SAMPLE_FETCH_FAILED', async () => {
      const empty = parseSampleManifest(JSON.stringify({ schemaVersion: 1, samples: [] }));
      expect(empty.samples).toEqual([]);

      const notFoundSvc = createSampleCatalogService({
        fetchFn: createSampleFetchFn({ manifestStatus: 404 }),
      });
      await expect(notFoundSvc.fetchManifest()).rejects.toMatchObject({
        name: 'StorageError',
        code: 'SAMPLE_FETCH_FAILED',
      });

      const serverErrSvc = createSampleCatalogService({
        fetchFn: createSampleFetchFn({
          sampleStatusOverrides: { '8-bit-adder-with-gates': 500 },
        }),
      });
      await expect(
        serverErrSvc.fetchSampleProject('/samples/8-bit-adder-with-gates.json'),
      ).rejects.toMatchObject({
        code: 'SAMPLE_FETCH_FAILED',
      });

      const netErrSvc = createSampleCatalogService({
        fetchFn: createSampleFetchFn({ manifestError: new TypeError('Failed to fetch') }),
      });
      await expect(netErrSvc.fetchManifest()).rejects.toMatchObject({
        code: 'SAMPLE_FETCH_FAILED',
      });

      const textErrSvc = createSampleCatalogService({
        fetchFn: async () =>
          ({
            ok: true,
            status: 200,
            text: async () => {
              throw new Error('stream aborted');
            },
          }) as unknown as Response,
      });
      await expect(textErrSvc.fetchManifest()).rejects.toMatchObject({
        code: 'SAMPLE_FETCH_FAILED',
      });

      const origFetch = globalThis.fetch;
      vi.stubGlobal('fetch', undefined);
      try {
        const missingFetchSvc = createSampleCatalogService();
        await expect(missingFetchSvc.fetchManifest()).rejects.toMatchObject({
          code: 'SAMPLE_FETCH_FAILED',
        });
      } finally {
        vi.stubGlobal('fetch', origFetch);
      }
    });

    it('T2-P7-F1-05: pre-aborted and mid-flight AbortSignal rejects with AbortError, not StorageError', async () => {
      const service = createSampleCatalogService({
        fetchFn: createSampleFetchFn({ manifestDelayMs: 50, sampleDelayMs: 50 }),
      });

      const preAborted = new AbortController();
      preAborted.abort();
      let preErr: unknown;
      try {
        await service.fetchManifest({ signal: preAborted.signal });
      } catch (err) {
        preErr = err;
      }
      expect((preErr as Error).name).toBe('AbortError');
      expect(preErr).not.toBeInstanceOf(StorageError);

      const midController = new AbortController();
      const pending = service.fetchSampleBundleText('/samples/8-bit-adder-with-gates.json', {
        signal: midController.signal,
      });
      midController.abort();
      let midErr: unknown;
      try {
        await pending;
      } catch (err) {
        midErr = err;
      }
      expect((midErr as Error).name).toBe('AbortError');
      expect(midErr).not.toBeInstanceOf(StorageError);
    });
  });

  // =========================================================================
  // F2: Project Manager Modal "Sample Projects" Tab Boundaries (5 tests)
  // =========================================================================
  describe('F2: Project Manager Modal Tab, Cancel, Abort & Error Boundaries', () => {
    it('T2-P7-F2-01: corrupt sample bundle when clean or dirty+discarded sets modalError and preserves prior project', async () => {
      const h = await makeHarness({
        fetchFn: createSampleFetchFn({
          sampleTextOverrides: {
            '8-bit-adder-with-gates': JSON.stringify({ format: 'wrong', schemaVersion: 99 }),
          },
        }),
      });
      const kept = h.workspace.placeComponent('gate_and', pt(2, 2), { label: 'Kept' });
      expect(kept).not.toBeNull();
      const priorId = h.workspace.activeProject.id;

      await h.workspace.openProjectManagerModal();
      h.workspace.setProjectManagerTab('samples');
      await vi.waitFor(() => expect(h.workspace.samplesManifestStatus).toBe('ready'));
      const entry = h.workspace.samplesList[0];
      expect(entry).toBeDefined();
      if (!entry) return;

      await h.workspace.requestLoadSample(entry);
      expect(h.workspace.pendingUnsavedAction).not.toBeNull();
      await h.workspace.resolvePendingUnsavedAction('discard');

      expect(h.workspace.modalError).toBeTruthy();
      expect(h.workspace.activeModal).toBe('project-manager');
      expect(h.workspace.loadingSampleId).toBeNull();
      expect(h.workspace.activeProject.id).toBe(priorId);
      expect(h.workspace.activeProject.schematic.components).toHaveLength(1);
    });

    it('T2-P7-F2-02: concurrent double-click / overlapping requestLoadSample calls ignore second request while loading', async () => {
      const fetchedSlugs: string[] = [];
      let releaseFetch!: () => void;
      const gatePromise = new Promise<void>((resolve) => {
        releaseFetch = resolve;
      });

      const h = await makeHarness({
        fetchFn: createSampleFetchFn({
          customResponse: async (url) => {
            if (url === '/samples/manifest.json') {
              return new Response(SAMPLE_MANIFEST_RAW, { status: 200 });
            }
            fetchedSlugs.push(url);
            await gatePromise;
            return createSampleFetchFn()(url);
          },
        }),
      });

      await h.workspace.openProjectManagerModal();
      h.workspace.setProjectManagerTab('samples');
      await vi.waitFor(() => expect(h.workspace.samplesManifestStatus).toBe('ready'));

      const first = h.workspace.samplesList[0];
      const second = h.workspace.samplesList[1];
      expect(first).toBeDefined();
      expect(second).toBeDefined();
      if (!first || !second) return;

      const p1 = h.workspace.requestLoadSample(first);
      expect(h.workspace.loadingSampleId).toBe(first.id);
      const p2 = h.workspace.requestLoadSample(second);
      expect(h.workspace.loadingSampleId).toBe(first.id);

      releaseFetch();
      await Promise.all([p1, p2]);

      expect(fetchedSlugs).toEqual(['/samples/8-bit-adder-with-gates.json']);
      expect(h.workspace.activeProject.title).toBe(first.title);
    });

    it('T2-P7-F2-03: Escape dismisses pendingUnsavedAction first, then aborts in-flight sample fetch and closes modal cleanly', async () => {
      const abortedUrls: string[] = [];
      const h = await makeHarness({
        fetchFn: createSampleFetchFn({
          sampleDelayMs: 500,
          onAbort: (url) => abortedUrls.push(url),
        }),
      });
      h.workspace.placeComponent('gate_not', pt(1, 1));

      await h.workspace.openProjectManagerModal();
      h.workspace.setProjectManagerTab('samples');
      await vi.waitFor(() => expect(h.workspace.samplesManifestStatus).toBe('ready'));
      const entry = h.workspace.samplesList[0];
      expect(entry).toBeDefined();
      if (!entry) return;

      // First Escape dismisses pendingUnsavedAction without closing modal
      await h.workspace.requestLoadSample(entry);
      expect(h.workspace.pendingUnsavedAction).not.toBeNull();
      const esc1 = h.dispatchKeydown({ key: 'Escape' });
      expect(esc1.handled).toBe(true);
      expect(h.workspace.pendingUnsavedAction).toBeNull();
      expect(h.workspace.activeModal).toBe('project-manager');

      // Start clean sample fetch via discard, then press Escape mid-flight
      await h.workspace.requestLoadSample(entry);
      const pendingDiscard = h.workspace.resolvePendingUnsavedAction('discard');
      await vi.waitFor(() => expect(h.workspace.loadingSampleId).toBe(entry.id));

      const esc2 = h.dispatchKeydown({ key: 'Escape' });
      expect(esc2.handled).toBe(true);
      await pendingDiscard;

      expect(abortedUrls).toEqual(['/samples/8-bit-adder-with-gates.json']);
      expect(h.workspace.activeModal).toBe('none');
      expect(h.workspace.loadingSampleId).toBeNull();
      expect(h.workspace.modalError).toBeNull();
    });

    it('T2-P7-F2-04: switching tab mid-fetch aborts cleanly; quota failure on Save & Continue opens quota-exceeded without loading sample', async () => {
      const abortedUrls: string[] = [];
      const hAbort = await makeHarness({
        fetchFn: createSampleFetchFn({
          sampleDelayMs: 500,
          onAbort: (url) => abortedUrls.push(url),
        }),
      });
      await hAbort.workspace.openProjectManagerModal();
      hAbort.workspace.setProjectManagerTab('samples');
      await vi.waitFor(() => expect(hAbort.workspace.samplesManifestStatus).toBe('ready'));
      const entry = hAbort.workspace.samplesList[0];
      expect(entry).toBeDefined();
      if (!entry) return;

      const loadPromise = hAbort.workspace.requestLoadSample(entry);
      await vi.waitFor(() => expect(hAbort.workspace.loadingSampleId).toBe(entry.id));
      hAbort.workspace.setProjectManagerTab('saved');
      await loadPromise;
      expect(abortedUrls).toEqual(['/samples/8-bit-adder-with-gates.json']);
      expect(hAbort.workspace.loadingSampleId).toBeNull();
      expect(hAbort.workspace.activeProject.title).toBe('Untitled Circuit');

      // Quota failure during Save & Continue
      const sampleRequests: string[] = [];
      const hQuota = await makeHarness({
        defaultBackend: 'localstorage',
        localStorageQuotaBytes: 300,
        fetchFn: createSampleFetchFn({
          onRequest: (url) => sampleRequests.push(url),
        }),
      });
      hQuota.workspace.placeComponent('gate_and', pt(2, 2));
      hQuota.workspace.renameProject('Too Large For 300B Quota');
      await hQuota.workspace.openProjectManagerModal();
      hQuota.workspace.setProjectManagerTab('samples');
      await vi.waitFor(() => expect(hQuota.workspace.samplesManifestStatus).toBe('ready'));
      const target = hQuota.workspace.samplesList[0];
      expect(target).toBeDefined();
      if (!target) return;

      await hQuota.workspace.requestLoadSample(target);
      await hQuota.workspace.resolvePendingUnsavedAction('save');
      expect(hQuota.workspace.activeModal).toBe('quota-exceeded');
      expect(hQuota.workspace.quotaError).toBeInstanceOf(QuotaExceededStorageError);
      expect(hQuota.workspace.activeProject.title).toBe('Too Large For 300B Quota');
      expect(sampleRequests).toEqual(['/samples/manifest.json']);
    });

    it('T2-P7-F2-05: empty manifest renders ready empty catalog and retryLoadSamplesManifest supersedes earlier slow request', async () => {
      const hEmpty = await makeHarness({
        fetchFn: createSampleFetchFn({
          manifestText: JSON.stringify({ schemaVersion: 1, samples: [] }),
        }),
      });
      await hEmpty.workspace.openProjectManagerModal();
      hEmpty.workspace.setProjectManagerTab('samples');
      await vi.waitFor(() => expect(hEmpty.workspace.samplesManifestStatus).toBe('ready'));
      expect(hEmpty.workspace.samplesList).toEqual([]);

      let callCount = 0;
      let releaseFirst!: () => void;
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      const hRace = await makeHarness({
        fetchFn: async () => {
          callCount += 1;
          if (callCount === 1) {
            await firstGate;
            return new Response(
              JSON.stringify({
                schemaVersion: 1,
                samples: [
                  {
                    id: 'stale-sample',
                    title: 'Stale',
                    description: 'Should be ignored',
                    path: '/samples/stale-sample.json',
                  },
                ],
              }),
              { status: 200 },
            );
          }
          return new Response(SAMPLE_MANIFEST_RAW, { status: 200 });
        },
      });

      await hRace.workspace.openProjectManagerModal();
      hRace.workspace.setProjectManagerTab('samples');
      expect(hRace.workspace.samplesManifestStatus).toBe('loading');

      await hRace.workspace.retryLoadSamplesManifest();
      expect(hRace.workspace.samplesManifestStatus).toBe('ready');
      expect(hRace.workspace.samplesList).toHaveLength(4);

      releaseFirst();
      await Promise.resolve();
      expect(hRace.workspace.samplesList).toHaveLength(4);
      expect(hRace.workspace.samplesList.some((s) => s.id === 'stale-sample')).toBe(false);
    });
  });

  // =========================================================================
  // F3: Clean In-Memory Sample Loading & Fit-to-View Boundaries (5 tests)
  // =========================================================================
  describe('F3: In-Memory Sample Isolation, Quota Immunity & Context Reset Boundaries', () => {
    it('T2-P7-F3-01: loading sample when localStorage is full at quota succeeds with zero storage writes', async () => {
      const h = await makeHarness({
        defaultBackend: 'localstorage',
        localStorageQuotaBytes: 600,
      });
      const fillerSize = Math.max(0, 600 - h.storage.usedBytes() - 'filler'.length - 10);
      h.storage.setItem('filler', 'x'.repeat(fillerSize));
      const keyCountBefore = h.storage.length;

      await loadSampleSlug(h, '8-bit-counter-with-gates');
      expect(h.workspace.activeProject.title).toBe('8-Bit Counter with Gates');
      expect(h.workspace.isDirty).toBe(false);
      expect(h.workspace.lastSavedAt).toBeNull();
      expect(h.storage.length).toBe(keyCountBefore);
    });

    it('T2-P7-F3-02: setPreferredBackend updates activeBackend while viewing unsaved loaded sample', async () => {
      const h = await makeHarness({ defaultBackend: 'indexeddb' });
      await loadSampleSlug(h, '7-segment-encoder');
      expect(h.workspace.lastSavedAt).toBeNull();
      expect(h.workspace.activeBackend).toBe('indexeddb');

      h.workspace.setPreferredBackend('localstorage');
      expect(h.workspace.activeBackend).toBe('localstorage');
      expect(await h.workspace.saveActiveProject()).toBe(true);
      const list = await h.storageService.listProjects();
      expect(list[0]?.backend).toBe('localstorage');
    });

    it('T2-P7-F3-03: undo/redo command history is cleared across sample load', async () => {
      const h = await makeHarness();
      h.workspace.placeComponent('gate_not', pt(1, 1));
      expect(h.workspace.canUndo).toBe(true);
      await h.workspace.saveActiveProject();

      await loadSampleSlug(h, '8-bit-adder-with-gates');
      expect(h.workspace.canUndo).toBe(false);
      expect(h.workspace.canRedo).toBe(false);
      expect(h.workspace.undo()).toBe(false);

      h.workspace.placeComponent('anno_label', pt(0, 0), { label: 'Added' });
      expect(h.workspace.canUndo).toBe(true);
      expect(h.workspace.undo()).toBe(true);
      expect(h.workspace.activeProject.schematic.components.some((c) => c.label === 'Added')).toBe(
        false,
      );
    });

    it('T2-P7-F3-04: loading a sample releases held buttons from prior project and isolates worker pokes', async () => {
      const h = await makeHarness();
      const btn = h.workspace.placeComponent('io_button', pt(0, 0));
      const led = h.workspace.placeComponent('io_led', pt(6, 0));
      expect(btn && led).toBeTruthy();
      if (!btn || !led) return;
      h.workspace.commitWireRoute([pt(2, 1), pt(6, 1)]);
      await h.workspace.saveActiveProject();

      h.workspace.pressButton(btn.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.heldButtons.has(btn.id)).toBe(true);

      await loadSampleSlug(h, '8-bit-counter-with-gates');
      expect(h.workspace.heldButtons.size).toBe(0);
      await runWorkerTicksAndPoll(h, 5);
      const gateCounter = findComponentByLabel(
        h.workspace.activeProject.schematic,
        'Gate Counter',
        'io_scope_8',
      );
      expect(readScopeByte(h.workspace, gateCounter.id)).toBe(0);
    });

    it('T2-P7-F3-05: loading a sample while inside custom IC peek clears peekIcStack and invokes fitToView', async () => {
      const h = await makeHarness();
      const portIn = h.workspace.placeComponent('port_input', pt(0, 0), { label: 'IN' });
      const portOut = h.workspace.placeComponent('port_output', pt(6, 0), { label: 'OUT' });
      expect(portIn && portOut).toBeTruthy();
      if (!portIn || !portOut) return;
      h.workspace.commitWireRoute([pt(2, 1), pt(6, 1)]);
      h.workspace.openPackageIcModal();
      h.workspace.setPackageIcName('MiniBuf');
      expect(h.workspace.confirmPackageIc()).toBe(true);
      h.workspace.enterIcPeek(normalizeCustomIcTypeId('MiniBuf'));
      expect(h.workspace.peekIcStack).toHaveLength(1);
      expect(h.workspace.activePeekIc).not.toBeNull();

      await h.workspace.saveActiveProject();
      let fitCount = 0;
      h.workspace.registerFitHandler(() => {
        fitCount += 1;
      });

      await loadSampleSlug(h, 'flip-flops-with-gates');
      expect(h.workspace.peekIcStack).toEqual([]);
      expect(h.workspace.activePeekIc).toBeNull();
      expect(fitCount).toBe(1);
    });
  });

  // =========================================================================
  // F4: Sample 1 — 8-bit-adder-with-gates Boundaries (5 tests)
  // =========================================================================
  describe('F4: Sample 1 — 8-bit-adder-with-gates Boundaries', () => {
    it('T2-P7-F4-01: zero + zero (0,0) and identity (255,0) / (0,255) boundaries', async () => {
      const h = await makeHarness();
      await loadSampleSlug(h, '8-bit-adder-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const inA = findComponentByLabel(schematic, 'A', 'io_input_8');
      const inB = findComponentByLabel(schematic, 'B', 'io_input_8');
      const gateSum = findComponentByLabel(schematic, 'Gate Sum', 'io_scope_8');
      const overflowLed = findComponentByLabel(schematic, 'Overflow', 'io_led');
      const icSum = findComponentByLabel(schematic, 'IC Sum', 'io_scope_8');
      const carryLed = findComponentByLabel(schematic, 'Carry Out', 'io_led');

      for (const [a, b, sum] of [
        [0, 0, 0],
        [255, 0, 255],
        [0, 255, 255],
      ] as const) {
        h.workspace.pokeByteInput(inA.id, a);
        h.workspace.pokeByteInput(inB.id, b);
        await runWorkerTicksAndPoll(h, 15);
        expect(readScopeByte(h.workspace, gateSum.id)).toBe(sum);
        expect(readScopeByte(h.workspace, icSum.id)).toBe(sum);
        expect(readLedLevel(h.workspace, overflowLed.id)).toBe(0);
        expect(readLedLevel(h.workspace, carryLed.id)).toBe(0);
      }
    });

    it('T2-P7-F4-02: exact ripple boundary at Tick+14 (S7=0, C8=0) vs Tick+15 (C8=1) on (255, 1)', async () => {
      const h = await makeHarness();
      await loadSampleSlug(h, '8-bit-adder-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const inA = findComponentByLabel(schematic, 'A', 'io_input_8');
      const inB = findComponentByLabel(schematic, 'B', 'io_input_8');
      const gateSum = findComponentByLabel(schematic, 'Gate Sum', 'io_scope_8');
      const overflowLed = findComponentByLabel(schematic, 'Overflow', 'io_led');

      h.workspace.pokeByteInput(inA.id, 0);
      h.workspace.pokeByteInput(inB.id, 0);
      await runWorkerTicksAndPoll(h, 15);

      h.workspace.pokeByteInput(inA.id, 255);
      h.workspace.pokeByteInput(inB.id, 1);
      await runWorkerTicksAndPoll(h, 14);
      expect(readScopeByte(h.workspace, gateSum.id)).toBe(0);
      expect(readLedLevel(h.workspace, overflowLed.id)).toBe(0);

      await runWorkerTicksAndPoll(h, 1);
      expect(readScopeByte(h.workspace, gateSum.id)).toBe(0);
      expect(readLedLevel(h.workspace, overflowLed.id)).toBe(1);
    });

    it('T2-P7-F4-03: lower-7-bit carry without overflow (127,1)->(128,0) vs MSB carry (128,128)->(0,1)', async () => {
      const h = await makeHarness();
      await loadSampleSlug(h, '8-bit-adder-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const inA = findComponentByLabel(schematic, 'A', 'io_input_8');
      const inB = findComponentByLabel(schematic, 'B', 'io_input_8');
      const gateSum = findComponentByLabel(schematic, 'Gate Sum', 'io_scope_8');
      const overflowLed = findComponentByLabel(schematic, 'Overflow', 'io_led');

      h.workspace.pokeByteInput(inA.id, 127);
      h.workspace.pokeByteInput(inB.id, 1);
      await runWorkerTicksAndPoll(h, 15);
      expect(readScopeByte(h.workspace, gateSum.id)).toBe(128);
      expect(readLedLevel(h.workspace, overflowLed.id)).toBe(0);

      h.workspace.pokeByteInput(inA.id, 128);
      h.workspace.pokeByteInput(inB.id, 128);
      await runWorkerTicksAndPoll(h, 15);
      expect(readScopeByte(h.workspace, gateSum.id)).toBe(0);
      expect(readLedLevel(h.workspace, overflowLed.id)).toBe(1);
    });

    it('T2-P7-F4-04: rapid back-to-back input changes mid-ripple converge cleanly after 15 ticks from final change', async () => {
      const h = await makeHarness();
      await loadSampleSlug(h, '8-bit-adder-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const inA = findComponentByLabel(schematic, 'A', 'io_input_8');
      const inB = findComponentByLabel(schematic, 'B', 'io_input_8');
      const gateSum = findComponentByLabel(schematic, 'Gate Sum', 'io_scope_8');
      const overflowLed = findComponentByLabel(schematic, 'Overflow', 'io_led');
      const icSum = findComponentByLabel(schematic, 'IC Sum', 'io_scope_8');

      h.workspace.pokeByteInput(inA.id, 255);
      h.workspace.pokeByteInput(inB.id, 255);
      await runWorkerTicksAndPoll(h, 3);
      h.workspace.pokeByteInput(inA.id, 42);
      await runWorkerTicksAndPoll(h, 2);
      h.workspace.pokeByteInput(inB.id, 100);
      await runWorkerTicksAndPoll(h, 15);

      expect(readScopeByte(h.workspace, gateSum.id)).toBe(142);
      expect(readScopeByte(h.workspace, icSum.id)).toBe(142);
      expect(readLedLevel(h.workspace, overflowLed.id)).toBe(0);
    });

    it('T2-P7-F4-05: raw SAB node reads match getComponentPinStates for Gate Sum and Overflow', async () => {
      const h = await makeHarness();
      await loadSampleSlug(h, '8-bit-adder-with-gates');
      await runWorkerTicksAndPoll(h, 15);

      const schematic = h.workspace.activeProject.schematic;
      const gateSum = findComponentByLabel(schematic, 'Gate Sum', 'io_scope_8');
      const overflowLed = findComponentByLabel(schematic, 'Overflow', 'io_led');
      const sumNodes = h.workspace.getComponentPinNodes(gateSum.id);
      const overflowNodes = h.workspace.getComponentPinNodes(overflowLed.id);
      expect(sumNodes && overflowNodes).toBeDefined();
      if (!sumNodes || !overflowNodes) return;

      let sabByte = 0;
      for (let bit = 0; bit < 8; bit++) {
        const nid = sumNodes[`in${bit}`];
        expect(nid).toBeDefined();
        if (nid !== undefined && readSabNodeLogicLevel(h, asNodeId(nid)) === 1) {
          sabByte |= 1 << bit;
        }
      }
      expect(sabByte).toBe(readScopeByte(h.workspace, gateSum.id));
      const ovNid = overflowNodes.in;
      expect(ovNid).toBeDefined();
      if (ovNid !== undefined) {
        expect(readSabNodeLogicLevel(h, asNodeId(ovNid))).toBe(
          readLedLevel(h.workspace, overflowLed.id),
        );
      }
    });
  });

  // =========================================================================
  // F5: Sample 2 — 8-bit-counter-with-gates Boundaries (5 tests)
  // =========================================================================
  describe('F5: Sample 2 — 8-bit-counter-with-gates Boundaries', () => {
    it('T2-P7-F5-01: full 256-cycle wrap-around (0 -> 255 -> 0) keeps Gate Counter and IC Counter in lockstep', async () => {
      const h = await makeHarness();
      await loadSampleSlug(h, '8-bit-counter-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const clockBtn = findComponentByLabel(schematic, 'Clock', 'io_button');
      const gateCounter = findComponentByLabel(schematic, 'Gate Counter', 'io_scope_8');
      const icCounter = findComponentByLabel(schematic, 'IC Counter', 'io_scope_8');

      await runWorkerTicksAndPoll(h, 5);

      for (let cycle = 1; cycle <= 255; cycle++) {
        h.workspace.pressButton(clockBtn.id);
        for (let t = 0; t < 4; t++) {
          await h.workspace.stepTick();
        }
        h.workspace.releaseButton(clockBtn.id);
        for (let t = 0; t < 10; t++) {
          await h.workspace.stepTick();
        }
      }
      h.workspace.pollTelemetryNow();
      expect(readScopeByte(h.workspace, gateCounter.id)).toBe(255);
      expect(readScopeByte(h.workspace, icCounter.id)).toBe(255);

      // 256th rising edge wraps 255 -> 0
      h.workspace.pressButton(clockBtn.id);
      await runWorkerTicksAndPoll(h, 4);
      expect(readScopeByte(h.workspace, gateCounter.id)).toBe(0);
      expect(readScopeByte(h.workspace, icCounter.id)).toBe(0);
    });

    it('T2-P7-F5-02: power-of-two carry boundaries (1->2, 3->4, 7->8, 15->16, 31->32, 63->64, 127->128)', async () => {
      const h = await makeHarness();
      await loadSampleSlug(h, '8-bit-counter-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const clockBtn = findComponentByLabel(schematic, 'Clock', 'io_button');
      const gateCounter = findComponentByLabel(schematic, 'Gate Counter', 'io_scope_8');
      const icCounter = findComponentByLabel(schematic, 'IC Counter', 'io_scope_8');

      const checkpoints = new Set([2, 4, 8, 16, 32, 64, 128]);
      await runWorkerTicksAndPoll(h, 5);

      for (let cycle = 1; cycle <= 128; cycle++) {
        h.workspace.pressButton(clockBtn.id);
        for (let t = 0; t < 4; t++) {
          await h.workspace.stepTick();
        }
        if (checkpoints.has(cycle)) {
          h.workspace.pollTelemetryNow();
          expect(readScopeByte(h.workspace, gateCounter.id)).toBe(cycle);
          expect(readScopeByte(h.workspace, icCounter.id)).toBe(cycle);
        }
        h.workspace.releaseButton(clockBtn.id);
        for (let t = 0; t < 10; t++) {
          await h.workspace.stepTick();
        }
      }
    });

    it('T2-P7-F5-03: exact unit-delay settling boundary at Tick+1, Tick+3, and Tick+4 across 3 -> 4 carry transition', async () => {
      const h = await makeHarness();
      await loadSampleSlug(h, '8-bit-counter-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const clockBtn = findComponentByLabel(schematic, 'Clock', 'io_button');
      const gateCounter = findComponentByLabel(schematic, 'Gate Counter', 'io_scope_8');
      const icCounter = findComponentByLabel(schematic, 'IC Counter', 'io_scope_8');

      await runWorkerTicksAndPoll(h, 5);
      for (let cycle = 1; cycle <= 3; cycle++) {
        h.workspace.pressButton(clockBtn.id);
        await runWorkerTicksAndPoll(h, 4);
        h.workspace.releaseButton(clockBtn.id);
        await runWorkerTicksAndPoll(h, 10);
      }
      expect(readScopeByte(h.workspace, gateCounter.id)).toBe(3);
      expect(readScopeByte(h.workspace, icCounter.id)).toBe(3);

      // 3 -> 4 (0b0011 -> 0b0100): IC settles at +1t; gate bit2 sets at +3t (reading 7); bits0..1 clear at +4t
      h.workspace.pressButton(clockBtn.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(readScopeByte(h.workspace, icCounter.id)).toBe(4);
      expect(readScopeByte(h.workspace, gateCounter.id)).toBe(3);

      await runWorkerTicksAndPoll(h, 2);
      expect(readScopeByte(h.workspace, gateCounter.id)).toBe(7);

      await runWorkerTicksAndPoll(h, 1);
      expect(readScopeByte(h.workspace, gateCounter.id)).toBe(4);
    });

    it('T2-P7-F5-04: long idle periods (100 ticks Low and 50 ticks High) produce zero spurious increments', async () => {
      const h = await makeHarness();
      await loadSampleSlug(h, '8-bit-counter-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const clockBtn = findComponentByLabel(schematic, 'Clock', 'io_button');
      const gateCounter = findComponentByLabel(schematic, 'Gate Counter', 'io_scope_8');
      const icCounter = findComponentByLabel(schematic, 'IC Counter', 'io_scope_8');

      await runWorkerTicksAndPoll(h, 100);
      expect(readScopeByte(h.workspace, gateCounter.id)).toBe(0);
      expect(readScopeByte(h.workspace, icCounter.id)).toBe(0);

      h.workspace.pressButton(clockBtn.id);
      await runWorkerTicksAndPoll(h, 50);
      expect(readScopeByte(h.workspace, gateCounter.id)).toBe(1);
      expect(readScopeByte(h.workspace, icCounter.id)).toBe(1);
    });

    it('T2-P7-F5-05: stepClockEdge returns no_clocks on Sample 2 without mutating counter state', async () => {
      const h = await makeHarness();
      await loadSampleSlug(h, '8-bit-counter-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const gateCounter = findComponentByLabel(schematic, 'Gate Counter', 'io_scope_8');

      await runWorkerTicksAndPoll(h, 5);
      const tickBefore = h.workspace.telemetry.tick;
      const edgeRes = await h.workspace.stepClockEdge();
      expect(edgeRes.stepOutcome).toBe('no_clocks');
      expect(edgeRes.ticksAdvanced).toBe(0n);
      expect(h.workspace.telemetry.tick).toBe(tickBefore);
      expect(readScopeByte(h.workspace, gateCounter.id)).toBe(0);
    });
  });

  // =========================================================================
  // F6: Sample 3 — flip-flops-with-gates Boundaries (5 tests)
  // =========================================================================
  describe('F6: Sample 3 — flip-flops-with-gates Boundaries', () => {
    it('T2-P7-F6-01: switch toggling without clock edge (CLK=0) never alters any Q or Q_bar', async () => {
      const h = await makeHarness();
      await loadSampleSlug(h, 'flip-flops-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      await runWorkerTicksAndPoll(h, 2);

      for (const sw of schematic.components.filter((c) => c.typeId === 'io_switch')) {
        h.workspace.toggleSwitch(sw.id);
      }
      await runWorkerTicksAndPoll(h, 30);

      for (const boxName of ['RS Flip-Flop', 'JK Flip-Flop', 'D Flip-Flop', 'T Flip-Flop']) {
        const qLed = findComponentInBox(schematic, boxName, 'Q', 'io_led');
        const qBarLed = findComponentInBox(schematic, boxName, 'Q_bar', 'io_led');
        expect(readLedLevel(h.workspace, qLed.id)).toBe(0);
        expect(readLedLevel(h.workspace, qBarLed.id)).toBe(1);
      }
    });

    it('T2-P7-F6-02: simultaneous shared-clock triggering sets RS, JK, D, and T to Q=1, Q_bar=0 together', async () => {
      const h = await makeHarness();
      await loadSampleSlug(h, 'flip-flops-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const clockBtn = findComponentByLabel(schematic, 'Clock', 'io_button');

      await runWorkerTicksAndPoll(h, 2);
      h.workspace.toggleSwitch(findComponentInBox(schematic, 'RS Flip-Flop', 'S', 'io_switch').id);
      h.workspace.toggleSwitch(findComponentInBox(schematic, 'JK Flip-Flop', 'J', 'io_switch').id);
      h.workspace.toggleSwitch(findComponentInBox(schematic, 'D Flip-Flop', 'D', 'io_switch').id);
      h.workspace.toggleSwitch(findComponentInBox(schematic, 'T Flip-Flop', 'T', 'io_switch').id);
      await runWorkerTicksAndPoll(h, 7);

      h.workspace.pressButton(clockBtn.id);
      await runWorkerTicksAndPoll(h, 5);

      for (const boxName of ['RS Flip-Flop', 'JK Flip-Flop', 'D Flip-Flop', 'T Flip-Flop']) {
        const qLed = findComponentInBox(schematic, boxName, 'Q', 'io_led');
        const qBarLed = findComponentInBox(schematic, boxName, 'Q_bar', 'io_led');
        expect(readLedLevel(h.workspace, qLed.id)).toBe(1);
        expect(readLedLevel(h.workspace, qBarLed.id)).toBe(0);
      }
    });

    it('T2-P7-F6-03: changing switch inputs while Clock=1 is held does not leak through locked Master latches', async () => {
      const h = await makeHarness();
      await loadSampleSlug(h, 'flip-flops-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const clockBtn = findComponentByLabel(schematic, 'Clock', 'io_button');
      const dSwitch = findComponentInBox(schematic, 'D Flip-Flop', 'D', 'io_switch');
      const dQ = findComponentInBox(schematic, 'D Flip-Flop', 'Q', 'io_led');
      const sSwitch = findComponentInBox(schematic, 'RS Flip-Flop', 'S', 'io_switch');
      const rsQ = findComponentInBox(schematic, 'RS Flip-Flop', 'Q', 'io_led');

      await runWorkerTicksAndPoll(h, 2);
      // Clock in Q=0 while holding Clock=1
      h.workspace.pressButton(clockBtn.id);
      await runWorkerTicksAndPoll(h, 5);
      expect(readLedLevel(h.workspace, dQ.id)).toBe(0);
      expect(readLedLevel(h.workspace, rsQ.id)).toBe(0);

      // Flip D=1 and S=1 while Clock=1 remains held
      h.workspace.toggleSwitch(dSwitch.id);
      h.workspace.toggleSwitch(sSwitch.id);
      await runWorkerTicksAndPoll(h, 15);
      expect(readLedLevel(h.workspace, dQ.id)).toBe(0);
      expect(readLedLevel(h.workspace, rsQ.id)).toBe(0);

      // Releasing Clock and pressing again captures the new input
      h.workspace.releaseButton(clockBtn.id);
      await runWorkerTicksAndPoll(h, 7);
      h.workspace.pressButton(clockBtn.id);
      await runWorkerTicksAndPoll(h, 5);
      expect(readLedLevel(h.workspace, dQ.id)).toBe(1);
      expect(readLedLevel(h.workspace, rsQ.id)).toBe(1);
    });

    it('T2-P7-F6-04: exact 7-tick RS setup boundary for S=1,R=0 (Set) and S=1,R=1 (Hold)', async () => {
      const h = await makeHarness();
      await loadSampleSlug(h, 'flip-flops-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const clockBtn = findComponentByLabel(schematic, 'Clock', 'io_button');
      const sSwitch = findComponentInBox(schematic, 'RS Flip-Flop', 'S', 'io_switch');
      const rSwitch = findComponentInBox(schematic, 'RS Flip-Flop', 'R', 'io_switch');
      const qLed = findComponentInBox(schematic, 'RS Flip-Flop', 'Q', 'io_led');

      await runWorkerTicksAndPoll(h, 2);
      h.workspace.toggleSwitch(sSwitch.id);
      await runWorkerTicksAndPoll(h, 7);
      h.workspace.pressButton(clockBtn.id);
      await runWorkerTicksAndPoll(h, 5);
      expect(readLedLevel(h.workspace, qLed.id)).toBe(1);

      h.workspace.releaseButton(clockBtn.id);
      await runWorkerTicksAndPoll(h, 7);

      // Enable R=1 (so S=1, R=1) and wait exact 7 ticks before rising edge -> must hold Q=1
      h.workspace.toggleSwitch(rSwitch.id);
      await runWorkerTicksAndPoll(h, 7);
      h.workspace.pressButton(clockBtn.id);
      await runWorkerTicksAndPoll(h, 5);
      expect(readLedLevel(h.workspace, qLed.id)).toBe(1);
    });

    it('T2-P7-F6-05: Q_bar 0->1 settling boundary at Tick+4 vs Tick+5 on D 1->0 transition', async () => {
      const h = await makeHarness();
      await loadSampleSlug(h, 'flip-flops-with-gates');
      const schematic = h.workspace.activeProject.schematic;
      const clockBtn = findComponentByLabel(schematic, 'Clock', 'io_button');
      const dSwitch = findComponentInBox(schematic, 'D Flip-Flop', 'D', 'io_switch');
      const qLed = findComponentInBox(schematic, 'D Flip-Flop', 'Q', 'io_led');
      const qBarLed = findComponentInBox(schematic, 'D Flip-Flop', 'Q_bar', 'io_led');

      await runWorkerTicksAndPoll(h, 2);
      h.workspace.toggleSwitch(dSwitch.id); // D=1
      await runWorkerTicksAndPoll(h, 7);
      h.workspace.pressButton(clockBtn.id);
      await runWorkerTicksAndPoll(h, 5);
      expect(readLedLevel(h.workspace, qLed.id)).toBe(1);
      expect(readLedLevel(h.workspace, qBarLed.id)).toBe(0);
      h.workspace.releaseButton(clockBtn.id);
      await runWorkerTicksAndPoll(h, 7);

      h.workspace.toggleSwitch(dSwitch.id); // D=0
      await runWorkerTicksAndPoll(h, 7);
      h.workspace.pressButton(clockBtn.id);
      await runWorkerTicksAndPoll(h, 4);
      expect(readLedLevel(h.workspace, qLed.id)).toBe(0);
      expect(readLedLevel(h.workspace, qBarLed.id)).toBe(0);

      await runWorkerTicksAndPoll(h, 1);
      expect(readLedLevel(h.workspace, qBarLed.id)).toBe(1);
    });
  });

  // =========================================================================
  // F7: Sample 4 — 7-segment-encoder Boundaries (5 tests)
  // =========================================================================
  describe('F7: Sample 4 — 7-segment-encoder Boundaries', () => {
    it('T2-P7-F7-01: exact 9 -> 10 and 10 -> 9 boundary transitions', async () => {
      const h = await makeHarness();
      await loadSampleSlug(h, '7-segment-encoder');
      const schematic = h.workspace.activeProject.schematic;
      const input8 = findComponentByLabel(schematic, 'Input', 'io_input_8');
      const digit7Seg = findComponentByLabel(schematic, 'Digit', 'io_7seg');
      const gt9Led = findComponentByLabel(schematic, '> 9', 'io_led');

      h.workspace.pokeByteInput(input8.id, 9);
      await runWorkerTicksAndPoll(h, 6);
      expect(readSevenSegPins(h.workspace, digit7Seg.id)).toEqual(SEVEN_SEG_DIGIT_TRUTH_TABLE[9]);
      expect(readLedLevel(h.workspace, gt9Led.id)).toBe(0);

      h.workspace.pokeByteInput(input8.id, 10);
      await runWorkerTicksAndPoll(h, 3);
      expect(readLedLevel(h.workspace, gt9Led.id)).toBe(1);
      await runWorkerTicksAndPoll(h, 3);
      expect(readSevenSegPins(h.workspace, digit7Seg.id)).toEqual(SEVEN_SEG_BLANK_VECTOR);

      h.workspace.pokeByteInput(input8.id, 9);
      await runWorkerTicksAndPoll(h, 3);
      expect(readLedLevel(h.workspace, gt9Led.id)).toBe(0);
      await runWorkerTicksAndPoll(h, 3);
      expect(readSevenSegPins(h.workspace, digit7Seg.id)).toEqual(SEVEN_SEG_DIGIT_TRUTH_TABLE[9]);
    });

    it('T2-P7-F7-02: high-bit-only boundaries (16, 32, 64, 128) where low nibble is 0000 blank display and light > 9', async () => {
      const h = await makeHarness();
      await loadSampleSlug(h, '7-segment-encoder');
      const schematic = h.workspace.activeProject.schematic;
      const input8 = findComponentByLabel(schematic, 'Input', 'io_input_8');
      const digit7Seg = findComponentByLabel(schematic, 'Digit', 'io_7seg');
      const gt9Led = findComponentByLabel(schematic, '> 9', 'io_led');

      for (const highOnly of [16, 32, 64, 128]) {
        h.workspace.pokeByteInput(input8.id, highOnly);
        await runWorkerTicksAndPoll(h, 6);
        expect(readSevenSegPins(h.workspace, digit7Seg.id)).toEqual(SEVEN_SEG_BLANK_VECTOR);
        expect(readLedLevel(h.workspace, gt9Led.id)).toBe(1);
      }
    });

    it('T2-P7-F7-03: 15 -> 16 and 255 <-> 0 wrap-around via stepByteInput', async () => {
      const h = await makeHarness();
      await loadSampleSlug(h, '7-segment-encoder');
      const schematic = h.workspace.activeProject.schematic;
      const input8 = findComponentByLabel(schematic, 'Input', 'io_input_8');
      const digit7Seg = findComponentByLabel(schematic, 'Digit', 'io_7seg');
      const gt9Led = findComponentByLabel(schematic, '> 9', 'io_led');

      // 0 -> -1 wraps to 255
      h.workspace.stepByteInput(input8.id, -1);
      await runWorkerTicksAndPoll(h, 6);
      expect(readSevenSegPins(h.workspace, digit7Seg.id)).toEqual(SEVEN_SEG_BLANK_VECTOR);
      expect(readLedLevel(h.workspace, gt9Led.id)).toBe(1);

      // 255 -> +1 wraps to 0
      h.workspace.stepByteInput(input8.id, 1);
      await runWorkerTicksAndPoll(h, 6);
      expect(readSevenSegPins(h.workspace, digit7Seg.id)).toEqual(SEVEN_SEG_DIGIT_TRUTH_TABLE[0]);
      expect(readLedLevel(h.workspace, gt9Led.id)).toBe(0);

      // 15 -> 16 keeps blanked and > 9 lit
      h.workspace.pokeByteInput(input8.id, 15);
      await runWorkerTicksAndPoll(h, 6);
      expect(readSevenSegPins(h.workspace, digit7Seg.id)).toEqual(SEVEN_SEG_BLANK_VECTOR);
      h.workspace.stepByteInput(input8.id, 1);
      await runWorkerTicksAndPoll(h, 6);
      expect(readSevenSegPins(h.workspace, digit7Seg.id)).toEqual(SEVEN_SEG_BLANK_VECTOR);
      expect(readLedLevel(h.workspace, gt9Led.id)).toBe(1);
    });

    it('T2-P7-F7-04: io_7seg.dp pin remains 0 across all 0..255 inputs', async () => {
      const h = await makeHarness();
      await loadSampleSlug(h, '7-segment-encoder');
      const schematic = h.workspace.activeProject.schematic;
      const input8 = findComponentByLabel(schematic, 'Input', 'io_input_8');
      const digit7Seg = findComponentByLabel(schematic, 'Digit', 'io_7seg');

      for (let v = 0; v <= 255; v++) {
        h.workspace.pokeByteInput(input8.id, v);
        await runWorkerTicksAndPoll(h, 6);
        expect(readSevenSegPins(h.workspace, digit7Seg.id).dp).toBe(0);
      }
    });

    it('T2-P7-F7-05: deepest combinational path (segment d) settling boundary at Tick+5 vs Tick+6', async () => {
      const h = await makeHarness();
      await loadSampleSlug(h, '7-segment-encoder');
      const schematic = h.workspace.activeProject.schematic;
      const input8 = findComponentByLabel(schematic, 'Input', 'io_input_8');
      const digit7Seg = findComponentByLabel(schematic, 'Digit', 'io_7seg');

      // Settle at 1 (segment d = 0), then transition to 0 (segment d = 1 via deepest 6-level gate path)
      h.workspace.pokeByteInput(input8.id, 1);
      await runWorkerTicksAndPoll(h, 6);
      expect(readSevenSegPins(h.workspace, digit7Seg.id)).toEqual(SEVEN_SEG_DIGIT_TRUTH_TABLE[1]);

      h.workspace.pokeByteInput(input8.id, 0);
      await runWorkerTicksAndPoll(h, 5);
      expect(readSevenSegPins(h.workspace, digit7Seg.id).d).toBe(0);
      // By Tick+6 all segments a..g are guaranteed settled
      await runWorkerTicksAndPoll(h, 1);
      expect(readSevenSegPins(h.workspace, digit7Seg.id)).toEqual(SEVEN_SEG_DIGIT_TRUTH_TABLE[0]);
    });
  });
});
