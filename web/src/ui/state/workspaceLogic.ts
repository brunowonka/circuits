import {
  AddWiresCommand,
  type AnnotationFontSize,
  type AnnotationLineStyle,
  type CommandHistory,
  CommandHistory as CommandHistoryImpl,
  CommitWireRouteCommand,
  type CompiledJunctionPoint,
  type CompilerDiagnostic,
  type ComponentDescriptor,
  type ComponentId,
  ComponentIdAllocator,
  type ComponentParams,
  type ComponentPropsPatch,
  type ComponentTypeId,
  type CustomComponentTypeId,
  type CustomIcRegistry,
  DeleteComponentsCommand,
  type DisplayRadix,
  type DuplicateComponentsCommand,
  type ExtractedPort,
  type FlattenedNetlist,
  type GridPoint,
  type GridX,
  type GridY,
  LED_COLOR_TOKENS,
  type LedColor,
  type LogicLevel,
  MEMORY_64K_BYTE_LENGTH,
  type MemoryChunkDto,
  MoveComponentsCommand,
  type NodeId,
  type PackageValidationResult,
  PlaceComponentCommand,
  type PlacedComponent,
  type ProjectDocument,
  RenameProjectCommand,
  RotateComponentsCommand,
  type RotationDeg,
  SaveCustomIcCommand,
  type SchematicCommand,
  type SchematicDocument,
  type SubcircuitDefinition,
  UpdateComponentPropsCommand,
  type ValidatedMemoryChunk,
  type WireId,
  type WireSegment,
  asGridX,
  asGridY,
  asNodeId,
  asSubcircuitId,
  asWireId,
  collectInternalWireIds,
  compileSchematic,
  computeJunctionPoints,
  createCustomIcRegistry,
  createDuplicateComponentsCommand,
  createEmptyProject,
  createMoveWithRubberBandCommand,
  createPlaceComponentCommand,
  extractSortedPorts,
  getComponentDescriptor,
  getComponentPinWorldPositions,
  getDefaultParams,
  getMaxComponentId,
  isAnnotationTypeId,
  isCustomComponentTypeId,
  isLogicLevel,
  normalizeCustomIcTypeId,
  planWireSplitCommit,
  pointsToWireSegments,
  rotateRotationDeg,
  searchCatalog,
  validateCustomIcForPackaging,
  validateMemoryChunks,
} from '../../core';
import {
  DEFAULT_ZOOM_PERCENT,
  type ProjectInput,
  type ProjectRecord,
  type ProjectStorageService,
  type ProjectSummary,
  QuotaExceededStorageError,
  type SampleCatalogEntry,
  type SampleCatalogService,
  type SampleFetchFn,
  type SaveResult,
  type StorageBackend,
  StorageError,
  type UIPreferences,
  createDefaultId,
  createProjectStorageService,
  createSampleCatalogService,
  deriveCopyTitle,
  normalizeZoomPercent,
  toPlainProjectDocument,
  toProjectRecord,
} from '../../storage';
import {
  type LoadNetlistMode,
  type MemoryReadResult,
  SIM_STATUS_PAUSED,
  SIM_STATUS_RUNNING,
  SIM_STATUS_UNINITIALIZED,
  type SimStatus,
  type SimulationBackend,
  SimulationBridgeError,
  SimulationClient,
  type SimulationClientErrorInfo,
  type SimulationClientMode,
  type StepClockEdgeResult,
  type TelemetrySnapshot,
  type VramRegionReadResult,
} from '../../worker';

export { parseAnnotationDimension } from './inspectorHelpers';

export type ToolMode = 'select' | 'wire' | 'pan';
export type ModalKind =
  | 'none'
  | 'project-manager'
  | 'package-ic'
  | 'quota-exceeded'
  | 'memory-detail';
export type ProjectManagerTab = 'saved' | 'samples';
export type SamplesManifestStatus = 'idle' | 'loading' | 'ready' | 'error';
export type InspectorMode = 'empty' | 'single' | 'multi';
export type StatusNoticeTone = 'info' | 'warn';

export interface StatusNotice {
  readonly tone: StatusNoticeTone;
  readonly text: string;
  readonly title: string;
}

export type PendingUnsavedAction =
  | { readonly type: 'new-blank' }
  | {
      readonly type: 'open-project';
      readonly projectId: string;
      readonly backend: StorageBackend;
    }
  | {
      readonly type: 'import-bundle';
      readonly jsonText: string;
      readonly targetBackend?: StorageBackend;
    }
  | {
      readonly type: 'load-sample';
      readonly sample: SampleCatalogEntry;
    };

export interface PendingDeleteTarget {
  readonly id: string;
  readonly title: string;
  readonly backend: StorageBackend;
}

export interface PackageValidationUiState extends PackageValidationResult {
  readonly trimmedName: string;
  readonly derivedTypeId: CustomComponentTypeId;
  readonly isOverwrite: boolean;
  readonly nameError: string | null;
}

export interface LedVisualState {
  readonly level: LogicLevel;
  readonly color: LedColor;
  readonly hex: string;
}

export interface RafScheduler {
  requestFrame(callback: (timestampMs: number) => void): number;
  cancelFrame(handle: number): void;
}

export interface ExportDownloadPayload {
  readonly filename: string;
  readonly jsonText: string;
}

export interface ShortcutKeyEvent {
  readonly key: string;
  readonly code?: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly repeat?: boolean;
  readonly targetTagName?: string | null;
  readonly targetIsContentEditable?: boolean;
}

export interface ShortcutHandleResult {
  readonly handled: boolean;
  readonly preventDefault: boolean;
}

export interface WorkspaceLogicOptions {
  readonly simClient?: SimulationClient;
  readonly storageService?: ProjectStorageService;
  readonly fetchFn?: SampleFetchFn;
  readonly rafScheduler?: RafScheduler;
  readonly initialProject?: ProjectInput;
  readonly now?: () => string;
  readonly generateId?: () => string;
  readonly onDownloadBundle?: (payload: ExportDownloadPayload) => void;
  readonly autoStartPolling?: boolean;
  readonly maxHistoryEntries?: number;
}

export function formatFrequencyHz(hz: number): string {
  if (!Number.isFinite(hz) || hz <= 0) {
    return '0 Hz';
  }
  if (hz >= 1_000_000_000) {
    return `${(hz / 1_000_000_000).toFixed(2)} GHz`;
  }
  if (hz >= 1_000_000) {
    return `${(hz / 1_000_000).toFixed(2)} MHz`;
  }
  if (hz >= 1_000) {
    return `${(hz / 1_000).toFixed(2)} kHz`;
  }
  if (hz >= 10) {
    return `${hz.toFixed(0)} Hz`;
  }
  return `${hz.toFixed(2).replace(/\.00$/, '')} Hz`;
}

export function formatFrequencyMilliHz(milliHz: bigint): string {
  if (milliHz <= 0n) {
    return '0 Hz';
  }
  if (milliHz >= 1_000_000_000_000n) {
    const ghz = Number(milliHz) / 1_000_000_000_000;
    return `${ghz.toFixed(2)} GHz`;
  }
  if (milliHz >= 1_000_000_000n) {
    const mhz = Number(milliHz) / 1_000_000_000;
    return `${mhz.toFixed(2)} MHz`;
  }
  if (milliHz >= 1_000_000n) {
    const khz = Number(milliHz) / 1_000_000;
    return `${khz.toFixed(2)} kHz`;
  }
  const hz = Number(milliHz) / 1_000;
  if (hz >= 10) {
    return `${Math.round(hz)} Hz`;
  }
  return `${hz.toFixed(2).replace(/\.00$/, '')} Hz`;
}

export function formatTickCount(tick: bigint): string {
  if (tick < 0n) {
    return '0';
  }
  if (tick >= 1_000_000_000_000n) {
    return `${(Number(tick) / 1_000_000_000_000).toFixed(2)}T`;
  }
  return tick.toLocaleString('en-US');
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${Math.round(bytes)} B`;
}

function createDefaultRafScheduler(): RafScheduler {
  if (
    typeof globalThis.requestAnimationFrame === 'function' &&
    typeof globalThis.cancelAnimationFrame === 'function'
  ) {
    return {
      requestFrame: (cb) => globalThis.requestAnimationFrame(cb),
      cancelFrame: (handle) => globalThis.cancelAnimationFrame(handle),
    };
  }

  let nextHandle = 1;
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  return {
    requestFrame: (cb) => {
      const handle = nextHandle++;
      const timer = setTimeout(() => {
        timers.delete(handle);
        cb(typeof performance !== 'undefined' ? performance.now() : Date.now());
      }, 16);
      timers.set(handle, timer);
      return handle;
    },
    cancelFrame: (handle) => {
      const timer = timers.get(handle);
      if (timer !== undefined) {
        clearTimeout(timer);
        timers.delete(handle);
      }
    },
  };
}

function defaultDownloadBundle(payload: ExportDownloadPayload): void {
  if (
    typeof document === 'undefined' ||
    typeof Blob === 'undefined' ||
    typeof URL === 'undefined'
  ) {
    return;
  }
  const blob = new Blob([payload.jsonText], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = payload.filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
}

function createBundleFilename(title: string): string {
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${slug.length > 0 ? slug : 'circuit'}.circuits.json`;
}

function isSameTelemetry(a: TelemetrySnapshot, b: TelemetrySnapshot): boolean {
  return (
    a.tick === b.tick &&
    a.achievedMilliHz === b.achievedMilliHz &&
    a.targetMilliHz === b.targetMilliHz &&
    a.simStatus === b.simStatus &&
    a.activeNodeCount === b.activeNodeCount &&
    a.appliedNetlistGen === b.appliedNetlistGen &&
    a.framePublishSeq === b.framePublishSeq &&
    a.lastFaultCode === b.lastFaultCode &&
    a.activeVramCount === b.activeVramCount
  );
}

function isSameWorkerError(
  a: SimulationClientErrorInfo | null,
  b: SimulationClientErrorInfo | null,
): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return a.code === b.code && a.message === b.message;
}

function isTextInputTarget(ev: ShortcutKeyEvent): boolean {
  if (ev.targetIsContentEditable === true) {
    return true;
  }
  const tag = (ev.targetTagName ?? '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

const DEFAULT_TELEMETRY: TelemetrySnapshot = {
  tick: 0n,
  achievedMilliHz: 0n,
  targetMilliHz: 1000n,
  simStatus: SIM_STATUS_UNINITIALIZED,
  activeNodeCount: 0,
  appliedNetlistGen: 0,
  framePublishSeq: 0,
  lastFaultCode: 0,
  activeVramCount: 0,
};

export interface WorkspaceLogic {
  // Lifecycle
  init(): Promise<void>;
  dispose(): void;
  subscribe(listener: () => void): () => void;
  waitForWorkerSync(): Promise<void>;
  startPolling(): void;
  stopPolling(): void;
  pollTelemetryNow(): void;

  // Read-only state getters
  readonly activeProject: ProjectDocument;
  readonly activeBackend: StorageBackend;
  readonly lastSavedAt: string | null;
  readonly isDirty: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly preferences: UIPreferences;
  readonly toolMode: ToolMode;
  readonly effectiveToolMode: ToolMode;
  readonly isSpacePanning: boolean;
  readonly ghostRotation: RotationDeg;
  readonly armedComponentTypeId: ComponentTypeId | null;
  readonly paletteSearchQuery: string;
  readonly selectedComponentIds: readonly ComponentId[];
  readonly selectedWireIds: readonly WireId[];
  readonly cursorGridPos: { readonly x: GridX; readonly y: GridY } | null;
  readonly netlistGeneration: number;
  readonly compileDiagnostics: readonly CompilerDiagnostic[];
  readonly lastValidNetlist: FlattenedNetlist | null;
  readonly lastValidComponentNodes: ReadonlyMap<ComponentId, Readonly<Record<string, NodeId>>>;
  readonly lastValidWireNodes: ReadonlyMap<WireId, NodeId>;
  readonly lastValidJunctionPoints: readonly CompiledJunctionPoint[];
  readonly lastValidPorts: readonly ExtractedPort[];
  readonly lastValidPrimitiveCount: number;
  readonly peekIcStack: readonly CustomComponentTypeId[];
  readonly activePeekIc: SubcircuitDefinition | null;
  readonly activePeekJunctionPoints: readonly CompiledJunctionPoint[];
  readonly telemetry: TelemetrySnapshot;
  readonly nodeStates: Uint8Array;
  readonly targetHz: number;
  readonly heldButtons: ReadonlySet<ComponentId>;
  readonly workerError: SimulationClientErrorInfo | null;
  readonly activeModal: ModalKind;
  readonly activeMemoryComponentId: ComponentId | null;
  readonly sessionEpoch: number;
  readonly projectManagerTab: ProjectManagerTab;
  readonly projectsList: readonly ProjectSummary[];
  readonly projectsLoading: boolean;
  readonly samplesManifestStatus: SamplesManifestStatus;
  readonly samplesList: readonly SampleCatalogEntry[];
  readonly samplesError: string | null;
  readonly loadingSampleId: string | null;
  readonly modalError: string | null;
  readonly localStorageUsageBytes: number;
  readonly localStorageQuotaBytes: number;
  readonly pendingUnsavedAction: PendingUnsavedAction | null;
  readonly isResolvingUnsavedAction: boolean;
  readonly pendingDeleteTarget: PendingDeleteTarget | null;
  readonly packageIcName: string;
  readonly packageValidation: PackageValidationUiState;
  readonly quotaError: QuotaExceededStorageError | null;
  readonly pendingQuotaProject: ProjectRecord | null;

  // Derived getters
  readonly customIcRegistry: CustomIcRegistry;
  readonly filteredCatalog: readonly ComponentDescriptor[];
  readonly selectedComponents: readonly PlacedComponent[];
  readonly inspectorMode: InspectorMode;
  readonly isRunning: boolean;
  readonly simStatus: SimStatus;
  readonly clientMode: SimulationClientMode;
  readonly simBackend: SimulationBackend;
  readonly statusNotice: StatusNotice | null;
  readonly isolationError: SimulationBridgeError | null;
  readonly isSabIsolated: boolean;
  readonly hasCompileErrors: boolean;
  readonly extractedPorts: ReturnType<typeof extractSortedPorts>;

  // Live pin & visual state queries
  getComponentPinNodes(componentId: ComponentId): Readonly<Record<string, NodeId>> | undefined;
  getNodeLogicLevel(nodeId: NodeId): LogicLevel;
  getComponentPinStates(componentId: ComponentId): Readonly<Record<string, LogicLevel>>;
  getLedVisualState(comp: PlacedComponent): LedVisualState;
  getPendingSwitchLevel(componentId: ComponentId): LogicLevel | undefined;
  getPendingByteInput(componentId: ComponentId): number | undefined;
  isButtonHeld(componentId: ComponentId): boolean;
  readVramRegion(componentId: ComponentId, out?: Uint8Array): VramRegionReadResult | null;
  readMemory(componentId: ComponentId, offset?: number, length?: number): Promise<MemoryReadResult>;
  writeMemory(componentId: ComponentId, offset: number, data: Uint8Array): Promise<void>;
  registerFrameHook(callback: () => void): () => void;
  registerFitHandler(handler: () => void): () => void;
  fitToView(): void;

  // Schematic & selection commands
  executeCommand(command: SchematicCommand): void;
  undo(): boolean;
  redo(): boolean;
  placeComponent(
    typeId: ComponentTypeId,
    position?: { readonly x: GridX | number; readonly y: GridY | number },
    options?: {
      readonly label?: string;
      readonly params?: ComponentParams;
      readonly rotation?: RotationDeg;
      readonly selectPlaced?: boolean;
    },
  ): PlacedComponent | null;
  moveComponents(ids: readonly ComponentId[], dx: number, dy: number): void;
  moveComponentsWithRubberBand(ids: readonly ComponentId[], dx: number, dy: number): void;
  rotateComponents(ids: readonly ComponentId[], deltaDeg?: 90 | -90 | 180 | 270): void;
  rotateSelectedOrGhost(deltaDeg?: 90 | -90 | 180 | 270): void;
  duplicateSelected(): readonly PlacedComponent[];
  deleteSelected(): void;
  deleteComponents(ids: readonly ComponentId[]): void;
  updateComponentProps(componentId: ComponentId, patch: ComponentPropsPatch): void;
  addWires(wires: readonly WireSegment[]): void;
  commitWireRoute(points: readonly GridPoint[]): void;
  renameProject(title: string): void;
  selectComponent(id: ComponentId, additive?: boolean): void;
  selectWire(wireId: WireId, additive?: boolean): void;
  selectComponents(ids: readonly ComponentId[], wireIds?: readonly WireId[]): void;
  clearSelection(): void;
  enterIcPeek(typeId: ComponentTypeId): void;
  exitIcPeek(): void;
  exitAllIcPeek(): void;

  // Tool, palette & viewport preferences
  setToolMode(mode: ToolMode): void;
  setGhostRotation(rotation: RotationDeg): void;
  armPlacement(typeId: ComponentTypeId | null): void;
  toggleArmPlacement(typeId: ComponentTypeId): void;
  setPaletteSearchQuery(query: string): void;
  setCursorGridPos(x: number, y: number): void;
  clearCursorGridPos(): void;
  updatePreferences(patch: Partial<UIPreferences>): void;
  togglePaletteCollapsed(): void;
  toggleGridVisible(): void;
  toggleSnapToGrid(): void;
  setZoomPercent(zoomPercent: number): void;
  zoomIn(): void;
  zoomOut(): void;
  resetZoom(): void;

  // Simulation transport & input pokes
  setRunState(running: boolean): Promise<void>;
  toggleRunPause(): Promise<void>;
  stepTick(): Promise<void>;
  stepClockEdge(maxActiveTicksBudget?: number): Promise<StepClockEdgeResult>;
  reset(): Promise<void>;
  setTargetHz(hz: number): Promise<void>;
  pressButton(componentId: ComponentId): void;
  releaseButton(componentId: ComponentId): void;
  releaseAllButtons(): void;
  toggleSwitch(componentId: ComponentId): void;
  pokeByteInput(componentId: ComponentId, value: number): void;
  stepByteInput(componentId: ComponentId, delta: 1 | -1): void;

  // Persistence & Modals
  saveActiveProject(overrideBackend?: StorageBackend): Promise<boolean>;
  openProjectManagerModal(): Promise<void>;
  openPackageIcModal(): void;
  openMemoryDetail(componentId: ComponentId): void;
  closeModal(): void;
  clearModalError(): void;
  setProjectManagerTab(tab: ProjectManagerTab): void;
  loadSamplesManifest(options?: { readonly force?: boolean }): Promise<void>;
  retryLoadSamplesManifest(): Promise<void>;
  requestLoadSample(sample: SampleCatalogEntry): Promise<void>;
  refreshProjectsList(): Promise<void>;
  setPreferredBackend(backend: StorageBackend): void;
  requestNewBlankProject(): Promise<void>;
  requestOpenProject(id: string, backend: StorageBackend): Promise<void>;
  requestImportBundle(jsonText: string, targetBackend?: StorageBackend): Promise<void>;
  resolvePendingUnsavedAction(choice: 'save' | 'discard' | 'cancel'): Promise<void>;
  renameStoredProject(id: string, backend: StorageBackend, title: string): Promise<boolean>;
  duplicateStoredProject(id: string, backend: StorageBackend): Promise<boolean>;
  requestDeleteProject(summary: ProjectSummary): void;
  confirmDeleteProject(): Promise<void>;
  cancelDeleteProject(): void;
  exportProjectBundle(id?: string, backend?: StorageBackend): Promise<ExportDownloadPayload | null>;
  setPackageIcName(name: string): void;
  confirmPackageIc(): boolean;
  switchAndSaveToIndexedDb(): Promise<boolean>;
  exportQuotaFallbackBundle(): ExportDownloadPayload;

  // Keyboard & blur handlers
  handleKeyDown(ev: ShortcutKeyEvent): ShortcutHandleResult;
  handleKeyUp(ev: ShortcutKeyEvent): ShortcutHandleResult;
  handleWindowBlur(): void;
}

export function createWorkspaceLogic(options: WorkspaceLogicOptions = {}): WorkspaceLogic {
  const now = options.now ?? (() => new Date().toISOString());
  const generateId = options.generateId ?? createDefaultId;
  const rafScheduler = options.rafScheduler ?? createDefaultRafScheduler();
  const onDownloadBundle = options.onDownloadBundle ?? defaultDownloadBundle;
  const autoStartPolling = options.autoStartPolling ?? true;
  const maxHistoryEntries = options.maxHistoryEntries ?? 100;

  const simClient = options.simClient ?? new SimulationClient({ strictIsolation: false });
  const storageService =
    options.storageService ??
    createProjectStorageService({
      now,
      generateId,
    });
  const sampleCatalogService: SampleCatalogService = createSampleCatalogService(
    options.fetchFn !== undefined ? { fetchFn: options.fetchFn } : undefined,
  );

  let preferences: UIPreferences = storageService.loadPreferences();
  let activeBackend: StorageBackend =
    options.initialProject !== undefined &&
    'backend' in options.initialProject &&
    options.initialProject.backend !== undefined
      ? options.initialProject.backend
      : preferences.defaultBackend;

  let activeProject: ProjectDocument =
    options.initialProject !== undefined
      ? toPlainProjectDocument(options.initialProject)
      : createEmptyProject(generateId(), 'Untitled Circuit', now());

  let lastSavedAt: string | null =
    options.initialProject !== undefined &&
    'backend' in options.initialProject &&
    options.initialProject.backend !== undefined
      ? activeProject.updatedAt
      : null;

  const commandHistory: CommandHistory = new CommandHistoryImpl(maxHistoryEntries);
  const allocator = new ComponentIdAllocator();
  const internedPaths = new Map<string, ComponentId>();

  const syncAllocatorToProject = (project: ProjectDocument): void => {
    const maxId = getMaxComponentId(project.schematic, project.customIcs);
    if (maxId !== null) {
      allocator.advancePast(maxId);
    }
  };
  syncAllocatorToProject(activeProject);

  // Revision stacks for exact Undo/Redo dirty tracking
  let revCounter = 0;
  let currentStateRev = 0;
  let savedStateRev = 0;
  const undoRevs: number[] = [];
  const redoRevs: number[] = [];

  // Tool / selection / UI state
  let toolMode: ToolMode = 'select';
  let prePanToolMode: ToolMode | null = null;
  let ghostRotation: RotationDeg = 0;
  let armedComponentTypeId: ComponentTypeId | null = null;
  let paletteSearchQuery = '';
  let selectedComponentIds: ComponentId[] = [];
  let selectedWireIds: WireId[] = [];
  let cursorGridPos: { readonly x: GridX; readonly y: GridY } | null = null;

  // Compilation & simulation state
  let netlistGeneration = 0;
  let compileDiagnostics: readonly CompilerDiagnostic[] = [];
  let lastValidNetlist: FlattenedNetlist | null = null;
  let lastValidComponentNodes: ReadonlyMap<
    ComponentId,
    Readonly<Record<string, NodeId>>
  > = new Map();
  let lastValidWireNodes: ReadonlyMap<WireId, NodeId> = new Map();
  let lastValidJunctionPoints: readonly CompiledJunctionPoint[] = [];
  let lastValidPorts: readonly ExtractedPort[] = [];
  let lastValidPrimitiveCount = 0;

  // Mode A2 read-only subcircuit peek stack
  let peekIcStack: CustomComponentTypeId[] = [];
  let cachedPeekIc: SubcircuitDefinition | null = null;
  let cachedPeekJunctions: readonly CompiledJunctionPoint[] = [];

  let telemetry: TelemetrySnapshot = DEFAULT_TELEMETRY;
  let nodeStates = new Uint8Array(64);
  let scratchNodeStates = new Uint8Array(64);
  let targetHz = 1;
  const heldButtons = new Set<ComponentId>();
  interface PendingPokeMeta {
    readonly seqAtPoke: number;
    readonly arenaGenAtPoke?: number;
    readonly writeIdxAtPoke?: number;
    readonly hadPendingOverflow?: boolean;
  }
  interface PendingSwitchTarget extends PendingPokeMeta {
    readonly level: LogicLevel;
  }
  interface PendingByteTarget extends PendingPokeMeta {
    readonly value: number;
  }
  const pendingSwitchTargets = new Map<ComponentId, PendingSwitchTarget>();
  const pendingByteTargets = new Map<ComponentId, PendingByteTarget>();
  const preSyncButtonPokes = new Map<ComponentId, LogicLevel>();
  const preSyncSwitchPokes = new Map<ComponentId, LogicLevel>();
  const preSyncBytePokes = new Map<ComponentId, number>();
  const actuatedInputIds = new Set<ComponentId>();
  interface CompiledComponentSnapshot {
    readonly typeId: ComponentTypeId;
    readonly defaultValue?: number;
    readonly defaultState?: LogicLevel;
  }
  let lastCompiledComponentSnapshot = new Map<ComponentId, CompiledComponentSnapshot>();
  let syncedComponentEntries = new Map<ComponentId, CompiledComponentSnapshot>();
  let syncedComponentNodes = new Map<ComponentId, Readonly<Record<string, NodeId>>>();
  let pendingLoadNetlistCount = 0;
  let workerError: SimulationClientErrorInfo | null = null;
  let statusNotice: StatusNotice | null = null;
  let statusNoticeTimer: ReturnType<typeof setTimeout> | null = null;

  // Modal & persistence state
  let activeModal: ModalKind = 'none';
  let activeMemoryComponentId: ComponentId | null = null;
  let projectManagerTab: ProjectManagerTab = 'saved';
  let projectsList: readonly ProjectSummary[] = [];
  let projectsLoading = false;
  let samplesManifestStatus: SamplesManifestStatus = 'idle';
  let samplesList: readonly SampleCatalogEntry[] = [];
  let samplesError: string | null = null;
  let loadingSampleId: string | null = null;
  let manifestRequestToken = 0;
  let manifestAbortController: AbortController | null = null;
  let sampleRequestToken = 0;
  let sampleAbortController: AbortController | null = null;
  let modalError: string | null = null;
  let localStorageUsageBytes = storageService.estimateLocalStorageUsageBytes();
  const localStorageQuotaBytes = storageService.getLocalStorageQuotaBytes();
  let pendingUnsavedAction: PendingUnsavedAction | null = null;
  let resolvingUnsavedAction = false;
  let unsavedActionResolveToken = 0;
  let projectsListToken = 0;
  let pendingDeleteTarget: PendingDeleteTarget | null = null;
  let packageIcName = '';
  let quotaError: QuotaExceededStorageError | null = null;
  let pendingQuotaProject: ProjectRecord | null = null;
  let pendingQuotaImportJson: string | null = null;
  let pendingQuotaOrigin: 'save-active' | 'rename' | 'duplicate' | null = null;
  let pendingQuotaSourceBackend: StorageBackend | null = null;

  // Lifecycle / async serialization
  let disposed = false;
  let initialized = false;
  let sessionEpoch = 0;
  let modalSessionToken = 0;
  let workerQueue: Promise<void> = Promise.resolve();
  let pollingActive = false;
  let rafHandle: number | null = null;
  const listeners = new Set<() => void>();
  const frameHooks = new Set<() => void>();
  let fitHandler: (() => void) | null = null;

  const notify = (): void => {
    if (disposed) return;
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const clearStatusNotice = (shouldNotify = true): void => {
    if (statusNoticeTimer !== null) {
      clearTimeout(statusNoticeTimer);
      statusNoticeTimer = null;
    }
    if (statusNotice !== null) {
      statusNotice = null;
      if (shouldNotify && !disposed) {
        notify();
      }
    }
  };

  const setStatusNotice = (notice: StatusNotice): void => {
    if (statusNoticeTimer !== null) {
      clearTimeout(statusNoticeTimer);
      statusNoticeTimer = null;
    }
    statusNotice = notice;
    statusNoticeTimer = setTimeout(() => {
      statusNoticeTimer = null;
      if (!disposed && statusNotice !== null) {
        statusNotice = null;
        notify();
      }
    }, 5_000);
    notify();
  };

  const enqueueWorkerTask = (task: () => Promise<void>): Promise<void> => {
    const capturedEpoch = sessionEpoch;
    const run = async (): Promise<void> => {
      if (disposed || sessionEpoch !== capturedEpoch) {
        return;
      }
      try {
        await task();
        if (!disposed && sessionEpoch === capturedEpoch) {
          workerError = simClient.lastError;
          pollTelemetryNow();
        }
      } catch (err) {
        if (!disposed && sessionEpoch === capturedEpoch) {
          workerError = simClient.lastError ?? {
            code: 'COMMAND_FAILED',
            message: err instanceof Error ? err.message : String(err),
          };
          notify();
        }
      }
    };
    workerQueue = workerQueue.then(run, run);
    return workerQueue;
  };

  const enqueueWorkerRpc = <T>(task: () => Promise<T>): Promise<T> => {
    if (disposed) {
      return Promise.reject(
        new SimulationBridgeError('WORKER_UNAVAILABLE', 'WorkspaceLogic disposed.'),
      );
    }
    const capturedEpoch = sessionEpoch;
    const run = async (): Promise<T> => {
      if (disposed || sessionEpoch !== capturedEpoch) {
        throw new SimulationBridgeError('WORKER_UNAVAILABLE', 'Workspace session changed.');
      }
      if (simClient.mode === 'uninitialized') {
        throw new SimulationBridgeError(
          'ARENA_UNINITIALIZED',
          'Simulation client is not initialized.',
        );
      }
      return task();
    };
    const nextTask = workerQueue.then(run, run);
    workerQueue = nextTask.then(
      () => undefined,
      () => undefined,
    );
    return nextTask;
  };

  let cachedCustomIcSource: readonly SubcircuitDefinition[] | null = null;
  let cachedCustomIcRegistry: CustomIcRegistry = createCustomIcRegistry([]);
  const getCustomIcRegistry = (): CustomIcRegistry => {
    if (cachedCustomIcSource !== activeProject.customIcs) {
      cachedCustomIcSource = activeProject.customIcs;
      cachedCustomIcRegistry = createCustomIcRegistry(activeProject.customIcs);
    }
    return cachedCustomIcRegistry;
  };

  const syncPeekCache = (): void => {
    const topId = peekIcStack.at(-1);
    if (topId === undefined) {
      cachedPeekIc = null;
      cachedPeekJunctions = [];
      return;
    }
    const def = getCustomIcRegistry().get(topId) ?? null;
    cachedPeekIc = def;
    cachedPeekJunctions =
      def !== null
        ? computeJunctionPoints(def.schematic.wires).map((jp) => ({
            x: jp.x,
            y: jp.y,
            nodeId: jp.nodeId ?? asNodeId(0),
          }))
        : [];
  };

  const pruneSelectionToSchematic = (schematic: SchematicDocument): void => {
    const validCompIds = new Set(schematic.components.map((c) => c.id));
    const validWireIds = new Set(schematic.wires.map((w) => w.id));
    selectedComponentIds = selectedComponentIds.filter((id) => validCompIds.has(id));
    selectedWireIds = selectedWireIds.filter((id) => validWireIds.has(id));
  };

  const clearMemoryDetailIfTargetMissing = (): void => {
    if (
      activeModal === 'memory-detail' &&
      activeMemoryComponentId !== null &&
      peekIcStack.length === 0
    ) {
      const stillPresent = activeProject.schematic.components.some(
        (c) => c.id === activeMemoryComponentId && c.typeId === 'mem_rw_64k',
      );
      if (!stillPresent) {
        activeModal = 'none';
        activeMemoryComponentId = null;
      }
    }
  };

  const isSameMemoryChunks = (
    a: readonly MemoryChunkDto[] | undefined,
    b: readonly MemoryChunkDto[] | undefined,
  ): boolean => {
    const lenA = a?.length ?? 0;
    const lenB = b?.length ?? 0;
    if (lenA !== lenB) return false;
    if (lenA === 0) return true;
    for (let i = 0; i < lenA; i++) {
      const ca = a?.[i];
      const cb = b?.[i];
      if (ca === undefined || cb === undefined) return false;
      if (ca.offset !== cb.offset || ca.dataB64 !== cb.dataB64) {
        return false;
      }
    }
    return true;
  };

  const releaseRemovedHeldButtons = (nextProject: ProjectDocument): void => {
    if (heldButtons.size === 0 && preSyncButtonPokes.size === 0) return;
    const nextIds = new Set(nextProject.schematic.components.map((c) => c.id));
    for (const id of [...heldButtons]) {
      if (!nextIds.has(id)) {
        heldButtons.delete(id);
        preSyncButtonPokes.delete(id);
        if (simClient.mode !== 'uninitialized') {
          simClient.pokeInput(id, 'button', 0);
        }
      }
    }
    for (const id of [...preSyncButtonPokes.keys()]) {
      if (!nextIds.has(id)) {
        preSyncButtonPokes.delete(id);
      }
    }
  };

  const VALID_LED_COLORS: ReadonlySet<string> = new Set<LedColor>([
    'red',
    'green',
    'yellow',
    'blue',
  ]);
  const VALID_DISPLAY_RADICES: ReadonlySet<string> = new Set(['bin', 'dec', 'hex']);
  const VALID_ANNOTATION_LINE_STYLES: ReadonlySet<string> = new Set<AnnotationLineStyle>([
    'dashed',
    'solid',
  ]);
  const VALID_ANNOTATION_FONT_SIZES: ReadonlySet<string> = new Set<AnnotationFontSize>([
    'sm',
    'md',
    'lg',
  ]);

  const hasRotatableSelection = (ids: readonly ComponentId[]): boolean => {
    const idSet = new Set<ComponentId>(ids);
    return activeProject.schematic.components.some(
      (c) => idSet.has(c.id) && !isAnnotationTypeId(c.typeId),
    );
  };

  const buildComponentSnapshot = (
    schematic: SchematicDocument,
  ): Map<ComponentId, CompiledComponentSnapshot> => {
    const map = new Map<ComponentId, CompiledComponentSnapshot>();
    for (const c of schematic.components) {
      if (c.typeId === 'io_input_8') {
        map.set(c.id, {
          typeId: c.typeId,
          defaultValue: (c.params.value ?? 0) & 0xff,
        });
      } else if (c.typeId === 'io_switch') {
        map.set(c.id, {
          typeId: c.typeId,
          defaultState: c.params.defaultState ?? 0,
        });
      } else {
        map.set(c.id, { typeId: c.typeId });
      }
    }
    return map;
  };

  const reconcilePendingTargetsForSchematicChange = (mode: LoadNetlistMode): void => {
    const nextSnapshot = buildComponentSnapshot(activeProject.schematic);
    if (mode === 'coldReset') {
      pendingSwitchTargets.clear();
      pendingByteTargets.clear();
      preSyncButtonPokes.clear();
      preSyncSwitchPokes.clear();
      preSyncBytePokes.clear();
      actuatedInputIds.clear();
      lastCompiledComponentSnapshot = nextSnapshot;
      return;
    }

    const touchedIds = new Set<ComponentId>([
      ...pendingSwitchTargets.keys(),
      ...pendingByteTargets.keys(),
      ...preSyncButtonPokes.keys(),
      ...preSyncSwitchPokes.keys(),
      ...preSyncBytePokes.keys(),
      ...actuatedInputIds.keys(),
      ...syncedComponentEntries.keys(),
      ...syncedComponentNodes.keys(),
    ]);

    for (const id of touchedIds) {
      const next = nextSnapshot.get(id);
      const prev = lastCompiledComponentSnapshot.get(id);
      if (next === undefined || (prev !== undefined && prev.typeId !== next.typeId)) {
        pendingSwitchTargets.delete(id);
        pendingByteTargets.delete(id);
        preSyncButtonPokes.delete(id);
        preSyncSwitchPokes.delete(id);
        preSyncBytePokes.delete(id);
        actuatedInputIds.delete(id);
        syncedComponentEntries.delete(id);
        syncedComponentNodes.delete(id);
        continue;
      }
      if (
        next.typeId === 'io_input_8' &&
        prev !== undefined &&
        next.defaultValue !== prev.defaultValue
      ) {
        pendingByteTargets.delete(id);
        preSyncBytePokes.delete(id);
        syncedComponentEntries.delete(id);
        syncedComponentNodes.delete(id);
      }
      if (
        next.typeId === 'io_switch' &&
        prev !== undefined &&
        next.defaultState !== prev.defaultState &&
        !actuatedInputIds.has(id)
      ) {
        pendingSwitchTargets.delete(id);
        preSyncSwitchPokes.delete(id);
        if (telemetry.tick === 0n) {
          syncedComponentEntries.delete(id);
          syncedComponentNodes.delete(id);
        }
      }
    }

    lastCompiledComponentSnapshot = nextSnapshot;
  };

  const replayPreSyncPokes = async (capturedEpoch: number): Promise<void> => {
    if (disposed || sessionEpoch !== capturedEpoch || simClient.mode === 'uninitialized') {
      return;
    }
    if (
      preSyncButtonPokes.size === 0 &&
      preSyncSwitchPokes.size === 0 &&
      preSyncBytePokes.size === 0
    ) {
      return;
    }
    const existingIds = new Set(activeProject.schematic.components.map((c) => c.id));
    const buttonEntries = [...preSyncButtonPokes.entries()];
    const switchEntries = [...preSyncSwitchPokes.entries()];
    const byteEntries = [...preSyncBytePokes.entries()];
    preSyncButtonPokes.clear();
    preSyncSwitchPokes.clear();
    preSyncBytePokes.clear();

    let replayedAny = false;
    for (const [compId, level] of buttonEntries) {
      if (!existingIds.has(compId)) continue;
      replayedAny = true;
      simClient.pokeInput(compId, 'button', level);
    }
    for (const [compId, level] of switchEntries) {
      if (!existingIds.has(compId)) continue;
      replayedAny = true;
      const prePokeSeq = simClient.readTelemetry().framePublishSeq;
      simClient.pokeInput(compId, 'switch', level);
      const ringProgress =
        typeof simClient.getInputRingProgress === 'function'
          ? simClient.getInputRingProgress()
          : null;
      const seqAtPoke =
        ringProgress !== null &&
        ringProgress.readerArenaGeneration < ringProgress.producerArenaGeneration
          ? 0
          : prePokeSeq;
      pendingSwitchTargets.set(compId, {
        level,
        seqAtPoke,
        ...(ringProgress !== null
          ? {
              arenaGenAtPoke: ringProgress.producerArenaGeneration,
              writeIdxAtPoke: ringProgress.producerWriteIdx,
              hadPendingOverflow: ringProgress.pendingPokeCount > 0,
            }
          : {}),
      });
    }
    for (const [compId, value] of byteEntries) {
      if (!existingIds.has(compId)) continue;
      replayedAny = true;
      const prePokeSeq = simClient.readTelemetry().framePublishSeq;
      simClient.pokeByteInput(compId, value);
      const ringProgress =
        typeof simClient.getInputRingProgress === 'function'
          ? simClient.getInputRingProgress()
          : null;
      const seqAtPoke =
        ringProgress !== null &&
        ringProgress.readerArenaGeneration < ringProgress.producerArenaGeneration
          ? 0
          : prePokeSeq;
      pendingByteTargets.set(compId, {
        value,
        seqAtPoke,
        ...(ringProgress !== null
          ? {
              arenaGenAtPoke: ringProgress.producerArenaGeneration,
              writeIdxAtPoke: ringProgress.producerWriteIdx,
              hadPendingOverflow: ringProgress.pendingPokeCount > 0,
            }
          : {}),
      });
    }
    if (replayedAny && simClient.mode === 'worker-sab') {
      const currentStatus = simClient.readTelemetry().simStatus;
      if (currentStatus === SIM_STATUS_PAUSED) {
        await simClient.setRunState(false);
      } else if (currentStatus === SIM_STATUS_RUNNING) {
        await simClient.setRunState(false);
        if (!disposed && sessionEpoch === capturedEpoch) {
          await simClient.setRunState(true);
        }
      }
    }
  };

  const compileAndUpload = (mode: LoadNetlistMode): void => {
    clearStatusNotice(false);
    reconcilePendingTargetsForSchematicChange(mode);
    netlistGeneration = netlistGeneration >= 0xffff_ffff ? 1 : netlistGeneration + 1;
    const result = compileSchematic(activeProject.schematic, {
      netlistGeneration,
      customIcs: getCustomIcRegistry(),
      allocator,
      internedPaths,
    });

    if (!result.ok) {
      compileDiagnostics = result.diagnostics;
      notify();
      if (mode === 'coldReset' && simClient.mode !== 'uninitialized') {
        const emptyNetlist: FlattenedNetlist = {
          schemaVersion: 1,
          netlistGeneration,
          nodeCount: 0,
          components: [],
        };
        const capturedEpoch = sessionEpoch;
        pendingLoadNetlistCount += 1;
        void enqueueWorkerTask(async () => {
          try {
            await simClient.loadNetlist(emptyNetlist, 'coldReset');
            if (!disposed && sessionEpoch === capturedEpoch) {
              pendingLoadNetlistCount = Math.max(0, pendingLoadNetlistCount - 1);
              if (pendingLoadNetlistCount === 0) {
                syncedComponentEntries = new Map();
                syncedComponentNodes = new Map();
              }
            }
          } catch (err) {
            if (!disposed && sessionEpoch === capturedEpoch) {
              pendingLoadNetlistCount = Math.max(0, pendingLoadNetlistCount - 1);
            }
            throw err;
          }
        });
      }
      return;
    }

    compileDiagnostics = [];
    lastValidNetlist = result.netlist;
    lastValidComponentNodes = result.componentNodes;
    lastValidWireNodes = result.wireNodes;
    lastValidJunctionPoints = result.junctionPoints;
    lastValidPorts = result.ports;
    lastValidPrimitiveCount = result.primitiveCount;
    notify();

    if (simClient.mode !== 'uninitialized') {
      const compiledNetlist = result.netlist;
      const compiledNodes = result.componentNodes;
      const compiledSnapshot = buildComponentSnapshot(activeProject.schematic);
      const capturedEpoch = sessionEpoch;
      pendingLoadNetlistCount += 1;
      void enqueueWorkerTask(async () => {
        try {
          await simClient.loadNetlist(compiledNetlist, mode);
          if (!disposed && sessionEpoch === capturedEpoch) {
            pendingLoadNetlistCount = Math.max(0, pendingLoadNetlistCount - 1);
            if (pendingLoadNetlistCount === 0) {
              syncedComponentEntries = compiledSnapshot;
              syncedComponentNodes = new Map(compiledNodes);
              await replayPreSyncPokes(capturedEpoch);
            } else {
              const nextSyncedNodes = new Map<ComponentId, Readonly<Record<string, NodeId>>>();
              for (const id of syncedComponentEntries.keys()) {
                const nodeMap = compiledNodes.get(id);
                if (nodeMap !== undefined) {
                  nextSyncedNodes.set(id, nodeMap);
                }
              }
              syncedComponentNodes = nextSyncedNodes;
            }
          }
        } catch (err) {
          if (!disposed && sessionEpoch === capturedEpoch) {
            pendingLoadNetlistCount = Math.max(0, pendingLoadNetlistCount - 1);
          }
          throw err;
        }
      });
    }
  };

  const pollTelemetryNow = (): void => {
    if (disposed) return;

    if (simClient.mode === 'worker-sab' && typeof simClient.flushPendingPokes === 'function') {
      simClient.flushPendingPokes();
    }

    const nextTel = simClient.readTelemetry();
    const requiredLen = Math.max(64, nextTel.activeNodeCount);
    let nodesChanged = false;

    if (scratchNodeStates.length < requiredLen) {
      scratchNodeStates = new Uint8Array(requiredLen);
    }

    const prevCount = Math.min(telemetry.activeNodeCount, nodeStates.length);
    const copiedCount = simClient.readNodeStatesSnapshot(scratchNodeStates);

    if (nodeStates.length < requiredLen || copiedCount !== prevCount) {
      nodesChanged = true;
    } else {
      for (let i = 0; i < copiedCount; i++) {
        if (scratchNodeStates[i] !== nodeStates[i]) {
          nodesChanged = true;
          break;
        }
      }
    }

    if (nodesChanged) {
      if (nodeStates.length < scratchNodeStates.length) {
        nodeStates = new Uint8Array(scratchNodeStates.length);
      }
      nodeStates.set(scratchNodeStates.subarray(0, copiedCount), 0);
      if (copiedCount < nodeStates.length) {
        nodeStates.fill(0, copiedCount);
      }
    }

    // Clear any optimistic switch/byte entries only after worker/mock consumes the poke and publishes
    if (pendingSwitchTargets.size > 0 || pendingByteTargets.size > 0) {
      const ringProgress =
        typeof simClient.getInputRingProgress === 'function'
          ? simClient.getInputRingProgress()
          : null;
      const reconcilePending = <T extends PendingPokeMeta>(
        targets: Map<ComponentId, T>,
        preSyncMap: ReadonlyMap<ComponentId, unknown>,
        withOverflowCleared: (entry: T, seqAtPoke: number, writeIdxAtPoke: number) => T,
      ): void => {
        for (const [compId, entry] of [...targets.entries()]) {
          if (preSyncMap.has(compId)) {
            continue;
          }
          if (
            ringProgress !== null &&
            entry.arenaGenAtPoke !== undefined &&
            entry.writeIdxAtPoke !== undefined
          ) {
            if (ringProgress.readerArenaGeneration > entry.arenaGenAtPoke) {
              targets.delete(compId);
            } else if (ringProgress.readerArenaGeneration === entry.arenaGenAtPoke) {
              if (entry.hadPendingOverflow === true) {
                if (ringProgress.pendingPokeCount === 0) {
                  if (
                    ((ringProgress.consumerReadIdx - ringProgress.producerWriteIdx) | 0) >= 0 &&
                    nextTel.framePublishSeq !== entry.seqAtPoke
                  ) {
                    targets.delete(compId);
                  } else {
                    targets.set(
                      compId,
                      withOverflowCleared(
                        entry,
                        nextTel.framePublishSeq,
                        ringProgress.producerWriteIdx,
                      ),
                    );
                  }
                }
              } else if (
                ((ringProgress.consumerReadIdx - entry.writeIdxAtPoke) | 0) >= 0 &&
                nextTel.framePublishSeq !== entry.seqAtPoke
              ) {
                targets.delete(compId);
              }
            }
          } else if (
            simClient.mode !== 'uninitialized' &&
            nextTel.framePublishSeq !== entry.seqAtPoke
          ) {
            targets.delete(compId);
          }
        }
      };

      if (pendingSwitchTargets.size > 0) {
        reconcilePending(
          pendingSwitchTargets,
          preSyncSwitchPokes,
          (entry, seqAtPoke, writeIdxAtPoke) => ({
            level: entry.level,
            seqAtPoke,
            ...(entry.arenaGenAtPoke !== undefined ? { arenaGenAtPoke: entry.arenaGenAtPoke } : {}),
            writeIdxAtPoke,
            hadPendingOverflow: false,
          }),
        );
      }
      if (pendingByteTargets.size > 0) {
        reconcilePending(
          pendingByteTargets,
          preSyncBytePokes,
          (entry, seqAtPoke, writeIdxAtPoke) => ({
            value: entry.value,
            seqAtPoke,
            ...(entry.arenaGenAtPoke !== undefined ? { arenaGenAtPoke: entry.arenaGenAtPoke } : {}),
            writeIdxAtPoke,
            hadPendingOverflow: false,
          }),
        );
      }
    }

    const nextWorkerError =
      simClient.mode === 'uninitialized'
        ? (simClient.lastError ?? workerError)
        : simClient.lastError;
    const changed =
      nodesChanged ||
      !isSameTelemetry(telemetry, nextTel) ||
      !isSameWorkerError(workerError, nextWorkerError);

    telemetry = nextTel;
    workerError = nextWorkerError;

    if (changed) {
      notify();
    }

    for (const hook of [...frameHooks]) {
      if (disposed) break;
      hook();
    }
  };

  const scheduleNextFrame = (): void => {
    if (!pollingActive || disposed) return;
    rafHandle = rafScheduler.requestFrame(() => {
      rafHandle = null;
      if (!pollingActive || disposed) return;
      pollTelemetryNow();
      scheduleNextFrame();
    });
  };

  const startPolling = (): void => {
    if (disposed || pollingActive) return;
    pollingActive = true;
    scheduleNextFrame();
  };

  const stopPolling = (): void => {
    pollingActive = false;
    if (rafHandle !== null) {
      rafScheduler.cancelFrame(rafHandle);
      rafHandle = null;
    }
  };

  const isAbortError = (err: unknown): boolean =>
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    (err as { readonly name?: unknown }).name === 'AbortError';

  const cancelInFlightManifestFetch = (shouldNotify = false): void => {
    manifestRequestToken += 1;
    if (manifestAbortController !== null) {
      manifestAbortController.abort();
      manifestAbortController = null;
    }
    const wasLoading = samplesManifestStatus === 'loading';
    if (wasLoading) {
      samplesManifestStatus = samplesList.length > 0 ? 'ready' : 'idle';
    }
    if (shouldNotify && wasLoading && !disposed) {
      notify();
    }
  };

  const cancelInFlightSampleFetch = (shouldNotify = false): void => {
    sampleRequestToken += 1;
    if (sampleAbortController !== null) {
      sampleAbortController.abort();
      sampleAbortController = null;
    }
    const hadLoading = loadingSampleId !== null;
    loadingSampleId = null;
    if (shouldNotify && hadLoading && !disposed) {
      notify();
    }
  };

  const resetSessionForLoadedProject = (
    project: ProjectDocument,
    backend: StorageBackend,
    savedAt: string | null,
  ): void => {
    sessionEpoch += 1;
    resolvingUnsavedAction = false;
    unsavedActionResolveToken += 1;
    cancelInFlightSampleFetch(false);
    quotaError = null;
    pendingQuotaProject = null;
    pendingQuotaImportJson = null;
    pendingQuotaOrigin = null;
    pendingQuotaSourceBackend = null;
    if (activeModal === 'quota-exceeded' || activeModal === 'memory-detail') {
      activeModal = 'none';
    }
    activeMemoryComponentId = null;
    clearStatusNotice(false);
    pendingLoadNetlistCount = 0;
    releaseAllButtons();
    pendingSwitchTargets.clear();
    pendingByteTargets.clear();
    preSyncButtonPokes.clear();
    preSyncSwitchPokes.clear();
    preSyncBytePokes.clear();
    actuatedInputIds.clear();
    syncedComponentEntries = new Map();
    syncedComponentNodes = new Map();
    lastCompiledComponentSnapshot = new Map();
    commandHistory.clear();
    internedPaths.clear();
    activeProject = toPlainProjectDocument(project);
    activeBackend = backend;
    lastSavedAt = savedAt;
    revCounter = 0;
    currentStateRev = 0;
    savedStateRev = 0;
    undoRevs.length = 0;
    redoRevs.length = 0;
    selectedComponentIds = [];
    selectedWireIds = [];
    armedComponentTypeId = null;
    peekIcStack = [];
    syncPeekCache();
    lastValidNetlist = null;
    lastValidComponentNodes = new Map();
    lastValidWireNodes = new Map();
    lastValidJunctionPoints = [];
    lastValidPorts = [];
    lastValidPrimitiveCount = 0;
    nodeStates.fill(0);
    scratchNodeStates.fill(0);
    telemetry = {
      ...telemetry,
      tick: 0n,
      achievedMilliHz: 0n,
      simStatus: simClient.mode === 'uninitialized' ? SIM_STATUS_UNINITIALIZED : SIM_STATUS_PAUSED,
      activeNodeCount: 0,
    };
    syncAllocatorToProject(activeProject);
    if (simClient.mode !== 'uninitialized') {
      void enqueueWorkerTask(async () => {
        if (simClient.readTelemetry().simStatus === SIM_STATUS_RUNNING) {
          await simClient.setRunState(false);
        }
      });
    }
    compileAndUpload('coldReset');
  };

  const refreshProjectsList = async (): Promise<void> => {
    if (disposed) return;
    projectsListToken += 1;
    const token = projectsListToken;
    projectsLoading = true;
    notify();
    try {
      const list = await storageService.listProjects();
      if (!disposed && token === projectsListToken) {
        projectsList = list;
        localStorageUsageBytes = storageService.estimateLocalStorageUsageBytes();
      }
    } catch (err) {
      if (!disposed && token === projectsListToken) {
        modalError = err instanceof Error ? err.message : String(err);
      }
    } finally {
      if (!disposed && token === projectsListToken) {
        projectsLoading = false;
        notify();
      }
    }
  };

  const openQuotaExceededModal = (
    err: QuotaExceededStorageError,
    projectRecord: ProjectRecord | null,
    importJson: string | null = null,
    origin: 'save-active' | 'rename' | 'duplicate' | null = null,
    sourceBackend: StorageBackend | null = null,
  ): void => {
    if (disposed) return;
    modalSessionToken += 1;
    projectsListToken += 1;
    projectsLoading = false;
    resolvingUnsavedAction = false;
    unsavedActionResolveToken += 1;
    cancelInFlightManifestFetch(false);
    cancelInFlightSampleFetch(false);
    pendingUnsavedAction = null;
    pendingDeleteTarget = null;
    quotaError = err;
    pendingQuotaProject = projectRecord;
    pendingQuotaImportJson = importJson;
    pendingQuotaOrigin = origin;
    pendingQuotaSourceBackend = sourceBackend;
    activeMemoryComponentId = null;
    activeModal = 'quota-exceeded';
    modalError = null;
    notify();
  };

  const findNextFreeGridPosition = (desc: ComponentDescriptor): { x: GridX; y: GridY } => {
    const components = activeProject.schematic.components;
    const registry = getCustomIcRegistry();
    const w = desc.gridWidth;
    const h = desc.gridHeight;

    for (let row = 0; row < 20; row++) {
      for (let col = 0; col < 6; col++) {
        const candX = 2 + col * 6;
        const candY = 2 + row * 4;
        let overlaps = false;
        for (const existing of components) {
          const exDesc = getComponentDescriptor(existing.typeId, registry);
          const ew = exDesc?.gridWidth ?? 2;
          const eh = exDesc?.gridHeight ?? 2;
          const separated =
            candX + w <= existing.x ||
            existing.x + ew <= candX ||
            candY + h <= existing.y ||
            existing.y + eh <= candY;
          if (!separated) {
            overlaps = true;
            break;
          }
        }
        if (!overlaps) {
          return { x: asGridX(candX), y: asGridY(candY) };
        }
      }
    }
    return { x: asGridX(2), y: asGridY(2 + components.length * 3) };
  };

  const releaseAllButtons = (): void => {
    if (heldButtons.size === 0) return;
    for (const id of [...heldButtons]) {
      heldButtons.delete(id);
      if (simClient.mode !== 'uninitialized') {
        if (pendingLoadNetlistCount > 0) {
          preSyncButtonPokes.set(id, 0);
        } else {
          simClient.pokeInput(id, 'button', 0);
        }
      }
    }
    if (!disposed) {
      pollTelemetryNow();
      notify();
    }
  };

  const executeCommand = (command: SchematicCommand): void => {
    if (disposed || peekIcStack.length > 0) return;

    const nextProject = commandHistory.execute(command, activeProject);
    releaseRemovedHeldButtons(nextProject);
    activeProject = nextProject;

    undoRevs.push(currentStateRev);
    if (undoRevs.length > maxHistoryEntries) {
      undoRevs.shift();
    }
    revCounter += 1;
    currentStateRev = revCounter;
    redoRevs.length = 0;

    pruneSelectionToSchematic(activeProject.schematic);
    clearMemoryDetailIfTargetMissing();
    compileAndUpload('preserveState');
  };

  const undo = (): boolean => {
    if (disposed || peekIcStack.length > 0 || !commandHistory.canUndo) return false;
    const prevProject = commandHistory.undo(activeProject);
    if (prevProject === null) return false;

    releaseRemovedHeldButtons(prevProject);
    activeProject = prevProject;

    const prevRev = undoRevs.pop();
    if (prevRev !== undefined) {
      redoRevs.push(currentStateRev);
      currentStateRev = prevRev;
    }

    pruneSelectionToSchematic(activeProject.schematic);
    clearMemoryDetailIfTargetMissing();
    compileAndUpload('preserveState');
    return true;
  };

  const redo = (): boolean => {
    if (disposed || peekIcStack.length > 0 || !commandHistory.canRedo) return false;
    const nextProject = commandHistory.redo(activeProject);
    if (nextProject === null) return false;

    releaseRemovedHeldButtons(nextProject);
    activeProject = nextProject;

    const nextRev = redoRevs.pop();
    if (nextRev !== undefined) {
      undoRevs.push(currentStateRev);
      if (undoRevs.length > maxHistoryEntries) {
        undoRevs.shift();
      }
      currentStateRev = nextRev;
    }

    pruneSelectionToSchematic(activeProject.schematic);
    clearMemoryDetailIfTargetMissing();
    compileAndUpload('preserveState');
    return true;
  };

  const saveActiveProject = async (overrideBackend?: StorageBackend): Promise<boolean> => {
    if (disposed) return false;
    const capturedEpoch = sessionEpoch;
    const targetBackend = overrideBackend ?? activeBackend;
    const savedProjectSnapshot = activeProject;
    const savedRevSnapshot = currentStateRev;
    try {
      const saveResult = await storageService.saveProject(savedProjectSnapshot, targetBackend);
      if (disposed || sessionEpoch !== capturedEpoch) return false;
      if (!saveResult.ok) {
        openQuotaExceededModal(
          saveResult.error,
          toProjectRecord(savedProjectSnapshot, targetBackend),
          null,
          'save-active',
          targetBackend,
        );
        return false;
      }

      if (currentStateRev === savedRevSnapshot) {
        activeProject = toPlainProjectDocument(saveResult.project);
      }
      activeBackend = saveResult.backend;
      lastSavedAt = saveResult.project.updatedAt;
      savedStateRev = savedRevSnapshot;
      localStorageUsageBytes = storageService.estimateLocalStorageUsageBytes();
      if (activeModal === 'project-manager') {
        await refreshProjectsList();
        if (disposed || sessionEpoch !== capturedEpoch) return false;
      } else {
        notify();
      }
      return true;
    } catch (err) {
      if (disposed || sessionEpoch !== capturedEpoch) return false;
      if (err instanceof QuotaExceededStorageError) {
        openQuotaExceededModal(
          err,
          toProjectRecord(savedProjectSnapshot, targetBackend),
          null,
          'save-active',
          targetBackend,
        );
        return false;
      }
      modalError = err instanceof Error ? err.message : String(err);
      notify();
      return false;
    }
  };

  const createNewBlankProjectNow = (): void => {
    const fresh = createEmptyProject(generateId(), 'Untitled Circuit', now());
    resetSessionForLoadedProject(fresh, preferences.defaultBackend, null);
  };

  const openProjectNow = async (id: string, backend: StorageBackend): Promise<void> => {
    if (disposed) return;
    const capturedEpoch = sessionEpoch;
    try {
      const loaded = await storageService.loadProject(id, backend);
      if (disposed || sessionEpoch !== capturedEpoch) return;
      if (loaded === null) {
        modalError = `Project "${id}" could not be found in ${backend}.`;
        notify();
        return;
      }
      resetSessionForLoadedProject(loaded, loaded.backend ?? backend, loaded.updatedAt);
      activeModal = 'none';
      modalError = null;
      notify();
    } catch (err) {
      if (disposed || sessionEpoch !== capturedEpoch) return;
      modalError = err instanceof Error ? err.message : String(err);
      notify();
    }
  };

  const importBundleNow = async (
    jsonText: string,
    targetBackend?: StorageBackend,
  ): Promise<void> => {
    if (disposed) return;
    const capturedEpoch = sessionEpoch;
    const backend = targetBackend ?? preferences.defaultBackend;
    try {
      const imported = await storageService.importBundleToBackend(jsonText, backend);
      if (disposed || sessionEpoch !== capturedEpoch) return;
      resetSessionForLoadedProject(imported, imported.backend ?? backend, imported.updatedAt);
      localStorageUsageBytes = storageService.estimateLocalStorageUsageBytes();
      activeModal = 'none';
      modalError = null;
      notify();
    } catch (err) {
      if (disposed || sessionEpoch !== capturedEpoch) return;
      if (err instanceof QuotaExceededStorageError) {
        openQuotaExceededModal(err, null, jsonText, null, backend);
        return;
      }
      modalError = err instanceof Error ? err.message : String(err);
      notify();
    }
  };

  const loadSamplesManifest = async (opts?: { readonly force?: boolean }): Promise<void> => {
    if (disposed) return;
    if (
      !opts?.force &&
      (samplesManifestStatus === 'ready' || samplesManifestStatus === 'loading')
    ) {
      return;
    }
    cancelInFlightManifestFetch(false);
    manifestRequestToken += 1;
    const token = manifestRequestToken;
    const controller = new AbortController();
    manifestAbortController = controller;
    samplesManifestStatus = 'loading';
    samplesError = null;
    notify();

    try {
      const manifest = await sampleCatalogService.fetchManifest({ signal: controller.signal });
      if (disposed || token !== manifestRequestToken || controller.signal.aborted) {
        return;
      }
      if (manifestAbortController === controller) {
        manifestAbortController = null;
      }
      samplesList = manifest.samples;
      samplesManifestStatus = 'ready';
      samplesError = null;
      notify();
    } catch (err) {
      if (manifestAbortController === controller) {
        manifestAbortController = null;
      }
      if (disposed || token !== manifestRequestToken) {
        return;
      }
      if (controller.signal.aborted || isAbortError(err)) {
        samplesManifestStatus = samplesList.length > 0 ? 'ready' : 'idle';
        notify();
        return;
      }
      samplesManifestStatus = 'error';
      samplesError = err instanceof Error ? err.message : String(err);
      notify();
    }
  };

  const loadSampleNow = async (sample: SampleCatalogEntry): Promise<void> => {
    if (disposed) return;
    cancelInFlightSampleFetch(false);
    sampleRequestToken += 1;
    const token = sampleRequestToken;
    const controller = new AbortController();
    sampleAbortController = controller;
    const capturedEpoch = sessionEpoch;
    const capturedModalToken = modalSessionToken;
    const capturedModal = activeModal;
    loadingSampleId = sample.id;
    modalError = null;
    notify();

    try {
      const jsonText = await sampleCatalogService.fetchSampleBundleText(sample, {
        signal: controller.signal,
      });
      if (
        disposed ||
        token !== sampleRequestToken ||
        sessionEpoch !== capturedEpoch ||
        modalSessionToken !== capturedModalToken ||
        activeModal !== capturedModal ||
        controller.signal.aborted
      ) {
        return;
      }
      const imported = storageService.importBundle(jsonText, { preserveId: false });
      if (sampleAbortController === controller) {
        sampleAbortController = null;
      }
      loadingSampleId = null;
      resetSessionForLoadedProject(imported, preferences.defaultBackend, null);
      activeModal = 'none';
      modalError = null;
      pendingUnsavedAction = null;
      pendingDeleteTarget = null;
      notify();
      logic.fitToView();
    } catch (err) {
      if (sampleAbortController === controller) {
        sampleAbortController = null;
      }
      if (
        disposed ||
        token !== sampleRequestToken ||
        sessionEpoch !== capturedEpoch ||
        modalSessionToken !== capturedModalToken ||
        activeModal !== capturedModal
      ) {
        return;
      }
      loadingSampleId = null;
      if (controller.signal.aborted || isAbortError(err)) {
        notify();
        return;
      }
      modalError = err instanceof Error ? err.message : String(err);
      notify();
    }
  };

  const computePackageValidation = (): PackageValidationUiState => {
    const trimmedName = packageIcName.trim();
    const derivedTypeId = normalizeCustomIcTypeId(trimmedName);
    const registry = getCustomIcRegistry();
    const isOverwrite = trimmedName.length > 0 && registry.has(derivedTypeId);
    const base = validateCustomIcForPackaging(activeProject.schematic, derivedTypeId, registry);
    const nameError = trimmedName.length === 0 ? 'IC Display Name is required.' : null;
    return {
      ...base,
      ok: base.ok && nameError === null,
      trimmedName,
      derivedTypeId,
      isOverwrite,
      nameError,
    };
  };

  const isPeekComponentId = (componentId: ComponentId): boolean =>
    cachedPeekIc?.schematic.components.some((c) => c.id === componentId) === true;

  const getComponentPinNodes = (
    componentId: ComponentId,
  ): Readonly<Record<string, NodeId>> | undefined =>
    isPeekComponentId(componentId) ? undefined : lastValidComponentNodes.get(componentId);

  const getNodeLogicLevel = (nodeId: NodeId): LogicLevel => {
    if (nodeId < telemetry.activeNodeCount && nodeId < nodeStates.length) {
      return ((nodeStates[nodeId] ?? 0) & 1) === 1 ? 1 : 0;
    }
    return simClient.readNodeState(nodeId);
  };

  const getComponentPinStates = (
    componentId: ComponentId,
  ): Readonly<Record<string, LogicLevel>> => {
    if (isPeekComponentId(componentId)) {
      return {};
    }
    const nodes = getComponentPinNodes(componentId);
    if (nodes === undefined) {
      return {};
    }
    const result: Record<string, LogicLevel> = {};
    if (pendingLoadNetlistCount > 0 && simClient.mode !== 'uninitialized') {
      const comp = activeProject.schematic.components.find((c) => c.id === componentId);
      const syncedEntry = syncedComponentEntries.get(componentId);
      const syncedNodes = syncedComponentNodes.get(componentId);
      for (const pinName of Object.keys(nodes)) {
        const syncedNodeId = syncedNodes?.[pinName];
        result[pinName] =
          syncedEntry !== undefined &&
          comp !== undefined &&
          syncedEntry.typeId === comp.typeId &&
          syncedNodeId !== undefined
            ? getNodeLogicLevel(syncedNodeId)
            : 0;
      }
      if (comp !== undefined) {
        if (comp.typeId === 'io_button' && 'out' in result) {
          result.out = heldButtons.has(componentId) ? 1 : 0;
        } else if (
          comp.typeId === 'io_switch' &&
          'out' in result &&
          (syncedEntry === undefined ||
            syncedEntry.typeId !== 'io_switch' ||
            (!actuatedInputIds.has(componentId) &&
              telemetry.tick === 0n &&
              (comp.params.defaultState ?? 0) !== syncedEntry.defaultState))
        ) {
          result.out = comp.params.defaultState ?? 0;
        } else if (comp.typeId === 'io_input_8') {
          const defaultVal = (comp.params.value ?? 0) & 0xff;
          if (
            syncedEntry === undefined ||
            syncedEntry.typeId !== 'io_input_8' ||
            defaultVal !== syncedEntry.defaultValue ||
            (!actuatedInputIds.has(componentId) && telemetry.tick === 0n)
          ) {
            for (let i = 0; i < 8; i++) {
              const pinName = `out${i}`;
              if (pinName in result) {
                result[pinName] = ((defaultVal >>> i) & 1) === 1 ? 1 : 0;
              }
            }
          }
        }
      }
    } else {
      for (const [pinName, nodeId] of Object.entries(nodes)) {
        result[pinName] = getNodeLogicLevel(nodeId);
      }
    }
    const preSyncSwitch = preSyncSwitchPokes.get(componentId);
    const pendingSwitch = pendingSwitchTargets.get(componentId);
    if (pendingSwitch !== undefined && 'out' in result) {
      result.out = pendingSwitch.level;
    } else if (preSyncSwitch !== undefined && 'out' in result) {
      result.out = preSyncSwitch;
    }
    const preSyncByte = preSyncBytePokes.get(componentId);
    const pendingByte = pendingByteTargets.get(componentId);
    if (pendingByte !== undefined) {
      for (let i = 0; i < 8; i++) {
        const pinName = `out${i}`;
        if (pinName in result) {
          result[pinName] = ((pendingByte.value >>> i) & 1) === 1 ? 1 : 0;
        }
      }
    } else if (preSyncByte !== undefined) {
      for (let i = 0; i < 8; i++) {
        const pinName = `out${i}`;
        if (pinName in result) {
          result[pinName] = ((preSyncByte >>> i) & 1) === 1 ? 1 : 0;
        }
      }
    }
    return result;
  };

  const closeModal = (): void => {
    if (disposed || activeModal === 'none') return;
    modalSessionToken += 1;
    projectsListToken += 1;
    projectsLoading = false;
    resolvingUnsavedAction = false;
    unsavedActionResolveToken += 1;
    cancelInFlightManifestFetch(false);
    cancelInFlightSampleFetch(false);
    activeModal = 'none';
    activeMemoryComponentId = null;
    modalError = null;
    pendingUnsavedAction = null;
    pendingDeleteTarget = null;
    quotaError = null;
    pendingQuotaProject = null;
    pendingQuotaImportJson = null;
    pendingQuotaOrigin = null;
    pendingQuotaSourceBackend = null;
    notify();
  };

  const logic: WorkspaceLogic = {
    async init(): Promise<void> {
      if (disposed || initialized) return;
      initialized = true;
      try {
        await simClient.init();
      } catch (err) {
        if (disposed) return;
        workerError = simClient.lastError ?? {
          code: err instanceof SimulationBridgeError ? err.code : 'WORKER_FAULTED',
          message: err instanceof Error ? err.message : String(err),
        };
      }

      if (disposed) return;

      if (simClient.mode !== 'uninitialized' && targetHz !== 1) {
        void enqueueWorkerTask(async () => {
          await simClient.setTargetHz(targetHz);
        });
      }

      compileAndUpload('coldReset');
      pollTelemetryNow();
      await workerQueue;

      if (!disposed && autoStartPolling) {
        startPolling();
      }
    },

    dispose(): void {
      if (disposed) return;
      sessionEpoch += 1;
      modalSessionToken += 1;
      projectsListToken += 1;
      projectsLoading = false;
      resolvingUnsavedAction = false;
      unsavedActionResolveToken += 1;
      cancelInFlightManifestFetch(false);
      cancelInFlightSampleFetch(false);
      clearStatusNotice(false);
      stopPolling();
      for (const id of [...heldButtons]) {
        heldButtons.delete(id);
        if (simClient.mode !== 'uninitialized') {
          simClient.pokeInput(id, 'button', 0);
        }
      }
      disposed = true;
      simClient.dispose();
      storageService.close();
      listeners.clear();
      frameHooks.clear();
      fitHandler = null;
    },

    subscribe(listener: () => void): () => void {
      if (disposed) {
        return () => {};
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    waitForWorkerSync(): Promise<void> {
      return workerQueue;
    },

    startPolling,
    stopPolling,
    pollTelemetryNow,

    // Read-only state getters
    get activeProject() {
      return activeProject;
    },
    get activeBackend() {
      return activeBackend;
    },
    get lastSavedAt() {
      return lastSavedAt;
    },
    get isDirty() {
      return currentStateRev !== savedStateRev;
    },
    get canUndo() {
      return commandHistory.canUndo;
    },
    get canRedo() {
      return commandHistory.canRedo;
    },
    get preferences() {
      return preferences;
    },
    get toolMode() {
      return toolMode;
    },
    get effectiveToolMode() {
      return prePanToolMode !== null ? 'pan' : toolMode;
    },
    get isSpacePanning() {
      return prePanToolMode !== null;
    },
    get ghostRotation() {
      return ghostRotation;
    },
    get armedComponentTypeId() {
      return armedComponentTypeId;
    },
    get paletteSearchQuery() {
      return paletteSearchQuery;
    },
    get selectedComponentIds() {
      return selectedComponentIds;
    },
    get selectedWireIds() {
      return selectedWireIds;
    },
    get cursorGridPos() {
      return cursorGridPos;
    },
    get netlistGeneration() {
      return netlistGeneration;
    },
    get compileDiagnostics() {
      return compileDiagnostics;
    },
    get lastValidNetlist() {
      return lastValidNetlist;
    },
    get lastValidComponentNodes() {
      return lastValidComponentNodes;
    },
    get lastValidWireNodes() {
      return lastValidWireNodes;
    },
    get lastValidJunctionPoints() {
      return lastValidJunctionPoints;
    },
    get lastValidPorts() {
      return lastValidPorts;
    },
    get lastValidPrimitiveCount() {
      return lastValidPrimitiveCount;
    },
    get peekIcStack() {
      return peekIcStack;
    },
    get activePeekIc() {
      return cachedPeekIc;
    },
    get activePeekJunctionPoints() {
      return cachedPeekJunctions;
    },
    get telemetry() {
      return telemetry;
    },
    get nodeStates() {
      return nodeStates;
    },
    get targetHz() {
      return targetHz;
    },
    get heldButtons() {
      return heldButtons;
    },
    get workerError() {
      return workerError;
    },
    get activeModal() {
      return activeModal;
    },
    get activeMemoryComponentId() {
      return activeMemoryComponentId;
    },
    get projectManagerTab() {
      return projectManagerTab;
    },
    get projectsList() {
      return projectsList;
    },
    get projectsLoading() {
      return projectsLoading;
    },
    get samplesManifestStatus() {
      return samplesManifestStatus;
    },
    get samplesList() {
      return samplesList;
    },
    get samplesError() {
      return samplesError;
    },
    get loadingSampleId() {
      return loadingSampleId;
    },
    get modalError() {
      return modalError;
    },
    get localStorageUsageBytes() {
      return localStorageUsageBytes;
    },
    get localStorageQuotaBytes() {
      return localStorageQuotaBytes;
    },
    get pendingUnsavedAction() {
      return pendingUnsavedAction;
    },
    get isResolvingUnsavedAction() {
      return resolvingUnsavedAction;
    },
    get pendingDeleteTarget() {
      return pendingDeleteTarget;
    },
    get packageIcName() {
      return packageIcName;
    },
    get packageValidation() {
      return computePackageValidation();
    },
    get quotaError() {
      return quotaError;
    },
    get pendingQuotaProject() {
      return pendingQuotaProject;
    },

    // Derived getters
    get customIcRegistry() {
      return getCustomIcRegistry();
    },
    get filteredCatalog() {
      return searchCatalog(paletteSearchQuery, getCustomIcRegistry());
    },
    get selectedComponents() {
      if (selectedComponentIds.length === 0) return [];
      const selectedSet = new Set(selectedComponentIds);
      return activeProject.schematic.components.filter((c) => selectedSet.has(c.id));
    },
    get inspectorMode(): InspectorMode {
      const total = selectedComponentIds.length + selectedWireIds.length;
      if (total === 0) return 'empty';
      if (total === 1 && selectedComponentIds.length === 1) return 'single';
      return 'multi';
    },
    get isRunning() {
      return telemetry.simStatus === SIM_STATUS_RUNNING;
    },
    get simStatus() {
      return telemetry.simStatus;
    },
    get clientMode() {
      return simClient.mode;
    },
    get simBackend() {
      return simClient.backend;
    },
    get statusNotice() {
      return statusNotice;
    },
    get isolationError() {
      return simClient.isolationError;
    },
    get isSabIsolated() {
      return simClient.mode === 'worker-sab';
    },
    get hasCompileErrors() {
      return compileDiagnostics.length > 0;
    },
    get extractedPorts() {
      return extractSortedPorts(activeProject.schematic);
    },
    get sessionEpoch() {
      return sessionEpoch;
    },

    getComponentPinNodes,
    getNodeLogicLevel,
    getComponentPinStates,
    getLedVisualState(comp: PlacedComponent): LedVisualState {
      const color: LedColor = comp.params.color ?? 'red';
      const pinStates = getComponentPinStates(comp.id);
      const level: LogicLevel = pinStates.in === 1 ? 1 : 0;
      const tokens = LED_COLOR_TOKENS[color];
      return {
        level,
        color,
        hex: level === 1 ? tokens.lit : tokens.unlit,
      };
    },
    getPendingSwitchLevel(componentId: ComponentId): LogicLevel | undefined {
      return pendingSwitchTargets.get(componentId)?.level;
    },
    getPendingByteInput(componentId: ComponentId): number | undefined {
      return pendingByteTargets.get(componentId)?.value;
    },
    isButtonHeld(componentId: ComponentId): boolean {
      return heldButtons.has(componentId);
    },
    readVramRegion(componentId: ComponentId, out?: Uint8Array): VramRegionReadResult | null {
      if (disposed || cachedPeekIc !== null || simClient.mode === 'uninitialized') {
        return null;
      }
      return simClient.readVramRegion(componentId, out);
    },
    readMemory(
      componentId: ComponentId,
      offset = 0,
      length = MEMORY_64K_BYTE_LENGTH,
    ): Promise<MemoryReadResult> {
      return enqueueWorkerRpc(() => simClient.readMemory(componentId, offset, length));
    },
    writeMemory(componentId: ComponentId, offset: number, data: Uint8Array): Promise<void> {
      return enqueueWorkerRpc(() => simClient.writeMemory(componentId, offset, data));
    },
    registerFrameHook(callback: () => void): () => void {
      if (disposed) {
        return () => {};
      }
      frameHooks.add(callback);
      return () => {
        frameHooks.delete(callback);
      };
    },
    registerFitHandler(handler: () => void): () => void {
      if (disposed) {
        return () => {};
      }
      fitHandler = handler;
      return () => {
        if (fitHandler === handler) {
          fitHandler = null;
        }
      };
    },
    fitToView(): void {
      if (disposed) return;
      if (fitHandler !== null) {
        fitHandler();
        return;
      }
      logic.resetZoom();
    },

    executeCommand,
    undo,
    redo,

    placeComponent(typeId, position, placeOptions) {
      if (disposed || peekIcStack.length > 0) {
        return null;
      }
      const registry = getCustomIcRegistry();
      const desc = getComponentDescriptor(typeId, registry);
      if (desc === undefined) {
        return null;
      }

      const slot =
        position !== undefined
          ? {
              x: asGridX(Math.round(position.x)),
              y: asGridY(Math.round(position.y)),
            }
          : findNextFreeGridPosition(desc);

      const mergedParams: ComponentParams = {
        ...getDefaultParams(typeId),
        ...placeOptions?.params,
      };

      const cmd = createPlaceComponentCommand(allocator, {
        typeId,
        x: slot.x,
        y: slot.y,
        rotation: placeOptions?.rotation ?? ghostRotation,
        ...(placeOptions?.label !== undefined ? { label: placeOptions.label } : {}),
        params: mergedParams,
      });

      executeCommand(cmd);
      const placed = activeProject.schematic.components.at(-1) ?? null;
      if (placed !== null && placeOptions?.selectPlaced !== false) {
        selectedComponentIds = [placed.id];
        selectedWireIds = [];
        notify();
      }
      return placed;
    },

    moveComponents(ids, dx, dy) {
      if (disposed || peekIcStack.length > 0 || ids.length === 0 || (dx === 0 && dy === 0)) return;
      executeCommand(new MoveComponentsCommand(ids, dx, dy));
    },

    moveComponentsWithRubberBand(ids, dx, dy) {
      if (disposed || peekIcStack.length > 0 || ids.length === 0) return;
      const gx = Math.round(dx);
      const gy = Math.round(dy);
      if (gx === 0 && gy === 0) return;
      if (Number.isSafeInteger(gx) && Number.isSafeInteger(gy)) {
        const idSet = new Set(ids);
        if (!activeProject.schematic.components.some((c) => idSet.has(c.id))) {
          return;
        }
      }
      executeCommand(
        createMoveWithRubberBandCommand(
          activeProject.schematic,
          ids,
          gx,
          gy,
          getCustomIcRegistry(),
          () => asWireId(generateId()),
        ),
      );
    },

    rotateComponents(ids, deltaDeg = 90) {
      if (disposed || peekIcStack.length > 0 || ids.length === 0) return;
      if (!hasRotatableSelection(ids)) return;
      executeCommand(new RotateComponentsCommand(ids, deltaDeg));
    },

    rotateSelectedOrGhost(deltaDeg = 90) {
      if (disposed || peekIcStack.length > 0) return;
      if (selectedComponentIds.length > 0) {
        if (!hasRotatableSelection(selectedComponentIds)) return;
        executeCommand(new RotateComponentsCommand(selectedComponentIds, deltaDeg));
      } else {
        if (armedComponentTypeId !== null && isAnnotationTypeId(armedComponentTypeId)) {
          return;
        }
        ghostRotation = rotateRotationDeg(ghostRotation, deltaDeg);
        notify();
      }
    },

    duplicateSelected() {
      if (disposed || peekIcStack.length > 0) return [];
      if (selectedComponentIds.length === 0 && selectedWireIds.length === 0) return [];
      const prevIds = new Set(activeProject.schematic.components.map((c) => c.id));
      const wireIds = collectInternalWireIds(
        activeProject.schematic,
        selectedComponentIds,
        selectedWireIds,
        getCustomIcRegistry(),
      );
      const cmd: DuplicateComponentsCommand = createDuplicateComponentsCommand(
        activeProject.schematic,
        selectedComponentIds,
        allocator,
        () => asWireId(generateId()),
        { offsetX: 2, offsetY: 2, wireIds },
      );
      executeCommand(cmd);
      const duplicated = activeProject.schematic.components.filter((c) => !prevIds.has(c.id));
      if (cmd.duplicatedComponents.length > 0 || cmd.duplicatedWires.length > 0) {
        selectedComponentIds = cmd.duplicatedComponents.map((c) => c.id);
        selectedWireIds = cmd.duplicatedWires.map((w) => w.id);
        notify();
      }
      return duplicated;
    },

    deleteSelected() {
      if (
        disposed ||
        peekIcStack.length > 0 ||
        (selectedComponentIds.length === 0 && selectedWireIds.length === 0)
      ) {
        return;
      }
      executeCommand(new DeleteComponentsCommand(selectedComponentIds, selectedWireIds));
    },

    deleteComponents(ids) {
      if (disposed || peekIcStack.length > 0 || ids.length === 0) return;
      executeCommand(new DeleteComponentsCommand(ids));
    },

    updateComponentProps(componentId, patch) {
      if (disposed || peekIcStack.length > 0) return;
      const existing = activeProject.schematic.components.find((c) => c.id === componentId);
      if (existing === undefined) return;
      let cleanX: GridX | undefined;
      if (patch.x !== undefined) {
        if (typeof patch.x !== 'number' || !Number.isSafeInteger(patch.x)) {
          return;
        }
        cleanX = asGridX(patch.x === 0 ? 0 : patch.x);
      }
      let cleanY: GridY | undefined;
      if (patch.y !== undefined) {
        if (typeof patch.y !== 'number' || !Number.isSafeInteger(patch.y)) {
          return;
        }
        cleanY = asGridY(patch.y === 0 ? 0 : patch.y);
      }
      if (
        patch.rotation !== undefined &&
        patch.rotation !== 0 &&
        patch.rotation !== 90 &&
        patch.rotation !== 180 &&
        patch.rotation !== 270
      ) {
        return;
      }
      if (patch.label !== undefined && typeof patch.label !== 'string') {
        return;
      }
      let cleanParams: ComponentParams | undefined;
      if (patch.params !== undefined) {
        if (
          typeof patch.params !== 'object' ||
          patch.params === null ||
          Array.isArray(patch.params)
        ) {
          return;
        }
        const rawParams = patch.params;
        const validatedParams: {
          defaultState?: LogicLevel;
          halfPeriodTicks?: number;
          color?: LedColor;
          value?: number;
          radix?: DisplayRadix;
          signed?: boolean;
          activeLow?: boolean;
          readOnly?: boolean;
          initialChunks?: readonly MemoryChunkDto[];
          width?: number;
          height?: number;
          lineStyle?: AnnotationLineStyle;
          fontSize?: AnnotationFontSize;
        } = {};
        if (rawParams.defaultState !== undefined) {
          if (!isLogicLevel(rawParams.defaultState)) {
            return;
          }
          validatedParams.defaultState = rawParams.defaultState === 0 ? 0 : 1;
        }
        if (rawParams.halfPeriodTicks !== undefined) {
          const ticks = rawParams.halfPeriodTicks;
          if (typeof ticks !== 'number' || !Number.isSafeInteger(ticks) || ticks < 1) {
            return;
          }
          validatedParams.halfPeriodTicks = ticks;
        }
        if (rawParams.color !== undefined) {
          if (typeof rawParams.color !== 'string' || !VALID_LED_COLORS.has(rawParams.color)) {
            return;
          }
          validatedParams.color = rawParams.color;
        }
        if (rawParams.value !== undefined) {
          const val = rawParams.value;
          if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 0 || val > 255) {
            return;
          }
          validatedParams.value = val === 0 ? 0 : val;
        }
        if (rawParams.radix !== undefined) {
          if (typeof rawParams.radix !== 'string' || !VALID_DISPLAY_RADICES.has(rawParams.radix)) {
            return;
          }
          validatedParams.radix = rawParams.radix;
        }
        if (rawParams.signed !== undefined) {
          if (typeof rawParams.signed !== 'boolean') {
            return;
          }
          validatedParams.signed = rawParams.signed;
        }
        if (rawParams.activeLow !== undefined) {
          if (typeof rawParams.activeLow !== 'boolean') {
            return;
          }
          validatedParams.activeLow = rawParams.activeLow;
        }
        if (rawParams.readOnly !== undefined) {
          if (typeof rawParams.readOnly !== 'boolean') {
            return;
          }
          validatedParams.readOnly = rawParams.readOnly;
        }
        if (rawParams.initialChunks !== undefined) {
          let checkedChunks: readonly ValidatedMemoryChunk[];
          try {
            checkedChunks = validateMemoryChunks(rawParams.initialChunks, {
              requireOrdered: true,
            });
          } catch {
            return;
          }
          validatedParams.initialChunks = checkedChunks.map((chunk) => ({
            offset: chunk.offset,
            dataB64: chunk.dataB64,
          }));
        }
        if (rawParams.width !== undefined) {
          const w = rawParams.width;
          if (typeof w !== 'number' || !Number.isSafeInteger(w) || w < 2 || w > 100) {
            return;
          }
          validatedParams.width = w;
        }
        if (rawParams.height !== undefined) {
          const h = rawParams.height;
          if (typeof h !== 'number' || !Number.isSafeInteger(h) || h < 2 || h > 100) {
            return;
          }
          validatedParams.height = h;
        }
        if (rawParams.lineStyle !== undefined) {
          if (
            typeof rawParams.lineStyle !== 'string' ||
            !VALID_ANNOTATION_LINE_STYLES.has(rawParams.lineStyle)
          ) {
            return;
          }
          validatedParams.lineStyle = rawParams.lineStyle;
        }
        if (rawParams.fontSize !== undefined) {
          if (
            typeof rawParams.fontSize !== 'string' ||
            !VALID_ANNOTATION_FONT_SIZES.has(rawParams.fontSize)
          ) {
            return;
          }
          validatedParams.fontSize = rawParams.fontSize;
        }
        cleanParams = validatedParams;
      }
      const isAnnotation = isAnnotationTypeId(existing.typeId);
      const nextRotation = isAnnotation ? undefined : patch.rotation;
      const effectiveRotation = isAnnotation ? 0 : (nextRotation ?? existing.rotation);
      const xChanged = cleanX !== undefined && cleanX !== existing.x;
      const yChanged = cleanY !== undefined && cleanY !== existing.y;
      const labelChanged = patch.label !== undefined && patch.label !== existing.label;
      const rotChanged = effectiveRotation !== existing.rotation;
      const paramsChanged =
        cleanParams !== undefined &&
        Object.entries(cleanParams).some(([key, value]) => {
          if (key === 'initialChunks') {
            return !isSameMemoryChunks(
              existing.params.initialChunks,
              value as readonly MemoryChunkDto[] | undefined,
            );
          }
          return (existing.params as Record<string, unknown>)[key] !== value;
        });
      if (!xChanged && !yChanged && !labelChanged && !rotChanged && !paramsChanged) {
        return;
      }
      const nextPatch: ComponentPropsPatch = {
        ...(cleanX !== undefined ? { x: cleanX } : {}),
        ...(cleanY !== undefined ? { y: cleanY } : {}),
        ...(patch.label !== undefined ? { label: patch.label } : {}),
        ...(nextRotation !== undefined ? { rotation: nextRotation } : {}),
        ...(cleanParams !== undefined ? { params: cleanParams } : {}),
      };
      if (nextPatch.params?.value !== undefined) {
        pendingByteTargets.delete(componentId);
        preSyncBytePokes.delete(componentId);
      }
      executeCommand(new UpdateComponentPropsCommand(componentId, nextPatch));
    },

    addWires(wires) {
      if (disposed || peekIcStack.length > 0 || wires.length === 0) return;
      executeCommand(new AddWiresCommand(wires));
    },

    commitWireRoute(points) {
      if (disposed || peekIcStack.length > 0) return;
      const segs = pointsToWireSegments(points, () => asWireId(generateId()));
      if (segs.length === 0) return;
      const registry = getCustomIcRegistry();
      const pinPoints: readonly GridPoint[] = activeProject.schematic.components.flatMap((comp) =>
        getComponentPinWorldPositions(comp, registry).map((pin) => ({
          x: pin.x,
          y: pin.y,
        })),
      );
      const plan = planWireSplitCommit(
        activeProject.schematic.wires,
        segs,
        () => asWireId(generateId()),
        { pinPoints },
      );
      if (!plan.changed) return;
      executeCommand(new CommitWireRouteCommand(plan.nextWires));
    },

    renameProject(title) {
      if (disposed || peekIcStack.length > 0) return;
      const trimmed = title.trim();
      if (trimmed.length === 0 || trimmed === activeProject.title) return;
      executeCommand(new RenameProjectCommand(trimmed));
    },

    selectComponent(id, additive = false) {
      if (disposed || peekIcStack.length > 0) return;
      if (additive) {
        if (selectedComponentIds.includes(id)) {
          selectedComponentIds = selectedComponentIds.filter((x) => x !== id);
        } else {
          selectedComponentIds = [...selectedComponentIds, id];
        }
      } else {
        selectedComponentIds = [id];
        selectedWireIds = [];
      }
      notify();
    },

    selectWire(wireId, additive = false) {
      if (disposed || peekIcStack.length > 0) return;
      const exists = activeProject.schematic.wires.some((w) => w.id === wireId);
      if (!exists) return;
      if (additive) {
        if (selectedWireIds.includes(wireId)) {
          selectedWireIds = selectedWireIds.filter((id) => id !== wireId);
        } else {
          selectedWireIds = [...selectedWireIds, wireId];
        }
      } else {
        selectedComponentIds = [];
        selectedWireIds = [wireId];
      }
      notify();
    },

    selectComponents(ids, wireIds = []) {
      if (disposed || peekIcStack.length > 0) return;
      const validCompIds = new Set(activeProject.schematic.components.map((c) => c.id));
      const validWireIds = new Set(activeProject.schematic.wires.map((w) => w.id));
      selectedComponentIds = ids.filter((id) => validCompIds.has(id));
      selectedWireIds = wireIds.filter((id) => validWireIds.has(id));
      notify();
    },

    clearSelection() {
      if (selectedComponentIds.length === 0 && selectedWireIds.length === 0) return;
      selectedComponentIds = [];
      selectedWireIds = [];
      notify();
    },

    enterIcPeek(typeId) {
      if (disposed || !isCustomComponentTypeId(typeId)) return;
      if (!getCustomIcRegistry().has(typeId)) return;
      if (peekIcStack.at(-1) === typeId) return;
      if (activeModal === 'memory-detail') {
        activeModal = 'none';
        activeMemoryComponentId = null;
      }
      peekIcStack = [...peekIcStack, typeId];
      selectedComponentIds = [];
      selectedWireIds = [];
      armedComponentTypeId = null;
      prePanToolMode = null;
      if (toolMode === 'wire') {
        toolMode = 'select';
      }
      syncPeekCache();
      releaseAllButtons();
      notify();
    },

    exitIcPeek() {
      if (disposed || peekIcStack.length === 0) return;
      if (activeModal === 'memory-detail') {
        activeModal = 'none';
        activeMemoryComponentId = null;
      }
      peekIcStack = peekIcStack.slice(0, -1);
      syncPeekCache();
      notify();
    },

    exitAllIcPeek() {
      if (disposed || peekIcStack.length === 0) return;
      if (activeModal === 'memory-detail') {
        activeModal = 'none';
        activeMemoryComponentId = null;
      }
      peekIcStack = [];
      syncPeekCache();
      notify();
    },

    setToolMode(mode) {
      if (peekIcStack.length > 0 && mode === 'wire') return;
      toolMode = mode;
      if (mode !== 'select') {
        armedComponentTypeId = null;
      }
      notify();
    },

    setGhostRotation(rotation) {
      ghostRotation = rotation;
      notify();
    },

    armPlacement(typeId) {
      if (peekIcStack.length > 0 && typeId !== null) return;
      armedComponentTypeId = typeId;
      if (typeId !== null) {
        toolMode = 'select';
      }
      notify();
    },

    toggleArmPlacement(typeId) {
      if (peekIcStack.length > 0) return;
      armedComponentTypeId = armedComponentTypeId === typeId ? null : typeId;
      if (armedComponentTypeId !== null) {
        toolMode = 'select';
      }
      notify();
    },

    setPaletteSearchQuery(query) {
      if (paletteSearchQuery === query) return;
      paletteSearchQuery = query;
      notify();
    },

    setCursorGridPos(x, y) {
      const gx = asGridX(Math.round(x));
      const gy = asGridY(Math.round(y));
      if (cursorGridPos !== null && cursorGridPos.x === gx && cursorGridPos.y === gy) {
        return;
      }
      cursorGridPos = { x: gx, y: gy };
      notify();
    },

    clearCursorGridPos() {
      if (cursorGridPos === null) return;
      cursorGridPos = null;
      notify();
    },

    updatePreferences(patch) {
      const next: UIPreferences = {
        ...preferences,
        ...patch,
        zoomPercent:
          patch.zoomPercent !== undefined
            ? normalizeZoomPercent(patch.zoomPercent)
            : preferences.zoomPercent,
      };
      preferences = next;
      storageService.savePreferences(next);
      notify();
    },

    togglePaletteCollapsed() {
      logic.updatePreferences({
        paletteCollapsed: !preferences.paletteCollapsed,
      });
    },

    toggleGridVisible() {
      logic.updatePreferences({ gridVisible: !preferences.gridVisible });
    },

    toggleSnapToGrid() {
      logic.updatePreferences({ snapToGrid: !preferences.snapToGrid });
    },

    setZoomPercent(zoomPercent) {
      logic.updatePreferences({
        zoomPercent: normalizeZoomPercent(zoomPercent),
      });
    },

    zoomIn() {
      logic.updatePreferences({
        zoomPercent: normalizeZoomPercent(preferences.zoomPercent + 25),
      });
    },

    zoomOut() {
      logic.updatePreferences({
        zoomPercent: normalizeZoomPercent(preferences.zoomPercent - 25),
      });
    },

    resetZoom() {
      logic.updatePreferences({ zoomPercent: DEFAULT_ZOOM_PERCENT });
    },

    async setRunState(running) {
      if (disposed || simClient.mode === 'uninitialized') return;
      if (running) {
        clearStatusNotice();
      }
      await enqueueWorkerTask(async () => {
        await simClient.setRunState(running);
      });
    },

    async toggleRunPause() {
      if (disposed || simClient.mode === 'uninitialized') return;
      const shouldRun = telemetry.simStatus !== SIM_STATUS_RUNNING;
      if (shouldRun) {
        clearStatusNotice();
      }
      await enqueueWorkerTask(async () => {
        await simClient.setRunState(shouldRun);
      });
    },

    async stepTick() {
      if (disposed || simClient.mode === 'uninitialized') return;
      clearStatusNotice();
      await enqueueWorkerTask(async () => {
        await simClient.stepTick();
      });
    },

    async stepClockEdge(maxActiveTicksBudget) {
      if (disposed || simClient.mode === 'uninitialized') {
        return { stepOutcome: 'no_clocks', ticksAdvanced: 0n };
      }
      const capturedEpoch = sessionEpoch;
      let result: StepClockEdgeResult = {
        stepOutcome: 'no_clocks',
        ticksAdvanced: 0n,
      };
      await enqueueWorkerTask(async () => {
        result = await simClient.stepClockEdge(maxActiveTicksBudget);
        if (disposed || sessionEpoch !== capturedEpoch) {
          return;
        }
        if (result.stepOutcome === 'clock_edge_reached') {
          clearStatusNotice();
        } else if (result.stepOutcome === 'no_clocks') {
          setStatusNotice({
            tone: 'info',
            text: 'Edge: no clocks',
            title: 'Step Next Clock Edge skipped: netlist contains no io_clock component.',
          });
        } else {
          const formattedTicks = result.ticksAdvanced.toLocaleString('en-US');
          setStatusNotice({
            tone: 'warn',
            text: `Edge paused (${formattedTicks}t limit)`,
            title: `Active gate oscillations prevented reaching the next clock edge within ${formattedTicks} ticks.`,
          });
        }
      });
      return result;
    },

    async reset() {
      if (disposed || simClient.mode === 'uninitialized') return;
      clearStatusNotice();
      await enqueueWorkerTask(async () => {
        if (simClient.readTelemetry().simStatus === SIM_STATUS_RUNNING) {
          await simClient.setRunState(false);
        }
        pendingSwitchTargets.clear();
        pendingByteTargets.clear();
        preSyncButtonPokes.clear();
        preSyncSwitchPokes.clear();
        preSyncBytePokes.clear();
        actuatedInputIds.clear();
        await simClient.reset();
      });
    },

    async setTargetHz(hz) {
      if (!Number.isFinite(hz) || hz <= 0) return;
      const scaledMilliHz = Math.round(hz * 1000);
      if (!Number.isSafeInteger(scaledMilliHz)) return;
      targetHz = hz;
      notify();
      if (disposed || simClient.mode === 'uninitialized') return;
      await enqueueWorkerTask(async () => {
        await simClient.setTargetHz(hz);
      });
    },

    pressButton(componentId) {
      if (disposed || peekIcStack.length > 0 || heldButtons.has(componentId)) return;
      heldButtons.add(componentId);
      if (simClient.mode !== 'uninitialized') {
        if (pendingLoadNetlistCount > 0) {
          preSyncButtonPokes.set(componentId, 1);
        } else {
          simClient.pokeInput(componentId, 'button', 1);
        }
      }
      pollTelemetryNow();
      notify();
    },

    releaseButton(componentId) {
      if (!heldButtons.has(componentId)) return;
      heldButtons.delete(componentId);
      if (simClient.mode !== 'uninitialized') {
        if (pendingLoadNetlistCount > 0) {
          preSyncButtonPokes.set(componentId, 0);
        } else {
          simClient.pokeInput(componentId, 'button', 0);
        }
      }
      if (!disposed) {
        pollTelemetryNow();
        notify();
      }
    },

    releaseAllButtons: releaseAllButtons,

    toggleSwitch(componentId) {
      if (disposed || peekIcStack.length > 0) return;
      const comp = activeProject.schematic.components.find((c) => c.id === componentId);
      const currentLevel: LogicLevel =
        simClient.mode === 'uninitialized'
          ? (pendingSwitchTargets.get(componentId)?.level ?? comp?.params.defaultState ?? 0)
          : (getComponentPinStates(componentId).out ?? comp?.params.defaultState ?? 0);
      const nextLevel: LogicLevel = currentLevel === 1 ? 0 : 1;

      actuatedInputIds.add(componentId);
      const prePokeSeq = simClient.readTelemetry().framePublishSeq;
      const deferPreSyncPoke = simClient.mode !== 'uninitialized' && pendingLoadNetlistCount > 0;
      if (simClient.mode !== 'uninitialized') {
        if (deferPreSyncPoke) {
          preSyncSwitchPokes.set(componentId, nextLevel);
        } else {
          simClient.pokeInput(componentId, 'switch', nextLevel);
        }
      }
      const ringProgress =
        typeof simClient.getInputRingProgress === 'function'
          ? simClient.getInputRingProgress()
          : null;
      const seqAtPoke =
        ringProgress !== null &&
        ringProgress.readerArenaGeneration < ringProgress.producerArenaGeneration
          ? 0
          : prePokeSeq;
      pendingSwitchTargets.set(componentId, {
        level: nextLevel,
        seqAtPoke,
        ...(ringProgress !== null
          ? {
              arenaGenAtPoke: ringProgress.producerArenaGeneration,
              writeIdxAtPoke: ringProgress.producerWriteIdx,
              hadPendingOverflow: ringProgress.pendingPokeCount > 0,
            }
          : {}),
      });
      pollTelemetryNow();
      notify();
    },

    pokeByteInput(componentId, value) {
      if (disposed || peekIcStack.length > 0) return;
      if (!Number.isSafeInteger(value) || value < 0 || value > 255) {
        return;
      }
      const normalizedValue = value === 0 ? 0 : value;
      actuatedInputIds.add(componentId);
      const prePokeSeq = simClient.readTelemetry().framePublishSeq;
      const deferPreSyncPoke = simClient.mode !== 'uninitialized' && pendingLoadNetlistCount > 0;
      if (simClient.mode !== 'uninitialized') {
        if (deferPreSyncPoke) {
          preSyncBytePokes.set(componentId, normalizedValue);
        } else {
          simClient.pokeByteInput(componentId, normalizedValue);
        }
      }
      const ringProgress =
        typeof simClient.getInputRingProgress === 'function'
          ? simClient.getInputRingProgress()
          : null;
      const seqAtPoke =
        ringProgress !== null &&
        ringProgress.readerArenaGeneration < ringProgress.producerArenaGeneration
          ? 0
          : prePokeSeq;
      pendingByteTargets.set(componentId, {
        value: normalizedValue,
        seqAtPoke,
        ...(ringProgress !== null
          ? {
              arenaGenAtPoke: ringProgress.producerArenaGeneration,
              writeIdxAtPoke: ringProgress.producerWriteIdx,
              hadPendingOverflow: ringProgress.pendingPokeCount > 0,
            }
          : {}),
      });
      pollTelemetryNow();
      notify();
    },

    stepByteInput(componentId, delta) {
      if (disposed || peekIcStack.length > 0) return;
      const pending =
        pendingByteTargets.get(componentId)?.value ?? preSyncBytePokes.get(componentId);
      let currentByte: number;
      if (pending !== undefined) {
        currentByte = pending;
      } else {
        const pinStates = getComponentPinStates(componentId);
        if (simClient.mode !== 'uninitialized' && 'out0' in pinStates) {
          let packed = 0;
          for (let i = 0; i < 8; i++) {
            if (pinStates[`out${i}`] === 1) {
              packed |= 1 << i;
            }
          }
          currentByte = packed;
        } else {
          const comp = activeProject.schematic.components.find((c) => c.id === componentId);
          currentByte = (comp?.params.value ?? 0) & 0xff;
        }
      }
      const nextByte = (currentByte + delta + 256) & 0xff;
      logic.pokeByteInput(componentId, nextByte);
    },

    saveActiveProject,

    async openProjectManagerModal() {
      if (disposed) return;
      modalSessionToken += 1;
      projectsListToken += 1;
      projectsLoading = false;
      resolvingUnsavedAction = false;
      unsavedActionResolveToken += 1;
      cancelInFlightManifestFetch(false);
      cancelInFlightSampleFetch(false);
      projectManagerTab = 'saved';
      activeModal = 'project-manager';
      activeMemoryComponentId = null;
      modalError = null;
      pendingUnsavedAction = null;
      pendingDeleteTarget = null;
      await refreshProjectsList();
    },

    openPackageIcModal() {
      if (disposed || peekIcStack.length > 0) return;
      modalSessionToken += 1;
      projectsListToken += 1;
      projectsLoading = false;
      resolvingUnsavedAction = false;
      unsavedActionResolveToken += 1;
      cancelInFlightManifestFetch(false);
      cancelInFlightSampleFetch(false);
      activeModal = 'package-ic';
      activeMemoryComponentId = null;
      packageIcName = '';
      modalError = null;
      notify();
    },

    openMemoryDetail(componentId) {
      if (disposed) return;
      const sourceComponents =
        cachedPeekIc !== null
          ? cachedPeekIc.schematic.components
          : activeProject.schematic.components;
      const comp = sourceComponents.find((c) => c.id === componentId);
      if (comp === undefined || comp.typeId !== 'mem_rw_64k') return;
      modalSessionToken += 1;
      projectsListToken += 1;
      projectsLoading = false;
      resolvingUnsavedAction = false;
      unsavedActionResolveToken += 1;
      cancelInFlightManifestFetch(false);
      cancelInFlightSampleFetch(false);
      modalError = null;
      pendingUnsavedAction = null;
      pendingDeleteTarget = null;
      quotaError = null;
      pendingQuotaProject = null;
      pendingQuotaImportJson = null;
      pendingQuotaOrigin = null;
      pendingQuotaSourceBackend = null;
      activeModal = 'memory-detail';
      activeMemoryComponentId = componentId;
      notify();
    },

    closeModal,

    clearModalError() {
      if (disposed) return;
      modalError = null;
      notify();
    },

    setProjectManagerTab(tab) {
      if (disposed || projectManagerTab === tab) return;
      if (tab !== 'samples') {
        cancelInFlightManifestFetch(false);
        cancelInFlightSampleFetch(false);
      } else {
        projectsListToken += 1;
        projectsLoading = false;
      }
      pendingUnsavedAction = null;
      pendingDeleteTarget = null;
      modalError = null;
      resolvingUnsavedAction = false;
      unsavedActionResolveToken += 1;
      projectManagerTab = tab;
      notify();
      if (
        tab === 'samples' &&
        (samplesManifestStatus === 'idle' || samplesManifestStatus === 'error')
      ) {
        void loadSamplesManifest();
      }
    },

    loadSamplesManifest,

    retryLoadSamplesManifest() {
      return loadSamplesManifest({ force: true });
    },

    async requestLoadSample(sample) {
      if (disposed || loadingSampleId !== null || resolvingUnsavedAction) return;
      if (currentStateRev !== savedStateRev) {
        pendingUnsavedAction = { type: 'load-sample', sample };
        notify();
        return;
      }
      await loadSampleNow(sample);
    },

    refreshProjectsList,

    setPreferredBackend(backend) {
      if (disposed) return;
      logic.updatePreferences({ defaultBackend: backend });
      if (lastSavedAt === null) {
        activeBackend = backend;
        notify();
      }
    },

    async requestNewBlankProject() {
      if (disposed || resolvingUnsavedAction) return;
      if (currentStateRev !== savedStateRev) {
        pendingUnsavedAction = { type: 'new-blank' };
        notify();
        return;
      }
      createNewBlankProjectNow();
      if (activeModal === 'project-manager') {
        closeModal();
      }
    },

    async requestOpenProject(id, backend) {
      if (disposed || resolvingUnsavedAction) return;
      if (currentStateRev !== savedStateRev) {
        pendingUnsavedAction = { type: 'open-project', projectId: id, backend };
        notify();
        return;
      }
      await openProjectNow(id, backend);
    },

    async requestImportBundle(jsonText, targetBackend) {
      if (disposed || resolvingUnsavedAction) return;
      if (currentStateRev !== savedStateRev) {
        pendingUnsavedAction = {
          type: 'import-bundle',
          jsonText,
          ...(targetBackend !== undefined ? { targetBackend } : {}),
        };
        notify();
        return;
      }
      await importBundleNow(jsonText, targetBackend);
    },

    async resolvePendingUnsavedAction(choice) {
      if (disposed || resolvingUnsavedAction) return;
      const capturedEpoch = sessionEpoch;
      const capturedModalToken = modalSessionToken;
      const capturedModal = activeModal;
      const capturedTab = projectManagerTab;
      const action = pendingUnsavedAction;
      if (action === null) return;

      if (choice === 'cancel') {
        pendingUnsavedAction = null;
        notify();
        return;
      }

      resolvingUnsavedAction = true;
      unsavedActionResolveToken += 1;
      const resolveToken = unsavedActionResolveToken;
      notify();
      try {
        if (choice === 'save') {
          const saved = await saveActiveProject();
          if (
            disposed ||
            resolveToken !== unsavedActionResolveToken ||
            sessionEpoch !== capturedEpoch ||
            modalSessionToken !== capturedModalToken ||
            activeModal !== capturedModal ||
            pendingUnsavedAction !== action ||
            (action.type === 'load-sample' && projectManagerTab !== capturedTab) ||
            !saved
          ) {
            if (
              !disposed &&
              resolveToken === unsavedActionResolveToken &&
              sessionEpoch === capturedEpoch &&
              modalSessionToken === capturedModalToken &&
              activeModal === capturedModal &&
              pendingUnsavedAction === action
            ) {
              pendingUnsavedAction = null;
              notify();
            }
            return;
          }
        }

        pendingUnsavedAction = null;
        if (action.type === 'new-blank') {
          createNewBlankProjectNow();
          if (activeModal === 'project-manager') {
            closeModal();
          }
        } else if (action.type === 'open-project') {
          await openProjectNow(action.projectId, action.backend);
        } else if (action.type === 'import-bundle') {
          await importBundleNow(action.jsonText, action.targetBackend);
        } else {
          await loadSampleNow(action.sample);
        }
      } finally {
        if (!disposed && resolveToken === unsavedActionResolveToken && resolvingUnsavedAction) {
          resolvingUnsavedAction = false;
          notify();
        }
      }
    },

    async renameStoredProject(id, backend, title) {
      if (disposed) return false;
      const capturedEpoch = sessionEpoch;
      const trimmed = title.trim();
      if (trimmed.length === 0) {
        modalError = 'Project title cannot be empty.';
        notify();
        return false;
      }
      try {
        const renamed = await storageService.renameProject(id, backend, trimmed);
        if (disposed || sessionEpoch !== capturedEpoch) return false;
        if (id === activeProject.id && backend === activeBackend) {
          activeProject = {
            ...activeProject,
            title: renamed.title,
            updatedAt: renamed.updatedAt,
          };
          lastSavedAt = renamed.updatedAt;
        }
        await refreshProjectsList();
        if (disposed) return false;
        return true;
      } catch (err) {
        if (disposed || sessionEpoch !== capturedEpoch) return false;
        if (err instanceof QuotaExceededStorageError) {
          let source: ProjectRecord | null = null;
          try {
            source = await storageService.loadProject(id, backend);
          } catch {
            source = null;
          }
          if (disposed || sessionEpoch !== capturedEpoch) return false;
          if (source === null && id === activeProject.id && backend === activeBackend) {
            source = toProjectRecord(activeProject, backend);
          }
          if (source !== null) {
            const ts = now();
            const renamedDraft: ProjectRecord = {
              ...toPlainProjectDocument(source),
              title: trimmed,
              updatedAt: ts,
              backend,
            };
            openQuotaExceededModal(err, renamedDraft, null, 'rename', backend);
            return false;
          }
          modalError = err.message;
          notify();
          return false;
        }
        modalError = err instanceof Error ? err.message : String(err);
        notify();
        return false;
      }
    },

    async duplicateStoredProject(id, backend) {
      if (disposed) return false;
      const capturedEpoch = sessionEpoch;
      try {
        await storageService.duplicateProject(id, backend);
        if (disposed || sessionEpoch !== capturedEpoch) return false;
        await refreshProjectsList();
        if (disposed) return false;
        return true;
      } catch (err) {
        if (disposed || sessionEpoch !== capturedEpoch) return false;
        if (err instanceof QuotaExceededStorageError) {
          let source: ProjectRecord | null = null;
          let existingSummaries: readonly ProjectSummary[] = [];
          try {
            source = await storageService.loadProject(id, backend);
            if (disposed || sessionEpoch !== capturedEpoch) return false;
            existingSummaries = await storageService.listProjects();
          } catch {
            source = null;
          }
          if (disposed || sessionEpoch !== capturedEpoch) return false;
          if (source === null && id === activeProject.id && backend === activeBackend) {
            source = toProjectRecord(activeProject, backend);
          }
          if (source !== null) {
            const existingIds = new Set(existingSummaries.map((s) => s.id));
            existingIds.add(activeProject.id);
            existingIds.add(source.id);
            const existingTitles = new Set(existingSummaries.map((s) => s.title));
            existingTitles.add(source.title);
            let newId = generateId();
            for (let attempt = 0; attempt < 1024; attempt++) {
              if (newId.trim().length > 0 && !existingIds.has(newId)) {
                break;
              }
              newId = generateId();
            }
            if (newId.trim().length === 0 || existingIds.has(newId)) {
              newId = `${generateId()}-${Date.now().toString(36)}`;
            }
            const copyTitle = deriveCopyTitle(source.title, existingTitles);
            const ts = now();
            const duplicateDraft: ProjectRecord = {
              ...toPlainProjectDocument(source),
              id: newId,
              title: copyTitle,
              createdAt: ts,
              updatedAt: ts,
              backend,
            };
            openQuotaExceededModal(err, duplicateDraft, null, 'duplicate', backend);
            return false;
          }
          modalError = err.message;
          notify();
          return false;
        }
        modalError = err instanceof Error ? err.message : String(err);
        notify();
        return false;
      }
    },

    requestDeleteProject(summary) {
      if (disposed) return;
      pendingDeleteTarget = {
        id: summary.id,
        title: summary.title,
        backend: summary.backend,
      };
      notify();
    },

    async confirmDeleteProject() {
      if (disposed) return;
      const capturedEpoch = sessionEpoch;
      const target = pendingDeleteTarget;
      if (target === null) return;
      pendingDeleteTarget = null;
      try {
        await storageService.deleteProject(target.id, target.backend);
        if (disposed || sessionEpoch !== capturedEpoch) return;
        if (target.id === activeProject.id && target.backend === activeBackend) {
          lastSavedAt = null;
          savedStateRev = -1;
        }
        await refreshProjectsList();
      } catch (err) {
        if (disposed || sessionEpoch !== capturedEpoch) return;
        modalError = err instanceof Error ? err.message : String(err);
        notify();
      }
    },

    cancelDeleteProject() {
      if (disposed || pendingDeleteTarget === null) return;
      pendingDeleteTarget = null;
      notify();
    },

    async exportProjectBundle(id, backend) {
      if (disposed) return null;
      const capturedEpoch = sessionEpoch;
      try {
        let target: ProjectInput = activeProject;
        const isDifferentProject =
          id !== undefined &&
          (id !== activeProject.id || (backend !== undefined && backend !== activeBackend));
        if (isDifferentProject) {
          const loaded = await storageService.loadProject(id, backend);
          if (disposed || sessionEpoch !== capturedEpoch) return null;
          if (loaded === null) {
            modalError = `Project "${id}" could not be loaded for export.`;
            notify();
            return null;
          }
          target = loaded;
        }

        const registry = createCustomIcRegistry(target.customIcs);
        const jsonText = storageService.exportBundle(target, (typeId) =>
          registry.get(typeId as CustomComponentTypeId),
        );
        const payload: ExportDownloadPayload = {
          filename: createBundleFilename(target.title),
          jsonText,
        };
        onDownloadBundle(payload);
        return payload;
      } catch (err) {
        if (disposed || sessionEpoch !== capturedEpoch) return null;
        if (err instanceof StorageError || err instanceof Error) {
          modalError = err.message;
        } else {
          modalError = String(err);
        }
        notify();
        return null;
      }
    },

    setPackageIcName(name) {
      if (disposed) return;
      packageIcName = name;
      notify();
    },

    confirmPackageIc() {
      if (disposed || peekIcStack.length > 0) return false;
      const validation = computePackageValidation();
      if (!validation.ok) {
        modalError =
          validation.nameError ?? validation.diagnostics[0]?.message ?? 'Invalid Custom IC.';
        notify();
        return false;
      }

      const existing = activeProject.customIcs.find((ic) => ic.typeId === validation.derivedTypeId);
      const definition: SubcircuitDefinition = {
        id: existing?.id ?? asSubcircuitId(generateId()),
        typeId: validation.derivedTypeId,
        name: validation.trimmedName,
        inputs: validation.inputs,
        outputs: validation.outputs,
        schematic: structuredClone(activeProject.schematic),
        updatedAt: now(),
      };

      executeCommand(new SaveCustomIcCommand(definition));
      closeModal();
      return true;
    },

    async switchAndSaveToIndexedDb() {
      if (disposed) return false;
      const capturedEpoch = sessionEpoch;
      const nextPrefs: UIPreferences = {
        ...preferences,
        defaultBackend: 'indexeddb',
      };
      preferences = nextPrefs;
      storageService.savePreferences(nextPrefs);

      if (pendingQuotaImportJson !== null) {
        const jsonText = pendingQuotaImportJson;
        pendingQuotaImportJson = null;
        try {
          const imported = await storageService.importBundleToBackend(jsonText, 'indexeddb');
          if (disposed || sessionEpoch !== capturedEpoch) return false;
          resetSessionForLoadedProject(imported, 'indexeddb', imported.updatedAt);
          localStorageUsageBytes = storageService.estimateLocalStorageUsageBytes();
          closeModal();
          return true;
        } catch (err) {
          if (disposed || sessionEpoch !== capturedEpoch) return false;
          pendingQuotaImportJson = jsonText;
          modalError = err instanceof Error ? err.message : String(err);
          notify();
          return false;
        }
      }

      const targetProject = pendingQuotaProject ?? activeProject;
      const origin = pendingQuotaOrigin;
      const sourceBackend = pendingQuotaSourceBackend;
      const savedRevSnapshot = currentStateRev;
      let saveResult: SaveResult;
      try {
        saveResult = await storageService.saveProject(targetProject, 'indexeddb');
      } catch (err) {
        if (disposed || sessionEpoch !== capturedEpoch) return false;
        modalError = err instanceof Error ? err.message : String(err);
        notify();
        return false;
      }
      if (disposed || sessionEpoch !== capturedEpoch) return false;
      if (!saveResult.ok) {
        modalError = saveResult.error.message;
        notify();
        return false;
      }

      if (origin === 'rename') {
        if (saveResult.project.id === activeProject.id && sourceBackend === activeBackend) {
          activeProject = {
            ...activeProject,
            title: saveResult.project.title,
            updatedAt: saveResult.project.updatedAt,
          };
          activeBackend = 'indexeddb';
          lastSavedAt = saveResult.project.updatedAt;
        }
      } else if (
        (origin === 'save-active' || origin === null) &&
        saveResult.project.id === activeProject.id
      ) {
        if (currentStateRev === savedRevSnapshot) {
          activeProject = toPlainProjectDocument(saveResult.project);
        }
        activeBackend = 'indexeddb';
        lastSavedAt = saveResult.project.updatedAt;
        savedStateRev = savedRevSnapshot;
      }
      localStorageUsageBytes = storageService.estimateLocalStorageUsageBytes();
      closeModal();
      return true;
    },

    exportQuotaFallbackBundle() {
      if (pendingQuotaImportJson !== null) {
        try {
          const imported = storageService.importBundle(pendingQuotaImportJson);
          const registry = createCustomIcRegistry(imported.customIcs);
          const jsonText = storageService.exportBundle(imported, (typeId) =>
            registry.get(typeId as CustomComponentTypeId),
          );
          const payload: ExportDownloadPayload = {
            filename: createBundleFilename(imported.title),
            jsonText,
          };
          onDownloadBundle(payload);
          return payload;
        } catch {
          let title = 'circuit';
          try {
            const raw = JSON.parse(pendingQuotaImportJson) as {
              readonly project?: { readonly title?: unknown };
            };
            if (typeof raw?.project?.title === 'string' && raw.project.title.trim().length > 0) {
              title = raw.project.title;
            }
          } catch {
            // Fall back to default slug
          }
          const payload: ExportDownloadPayload = {
            filename: createBundleFilename(title),
            jsonText: pendingQuotaImportJson,
          };
          onDownloadBundle(payload);
          return payload;
        }
      }

      const target = pendingQuotaProject ?? activeProject;
      const registry = createCustomIcRegistry(target.customIcs);
      const jsonText = storageService.exportBundle(target, (typeId) =>
        registry.get(typeId as CustomComponentTypeId),
      );
      const payload: ExportDownloadPayload = {
        filename: createBundleFilename(target.title),
        jsonText,
      };
      onDownloadBundle(payload);
      return payload;
    },

    handleKeyDown(ev: ShortcutKeyEvent): ShortcutHandleResult {
      const textInput = isTextInputTarget(ev);
      const mod = ev.ctrlKey === true || ev.metaKey === true;
      const shift = ev.shiftKey === true;
      const alt = ev.altKey === true;

      if (textInput) {
        if (ev.key === 'Escape') {
          if (activeModal !== 'none') {
            if (pendingUnsavedAction !== null) {
              pendingUnsavedAction = null;
              resolvingUnsavedAction = false;
              unsavedActionResolveToken += 1;
              notify();
            } else if (pendingDeleteTarget !== null) {
              pendingDeleteTarget = null;
              notify();
            } else {
              closeModal();
            }
            return { handled: true, preventDefault: true };
          }
          if (paletteSearchQuery.length > 0) {
            paletteSearchQuery = '';
            notify();
            return { handled: true, preventDefault: true };
          }
          if (armedComponentTypeId !== null) {
            armedComponentTypeId = null;
            notify();
            return { handled: true, preventDefault: true };
          }
        }
        return { handled: false, preventDefault: false };
      }

      if (activeModal !== 'none') {
        if (ev.key === 'Escape') {
          if (pendingUnsavedAction !== null) {
            pendingUnsavedAction = null;
            notify();
          } else if (pendingDeleteTarget !== null) {
            pendingDeleteTarget = null;
            notify();
          } else {
            closeModal();
          }
          return { handled: true, preventDefault: true };
        }
        return { handled: false, preventDefault: false };
      }

      const lower = ev.key.toLowerCase();

      if (mod && !alt) {
        if (lower === 'z' && !shift) {
          if (peekIcStack.length > 0) return { handled: false, preventDefault: false };
          undo();
          return { handled: true, preventDefault: true };
        }
        if ((lower === 'z' && shift) || (lower === 'y' && !shift)) {
          if (peekIcStack.length > 0) return { handled: false, preventDefault: false };
          redo();
          return { handled: true, preventDefault: true };
        }
        if (lower === 'd' && !shift) {
          if (peekIcStack.length > 0) return { handled: false, preventDefault: false };
          logic.duplicateSelected();
          return { handled: true, preventDefault: true };
        }
        if (lower === 's' && !shift) {
          void saveActiveProject();
          return { handled: true, preventDefault: true };
        }
        if (ev.key === '=' || ev.key === '+') {
          logic.zoomIn();
          return { handled: true, preventDefault: true };
        }
        if (ev.key === '-' || ev.key === '_') {
          logic.zoomOut();
          return { handled: true, preventDefault: true };
        }
        return { handled: false, preventDefault: false };
      }

      if (alt) {
        return { handled: false, preventDefault: false };
      }

      if (ev.key === 'Escape') {
        if (armedComponentTypeId !== null) {
          armedComponentTypeId = null;
          notify();
          return { handled: true, preventDefault: true };
        }
        if (paletteSearchQuery.length > 0) {
          paletteSearchQuery = '';
          notify();
          return { handled: true, preventDefault: true };
        }
        if (peekIcStack.length > 0) {
          logic.exitIcPeek();
          return { handled: true, preventDefault: true };
        }
        if (selectedComponentIds.length > 0 || selectedWireIds.length > 0) {
          logic.clearSelection();
          return { handled: true, preventDefault: true };
        }
        return { handled: false, preventDefault: false };
      }

      if (lower === 'f' && !shift) {
        logic.fitToView();
        return { handled: true, preventDefault: true };
      }

      if (lower === 'v' && !shift) {
        logic.setToolMode('select');
        return { handled: true, preventDefault: true };
      }

      if (lower === 'w' && !shift) {
        if (peekIcStack.length > 0) return { handled: false, preventDefault: false };
        logic.setToolMode('wire');
        return { handled: true, preventDefault: true };
      }

      if (lower === 'r') {
        if (peekIcStack.length > 0) return { handled: false, preventDefault: false };
        logic.rotateSelectedOrGhost(shift ? -90 : 90);
        return { handled: true, preventDefault: true };
      }

      if (ev.key === 'Delete' || ev.key === 'Backspace') {
        if (peekIcStack.length > 0) return { handled: false, preventDefault: false };
        logic.deleteSelected();
        return { handled: true, preventDefault: true };
      }

      if (ev.key === ' ' || ev.code === 'Space') {
        const tag = (ev.targetTagName ?? '').toUpperCase();
        if (tag === 'BUTTON') {
          return { handled: false, preventDefault: false };
        }
        if (prePanToolMode === null) {
          prePanToolMode = toolMode;
          notify();
        }
        return { handled: true, preventDefault: true };
      }

      return { handled: false, preventDefault: false };
    },

    handleKeyUp(ev: ShortcutKeyEvent): ShortcutHandleResult {
      if ((ev.key === ' ' || ev.code === 'Space') && prePanToolMode !== null) {
        prePanToolMode = null;
        notify();
        return { handled: true, preventDefault: true };
      }
      return { handled: false, preventDefault: false };
    },

    handleWindowBlur(): void {
      if (prePanToolMode !== null) {
        prePanToolMode = null;
        notify();
      }
      releaseAllButtons();
    },
  };

  return logic;
}
