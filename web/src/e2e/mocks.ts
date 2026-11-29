import type { StorageLike } from '../storage';
import type { RafScheduler } from '../ui/state/workspaceLogic';
import type {
  MainToWorkerMessage,
  WorkerLike,
  WorkerMessagePort,
  WorkerRuntime,
  WorkerToMainMessage,
} from '../worker';
import { createWorkerRuntime } from '../worker';

const utf8Encoder = new TextEncoder();

function measureUtf8Bytes(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

export interface MemoryStorageOptions {
  readonly maxBytes?: number;
}

/**
 * Spec-faithful Web `Storage` double (`StorageLike`) for Vitest `environment: 'node'`.
 * Measures UTF-8 bytes across keys + values and throws real
 * `DOMException(..., 'QuotaExceededError')` without partial mutation.
 */
export class MemoryStorage implements StorageLike {
  private readonly entries = new Map<string, string>();
  private maxBytes: number;

  constructor(options: MemoryStorageOptions = {}) {
    this.maxBytes = options.maxBytes ?? Number.POSITIVE_INFINITY;
  }

  get length(): number {
    return this.entries.size;
  }

  key(index: number): string | null {
    if (!Number.isInteger(index) || index < 0 || index >= this.entries.size) {
      return null;
    }
    let current = 0;
    for (const key of this.entries.keys()) {
      if (current === index) {
        return key;
      }
      current += 1;
    }
    return null;
  }

  getItem(key: string): string | null {
    return this.entries.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    const keyStr = String(key);
    const valStr = String(value);
    const prevValue = this.entries.get(keyStr);
    const prevBytes =
      prevValue !== undefined ? measureUtf8Bytes(keyStr) + measureUtf8Bytes(prevValue) : 0;
    const nextBytes = measureUtf8Bytes(keyStr) + measureUtf8Bytes(valStr);
    const projectedBytes = this.usedBytes() - prevBytes + nextBytes;

    if (projectedBytes > this.maxBytes) {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    }

    this.entries.set(keyStr, valStr);
  }

  removeItem(key: string): void {
    this.entries.delete(String(key));
  }

  clear(): void {
    this.entries.clear();
  }

  setQuotaLimitBytes(maxBytes: number): void {
    this.maxBytes = maxBytes;
  }

  usedBytes(): number {
    let total = 0;
    for (const [key, value] of this.entries.entries()) {
      total += measureUtf8Bytes(key) + measureUtf8Bytes(value);
    }
    return total;
  }

  snapshot(): ReadonlyMap<string, string> {
    return new Map(this.entries);
  }
}

interface StoredDbData {
  version: number;
  readonly stores: Map<string, Map<string, unknown>>;
}

function cloneIdbValue<T>(value: T): T {
  return structuredClone(value);
}

function keyToMapKey(key: IDBValidKey): string {
  if (typeof key === 'string') return `s:${key}`;
  if (typeof key === 'number') return `n:${String(key)}`;
  return `o:${String(key)}`;
}

class MemoryIDBRequest<T = unknown> {
  result: T = undefined as unknown as T;
  error: DOMException | null = null;
  source: unknown = null;
  transaction: MemoryIDBTransaction | null = null;
  readyState: IDBRequestReadyState = 'pending';
  onsuccess: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  private readonly listeners = new Map<string, Set<(ev: Event) => void>>();

  addEventListener(type: string, listener: (ev: Event) => void): void {
    let set = this.listeners.get(type);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (ev: Event) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchSuccess(): void {
    this.readyState = 'done';
    const ev = { type: 'success', target: this } as unknown as Event;
    this.onsuccess?.(ev);
    const set = this.listeners.get('success');
    if (set !== undefined) {
      for (const listener of [...set]) {
        listener(ev);
      }
    }
  }

  dispatchError(err: DOMException): void {
    this.readyState = 'done';
    this.error = err;
    const ev = { type: 'error', target: this } as unknown as Event;
    this.onerror?.(ev);
    const set = this.listeners.get('error');
    if (set !== undefined) {
      for (const listener of [...set]) {
        listener(ev);
      }
    }
  }
}

class MemoryIDBOpenDBRequest extends MemoryIDBRequest<MemoryIDBDatabase> {
  onupgradeneeded: ((ev: IDBVersionChangeEvent) => void) | null = null;
  onblocked: ((ev: Event) => void) | null = null;
  private readonly openListeners = new Map<string, Set<(ev: Event) => void>>();

  override addEventListener(type: string, listener: (ev: Event) => void): void {
    super.addEventListener(type, listener);
    let set = this.openListeners.get(type);
    if (set === undefined) {
      set = new Set();
      this.openListeners.set(type, set);
    }
    set.add(listener);
  }

  override removeEventListener(type: string, listener: (ev: Event) => void): void {
    super.removeEventListener(type, listener);
    this.openListeners.get(type)?.delete(listener);
  }

  dispatchUpgradeNeeded(oldVersion: number, newVersion: number | null): void {
    const ev = {
      type: 'upgradeneeded',
      oldVersion,
      newVersion,
      target: this,
    } as unknown as IDBVersionChangeEvent;
    this.onupgradeneeded?.(ev);
    const set = this.openListeners.get('upgradeneeded');
    if (set !== undefined) {
      for (const listener of [...set]) {
        listener(ev);
      }
    }
  }
}

class MemoryIDBObjectStore {
  constructor(
    private readonly name: string,
    private readonly keyPath: string | null,
    private readonly data: Map<string, unknown>,
    private readonly tx: MemoryIDBTransaction,
  ) {}

  get(key: IDBValidKey): IDBRequest<unknown> {
    return this.tx.enqueueRequest(this, () => {
      const stored = this.data.get(keyToMapKey(key));
      return stored === undefined ? undefined : cloneIdbValue(stored);
    });
  }

  getAll(): IDBRequest<unknown[]> {
    return this.tx.enqueueRequest(this, () => {
      const items: unknown[] = [];
      for (const val of this.data.values()) {
        items.push(cloneIdbValue(val));
      }
      return items;
    });
  }

  getAllKeys(): IDBRequest<IDBValidKey[]> {
    return this.tx.enqueueRequest(this, () => {
      const keys: IDBValidKey[] = [];
      for (const mapKey of this.data.keys()) {
        if (mapKey.startsWith('s:')) {
          keys.push(mapKey.slice(2));
        } else if (mapKey.startsWith('n:')) {
          keys.push(Number(mapKey.slice(2)));
        } else {
          keys.push(mapKey.slice(2));
        }
      }
      return keys;
    });
  }

  count(): IDBRequest<number> {
    return this.tx.enqueueRequest(this, () => this.data.size);
  }

  put(value: unknown, explicitKey?: IDBValidKey): IDBRequest<IDBValidKey> {
    return this.tx.enqueueRequest(this, () => {
      if (this.tx.mode === 'readonly') {
        throw new DOMException('Transaction is readonly.', 'ReadOnlyError');
      }
      const key = this.resolveKey(value, explicitKey);
      this.data.set(keyToMapKey(key), cloneIdbValue(value));
      return key;
    });
  }

  add(value: unknown, explicitKey?: IDBValidKey): IDBRequest<IDBValidKey> {
    return this.tx.enqueueRequest(this, () => {
      if (this.tx.mode === 'readonly') {
        throw new DOMException('Transaction is readonly.', 'ReadOnlyError');
      }
      const key = this.resolveKey(value, explicitKey);
      const mk = keyToMapKey(key);
      if (this.data.has(mk)) {
        throw new DOMException('Key already exists.', 'ConstraintError');
      }
      this.data.set(mk, cloneIdbValue(value));
      return key;
    });
  }

  delete(key: IDBValidKey): IDBRequest<undefined> {
    return this.tx.enqueueRequest(this, () => {
      if (this.tx.mode === 'readonly') {
        throw new DOMException('Transaction is readonly.', 'ReadOnlyError');
      }
      this.data.delete(keyToMapKey(key));
      return undefined;
    });
  }

  clear(): IDBRequest<undefined> {
    return this.tx.enqueueRequest(this, () => {
      if (this.tx.mode === 'readonly') {
        throw new DOMException('Transaction is readonly.', 'ReadOnlyError');
      }
      this.data.clear();
      return undefined;
    });
  }

  private resolveKey(value: unknown, explicitKey?: IDBValidKey): IDBValidKey {
    if (explicitKey !== undefined) {
      return explicitKey;
    }
    if (this.keyPath !== null && typeof value === 'object' && value !== null) {
      const record = value as Record<string, unknown>;
      const rawKey = record[this.keyPath];
      if (typeof rawKey === 'string' || typeof rawKey === 'number') {
        return rawKey;
      }
    }
    throw new DOMException(`Missing key for object store "${this.name}".`, 'DataError');
  }
}

interface MemoryIDBFaultHooks {
  consumeRequestError(): DOMException | null;
  consumeTxAbortError(): DOMException | null;
}

class MemoryIDBTransaction {
  error: DOMException | null = null;
  oncomplete: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onabort: ((ev: Event) => void) | null = null;

  private pendingOps = 0;
  private completionScheduled = false;
  private completed = false;
  private aborted = false;
  private readonly listeners = new Map<string, Set<(ev: Event) => void>>();

  constructor(
    readonly db: MemoryIDBDatabase,
    private readonly dbData: StoredDbData,
    private readonly storeKeyPaths: Map<string, string | null>,
    readonly mode: IDBTransactionMode,
    private readonly autoCompleteWhenIdle = true,
    private readonly faultHooks?: MemoryIDBFaultHooks,
  ) {
    if (this.autoCompleteWhenIdle) {
      queueMicrotask(() => {
        if (this.pendingOps === 0 && !this.completed && !this.aborted) {
          this.scheduleComplete();
        }
      });
    }
  }

  addEventListener(type: string, listener: (ev: Event) => void): void {
    let set = this.listeners.get(type);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (ev: Event) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  objectStore(name: string): MemoryIDBObjectStore {
    const storeMap = this.dbData.stores.get(name);
    if (storeMap === undefined) {
      throw new DOMException(`Object store "${name}" not found.`, 'NotFoundError');
    }
    const keyPath = this.storeKeyPaths.get(name) ?? null;
    return new MemoryIDBObjectStore(name, keyPath, storeMap, this);
  }

  enqueueRequest<T>(source: MemoryIDBObjectStore, work: () => T): IDBRequest<T> {
    const req = new MemoryIDBRequest<T>();
    req.source = source;
    req.transaction = this;

    if (this.completed || this.aborted) {
      queueMicrotask(() => {
        req.dispatchError(
          new DOMException('Transaction has finished.', 'TransactionInactiveError'),
        );
      });
      return req as unknown as IDBRequest<T>;
    }

    this.pendingOps += 1;
    queueMicrotask(() => {
      if (this.aborted) {
        this.pendingOps -= 1;
        req.dispatchError(new DOMException('Transaction aborted.', 'AbortError'));
        return;
      }

      const reqFault = this.faultHooks?.consumeRequestError() ?? null;
      if (reqFault !== null) {
        this.error = reqFault;
        req.dispatchError(reqFault);
        this.abort();
        this.pendingOps -= 1;
        return;
      }

      const txFault = this.faultHooks?.consumeTxAbortError() ?? null;
      if (txFault !== null) {
        this.error = txFault;
        this.pendingOps -= 1;
        this.abort();
        return;
      }

      try {
        req.result = work();
        req.dispatchSuccess();
      } catch (err) {
        const domErr =
          err instanceof DOMException
            ? err
            : new DOMException(err instanceof Error ? err.message : String(err), 'UnknownError');
        this.error = domErr;
        req.dispatchError(domErr);
        this.abort();
        this.pendingOps -= 1;
        return;
      }

      this.pendingOps -= 1;
      if (this.pendingOps === 0 && !this.completionScheduled && !this.aborted) {
        this.scheduleComplete();
      }
    });

    return req as unknown as IDBRequest<T>;
  }

  abort(): void {
    if (this.aborted || this.completed) return;
    this.aborted = true;
    const ev = { type: 'abort', target: this } as unknown as Event;
    queueMicrotask(() => {
      this.onabort?.(ev);
      const set = this.listeners.get('abort');
      if (set !== undefined) {
        for (const listener of [...set]) {
          listener(ev);
        }
      }
    });
  }

  finishNow(): void {
    if (this.pendingOps === 0 && !this.completed && !this.aborted && !this.completionScheduled) {
      this.scheduleComplete();
    }
  }

  private scheduleComplete(): void {
    this.completionScheduled = true;
    queueMicrotask(() => {
      if (this.pendingOps > 0) {
        this.completionScheduled = false;
        return;
      }
      if (this.aborted || this.completed) return;
      this.completed = true;
      const ev = { type: 'complete', target: this } as unknown as Event;
      this.oncomplete?.(ev);
      const set = this.listeners.get('complete');
      if (set !== undefined) {
        for (const listener of [...set]) {
          listener(ev);
        }
      }
    });
  }
}

class MemoryIDBDatabase {
  private activeUpgradeTx: MemoryIDBTransaction | null = null;

  constructor(
    readonly name: string,
    readonly version: number,
    private readonly dbData: StoredDbData,
    private readonly storeKeyPaths: Map<string, string | null>,
    private readonly faultHooks?: MemoryIDBFaultHooks,
  ) {}

  setUpgradeTransaction(tx: MemoryIDBTransaction | null): void {
    this.activeUpgradeTx = tx;
  }

  get objectStoreNames(): DOMStringList {
    const names = [...this.dbData.stores.keys()];
    return {
      length: names.length,
      contains: (name: string) => names.includes(name),
      item: (index: number) => names[index] ?? null,
      [Symbol.iterator]: () => names[Symbol.iterator](),
    } as unknown as DOMStringList;
  }

  createObjectStore(name: string, options?: IDBObjectStoreParameters): MemoryIDBObjectStore {
    if (this.activeUpgradeTx === null) {
      throw new DOMException(
        'createObjectStore must be called during a versionchange transaction.',
        'InvalidStateError',
      );
    }
    if (this.dbData.stores.has(name)) {
      throw new DOMException(`Object store "${name}" already exists.`, 'ConstraintError');
    }
    const storeMap = new Map<string, unknown>();
    this.dbData.stores.set(name, storeMap);
    const keyPath = typeof options?.keyPath === 'string' ? options.keyPath : null;
    this.storeKeyPaths.set(name, keyPath);
    return new MemoryIDBObjectStore(name, keyPath, storeMap, this.activeUpgradeTx);
  }

  deleteObjectStore(name: string): void {
    this.dbData.stores.delete(name);
    this.storeKeyPaths.delete(name);
  }

  transaction(
    _storeNames: string | Iterable<string>,
    mode: IDBTransactionMode = 'readonly',
  ): IDBTransaction {
    return new MemoryIDBTransaction(
      this,
      this.dbData,
      this.storeKeyPaths,
      mode,
      true,
      this.faultHooks,
    ) as unknown as IDBTransaction;
  }

  close(): void {
    // No-op in memory double
  }
}

/**
 * In-memory `IDBFactory` scheduling `onupgradeneeded` -> `request.onsuccess` -> `tx.oncomplete`
 * via `queueMicrotask` in deterministic sequence, completing multi-op transactions cleanly.
 */
export class MemoryIDBFactory implements IDBFactory {
  private readonly databasesMap = new Map<string, StoredDbData>();
  private readonly keyPathsByDb = new Map<string, Map<string, string | null>>();
  private failOpenRequestError: DOMException | null = null;
  private failNextRequestError: DOMException | null = null;
  private abortNextTxError: DOMException | null = null;

  private readonly faultHooks: MemoryIDBFaultHooks = {
    consumeRequestError: () => {
      const err = this.failNextRequestError;
      this.failNextRequestError = null;
      return err;
    },
    consumeTxAbortError: () => {
      const err = this.abortNextTxError;
      this.abortNextTxError = null;
      return err;
    },
  };

  setFailNextOpen(error: DOMException | null): void {
    this.failOpenRequestError = error;
  }

  setFailNextRequest(error: DOMException | null): void {
    this.failNextRequestError = error;
  }

  setAbortNextTransaction(error: DOMException | null): void {
    this.abortNextTxError = error;
  }

  open(name: string, version?: number): IDBOpenDBRequest {
    const req = new MemoryIDBOpenDBRequest();
    queueMicrotask(() => {
      if (this.failOpenRequestError !== null) {
        const err = this.failOpenRequestError;
        this.failOpenRequestError = null;
        req.dispatchError(err);
        return;
      }

      const existing = this.databasesMap.get(name);
      const oldVersion = existing?.version ?? 0;
      const targetVersion = version ?? (existing !== undefined ? existing.version : 1);

      if (existing !== undefined && targetVersion < existing.version) {
        req.dispatchError(
          new DOMException(
            `Requested version (${targetVersion}) is less than existing (${existing.version}).`,
            'VersionError',
          ),
        );
        return;
      }

      const dbData: StoredDbData = existing ?? {
        version: targetVersion,
        stores: new Map(),
      };
      let storeKeyPaths = this.keyPathsByDb.get(name);
      if (storeKeyPaths === undefined) {
        storeKeyPaths = new Map();
        this.keyPathsByDb.set(name, storeKeyPaths);
      }
      if (existing === undefined) {
        this.databasesMap.set(name, dbData);
      }

      const needsUpgrade = existing === undefined || targetVersion > oldVersion;
      if (needsUpgrade) {
        dbData.version = targetVersion;
      }

      const db = new MemoryIDBDatabase(
        name,
        dbData.version,
        dbData,
        storeKeyPaths,
        this.faultHooks,
      );
      req.result = db;

      if (needsUpgrade) {
        const upgradeTx = new MemoryIDBTransaction(
          db,
          dbData,
          storeKeyPaths,
          'versionchange',
          false,
        );
        req.transaction = upgradeTx;
        db.setUpgradeTransaction(upgradeTx);
        try {
          req.dispatchUpgradeNeeded(oldVersion, targetVersion);
          upgradeTx.finishNow();
        } finally {
          db.setUpgradeTransaction(null);
          req.transaction = null;
        }
      }

      req.dispatchSuccess();
    });

    return req as unknown as IDBOpenDBRequest;
  }

  deleteDatabase(name: string): IDBOpenDBRequest {
    const req = new MemoryIDBOpenDBRequest();
    queueMicrotask(() => {
      this.databasesMap.delete(name);
      this.keyPathsByDb.delete(name);
      req.result = undefined as unknown as MemoryIDBDatabase;
      req.dispatchSuccess();
    });
    return req as unknown as IDBOpenDBRequest;
  }

  async databases(): Promise<IDBDatabaseInfo[]> {
    const infos: IDBDatabaseInfo[] = [];
    for (const [name, data] of this.databasesMap.entries()) {
      infos.push({ name, version: data.version });
    }
    return infos;
  }

  cmp(first: unknown, second: unknown): number {
    if (first === second) return 0;
    return String(first) < String(second) ? -1 : 1;
  }

  clearAll(): void {
    this.databasesMap.clear();
    this.keyPathsByDb.clear();
  }
}

export interface WorkerMessageHook {
  readonly onMainToWorker?: (msg: MainToWorkerMessage) => void;
  readonly onWorkerToMain?: (msg: WorkerToMainMessage) => void;
  readonly manualStepping?: boolean;
}

type WorkerEventListener = (ev: { readonly data?: unknown; readonly message?: string }) => void;

/**
 * Deterministic in-memory `WorkerLike` wrapping production `createWorkerRuntime`
 * sharing the exact `SharedArrayBuffer` arena, with optional `manualStepping` and
 * `stepScheduledSlice(nowMs)` for race-free SPSC saturation and frame-slice testing.
 */
export class InMemoryWorkerTransport implements WorkerLike {
  onmessage: ((event: MessageEvent<WorkerToMainMessage>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;

  private readonly messageListeners = new Set<WorkerEventListener>();
  private readonly errorListeners = new Set<WorkerEventListener>();
  private readonly workerMessageListeners = new Set<
    (ev: { readonly data: MainToWorkerMessage }) => void
  >();
  private readonly hooks: WorkerMessageHook;
  private readonly manualStepping: boolean;

  private runtime: WorkerRuntime | null = null;
  private _terminated = false;
  private _activeSab: SharedArrayBuffer | null = null;
  private readonly _capturedArenas = new Map<number, SharedArrayBuffer>();

  // Virtual timer interception for deterministic `manualStepping` / `stepScheduledSlice`
  private virtualNowMs = 0;
  private nextTimerId = 1;
  private readonly pendingTimers = new Map<number, () => void>();

  constructor(hooks: WorkerMessageHook = {}) {
    this.hooks = hooks;
    this.manualStepping = hooks.manualStepping ?? false;

    const port: WorkerMessagePort = {
      addEventListener: (_type, listener) => {
        this.workerMessageListeners.add(listener);
      },
      removeEventListener: (_type, listener) => {
        this.workerMessageListeners.delete(listener);
      },
      postMessage: (msg: WorkerToMainMessage) => {
        queueMicrotask(() => {
          if (this._terminated) {
            return;
          }
          this.hooks.onWorkerToMain?.(msg);
          this.emitToMain(msg);
        });
      },
    };

    this.runtime = this.withOptionalTimerEnv(() => createWorkerRuntime(port));
  }

  get terminated(): boolean {
    return this._terminated;
  }

  get activeSab(): SharedArrayBuffer | null {
    return this._activeSab;
  }

  getArenaSab(arenaGeneration: number): SharedArrayBuffer | undefined {
    return this._capturedArenas.get(arenaGeneration);
  }

  addEventListener(type: 'message' | 'error', listener: WorkerEventListener): void {
    if (type === 'message') {
      this.messageListeners.add(listener);
    } else {
      this.errorListeners.add(listener);
    }
  }

  removeEventListener(type: 'message' | 'error', listener: WorkerEventListener): void {
    if (type === 'message') {
      this.messageListeners.delete(listener);
    } else {
      this.errorListeners.delete(listener);
    }
  }

  postMessage(message: MainToWorkerMessage): void {
    if (this._terminated) {
      return;
    }
    if (message.type === 'InitArena') {
      this._activeSab = message.sab;
      this._capturedArenas.set(message.arenaGeneration, message.sab);
    } else if (message.type === 'LoadNetlist' && message.nextArena !== undefined) {
      this._activeSab = message.nextArena.sab;
      this._capturedArenas.set(message.nextArena.arenaGeneration, message.nextArena.sab);
    }
    this.hooks.onMainToWorker?.(message);
    queueMicrotask(() => {
      if (this._terminated) {
        return;
      }
      this.withOptionalTimerEnv(() => {
        for (const listener of [...this.workerMessageListeners]) {
          listener({ data: message });
        }
      });
    });
  }

  stepScheduledSlice(nowMs: number): void {
    if (this._terminated) {
      return;
    }
    this.virtualNowMs = nowMs;
    const due = [...this.pendingTimers.entries()];
    this.pendingTimers.clear();
    if (due.length === 0) {
      return;
    }
    this.withOptionalTimerEnv(() => {
      for (const [, cb] of due) {
        cb();
      }
    });
  }

  injectError(message: string): void {
    if (this._terminated) {
      return;
    }
    const ev = { message };
    this.onerror?.(ev as unknown as ErrorEvent);
    for (const listener of [...this.errorListeners]) {
      listener(ev);
    }
  }

  terminate(): void {
    if (this._terminated) {
      return;
    }
    this._terminated = true;
    this.withOptionalTimerEnv(() => {
      this.runtime?.dispose();
    });
    this.runtime = null;
    this.pendingTimers.clear();
    this.workerMessageListeners.clear();
    this.messageListeners.clear();
    this.errorListeners.clear();
  }

  private emitToMain(msg: WorkerToMainMessage): void {
    const ev = { data: msg };
    this.onmessage?.(ev as unknown as MessageEvent<WorkerToMainMessage>);
    for (const listener of [...this.messageListeners]) {
      listener(ev);
    }
  }

  private withOptionalTimerEnv<T>(fn: () => T): T {
    if (!this.manualStepping) {
      return fn();
    }

    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    const origPerformance = globalThis.performance;
    const origNow = origPerformance.now.bind(origPerformance);

    const mockSetTimeout = ((
      handler: TimerHandler,
      _timeout?: number,
      ...args: unknown[]
    ): ReturnType<typeof setTimeout> => {
      const id = this.nextTimerId++;
      if (typeof handler === 'function') {
        this.pendingTimers.set(id, () => {
          (handler as (...cbArgs: unknown[]) => void)(...args);
        });
      }
      return id as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout;

    const mockClearTimeout = ((handle?: ReturnType<typeof setTimeout>): void => {
      if (typeof handle === 'number') {
        this.pendingTimers.delete(handle);
      }
    }) as typeof clearTimeout;

    const perfProxy = new Proxy(origPerformance, {
      get: (target, prop, receiver) => {
        if (prop === 'now') {
          return () => this.virtualNowMs;
        }
        const val = Reflect.get(target, prop, receiver);
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });

    globalThis.setTimeout = mockSetTimeout;
    globalThis.clearTimeout = mockClearTimeout;
    Object.defineProperty(globalThis, 'performance', {
      value: perfProxy,
      configurable: true,
      writable: true,
    });

    try {
      return fn();
    } finally {
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
      Object.defineProperty(globalThis, 'performance', {
        value: origPerformance,
        configurable: true,
        writable: true,
      });
      void origNow;
    }
  }
}

/**
 * Deterministic `requestAnimationFrame` / `cancelAnimationFrame` scheduler
 * for driving 60fps telemetry polling in Vitest `'node'`.
 */
export class MockRafScheduler implements RafScheduler {
  private nextId = 1;
  private readonly callbacks = new Map<number, (timestampMs: number) => void>();

  readonly requestFrame = (cb: (timestampMs: number) => void): number => {
    const id = this.nextId++;
    this.callbacks.set(id, cb);
    return id;
  };

  readonly cancelFrame = (id: number): void => {
    this.callbacks.delete(id);
  };

  flushNextFrame(timestampMs = 16): number {
    const batch = [...this.callbacks.values()];
    this.callbacks.clear();
    for (const cb of batch) {
      cb(timestampMs);
    }
    return batch.length;
  }

  pendingCount(): number {
    return this.callbacks.size;
  }

  clear(): void {
    this.callbacks.clear();
  }
}
