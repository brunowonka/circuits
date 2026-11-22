import type { CustomComponentTypeId, SubcircuitDefinition, SubcircuitId } from '../core';
import { type ImportBundleOptions, exportProjectBundle, importProjectBundle } from './bundle';
import {
  createDefaultId,
  sortProjectSummaries,
  summarizeProject,
  toPlainProjectDocument,
} from './codec';
import { IndexedDbProjectStore } from './indexedDbStore';
import { LocalStorageProjectStore, measureUtf8Bytes } from './localStorageStore';
import { PreferencesStore } from './preferences';
import {
  DEFAULT_STORAGE_BACKEND,
  type ProjectInput,
  type ProjectRecord,
  type ProjectSummary,
  QuotaExceededStorageError,
  type SaveResult,
  type StorageBackend,
  StorageError,
  type StorageLike,
  type UIPreferences,
} from './types';

export interface ProjectStorageServiceOptions {
  readonly localStorage?: StorageLike | null;
  readonly idbFactory?: IDBFactory | null;
  readonly defaultBackend?: StorageBackend;
  readonly localStorageLimitBytes?: number;
  readonly now?: () => string;
  readonly generateId?: () => string;
}

export class ProjectStorageService {
  private readonly indexedDbStore: IndexedDbProjectStore;
  private readonly localStorageStore: LocalStorageProjectStore;
  private readonly preferencesStore: PreferencesStore;
  private readonly fallbackDefaultBackend: StorageBackend;
  private readonly now: () => string;
  private readonly generateId: () => string;

  constructor(options?: ProjectStorageServiceOptions) {
    this.indexedDbStore = new IndexedDbProjectStore(
      options?.idbFactory !== undefined ? { idbFactory: options.idbFactory } : undefined,
    );
    this.localStorageStore = new LocalStorageProjectStore({
      ...(options?.localStorage !== undefined ? { storage: options.localStorage } : {}),
      ...(options?.localStorageLimitBytes !== undefined
        ? { estimatedLimitBytes: options.localStorageLimitBytes }
        : {}),
    });
    this.preferencesStore = new PreferencesStore(options?.localStorage);
    this.fallbackDefaultBackend = options?.defaultBackend ?? DEFAULT_STORAGE_BACKEND;
    this.now = options?.now ?? (() => new Date().toISOString());
    this.generateId = options?.generateId ?? createDefaultId;
  }

  private resolveDefaultBackend(): StorageBackend {
    if (this.preferencesStore.hasSaved()) {
      return this.preferencesStore.load().defaultBackend;
    }
    return this.fallbackDefaultBackend;
  }

  async listProjects(): Promise<readonly ProjectSummary[]> {
    const results: ProjectSummary[] = [];

    try {
      const idbSummaries = await this.indexedDbStore.list();
      results.push(...idbSummaries);
    } catch (err) {
      if (
        !(
          err instanceof StorageError &&
          (err.code === 'INDEXEDDB_UNAVAILABLE' || err.code === 'INDEXEDDB_ERROR')
        )
      ) {
        throw err;
      }
    }

    try {
      const lsSummaries = this.localStorageStore.list();
      results.push(...lsSummaries);
    } catch (err) {
      if (!(err instanceof StorageError && err.code === 'STORAGE_UNAVAILABLE')) {
        throw err;
      }
    }

    return sortProjectSummaries(results);
  }

  async loadProject(id: string, backend?: StorageBackend): Promise<ProjectRecord | null> {
    if (backend === 'indexeddb') {
      return this.indexedDbStore.get(id);
    }
    if (backend === 'localstorage') {
      return this.localStorageStore.get(id);
    }

    const primary = this.resolveDefaultBackend();
    const secondary: StorageBackend = primary === 'indexeddb' ? 'localstorage' : 'indexeddb';

    const tryLoad = async (
      target: StorageBackend,
    ): Promise<{ readonly available: boolean; readonly record: ProjectRecord | null }> => {
      try {
        const record =
          target === 'indexeddb'
            ? await this.indexedDbStore.get(id)
            : this.localStorageStore.get(id);
        return { available: true, record };
      } catch (err) {
        if (
          err instanceof StorageError &&
          (err.code === 'INDEXEDDB_UNAVAILABLE' ||
            err.code === 'INDEXEDDB_ERROR' ||
            err.code === 'STORAGE_UNAVAILABLE')
        ) {
          return { available: false, record: null };
        }
        throw err;
      }
    };

    const first = await tryLoad(primary);
    if (first.record !== null) {
      return first.record;
    }
    const second = await tryLoad(secondary);
    if (second.record !== null) {
      return second.record;
    }
    if (!first.available && !second.available) {
      throw new StorageError(
        'STORAGE_UNAVAILABLE',
        'Neither IndexedDB nor localStorage is available.',
      );
    }
    return null;
  }

  async saveProject(project: ProjectInput, backend?: StorageBackend): Promise<SaveResult> {
    const projectBackend =
      'backend' in project &&
      (project.backend === 'indexeddb' || project.backend === 'localstorage')
        ? project.backend
        : undefined;
    const targetBackend = backend ?? projectBackend ?? this.resolveDefaultBackend();

    const plain = toPlainProjectDocument(project);
    const stamped = {
      ...plain,
      updatedAt: this.now(),
    };

    if (targetBackend === 'indexeddb') {
      const saved = await this.indexedDbStore.put(stamped);
      const summary = summarizeProject(saved, 'indexeddb');
      const payloadBytes = measureUtf8Bytes(JSON.stringify(toPlainProjectDocument(saved)));
      return {
        ok: true,
        project: saved,
        summary,
        backend: 'indexeddb',
        payloadBytes,
        estimatedUsedBytes: payloadBytes,
      };
    }

    try {
      const writeResult = this.localStorageStore.putWithMetrics(stamped);
      return {
        ok: true,
        project: writeResult.project,
        summary: writeResult.summary,
        backend: 'localstorage',
        payloadBytes: writeResult.payloadBytes,
        estimatedUsedBytes: writeResult.estimatedUsedBytes,
      };
    } catch (err) {
      if (err instanceof QuotaExceededStorageError) {
        return {
          ok: false,
          error: err,
        };
      }
      throw err;
    }
  }

  async deleteProject(id: string, backend: StorageBackend): Promise<void> {
    if (backend === 'indexeddb') {
      await this.indexedDbStore.delete(id);
      return;
    }
    this.localStorageStore.delete(id);
  }

  async renameProject(id: string, backend: StorageBackend, title: string): Promise<ProjectRecord> {
    if (backend === 'indexeddb') {
      return this.indexedDbStore.rename(id, title, this.now());
    }
    return this.localStorageStore.rename(id, title, this.now());
  }

  async duplicateProject(id: string, backend: StorageBackend): Promise<ProjectRecord> {
    const existingSummaries =
      backend === 'indexeddb' ? await this.indexedDbStore.list() : this.localStorageStore.list();
    const existingIds = new Set(existingSummaries.map((s) => s.id));
    let newId = this.generateId();
    for (let attempt = 0; attempt < 1024; attempt++) {
      if (newId.trim().length > 0 && !existingIds.has(newId)) {
        break;
      }
      newId = this.generateId();
    }
    if (newId.trim().length === 0 || existingIds.has(newId)) {
      newId = `${this.generateId()}-${Date.now().toString(36)}`;
    }
    const options = {
      newId,
      nowIso: this.now(),
    };
    if (backend === 'indexeddb') {
      return this.indexedDbStore.duplicate(id, options);
    }
    return this.localStorageStore.duplicate(id, options);
  }

  exportBundle(
    project: ProjectInput,
    resolveCustomIc: (typeId: string) => SubcircuitDefinition | undefined,
  ): string {
    return exportProjectBundle(project, resolveCustomIc, {
      exportedAt: this.now(),
    });
  }

  importBundle(jsonText: string, options?: ImportBundleOptions): ProjectRecord {
    return importProjectBundle(jsonText, {
      backend: this.resolveDefaultBackend(),
      generateId: this.generateId,
      now: this.now,
      ...options,
    });
  }

  async importBundleToBackend(jsonText: string, backend?: StorageBackend): Promise<ProjectRecord> {
    const targetBackend = backend ?? this.resolveDefaultBackend();
    const secondaryBackend: StorageBackend =
      targetBackend === 'indexeddb' ? 'localstorage' : 'indexeddb';

    const listBackendSummaries = async (
      sourceBackend: StorageBackend,
    ): Promise<readonly ProjectSummary[]> => {
      try {
        return sourceBackend === 'indexeddb'
          ? await this.indexedDbStore.list()
          : this.localStorageStore.list();
      } catch (err) {
        if (
          sourceBackend !== targetBackend &&
          err instanceof StorageError &&
          (err.code === 'INDEXEDDB_UNAVAILABLE' ||
            err.code === 'INDEXEDDB_ERROR' ||
            err.code === 'STORAGE_UNAVAILABLE' ||
            err.code === 'CORRUPT_STORAGE_DATA')
        ) {
          return [];
        }
        throw err;
      }
    };

    const summaries = [
      ...(await listBackendSummaries(targetBackend)),
      ...(await listBackendSummaries(secondaryBackend)),
    ];
    const existingProjectIds = new Set<string>();
    const existingProjectTitles = new Set<string>();
    const existingCustomIcTypeIds = new Set<CustomComponentTypeId>();
    const existingSubcircuitIds = new Set<SubcircuitId>();

    for (const summary of summaries) {
      existingProjectIds.add(summary.id);
      existingProjectTitles.add(summary.title);
      if (summary.customIcCount > 0) {
        try {
          const record = await this.loadProject(summary.id, summary.backend);
          if (record !== null) {
            for (const ic of record.customIcs) {
              existingCustomIcTypeIds.add(ic.typeId);
              existingSubcircuitIds.add(ic.id);
            }
          }
        } catch (err) {
          if (
            err instanceof StorageError &&
            (err.code === 'INVALID_PROJECT_DATA' ||
              err.code === 'CORRUPT_STORAGE_DATA' ||
              (summary.backend !== targetBackend &&
                (err.code === 'INDEXEDDB_UNAVAILABLE' ||
                  err.code === 'INDEXEDDB_ERROR' ||
                  err.code === 'STORAGE_UNAVAILABLE')))
          ) {
            continue;
          }
          throw err;
        }
      }
    }

    const imported = importProjectBundle(jsonText, {
      backend: targetBackend,
      existingProjectIds,
      existingProjectTitles,
      existingCustomIcTypeIds,
      existingSubcircuitIds,
      generateId: this.generateId,
      now: this.now,
    });

    const saveResult = await this.saveProject(imported, targetBackend);
    if (!saveResult.ok) {
      throw saveResult.error;
    }
    return saveResult.project;
  }

  loadPreferences(): UIPreferences {
    return this.preferencesStore.load();
  }

  savePreferences(prefs: UIPreferences): void {
    this.preferencesStore.save(prefs);
  }

  estimateLocalStorageUsageBytes(): number {
    return this.localStorageStore.estimateUsageBytes();
  }

  getLocalStorageQuotaBytes(): number {
    return this.localStorageStore.estimatedLimitBytes;
  }

  close(): void {
    this.indexedDbStore.close();
  }
}

export function createProjectStorageService(
  options?: ProjectStorageServiceOptions,
): ProjectStorageService {
  return new ProjectStorageService(options);
}
