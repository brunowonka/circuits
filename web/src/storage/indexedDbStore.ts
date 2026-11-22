import type { ProjectDocument } from '../core';
import {
  createDefaultId,
  deriveCopyTitle,
  parseProjectDocument,
  sortProjectSummaries,
  summarizeProject,
  toPlainProjectDocument,
} from './codec';
import { type ProjectInput, type ProjectRecord, type ProjectSummary, StorageError } from './types';

export const INDEXED_DB_NAME = 'circuits-projects-db' as const;
export const INDEXED_DB_VERSION = 1 as const;
export const INDEXED_DB_PROJECTS_STORE = 'projects' as const;

export function getDefaultIdbFactory(): IDBFactory | null {
  try {
    const candidate = (globalThis as { readonly indexedDB?: unknown }).indexedDB;
    if (
      typeof candidate === 'object' &&
      candidate !== null &&
      typeof (candidate as IDBFactory).open === 'function'
    ) {
      return candidate as IDBFactory;
    }
    return null;
  } catch {
    return null;
  }
}

export interface IndexedDbProjectStoreOptions {
  readonly idbFactory?: IDBFactory | null;
  readonly dbName?: string;
  readonly storeName?: string;
}

export class IndexedDbProjectStore {
  private readonly idbFactory: IDBFactory | null;
  private readonly dbName: string;
  private readonly storeName: string;
  private openPromise: Promise<IDBDatabase> | null = null;

  constructor(options?: IndexedDbProjectStoreOptions) {
    this.idbFactory =
      options?.idbFactory === undefined ? getDefaultIdbFactory() : options.idbFactory;
    this.dbName = options?.dbName ?? INDEXED_DB_NAME;
    this.storeName = options?.storeName ?? INDEXED_DB_PROJECTS_STORE;
  }

  open(): Promise<IDBDatabase> {
    if (this.openPromise !== null) {
      return this.openPromise;
    }
    if (this.idbFactory === null) {
      return Promise.reject(
        new StorageError('INDEXEDDB_UNAVAILABLE', 'IndexedDB is not available.'),
      );
    }

    const factory = this.idbFactory;
    let syncFailed = false;
    const promise = new Promise<IDBDatabase>((resolve, reject) => {
      let openReq: IDBOpenDBRequest;
      try {
        openReq = factory.open(this.dbName, INDEXED_DB_VERSION);
      } catch (err) {
        syncFailed = true;
        this.openPromise = null;
        reject(
          new StorageError('INDEXEDDB_ERROR', 'Failed to open IndexedDB database.', {
            cause: err,
          }),
        );
        return;
      }

      let upgradeFailed = false;
      openReq.onupgradeneeded = () => {
        try {
          const db = openReq.result;
          if (!db.objectStoreNames?.contains(this.storeName)) {
            db.createObjectStore(this.storeName, { keyPath: 'id' });
          }
        } catch (err) {
          upgradeFailed = true;
          if (this.openPromise === promise) {
            this.openPromise = null;
          }
          reject(
            new StorageError('INDEXEDDB_ERROR', 'IndexedDB upgrade failed.', {
              cause: err,
            }),
          );
        }
      };

      openReq.onsuccess = () => {
        if (upgradeFailed) {
          return;
        }
        const db = openReq.result;
        db.onversionchange = () => {
          this.close();
        };
        resolve(db);
      };

      openReq.onerror = () => {
        if (this.openPromise === promise) {
          this.openPromise = null;
        }
        reject(
          new StorageError('INDEXEDDB_ERROR', 'IndexedDB open request failed.', {
            cause: openReq.error,
          }),
        );
      };
    });

    if (!syncFailed) {
      this.openPromise = promise;
    }
    return promise;
  }

  private async runTx<T>(
    mode: IDBTransactionMode,
    op: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    const db = await this.open();
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      let reqDone = false;
      let txDone = false;
      let resultValue: T | undefined;

      const fail = (reason: unknown): void => {
        if (settled) {
          return;
        }
        settled = true;
        reject(
          reason instanceof StorageError
            ? reason
            : new StorageError('INDEXEDDB_ERROR', 'IndexedDB transaction failed.', {
                cause: reason,
              }),
        );
      };

      const maybeResolve = (): void => {
        if (!settled && reqDone && txDone) {
          settled = true;
          resolve(resultValue as T);
        }
      };

      let tx: IDBTransaction;
      let req: IDBRequest<T>;
      try {
        tx = db.transaction(this.storeName, mode);
        const store = tx.objectStore(this.storeName);
        req = op(store);
      } catch (err) {
        fail(err);
        return;
      }

      req.onsuccess = () => {
        resultValue = req.result;
        reqDone = true;
        maybeResolve();
      };

      req.onerror = () => {
        fail(req.error ?? new Error('IndexedDB request failed'));
      };

      tx.oncomplete = () => {
        txDone = true;
        maybeResolve();
      };

      tx.onerror = () => {
        fail(tx.error ?? new Error('IndexedDB transaction error'));
      };

      tx.onabort = () => {
        fail(tx.error ?? new Error('IndexedDB transaction aborted'));
      };
    });
  }

  async list(): Promise<readonly ProjectSummary[]> {
    const rows = await this.runTx<unknown[]>('readonly', (store) => store.getAll());
    if (!Array.isArray(rows)) {
      return [];
    }
    const summaries: ProjectSummary[] = [];
    for (const row of rows) {
      try {
        const doc = parseProjectDocument(row);
        summaries.push(summarizeProject(doc, 'indexeddb'));
      } catch {
        // Skip malformed rows in list() so one corrupt record does not break the project list.
      }
    }
    return sortProjectSummaries(summaries);
  }

  async get(id: string): Promise<ProjectRecord | null> {
    if (typeof id !== 'string' || id.trim().length === 0) {
      return null;
    }
    const raw = await this.runTx<unknown>('readonly', (store) => store.get(id));
    if (raw === undefined || raw === null) {
      return null;
    }
    const doc = parseProjectDocument(raw);
    return { ...doc, backend: 'indexeddb' };
  }

  async put(project: ProjectInput): Promise<ProjectRecord> {
    const plainDoc = toPlainProjectDocument(project);
    await this.runTx('readwrite', (store) => store.put(plainDoc));
    return { ...plainDoc, backend: 'indexeddb' };
  }

  async delete(id: string): Promise<void> {
    if (typeof id !== 'string' || id.trim().length === 0) {
      return;
    }
    await this.runTx('readwrite', (store) => store.delete(id));
  }

  async rename(
    id: string,
    title: string,
    updatedAt: string = new Date().toISOString(),
  ): Promise<ProjectRecord> {
    const trimmed = title.trim();
    if (trimmed.length === 0) {
      throw new StorageError('INVALID_PROJECT_TITLE', 'Project title must be non-empty.');
    }
    const existing = await this.get(id);
    if (existing === null) {
      throw new StorageError('PROJECT_NOT_FOUND', `Project "${id}" not found in IndexedDB.`);
    }
    const plain = toPlainProjectDocument(existing);
    const updated: ProjectDocument = {
      ...plain,
      title: trimmed,
      updatedAt,
    };
    return this.put(updated);
  }

  async duplicate(
    id: string,
    options?: { readonly newId?: string; readonly nowIso?: string },
  ): Promise<ProjectRecord> {
    const existing = await this.get(id);
    if (existing === null) {
      throw new StorageError('PROJECT_NOT_FOUND', `Project "${id}" not found in IndexedDB.`);
    }
    const existingSummaries = await this.list();
    const existingIds = new Set(existingSummaries.map((s) => s.id));
    const existingTitles = new Set(existingSummaries.map((s) => s.title));
    const nowIso = options?.nowIso ?? new Date().toISOString();

    let newId: string;
    if (options?.newId !== undefined) {
      if (typeof options.newId !== 'string' || options.newId.trim().length === 0) {
        throw new StorageError('INVALID_PROJECT_DATA', 'Project id must be a non-empty string.');
      }
      const targetId = options.newId;
      let existingTarget: unknown = null;
      if (!existingIds.has(targetId)) {
        existingTarget = await this.runTx<unknown>('readonly', (store) => store.get(targetId));
      }
      if (existingIds.has(targetId) || (existingTarget !== undefined && existingTarget !== null)) {
        throw new StorageError(
          'INVALID_PROJECT_DATA',
          `Cannot duplicate project "${id}": target id "${targetId}" already exists.`,
        );
      }
      newId = targetId;
    } else {
      newId = createDefaultId();
      for (let attempt = 0; attempt < 1024; attempt++) {
        if (newId.trim().length > 0 && !existingIds.has(newId)) {
          const candidateId = newId;
          const existingTarget = await this.runTx<unknown>('readonly', (store) =>
            store.get(candidateId),
          );
          if (existingTarget === undefined || existingTarget === null) {
            break;
          }
        }
        newId = createDefaultId();
      }
      if (newId.trim().length === 0 || existingIds.has(newId)) {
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
    return this.put(duplicated);
  }

  close(): void {
    const current = this.openPromise;
    this.openPromise = null;
    if (current !== null) {
      void current
        .then((db) => {
          db.close?.();
        })
        .catch(() => undefined);
    }
  }
}
