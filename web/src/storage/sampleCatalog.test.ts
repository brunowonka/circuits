import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEmptyProject } from '../core';
import {
  DEFAULT_SAMPLE_MANIFEST_PATH,
  SAMPLE_MANIFEST_SCHEMA_VERSION,
  type SampleCatalogEntry,
  type SampleFetchFn,
  type SampleManifestV1,
  StorageError,
  createSampleCatalogService,
  exportProjectBundle,
  parseSampleManifest,
  resolvePublicAssetUrl,
} from './index';
import { makeComponent, makeWire } from './storageTestHelpers';

function expectStorageErrorCode(fn: () => unknown, expectedCode: string): StorageError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(StorageError);
    if (err instanceof StorageError) {
      expect(err.code).toBe(expectedCode);
      return err;
    }
  }
  throw new Error(`Expected StorageError(${expectedCode}), but no error was thrown.`);
}

async function expectAsyncStorageErrorCode(
  fn: () => Promise<unknown>,
  expectedCode: string,
): Promise<StorageError> {
  try {
    await fn();
  } catch (err) {
    expect(err).toBeInstanceOf(StorageError);
    if (err instanceof StorageError) {
      expect(err.code).toBe(expectedCode);
      return err;
    }
  }
  throw new Error(`Expected async StorageError(${expectedCode}), but promise resolved.`);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('resolvePublicAssetUrl', () => {
  it('resolves asset paths against default, subpath, relative, empty, and origin baseUrl values', () => {
    expect(resolvePublicAssetUrl('/samples/manifest.json', '/')).toBe('/samples/manifest.json');
    expect(resolvePublicAssetUrl('samples/manifest.json', '/')).toBe('/samples/manifest.json');
    expect(resolvePublicAssetUrl('/samples/manifest.json', '/circuits/')).toBe(
      '/circuits/samples/manifest.json',
    );
    expect(resolvePublicAssetUrl('samples/8-bit-adder-with-gates.json', '/circuits')).toBe(
      '/circuits/samples/8-bit-adder-with-gates.json',
    );
    expect(resolvePublicAssetUrl('/samples/manifest.json', './')).toBe('./samples/manifest.json');
    expect(resolvePublicAssetUrl('/samples/manifest.json', '')).toBe('/samples/manifest.json');
    expect(resolvePublicAssetUrl('/samples/manifest.json', 'https://cdn.example.com/app')).toBe(
      'https://cdn.example.com/app/samples/manifest.json',
    );
  });

  it('rejects unsafe schemes, protocol-relative URLs, query/hash injections, backslashes, and traversal', () => {
    const unsafePaths = [
      '',
      '   ',
      '/',
      'samples/a b.json',
      'http://evil.com/samples/a.json',
      'https://evil.com/samples/a.json',
      'javascript:alert(1)',
      '/javascript:alert(1)',
      'data:text/plain,hello',
      '//evil.com/samples/a.json',
      'samples//a.json',
      '../secret.json',
      'samples/../secret.json',
      '%2e%2e/secret.json',
      'samples/%2e%2e/secret.json',
      '/samples/%252e%252e/secret.json',
      'samples/%252e%252e/secret.json',
      '/samples/%25252e%25252e/secret.json',
      'samples/%252fsecret.json',
      'samples/./a.json',
      'samples/a.json?v=1',
      'samples/a.json#frag',
      'samples\\a.json',
      'samples/%5ca.json',
      'samples/%ZZ.json',
    ];

    for (const badPath of unsafePaths) {
      expectStorageErrorCode(() => resolvePublicAssetUrl(badPath, '/'), 'INVALID_SAMPLE_MANIFEST');
    }
  });
});

describe('parseSampleManifest', () => {
  it('parses valid 8-sample and empty manifests while omitting undefined docPath keys', () => {
    const raw = JSON.stringify({
      schemaVersion: SAMPLE_MANIFEST_SCHEMA_VERSION,
      samples: [
        {
          id: '8-bit-adder-with-gates',
          title: '  8-Bit Adder with Gates  ',
          description: '  Two 8-bit inputs wired into gate-level and IC adders.  ',
          path: '/samples/8-bit-adder-with-gates.json',
          docPath: 'docs/samples/8-bit-adder-with-gates.md',
        },
        {
          id: '8-bit-counter-with-gates',
          title: '8-Bit Counter with Gates',
          description: 'Push-button clocked 8-bit counter.',
          path: 'samples/8-bit-counter-with-gates.json',
        },
        {
          id: 'flip-flops-with-gates',
          title: 'Flip-Flops with Gates',
          description: 'RS, JK, D, and T flip-flops.',
          path: '/samples/flip-flops-with-gates.json',
        },
        {
          id: '7-segment-encoder',
          title: '7-Segment Encoder',
          description: 'BCD to 7-segment decoder with >9 LED.',
          path: '/samples/7-segment-encoder.json',
        },
        {
          id: 'hello-world-memory-display',
          title: 'Hello World ASCII Memory Loop',
          description: 'ROM to 25-char ASCII display with 0xFF clear loop.',
          path: '/samples/hello-world-memory-display.json',
          docPath: 'docs/samples/hello-world-memory-display.md',
        },
        {
          id: 'dot-matrix-switch-scanner',
          title: '256-Switch 16×16 Dot Matrix Scanner',
          description: '16x16 switch grid scanned into 16x16 dot matrix display.',
          path: '/samples/dot-matrix-switch-scanner.json',
          docPath: 'docs/samples/dot-matrix-switch-scanner.md',
        },
        {
          id: 'simple-8-bit-alu',
          title: 'Simple 8-Bit ALU',
          description: '8-bit combinational ALU with 3 inputs, scope, and 4 status LEDs.',
          path: '/samples/simple-8-bit-alu.json',
          docPath: 'docs/samples/simple-8-bit-alu.md',
        },
        {
          id: 'simple-cpu-ascii-dot-matrix',
          title: 'Simple 8-Bit CPU: ASCII Glyph Renderer',
          description:
            'Executes a stored 16-bit machine-code program from 64 KiB ROM on a 4-phase 8-bit CPU.',
          path: '/samples/simple-cpu-ascii-dot-matrix.json',
          docPath: 'docs/samples/simple-cpu-ascii-dot-matrix.md',
        },
      ],
    });

    const parsed: SampleManifestV1 = parseSampleManifest(raw);
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.samples).toHaveLength(8);
    expect(parsed.samples[0]).toEqual({
      id: '8-bit-adder-with-gates',
      title: '8-Bit Adder with Gates',
      description: 'Two 8-bit inputs wired into gate-level and IC adders.',
      path: '/samples/8-bit-adder-with-gates.json',
      docPath: 'docs/samples/8-bit-adder-with-gates.md',
    });
    expect(parsed.samples[1]).toBeDefined();
    if (parsed.samples[1] !== undefined) {
      expect('docPath' in parsed.samples[1]).toBe(false);
    }

    const emptyParsed = parseSampleManifest(JSON.stringify({ schemaVersion: 1, samples: [] }));
    expect(emptyParsed).toEqual({ schemaVersion: 1, samples: [] });
  });

  it('rejects malformed JSON, invalid schema versions, duplicate/non-kebab IDs, and unsafe paths', () => {
    const invalidPayloads = [
      '{not-json',
      '[]',
      'null',
      '42',
      JSON.stringify({ schemaVersion: 0, samples: [] }),
      JSON.stringify({ schemaVersion: 2, samples: [] }),
      JSON.stringify({ schemaVersion: '1', samples: [] }),
      JSON.stringify({ schemaVersion: 1, samples: {} }),
      JSON.stringify({ schemaVersion: 1, samples: [null] }),
      JSON.stringify({
        schemaVersion: 1,
        samples: [{ id: 'Bad_Id', title: 'T', description: 'D', path: '/samples/a.json' }],
      }),
      JSON.stringify({
        schemaVersion: 1,
        samples: [{ id: ' valid-id ', title: 'T', description: 'D', path: '/samples/a.json' }],
      }),
      JSON.stringify({
        schemaVersion: 1,
        samples: [
          { id: 'dup-id', title: 'T1', description: 'D1', path: '/samples/a.json' },
          { id: 'dup-id', title: 'T2', description: 'D2', path: '/samples/b.json' },
        ],
      }),
      JSON.stringify({
        schemaVersion: 1,
        samples: [{ id: 'valid-id', title: '   ', description: 'D', path: '/samples/a.json' }],
      }),
      JSON.stringify({
        schemaVersion: 1,
        samples: [{ id: 'valid-id', title: 'T', description: '   ', path: '/samples/a.json' }],
      }),
      JSON.stringify({
        schemaVersion: 1,
        samples: [{ id: 'valid-id', title: 'T', description: 'D', path: '/other/a.json' }],
      }),
      JSON.stringify({
        schemaVersion: 1,
        samples: [{ id: 'valid-id', title: 'T', description: 'D', path: '/samples/../a.json' }],
      }),
      JSON.stringify({
        schemaVersion: 1,
        samples: [
          {
            id: 'valid-id',
            title: 'T',
            description: 'D',
            path: '/samples/a.json',
            docPath: '/docs/samples/a.md',
          },
        ],
      }),
      JSON.stringify({
        schemaVersion: 1,
        samples: [
          {
            id: 'valid-id',
            title: 'T',
            description: 'D',
            path: '/samples/a.json',
            docPath: '../docs/a.md',
          },
        ],
      }),
      JSON.stringify({
        schemaVersion: 1,
        samples: [
          {
            id: 'valid-id',
            title: 'T',
            description: 'D',
            path: '/samples/a.json',
            docPath: '   ',
          },
        ],
      }),
      JSON.stringify({
        schemaVersion: 1,
        samples: [
          {
            id: 'valid-id',
            title: 'T',
            description: 'D',
            path: '/samples/a.json',
            docPath: 'docs/%252e%252e/secret.md',
          },
        ],
      }),
      JSON.stringify({
        schemaVersion: 1,
        samples: [
          {
            id: 'valid-id',
            title: 'T',
            description: 'D',
            path: '/samples/a.json',
            docPath: 'docs/%25252e%25252e/secret.md',
          },
        ],
      }),
      JSON.stringify({
        schemaVersion: 1,
        samples: [
          {
            id: 'valid-id',
            title: 'T',
            description: 'D',
            path: '/samples/a.json',
            docPath: 'docs/%252fsecret.md',
          },
        ],
      }),
    ];

    for (const payload of invalidPayloads) {
      expectStorageErrorCode(() => parseSampleManifest(payload), 'INVALID_SAMPLE_MANIFEST');
    }
  });
});

describe('createSampleCatalogService', () => {
  it('fetches manifest and sample bundles via injected fetchFn using custom baseUrl and manifestPath', async () => {
    const baseDoc = createEmptyProject('sample-orig-id', '8-Bit Adder with Gates', '2026-11-26');
    const sampleDoc = {
      ...baseDoc,
      schematic: {
        components: [makeComponent(1, 'io_switch', 0, 0), makeComponent(2, 'io_led', 4, 0)],
        wires: [makeWire('w1', 2, 1, 4, 1)],
      },
    };
    const bundleJson = exportProjectBundle(sampleDoc, () => undefined);

    const requestedUrls: Array<{ readonly url: string; readonly hasInit: boolean }> = [];
    const entry: SampleCatalogEntry = {
      id: '8-bit-adder-with-gates',
      title: '8-Bit Adder with Gates',
      description: 'Adder sample.',
      path: '/samples/8-bit-adder-with-gates.json',
    };

    const fetchFn: SampleFetchFn = async (input, init) => {
      requestedUrls.push({ url: input, hasInit: init !== undefined });
      if (input === '/circuits/samples/custom-manifest.json') {
        return new Response(JSON.stringify({ schemaVersion: 1, samples: [entry] }), {
          status: 200,
        });
      }
      if (input === '/circuits/samples/8-bit-adder-with-gates.json') {
        return new Response(bundleJson, { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    };

    const service = createSampleCatalogService({
      fetchFn,
      baseUrl: '/circuits/',
      manifestPath: 'samples/custom-manifest.json',
    });

    expect(DEFAULT_SAMPLE_MANIFEST_PATH).toBe('/samples/manifest.json');
    expect(service.resolveAssetUrl('/samples/manifest.json')).toBe(
      '/circuits/samples/manifest.json',
    );

    const manifest = await service.fetchManifest();
    expect(manifest.samples).toEqual([entry]);

    const imported = await service.fetchSampleProject(entry, {
      importOptions: { generateId: () => 'fresh-uuid-1' },
    });
    expect(imported.id).toBe('fresh-uuid-1');
    expect(imported.title).toBe('8-Bit Adder with Gates');
    expect(imported.schematic.components).toHaveLength(2);
    expect(requestedUrls).toEqual([
      { url: '/circuits/samples/custom-manifest.json', hasInit: false },
      { url: '/circuits/samples/8-bit-adder-with-gates.json', hasInit: false },
    ]);
  });

  it('falls back to globalThis.fetch when present and fails cleanly when unavailable', async () => {
    const globalFetch = vi.fn<SampleFetchFn>(
      async () =>
        new Response(JSON.stringify({ schemaVersion: 1, samples: [] }), {
          status: 200,
        }),
    );
    vi.stubGlobal('fetch', globalFetch);

    const svcWithGlobal = createSampleCatalogService({ baseUrl: '/' });
    const manifest = await svcWithGlobal.fetchManifest();
    expect(manifest.samples).toEqual([]);
    expect(globalFetch).toHaveBeenCalledWith('/samples/manifest.json');

    vi.stubGlobal('fetch', undefined);
    const svcWithoutFetch = createSampleCatalogService({ baseUrl: '/' });
    await expectAsyncStorageErrorCode(() => svcWithoutFetch.fetchManifest(), 'SAMPLE_FETCH_FAILED');
  });

  it('throws SAMPLE_FETCH_FAILED on network/HTTP errors and rejects invalid bundle payloads', async () => {
    const offlineService = createSampleCatalogService({
      baseUrl: '/',
      fetchFn: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    await expectAsyncStorageErrorCode(() => offlineService.fetchManifest(), 'SAMPLE_FETCH_FAILED');

    const httpErrorService = createSampleCatalogService({
      baseUrl: '/',
      fetchFn: async () => new Response('Server error', { status: 500 }),
    });
    await expectAsyncStorageErrorCode(
      () => httpErrorService.fetchSampleBundleText('/samples/a.json'),
      'SAMPLE_FETCH_FAILED',
    );

    const unsafePathSpy = vi.fn<SampleFetchFn>();
    const safeGuardService = createSampleCatalogService({ baseUrl: '/', fetchFn: unsafePathSpy });
    await expectAsyncStorageErrorCode(
      () => safeGuardService.fetchSampleBundleText('../secret.json'),
      'INVALID_SAMPLE_MANIFEST',
    );
    await expectAsyncStorageErrorCode(
      () => safeGuardService.fetchSampleBundleText('/samples/%252e%252e/secret.json'),
      'INVALID_SAMPLE_MANIFEST',
    );
    expect(unsafePathSpy).not.toHaveBeenCalled();

    const corruptJsonService = createSampleCatalogService({
      baseUrl: '/',
      fetchFn: async () => new Response('{bad json', { status: 200 }),
    });
    await expectAsyncStorageErrorCode(
      () => corruptJsonService.fetchSampleProject('/samples/a.json'),
      'INVALID_BUNDLE_JSON',
    );

    const wrongSchemaService = createSampleCatalogService({
      baseUrl: '/',
      fetchFn: async () => new Response(JSON.stringify({ format: 'wrong' }), { status: 200 }),
    });
    await expectAsyncStorageErrorCode(
      () => wrongSchemaService.fetchSampleProject('/samples/a.json'),
      'INVALID_BUNDLE_SCHEMA',
    );
  });

  it('forwards AbortSignal and re-throws AbortError untouched without wrapping in StorageError', async () => {
    const preAborted = new AbortController();
    preAborted.abort();

    const fetchSpy = vi.fn<SampleFetchFn>();
    const svc = createSampleCatalogService({ baseUrl: '/', fetchFn: fetchSpy });

    await expect(svc.fetchManifest({ signal: preAborted.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(fetchSpy).not.toHaveBeenCalled();

    const midFlight = new AbortController();
    const svcMidFlight = createSampleCatalogService({
      baseUrl: '/',
      fetchFn: (_input, init) =>
        new Promise((_resolve, reject) => {
          expect(init?.signal).toBe(midFlight.signal);
          init?.signal?.addEventListener(
            'abort',
            () => {
              reject(new DOMException('Aborted', 'AbortError'));
            },
            { once: true },
          );
        }),
    });

    const pending = svcMidFlight.fetchSampleBundleText('/samples/a.json', {
      signal: midFlight.signal,
    });
    midFlight.abort();
    const caught = await pending.catch((err: unknown) => err);
    expect(caught).not.toBeInstanceOf(StorageError);
    expect((caught as { readonly name?: unknown }).name).toBe('AbortError');
  });
});
