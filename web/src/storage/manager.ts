import type { CustomComponentTypeId, SubcircuitDefinition, SubcircuitId } from '../core';
import { type ImportBundleOptions, exportProjectBundle, importProjectBundle } from './bundle';
import {
  createDefaultId,
  measureUtf8Bytes,
  summarizeProject,
  toPlainProjectDocument,
} from './codec';
import { IndexedDbProjectStore } from './indexedDbStore';
import { PreferencesStore } from './preferences';
import {
  type ProjectInput,
  type ProjectRecord,
  type ProjectSummary,
  type SaveResult,
  StorageError,
  type StorageLike,
  type UIPreferences,
} from './types';

export interface ProjectStorageServiceOptions {
  readonly localStorage?: StorageLike | null;
  readonly idbFactory?: IDBFactory | null;
  readonly now?: () => string;
  readonly generateId?: () => string;
}

export class ProjectStorageService {
  private readonly indexedDbStore: IndexedDbProjectStore;
  private readonly preferencesStore: PreferencesStore;
  private readonly now: () => string;
  private readonly generateId: () => string;

  constructor(options?: ProjectStorageServiceOptions) {
    this.indexedDbStore = new IndexedDbProjectStore(
      options?.idbFactory !== undefined ? { idbFactory: options.idbFactory } : undefined,
    );
    this.preferencesStore = new PreferencesStore(options?.localStorage);
    this.now = options?.now ?? (() => new Date().toISOString());
    this.generateId = options?.generateId ?? createDefaultId;
  }

  async listProjects(): Promise<readonly ProjectSummary[]> {
    return this.indexedDbStore.list();
  }

  async loadProject(id: string): Promise<ProjectRecord | null> {
    return this.indexedDbStore.get(id);
  }

  async saveProject(project: ProjectInput): Promise<SaveResult> {
    const plain = toPlainProjectDocument(project);
    const stamped = {
      ...plain,
      updatedAt: this.now(),
    };

    const saved = await this.indexedDbStore.put(stamped);
    const summary = summarizeProject(saved);
    const payloadBytes = measureUtf8Bytes(JSON.stringify(toPlainProjectDocument(saved)));
    return {
      ok: true,
      project: saved,
      summary,
      payloadBytes,
    };
  }

  async deleteProject(id: string): Promise<void> {
    await this.indexedDbStore.delete(id);
  }

  async renameProject(id: string, title: string): Promise<ProjectRecord> {
    return this.indexedDbStore.rename(id, title, this.now());
  }

  async duplicateProject(id: string): Promise<ProjectRecord> {
    const existingSummaries = await this.indexedDbStore.list();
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
    return this.indexedDbStore.duplicate(id, {
      newId,
      nowIso: this.now(),
    });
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
      generateId: this.generateId,
      now: this.now,
      ...options,
    });
  }

  async importBundleToIndexedDb(jsonText: string): Promise<ProjectRecord> {
    const summaries = await this.indexedDbStore.list();
    const existingProjectIds = new Set<string>();
    const existingProjectTitles = new Set<string>();
    const existingCustomIcTypeIds = new Set<CustomComponentTypeId>();
    const existingSubcircuitIds = new Set<SubcircuitId>();

    for (const summary of summaries) {
      existingProjectIds.add(summary.id);
      existingProjectTitles.add(summary.title);
      if (summary.customIcCount > 0) {
        try {
          const record = await this.loadProject(summary.id);
          if (record !== null) {
            for (const ic of record.customIcs) {
              existingCustomIcTypeIds.add(ic.typeId);
              existingSubcircuitIds.add(ic.id);
            }
          }
        } catch (err) {
          if (err instanceof StorageError && err.code === 'INVALID_PROJECT_DATA') {
            continue;
          }
          throw err;
        }
      }
    }

    const imported = importProjectBundle(jsonText, {
      existingProjectIds,
      existingProjectTitles,
      existingCustomIcTypeIds,
      existingSubcircuitIds,
      generateId: this.generateId,
      now: this.now,
    });

    const saveResult = await this.saveProject(imported);
    return saveResult.project;
  }

  loadPreferences(): UIPreferences {
    return this.preferencesStore.load();
  }

  savePreferences(prefs: UIPreferences): void {
    this.preferencesStore.save(prefs);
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
