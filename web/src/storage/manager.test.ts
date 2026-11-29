import { describe, expect, it } from 'vitest';
import { createEmptyProject } from '../core';
import {
  DEFAULT_UI_PREFERENCES,
  ProjectStorageService,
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
  it('persists projects exclusively in IndexedDB and supports CRUD, listProjects, rename, duplicate, delete, and UI preferences', async () => {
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

    const p1 = makeSampleProject('p-idb-1', 'IDB Circuit 1');
    const save1 = await service.saveProject(p1);
    expect(save1.ok).toBe(true);
    expect(save1.project.id).toBe('p-idb-1');
    expect(save1.summary.id).toBe('p-idb-1');
    expect(save1.payloadBytes).toBeGreaterThan(0);

    const p2 = makeSampleProject('p-idb-2', 'IDB Circuit 2');
    const save2 = await service.saveProject(p2);
    expect(save2.ok).toBe(true);

    // Saving projects must never write project keys into localStorage.
    expect(memLs.length).toBe(0);

    const listed = await service.listProjects();
    expect(listed.map((s) => s.id)).toEqual(['p-idb-2', 'p-idb-1']);

    expect((await service.loadProject('p-idb-1'))?.title).toBe('IDB Circuit 1');
    expect(await service.loadProject('missing')).toBeNull();

    // rename & duplicate
    const renamed = await service.renameProject('p-idb-1', 'IDB Renamed');
    expect(renamed.title).toBe('IDB Renamed');
    const duplicated = await service.duplicateProject('p-idb-2');
    expect(duplicated.id).toBe('gen-1');
    expect(duplicated.title).toBe('IDB Circuit 2 (Copy)');

    await service.deleteProject('gen-1');
    expect(await service.loadProject('gen-1')).toBeNull();

    service.savePreferences({
      ...DEFAULT_UI_PREFERENCES,
      gridVisible: false,
      zoomPercent: 150,
    });
    expect(service.loadPreferences()).toEqual({
      gridVisible: false,
      snapToGrid: true,
      paletteCollapsed: false,
      zoomPercent: 150,
      pinnedEnabled: true,
    });

    service.close();
  });

  it('saves multi-megabyte projects directly in IndexedDB and round-trips .json bundles', async () => {
    const memLs = new MemoryStorage({ maxBytes: 1024 });
    const memIdb = new MemoryIDBFactory();
    const service = new ProjectStorageService({
      localStorage: memLs,
      idbFactory: memIdb,
      now: () => '2026-11-22T12:00:00.000Z',
    });

    const largeBase = createEmptyProject('large-idb', 'Large Circuit');
    const large = {
      ...largeBase,
      schematic: {
        components: [makeComponent(1, 'io_led', 0, 0, 'L'.repeat(250_000))],
        wires: [],
      },
    };

    const saveRes = await service.saveProject(large);
    expect(saveRes.ok).toBe(true);
    expect(saveRes.payloadBytes).toBeGreaterThan(250_000);
    expect((await service.loadProject('large-idb'))?.title).toBe('Large Circuit');

    const bundleJson = service.exportBundle(large, () => undefined);
    const reimported = service.importBundle(bundleJson);
    expect(reimported.title).toBe('Large Circuit');
    expect(reimported.schematic.components[0]?.label.length).toBe(250_000);

    service.close();
  });

  it('supports importBundleToIndexedDb with automatic conflict resolution across stored projects', async () => {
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

    await service.saveProject(orig);
    const bundleText = service.exportBundle(orig, (t) =>
      t === halfAdder.typeId ? halfAdder : undefined,
    );

    const imported = await service.importBundleToIndexedDb(bundleText);
    expect(imported.id).not.toBe('proj-ha');
    expect(imported.title).toBe('Half Adder Demo (Imported)');
    expect(imported.customIcs[0]?.typeId).toBe('custom_half_adder_2');
    expect(imported.schematic.components[0]?.typeId).toBe('custom_half_adder_2');

    const all = await service.listProjects();
    expect(all.length).toBe(2);

    service.close();
  });

  it('surfaces INDEXEDDB_ERROR cleanly without falling back to localStorage', async () => {
    const memLs = new MemoryStorage();
    const blockedIdb = {
      open: () => {
        throw new DOMException('IndexedDB blocked in private mode', 'SecurityError');
      },
    } as unknown as IDBFactory;

    const service = new ProjectStorageService({
      localStorage: memLs,
      idbFactory: blockedIdb,
      now: () => '2026-11-22T18:00:00.000Z',
    });

    const proj = makeSampleProject('blocked-proj', 'Blocked Project');
    await expect(service.listProjects()).rejects.toMatchObject({
      name: 'StorageError',
      code: 'INDEXEDDB_ERROR',
    });
    await expect(service.loadProject('blocked-proj')).rejects.toMatchObject({
      name: 'StorageError',
      code: 'INDEXEDDB_ERROR',
    });
    await expect(service.saveProject(proj)).rejects.toMatchObject({
      name: 'StorageError',
      code: 'INDEXEDDB_ERROR',
    });
    const bundleJson = service.exportBundle(proj, (t) =>
      t === 'custom_half_adder' ? makeHalfAdderIc() : undefined,
    );
    await expect(service.importBundleToIndexedDb(bundleJson)).rejects.toMatchObject({
      name: 'StorageError',
      code: 'INDEXEDDB_ERROR',
    });

    service.close();
  });

  it('imports bundle into IndexedDB cleanly even when unrelated localStorage keys are corrupt', async () => {
    const memLs = new MemoryStorage();
    memLs.setItem('circuits:ui-preferences:v1', '{corrupt-prefs');
    memLs.setItem('unrelated-legacy-key', '{corrupt-json');
    const memIdb = new MemoryIDBFactory();

    const service = new ProjectStorageService({
      localStorage: memLs,
      idbFactory: memIdb,
      now: () => '2026-11-22T19:00:00.000Z',
    });

    expect(service.loadPreferences()).toEqual(DEFAULT_UI_PREFERENCES);

    const proj = makeSampleProject('p-idb-target', 'IDB Target');
    const bundleJson = service.exportBundle(proj, (t) =>
      t === 'custom_half_adder' ? makeHalfAdderIc() : undefined,
    );
    const imported = await service.importBundleToIndexedDb(bundleJson);
    expect(imported.id).toBe('p-idb-target');
    expect((await service.loadProject(imported.id))?.title).toBe('IDB Target');

    service.close();
  });
});
