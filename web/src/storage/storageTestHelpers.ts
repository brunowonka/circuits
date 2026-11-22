import {
  type ComponentId,
  type CustomComponentTypeId,
  type PlacedComponent,
  type ProjectDocument,
  type SubcircuitDefinition,
  type WireSegment,
  asComponentId,
  asGridX,
  asGridY,
  asSubcircuitId,
  asWireId,
  createEmptyProject,
} from '../core';
import { measureUtf8Bytes } from './localStorageStore';
import type { StorageLike } from './types';

export interface MemoryStorageOptions {
  readonly maxBytes?: number;
  readonly onSetItem?: (key: string, value: string, store: MemoryStorage) => void;
  readonly onGetItem?: (key: string, store: MemoryStorage) => void;
}

export class MemoryStorage implements StorageLike {
  private readonly entries = new Map<string, string>();
  private readonly maxBytes: number;
  private readonly onSetItem?: (key: string, value: string, store: MemoryStorage) => void;
  private readonly onGetItem?: (key: string, store: MemoryStorage) => void;

  constructor(options?: MemoryStorageOptions) {
    this.maxBytes = options?.maxBytes ?? Number.POSITIVE_INFINITY;
    if (options?.onSetItem !== undefined) {
      this.onSetItem = options.onSetItem;
    }
    if (options?.onGetItem !== undefined) {
      this.onGetItem = options.onGetItem;
    }
  }

  get length(): number {
    return this.entries.size;
  }

  key(index: number): string | null {
    if (!Number.isInteger(index) || index < 0 || index >= this.entries.size) {
      return null;
    }
    const keys = Array.from(this.entries.keys());
    return keys[index] ?? null;
  }

  getItem(key: string): string | null {
    this.onGetItem?.(key, this);
    return this.entries.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.onSetItem?.(key, value, this);
    const nextBytes = this.computeProjectedBytes(key, value);
    if (nextBytes > this.maxBytes) {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    }
    this.entries.set(key, value);
  }

  removeItem(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  totalBytes(): number {
    let total = 0;
    for (const [k, v] of this.entries.entries()) {
      total += measureUtf8Bytes(k) + measureUtf8Bytes(v);
    }
    return total;
  }

  private computeProjectedBytes(targetKey: string, targetValue: string): number {
    let total = measureUtf8Bytes(targetKey) + measureUtf8Bytes(targetValue);
    for (const [k, v] of this.entries.entries()) {
      if (k !== targetKey) {
        total += measureUtf8Bytes(k) + measureUtf8Bytes(v);
      }
    }
    return total;
  }
}

interface MemoryStoreData {
  readonly keyPath: string;
  readonly records: Map<IDBValidKey, unknown>;
}

interface MemoryDatabaseState {
  version: number;
  readonly stores: Map<string, MemoryStoreData>;
}

export interface MemoryIDBFactoryOptions {
  readonly failOpenSync?: Error;
  readonly failOpenRequestError?: DOMException;
}

export class MemoryIDBFactory implements IDBFactory {
  private readonly dbMap = new Map<string, MemoryDatabaseState>();
  private failOpenSync: Error | null;
  private failOpenRequestError: DOMException | null;
  private failNextRequestError: DOMException | null = null;
  private abortNextTxError: DOMException | null = null;

  constructor(options?: MemoryIDBFactoryOptions) {
    this.failOpenSync = options?.failOpenSync ?? null;
    this.failOpenRequestError = options?.failOpenRequestError ?? null;
  }

  setFailNextOpen(error: DOMException | null): void {
    this.failOpenRequestError = error;
  }

  setFailNextRequest(error: DOMException | null): void {
    this.failNextRequestError = error;
  }

  setAbortNextTransaction(error: DOMException | null): void {
    this.abortNextTxError = error;
  }

  open(name: string, version = 1): IDBOpenDBRequest {
    if (this.failOpenSync !== null) {
      const err = this.failOpenSync;
      this.failOpenSync = null;
      throw err;
    }

    const request: {
      result: IDBDatabase | undefined;
      error: DOMException | null;
      readyState: IDBRequestReadyState;
      onupgradeneeded: ((this: IDBOpenDBRequest, ev: IDBVersionChangeEvent) => unknown) | null;
      onsuccess: ((this: IDBRequest<IDBDatabase>, ev: Event) => unknown) | null;
      onerror: ((this: IDBRequest<IDBDatabase>, ev: Event) => unknown) | null;
      onblocked: ((this: IDBOpenDBRequest, ev: IDBVersionChangeEvent) => unknown) | null;
    } = {
      result: undefined,
      error: null,
      readyState: 'pending',
      onupgradeneeded: null,
      onsuccess: null,
      onerror: null,
      onblocked: null,
    };

    queueMicrotask(() => {
      if (this.failOpenRequestError !== null) {
        const err = this.failOpenRequestError;
        this.failOpenRequestError = null;
        request.readyState = 'done';
        request.error = err;
        request.onerror?.call(request as unknown as IDBOpenDBRequest, new Event('error'));
        return;
      }

      let dbState = this.dbMap.get(name);
      const oldVersion = dbState?.version ?? 0;
      const needsUpgrade = dbState === undefined || version > oldVersion;
      if (dbState === undefined) {
        dbState = { version, stores: new Map() };
        this.dbMap.set(name, dbState);
      } else if (version > dbState.version) {
        dbState.version = version;
      }

      const db = this.createDatabaseHandle(name, dbState);
      request.result = db;

      if (needsUpgrade && request.onupgradeneeded !== null) {
        request.onupgradeneeded.call(
          request as unknown as IDBOpenDBRequest,
          new Event('upgradeneeded') as unknown as IDBVersionChangeEvent,
        );
      }

      request.readyState = 'done';
      request.onsuccess?.call(request as unknown as IDBOpenDBRequest, new Event('success'));
    });

    return request as unknown as IDBOpenDBRequest;
  }

  cmp(first: unknown, second: unknown): number {
    const a = String(first);
    const b = String(second);
    return a < b ? -1 : a > b ? 1 : 0;
  }

  databases(): Promise<IDBDatabaseInfo[]> {
    return Promise.resolve(
      Array.from(this.dbMap.entries()).map(([name, state]) => ({
        name,
        version: state.version,
      })),
    );
  }

  deleteDatabase(name: string): IDBOpenDBRequest {
    this.dbMap.delete(name);
    const req = {
      result: undefined,
      error: null,
      readyState: 'done' as const,
      onsuccess: null as ((ev: Event) => void) | null,
      onerror: null as ((ev: Event) => void) | null,
      onupgradeneeded: null,
      onblocked: null,
    };
    queueMicrotask(() => {
      req.onsuccess?.(new Event('success'));
    });
    return req as unknown as IDBOpenDBRequest;
  }

  private createDatabaseHandle(name: string, state: MemoryDatabaseState): IDBDatabase {
    let closed = false;

    const objectStoreNames = {
      contains: (storeName: string): boolean => state.stores.has(storeName),
      get length(): number {
        return state.stores.size;
      },
      item: (index: number): string | null => Array.from(state.stores.keys())[index] ?? null,
      [Symbol.iterator]: () => state.stores.keys(),
    };

    const db: {
      name: string;
      version: number;
      objectStoreNames: typeof objectStoreNames;
      onversionchange: ((this: IDBDatabase, ev: IDBVersionChangeEvent) => unknown) | null;
      createObjectStore: (storeName: string, options?: IDBObjectStoreParameters) => IDBObjectStore;
      transaction: (
        storeNames: string | Iterable<string>,
        mode?: IDBTransactionMode,
      ) => IDBTransaction;
      close: () => void;
    } = {
      name,
      version: state.version,
      objectStoreNames,
      onversionchange: null,
      createObjectStore: (
        storeName: string,
        options?: IDBObjectStoreParameters,
      ): IDBObjectStore => {
        const keyPath = typeof options?.keyPath === 'string' ? options.keyPath : 'id';
        if (!state.stores.has(storeName)) {
          state.stores.set(storeName, { keyPath, records: new Map() });
        }
        return this.createStoreHandle(
          state.stores.get(storeName) as MemoryStoreData,
          () => undefined,
        );
      },
      transaction: (
        storeNames: string | Iterable<string>,
        mode: IDBTransactionMode = 'readonly',
      ): IDBTransaction => {
        if (closed) {
          throw new DOMException('Database connection is closed.', 'InvalidStateError');
        }
        const targetName =
          typeof storeNames === 'string' ? storeNames : (Array.from(storeNames)[0] ?? '');
        const storeData = state.stores.get(targetName);
        if (storeData === undefined) {
          throw new DOMException(`Object store "${targetName}" not found.`, 'NotFoundError');
        }

        const tx: {
          mode: IDBTransactionMode;
          error: DOMException | null;
          oncomplete: ((this: IDBTransaction, ev: Event) => unknown) | null;
          onerror: ((this: IDBTransaction, ev: Event) => unknown) | null;
          onabort: ((this: IDBTransaction, ev: Event) => unknown) | null;
          objectStore: (storeName: string) => IDBObjectStore;
          abort: () => void;
        } = {
          mode,
          error: null,
          oncomplete: null,
          onerror: null,
          onabort: null,
          objectStore: (storeName: string): IDBObjectStore => {
            const target = state.stores.get(storeName);
            if (target === undefined) {
              throw new DOMException(`Object store "${storeName}" not found.`, 'NotFoundError');
            }
            return this.createStoreHandle(target, (req, executor) => {
              queueMicrotask(() => {
                if (this.failNextRequestError !== null) {
                  const err = this.failNextRequestError;
                  this.failNextRequestError = null;
                  req.error = err;
                  req.readyState = 'done';
                  req.onerror?.(new Event('error'));
                  tx.error = err;
                  tx.onerror?.call(tx as unknown as IDBTransaction, new Event('error'));
                  return;
                }

                if (this.abortNextTxError !== null) {
                  const err = this.abortNextTxError;
                  this.abortNextTxError = null;
                  tx.error = err;
                  tx.onabort?.call(tx as unknown as IDBTransaction, new Event('abort'));
                  return;
                }

                try {
                  req.result = executor();
                  req.readyState = 'done';
                  req.onsuccess?.(new Event('success'));
                  queueMicrotask(() => {
                    tx.oncomplete?.call(tx as unknown as IDBTransaction, new Event('complete'));
                  });
                } catch (err) {
                  const domErr =
                    err instanceof DOMException
                      ? err
                      : new DOMException(String(err), 'DataCloneError');
                  req.error = domErr;
                  req.readyState = 'done';
                  req.onerror?.(new Event('error'));
                  tx.error = domErr;
                  tx.onerror?.call(tx as unknown as IDBTransaction, new Event('error'));
                }
              });
            });
          },
          abort: () => {
            queueMicrotask(() => {
              tx.onabort?.call(tx as unknown as IDBTransaction, new Event('abort'));
            });
          },
        };

        return tx as unknown as IDBTransaction;
      },
      close: () => {
        closed = true;
      },
    };

    return db as unknown as IDBDatabase;
  }

  private createStoreHandle(
    storeData: MemoryStoreData,
    schedule: (
      req: {
        result: unknown;
        error: DOMException | null;
        readyState: IDBRequestReadyState;
        onsuccess: ((ev: Event) => unknown) | null;
        onerror: ((ev: Event) => unknown) | null;
      },
      executor: () => unknown,
    ) => void,
  ): IDBObjectStore {
    const makeRequest = <T>(executor: () => T): IDBRequest<T> => {
      const req: {
        result: unknown;
        error: DOMException | null;
        readyState: IDBRequestReadyState;
        onsuccess: ((ev: Event) => unknown) | null;
        onerror: ((ev: Event) => unknown) | null;
      } = {
        result: undefined,
        error: null,
        readyState: 'pending',
        onsuccess: null,
        onerror: null,
      };
      schedule(req, executor);
      return req as unknown as IDBRequest<T>;
    };

    return {
      put: (value: unknown): IDBRequest<IDBValidKey> =>
        makeRequest(() => {
          const cloned = structuredClone(value) as Record<string, unknown>;
          const key = cloned[storeData.keyPath] as IDBValidKey;
          storeData.records.set(key, cloned);
          return key;
        }),
      get: (key: IDBValidKey): IDBRequest<unknown> =>
        makeRequest(() => {
          const existing = storeData.records.get(key);
          return existing === undefined ? undefined : structuredClone(existing);
        }),
      getAll: (): IDBRequest<unknown[]> =>
        makeRequest(() =>
          Array.from(storeData.records.values()).map((entry) => structuredClone(entry)),
        ),
      delete: (key: IDBValidKey): IDBRequest<undefined> =>
        makeRequest(() => {
          storeData.records.delete(key);
          return undefined;
        }),
    } as unknown as IDBObjectStore;
  }
}

export function makeComponent(
  id: number,
  typeId: PlacedComponent['typeId'],
  x: number,
  y: number,
  label = '',
  params: PlacedComponent['params'] = {},
): PlacedComponent {
  return {
    id: asComponentId(id),
    typeId,
    x: asGridX(x),
    y: asGridY(y),
    rotation: 0,
    label,
    params,
  };
}

export function makeWire(id: string, x1: number, y1: number, x2: number, y2: number): WireSegment {
  return {
    id: asWireId(id),
    x1: asGridX(x1),
    y1: asGridY(y1),
    x2: asGridX(x2),
    y2: asGridY(y2),
    bitWidth: 1,
  };
}

export function makeHalfAdderIc(
  id = 'ic-half-adder',
  typeId: CustomComponentTypeId = 'custom_half_adder',
  name = 'Half Adder',
): SubcircuitDefinition {
  return {
    id: asSubcircuitId(id),
    typeId,
    name,
    inputs: [
      { name: 'a', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 },
      { name: 'b', direction: 'input', x: asGridX(0), y: asGridY(2), bitWidth: 1 },
    ],
    outputs: [
      { name: 'sum', direction: 'output', x: asGridX(6), y: asGridY(0), bitWidth: 1 },
      { name: 'cout', direction: 'output', x: asGridX(6), y: asGridY(2), bitWidth: 1 },
    ],
    schematic: {
      components: [
        makeComponent(1, 'port_input', 0, 0, 'a'),
        makeComponent(2, 'port_input', 0, 2, 'b'),
        makeComponent(3, 'gate_xor', 3, 0),
        makeComponent(4, 'gate_and', 3, 2),
        makeComponent(5, 'port_output', 6, 0, 'sum'),
        makeComponent(6, 'port_output', 6, 2, 'cout'),
      ],
      wires: [makeWire('w1', 1, 0, 2, 0), makeWire('w2', 1, 2, 2, 2)],
    },
    updatedAt: '2026-11-22T00:00:00.000Z',
  };
}

export function makeSampleProject(
  id = 'proj-1',
  title = 'Sample Project',
  updatedAt = '2026-11-22T01:00:00.000Z',
): ProjectDocument {
  const base = createEmptyProject(id, title, updatedAt);
  const compId: ComponentId = asComponentId(1);
  return {
    ...base,
    schematic: {
      components: [
        {
          id: compId,
          typeId: 'io_switch',
          x: asGridX(2),
          y: asGridY(2),
          rotation: 0,
          label: 'SW0',
          params: { defaultState: 1 },
        },
        makeComponent(2, 'gate_not', 6, 2, 'INV'),
        makeComponent(3, 'io_led', 10, 2, 'LED0', { color: 'green' }),
      ],
      wires: [makeWire('w-1', 4, 2, 6, 2)],
    },
    customIcs: [makeHalfAdderIc()],
  };
}
