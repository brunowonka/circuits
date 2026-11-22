import { afterEach, describe, expect, it, vi } from 'vitest';
import { IndexedDbProjectStore, StorageError } from './index';
import { MemoryIDBFactory, makeSampleProject } from './storageTestHelpers';

describe('storage/indexedDbStore', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it('completes full CRUD, rename, duplicate, and deterministic listing on MemoryIDBFactory', async () => {
    const idb = new MemoryIDBFactory();
    const store = new IndexedDbProjectStore({ idbFactory: idb });

    const p1 = makeSampleProject('p1', 'Alpha', '2026-11-22T01:00:00.000Z');
    const p2 = makeSampleProject('p2', 'Beta', '2026-11-22T02:00:00.000Z');

    const saved1 = await store.put(p1);
    expect(saved1.backend).toBe('indexeddb');
    await store.put(p2);

    const loaded1 = await store.get('p1');
    expect(loaded1).toEqual(saved1);

    const renamed1 = await store.rename('p1', 'Alpha Updated', '2026-11-22T03:00:00.000Z');
    expect(renamed1.title).toBe('Alpha Updated');

    const dup = await store.duplicate('p1', {
      newId: 'p1-dup',
      nowIso: '2026-11-22T04:00:00.000Z',
    });
    expect(dup.title).toBe('Alpha Updated (Copy)');

    const list = await store.list();
    expect(list.map((s) => s.id)).toEqual(['p1-dup', 'p1', 'p2']);
    expect(list[0]).toMatchObject({
      id: 'p1-dup',
      componentCount: 3,
      wireCount: 1,
      customIcCount: 1,
      backend: 'indexeddb',
    });

    await store.delete('p2');
    expect(await store.get('p2')).toBeNull();
    expect((await store.list()).map((s) => s.id)).toEqual(['p1-dup', 'p1']);

    store.close();
  });

  it('deduplicates concurrent open() calls cleanly and strips Proxy wrappers before put()', async () => {
    const idb = new MemoryIDBFactory();
    const store = new IndexedDbProjectStore({ idbFactory: idb });

    const p1 = makeSampleProject('c1', 'Concurrent 1', '2026-11-22T01:00:00.000Z');
    const p2 = makeSampleProject('c2', 'Concurrent 2', '2026-11-22T02:00:00.000Z');
    const proxiedP1 = new Proxy(
      {
        ...p1,
        schematic: new Proxy(p1.schematic, {}),
      },
      {},
    );

    const [saved1, saved2, initialGet] = await Promise.all([
      store.put(proxiedP1),
      store.put(p2),
      store.get('missing'),
    ]);

    expect(saved1.id).toBe('c1');
    expect(saved2.id).toBe('c2');
    expect(initialGet).toBeNull();

    const list = await store.list();
    expect(list.map((s) => s.id)).toEqual(['c2', 'c1']);
    store.close();
  });

  it('throws INDEXEDDB_UNAVAILABLE lazily when idbFactory is null', async () => {
    const store = new IndexedDbProjectStore({ idbFactory: null });
    await expect(store.open()).rejects.toMatchObject({
      name: 'StorageError',
      code: 'INDEXEDDB_UNAVAILABLE',
    });
    await expect(store.list()).rejects.toBeInstanceOf(StorageError);
    await expect(store.get('p1')).rejects.toBeInstanceOf(StorageError);
    await expect(store.put(makeSampleProject('p1'))).rejects.toBeInstanceOf(StorageError);
    await expect(store.delete('p1')).rejects.toBeInstanceOf(StorageError);
  });

  it('propagates open/request/transaction errors and clears openPromise for retry', async () => {
    const idb = new MemoryIDBFactory({
      failOpenSync: new DOMException('Private mode blocked', 'SecurityError'),
    });
    const store = new IndexedDbProjectStore({ idbFactory: idb });

    let syncErr: unknown;
    try {
      await store.open();
    } catch (err) {
      syncErr = err;
    }
    expect(syncErr).toBeInstanceOf(StorageError);
    expect((syncErr as StorageError).code).toBe('INDEXEDDB_ERROR');

    // Next open fails via request.onerror
    idb.setFailNextOpen(new DOMException('Open failed', 'UnknownError'));
    let asyncOpenErr: unknown;
    try {
      await store.open();
    } catch (err) {
      asyncOpenErr = err;
    }
    expect(asyncOpenErr).toBeInstanceOf(StorageError);
    expect((asyncOpenErr as StorageError).code).toBe('INDEXEDDB_ERROR');

    // Retry succeeds cleanly once error clears
    const saved = await store.put(makeSampleProject('retry-ok', 'Retry OK'));
    expect(saved.id).toBe('retry-ok');

    // Request error and transaction abort propagate cleanly
    idb.setFailNextRequest(new DOMException('Read error', 'AbortError'));
    let reqErr: unknown;
    try {
      await store.get('retry-ok');
    } catch (err) {
      reqErr = err;
    }
    expect(reqErr).toBeInstanceOf(StorageError);
    expect((reqErr as StorageError).code).toBe('INDEXEDDB_ERROR');

    idb.setAbortNextTransaction(new DOMException('Tx aborted', 'AbortError'));
    let abortErr: unknown;
    try {
      await store.delete('retry-ok');
    } catch (err) {
      abortErr = err;
    }
    expect(abortErr).toBeInstanceOf(StorageError);
    expect((abortErr as StorageError).code).toBe('INDEXEDDB_ERROR');

    store.close();
  });

  it('isolates corrupt records in list() while rejecting corrupt records on get()', async () => {
    const idb = new MemoryIDBFactory();
    const store = new IndexedDbProjectStore({ idbFactory: idb });
    await store.put(makeSampleProject('valid-1', 'Valid Project'));

    const db = await store.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('projects', 'readwrite');
      const rawStore = tx.objectStore('projects');
      rawStore.put({ id: 'corrupt-1', schemaVersion: 999, title: 'Broken' });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    const summaries = await store.list();
    expect(summaries.map((s) => s.id)).toEqual(['valid-1']);

    await expect(store.get('corrupt-1')).rejects.toMatchObject({
      name: 'StorageError',
      code: 'INVALID_PROJECT_DATA',
    });

    store.close();
  });

  it('works with a strict minimal TEST_INFRA IDBFactory lacking objectStoreNames and db.close()', async () => {
    const stores = new Map<string, Map<IDBValidKey, unknown>>();
    let created = false;

    const minimalFactory = {
      open: (_name: string, _version?: number) => {
        const req: {
          result: unknown;
          error: DOMException | null;
          onupgradeneeded: (() => void) | null;
          onsuccess: (() => void) | null;
          onerror: (() => void) | null;
        } = {
          result: undefined,
          error: null,
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
        };

        const db = {
          // Intentionally omits objectStoreNames and close() per strict TEST_INFRA.md §2.2 surface
          createObjectStore: (storeName: string) => {
            if (!stores.has(storeName)) {
              stores.set(storeName, new Map());
            }
          },
          transaction: (storeName: string, _mode: IDBTransactionMode) => {
            const tx: {
              error: DOMException | null;
              oncomplete: (() => void) | null;
              onerror: (() => void) | null;
              onabort: (() => void) | null;
              objectStore: (name: string) => unknown;
            } = {
              error: null,
              oncomplete: null,
              onerror: null,
              onabort: null,
              objectStore: (name: string) => {
                const map = stores.get(name);
                if (map === undefined) {
                  throw new DOMException(`Missing store ${name}`, 'NotFoundError');
                }
                const makeOp = <T>(fn: () => T) => {
                  const opReq: {
                    result: T | undefined;
                    error: DOMException | null;
                    onsuccess: (() => void) | null;
                    onerror: (() => void) | null;
                  } = {
                    result: undefined,
                    error: null,
                    onsuccess: null,
                    onerror: null,
                  };
                  queueMicrotask(() => {
                    opReq.result = fn();
                    opReq.onsuccess?.();
                    queueMicrotask(() => {
                      tx.oncomplete?.();
                    });
                  });
                  return opReq;
                };
                return {
                  put: (value: { id: IDBValidKey }) =>
                    makeOp(() => {
                      map.set(value.id, structuredClone(value));
                      return value.id;
                    }),
                  get: (key: IDBValidKey) =>
                    makeOp(() => {
                      const found = map.get(key);
                      return found === undefined ? undefined : structuredClone(found);
                    }),
                  getAll: () =>
                    makeOp(() => Array.from(map.values()).map((entry) => structuredClone(entry))),
                  delete: (key: IDBValidKey) =>
                    makeOp(() => {
                      map.delete(key);
                      return undefined;
                    }),
                };
              },
            };
            expect(storeName).toBe('projects');
            return tx;
          },
        };

        queueMicrotask(() => {
          req.result = db;
          if (!created) {
            created = true;
            req.onupgradeneeded?.();
          }
          req.onsuccess?.();
        });

        return req;
      },
    } as unknown as IDBFactory;

    const store = new IndexedDbProjectStore({ idbFactory: minimalFactory });
    const p1 = makeSampleProject('min-1', 'Minimal IDB');
    await store.put(p1);
    expect((await store.get('min-1'))?.title).toBe('Minimal IDB');
    expect((await store.list()).map((s) => s.id)).toEqual(['min-1']);
    await store.delete('min-1');
    expect(await store.get('min-1')).toBeNull();
    store.close();
  });

  it('rejects open() cleanly with INDEXEDDB_ERROR when onupgradeneeded throws instead of hanging', async () => {
    let shouldFailUpgrade = true;
    const stores = new Map<string, Map<IDBValidKey, unknown>>();
    const upgradeFailFactory = {
      open: () => {
        const req: {
          result: unknown;
          error: DOMException | null;
          onupgradeneeded: (() => void) | null;
          onsuccess: (() => void) | null;
          onerror: (() => void) | null;
        } = {
          result: undefined,
          error: null,
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
        };
        const db = {
          createObjectStore: (name: string) => {
            if (shouldFailUpgrade) {
              throw new DOMException('Upgrade blocked', 'AbortError');
            }
            stores.set(name, new Map());
          },
          transaction: () => {
            throw new Error('Should not run transaction');
          },
        };
        queueMicrotask(() => {
          req.result = db;
          req.onupgradeneeded?.();
          req.onsuccess?.();
        });
        return req;
      },
    } as unknown as IDBFactory;

    const store = new IndexedDbProjectStore({ idbFactory: upgradeFailFactory });
    await expect(store.open()).rejects.toMatchObject({
      name: 'StorageError',
      code: 'INDEXEDDB_ERROR',
    });

    shouldFailUpgrade = false;
    await expect(store.open()).resolves.toBeDefined();
    store.close();
  });

  it('protects against explicit newId collision and retries auto-generated ID collisions in duplicate()', async () => {
    const idb = new MemoryIDBFactory();
    const store = new IndexedDbProjectStore({ idbFactory: idb });

    await store.put(makeSampleProject('p1', 'First', '2026-11-22T01:00:00.000Z'));
    await store.put(makeSampleProject('p2', 'Second', '2026-11-22T02:00:00.000Z'));

    await expect(store.duplicate('p1', { newId: 'p2' })).rejects.toMatchObject({
      name: 'StorageError',
      code: 'INVALID_PROJECT_DATA',
    });
    expect((await store.get('p2'))?.title).toBe('Second');

    vi.spyOn(globalThis.crypto, 'randomUUID')
      .mockReturnValueOnce('p2' as `${string}-${string}-${string}-${string}-${string}`)
      .mockReturnValueOnce('p1-auto-unique' as `${string}-${string}-${string}-${string}-${string}`);

    const dup = await store.duplicate('p1', { nowIso: '2026-11-22T03:00:00.000Z' });
    expect(dup.id).toBe('p1-auto-unique');
    expect((await store.get('p2'))?.title).toBe('Second');

    store.close();
  });
});
