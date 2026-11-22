import { vi } from 'vitest';
import {
  DEFAULT_UI_PREFERENCES,
  type ProjectInput,
  type ProjectStorageService,
  type StorageBackend,
  UI_PREFERENCES_STORAGE_KEY,
  createProjectStorageService,
} from '../storage';
import {
  type ExportDownloadPayload,
  type ShortcutHandleResult,
  type WorkspaceLogic,
  createWorkspaceLogic,
} from '../ui/state/workspaceLogic';
import { SimulationClient } from '../worker';
import {
  InMemoryWorkerTransport,
  MemoryIDBFactory,
  MemoryStorage,
  MockRafScheduler,
  type WorkerMessageHook,
} from './mocks';

export const e2eTestSources = import.meta.glob('./*.test.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

export interface E2EHarnessOptions {
  /** Default: `true` when omitted; pass `false` to simulate missing COOP/COEP isolation. */
  readonly crossOriginIsolated?: boolean;
  /** Default: `true` when omitted; pass `false` to simulate non-secure context. */
  readonly isSecureContext?: boolean;
  /**
   * Default: `false` (`SimulationClient.init()` stores `client.isolationError` and enters `'degraded-mock'`).
   * Pass `true` to verify `SimulationClient.init()` throws `SimulationBridgeError('CROSS_ORIGIN_ISOLATION_MISSING')`.
   */
  readonly strictIsolation?: boolean;
  readonly localStorageQuotaBytes?: number;
  readonly preseedPreferencesJson?: string;
  readonly defaultBackend?: StorageBackend;
  readonly initialMaxNodes?: number;
  readonly ringCapacity?: number;
  readonly manualStepping?: boolean;
  readonly workerHooks?: WorkerMessageHook;
  readonly autoStartPolling?: boolean;
  readonly initialProject?: ProjectInput;
  readonly sharedStorage?: MemoryStorage;
  readonly sharedIdbFactory?: MemoryIDBFactory;
  readonly now?: () => string;
  readonly generateId?: () => string;
}

export interface E2EDispatchKeydownInit {
  readonly key: string;
  readonly code?: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly repeat?: boolean;
  readonly targetTagName?: 'BODY' | 'DIV' | 'BUTTON' | 'INPUT' | 'TEXTAREA' | 'SELECT';
  readonly isContentEditable?: boolean;
  readonly targetIsContentEditable?: boolean;
}

export interface E2EDispatchKeydownResult extends ShortcutHandleResult {
  readonly defaultPrevented: boolean;
}

export interface E2EWorkspaceHarness {
  readonly storage: MemoryStorage;
  readonly idbFactory: MemoryIDBFactory;
  readonly workerTransport: InMemoryWorkerTransport;
  readonly raf: MockRafScheduler;
  readonly storageService: ProjectStorageService;
  readonly simClient: SimulationClient;
  readonly workspace: WorkspaceLogic;
  readonly downloadedBundles: readonly ExportDownloadPayload[];
  getActiveSab(): SharedArrayBuffer | null;
  tickFrame(nowMs?: number): void;
  dispatchWindowBlur(): void;
  dispatchKeydown(init: E2EDispatchKeydownInit): E2EDispatchKeydownResult;
  dispose(): void;
}

export async function createE2EWorkspaceHarness(
  options: E2EHarnessOptions = {},
): Promise<E2EWorkspaceHarness> {
  const crossOriginIsolated = options.crossOriginIsolated ?? true;
  const isSecureContext = options.isSecureContext ?? true;
  const strictIsolation = options.strictIsolation ?? false;

  const storage =
    options.sharedStorage ??
    new MemoryStorage(
      options.localStorageQuotaBytes !== undefined
        ? { maxBytes: options.localStorageQuotaBytes }
        : {},
    );
  if (options.sharedStorage !== undefined && options.localStorageQuotaBytes !== undefined) {
    storage.setQuotaLimitBytes(options.localStorageQuotaBytes);
  }
  if (options.preseedPreferencesJson !== undefined) {
    storage.setItem(UI_PREFERENCES_STORAGE_KEY, options.preseedPreferencesJson);
  } else if (options.defaultBackend !== undefined) {
    storage.setItem(
      UI_PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        ...DEFAULT_UI_PREFERENCES,
        defaultBackend: options.defaultBackend,
      }),
    );
  }

  const idbFactory = options.sharedIdbFactory ?? new MemoryIDBFactory();
  const raf = new MockRafScheduler();
  const workerTransport = new InMemoryWorkerTransport({
    ...(options.workerHooks?.onMainToWorker !== undefined
      ? { onMainToWorker: options.workerHooks.onMainToWorker }
      : {}),
    ...(options.workerHooks?.onWorkerToMain !== undefined
      ? { onWorkerToMain: options.workerHooks.onWorkerToMain }
      : {}),
    manualStepping: options.manualStepping ?? options.workerHooks?.manualStepping ?? false,
  });

  vi.stubGlobal('crossOriginIsolated', crossOriginIsolated);
  vi.stubGlobal('isSecureContext', isSecureContext);
  vi.stubGlobal('requestAnimationFrame', raf.requestFrame);
  vi.stubGlobal('cancelAnimationFrame', raf.cancelFrame);

  let idCounter = 1;
  const generateId = options.generateId ?? (() => `e2e-id-${idCounter++}`);
  const now = options.now ?? (() => new Date(1_767_225_600_000 + idCounter * 1000).toISOString());

  const storageService = createProjectStorageService({
    localStorage: storage,
    idbFactory,
    ...(options.defaultBackend !== undefined ? { defaultBackend: options.defaultBackend } : {}),
    ...(options.localStorageQuotaBytes !== undefined
      ? { localStorageLimitBytes: options.localStorageQuotaBytes }
      : {}),
    now,
    generateId,
  });

  const simClient = new SimulationClient({
    workerFactory: () => workerTransport,
    strictIsolation,
    initialMaxNodes: options.initialMaxNodes ?? 64,
    ringCapacity: options.ringCapacity ?? 256,
  });

  const downloadedBundles: ExportDownloadPayload[] = [];

  const workspace = createWorkspaceLogic({
    simClient,
    storageService,
    rafScheduler: raf,
    ...(options.initialProject !== undefined ? { initialProject: options.initialProject } : {}),
    now,
    generateId,
    onDownloadBundle: (payload) => {
      downloadedBundles.push(payload);
    },
    autoStartPolling: options.autoStartPolling ?? true,
  });

  await workspace.init();

  let disposed = false;

  return {
    storage,
    idbFactory,
    workerTransport,
    raf,
    storageService,
    simClient,
    workspace,
    downloadedBundles,

    getActiveSab(): SharedArrayBuffer | null {
      return workerTransport.activeSab;
    },

    tickFrame(nowMs = 16): void {
      raf.flushNextFrame(nowMs);
    },

    dispatchWindowBlur(): void {
      workspace.handleWindowBlur();
    },

    dispatchKeydown(init: E2EDispatchKeydownInit): E2EDispatchKeydownResult {
      const contentEditable = init.targetIsContentEditable ?? init.isContentEditable;
      const result = workspace.handleKeyDown({
        key: init.key,
        ...(init.code !== undefined ? { code: init.code } : {}),
        ...(init.ctrlKey !== undefined ? { ctrlKey: init.ctrlKey } : {}),
        ...(init.metaKey !== undefined ? { metaKey: init.metaKey } : {}),
        ...(init.shiftKey !== undefined ? { shiftKey: init.shiftKey } : {}),
        ...(init.altKey !== undefined ? { altKey: init.altKey } : {}),
        ...(init.repeat !== undefined ? { repeat: init.repeat } : {}),
        ...(init.targetTagName !== undefined ? { targetTagName: init.targetTagName } : {}),
        ...(contentEditable !== undefined ? { targetIsContentEditable: contentEditable } : {}),
      });
      return {
        handled: result.handled,
        preventDefault: result.preventDefault,
        defaultPrevented: result.preventDefault,
      };
    },

    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      workspace.dispose();
      simClient.dispose();
      raf.clear();
      workerTransport.terminate();
      vi.unstubAllGlobals();
    },
  };
}
