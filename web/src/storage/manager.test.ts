import { describe, expect, it } from 'vitest';
import { createEmptyProject } from '../core';
import {
  DEFAULT_UI_PREFERENCES,
  LOCAL_STORAGE_ESTIMATED_LIMIT_BYTES,
  LOCAL_STORAGE_INDEX_KEY,
  LOCAL_STORAGE_PROJECT_KEY_PREFIX,
  ProjectStorageService,
  QuotaExceededStorageError,
  StorageError,
  createProjectStorageService,
} from './index';
import {
  MemoryIDBFactory,
  MemoryStorage,
  makeComponent,
  makeHalfAdderIc,
  makeSampleProject,
} from './storageTestHelpers';

describe('storage/manager (ProjectStorageService)', () => {
  it('defaults to indexeddb, aggregates listProjects across both backends, and routes load/rename/duplicate/delete', async () => {
    let seq = 1;
    let tick = 1;
    const memLs = new MemoryStorage();
    const memIdb = new MemoryIDBFactory();
    const service = createProjectStorageService({
      localStorage: memLs,
      idbFactory: memIdb,
      generateId: () => `gen-${seq++}`,
      now: () => `2026-11-22T00:00:0${tick++}.000Z`,
    });

    expect(service.loadPreferences()).toEqual(DEFAULT_UI_PREFERENCES);
    expect(service.getLocalStorageQuotaBytes()).toBe(LOCAL_STORAGE_ESTIMATED_LIMIT_BYTES);

    const pIdb = makeSampleProject('p-idb', 'IDB Circuit');
    const saveIdb = await service.saveProject(pIdb);
    expect(saveIdb.ok).toBe(true);
    if (saveIdb.ok) {
      expect(saveIdb.backend).toBe('indexeddb');
      expect(saveIdb.project.backend).toBe('indexeddb');
    }

    const pLs = makeSampleProject('p-ls', 'LS Circuit');
    const saveLs = await service.saveProject(pLs, 'localstorage');
    expect(saveLs.ok).toBe(true);
    if (saveLs.ok) {
      expect(saveLs.backend).toBe('localstorage');
      expect(saveLs.estimatedUsedBytes).toBeGreaterThan(0);
    }
    expect(service.estimateLocalStorageUsageBytes()).toBeGreaterThan(0);

    const listed = await service.listProjects();
    expect(listed.map((s) => `${s.id}:${s.backend}`)).toEqual([
      'p-ls:localstorage',
      'p-idb:indexeddb',
    ]);

    // loadProject without backend falls back across backends
    expect((await service.loadProject('p-ls'))?.backend).toBe('localstorage');
    expect(await service.loadProject('p-ls', 'indexeddb')).toBeNull();

    // rename & duplicate
    const renamed = await service.renameProject('p-idb', 'indexeddb', 'IDB Renamed');
    expect(renamed.title).toBe('IDB Renamed');
    const duplicated = await service.duplicateProject('p-ls', 'localstorage');
    expect(duplicated.id).toBe('gen-1');
    expect(duplicated.title).toBe('LS Circuit (Copy)');

    await service.deleteProject('gen-1', 'localstorage');
    expect(await service.loadProject('gen-1', 'localstorage')).toBeNull();

    service.close();
  });

  it('recovers from localStorage ~5MB quota overflow into IndexedDB and updates preferences (Modal 03C flow)', async () => {
    const memLs = new MemoryStorage({ maxBytes: LOCAL_STORAGE_ESTIMATED_LIMIT_BYTES });
    const memIdb = new MemoryIDBFactory();
    const service = new ProjectStorageService({
      localStorage: memLs,
      idbFactory: memIdb,
      now: () => '2026-11-22T12:00:00.000Z',
    });

    // User switches default backend to localStorage
    service.savePreferences({
      ...DEFAULT_UI_PREFERENCES,
      defaultBackend: 'localstorage',
    });

    const existing = makeSampleProject('existing-ls', 'Existing Safe');
    const existingRes = await service.saveProject(existing);
    expect(existingRes.ok).toBe(true);

    // Oversized project fails saveProject with { ok: false, error: QuotaExceededStorageError }
    const hugeBase = createEmptyProject('huge-ls', 'Huge Circuit');
    const huge = {
      ...hugeBase,
      schematic: {
        components: [makeComponent(1, 'io_led', 0, 0, 'L'.repeat(5_300_000))],
        wires: [],
      },
    };

    const failRes = await service.saveProject(huge);
    expect(failRes.ok).toBe(false);
    if (!failRes.ok) {
      expect(failRes.error).toBeInstanceOf(QuotaExceededStorageError);
      expect(failRes.error.rollbackConfirmed).toBe(true);
    }

    // Existing project in localStorage remains intact
    expect((await service.loadProject('existing-ls', 'localstorage'))?.title).toBe('Existing Safe');

    // Modal 03C Option 1: Switch & Save to IndexedDB + update defaultBackend preference
    const fallbackSave = await service.saveProject(huge, 'indexeddb');
    expect(fallbackSave.ok).toBe(true);
    service.savePreferences({
      ...service.loadPreferences(),
      defaultBackend: 'indexeddb',
    });
    expect(service.loadPreferences().defaultBackend).toBe('indexeddb');

    // Modal 03C Option 2: Export .json bundle
    const bundleJson = service.exportBundle(huge, () => undefined);
    const reimported = service.importBundle(bundleJson);
    expect(reimported.title).toBe('Huge Circuit');

    service.close();
  });

  it('supports importBundleToBackend with automatic conflict resolution across stored projects', async () => {
    let seq = 1;
    const memLs = new MemoryStorage();
    const memIdb = new MemoryIDBFactory();
    const service = new ProjectStorageService({
      localStorage: memLs,
      idbFactory: memIdb,
      generateId: () => `imp-${seq++}`,
      now: () => '2026-11-22T15:00:00.000Z',
    });

    const halfAdder = makeHalfAdderIc();
    const base = createEmptyProject('proj-ha', 'Half Adder Demo');
    const orig = {
      ...base,
      schematic: {
        components: [makeComponent(1, 'custom_half_adder', 2, 2)],
        wires: [],
      },
      customIcs: [halfAdder],
    };

    await service.saveProject(orig, 'indexeddb');
    const bundleText = service.exportBundle(orig, (t) =>
      t === halfAdder.typeId ? halfAdder : undefined,
    );

    const imported = await service.importBundleToBackend(bundleText, 'indexeddb');
    expect(imported.id).not.toBe('proj-ha');
    expect(imported.title).toBe('Half Adder Demo (Imported)');
    expect(imported.customIcs[0]?.typeId).toBe('custom_half_adder_2');
    expect(imported.schematic.components[0]?.typeId).toBe('custom_half_adder_2');

    const all = await service.listProjects();
    expect(all.length).toBe(2);

    service.close();
  });

  it('degrades gracefully on INDEXEDDB_ERROR (SecurityError) for listProjects, omitted-backend loadProject, and importBundleToBackend', async () => {
    const memLs = new MemoryStorage();
    const blockedIdb = {
      open: () => {
        throw new DOMException('IndexedDB blocked in private mode', 'SecurityError');
      },
    } as unknown as IDBFactory;

    let seq = 1;
    const service = new ProjectStorageService({
      localStorage: memLs,
      idbFactory: blockedIdb,
      generateId: () => `ls-imp-${seq++}`,
      now: () => '2026-11-22T18:00:00.000Z',
    });

    const baseProject = makeSampleProject('ls-only', 'LocalStorage Project');
    const lsProject = {
      ...baseProject,
      schematic: {
        ...baseProject.schematic,
        components: [
          ...baseProject.schematic.components,
          makeComponent(4, 'custom_half_adder', 14, 2),
        ],
      },
    };
    const saveRes = await service.saveProject(lsProject, 'localstorage');
    expect(saveRes.ok).toBe(true);

    // listProjects() returns localStorage projects instead of rejecting with INDEXEDDB_ERROR
    const listed = await service.listProjects();
    expect(listed.map((s) => s.id)).toEqual(['ls-only']);

    // loadProject(id) with omitted backend falls back to localStorage
    const loadedFallback = await service.loadProject('ls-only');
    expect(loadedFallback?.id).toBe('ls-only');
    expect(loadedFallback?.backend).toBe('localstorage');
    expect(await service.loadProject('missing-id')).toBeNull();

    // Explicit backend: 'indexeddb' still surfaces INDEXEDDB_ERROR
    await expect(service.loadProject('ls-only', 'indexeddb')).rejects.toMatchObject({
      name: 'StorageError',
      code: 'INDEXEDDB_ERROR',
    });

    // Seed a corrupt project entry with customIcCount: 1 in localStorage index
    const currentIndex = JSON.parse(memLs.getItem(LOCAL_STORAGE_INDEX_KEY) ?? '[]') as Record<
      string,
      unknown
    >[];
    currentIndex.push({
      id: 'corrupt-ic-proj',
      title: 'Corrupt IC Project',
      createdAt: '2026-11-22T00:00:00.000Z',
      updatedAt: '2026-11-22T00:00:00.000Z',
      componentCount: 0,
      wireCount: 0,
      customIcCount: 1,
    });
    memLs.setItem(LOCAL_STORAGE_INDEX_KEY, JSON.stringify(currentIndex));
    memLs.setItem(`${LOCAL_STORAGE_PROJECT_KEY_PREFIX}corrupt-ic-proj`, '{corrupt-payload');

    // Exporting and importing a bundle into localStorage must ignore both blocked IDB and the corrupt entry
    const bundleJson = service.exportBundle(lsProject, (t) =>
      t === 'custom_half_adder' ? makeHalfAdderIc() : undefined,
    );
    const imported = await service.importBundleToBackend(bundleJson, 'localstorage');
    expect(imported.backend).toBe('localstorage');
    expect(imported.title).toBe('LocalStorage Project (Imported)');
    expect(imported.customIcs[0]?.typeId).toBe('custom_half_adder_2');

    service.close();
  });

  it('imports bundle into indexeddb even when secondary localStorage has a corrupt index', async () => {
    const memLs = new MemoryStorage();
    memLs.setItem(LOCAL_STORAGE_INDEX_KEY, '{corrupt-ls-index');
    const memIdb = new MemoryIDBFactory();

    const service = new ProjectStorageService({
      localStorage: memLs,
      idbFactory: memIdb,
      now: () => '2026-11-22T19:00:00.000Z',
    });

    const proj = makeSampleProject('p-idb-target', 'IDB Target');
    const bundleJson = service.exportBundle(proj, (t) =>
      t === 'custom_half_adder' ? makeHalfAdderIc() : undefined,
    );
    const imported = await service.importBundleToBackend(bundleJson, 'indexeddb');
    expect(imported.backend).toBe('indexeddb');
    expect((await service.loadProject(imported.id, 'indexeddb'))?.title).toBe('IDB Target');

    service.close();
  });
});
