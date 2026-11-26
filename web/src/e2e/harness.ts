import { vi } from 'vitest';
import type {
  ComponentId,
  ComponentTypeId,
  GridX,
  GridY,
  LogicLevel,
  NodeId,
  RotationDeg,
  SchematicDocument,
  WireId,
  WireSegment,
} from '../core';
import {
  DEFAULT_UI_PREFERENCES,
  type ProjectInput,
  type ProjectStorageService,
  type SampleFetchFn,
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
import { ArenaReader, SimulationClient } from '../worker';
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
  readonly fetchFn?: SampleFetchFn;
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
    ...(options.fetchFn !== undefined ? { fetchFn: options.fetchFn } : {}),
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

export interface ComponentTopologyEntry {
  readonly id: ComponentId;
  readonly typeId: ComponentTypeId;
  readonly x: GridX;
  readonly y: GridY;
  readonly rotation: RotationDeg;
  readonly label: string;
}

export interface WireTopologyEntry {
  readonly id: WireId;
  readonly x1: GridX;
  readonly y1: GridY;
  readonly x2: GridX;
  readonly y2: GridY;
  readonly bitWidth: 1;
}

export interface SchematicTopologySnapshot {
  readonly components: readonly ComponentTopologyEntry[];
  readonly wires: readonly WireTopologyEntry[];
}

export function snapshotSchematicTopology(schematic: SchematicDocument): SchematicTopologySnapshot {
  const components: ComponentTopologyEntry[] = schematic.components
    .map((c) => ({
      id: c.id,
      typeId: c.typeId,
      x: c.x,
      y: c.y,
      rotation: c.rotation,
      label: c.label,
    }))
    .sort((a, b) => a.id - b.id);

  const wires: WireTopologyEntry[] = schematic.wires
    .map((w) => ({
      id: w.id,
      x1: w.x1,
      y1: w.y1,
      x2: w.x2,
      y2: w.y2,
      bitWidth: w.bitWidth,
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  return { components, wires };
}

export function assertAllWiresOrthogonal(wires: readonly WireSegment[]): void {
  for (const w of wires) {
    if (
      !Number.isInteger(w.x1) ||
      !Number.isInteger(w.y1) ||
      !Number.isInteger(w.x2) ||
      !Number.isInteger(w.y2)
    ) {
      throw new Error(
        `Wire "${w.id}" has non-integer grid coordinates: (${w.x1},${w.y1}) -> (${w.x2},${w.y2}).`,
      );
    }
    if (w.x1 !== w.x2 && w.y1 !== w.y2) {
      throw new Error(
        `Wire "${w.id}" is non-orthogonal (diagonal): (${w.x1},${w.y1}) -> (${w.x2},${w.y2}).`,
      );
    }
    if (w.x1 === w.x2 && w.y1 === w.y2) {
      throw new Error(`Wire "${w.id}" has zero length at (${w.x1},${w.y1}).`);
    }
  }
}

export async function runWorkerTicksAndPoll(
  harness: E2EWorkspaceHarness,
  ticks: number,
  frameTimeMs = 16,
): Promise<void> {
  if (!Number.isInteger(ticks) || ticks < 0) {
    throw new RangeError(`Expected non-negative integer ticks, got ${String(ticks)}`);
  }
  await harness.workspace.waitForWorkerSync();
  for (let i = 0; i < ticks; i++) {
    await harness.workspace.stepTick();
  }
  if (harness.raf.pendingCount() > 0) {
    harness.tickFrame(frameTimeMs);
  } else {
    harness.workspace.pollTelemetryNow();
  }
}

export function readSabNodeLogicLevel(
  harness: E2EWorkspaceHarness,
  nodeId: NodeId,
): LogicLevel | null {
  const sab = harness.getActiveSab();
  if (sab === null) {
    return null;
  }
  return new ArenaReader(sab).readNodeState(nodeId);
}

export function assertComponentPinSignals(
  workspace: WorkspaceLogic,
  componentId: ComponentId,
  expected: Readonly<Record<string, LogicLevel>>,
): void {
  const actual = workspace.getComponentPinStates(componentId);
  for (const [pinName, expectedLevel] of Object.entries(expected)) {
    const actualLevel = actual[pinName];
    if (actualLevel === undefined) {
      const available = Object.keys(actual).join(', ') || 'none';
      throw new Error(
        `Component #${componentId} is missing pin "${pinName}" in compiled pin states (available: ${available}).`,
      );
    }
    if (actualLevel !== expectedLevel) {
      throw new Error(
        `Component #${componentId} pin "${pinName}" expected logic level ${expectedLevel}, got ${actualLevel}.`,
      );
    }
  }
}
