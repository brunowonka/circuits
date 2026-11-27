import type {
  CompiledJunctionPoint,
  ComponentDescriptor,
  ComponentId,
  ComponentParams,
  ComponentPropsPatch,
  ComponentTypeId,
  CustomComponentTypeId,
  CustomIcRegistry,
  ExtractedPort,
  FlattenedNetlist,
  GridPoint,
  GridX,
  GridY,
  LogicLevel,
  NodeId,
  PlacedComponent,
  ProjectDocument,
  RotationDeg,
  SchematicCommand,
  SubcircuitDefinition,
  WireId,
  WireSegment,
} from '../../core';
import type {
  ProjectSummary,
  QuotaExceededStorageError,
  SampleCatalogEntry,
  StorageBackend,
  UIPreferences,
} from '../../storage';
import type {
  MemoryReadResult,
  SimStatus,
  SimulationBackend,
  SimulationBridgeError,
  SimulationClientErrorInfo,
  SimulationClientMode,
  StepClockEdgeResult,
  TelemetrySnapshot,
  VramRegionReadResult,
} from '../../worker';
import {
  type ExportDownloadPayload,
  type InspectorMode,
  type LedVisualState,
  type ModalKind,
  type PackageValidationUiState,
  type PendingDeleteTarget,
  type PendingUnsavedAction,
  type ProjectManagerTab,
  type SamplesManifestStatus,
  type ShortcutHandleResult,
  type ShortcutKeyEvent,
  type StatusNotice,
  type ToolMode,
  type WorkspaceLogic,
  type WorkspaceLogicOptions,
  createWorkspaceLogic,
} from './workspaceLogic';

export function createWorkspaceStore(options?: WorkspaceLogicOptions) {
  const logic: WorkspaceLogic = createWorkspaceLogic(options);
  let revision = $state(0);

  const unsubscribe = logic.subscribe(() => {
    revision += 1;
  });

  return {
    get revision(): number {
      return revision;
    },
    get logic(): WorkspaceLogic {
      return logic;
    },

    // Lifecycle
    init(): Promise<void> {
      return logic.init();
    },
    dispose(): void {
      unsubscribe();
      logic.dispose();
    },
    waitForWorkerSync(): Promise<void> {
      return logic.waitForWorkerSync();
    },
    pollTelemetryNow(): void {
      logic.pollTelemetryNow();
    },

    // Reactive getters
    get project(): ProjectDocument {
      void revision;
      return logic.activeProject;
    },
    get activeProject(): ProjectDocument {
      void revision;
      return logic.activeProject;
    },
    get activeBackend(): StorageBackend {
      void revision;
      return logic.activeBackend;
    },
    get lastSavedAt(): string | null {
      void revision;
      return logic.lastSavedAt;
    },
    get isDirty(): boolean {
      void revision;
      return logic.isDirty;
    },
    get canUndo(): boolean {
      void revision;
      return logic.canUndo;
    },
    get canRedo(): boolean {
      void revision;
      return logic.canRedo;
    },
    get preferences(): UIPreferences {
      void revision;
      return logic.preferences;
    },
    get toolMode(): ToolMode {
      void revision;
      return logic.toolMode;
    },
    get effectiveToolMode(): ToolMode {
      void revision;
      return logic.effectiveToolMode;
    },
    get isSpacePanning(): boolean {
      void revision;
      return logic.isSpacePanning;
    },
    get ghostRotation(): RotationDeg {
      void revision;
      return logic.ghostRotation;
    },
    get armedComponentTypeId(): ComponentTypeId | null {
      void revision;
      return logic.armedComponentTypeId;
    },
    get paletteSearchQuery(): string {
      void revision;
      return logic.paletteSearchQuery;
    },
    get selectedComponentIds(): readonly ComponentId[] {
      void revision;
      return logic.selectedComponentIds;
    },
    get selectedWireIds(): readonly WireId[] {
      void revision;
      return logic.selectedWireIds;
    },
    get cursorGridPos(): { readonly x: GridX; readonly y: GridY } | null {
      void revision;
      return logic.cursorGridPos;
    },
    get netlistGeneration(): number {
      void revision;
      return logic.netlistGeneration;
    },
    get compileDiagnostics() {
      void revision;
      return logic.compileDiagnostics;
    },
    get lastValidNetlist(): FlattenedNetlist | null {
      void revision;
      return logic.lastValidNetlist;
    },
    get lastValidComponentNodes() {
      void revision;
      return logic.lastValidComponentNodes;
    },
    get lastValidWireNodes() {
      void revision;
      return logic.lastValidWireNodes;
    },
    get lastValidJunctionPoints(): readonly CompiledJunctionPoint[] {
      void revision;
      return logic.lastValidJunctionPoints;
    },
    get lastValidPorts(): readonly ExtractedPort[] {
      void revision;
      return logic.lastValidPorts;
    },
    get lastValidPrimitiveCount(): number {
      void revision;
      return logic.lastValidPrimitiveCount;
    },
    get peekIcStack(): readonly CustomComponentTypeId[] {
      void revision;
      return logic.peekIcStack;
    },
    get activePeekIc(): SubcircuitDefinition | null {
      void revision;
      return logic.activePeekIc;
    },
    get activePeekJunctionPoints(): readonly CompiledJunctionPoint[] {
      void revision;
      return logic.activePeekJunctionPoints;
    },
    get telemetry(): TelemetrySnapshot {
      void revision;
      return logic.telemetry;
    },
    get nodeStates(): Uint8Array {
      void revision;
      return logic.nodeStates;
    },
    get targetHz(): number {
      void revision;
      return logic.targetHz;
    },
    get heldButtons(): ReadonlySet<ComponentId> {
      void revision;
      return logic.heldButtons;
    },
    get workerError(): SimulationClientErrorInfo | null {
      void revision;
      return logic.workerError;
    },
    get activeModal(): ModalKind {
      void revision;
      return logic.activeModal;
    },
    get activeMemoryComponentId(): ComponentId | null {
      void revision;
      return logic.activeMemoryComponentId;
    },
    get sessionEpoch(): number {
      void revision;
      return logic.sessionEpoch;
    },
    get projectManagerTab(): ProjectManagerTab {
      void revision;
      return logic.projectManagerTab;
    },
    get projectsList(): readonly ProjectSummary[] {
      void revision;
      return logic.projectsList;
    },
    get projectsLoading(): boolean {
      void revision;
      return logic.projectsLoading;
    },
    get samplesManifestStatus(): SamplesManifestStatus {
      void revision;
      return logic.samplesManifestStatus;
    },
    get samplesList(): readonly SampleCatalogEntry[] {
      void revision;
      return logic.samplesList;
    },
    get samplesError(): string | null {
      void revision;
      return logic.samplesError;
    },
    get loadingSampleId(): string | null {
      void revision;
      return logic.loadingSampleId;
    },
    get modalError(): string | null {
      void revision;
      return logic.modalError;
    },
    get localStorageUsageBytes(): number {
      void revision;
      return logic.localStorageUsageBytes;
    },
    get localStorageQuotaBytes(): number {
      void revision;
      return logic.localStorageQuotaBytes;
    },
    get pendingUnsavedAction(): PendingUnsavedAction | null {
      void revision;
      return logic.pendingUnsavedAction;
    },
    get isResolvingUnsavedAction(): boolean {
      void revision;
      return logic.isResolvingUnsavedAction;
    },
    get pendingDeleteTarget(): PendingDeleteTarget | null {
      void revision;
      return logic.pendingDeleteTarget;
    },
    get packageIcName(): string {
      void revision;
      return logic.packageIcName;
    },
    get packageValidation(): PackageValidationUiState {
      void revision;
      return logic.packageValidation;
    },
    get quotaError(): QuotaExceededStorageError | null {
      void revision;
      return logic.quotaError;
    },
    get customIcRegistry(): CustomIcRegistry {
      void revision;
      return logic.customIcRegistry;
    },
    get filteredCatalog(): readonly ComponentDescriptor[] {
      void revision;
      return logic.filteredCatalog;
    },
    get selectedComponents(): readonly PlacedComponent[] {
      void revision;
      return logic.selectedComponents;
    },
    get inspectorMode(): InspectorMode {
      void revision;
      return logic.inspectorMode;
    },
    get isRunning(): boolean {
      void revision;
      return logic.isRunning;
    },
    get simStatus(): SimStatus {
      void revision;
      return logic.simStatus;
    },
    get clientMode(): SimulationClientMode {
      void revision;
      return logic.clientMode;
    },
    get simBackend(): SimulationBackend {
      void revision;
      return logic.simBackend;
    },
    get statusNotice(): StatusNotice | null {
      void revision;
      return logic.statusNotice;
    },
    get isolationError(): SimulationBridgeError | null {
      void revision;
      return logic.isolationError;
    },
    get isSabIsolated(): boolean {
      void revision;
      return logic.isSabIsolated;
    },
    get hasCompileErrors(): boolean {
      void revision;
      return logic.hasCompileErrors;
    },
    get extractedPorts() {
      void revision;
      return logic.extractedPorts;
    },

    // Live queries
    getComponentPinNodes(componentId: ComponentId): Readonly<Record<string, NodeId>> | undefined {
      void revision;
      return logic.getComponentPinNodes(componentId);
    },
    getNodeLogicLevel(nodeId: NodeId): LogicLevel {
      void revision;
      return logic.getNodeLogicLevel(nodeId);
    },
    getComponentPinStates(componentId: ComponentId): Readonly<Record<string, LogicLevel>> {
      void revision;
      return logic.getComponentPinStates(componentId);
    },
    getLedVisualState(comp: PlacedComponent): LedVisualState {
      void revision;
      return logic.getLedVisualState(comp);
    },
    getPendingSwitchLevel(componentId: ComponentId): LogicLevel | undefined {
      return logic.getPendingSwitchLevel(componentId);
    },
    getPendingByteInput(componentId: ComponentId): number | undefined {
      return logic.getPendingByteInput(componentId);
    },
    isButtonHeld(componentId: ComponentId): boolean {
      return logic.isButtonHeld(componentId);
    },
    readVramRegion(componentId: ComponentId, out?: Uint8Array): VramRegionReadResult | null {
      void revision;
      return logic.readVramRegion(componentId, out);
    },
    readMemory(
      componentId: ComponentId,
      offset?: number,
      length?: number,
    ): Promise<MemoryReadResult> {
      return logic.readMemory(componentId, offset, length);
    },
    writeMemory(componentId: ComponentId, offset: number, data: Uint8Array): Promise<void> {
      return logic.writeMemory(componentId, offset, data);
    },
    registerFrameHook(callback: () => void): () => void {
      return logic.registerFrameHook(callback);
    },
    registerFitHandler(handler: () => void): () => void {
      return logic.registerFitHandler(handler);
    },
    fitToView(): void {
      logic.fitToView();
    },

    // Mutations & Actions
    executeCommand(command: SchematicCommand): void {
      logic.executeCommand(command);
    },
    undo(): boolean {
      return logic.undo();
    },
    redo(): boolean {
      return logic.redo();
    },
    placeComponent(
      typeId: ComponentTypeId,
      position?: { readonly x: GridX | number; readonly y: GridY | number },
      placeOptions?: {
        readonly label?: string;
        readonly params?: ComponentParams;
        readonly rotation?: RotationDeg;
        readonly selectPlaced?: boolean;
      },
    ): PlacedComponent | null {
      return logic.placeComponent(typeId, position, placeOptions);
    },
    moveComponents(ids: readonly ComponentId[], dx: number, dy: number): void {
      logic.moveComponents(ids, dx, dy);
    },
    moveComponentsWithRubberBand(ids: readonly ComponentId[], dx: number, dy: number): void {
      logic.moveComponentsWithRubberBand(ids, dx, dy);
    },
    rotateComponents(ids: readonly ComponentId[], deltaDeg?: 90 | -90 | 180 | 270): void {
      logic.rotateComponents(ids, deltaDeg);
    },
    rotateSelectedOrGhost(deltaDeg?: 90 | -90 | 180 | 270): void {
      logic.rotateSelectedOrGhost(deltaDeg);
    },
    duplicateSelected(): readonly PlacedComponent[] {
      return logic.duplicateSelected();
    },
    deleteSelected(): void {
      logic.deleteSelected();
    },
    deleteComponents(ids: readonly ComponentId[]): void {
      logic.deleteComponents(ids);
    },
    updateComponentProps(componentId: ComponentId, patch: ComponentPropsPatch): void {
      logic.updateComponentProps(componentId, patch);
    },
    addWires(wires: readonly WireSegment[]): void {
      logic.addWires(wires);
    },
    commitWireRoute(points: readonly GridPoint[]): void {
      logic.commitWireRoute(points);
    },
    renameProject(title: string): void {
      logic.renameProject(title);
    },
    selectComponent(id: ComponentId, additive = false): void {
      logic.selectComponent(id, additive);
    },
    selectWire(wireId: WireId, additive = false): void {
      logic.selectWire(wireId, additive);
    },
    selectComponents(ids: readonly ComponentId[], wireIds?: readonly WireId[]): void {
      logic.selectComponents(ids, wireIds);
    },
    clearSelection(): void {
      logic.clearSelection();
    },
    enterIcPeek(typeId: ComponentTypeId): void {
      logic.enterIcPeek(typeId);
    },
    exitIcPeek(): void {
      logic.exitIcPeek();
    },
    exitAllIcPeek(): void {
      logic.exitAllIcPeek();
    },

    setToolMode(mode: ToolMode): void {
      logic.setToolMode(mode);
    },
    setGhostRotation(rotation: RotationDeg): void {
      logic.setGhostRotation(rotation);
    },
    armPlacement(typeId: ComponentTypeId | null): void {
      logic.armPlacement(typeId);
    },
    toggleArmPlacement(typeId: ComponentTypeId): void {
      logic.toggleArmPlacement(typeId);
    },
    setPaletteSearchQuery(query: string): void {
      logic.setPaletteSearchQuery(query);
    },
    setCursorGridPos(x: number, y: number): void {
      logic.setCursorGridPos(x, y);
    },
    clearCursorGridPos(): void {
      logic.clearCursorGridPos();
    },
    updatePreferences(patch: Partial<UIPreferences>): void {
      logic.updatePreferences(patch);
    },
    togglePaletteCollapsed(): void {
      logic.togglePaletteCollapsed();
    },
    toggleGridVisible(): void {
      logic.toggleGridVisible();
    },
    toggleSnapToGrid(): void {
      logic.toggleSnapToGrid();
    },
    setZoomPercent(zoomPercent: number): void {
      logic.setZoomPercent(zoomPercent);
    },
    zoomIn(): void {
      logic.zoomIn();
    },
    zoomOut(): void {
      logic.zoomOut();
    },
    resetZoom(): void {
      logic.resetZoom();
    },

    setRunState(running: boolean): Promise<void> {
      return logic.setRunState(running);
    },
    toggleRunPause(): Promise<void> {
      return logic.toggleRunPause();
    },
    stepTick(): Promise<void> {
      return logic.stepTick();
    },
    stepClockEdge(maxActiveTicksBudget?: number): Promise<StepClockEdgeResult> {
      return logic.stepClockEdge(maxActiveTicksBudget);
    },
    reset(): Promise<void> {
      return logic.reset();
    },
    setTargetHz(hz: number): Promise<void> {
      return logic.setTargetHz(hz);
    },
    pressButton(componentId: ComponentId): void {
      logic.pressButton(componentId);
    },
    releaseButton(componentId: ComponentId): void {
      logic.releaseButton(componentId);
    },
    releaseAllButtons(): void {
      logic.releaseAllButtons();
    },
    toggleSwitch(componentId: ComponentId): void {
      logic.toggleSwitch(componentId);
    },
    pokeByteInput(componentId: ComponentId, value: number): void {
      logic.pokeByteInput(componentId, value);
    },
    stepByteInput(componentId: ComponentId, delta: 1 | -1): void {
      logic.stepByteInput(componentId, delta);
    },

    saveActiveProject(overrideBackend?: StorageBackend): Promise<boolean> {
      return logic.saveActiveProject(overrideBackend);
    },
    openProjectManagerModal(): Promise<void> {
      return logic.openProjectManagerModal();
    },
    openPackageIcModal(): void {
      logic.openPackageIcModal();
    },
    openMemoryDetail(componentId: ComponentId): void {
      logic.openMemoryDetail(componentId);
    },
    closeModal(): void {
      logic.closeModal();
    },
    clearModalError(): void {
      logic.clearModalError();
    },
    setProjectManagerTab(tab: ProjectManagerTab): void {
      logic.setProjectManagerTab(tab);
    },
    loadSamplesManifest(options?: { readonly force?: boolean }): Promise<void> {
      return logic.loadSamplesManifest(options);
    },
    retryLoadSamplesManifest(): Promise<void> {
      return logic.retryLoadSamplesManifest();
    },
    requestLoadSample(sample: SampleCatalogEntry): Promise<void> {
      return logic.requestLoadSample(sample);
    },
    refreshProjectsList(): Promise<void> {
      return logic.refreshProjectsList();
    },
    setPreferredBackend(backend: StorageBackend): void {
      logic.setPreferredBackend(backend);
    },
    requestNewBlankProject(): Promise<void> {
      return logic.requestNewBlankProject();
    },
    requestOpenProject(id: string, backend: StorageBackend): Promise<void> {
      return logic.requestOpenProject(id, backend);
    },
    requestImportBundle(jsonText: string, targetBackend?: StorageBackend): Promise<void> {
      return logic.requestImportBundle(jsonText, targetBackend);
    },
    resolvePendingUnsavedAction(choice: 'save' | 'discard' | 'cancel'): Promise<void> {
      return logic.resolvePendingUnsavedAction(choice);
    },
    renameStoredProject(id: string, backend: StorageBackend, title: string): Promise<boolean> {
      return logic.renameStoredProject(id, backend, title);
    },
    duplicateStoredProject(id: string, backend: StorageBackend): Promise<boolean> {
      return logic.duplicateStoredProject(id, backend);
    },
    requestDeleteProject(summary: ProjectSummary): void {
      logic.requestDeleteProject(summary);
    },
    confirmDeleteProject(): Promise<void> {
      return logic.confirmDeleteProject();
    },
    cancelDeleteProject(): void {
      logic.cancelDeleteProject();
    },
    exportProjectBundle(
      id?: string,
      backend?: StorageBackend,
    ): Promise<ExportDownloadPayload | null> {
      return logic.exportProjectBundle(id, backend);
    },
    setPackageIcName(name: string): void {
      logic.setPackageIcName(name);
    },
    confirmPackageIc(): boolean {
      return logic.confirmPackageIc();
    },
    switchAndSaveToIndexedDb(): Promise<boolean> {
      return logic.switchAndSaveToIndexedDb();
    },
    exportQuotaFallbackBundle(): ExportDownloadPayload {
      return logic.exportQuotaFallbackBundle();
    },

    handleKeyDown(ev: ShortcutKeyEvent): ShortcutHandleResult {
      return logic.handleKeyDown(ev);
    },
    handleKeyUp(ev: ShortcutKeyEvent): ShortcutHandleResult {
      return logic.handleKeyUp(ev);
    },
    handleWindowBlur(): void {
      logic.handleWindowBlur();
    },
  };
}

export type WorkspaceStore = ReturnType<typeof createWorkspaceStore>;
