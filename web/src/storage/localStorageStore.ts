import type { ProjectDocument } from '../core';
import {
  createDefaultId,
  deriveCopyTitle,
  isPlainObject,
  parseProjectDocument,
  sortProjectSummaries,
  summarizeProject,
  toPlainProjectDocument,
} from './codec';
import { getDefaultLocalStorage } from './preferences';
import {
  LOCAL_STORAGE_ESTIMATED_LIMIT_BYTES,
  type ProjectInput,
  type ProjectRecord,
  type ProjectSummary,
  QuotaExceededStorageError,
  StorageError,
  type StorageLike,
} from './types';

export const LOCAL_STORAGE_INDEX_KEY = 'circuits:v1:projects-index' as const;
export const LOCAL_STORAGE_PROJECT_KEY_PREFIX = 'circuits:v1:project:' as const;

const UTF8_ENCODER = new TextEncoder();

export function measureUtf8Bytes(text: string): number {
  return UTF8_ENCODER.encode(text).byteLength;
}

export function isQuotaExceededError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) {
    return false;
  }
  const candidate = err as { readonly name?: unknown; readonly code?: unknown };
  return (
    candidate.name === 'QuotaExceededError' ||
    candidate.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    candidate.code === 22 ||
    candidate.code === 1014
  );
}

interface StoredIndexEntry {
  readonly id: string;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly componentCount: number;
  readonly wireCount: number;
  readonly customIcCount: number;
}

function toProjectKey(id: string): string {
  if (typeof id !== 'string' || id.trim().length === 0) {
    throw new StorageError('INVALID_PROJECT_DATA', 'Project id must be a non-empty string.');
  }
  return `${LOCAL_STORAGE_PROJECT_KEY_PREFIX}${id}`;
}

function parseIndexEntry(raw: unknown): StoredIndexEntry | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  if (
    typeof raw.id !== 'string' ||
    raw.id.trim().length === 0 ||
    typeof raw.title !== 'string' ||
    raw.title.trim().length === 0 ||
    typeof raw.createdAt !== 'string' ||
    typeof raw.updatedAt !== 'string' ||
    typeof raw.componentCount !== 'number' ||
    !Number.isSafeInteger(raw.componentCount) ||
    raw.componentCount < 0 ||
    typeof raw.wireCount !== 'number' ||
    !Number.isSafeInteger(raw.wireCount) ||
    raw.wireCount < 0 ||
    typeof raw.customIcCount !== 'number' ||
    !Number.isSafeInteger(raw.customIcCount) ||
    raw.customIcCount < 0
  ) {
    return null;
  }
  return {
    id: raw.id,
    title: raw.title,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    componentCount: raw.componentCount,
    wireCount: raw.wireCount,
    customIcCount: raw.customIcCount,
  };
}

function toStoredIndexEntry(summary: ProjectSummary): StoredIndexEntry {
  return {
    id: summary.id,
    title: summary.title,
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
    componentCount: summary.componentCount,
    wireCount: summary.wireCount,
    customIcCount: summary.customIcCount,
  };
}

export interface LocalStorageWriteResult {
  readonly project: ProjectRecord;
  readonly summary: ProjectSummary;
  readonly payloadBytes: number;
  readonly estimatedUsedBytes: number;
}

export interface LocalStorageProjectStoreOptions {
  readonly storage?: StorageLike | null;
  readonly indexKey?: string;
  readonly estimatedLimitBytes?: number;
}

export class LocalStorageProjectStore {
  private readonly storage: StorageLike | null;
  private readonly indexKey: string;
  readonly estimatedLimitBytes: number;

  constructor(options?: LocalStorageProjectStoreOptions) {
    this.storage = options?.storage === undefined ? getDefaultLocalStorage() : options.storage;
    this.indexKey = options?.indexKey ?? LOCAL_STORAGE_INDEX_KEY;
    this.estimatedLimitBytes = options?.estimatedLimitBytes ?? LOCAL_STORAGE_ESTIMATED_LIMIT_BYTES;
  }

  private requireStorage(): StorageLike {
    if (this.storage === null) {
      throw new StorageError('STORAGE_UNAVAILABLE', 'localStorage is not available.');
    }
    return this.storage;
  }

  estimateUsageBytes(): number {
    if (this.storage === null) {
      return 0;
    }
    let total = 0;
    try {
      const len = this.storage.length;
      for (let i = 0; i < len; i++) {
        const key = this.storage.key(i);
        if (key === null) {
          continue;
        }
        const value = this.storage.getItem(key);
        total += measureUtf8Bytes(key) + (value !== null ? measureUtf8Bytes(value) : 0);
      }
    } catch {
      return total;
    }
    return total;
  }

  private parseIndexRaw(raw: string | null): StoredIndexEntry[] {
    if (raw === null) {
      return [];
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new StorageError(
        'CORRUPT_STORAGE_DATA',
        'localStorage projects index is invalid JSON.',
        {
          cause: err,
        },
      );
    }
    if (!Array.isArray(parsed)) {
      throw new StorageError(
        'CORRUPT_STORAGE_DATA',
        'localStorage projects index must be a JSON array.',
      );
    }
    const entries: StoredIndexEntry[] = [];
    for (const item of parsed) {
      const entry = parseIndexEntry(item);
      if (entry === null) {
        throw new StorageError(
          'CORRUPT_STORAGE_DATA',
          'localStorage projects index contains a malformed entry.',
        );
      }
      entries.push(entry);
    }
    return entries;
  }

  list(): readonly ProjectSummary[] {
    const storage = this.requireStorage();
    const entries = this.parseIndexRaw(storage.getItem(this.indexKey));
    const summaries: ProjectSummary[] = entries.map((entry) => ({
      ...entry,
      backend: 'localstorage',
    }));
    return sortProjectSummaries(summaries);
  }

  get(id: string): ProjectRecord | null {
    const storage = this.requireStorage();
    if (typeof id !== 'string' || id.trim().length === 0) {
      return null;
    }
    const key = toProjectKey(id);
    const raw = storage.getItem(key);
    if (raw === null) {
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new StorageError(
        'INVALID_PROJECT_DATA',
        `Project "${id}" in localStorage contains invalid JSON.`,
        { cause: err },
      );
    }
    const doc = parseProjectDocument(parsed);
    return { ...doc, backend: 'localstorage' };
  }

  putWithMetrics(project: ProjectInput): LocalStorageWriteResult {
    const plainDoc = toPlainProjectDocument(project);
    return this.writeAtomically(plainDoc);
  }

  put(project: ProjectInput): ProjectRecord {
    return this.putWithMetrics(project).project;
  }

  delete(id: string): void {
    const storage = this.requireStorage();
    if (typeof id !== 'string' || id.trim().length === 0) {
      return;
    }
    const key = toProjectKey(id);
    const rawIndex = storage.getItem(this.indexKey);
    const entries = this.parseIndexRaw(rawIndex);
    storage.removeItem(key);
    if (rawIndex === null) {
      return;
    }
    const remaining = entries.filter((entry) => entry.id !== id);
    if (remaining.length === 0) {
      storage.removeItem(this.indexKey);
    } else {
      storage.setItem(this.indexKey, JSON.stringify(remaining));
    }
  }

  rename(id: string, title: string, updatedAt: string = new Date().toISOString()): ProjectRecord {
    const trimmed = title.trim();
    if (trimmed.length === 0) {
      throw new StorageError('INVALID_PROJECT_TITLE', 'Project title must be non-empty.');
    }
    const existing = this.get(id);
    if (existing === null) {
      throw new StorageError('PROJECT_NOT_FOUND', `Project "${id}" not found in localStorage.`);
    }
    const plain = toPlainProjectDocument(existing);
    const updated: ProjectDocument = {
      ...plain,
      title: trimmed,
      updatedAt,
    };
    return this.writeAtomically(updated).project;
  }

  duplicate(
    id: string,
    options?: { readonly newId?: string; readonly nowIso?: string },
  ): ProjectRecord {
    const storage = this.requireStorage();
    const existing = this.get(id);
    if (existing === null) {
      throw new StorageError('PROJECT_NOT_FOUND', `Project "${id}" not found in localStorage.`);
    }
    const existingSummaries = this.list();
    const existingIds = new Set(existingSummaries.map((s) => s.id));
    const existingTitles = new Set(existingSummaries.map((s) => s.title));
    const nowIso = options?.nowIso ?? new Date().toISOString();

    let newId: string;
    if (options?.newId !== undefined) {
      const targetKey = toProjectKey(options.newId);
      if (existingIds.has(options.newId) || storage.getItem(targetKey) !== null) {
        throw new StorageError(
          'INVALID_PROJECT_DATA',
          `Cannot duplicate project "${id}": target id "${options.newId}" already exists.`,
        );
      }
      newId = options.newId;
    } else {
      newId = createDefaultId();
      for (let attempt = 0; attempt < 1024; attempt++) {
        if (
          newId.trim().length > 0 &&
          !existingIds.has(newId) &&
          storage.getItem(toProjectKey(newId)) === null
        ) {
          break;
        }
        newId = createDefaultId();
      }
      if (
        newId.trim().length === 0 ||
        existingIds.has(newId) ||
        storage.getItem(toProjectKey(newId)) !== null
      ) {
        newId = `${createDefaultId()}-${Date.now().toString(36)}`;
      }
    }

    const copyTitle = deriveCopyTitle(existing.title, existingTitles);
    const plain = toPlainProjectDocument(existing);
    const duplicated: ProjectDocument = {
      ...plain,
      id: newId,
      title: copyTitle,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    return this.writeAtomically(duplicated).project;
  }

  private writeAtomically(plainDoc: ProjectDocument): LocalStorageWriteResult {
    const storage = this.requireStorage();
    const projectKey = toProjectKey(plainDoc.id);
    const summary = summarizeProject(plainDoc, 'localstorage');
    const prevProjectRaw = storage.getItem(projectKey);
    const prevIndexRaw = storage.getItem(this.indexKey);
    const currentEntries = this.parseIndexRaw(prevIndexRaw);

    const nextEntry = toStoredIndexEntry(summary);
    const nextEntries = currentEntries.filter((e) => e.id !== plainDoc.id);
    nextEntries.push(nextEntry);

    const sortedSummaries = sortProjectSummaries(
      nextEntries.map((e) => ({ ...e, backend: 'localstorage' as const })),
    );
    const sortedEntries = sortedSummaries.map(toStoredIndexEntry);

    const payloadJson = JSON.stringify(plainDoc);
    const nextIndexJson = JSON.stringify(sortedEntries);
    const payloadBytes = measureUtf8Bytes(projectKey) + measureUtf8Bytes(payloadJson);

    try {
      storage.setItem(projectKey, payloadJson);
      storage.setItem(this.indexKey, nextIndexJson);
    } catch (err) {
      let rollbackConfirmed = false;
      try {
        // Free newly written / bloated payload key first so prior state can be restored cleanly.
        storage.removeItem(projectKey);
        if (prevProjectRaw !== null) {
          storage.setItem(projectKey, prevProjectRaw);
        }
        if (prevIndexRaw === null) {
          storage.removeItem(this.indexKey);
        } else if (storage.getItem(this.indexKey) !== prevIndexRaw) {
          storage.removeItem(this.indexKey);
          storage.setItem(this.indexKey, prevIndexRaw);
        }
        rollbackConfirmed =
          storage.getItem(projectKey) === prevProjectRaw &&
          storage.getItem(this.indexKey) === prevIndexRaw;
      } catch {
        rollbackConfirmed = false;
      }

      if (isQuotaExceededError(err)) {
        throw new QuotaExceededStorageError({
          projectId: plainDoc.id,
          payloadBytes,
          estimatedUsedBytes: this.estimateUsageBytes(),
          estimatedLimitBytes: this.estimatedLimitBytes,
          rollbackConfirmed,
          cause: err,
        });
      }
      throw err;
    }

    return {
      project: { ...plainDoc, backend: 'localstorage' },
      summary,
      payloadBytes,
      estimatedUsedBytes: this.estimateUsageBytes(),
    };
  }
}
