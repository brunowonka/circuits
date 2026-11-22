import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEmptyProject } from '../core';
import {
  LOCAL_STORAGE_ESTIMATED_LIMIT_BYTES,
  LOCAL_STORAGE_INDEX_KEY,
  LOCAL_STORAGE_PROJECT_KEY_PREFIX,
  LocalStorageProjectStore,
  QuotaExceededStorageError,
  StorageError,
} from './index';
import { MemoryStorage, makeComponent, makeSampleProject } from './storageTestHelpers';

describe('storage/localStorageStore', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it('performs full CRUD, rename, duplicate, and usage estimation while isolating unrelated keys', () => {
    const mem = new MemoryStorage();
    mem.setItem('unrelated:key', 'keep-me');
    const store = new LocalStorageProjectStore({ storage: mem });

    const p1 = makeSampleProject('p1', 'Alpha', '2026-11-22T01:00:00.000Z');
    const saved = store.put(p1);
    expect(saved.backend).toBe('localstorage');
    expect(store.get('p1')).toEqual(saved);
    expect(store.estimateUsageBytes()).toBeGreaterThan(0);

    const renamed = store.rename('p1', 'Alpha Renamed', '2026-11-22T02:00:00.000Z');
    expect(renamed.title).toBe('Alpha Renamed');
    expect(store.get('p1')?.title).toBe('Alpha Renamed');

    const dup1 = store.duplicate('p1', { newId: 'p1-copy1', nowIso: '2026-11-22T03:00:00.000Z' });
    expect(dup1.title).toBe('Alpha Renamed (Copy)');
    const dup2 = store.duplicate('p1', { newId: 'p1-copy2', nowIso: '2026-11-22T04:00:00.000Z' });
    expect(dup2.title).toBe('Alpha Renamed (Copy 2)');

    const list = store.list();
    expect(list.map((s) => s.id)).toEqual(['p1-copy2', 'p1-copy1', 'p1']);

    store.delete('p1-copy1');
    expect(store.get('p1-copy1')).toBeNull();
    expect(store.list().map((s) => s.id)).toEqual(['p1-copy2', 'p1']);
    expect(mem.getItem('unrelated:key')).toBe('keep-me');
  });

  it('rolls back atomically on ~5MB QuotaExceededError without corrupting existing projects', () => {
    const mem = new MemoryStorage({ maxBytes: LOCAL_STORAGE_ESTIMATED_LIMIT_BYTES });
    const store = new LocalStorageProjectStore({ storage: mem });

    const smallProj = makeSampleProject('proj-safe', 'Safe Circuit', '2026-11-22T01:00:00.000Z');
    // Pad label to ~150 KB
    const paddedSmall = {
      ...smallProj,
      schematic: {
        ...smallProj.schematic,
        components: [
          makeComponent(1, 'io_switch', 2, 2, 'A'.repeat(150_000), { defaultState: 1 }),
          ...smallProj.schematic.components.slice(1),
        ],
      },
    };
    store.put(paddedSmall);
    const snapshotIndexBefore = mem.getItem(LOCAL_STORAGE_INDEX_KEY);
    const snapshotProjBefore = mem.getItem(`${LOCAL_STORAGE_PROJECT_KEY_PREFIX}proj-safe`);

    // Attempt saving a ~5.1 MB project that overflows remaining 5 MiB quota
    const hugeBase = createEmptyProject(
      'proj-huge',
      'Oversized Project',
      '2026-11-22T02:00:00.000Z',
    );
    const hugeProj = {
      ...hugeBase,
      schematic: {
        components: [makeComponent(1, 'io_led', 0, 0, 'X'.repeat(5_100_000))],
        wires: [],
      },
    };

    let caught: unknown;
    try {
      store.put(hugeProj);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(QuotaExceededStorageError);
    const quotaErr = caught as QuotaExceededStorageError;
    expect(quotaErr.projectId).toBe('proj-huge');
    expect(quotaErr.payloadBytes).toBeGreaterThan(5_000_000);
    expect(quotaErr.estimatedLimitBytes).toBe(LOCAL_STORAGE_ESTIMATED_LIMIT_BYTES);
    expect(quotaErr.rollbackConfirmed).toBe(true);

    // Prior project and index remain 100% uncorrupted and oversized key is absent
    expect(mem.getItem(`${LOCAL_STORAGE_PROJECT_KEY_PREFIX}proj-huge`)).toBeNull();
    expect(mem.getItem(LOCAL_STORAGE_INDEX_KEY)).toBe(snapshotIndexBefore);
    expect(mem.getItem(`${LOCAL_STORAGE_PROJECT_KEY_PREFIX}proj-safe`)).toBe(snapshotProjBefore);
    expect(store.get('proj-safe')?.title).toBe('Safe Circuit');
  });

  it('rolls back partial multi-key writes when index write fails with code 22 or NS_ERROR_DOM_QUOTA_REACHED', () => {
    const existing = makeSampleProject('p-exist', 'Original Title', '2026-11-22T01:00:00.000Z');
    const mem = new MemoryStorage();
    const seedStore = new LocalStorageProjectStore({ storage: mem });
    seedStore.put(existing);

    const prevProjRaw = mem.getItem(`${LOCAL_STORAGE_PROJECT_KEY_PREFIX}p-exist`);
    const prevIndexRaw = mem.getItem(LOCAL_STORAGE_INDEX_KEY);

    // Case 1: Overwriting existing project fails on indexKey with legacy code 22
    let failMode: 'code22' | 'firefox' | null = 'code22';
    const intercepted = new MemoryStorage({
      onSetItem: (key) => {
        if (key === LOCAL_STORAGE_INDEX_KEY && failMode === 'code22') {
          throw { code: 22, message: 'Quota exceeded (code 22)' };
        }
        if (key === LOCAL_STORAGE_INDEX_KEY && failMode === 'firefox') {
          throw { name: 'NS_ERROR_DOM_QUOTA_REACHED', code: 1014 };
        }
      },
    });
    failMode = null;
    const store = new LocalStorageProjectStore({ storage: intercepted });
    store.put(existing);

    failMode = 'code22';
    expect(() =>
      store.put({
        ...existing,
        title: 'Corrupted New Title',
        updatedAt: '2026-11-22T02:00:00.000Z',
      }),
    ).toThrow(QuotaExceededStorageError);
    expect(intercepted.getItem(`${LOCAL_STORAGE_PROJECT_KEY_PREFIX}p-exist`)).toBe(prevProjRaw);
    expect(intercepted.getItem(LOCAL_STORAGE_INDEX_KEY)).toBe(prevIndexRaw);

    // Case 2: New project write fails on indexKey with Firefox NS_ERROR_DOM_QUOTA_REACHED (1014)
    failMode = 'firefox';
    const newProj = makeSampleProject('p-new', 'New Project', '2026-11-22T03:00:00.000Z');
    let caughtFirefox: unknown;
    try {
      store.put(newProj);
    } catch (err) {
      caughtFirefox = err;
    }
    expect(caughtFirefox).toBeInstanceOf(QuotaExceededStorageError);
    expect((caughtFirefox as QuotaExceededStorageError).rollbackConfirmed).toBe(true);
    expect(intercepted.getItem(`${LOCAL_STORAGE_PROJECT_KEY_PREFIX}p-new`)).toBeNull();
    expect(intercepted.getItem(LOCAL_STORAGE_INDEX_KEY)).toBe(prevIndexRaw);

    // Case 3: rename and duplicate also roll back atomically on quota failure
    expect(() => store.rename('p-exist', 'New Name')).toThrow(QuotaExceededStorageError);
    expect(() => store.duplicate('p-exist', { newId: 'p-dup' })).toThrow(QuotaExceededStorageError);
    expect(intercepted.getItem(`${LOCAL_STORAGE_PROJECT_KEY_PREFIX}p-dup`)).toBeNull();
    expect(intercepted.getItem(LOCAL_STORAGE_INDEX_KEY)).toBe(prevIndexRaw);
  });

  it('reports rollbackConfirmed: false truthfully if rollback itself throws', () => {
    const broken = new MemoryStorage({
      onSetItem: (key) => {
        if (key === LOCAL_STORAGE_INDEX_KEY) {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }
      },
    });
    const store = new LocalStorageProjectStore({ storage: broken });

    let caught: unknown;
    try {
      store.put(makeSampleProject('p-fail', 'Fail'));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(QuotaExceededStorageError);
    // prevIndexRaw was null so removeItem(indexKey) succeeded and rollbackConfirmed is true here.
    expect((caught as QuotaExceededStorageError).rollbackConfirmed).toBe(true);

    // Now simulate rollback getItem mismatch / throw
    const totallyBroken = {
      length: 0,
      key: () => null,
      getItem: () => null,
      setItem: () => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      },
      removeItem: () => {
        throw new Error('Cannot remove');
      },
      clear: () => undefined,
    };
    const brokenStore = new LocalStorageProjectStore({ storage: totallyBroken });
    let caughtBroken: unknown;
    try {
      brokenStore.put(makeSampleProject('p-broken', 'Broken'));
    } catch (err) {
      caughtBroken = err;
    }
    expect(caughtBroken).toBeInstanceOf(QuotaExceededStorageError);
    expect((caughtBroken as QuotaExceededStorageError).rollbackConfirmed).toBe(false);
  });

  it('rejects empty title on rename, missing project, and corrupt index/project JSON', () => {
    const mem = new MemoryStorage();
    const store = new LocalStorageProjectStore({ storage: mem });

    expect(() => store.rename('missing', '   ')).toThrow(StorageError);
    expect(() => store.rename('missing', 'Valid')).toThrow(StorageError);
    expect(() => store.duplicate('missing')).toThrow(StorageError);

    mem.setItem(LOCAL_STORAGE_INDEX_KEY, '{corrupt');
    expect(() => store.list()).toThrow(StorageError);

    mem.removeItem(LOCAL_STORAGE_INDEX_KEY);
    mem.setItem(`${LOCAL_STORAGE_PROJECT_KEY_PREFIX}bad`, '{not-json');
    expect(() => store.get('bad')).toThrow(StorageError);
  });

  it('preserves project payload when delete() fails due to corrupt index', () => {
    const mem = new MemoryStorage();
    const store = new LocalStorageProjectStore({ storage: mem });
    store.put(makeSampleProject('p-keep', 'Keep Me'));

    const projectKey = `${LOCAL_STORAGE_PROJECT_KEY_PREFIX}p-keep`;
    const beforeRaw = mem.getItem(projectKey);
    expect(beforeRaw).not.toBeNull();

    mem.setItem(LOCAL_STORAGE_INDEX_KEY, '{corrupt-index-json');

    expect(() => store.delete('p-keep')).toThrowError(StorageError);
    try {
      store.delete('p-keep');
    } catch (err) {
      expect((err as StorageError).code).toBe('CORRUPT_STORAGE_DATA');
    }

    expect(mem.getItem(projectKey)).toBe(beforeRaw);
  });

  it('rejects colliding explicit newId and retries auto-generated ID collisions in duplicate()', () => {
    const mem = new MemoryStorage();
    const store = new LocalStorageProjectStore({ storage: mem });

    store.put(makeSampleProject('p1', 'First', '2026-11-22T01:00:00.000Z'));
    store.put(makeSampleProject('p2', 'Second', '2026-11-22T02:00:00.000Z'));

    let explicitErr: unknown;
    try {
      store.duplicate('p1', { newId: 'p2' });
    } catch (err) {
      explicitErr = err;
    }
    expect(explicitErr).toBeInstanceOf(StorageError);
    expect((explicitErr as StorageError).code).toBe('INVALID_PROJECT_DATA');
    expect(store.get('p2')?.title).toBe('Second');

    vi.spyOn(globalThis.crypto, 'randomUUID')
      .mockReturnValueOnce('p2' as `${string}-${string}-${string}-${string}-${string}`)
      .mockReturnValueOnce('p1-ls-unique' as `${string}-${string}-${string}-${string}-${string}`);

    const dup = store.duplicate('p1', { nowIso: '2026-11-22T03:00:00.000Z' });
    expect(dup.id).toBe('p1-ls-unique');
    expect(store.get('p2')?.title).toBe('Second');
  });
});
