import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LED_COLOR_TOKENS,
  MAX_NOTE_TEXT_LENGTH,
  PALETTE_CATEGORY_ORDER,
  asComponentId,
  asGridX,
  asGridY,
  asWireId,
  createEmptyProject,
  encodeBase64,
  encodeMemoryChunks,
  normalizeCustomIcTypeId,
} from '../../core';
import {
  type ProjectStorageService,
  type SampleCatalogEntry,
  type SampleFetchFn,
  type SampleManifestV1,
  type StorageLike,
  createProjectStorageService,
  exportProjectBundle,
} from '../../storage';
import { MemoryIDBFactory } from '../../storage/storageTestHelpers';
import { SIM_STATUS_PAUSED, SIM_STATUS_RUNNING, SimulationClient } from '../../worker';
import appSvelteRaw from '../App.svelte?raw';
import partsPaletteSvelteRaw from '../components/PartsPalette.svelte?raw';
import pixiCanvasSvelteRaw from '../components/PixiCanvas.svelte?raw';
import propertyInspectorSvelteRaw from '../components/PropertyInspector.svelte?raw';
import schematicViewportSvelteRaw from '../components/SchematicViewport.svelte?raw';
import statusStripSvelteRaw from '../components/StatusStrip.svelte?raw';
import topBarSvelteRaw from '../components/TopBar.svelte?raw';
import memoryDetailModalSvelteRaw from '../modals/MemoryDetailModal.svelte?raw';
import noteEditorModalSvelteRaw from '../modals/NoteEditorModal.svelte?raw';
import projectManagerModalSvelteRaw from '../modals/ProjectManagerModal.svelte?raw';
import { createWorkspaceStore } from './workspace.svelte';
import {
  type ExportDownloadPayload,
  type RafScheduler,
  type WorkspaceLogic,
  createWorkspaceLogic,
  formatBytes,
  formatFrequencyHz,
  formatFrequencyMilliHz,
  formatTickCount,
} from './workspaceLogic';

class InMemoryStorage implements StorageLike {
  private readonly map = new Map<string, string>();
  maxBytes: number;

  constructor(maxBytes = Number.POSITIVE_INFINITY) {
    this.maxBytes = maxBytes;
  }

  get length(): number {
    return this.map.size;
  }

  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    const encoder = new TextEncoder();
    let total = 0;
    for (const [k, v] of this.map.entries()) {
      if (k === key) continue;
      total += encoder.encode(k).byteLength + encoder.encode(v).byteLength;
    }
    total += encoder.encode(key).byteLength + encoder.encode(value).byteLength;
    if (total > this.maxBytes) {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    }
    this.map.set(key, value);
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }
}

class MockRafScheduler implements RafScheduler {
  private nextId = 1;
  private readonly callbacks = new Map<number, (timestampMs: number) => void>();

  requestFrame(callback: (timestampMs: number) => void): number {
    const id = this.nextId++;
    this.callbacks.set(id, callback);
    return id;
  }

  cancelFrame(handle: number): void {
    this.callbacks.delete(handle);
  }

  flushNext(timestampMs = 16): void {
    const first = this.callbacks.entries().next();
    if (first.done) return;
    const [id, cb] = first.value;
    this.callbacks.delete(id);
    cb(timestampMs);
  }

  pendingCount(): number {
    return this.callbacks.size;
  }
}

function createTestWorkspace(options?: {
  localStorageMaxBytes?: number;
  onDownloadBundle?: (payload: ExportDownloadPayload) => void;
  withIndexedDb?: boolean;
  fetchFn?: SampleFetchFn;
}) {
  const memStorage = new InMemoryStorage(options?.localStorageMaxBytes ?? Number.POSITIVE_INFINITY);
  const idbFactory = options?.withIndexedDb === false ? null : new MemoryIDBFactory();
  let idSeq = 1;
  let timeSeq = 1;
  const raf = new MockRafScheduler();
  const storageService: ProjectStorageService = createProjectStorageService({
    localStorage: memStorage,
    idbFactory,
    now: () => `2026-11-22T20:00:${String(timeSeq++).padStart(2, '0')}Z`,
    generateId: () => `id-${idSeq++}`,
  });

  storageService.savePreferences({
    gridVisible: true,
    snapToGrid: true,
    paletteCollapsed: false,
    zoomPercent: 100,
    pinnedEnabled: true,
  });
  const simClient = new SimulationClient({
    strictIsolation: false,
    initialMaxNodes: 128,
    ringCapacity: 64,
  });

  const logic = createWorkspaceLogic({
    simClient,
    storageService,
    rafScheduler: raf,
    now: () => `2026-11-22T20:00:${String(timeSeq++).padStart(2, '0')}Z`,
    generateId: () => `id-${idSeq++}`,
    ...(options?.onDownloadBundle !== undefined
      ? { onDownloadBundle: options.onDownloadBundle }
      : {}),
    ...(options?.fetchFn !== undefined ? { fetchFn: options.fetchFn } : {}),
  });

  return { logic, memStorage, raf, storageService, simClient };
}

describe('workspaceLogic (Option A headless controller)', () => {
  const disposables: WorkspaceLogic[] = [];

  beforeEach(() => {
    vi.stubGlobal('crossOriginIsolated', false);
    vi.stubGlobal('isSecureContext', true);
  });

  afterEach(() => {
    while (disposables.length > 0) {
      disposables.pop()?.dispose();
    }
    vi.unstubAllGlobals();
  });

  it('tracks exact isDirty across edits, undo, redo, and save', async () => {
    const { logic } = createTestWorkspace();
    disposables.push(logic);
    await logic.init();

    expect(logic.isDirty).toBe(false);
    expect(logic.canUndo).toBe(false);
    expect(logic.canRedo).toBe(false);

    const placed = logic.placeComponent('gate_not', { x: 2, y: 2 });
    expect(placed).not.toBeNull();
    expect(logic.isDirty).toBe(true);
    expect(logic.canUndo).toBe(true);

    expect(logic.undo()).toBe(true);
    expect(logic.isDirty).toBe(false);
    expect(logic.canRedo).toBe(true);

    expect(logic.redo()).toBe(true);
    expect(logic.isDirty).toBe(true);

    const saved = await logic.saveActiveProject();
    expect(saved).toBe(true);
    expect(logic.isDirty).toBe(false);
    expect(logic.lastSavedAt).not.toBeNull();
  });

  it('live-simulates wired switch -> not -> led, preserves state on hot-reload, and computes COMP-010 tokens', async () => {
    const { logic } = createTestWorkspace();
    disposables.push(logic);
    await logic.init();

    const sw = logic.placeComponent('io_switch', { x: 2, y: 2 });
    const inv = logic.placeComponent('gate_not', { x: 6, y: 2 });
    const led = logic.placeComponent('io_led', { x: 10, y: 2 }, { params: { color: 'green' } });
    expect(sw && inv && led).toBeTruthy();
    if (!sw || !inv || !led) return;

    // Wire sw.out (4,3) -> inv.in (6,3), inv.out (8,3) -> led.in (10,3)
    logic.addWires([
      {
        id: asWireId('w1'),
        x1: asGridX(4),
        y1: asGridY(3),
        x2: asGridX(6),
        y2: asGridY(3),
        bitWidth: 1,
      },
      {
        id: asWireId('w2'),
        x1: asGridX(8),
        y1: asGridY(3),
        x2: asGridX(10),
        y2: asGridY(3),
        bitWidth: 1,
      },
    ]);
    await logic.waitForWorkerSync();

    // Switch starts 0 -> NOT outputs 1 after 1 tick
    await logic.stepTick();
    expect(logic.getLedVisualState(led)).toEqual({
      level: 1,
      color: 'green',
      hex: LED_COLOR_TOKENS.green.lit,
    });

    // Toggle switch to 1 -> NOT outputs 0 after 1 tick
    logic.toggleSwitch(sw.id);
    await logic.stepTick();
    expect(logic.getLedVisualState(led)).toEqual({
      level: 0,
      color: 'green',
      hex: LED_COLOR_TOKENS.green.unlit,
    });

    // Add unrelated component (hot-reload preserveState) -> switch remains 1 and LED stays 0
    logic.placeComponent('gate_and', { x: 2, y: 10 });
    await logic.waitForWorkerSync();
    expect(logic.getComponentPinStates(sw.id).out).toBe(1);
    expect(logic.getLedVisualState(led).level).toBe(0);
  });

  it('blocks multi-driver contention upload while preserving prior valid netlist and recovers on undo', async () => {
    const { logic } = createTestWorkspace();
    disposables.push(logic);
    await logic.init();

    const sw1 = logic.placeComponent('io_switch', { x: 2, y: 2 });
    const sw2 = logic.placeComponent('io_switch', { x: 2, y: 6 });
    expect(sw1 && sw2).toBeTruthy();
    if (!sw1 || !sw2) return;

    await logic.waitForWorkerSync();
    const validGenBefore = logic.telemetry.appliedNetlistGen;
    expect(logic.hasCompileErrors).toBe(false);

    // Short sw1.out (4,3) to sw2.out (4,7)
    logic.addWires([
      {
        id: asWireId('w-short-v'),
        x1: asGridX(4),
        y1: asGridY(3),
        x2: asGridX(4),
        y2: asGridY(7),
        bitWidth: 1,
      },
    ]);
    await logic.waitForWorkerSync();

    expect(logic.hasCompileErrors).toBe(true);
    expect(logic.compileDiagnostics.some((d) => d.code === 'MULTI_DRIVER_CONTENTION')).toBe(true);
    expect(logic.telemetry.appliedNetlistGen).toBe(validGenBefore);

    // Undo restores valid netlist
    logic.undo();
    await logic.waitForWorkerSync();
    expect(logic.hasCompileErrors).toBe(false);
    expect(logic.telemetry.appliedNetlistGen).toBeGreaterThan(validGenBefore);
  });

  it('auto-pauses running simulation on reset() and clears momentary buttons on blur or delete', async () => {
    const { logic, raf } = createTestWorkspace();
    disposables.push(logic);
    await logic.init();

    const btn = logic.placeComponent('io_button', { x: 2, y: 2 });
    expect(btn).not.toBeNull();
    if (!btn) return;
    await logic.waitForWorkerSync();

    await logic.setRunState(true);
    expect(logic.isRunning).toBe(true);
    expect(logic.simStatus).toBe(SIM_STATUS_RUNNING);

    await logic.reset();
    expect(logic.isRunning).toBe(false);
    expect(logic.simStatus).toBe(SIM_STATUS_PAUSED);
    expect(logic.telemetry.tick).toBe(0n);

    // Momentary button press + blur safety
    logic.pressButton(btn.id);
    expect(logic.heldButtons.has(btn.id)).toBe(true);
    expect(logic.getComponentPinStates(btn.id).out).toBe(1);

    logic.handleWindowBlur();
    expect(logic.heldButtons.size).toBe(0);
    expect(logic.getComponentPinStates(btn.id).out).toBe(0);

    // Hold button then delete -> releases cleanly
    logic.pressButton(btn.id);
    expect(logic.heldButtons.has(btn.id)).toBe(true);
    logic.selectComponent(btn.id);
    logic.deleteSelected();
    await logic.waitForWorkerSync();
    expect(logic.heldButtons.size).toBe(0);

    // rAF polling does not notify when nothing changed
    let notifications = 0;
    const unsub = logic.subscribe(() => {
      notifications += 1;
    });
    raf.flushNext(32);
    expect(notifications).toBe(0);
    unsub();
  });

  it('validates io_clock halfPeriodTicks >= 1 and packages valid Custom ICs via Modal 03B', async () => {
    const { logic } = createTestWorkspace();
    disposables.push(logic);
    await logic.init();

    const clk = logic.placeComponent('io_clock', { x: 2, y: 2 });
    expect(clk).not.toBeNull();
    if (!clk) return;

    logic.updateComponentProps(clk.id, { params: { halfPeriodTicks: 0 } });
    expect(
      logic.activeProject.schematic.components.find((c) => c.id === clk.id)?.params.halfPeriodTicks,
    ).toBe(10);

    logic.updateComponentProps(clk.id, { params: { halfPeriodTicks: 4 } });
    expect(
      logic.activeProject.schematic.components.find((c) => c.id === clk.id)?.params.halfPeriodTicks,
    ).toBe(4);

    // Package IC validation on circuit with port_input & port_output
    logic.deleteComponents([clk.id]);
    const pIn = logic.placeComponent('port_input', { x: 2, y: 2 }, { label: 'a' });
    const inv = logic.placeComponent('gate_not', { x: 6, y: 2 });
    const pOut = logic.placeComponent('port_output', { x: 10, y: 2 }, { label: 'y' });
    expect(pIn && inv && pOut).toBeTruthy();

    logic.addWires([
      {
        id: asWireId('w-a'),
        x1: asGridX(4),
        y1: asGridY(3),
        x2: asGridX(6),
        y2: asGridY(3),
        bitWidth: 1,
      },
      {
        id: asWireId('w-y'),
        x1: asGridX(8),
        y1: asGridY(3),
        x2: asGridX(10),
        y2: asGridY(3),
        bitWidth: 1,
      },
    ]);

    logic.openPackageIcModal();
    expect(logic.activeModal).toBe('package-ic');
    expect(logic.packageValidation.ok).toBe(false); // Name missing

    logic.setPackageIcName('Inverter Buffer');
    expect(logic.packageValidation.derivedTypeId).toBe('custom_inverter_buffer');
    expect(logic.packageValidation.ok).toBe(true);

    expect(logic.confirmPackageIc()).toBe(true);
    expect(logic.activeModal).toBe('none');
    expect(logic.activeProject.customIcs).toHaveLength(1);
    expect(logic.filteredCatalog.some((d) => d.typeId === 'custom_inverter_buffer')).toBe(true);
  });

  it('surfaces IndexedDB save errors via statusNotice and modalError while preserving dirty edits and .json bundle export', async () => {
    const downloads: ExportDownloadPayload[] = [];
    const { logic } = createTestWorkspace({
      withIndexedDb: false,
      onDownloadBundle: (payload) => downloads.push(payload),
    });
    disposables.push(logic);
    await logic.init();

    for (let i = 0; i < 6; i++) {
      logic.placeComponent('gate_nand', { x: 2, y: 2 + i * 4 });
    }

    expect(logic.activeModal).toBe('none');
    const ok = await logic.saveActiveProject();
    expect(ok).toBe(false);
    expect(logic.modalError).toContain('IndexedDB');
    expect(logic.statusNotice).toEqual({
      tone: 'warn',
      text: 'Save failed (IndexedDB error)',
      title: expect.stringContaining('IndexedDB'),
    });
    expect(logic.isDirty).toBe(true);
    expect(logic.activeProject.schematic.components).toHaveLength(6);

    const exported = await logic.exportProjectBundle();
    expect(downloads).toHaveLength(1);
    expect(exported?.jsonText).toContain('circuits-project-bundle');
    expect(logic.statusNotice?.tone).toBe('warn');
  });

  it('clears save-failure statusNotice on subsequent successful save and suppresses statusNotice when modal is open', async () => {
    const { logic, storageService } = createTestWorkspace();
    disposables.push(logic);
    await logic.init();

    logic.placeComponent('gate_and', { x: 2, y: 2 });
    const saveSpy = vi
      .spyOn(storageService, 'saveProject')
      .mockRejectedValueOnce(new Error('Simulated IDB write failure'));

    expect(logic.activeModal).toBe('none');
    expect(await logic.saveActiveProject()).toBe(false);
    expect(logic.statusNotice).toEqual({
      tone: 'warn',
      text: 'Save failed (IndexedDB error)',
      title: 'Simulated IDB write failure',
    });
    expect(logic.modalError).toBe('Simulated IDB write failure');
    expect(logic.isDirty).toBe(true);

    saveSpy.mockRestore();
    expect(await logic.saveActiveProject()).toBe(true);
    expect(logic.statusNotice).toBeNull();
    expect(logic.modalError).toBeNull();
    expect(logic.isDirty).toBe(false);

    // Canvas export error with activeModal === 'none' surfaces warning statusNotice
    expect(await logic.exportProjectBundle('non-existent-id')).toBeNull();
    expect(logic.statusNotice).toEqual({
      tone: 'warn',
      text: 'Export failed',
      title: expect.stringContaining('non-existent-id'),
    });

    // Save error while Project Manager modal is open uses modalError without leaking into statusNotice
    await logic.openProjectManagerModal();
    expect(logic.activeModal).toBe('project-manager');
    logic.placeComponent('gate_or', { x: 8, y: 2 });
    vi.spyOn(storageService, 'saveProject').mockRejectedValueOnce(
      new Error('Modal save IDB failure'),
    );
    expect(await logic.saveActiveProject()).toBe(false);
    expect(logic.modalError).toBe('Modal save IDB failure');
    expect(logic.statusNotice).toBeNull();
  });

  it('guards Project Manager (03A) unsaved edits and enforces keyboard focus guards', async () => {
    const { logic } = createTestWorkspace();
    disposables.push(logic);
    await logic.init();

    // Focus guard: ignore canvas shortcuts inside <input> except Escape
    logic.setPaletteSearchQuery('nand');
    const blockedInInput = logic.handleKeyDown({
      key: 'w',
      targetTagName: 'INPUT',
    });
    expect(blockedInInput.handled).toBe(false);
    expect(logic.toolMode).toBe('select');

    const escInInput = logic.handleKeyDown({
      key: 'Escape',
      targetTagName: 'INPUT',
    });
    expect(escInInput.handled).toBe(true);
    expect(logic.paletteSearchQuery).toBe('');

    // Normal canvas shortcuts work
    logic.handleKeyDown({ key: 'w', targetTagName: 'DIV' });
    expect(logic.toolMode).toBe('wire');

    logic.handleKeyDown({ key: ' ', code: 'Space', targetTagName: 'DIV' });
    expect(logic.effectiveToolMode).toBe('pan');
    logic.handleKeyUp({ key: ' ', code: 'Space', targetTagName: 'DIV' });
    expect(logic.effectiveToolMode).toBe('wire');

    // Place a gate to make dirty, then open Modal 03A and test unsaved guard
    const gate = logic.placeComponent('gate_or', { x: 2, y: 2 });
    expect(gate).not.toBeNull();
    await logic.openProjectManagerModal();
    expect(logic.activeModal).toBe('project-manager');

    await logic.requestNewBlankProject();
    expect(logic.pendingUnsavedAction?.type).toBe('new-blank');

    await logic.resolvePendingUnsavedAction('cancel');
    expect(logic.pendingUnsavedAction).toBeNull();
    expect(logic.activeProject.schematic.components).toHaveLength(1);

    await logic.requestNewBlankProject();
    await logic.resolvePendingUnsavedAction('discard');
    expect(logic.activeProject.schematic.components).toHaveLength(0);
    expect(logic.isDirty).toBe(false);
  });

  it('formats frequencies, tick counts, and byte sizes deterministically', () => {
    expect(formatFrequencyHz(0)).toBe('0 Hz');
    expect(formatFrequencyHz(250)).toBe('250 Hz');
    expect(formatFrequencyHz(2500)).toBe('2.50 kHz');
    expect(formatFrequencyHz(2_400_000)).toBe('2.40 MHz');
    expect(formatFrequencyHz(1_000_000_000)).toBe('1.00 GHz');
    expect(formatFrequencyHz(2_500_000_000)).toBe('2.50 GHz');
    expect(formatFrequencyMilliHz(0n)).toBe('0 Hz');
    expect(formatFrequencyMilliHz(1500_000n)).toBe('1.50 kHz');
    expect(formatFrequencyMilliHz(2_400_000_000n)).toBe('2.40 MHz');
    expect(formatFrequencyMilliHz(1_000_000_000_000n)).toBe('1.00 GHz');
    expect(formatFrequencyMilliHz(2_500_000_000_000n)).toBe('2.50 GHz');
    expect(formatTickCount(-5n)).toBe('0');
    expect(formatTickCount(0n)).toBe('0');
    expect(formatTickCount(14_820_412n)).toBe('14,820,412');
    expect(formatTickCount(999_999_999_999n)).toBe('999,999,999,999');
    expect(formatTickCount(1_000_000_000_000n)).toBe('1.00T');
    expect(formatTickCount(2_500_000_000_000n)).toBe('2.50T');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.00 MB');
  });

  it('initializes with a pre-existing ProjectDocument cleanly', async () => {
    const initial = createEmptyProject('proj-custom', 'Custom Init');
    const logic = createWorkspaceLogic({
      initialProject: initial,
      autoStartPolling: false,
      simClient: new SimulationClient({
        strictIsolation: false,
        initialMaxNodes: 64,
        ringCapacity: 64,
      }),
    });
    disposables.push(logic);
    await logic.init();
    expect(logic.activeProject.id).toBe('proj-custom');
    expect(logic.activeProject.title).toBe('Custom Init');
    expect(logic.isDirty).toBe(false);
  });

  it('supports stepClockEdge, duplicateSelected, rotateSelectedOrGhost, and preference toggles', async () => {
    const { logic } = createTestWorkspace();
    disposables.push(logic);
    await logic.init();

    const clk = logic.placeComponent(
      'io_clock',
      { x: 2, y: 2 },
      { params: { halfPeriodTicks: 5 } },
    );
    expect(clk).not.toBeNull();
    if (!clk) return;
    await logic.waitForWorkerSync();

    await logic.stepClockEdge();
    expect(logic.telemetry.tick).toBe(5n);
    expect(logic.getComponentPinStates(clk.id).out).toBe(1);

    // Duplicate selected component
    logic.selectComponent(clk.id);
    const dupes = logic.duplicateSelected();
    expect(dupes).toHaveLength(1);
    expect(logic.activeProject.schematic.components).toHaveLength(2);

    // Rotate selection vs ghost
    logic.rotateSelectedOrGhost(90);
    expect(logic.selectedComponents[0]?.rotation).toBe(90);
    logic.clearSelection();
    logic.rotateSelectedOrGhost(90);
    expect(logic.ghostRotation).toBe(90);

    // Preferences toggles & zoom clamping
    logic.toggleGridVisible();
    expect(logic.preferences.gridVisible).toBe(false);
    logic.toggleSnapToGrid();
    expect(logic.preferences.snapToGrid).toBe(false);
    logic.togglePaletteCollapsed();
    expect(logic.preferences.paletteCollapsed).toBe(true);
    logic.setZoomPercent(999);
    expect(logic.preferences.zoomPercent).toBe(400);
    logic.setZoomPercent(0);
    expect(logic.preferences.zoomPercent).toBe(1);
    logic.setZoomPercent(10);
    expect(logic.preferences.zoomPercent).toBe(10);
    logic.resetZoom();
    expect(logic.preferences.zoomPercent).toBe(100);

    // Adaptive zoom stepping down to 1% and back up, plus off-stop snapping & Ctrl+ +/- shortcuts
    const downSteps: number[] = [];
    for (let i = 0; i < 10; i++) {
      logic.zoomOut();
      downSteps.push(logic.preferences.zoomPercent);
    }
    expect(downSteps).toEqual([75, 50, 25, 20, 15, 10, 5, 2, 1, 1]);

    const upSteps: number[] = [];
    for (let i = 0; i < 9; i++) {
      logic.zoomIn();
      upSteps.push(logic.preferences.zoomPercent);
    }
    expect(upSteps).toEqual([2, 5, 10, 15, 20, 25, 50, 75, 100]);

    logic.setZoomPercent(30);
    logic.zoomOut();
    expect(logic.preferences.zoomPercent).toBe(25);
    logic.setZoomPercent(30);
    logic.zoomIn();
    expect(logic.preferences.zoomPercent).toBe(50);

    logic.setZoomPercent(25);
    logic.handleKeyDown({
      key: '-',
      ctrlKey: true,
      shiftKey: false,
      altKey: false,
      metaKey: false,
    });
    expect(logic.preferences.zoomPercent).toBe(20);
    logic.handleKeyDown({
      key: '=',
      ctrlKey: true,
      shiftKey: false,
      altKey: false,
      metaKey: false,
    });
    expect(logic.preferences.zoomPercent).toBe(25);
  });

  it('supports project rename, duplicate, delete, and bundle export/import in IndexedDB', async () => {
    const { logic } = createTestWorkspace();
    disposables.push(logic);
    await logic.init();

    logic.renameProject('Adder Demo');
    logic.placeComponent('gate_xor', { x: 2, y: 2 });
    expect(await logic.saveActiveProject()).toBe(true);

    await logic.openProjectManagerModal();
    expect(logic.projectsList).toHaveLength(1);

    const first = logic.projectsList[0];
    expect(first).toBeDefined();
    if (!first) return;

    expect(await logic.duplicateStoredProject(first.id)).toBe(true);
    expect(logic.projectsList).toHaveLength(2);

    expect(await logic.renameStoredProject(first.id, 'Adder Renamed')).toBe(true);
    expect(logic.activeProject.title).toBe('Adder Renamed');

    const exported = await logic.exportProjectBundle();
    expect(exported).not.toBeNull();
    if (!exported) return;

    const target = logic.projectsList.find((p) => p.id !== first.id);
    expect(target).toBeDefined();
    if (!target) return;

    logic.requestDeleteProject(target);
    expect(logic.pendingDeleteTarget?.id).toBe(target.id);
    await logic.confirmDeleteProject();
    expect(logic.projectsList).toHaveLength(1);

    await logic.requestImportBundle(exported.jsonText);
    expect(logic.activeModal).toBe('none');
    expect(logic.activeProject.title).toBe('Adder Renamed (Imported)');
  });

  it('wraps workspaceLogic safely via Svelte 5 createWorkspaceStore in Node environment', async () => {
    const store = createWorkspaceStore({
      autoStartPolling: false,
      simClient: new SimulationClient({
        strictIsolation: false,
        initialMaxNodes: 64,
        ringCapacity: 64,
      }),
    });
    try {
      await store.init();
      const revBefore = store.revision;
      store.placeComponent('gate_and', { x: 2, y: 2 });
      expect(store.revision).toBeGreaterThan(revBefore);
      expect(store.project.schematic.components).toHaveLength(1);
    } finally {
      store.dispose();
    }
  });

  it('guards post-await mutations and notifications after dispose() across async persistence methods', async () => {
    const { logic, storageService } = createTestWorkspace({
      withIndexedDb: true,
    });
    disposables.push(logic);
    await logic.init();

    const initialId = logic.activeProject.id;
    let notificationsAfterDispose = 0;
    logic.subscribe(() => {
      notificationsAfterDispose += 1;
    });

    // 1e: dispose while requestOpenProject is awaiting loadProject
    let resolveLoad!: (value: Awaited<ReturnType<typeof storageService.loadProject>>) => void;
    const deferredLoad = new Promise<Awaited<ReturnType<typeof storageService.loadProject>>>(
      (resolve) => {
        resolveLoad = resolve;
      },
    );
    vi.spyOn(storageService, 'loadProject').mockReturnValueOnce(deferredLoad);

    const openPromise = logic.requestOpenProject('other-id');
    notificationsAfterDispose = 0;
    logic.dispose();

    const otherProject = createEmptyProject('other-id', 'Other Project', '2026-11-22T20:05:00Z');
    resolveLoad(otherProject);
    await openPromise;

    expect(logic.activeProject.id).toBe(initialId);
    expect(logic.activeModal).toBe('none');
    expect(notificationsAfterDispose).toBe(0);

    // 1f: dispose while saveActiveProject is awaiting saveProject (error path)
    const { logic: logic2, storageService: storage2 } = createTestWorkspace({
      withIndexedDb: true,
    });
    disposables.push(logic2);
    await logic2.init();

    let notifications2 = 0;
    logic2.subscribe(() => {
      notifications2 += 1;
    });

    let rejectSave!: (reason?: unknown) => void;
    const deferredSave = new Promise<Awaited<ReturnType<typeof storage2.saveProject>>>(
      (_resolve, reject) => {
        rejectSave = reject;
      },
    );
    vi.spyOn(storage2, 'saveProject').mockReturnValueOnce(deferredSave);

    const savePromise = logic2.saveActiveProject();
    notifications2 = 0;
    logic2.dispose();

    rejectSave(new Error('IndexedDB write aborted'));
    expect(await savePromise).toBe(false);
    expect(logic2.activeModal).toBe('none');
    expect(logic2.lastSavedAt).toBeNull();
    expect(notifications2).toBe(0);

    // dispose during renameStoredProject
    const { logic: logic3, storageService: storage3 } = createTestWorkspace({
      withIndexedDb: true,
    });
    disposables.push(logic3);
    await logic3.init();
    let notifications3 = 0;
    logic3.subscribe(() => {
      notifications3 += 1;
    });
    let resolveRename!: (value: Awaited<ReturnType<typeof storage3.renameProject>>) => void;
    vi.spyOn(storage3, 'renameProject').mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRename = resolve;
      }),
    );
    const renamePromise = logic3.renameStoredProject(logic3.activeProject.id, 'Should Not Apply');
    notifications3 = 0;
    logic3.dispose();
    resolveRename({
      ...logic3.activeProject,
      title: 'Should Not Apply',
    });
    expect(await renamePromise).toBe(false);
    expect(logic3.activeProject.title).not.toBe('Should Not Apply');
    expect(notifications3).toBe(0);
  });

  it('tracks wireNodes/junctionPoints, commits split wire routes, rubber-bands moves, and duplicates internal/standalone wires', async () => {
    const pt = (x: number, y: number) => ({ x: asGridX(x), y: asGridY(y) });
    const { logic } = createTestWorkspace();
    disposables.push(logic);
    await logic.init();

    const sw = logic.placeComponent('io_switch', { x: 0, y: 0 }); // out at (2, 1)
    const led1 = logic.placeComponent('io_led', { x: 6, y: 0 }); // in at (6, 1)
    const led2 = logic.placeComponent('io_led', { x: 4, y: 3 }); // in at (4, 4)
    expect(sw).not.toBeNull();
    expect(led1).not.toBeNull();
    expect(led2).not.toBeNull();
    if (!sw || !led1 || !led2) return;

    // 1. Commit straight horizontal route -> wireNodes populated, no junctions
    logic.commitWireRoute([pt(2, 1), pt(6, 1)]);
    expect(logic.activeProject.schematic.wires).toHaveLength(1);
    const firstWire = logic.activeProject.schematic.wires[0];
    expect(firstWire).toBeDefined();
    if (!firstWire) return;
    expect(logic.lastValidWireNodes.get(firstWire.id)).toBe(logic.getComponentPinNodes(sw.id)?.out);
    expect(logic.lastValidJunctionPoints).toHaveLength(0);

    // 2. Commit T-junction branch -> splits horizontal wire at (4, 1) and emits junction point
    logic.commitWireRoute([pt(4, 1), pt(4, 4)]);
    expect(logic.activeProject.schematic.wires).toHaveLength(3);
    expect(logic.lastValidJunctionPoints).toEqual([
      {
        x: 4,
        y: 1,
        nodeId: logic.getComponentPinNodes(sw.id)?.out,
      },
    ]);

    // 3. selectWire (single & additive)
    const w0 = logic.activeProject.schematic.wires[0];
    const w1 = logic.activeProject.schematic.wires[1];
    expect(w0 && w1).toBeTruthy();
    if (!w0 || !w1) return;
    logic.selectWire(w0.id);
    expect(logic.selectedComponentIds).toEqual([]);
    expect(logic.selectedWireIds).toEqual([w0.id]);
    expect(logic.inspectorMode).toBe('multi');

    logic.selectWire(w1.id, true);
    expect(logic.selectedWireIds).toEqual([w0.id, w1.id]);
    logic.selectWire(w0.id, true);
    expect(logic.selectedWireIds).toEqual([w1.id]);

    // 4. Undo/Redo of wire split restores exact pre-split wire and junction state
    expect(logic.undo()).toBe(true);
    expect(logic.activeProject.schematic.wires).toHaveLength(1);
    expect(logic.lastValidJunctionPoints).toHaveLength(0);
    expect(logic.redo()).toBe(true);
    expect(logic.activeProject.schematic.wires).toHaveLength(3);
    expect(logic.lastValidJunctionPoints).toHaveLength(1);

    // 5. Rubber-band move keeps LED1 electrically connected to SW across Undo/Redo
    logic.moveComponentsWithRubberBand([led1.id], 0, 2);
    const movedLed1 = logic.activeProject.schematic.components.find((c) => c.id === led1.id);
    expect(movedLed1?.y).toBe(2);
    expect(logic.getComponentPinNodes(led1.id)?.in).toBe(logic.getComponentPinNodes(sw.id)?.out);

    expect(logic.undo()).toBe(true);
    expect(logic.activeProject.schematic.components.find((c) => c.id === led1.id)?.y).toBe(0);
    expect(logic.getComponentPinNodes(led1.id)?.in).toBe(logic.getComponentPinNodes(sw.id)?.out);
    expect(logic.redo()).toBe(true);
    expect(logic.activeProject.schematic.components.find((c) => c.id === led1.id)?.y).toBe(2);

    // 6. Add standalone wire & test duplicateSelected() for pure-wire selection and component+internal-wire closure
    logic.addWires([
      {
        id: asWireId('standalone-w'),
        x1: asGridX(10),
        y1: asGridY(10),
        x2: asGridX(12),
        y2: asGridY(10),
        bitWidth: 1,
      },
    ]);
    logic.selectWire(asWireId('standalone-w'));
    const pureWireDupComps = logic.duplicateSelected();
    expect(pureWireDupComps).toHaveLength(0);
    expect(logic.selectedWireIds).toHaveLength(1);
    const dupWire = logic.activeProject.schematic.wires.find(
      (w) => w.id === logic.selectedWireIds[0],
    );
    expect(dupWire).toMatchObject({ x1: 12, y1: 12, x2: 14, y2: 12 });

    // Selecting all 3 components duplicates them (+2, +2) with zero wire cloning or connections (R4)
    const wireCountBeforeGroupDup = logic.activeProject.schematic.wires.length;
    logic.selectComponents([sw.id, led1.id, led2.id]);
    const dupGroup = logic.duplicateSelected();
    expect(dupGroup).toHaveLength(3);
    expect(logic.selectedComponentIds).toHaveLength(3);
    expect(logic.selectedWireIds).toEqual([]);
    expect(logic.activeProject.schematic.wires).toHaveLength(wireCountBeforeGroupDup);
    const [dupSw, dupLed1, dupLed2] = dupGroup;
    expect(dupSw && dupLed1 && dupLed2).toBeTruthy();
    if (dupSw && dupLed1 && dupLed2) {
      expect(logic.getComponentPinNodes(dupSw.id)?.out).not.toBe(
        logic.getComponentPinNodes(dupLed1.id)?.in,
      );
      expect(logic.getComponentPinNodes(dupSw.id)?.out).not.toBe(
        logic.getComponentPinNodes(dupLed2.id)?.in,
      );
      expect(logic.getComponentPinNodes(dupSw.id)?.out).not.toBe(
        logic.getComponentPinNodes(sw.id)?.out,
      );
    }
  });

  it('supports frameHook, fitToView/registerFitHandler, f shortcut, getPendingSwitchLevel, and isButtonHeld', async () => {
    const { logic, raf } = createTestWorkspace();
    disposables.push(logic);
    await logic.init();

    const sw = logic.placeComponent('io_switch', { x: 2, y: 2 });
    const btn = logic.placeComponent('io_button', { x: 6, y: 2 });
    expect(sw && btn).toBeTruthy();
    if (!sw || !btn) return;
    await logic.waitForWorkerSync();

    // Frame hook fires at end of pollTelemetryNow() and stops when unregistered
    let frameHookCalls = 0;
    const unregisterHook = logic.registerFrameHook(() => {
      frameHookCalls += 1;
    });
    logic.pollTelemetryNow();
    expect(frameHookCalls).toBe(1);
    raf.flushNext();
    expect(frameHookCalls).toBe(2);
    unregisterHook();
    logic.pollTelemetryNow();
    expect(frameHookCalls).toBe(2);

    // Optimistic switch & button live queries (before init(), pending switch stays optimistic)
    const { logic: pendingLogic } = createTestWorkspace();
    disposables.push(pendingLogic);
    const pendingSw = pendingLogic.placeComponent('io_switch', { x: 2, y: 2 });
    expect(pendingSw).not.toBeNull();
    if (!pendingSw) return;
    pendingLogic.toggleSwitch(pendingSw.id);
    expect(pendingLogic.getPendingSwitchLevel(pendingSw.id)).toBe(1);
    pendingLogic.toggleSwitch(pendingSw.id);
    expect(pendingLogic.getPendingSwitchLevel(pendingSw.id)).toBe(0);
    await pendingLogic.init();
    expect(pendingLogic.getPendingSwitchLevel(pendingSw.id)).toBeUndefined();

    expect(logic.isButtonHeld(btn.id)).toBe(false);
    logic.pressButton(btn.id);
    expect(logic.isButtonHeld(btn.id)).toBe(true);
    logic.releaseButton(btn.id);
    expect(logic.isButtonHeld(btn.id)).toBe(false);

    // fitToView fallback vs registered handler + 'f' shortcut
    logic.setZoomPercent(200);
    logic.fitToView();
    expect(logic.preferences.zoomPercent).toBe(100);

    const fitSpy = vi.fn();
    const unregisterFit = logic.registerFitHandler(fitSpy);
    const fRes = logic.handleKeyDown({ key: 'f' });
    expect(fRes).toEqual({ handled: true, preventDefault: true });
    expect(fitSpy).toHaveBeenCalledTimes(1);
    unregisterFit();
    logic.setZoomPercent(150);
    logic.fitToView();
    expect(logic.preferences.zoomPercent).toBe(100);
  });

  it('implements Mode A2 read-only subcircuit peek stack, Esc pop, mutation guards, and WorkspaceStore parity', async () => {
    const pt = (x: number, y: number) => ({ x: asGridX(x), y: asGridY(y) });
    const { logic } = createTestWorkspace();
    disposables.push(logic);
    await logic.init();

    // Build and package a Custom IC with an internal T-junction
    const pIn = logic.placeComponent('port_input', { x: 0, y: 0 }, { label: 'A' }); // out at (2, 1)
    const gate = logic.placeComponent('gate_not', { x: 4, y: 0 }); // in at (4, 1), out at (7, 1)
    const pOut = logic.placeComponent('port_output', { x: 9, y: 0 }, { label: 'Y' }); // in at (9, 1)
    expect(pIn && gate && pOut).toBeTruthy();
    if (!pIn || !gate || !pOut) return;

    logic.commitWireRoute([pt(2, 1), pt(4, 1)]);
    logic.commitWireRoute([pt(7, 1), pt(9, 1)]);
    logic.commitWireRoute([pt(8, 1), pt(8, 3)]);
    logic.openPackageIcModal();
    logic.setPackageIcName('InvPeek');
    expect(logic.confirmPackageIc()).toBe(true);
    const icDef = logic.activeProject.customIcs[0];
    expect(icDef).toBeDefined();
    if (!icDef) return;

    // Package a second IC containing the first IC so we can test nested peek depth 2
    logic.selectComponents(
      logic.activeProject.schematic.components.map((c) => c.id),
      logic.activeProject.schematic.wires.map((w) => w.id),
    );
    logic.deleteSelected();
    const placedA = logic.placeComponent(icDef.typeId, { x: 2, y: 2 });
    const pIn2 = logic.placeComponent('port_input', { x: 0, y: 0 }, { label: 'X' });
    const pOut2 = logic.placeComponent('port_output', { x: 10, y: 0 }, { label: 'Z' });
    expect(placedA && pIn2 && pOut2).toBeTruthy();
    logic.openPackageIcModal();
    logic.setPackageIcName('OuterPeek');
    expect(logic.confirmPackageIc()).toBe(true);
    const outerDef = logic.activeProject.customIcs.find((c) => c.name === 'OuterPeek');
    expect(outerDef).toBeDefined();
    if (!outerDef) return;

    const btn = logic.placeComponent('io_button', { x: 14, y: 2 });
    expect(btn).not.toBeNull();
    if (!btn) return;
    logic.pressButton(btn.id);
    logic.armPlacement('gate_and');
    logic.setToolMode('wire');

    const revCountBeforePeek = logic.activeProject.schematic.components.length;
    expect(logic.selectedComponentIds).toEqual([btn.id]);
    logic.enterIcPeek(outerDef.typeId);
    expect(logic.peekIcStack).toEqual([outerDef.typeId]);
    expect(logic.activePeekIc?.typeId).toBe(outerDef.typeId);
    expect(logic.selectedComponentIds).toEqual([]);
    expect(logic.selectedWireIds).toEqual([]);
    expect(logic.inspectorMode).toBe('empty');
    expect(logic.armedComponentTypeId).toBeNull();
    expect(logic.toolMode).toBe('select');
    expect(logic.isButtonHeld(btn.id)).toBe(false);

    // Push nested IC onto peek stack -> verifies T-junction calculation on inner schematic
    logic.enterIcPeek(icDef.typeId);
    expect(logic.peekIcStack).toEqual([outerDef.typeId, icDef.typeId]);
    expect(logic.activePeekIc?.typeId).toBe(icDef.typeId);
    expect(logic.activePeekJunctionPoints).toHaveLength(1);
    expect(logic.activePeekJunctionPoints[0]).toMatchObject({ x: 8, y: 1 });

    // Read-only guards block all schematic mutations, selection, package modal, and editing shortcuts
    logic.openPackageIcModal();
    expect(logic.activeModal).toBe('none');
    logic.selectComponent(btn.id);
    expect(logic.selectedComponentIds).toEqual([]);
    expect(logic.placeComponent('gate_and', { x: 20, y: 20 })).toBeNull();
    logic.moveComponentsWithRubberBand([btn.id], 2, 2);
    logic.rotateSelectedOrGhost(90);
    expect(logic.duplicateSelected()).toEqual([]);
    logic.deleteSelected();
    logic.renameProject('Blocked During Peek');
    expect(logic.undo()).toBe(false);
    expect(logic.redo()).toBe(false);
    expect(logic.confirmPackageIc()).toBe(false);
    logic.pressButton(btn.id);
    expect(logic.isButtonHeld(btn.id)).toBe(false);
    expect(logic.activeProject.schematic.components).toHaveLength(revCountBeforePeek);
    expect(logic.activeProject.title).not.toBe('Blocked During Peek');

    expect(logic.handleKeyDown({ key: 'w' })).toEqual({
      handled: false,
      preventDefault: false,
    });
    expect(logic.handleKeyDown({ key: 'r' })).toEqual({
      handled: false,
      preventDefault: false,
    });
    expect(logic.handleKeyDown({ key: 'Delete' })).toEqual({
      handled: false,
      preventDefault: false,
    });
    expect(logic.handleKeyDown({ key: 'z', ctrlKey: true })).toEqual({
      handled: false,
      preventDefault: false,
    });
    expect(logic.toolMode).toBe('select');

    // Escape pops one level; exitAllIcPeek clears remaining stack
    expect(logic.handleKeyDown({ key: 'Escape' })).toEqual({
      handled: true,
      preventDefault: true,
    });
    expect(logic.peekIcStack).toEqual([outerDef.typeId]);
    logic.enterIcPeek(icDef.typeId);
    logic.exitAllIcPeek();
    expect(logic.peekIcStack).toEqual([]);
    expect(logic.activePeekIc).toBeNull();
    expect(logic.activePeekJunctionPoints).toEqual([]);

    // WorkspaceStore wrapper exposes all M3 properties and methods
    const store = createWorkspaceStore({
      autoStartPolling: false,
      simClient: new SimulationClient({
        strictIsolation: false,
        initialMaxNodes: 64,
        ringCapacity: 64,
      }),
    });
    try {
      await store.init();
      const s1 = store.placeComponent('io_switch', { x: 0, y: 0 });
      const l1 = store.placeComponent('io_led', { x: 4, y: 0 });
      expect(s1 && l1).toBeTruthy();
      if (!s1 || !l1) return;
      store.commitWireRoute([pt(2, 1), pt(4, 1)]);
      expect(store.lastValidWireNodes.size).toBe(1);
      expect(store.lastValidJunctionPoints).toEqual([]);
      store.moveComponentsWithRubberBand([l1.id], 2, 0);
      expect(store.project.schematic.components.find((c) => c.id === l1.id)?.x).toBe(6);
      const wireId = store.project.schematic.wires[0]?.id;
      if (wireId) {
        store.selectWire(wireId);
        expect(store.selectedWireIds).toEqual([wireId]);
      }
      store.toggleSwitch(s1.id);
      expect(store.getPendingSwitchLevel(s1.id)).toBe(1);
      await store.waitForWorkerSync();
      expect(store.getPendingSwitchLevel(s1.id)).toBeUndefined();
      const b1 = store.placeComponent('io_button', { x: 0, y: 4 });
      if (b1) {
        store.pressButton(b1.id);
        expect(store.isButtonHeld(b1.id)).toBe(true);
        store.releaseButton(b1.id);
        expect(store.isButtonHeld(b1.id)).toBe(false);
      }
      const storeFitSpy = vi.fn();
      const unregStoreFit = store.registerFitHandler(storeFitSpy);
      store.fitToView();
      expect(storeFitSpy).toHaveBeenCalledTimes(1);
      unregStoreFit();
    } finally {
      store.dispose();
    }
  });

  it('wires SchematicViewport to PixiCanvas and PropertyInspector Mode A2/A3 without breaking E2E invariants', () => {
    expect(schematicViewportSvelteRaw).toContain("import PixiCanvas from './PixiCanvas.svelte';");
    expect(schematicViewportSvelteRaw).toContain('<PixiCanvas {workspace} />');
    expect(schematicViewportSvelteRaw).not.toContain('CanvasPlaceholderList');
    expect(schematicViewportSvelteRaw).toContain('workspace.fitToView()');
    expect(schematicViewportSvelteRaw).toContain('workspace.exitIcPeek()');
    expect(schematicViewportSvelteRaw).toContain('workspace.exitAllIcPeek()');

    expect(pixiCanvasSvelteRaw).toContain('new PixiSchematicRenderer(');
    expect(pixiCanvasSvelteRaw).toContain('workspace.registerFrameHook(');
    expect(pixiCanvasSvelteRaw).toContain('workspace.registerFitHandler(');
    expect(pixiCanvasSvelteRaw).toContain('renderer.updateLiveSignals(');
    expect(pixiCanvasSvelteRaw).toContain('readOnly: true');

    expect(propertyInspectorSvelteRaw).toContain('Inspect Internal Circuit');
    expect(propertyInspectorSvelteRaw).toContain('workspace.enterIcPeek(selectedComp.typeId)');
    expect(propertyInspectorSvelteRaw).toContain('on the canvas to toggle live.');
    expect(propertyInspectorSvelteRaw).toContain(
      'disabled={totalSelectedCount === 0 || workspace.activePeekIc !== null}',
    );
    expect(propertyInspectorSvelteRaw).toContain('disabled={workspace.activePeekIc !== null}');
    expect(topBarSvelteRaw).toContain(
      'disabled={!workspace.canUndo || workspace.activePeekIc !== null}',
    );
    expect(topBarSvelteRaw).toContain(
      'disabled={!workspace.canRedo || workspace.activePeekIc !== null}',
    );
    expect(partsPaletteSvelteRaw).toContain('disabled={workspace.activePeekIc !== null}');
  });

  it('does not pollute undo history or isDirty on no-op commitWireRoute or nonexistent-ID moveComponentsWithRubberBand', async () => {
    const pt = (x: number, y: number) => ({ x: asGridX(x), y: asGridY(y) });
    const { logic } = createTestWorkspace();
    disposables.push(logic);
    await logic.init();

    logic.placeComponent('io_switch', { x: 0, y: 0 });
    logic.placeComponent('io_led', { x: 6, y: 0 });
    logic.commitWireRoute([pt(2, 1), pt(6, 1)]);
    expect(await logic.saveActiveProject()).toBe(true);
    expect(logic.isDirty).toBe(false);

    const genBefore = logic.netlistGeneration;
    // Duplicate / identical wire route over existing segment is a no-op
    logic.commitWireRoute([pt(2, 1), pt(6, 1)]);
    expect(logic.isDirty).toBe(false);
    expect(logic.netlistGeneration).toBe(genBefore);

    // Subsegment completely overlapped by existing wire is also a no-op
    logic.commitWireRoute([pt(3, 1), pt(5, 1)]);
    expect(logic.isDirty).toBe(false);
    expect(logic.netlistGeneration).toBe(genBefore);

    // Moving nonexistent component IDs with rubber-band is a no-op
    logic.moveComponentsWithRubberBand([asComponentId(99999)], 2, 0);
    expect(logic.isDirty).toBe(false);
    expect(logic.netlistGeneration).toBe(genBefore);

    // Undo after no-op calls reverts the saved wire route, not a phantom no-op entry
    const wireCountBeforeUndo = logic.activeProject.schematic.wires.length;
    expect(logic.undo()).toBe(true);
    expect(logic.activeProject.schematic.wires.length).toBeLessThan(wireCountBeforeUndo);
  });

  it('manages StepClockEdge statusNotice lifecycle, auto-clear triggers, 5000ms timer, and dispose() cleanup', async () => {
    const pt = (x: number, y: number) => ({ x: asGridX(x), y: asGridY(y) });
    vi.useFakeTimers();
    try {
      const { logic } = createTestWorkspace();
      disposables.push(logic);
      expect(logic.simBackend).toBe('uninitialized');
      expect(logic.statusNotice).toBeNull();

      await logic.init();
      expect(logic.simBackend).toBe('degraded-mock');

      // 1. no_clocks sets info notice
      const noClkRes = await logic.stepClockEdge();
      expect(noClkRes).toEqual({ stepOutcome: 'no_clocks', ticksAdvanced: 0n });
      expect(logic.statusNotice).toEqual({
        tone: 'info',
        text: 'Edge: no clocks',
        title: 'Step Next Clock Edge skipped: netlist contains no io_clock component.',
      });

      // Clear via stepTick()
      await logic.stepTick();
      expect(logic.statusNotice).toBeNull();

      // Clear via setRunState(true) and toggleRunPause() (when shouldRun === true)
      await logic.stepClockEdge();
      expect(logic.statusNotice?.tone).toBe('info');
      await logic.setRunState(true);
      expect(logic.statusNotice).toBeNull();

      // toggleRunPause() from Running -> Pause clears nothing, and pausing leaves it null
      await logic.toggleRunPause();
      expect(logic.isRunning).toBe(false);

      await logic.stepClockEdge();
      expect(logic.statusNotice?.tone).toBe('info');
      await logic.toggleRunPause(); // Paused -> Running clears notice
      expect(logic.statusNotice).toBeNull();
      await logic.setRunState(false);

      // Clear via reset()
      await logic.stepClockEdge();
      expect(logic.statusNotice?.tone).toBe('info');
      await logic.reset();
      expect(logic.statusNotice).toBeNull();

      // 2. budget_exhausted on ring oscillator + clock
      const clk = logic.placeComponent(
        'io_clock',
        { x: 0, y: 0 },
        { params: { halfPeriodTicks: 100 } },
      );
      const inv = logic.placeComponent('gate_not', { x: 4, y: 0 });
      expect(clk && inv).toBeTruthy();
      if (!clk || !inv) return;
      // Wire inv.out (6, 1) -> inv.in (4, 1) via loop around (6,3)-(4,3)
      logic.commitWireRoute([pt(6, 1), pt(6, 3), pt(4, 3), pt(4, 1)]);
      await logic.waitForWorkerSync();

      const budgetRes = await logic.stepClockEdge(5);
      expect(budgetRes).toEqual({
        stepOutcome: 'budget_exhausted',
        ticksAdvanced: 5n,
      });
      expect(logic.statusNotice).toEqual({
        tone: 'warn',
        text: 'Edge paused (5t limit)',
        title: 'Active gate oscillations prevented reaching the next clock edge within 5 ticks.',
      });

      // Clear via compileAndUpload (e.g. placeComponent)
      logic.placeComponent('io_led', { x: 10, y: 0 });
      await logic.waitForWorkerSync();
      expect(logic.statusNotice).toBeNull();

      // Clear via clock_edge_reached (remove ring oscillator)
      logic.deleteComponents([inv.id]);
      await logic.waitForWorkerSync();
      await logic.stepClockEdge(); // clock_edge_reached
      expect(logic.statusNotice).toBeNull();

      // Clear via 5000ms auto-clear timer
      logic.deleteComponents([clk.id]);
      await logic.waitForWorkerSync();
      await logic.stepClockEdge();
      expect(logic.statusNotice?.tone).toBe('info');
      vi.advanceTimersByTime(4999);
      expect(logic.statusNotice).not.toBeNull();
      vi.advanceTimersByTime(1);
      expect(logic.statusNotice).toBeNull();

      // Clear via resetSessionForLoadedProject (requestNewBlankProject -> discard)
      await logic.stepClockEdge();
      expect(logic.statusNotice).not.toBeNull();
      await logic.requestNewBlankProject();
      await logic.resolvePendingUnsavedAction('discard');
      expect(logic.statusNotice).toBeNull();

      // dispose() cancels active statusNoticeTimer cleanly with zero post-dispose notifications
      await logic.stepClockEdge();
      expect(logic.statusNotice).not.toBeNull();
      let postDisposeNotifications = 0;
      logic.subscribe(() => {
        postDisposeNotifications += 1;
      });
      logic.dispose();
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(10_000);
      expect(postDisposeNotifications).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('exposes simBackend and statusNotice reactively on WorkspaceStore and conforms TopBar/StatusStrip templates', async () => {
    const store = createWorkspaceStore({
      autoStartPolling: false,
      simClient: new SimulationClient({
        strictIsolation: false,
        initialMaxNodes: 64,
        ringCapacity: 64,
      }),
    });
    try {
      expect(store.simBackend).toBe('uninitialized');
      expect(store.statusNotice).toBeNull();
      await store.init();
      expect(store.simBackend).toBe('degraded-mock');

      const revBefore = store.revision;
      const edgeRes = await store.stepClockEdge();
      expect(edgeRes).toEqual({ stepOutcome: 'no_clocks', ticksAdvanced: 0n });
      expect(store.statusNotice?.text).toBe('Edge: no clocks');
      expect(store.revision).toBeGreaterThan(revBefore);
    } finally {
      store.dispose();
    }

    // ?raw static checks for Designer Touchpoints A, B, C
    expect(topBarSvelteRaw).toContain('MAX_TARGET_HZ = 25_000_000');
    expect(topBarSvelteRaw).toContain('MAX_SLIDER_LOG = 7.4');
    expect(topBarSvelteRaw).toContain('max="7.4"');
    expect(topBarSvelteRaw).toContain('step="0.05"');
    expect(topBarSvelteRaw).toContain('min-width: 74px');
    expect(topBarSvelteRaw).toContain('min-width: 288px');
    expect(topBarSvelteRaw).toContain('formatTickCount(workspace.telemetry.tick)');
    expect(topBarSvelteRaw).toContain("disabled={workspace.clientMode === 'uninitialized'}");

    expect(statusStripSvelteRaw).toContain('Engine: Wasm');
    expect(statusStripSvelteRaw).toContain('Engine: TS Mock');
    expect(statusStripSvelteRaw).toContain('Engine: Degraded');
    expect(statusStripSvelteRaw).toContain('Engine: Init');
    expect(statusStripSvelteRaw).toContain('Storage: IndexedDB');
    expect(statusStripSvelteRaw).toContain('workspace.statusNotice');
    expect(statusStripSvelteRaw).toContain('role="status"');
    expect(statusStripSvelteRaw).toContain('aria-live="polite"');
    expect(appSvelteRaw).not.toContain('QuotaExceededModal');
    expect(appSvelteRaw).not.toContain('quota-exceeded');
    expect(propertyInspectorSvelteRaw).not.toContain('STORAGE PREFERENCE');
    expect(projectManagerModalSvelteRaw).not.toContain('ACTIVE STORAGE BACKEND');
    expect(projectManagerModalSvelteRaw).not.toContain('<th>BACKEND</th>');
  });

  it('supports io_input_8 stepByteInput mod-256 wrap, pokeByteInput validation, pendingByteTargets lifecycle, and param updates', async () => {
    const { logic } = createTestWorkspace();
    disposables.push(logic);
    await logic.init();

    const input8 = logic.placeComponent(
      'io_input_8',
      { x: 0, y: 0 },
      { params: { value: 255, radix: 'hex' } },
    );
    expect(input8).not.toBeNull();
    if (input8 === null) return;
    await logic.waitForWorkerSync();
    await logic.saveActiveProject();
    expect(logic.isDirty).toBe(false);

    // stepByteInput(+1) wraps 255 -> 0 without Undo history or dirtying project
    const canUndoBefore = logic.canUndo;
    const savedValueBefore = logic.activeProject.schematic.components.find(
      (c) => c.id === input8.id,
    )?.params.value;
    logic.stepByteInput(input8.id, 1);
    expect(logic.canUndo).toBe(canUndoBefore);
    expect(logic.isDirty).toBe(false);
    expect(
      logic.activeProject.schematic.components.find((c) => c.id === input8.id)?.params.value,
    ).toBe(savedValueBefore);
    expect(logic.getComponentPinStates(input8.id)).toEqual({
      out0: 0,
      out1: 0,
      out2: 0,
      out3: 0,
      out4: 0,
      out5: 0,
      out6: 0,
      out7: 0,
    });

    // stepByteInput(-1) wraps 0 -> 255 and drives out0..out7 = 1
    logic.stepByteInput(input8.id, -1);
    expect(logic.getComponentPinStates(input8.id)).toEqual({
      out0: 1,
      out1: 1,
      out2: 1,
      out3: 1,
      out4: 1,
      out5: 1,
      out6: 1,
      out7: 1,
    });

    // Invalid pokeByteInput values are ignored without mutating state
    logic.pokeByteInput(input8.id, -1);
    logic.pokeByteInput(input8.id, 256);
    logic.pokeByteInput(input8.id, 1.5);
    logic.pokeByteInput(input8.id, Number.NaN);
    expect(logic.getComponentPinStates(input8.id).out7).toBe(1);

    // Step tick keeps live 255
    await logic.stepTick();
    expect(logic.getPendingByteInput(input8.id)).toBeUndefined();
    expect(logic.getComponentPinStates(input8.id).out7).toBe(1);

    // Optimistic pendingByteTargets lifecycle (prior to worker consumption / init())
    const { logic: pendingLogic } = createTestWorkspace();
    disposables.push(pendingLogic);
    const pendingInput8 = pendingLogic.placeComponent(
      'io_input_8',
      { x: 0, y: 0 },
      { params: { value: 255 } },
    );
    expect(pendingInput8).not.toBeNull();
    if (pendingInput8 !== null) {
      pendingLogic.stepByteInput(pendingInput8.id, 1);
      expect(pendingLogic.getPendingByteInput(pendingInput8.id)).toBe(0);
      expect(pendingLogic.getComponentPinStates(pendingInput8.id).out0).toBe(0);
      pendingLogic.stepByteInput(pendingInput8.id, -1);
      expect(pendingLogic.getPendingByteInput(pendingInput8.id)).toBe(255);
      expect(pendingLogic.getComponentPinStates(pendingInput8.id).out7).toBe(1);

      // Invalid pokeByteInput does not overwrite optimistic target
      pendingLogic.pokeByteInput(pendingInput8.id, 256);
      expect(pendingLogic.getPendingByteInput(pendingInput8.id)).toBe(255);

      // Updating params.value clears pendingByteTargets so new default is not shadowed
      pendingLogic.updateComponentProps(pendingInput8.id, {
        params: { value: 42 },
      });
      expect(pendingLogic.getPendingByteInput(pendingInput8.id)).toBeUndefined();

      pendingLogic.pokeByteInput(pendingInput8.id, 123);
      expect(pendingLogic.getPendingByteInput(pendingInput8.id)).toBe(123);
      await pendingLogic.init();
      expect(pendingLogic.getPendingByteInput(pendingInput8.id)).toBeUndefined();
    }

    // Invalid params.value in updateComponentProps is rejected; valid value updates live output on PreserveState
    logic.updateComponentProps(input8.id, { params: { value: 256 } });
    logic.updateComponentProps(input8.id, { params: { value: -5 } });
    logic.updateComponentProps(input8.id, { params: { value: 12.5 } });
    expect(
      logic.activeProject.schematic.components.find((c) => c.id === input8.id)?.params.value,
    ).toBe(255);

    logic.updateComponentProps(input8.id, {
      params: { value: 42, radix: 'bin' },
    });
    expect(logic.getPendingByteInput(input8.id)).toBeUndefined();
    await logic.waitForWorkerSync();
    expect(
      logic.activeProject.schematic.components.find((c) => c.id === input8.id)?.params,
    ).toEqual({ value: 42, radix: 'bin' });
    // 42 = 0b00101010
    expect(logic.getComponentPinStates(input8.id)).toEqual({
      out0: 0,
      out1: 1,
      out2: 0,
      out3: 1,
      out4: 0,
      out5: 1,
      out6: 0,
      out7: 0,
    });

    // reset() restores initial params.value (42) after live pokes
    logic.pokeByteInput(input8.id, 99);
    expect(logic.getComponentPinStates(input8.id).out0).toBe(1);
    await logic.reset();
    expect(logic.getPendingByteInput(input8.id)).toBeUndefined();
    expect(logic.getComponentPinStates(input8.id).out0).toBe(0);

    // io_scope_8 and io_7seg parameter updates work cleanly
    const scope8 = logic.placeComponent('io_scope_8', { x: 8, y: 0 });
    const seg7 = logic.placeComponent('io_7seg', { x: 16, y: 0 });
    expect(scope8).not.toBeNull();
    expect(seg7).not.toBeNull();
    if (scope8 === null || seg7 === null) return;

    logic.updateComponentProps(scope8.id, {
      params: { radix: 'dec', signed: true },
    });
    logic.updateComponentProps(seg7.id, {
      params: { color: 'blue', activeLow: true },
    });
    expect(
      logic.activeProject.schematic.components.find((c) => c.id === scope8.id)?.params,
    ).toEqual({ radix: 'dec', signed: true });
    expect(logic.activeProject.schematic.components.find((c) => c.id === seg7.id)?.params).toEqual({
      color: 'blue',
      activeLow: true,
    });

    // Mode A2 peek blocks pokeByteInput & stepByteInput
    logic.placeComponent('port_input', { x: 0, y: 12 }, { label: 'A' });
    logic.placeComponent('port_output', { x: 4, y: 12 }, { label: 'Y' });
    logic.setPackageIcName('TestChip');
    expect(logic.confirmPackageIc()).toBe(true);
    const customDef = logic.activeProject.customIcs[0];
    expect(customDef).toBeDefined();
    if (customDef !== undefined) {
      logic.enterIcPeek(customDef.typeId);
      logic.stepByteInput(input8.id, 1);
      logic.pokeByteInput(input8.id, 77);
      expect(logic.getPendingByteInput(input8.id)).toBeUndefined();
      logic.exitIcPeek();
    }
  });

  it('keeps PartsPalette 7 categories, PropertyInspector COMP-011..COMP-021 branches, and PixiCanvas byte wiring intact', () => {
    for (const cat of [
      "'Logic Gates'",
      "'Sequential'",
      "'Arithmetic'",
      "'Inputs & Sources'",
      "'Indicators & Displays'",
      "'Subcircuit Ports'",
      "'Custom ICs'",
    ]) {
      expect(partsPaletteSvelteRaw).toContain(cat);
    }

    for (const typeId of [
      'ff_d',
      'ff_sr',
      'ff_jk',
      'ff_t',
      'seq_latch_8',
      'seq_counter_8',
      'arith_adder_8',
      'io_input_8',
      'io_7seg',
      'io_color_led',
      'io_scope_8',
    ]) {
      expect(propertyInspectorSvelteRaw).toContain(typeId);
    }
    expect(propertyInspectorSvelteRaw).toContain('disabled={workspace.activePeekIc !== null}');

    expect(pixiCanvasSvelteRaw).toContain('getPendingByteInput');
    expect(pixiCanvasSvelteRaw).toContain('onStepByteInput');
    expect(pixiCanvasSvelteRaw).toContain('NO_PENDING_BYTE');
  });

  it('supports anno_box and anno_label placement, validation, undoable resize, upright 0° lock, zero sim effect, and UI template wiring', async () => {
    const pt = (x: number, y: number) => ({ x: asGridX(x), y: asGridY(y) });
    const { logic } = createTestWorkspace();
    disposables.push(logic);
    await logic.init();

    // 1. Catalog search matches Tunnels + Annotations category ('anno_tunnel', box, label, note, inline note)
    logic.setPaletteSearchQuery('anno');
    expect(logic.filteredCatalog.map((d) => d.typeId)).toEqual([
      'anno_tunnel',
      'anno_box',
      'anno_label',
      'anno_note',
      'anno_inline_note',
    ]);
    logic.setPaletteSearchQuery('REQ-EDIT-009');
    expect(logic.filteredCatalog.map((d) => d.typeId)).toEqual(['anno_box', 'anno_label']);
    logic.setPaletteSearchQuery('');

    // 2. Armed annotation ignores rotateSelectedOrGhost & double-click placement applies defaults
    logic.armPlacement('anno_box');
    logic.rotateSelectedOrGhost(90);
    expect(logic.ghostRotation).toBe(0);
    logic.armPlacement(null);

    const box = logic.placeComponent('anno_box'); // omitted position -> double-click path
    const label = logic.placeComponent('anno_label', { x: 12, y: 2 });
    expect(box).not.toBeNull();
    expect(label).not.toBeNull();
    if (box === null || label === null) return;

    expect(box.label).toBe('Group');
    expect(box.rotation).toBe(0);
    expect(box.params).toEqual({ width: 8, height: 6, lineStyle: 'dashed' });
    expect(label.label).toBe('Label');
    expect(label.rotation).toBe(0);
    expect(label.params).toEqual({ fontSize: 'md' });

    // Annotation-only schematic compiles to 0 primitives / 0 nodes
    expect(logic.lastValidPrimitiveCount).toBe(0);
    expect(logic.lastValidNetlist?.nodeCount).toBe(0);
    expect(logic.lastValidNetlist?.components).toEqual([]);

    // 3. Pure-annotation rotation is a clean no-op (no undo push, no dirty flag)
    expect(await logic.saveActiveProject()).toBe(true);
    expect(logic.isDirty).toBe(false);
    logic.selectComponents([box.id, label.id]);
    logic.rotateSelectedOrGhost(90);
    logic.rotateComponents([box.id], 90);
    expect(logic.isDirty).toBe(false);

    // 4. updateComponentProps validates x, y, width, height, lineStyle, fontSize & preserves x/y on resize
    logic.updateComponentProps(box.id, {
      x: asGridX(-0),
      y: asGridY(1),
      params: { width: 20, height: 12, lineStyle: 'solid' },
    });
    const resizedBox = logic.activeProject.schematic.components.find((c) => c.id === box.id);
    expect(Object.is(resizedBox?.x, 0)).toBe(true);
    expect(resizedBox?.y).toBe(1);
    expect(resizedBox?.params).toEqual({
      width: 20,
      height: 12,
      lineStyle: 'solid',
    });

    // Invalid annotation params are rejected cleanly
    logic.updateComponentProps(box.id, { params: { width: 1 } });
    logic.updateComponentProps(box.id, { params: { height: 101 } });
    logic.updateComponentProps(box.id, { params: { width: 4.5 } });
    logic.updateComponentProps(box.id, {
      x: 1.5 as ReturnType<typeof asGridX>,
    });
    logic.updateComponentProps(box.id, {
      params: { lineStyle: 'dotted' as 'solid' },
    });
    logic.updateComponentProps(label.id, {
      params: { fontSize: 'xl' as 'lg' },
    });
    const afterInvalidBox = logic.activeProject.schematic.components.find((c) => c.id === box.id);
    expect(afterInvalidBox?.params).toEqual({
      width: 20,
      height: 12,
      lineStyle: 'solid',
    });

    // Empty label & valid fontSize update
    logic.updateComponentProps(label.id, {
      label: '',
      params: { fontSize: 'lg' },
    });
    const updatedLabel = logic.activeProject.schematic.components.find((c) => c.id === label.id);
    expect(updatedLabel?.label).toBe('');
    expect(updatedLabel?.params).toEqual({ fontSize: 'lg' });

    // Undo / Redo restores (x, y, width, height, lineStyle) atomically
    logic.undo(); // undo label edit
    logic.undo(); // undo box resize
    const undoneBox = logic.activeProject.schematic.components.find((c) => c.id === box.id);
    expect(undoneBox?.x).toBe(box.x);
    expect(undoneBox?.y).toBe(box.y);
    expect(undoneBox?.params).toEqual({
      width: 8,
      height: 6,
      lineStyle: 'dashed',
    });
    logic.redo();
    const redoneBox = logic.activeProject.schematic.components.find((c) => c.id === box.id);
    expect(redoneBox?.x).toBe(0);
    expect(redoneBox?.y).toBe(1);
    expect(redoneBox?.params).toEqual({
      width: 20,
      height: 12,
      lineStyle: 'solid',
    });

    // 5. Mixed selection rotates only non-annotations
    const gate = logic.placeComponent('gate_not', { x: 4, y: 4 });
    expect(gate).not.toBeNull();
    if (gate === null) return;
    logic.selectComponents([box.id, gate.id]);
    logic.rotateSelectedOrGhost(90);
    expect(logic.activeProject.schematic.components.find((c) => c.id === gate.id)?.rotation).toBe(
      90,
    );
    expect(logic.activeProject.schematic.components.find((c) => c.id === box.id)?.rotation).toBe(0);

    // 6. Live simulation preservation: editing annotations while clock+not+led runs keeps tick & phase
    const clk = logic.placeComponent(
      'io_clock',
      { x: 0, y: 14 },
      { params: { halfPeriodTicks: 3 } },
    );
    const inv = logic.placeComponent('gate_not', { x: 4, y: 14 });
    const led = logic.placeComponent('io_led', { x: 8, y: 14 });
    expect(clk && inv && led).toBeTruthy();
    if (!clk || !inv || !led) return;
    logic.commitWireRoute([pt(2, 15), pt(4, 15)]);
    logic.commitWireRoute([pt(6, 15), pt(8, 15)]);
    await logic.waitForWorkerSync();
    await logic.stepTick();
    await logic.stepTick();
    const tickBefore = logic.telemetry.tick;
    const clkOutBefore = logic.getComponentPinStates(clk.id).out;

    logic.updateComponentProps(box.id, {
      label: 'Live Edit',
      params: { width: 12 },
    });
    logic.moveComponentsWithRubberBand([label.id], 2, 1);
    await logic.waitForWorkerSync();
    expect(logic.telemetry.tick).toBe(tickBefore);
    expect(logic.getComponentPinStates(clk.id).out).toBe(clkOutBefore);

    // 7. Svelte template invariants for PartsPalette, PropertyInspector, and PixiCanvas
    const subIdx = partsPaletteSvelteRaw.indexOf("'Subcircuit Ports'");
    const annoIdx = partsPaletteSvelteRaw.indexOf("'Annotations'");
    const customIdx = partsPaletteSvelteRaw.indexOf("'Custom ICs'");
    expect(annoIdx).toBeGreaterThan(subIdx);
    expect(customIdx).toBeGreaterThan(annoIdx);
    expect(partsPaletteSvelteRaw).toContain("item.typeId === 'anno_box'");
    expect(partsPaletteSvelteRaw).toContain("item.typeId === 'anno_label'");

    expect(propertyInspectorSvelteRaw).toContain("selectedComp.typeId === 'anno_box'");
    expect(propertyInspectorSvelteRaw).toContain("selectedComp.typeId === 'anno_label'");
    expect(propertyInspectorSvelteRaw).toContain('!isSelectedAnnotation');
    expect(propertyInspectorSvelteRaw).toContain(
      '!hasRotatableSelection || workspace.activePeekIc !== null',
    );
    expect(propertyInspectorSvelteRaw).toContain('Width (u)');
    expect(propertyInspectorSvelteRaw).toContain('Height (u)');
    expect(propertyInspectorSvelteRaw).toContain('Line Style');
    expect(propertyInspectorSvelteRaw).toContain('Text Size');

    expect(pixiCanvasSvelteRaw).toContain('onResizeAnnotationBox');
  });

  it('Sample Picker: loads manifest on Samples tab, caches ready manifest, and recovers on retry', async () => {
    const sampleA: SampleCatalogEntry = {
      id: '8-bit-adder-with-gates',
      title: '8-Bit Adder with Gates',
      description: 'Ripple-carry adder built from logic gates.',
      path: '/samples/8-bit-adder-with-gates.json',
      docPath: 'docs/samples/8-bit-adder-with-gates.md',
    };
    const manifestPayload: SampleManifestV1 = {
      schemaVersion: 1,
      samples: [sampleA],
    };

    let manifestAttempt = 0;
    const requestedUrls: string[] = [];
    const fetchFn: SampleFetchFn = async (url) => {
      requestedUrls.push(url);
      if (url === '/samples/manifest.json') {
        manifestAttempt += 1;
        if (manifestAttempt === 1) {
          return new Response('Service unavailable', { status: 503 });
        }
        return new Response(JSON.stringify(manifestPayload), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    };

    const { logic } = createTestWorkspace({ fetchFn });
    disposables.push(logic);
    await logic.init();

    await logic.openProjectManagerModal();
    expect(logic.projectManagerTab).toBe('saved');
    expect(logic.samplesManifestStatus).toBe('idle');
    expect(requestedUrls).toEqual([]);

    logic.setProjectManagerTab('samples');
    expect(logic.projectManagerTab).toBe('samples');
    await vi.waitFor(() => {
      expect(logic.samplesManifestStatus).toBe('error');
    });
    expect(logic.samplesError).toContain('503');

    await logic.retryLoadSamplesManifest();
    expect(logic.samplesManifestStatus).toBe('ready');
    expect(logic.samplesError).toBeNull();
    expect(logic.samplesList).toEqual([sampleA]);
    expect(requestedUrls).toEqual(['/samples/manifest.json', '/samples/manifest.json']);

    // Switching away and back reuses cached ready manifest without refetching
    logic.setProjectManagerTab('saved');
    logic.setProjectManagerTab('samples');
    await Promise.resolve();
    expect(requestedUrls).toHaveLength(2);
  });

  it('Sample Picker: loads sample cleanly in memory, pauses running sim, preserves clean title, and fits view after notify', async () => {
    const baseSampleProj = createEmptyProject(
      'sample-source-id',
      '8-Bit Adder with Gates',
      '2026-11-26T00:00:00Z',
    );
    const sampleProj = {
      ...baseSampleProj,
      schematic: {
        components: [
          {
            id: asComponentId(1),
            typeId: 'io_switch' as const,
            x: asGridX(2),
            y: asGridY(2),
            rotation: 0 as const,
            label: 'SW',
            params: { defaultState: 0 as const },
          },
          {
            id: asComponentId(2),
            typeId: 'io_led' as const,
            x: asGridX(8),
            y: asGridY(2),
            rotation: 0 as const,
            label: 'LED',
            params: { color: 'green' as const },
          },
        ],
        wires: [
          {
            id: asWireId('w-sample-1'),
            x1: asGridX(4),
            y1: asGridY(3),
            x2: asGridX(8),
            y2: asGridY(3),
            bitWidth: 1 as const,
          },
        ],
      },
    };
    const sampleBundleJson = exportProjectBundle(sampleProj, () => undefined);
    const sampleEntry: SampleCatalogEntry = {
      id: '8-bit-adder-with-gates',
      title: '8-Bit Adder with Gates',
      description: 'Adder sample.',
      path: '/samples/8-bit-adder-with-gates.json',
    };

    const fetchFn: SampleFetchFn = async (url) => {
      if (url === '/samples/manifest.json') {
        return new Response(JSON.stringify({ schemaVersion: 1, samples: [sampleEntry] }), {
          status: 200,
        });
      }
      if (url === '/samples/8-bit-adder-with-gates.json') {
        return new Response(sampleBundleJson, { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    };

    const { logic, storageService } = createTestWorkspace({ fetchFn });
    disposables.push(logic);
    await logic.init();

    const fitObservations: Array<{
      readonly modal: string;
      readonly componentCount: number;
      readonly compiledCount: number;
    }> = [];
    logic.registerFitHandler(() => {
      fitObservations.push({
        modal: logic.activeModal,
        componentCount: logic.activeProject.schematic.components.length,
        compiledCount: logic.lastValidComponentNodes.size,
      });
    });

    await logic.setRunState(true);
    expect(logic.isRunning).toBe(true);

    await logic.openProjectManagerModal();
    logic.setProjectManagerTab('samples');
    await vi.waitFor(() => {
      expect(logic.samplesManifestStatus).toBe('ready');
    });

    await logic.requestLoadSample(sampleEntry);
    await logic.waitForWorkerSync();

    expect(logic.activeModal).toBe('none');
    expect(logic.isRunning).toBe(false);
    expect(logic.simStatus).toBe(SIM_STATUS_PAUSED);
    expect(logic.isDirty).toBe(false);
    expect(logic.lastSavedAt).toBeNull();
    expect(logic.activeProject.title).toBe('8-Bit Adder with Gates');
    expect(logic.activeProject.id).not.toBe('sample-source-id');
    expect(logic.activeProject.schematic.components).toHaveLength(2);
    expect(fitObservations).toEqual([{ modal: 'none', componentCount: 2, compiledCount: 2 }]);
    expect(await storageService.listProjects()).toEqual([]);

    // Interactive simulation pokes leave isDirty false; schematic edit marks dirty and saves cleanly
    logic.toggleSwitch(asComponentId(1));
    expect(logic.isDirty).toBe(false);
    logic.placeComponent('gate_not', { x: 14, y: 2 });
    expect(logic.isDirty).toBe(true);
    expect(await logic.saveActiveProject()).toBe(true);
    expect(logic.isDirty).toBe(false);
    expect((await storageService.listProjects()).length).toBe(1);
  });

  it('Sample Picker: enforces dirty prompt before fetch and validates bundle before resetting canvas', async () => {
    const validSampleProj = createEmptyProject('s-id', '7-Segment Encoder', '2026-11-26T00:00:00Z');
    const validBundle = exportProjectBundle(validSampleProj, () => undefined);
    const sampleGood: SampleCatalogEntry = {
      id: '7-segment-encoder',
      title: '7-Segment Encoder',
      description: 'Valid sample.',
      path: '/samples/7-segment-encoder.json',
    };
    const sampleCorrupt: SampleCatalogEntry = {
      id: 'corrupt-sample',
      title: 'Corrupt Sample',
      description: 'Broken JSON.',
      path: '/samples/corrupt-sample.json',
    };

    const fetchedUrls: string[] = [];
    const fetchFn: SampleFetchFn = async (url) => {
      fetchedUrls.push(url);
      if (url === '/samples/7-segment-encoder.json') {
        return new Response(validBundle, { status: 200 });
      }
      if (url === '/samples/corrupt-sample.json') {
        return new Response('{corrupt-json', { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    };

    const { logic } = createTestWorkspace({ fetchFn });
    disposables.push(logic);
    await logic.init();

    const originalComp = logic.placeComponent('gate_and', { x: 4, y: 4 });
    expect(originalComp).not.toBeNull();
    const originalProjId = logic.activeProject.id;
    expect(logic.isDirty).toBe(true);

    await logic.openProjectManagerModal();
    await logic.requestLoadSample(sampleGood);
    expect(fetchedUrls).toEqual([]);
    expect(logic.pendingUnsavedAction).toEqual({
      type: 'load-sample',
      sample: sampleGood,
    });

    // Cancel preserves edits and triggers zero fetches
    await logic.resolvePendingUnsavedAction('cancel');
    expect(logic.pendingUnsavedAction).toBeNull();
    expect(fetchedUrls).toEqual([]);
    expect(logic.activeProject.id).toBe(originalProjId);
    expect(logic.activeProject.schematic.components).toHaveLength(1);

    // Corrupt bundle on discard keeps modal open with modalError and preserves active canvas
    await logic.requestLoadSample(sampleCorrupt);
    await logic.resolvePendingUnsavedAction('discard');
    expect(fetchedUrls).toEqual(['/samples/corrupt-sample.json']);
    expect(logic.activeModal).toBe('project-manager');
    expect(logic.modalError).toBeTruthy();
    expect(logic.activeProject.id).toBe(originalProjId);
    expect(logic.activeProject.schematic.components).toHaveLength(1);

    // Save & Continue saves dirty project first, then fetches & loads valid sample
    await logic.requestLoadSample(sampleGood);
    await logic.resolvePendingUnsavedAction('save');
    expect(fetchedUrls).toEqual([
      '/samples/corrupt-sample.json',
      '/samples/7-segment-encoder.json',
    ]);
    expect(logic.activeModal).toBe('none');
    expect(logic.activeProject.title).toBe('7-Segment Encoder');
    expect(logic.isDirty).toBe(false);

    // IndexedDB save failure during Save & Continue surfaces modalError and never fetches sample
    const failFetchedUrls: string[] = [];
    const failWorkspace = createTestWorkspace({
      withIndexedDb: false,
      fetchFn: async (url) => {
        failFetchedUrls.push(url);
        return new Response(validBundle, { status: 200 });
      },
    });
    disposables.push(failWorkspace.logic);
    await failWorkspace.logic.init();
    for (let i = 0; i < 6; i++) {
      failWorkspace.logic.placeComponent('gate_xor', { x: 2, y: 2 + i * 4 });
    }
    await failWorkspace.logic.openProjectManagerModal();
    await failWorkspace.logic.requestLoadSample(sampleGood);
    await failWorkspace.logic.resolvePendingUnsavedAction('save');
    expect(failWorkspace.logic.activeModal).toBe('project-manager');
    expect(failWorkspace.logic.modalError).toContain('IndexedDB');
    expect(failFetchedUrls).toEqual([]);
  });

  it('Sample Picker: cancels overlapping/closed/disposed fetches via AbortController without modalError leaks', async () => {
    const sampleA: SampleCatalogEntry = {
      id: 'sample-a',
      title: 'Sample A',
      description: 'Slow sample.',
      path: '/samples/sample-a.json',
    };
    const sampleB: SampleCatalogEntry = {
      id: 'sample-b',
      title: 'Sample B',
      description: 'Fast sample.',
      path: '/samples/sample-b.json',
    };

    const bundleA = exportProjectBundle(
      createEmptyProject('a', 'Sample A', '2026-11-26T00:00:00Z'),
      () => undefined,
    );
    const bundleB = exportProjectBundle(
      createEmptyProject('b', 'Sample B', '2026-11-26T00:00:00Z'),
      () => undefined,
    );

    const signals = new Map<string, AbortSignal[]>();
    const slowAResolvers: Array<(res: Response) => void> = [];
    const manifestResolvers: Array<(res: Response) => void> = [];

    const fetchFn: SampleFetchFn = (url, init) => {
      if (init?.signal !== undefined && init.signal !== null) {
        const list = signals.get(url) ?? [];
        list.push(init.signal);
        signals.set(url, list);
      }
      if (url === '/samples/manifest.json') {
        return new Promise<Response>((resolve) => {
          manifestResolvers.push(resolve);
        });
      }
      if (url === '/samples/sample-a.json') {
        return new Promise<Response>((resolve) => {
          slowAResolvers.push(resolve);
        });
      }
      if (url === '/samples/sample-b.json') {
        return Promise.resolve(new Response(bundleB, { status: 200 }));
      }
      return Promise.resolve(new Response('Not Found', { status: 404 }));
    };

    const { logic } = createTestWorkspace({ fetchFn });
    disposables.push(logic);
    await logic.init();

    await logic.openProjectManagerModal();
    logic.setProjectManagerTab('samples');
    expect(logic.samplesManifestStatus).toBe('loading');

    // Closing modal while manifest is loading aborts signal and resets status back to 'idle'
    logic.closeModal();
    expect(signals.get('/samples/manifest.json')?.[0]?.aborted).toBe(true);
    expect(logic.samplesManifestStatus).toBe('idle');
    manifestResolvers.shift()?.(
      new Response(JSON.stringify({ schemaVersion: 1, samples: [sampleA, sampleB] }), {
        status: 200,
      }),
    );
    await Promise.resolve();
    expect(logic.samplesList).toEqual([]);

    // Re-open and start slow Sample A, then switch away to Saved tab -> aborts without modalError
    await logic.openProjectManagerModal();
    const loadAPromise = logic.requestLoadSample(sampleA);
    expect(logic.loadingSampleId).toBe('sample-a');
    logic.setProjectManagerTab('samples');
    logic.setProjectManagerTab('saved');
    expect(signals.get('/samples/sample-a.json')?.[0]?.aborted).toBe(true);
    expect(logic.loadingSampleId).toBeNull();
    expect(logic.modalError).toBeNull();
    slowAResolvers.shift()?.(new Response(bundleA, { status: 200 }));
    await loadAPromise;
    expect(logic.activeProject.title).toBe('Untitled Circuit');

    // Escape / closeModal during in-flight sample fetch aborts cleanly and ignores late resolution
    const loadA2Promise = logic.requestLoadSample(sampleA);
    expect(logic.loadingSampleId).toBe('sample-a');
    const escRes = logic.handleKeyDown({ key: 'Escape' });
    expect(escRes.handled).toBe(true);
    expect(logic.activeModal).toBe('none');
    expect(logic.loadingSampleId).toBeNull();
    expect(signals.get('/samples/sample-a.json')?.[1]?.aborted).toBe(true);
    slowAResolvers.shift()?.(new Response(bundleA, { status: 200 }));
    await loadA2Promise;
    expect(logic.activeProject.title).toBe('Untitled Circuit');

    // Fast Sample B succeeds and disposes cleanly
    await logic.openProjectManagerModal();
    await logic.requestLoadSample(sampleB);
    expect(logic.activeProject.title).toBe('Sample B');

    // Dispose during in-flight sample fetch aborts with zero post-dispose notifications
    await logic.openProjectManagerModal();
    let notificationsAfterDispose = 0;
    const unsub = logic.subscribe(() => {
      notificationsAfterDispose += 1;
    });
    const loadA3Promise = logic.requestLoadSample(sampleA);
    notificationsAfterDispose = 0;
    logic.dispose();
    expect(signals.get('/samples/sample-a.json')?.[2]?.aborted).toBe(true);
    slowAResolvers.shift()?.(new Response(bundleA, { status: 200 }));
    await loadA3Promise;
    expect(notificationsAfterDispose).toBe(0);
    unsub();
  });

  it('Sample Picker: aborts pending load-sample if modal closes, Escape fires, or tab switches mid-save', async () => {
    const sampleEntry: SampleCatalogEntry = {
      id: '8-bit-adder-with-gates',
      title: '8-Bit Adder with Gates',
      description: 'Ripple-carry adder.',
      path: '/samples/8-bit-adder-with-gates.json',
    };
    const sampleBundle = exportProjectBundle(
      createEmptyProject('sample-id', '8-Bit Adder with Gates', '2026-11-26T00:00:00Z'),
      () => undefined,
    );

    const fetchedUrls: string[] = [];
    const sampleFetchedUrls: string[] = [];
    const fetchFn: SampleFetchFn = async (url) => {
      fetchedUrls.push(url);
      if (url === '/samples/manifest.json') {
        return new Response(JSON.stringify({ schemaVersion: 1, samples: [sampleEntry] }), {
          status: 200,
        });
      }
      sampleFetchedUrls.push(url);
      if (url === '/samples/8-bit-adder-with-gates.json') {
        return new Response(sampleBundle, { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    };

    const { logic, storageService } = createTestWorkspace({ fetchFn });
    disposables.push(logic);
    await logic.init();

    const origId = logic.activeProject.id;
    const origTitle = logic.activeProject.title;
    const realSave = storageService.saveProject.bind(storageService);

    // 1. closeModal() mid-save aborts load-sample without fetching
    logic.placeComponent('gate_not', { x: 2, y: 2 });
    expect(logic.isDirty).toBe(true);
    let resolveDeferredSave1: (() => void) | undefined;
    const saveStarted1 = new Promise<void>((resolve) => {
      vi.spyOn(storageService, 'saveProject').mockImplementationOnce(async (project) => {
        resolve();
        await new Promise<void>((done) => {
          resolveDeferredSave1 = done;
        });
        return realSave(project);
      });
    });

    await logic.openProjectManagerModal();
    await logic.requestLoadSample(sampleEntry);
    const pendingSave1 = logic.resolvePendingUnsavedAction('save');
    await saveStarted1;
    logic.closeModal();
    resolveDeferredSave1?.();
    await pendingSave1;

    expect(fetchedUrls).toEqual([]);
    expect(logic.activeModal).toBe('none');
    expect(logic.activeProject.id).toBe(origId);
    expect(logic.activeProject.title).toBe(origTitle);
    expect(logic.isDirty).toBe(false);

    // 2. Escape dismissing pendingUnsavedAction mid-save aborts load-sample without fetching
    logic.placeComponent('gate_and', { x: 6, y: 2 });
    expect(logic.isDirty).toBe(true);
    let resolveDeferredSave2: (() => void) | undefined;
    const saveStarted2 = new Promise<void>((resolve) => {
      vi.spyOn(storageService, 'saveProject').mockImplementationOnce(async (project) => {
        resolve();
        await new Promise<void>((done) => {
          resolveDeferredSave2 = done;
        });
        return realSave(project);
      });
    });

    await logic.openProjectManagerModal();
    await logic.requestLoadSample(sampleEntry);
    const pendingSave2 = logic.resolvePendingUnsavedAction('save');
    await saveStarted2;
    logic.handleKeyDown({ key: 'Escape' });
    resolveDeferredSave2?.();
    await pendingSave2;

    expect(fetchedUrls).toEqual([]);
    expect(logic.activeProject.id).toBe(origId);
    expect(logic.activeProject.title).toBe(origTitle);
    expect(logic.pendingUnsavedAction).toBeNull();

    // 3. Switching away from Samples tab mid-save aborts load-sample without fetching
    logic.placeComponent('gate_or', { x: 10, y: 2 });
    expect(logic.isDirty).toBe(true);
    let resolveDeferredSave3: (() => void) | undefined;
    const saveStarted3 = new Promise<void>((resolve) => {
      vi.spyOn(storageService, 'saveProject').mockImplementationOnce(async (project) => {
        resolve();
        await new Promise<void>((done) => {
          resolveDeferredSave3 = done;
        });
        return realSave(project);
      });
    });

    await logic.openProjectManagerModal();
    logic.setProjectManagerTab('samples');
    await logic.requestLoadSample(sampleEntry);
    const pendingSave3 = logic.resolvePendingUnsavedAction('save');
    await saveStarted3;
    logic.setProjectManagerTab('saved');
    resolveDeferredSave3?.();
    await pendingSave3;

    expect(sampleFetchedUrls).toEqual([]);
    expect(logic.projectManagerTab).toBe('saved');
    expect(logic.activeProject.id).toBe(origId);
    expect(logic.activeProject.title).toBe(origTitle);
  });

  it('Sample Picker: createWorkspaceStore exposes reactive sample state and ProjectManagerModal.svelte meets ARIA/wireframe contracts', async () => {
    const sampleEntry: SampleCatalogEntry = {
      id: 'flip-flops-with-gates',
      title: 'Flip-Flops with Gates',
      description: 'RS, JK, D, and T flip-flops.',
      path: '/samples/flip-flops-with-gates.json',
    };
    const store = createWorkspaceStore({
      autoStartPolling: false,
      fetchFn: async (url) => {
        if (url === '/samples/manifest.json') {
          return new Response(JSON.stringify({ schemaVersion: 1, samples: [sampleEntry] }), {
            status: 200,
          });
        }
        return new Response(
          exportProjectBundle(
            createEmptyProject('ff', 'Flip-Flops with Gates', '2026-11-26T00:00:00Z'),
            () => undefined,
          ),
          { status: 200 },
        );
      },
    });
    await store.init();
    const initialRev = store.revision;
    expect(store.projectManagerTab).toBe('saved');
    expect(store.samplesManifestStatus).toBe('idle');
    expect(store.samplesList).toEqual([]);
    expect(store.samplesError).toBeNull();
    expect(store.loadingSampleId).toBeNull();

    store.setProjectManagerTab('samples');
    expect(store.projectManagerTab).toBe('samples');
    expect(store.revision).toBeGreaterThan(initialRev);
    await vi.waitFor(() => {
      expect(store.samplesManifestStatus).toBe('ready');
    });
    expect(store.samplesList).toEqual([sampleEntry]);

    await store.requestLoadSample(sampleEntry);
    expect(store.project.title).toBe('Flip-Flops with Gates');
    store.dispose();

    expect(projectManagerModalSvelteRaw).toContain('role="tablist"');
    expect(projectManagerModalSvelteRaw).toContain('role="tab"');
    expect(projectManagerModalSvelteRaw).toContain('role="tabpanel"');
    expect(projectManagerModalSvelteRaw).toContain('ArrowLeft');
    expect(projectManagerModalSvelteRaw).toContain('ArrowRight');
    expect(projectManagerModalSvelteRaw).toContain('Home');
    expect(projectManagerModalSvelteRaw).toContain('End');
    expect(projectManagerModalSvelteRaw).toContain('samples-active');
    expect(projectManagerModalSvelteRaw).toContain('grid-template-columns: 1fr');
    expect(projectManagerModalSvelteRaw).toContain('requestLoadSample');
    expect(projectManagerModalSvelteRaw).toContain('retryLoadSamplesManifest');
    expect(projectManagerModalSvelteRaw).toContain('role="status"');
    expect(projectManagerModalSvelteRaw).toContain('role="alert"');
    expect(projectManagerModalSvelteRaw).toContain('setupModalFocus');
    expect(projectManagerModalSvelteRaw).toContain('trapModalTabKey');
    expect(projectManagerModalSvelteRaw).toContain('tabindex="-1"');
  });

  it('M5: MemoryDetail modal lifecycle, ReadMemory/WriteMemory RPCs, readVramRegion, and initialChunks/readOnly undoable updates', async () => {
    const pt = (x: number, y: number) => ({ x: asGridX(x), y: asGridY(y) });
    const { logic } = createTestWorkspace();
    disposables.push(logic);

    // Uninitialized: readVramRegion returns null, readMemory/writeMemory reject cleanly
    expect(logic.readVramRegion(asComponentId(999))).toBeNull();
    await expect(logic.readMemory(asComponentId(999))).rejects.toThrow(/not initialized/i);
    await expect(logic.writeMemory(asComponentId(999), 0, new Uint8Array([1]))).rejects.toThrow(
      /not initialized/i,
    );

    await logic.init();

    const mem = logic.placeComponent('mem_rw_64k', { x: 2, y: 2 });
    const gate = logic.placeComponent('gate_not', { x: 14, y: 2 });
    expect(mem && gate).toBeTruthy();
    if (!mem || !gate) return;

    // Non-memory or nonexistent IDs are ignored by openMemoryDetail
    logic.openMemoryDetail(gate.id);
    expect(logic.activeModal).toBe('none');
    expect(logic.activeMemoryComponentId).toBeNull();

    logic.openMemoryDetail(asComponentId(999_999));
    expect(logic.activeModal).toBe('none');

    // Valid mem_rw_64k opens Modal D and closes cleanly
    logic.openMemoryDetail(mem.id);
    expect(logic.activeModal).toBe('memory-detail');
    expect(logic.activeMemoryComponentId).toBe(mem.id);
    logic.closeModal();
    expect(logic.activeModal).toBe('none');
    expect(logic.activeMemoryComponentId).toBeNull();

    // readMemory & writeMemory serialize behind workerQueue and work in Paused & Running states
    const hello = new Uint8Array(Array.from('Hello').map((c) => c.charCodeAt(0)));
    await logic.writeMemory(mem.id, 0x0010, hello);
    const readPaused = await logic.readMemory(mem.id, 0x0010, 5);
    expect(Array.from(readPaused.data)).toEqual(Array.from(hello));

    await logic.setRunState(true);
    await logic.writeMemory(mem.id, 0x0020, new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
    const readRunning = await logic.readMemory(mem.id, 0x0020, 4);
    expect(Array.from(readRunning.data)).toEqual([0xde, 0xad, 0xbe, 0xef]);
    await logic.setRunState(false);

    // updateComponentProps validates readOnly and initialChunks, clones chunks, and skips empty no-op
    expect(await logic.saveActiveProject()).toBe(true);
    expect(logic.isDirty).toBe(false);
    logic.updateComponentProps(mem.id, { params: { initialChunks: [] } });
    expect(logic.isDirty).toBe(false);

    // Invalid params rejected cleanly
    logic.updateComponentProps(mem.id, {
      params: { readOnly: 'yes' as unknown as boolean },
    });
    logic.updateComponentProps(mem.id, {
      params: { initialChunks: [{ offset: 0, dataB64: 'not-base64!' }] },
    });
    logic.updateComponentProps(mem.id, {
      params: {
        initialChunks: [
          { offset: 10, dataB64: encodeBase64(new Uint8Array([1, 2])) },
          { offset: 4, dataB64: encodeBase64(new Uint8Array([3, 4])) },
        ],
      },
    });
    const unchangedMem = logic.activeProject.schematic.components.find((c) => c.id === mem.id);
    expect(unchangedMem?.params.readOnly).toBe(false);
    expect(unchangedMem?.params.initialChunks).toBeUndefined();

    // Valid readOnly + initialChunks update is cloned and undoable
    const fullImg = new Uint8Array(65_536);
    fullImg.set(hello, 0);
    const mutableChunks = [...encodeMemoryChunks(fullImg)];
    logic.updateComponentProps(mem.id, {
      params: { readOnly: true, initialChunks: mutableChunks },
    });
    (mutableChunks as { offset: number; dataB64: string }[]).push({
      offset: 99,
      dataB64: encodeBase64(new Uint8Array([1])),
    });
    const updatedMem = logic.activeProject.schematic.components.find((c) => c.id === mem.id);
    expect(updatedMem?.params.readOnly).toBe(true);
    expect(updatedMem?.params.initialChunks?.length).toBe(1);

    // Clearing non-empty initialChunks via [] works and is undoable
    logic.updateComponentProps(mem.id, { params: { initialChunks: [] } });
    const clearedMem = logic.activeProject.schematic.components.find((c) => c.id === mem.id);
    expect(clearedMem?.params.initialChunks).toBeUndefined();
    expect(logic.undo()).toBe(true);
    expect(
      logic.activeProject.schematic.components.find((c) => c.id === mem.id)?.params.initialChunks
        ?.length,
    ).toBe(1);
    expect(logic.redo()).toBe(true);
    expect(
      logic.activeProject.schematic.components.find((c) => c.id === mem.id)?.params.initialChunks,
    ).toBeUndefined();

    // Deleting target component while Modal D is open clears modal state
    logic.openMemoryDetail(mem.id);
    expect(logic.activeModal).toBe('memory-detail');
    logic.deleteComponents([mem.id]);
    expect(logic.activeModal).toBe('none');
    expect(logic.activeMemoryComponentId).toBeNull();

    // Loading a new blank project clears Modal D if open
    const mem2 = logic.placeComponent('mem_rw_64k', { x: 2, y: 2 });
    expect(mem2).not.toBeNull();
    if (!mem2) return;
    logic.openMemoryDetail(mem2.id);
    expect(logic.activeModal).toBe('memory-detail');
    await logic.requestNewBlankProject();
    await logic.resolvePendingUnsavedAction('discard');
    expect(logic.activeModal).toBe('none');
    expect(logic.activeMemoryComponentId).toBeNull();

    // Live VRAM readVramRegion returns 25B ASCII and 256B dot-matrix regions after clock edge
    const inp = logic.placeComponent('io_input_8', { x: 0, y: 0 }, { params: { value: 0x41 } });
    const clk = logic.placeComponent('io_button', { x: 0, y: 10 });
    const ascii = logic.placeComponent('io_ascii_display', { x: 10, y: 0 });
    expect(inp && clk && ascii).toBeTruthy();
    if (!inp || !clk || !ascii) return;
    for (let i = 0; i < 8; i++) {
      logic.commitWireRoute([pt(5, 1 + i), pt(10, 1 + i)]);
    }
    logic.commitWireRoute([pt(2, 11), pt(7, 11), pt(7, 10), pt(10, 10)]);
    await logic.waitForWorkerSync();
    logic.pressButton(clk.id);
    await logic.stepTick();
    await logic.stepTick();
    logic.releaseButton(clk.id);
    const vramSnap = logic.readVramRegion(ascii.id);
    expect(vramSnap).not.toBeNull();
    expect(vramSnap?.data.byteLength).toBe(25);
    expect(vramSnap?.data[24]).toBe(0x41);
  });

  it('M5: createWorkspaceStore & UI templates satisfy 10-category palette, inspector panels, PixiCanvas, App & Modal D contracts', async () => {
    const store = createWorkspaceStore({ autoStartPolling: false });
    await store.init();
    const mem = store.placeComponent('mem_rw_64k', { x: 2, y: 2 });
    expect(mem).not.toBeNull();
    if (!mem) return;

    const revBefore = store.revision;
    store.openMemoryDetail(mem.id);
    expect(store.activeModal).toBe('memory-detail');
    expect(store.activeMemoryComponentId).toBe(mem.id);
    expect(store.revision).toBeGreaterThan(revBefore);

    await store.writeMemory(mem.id, 0, new Uint8Array([0x5a]));
    const readRes = await store.readMemory(mem.id, 0, 1);
    expect(readRes.data[0]).toBe(0x5a);
    store.closeModal();
    expect(store.activeModal).toBe('none');
    expect(store.activeMemoryComponentId).toBeNull();
    store.dispose();

    // PartsPalette 10-category exact order & zero WxH clutter
    const match = partsPaletteSvelteRaw.match(
      /const CATEGORIES:\s*readonly PaletteCategory\[\]\s*=\s*\[([\s\S]*?)\];/,
    );
    expect(match).not.toBeNull();
    const categories = [...(match?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(categories).toEqual(PALETTE_CATEGORY_ORDER);
    expect(partsPaletteSvelteRaw).not.toContain('W×H');
    for (const typeId of [
      'gate_xnor',
      'gate_and_4',
      'gate_and_8',
      'gate_nor_4',
      'gate_nor_8',
      'mux_2to1_1',
      'mux_4to1_1',
      'seq_roll_latch_8',
      'mem_rw_64k',
      'arith_alu_8',
      'io_ascii_display',
      'io_dot_matrix_16',
    ]) {
      expect(partsPaletteSvelteRaw).toContain(typeId);
    }

    // PropertyInspector COMP-022..036 branches
    for (const token of [
      'arith_alu_8',
      'ALU_OPCODE_TABLE',
      'mem_rw_64k',
      'Inspect / Edit Memory...',
      'openMemoryDetail',
      'io_ascii_display',
      'io_dot_matrix_16',
      'readVramRegion',
      'seq_roll_latch_8',
      'gate_xnor',
      'gate_and_4',
      'gate_nor_8',
      'mux_2to1_1',
      'mux_4to1_4',
    ]) {
      expect(propertyInspectorSvelteRaw).toContain(token);
    }

    // PixiCanvas & App wiring
    expect(pixiCanvasSvelteRaw).toContain('readVramRegion');
    expect(pixiCanvasSvelteRaw).toContain('onOpenMemoryDetail');
    expect(pixiCanvasSvelteRaw).toContain('openMemoryDetail');
    expect(pixiCanvasSvelteRaw).toContain('activePeekIc');

    expect(appSvelteRaw).toContain('MemoryDetailModal');
    expect(appSvelteRaw).toContain("'memory-detail'");

    // MemoryDetailModal contracts
    for (const token of [
      'role="dialog"',
      'aria-modal="true"',
      'setupModalFocus',
      'trapModalTabKey',
      'ReadMemory',
      'WriteMemory',
      '4096',
      '36',
      'Jump to Address',
      'Save edits to Initial Image',
      'Clear Memory...',
      'Restore Initial',
      'Refresh Live',
      'Unlock ROM Editing',
      'activePeekIc',
      'Byte-Order (BE)',
      'Little-Endian (LE)',
      'role="alert"',
      '0x20..0x7E',
      'Escape',
      'Backspace',
      'ArrowLeft',
      'ArrowRight',
      'isInteractiveEdit = $derived(canEdit && !isLoading && !isSaving)',
      'if (comp === null || !canEdit || isLoading || isSaving) return false;',
      'if (!canEdit || isLoading || isSaving) return;',
      'if (isLoading || isSaving)',
      'readonly={isSaving || isLoading}',
      'if (targetComp?.id !== targetId) return;',
      'const targetProjectId = workspace.project.id;',
      'const nextChunks = persistInitial ? encodeMemoryChunks(memoryBytes) : null;',
      'workspace.project.id === targetProjectId',
      'workspace.project.schematic.components.some((c) => c.id === targetId)',
      'if (targetComp !== null && targetComp.id !== targetId)',
      'disabled={!isInteractiveEdit}',
    ]) {
      expect(memoryDetailModalSvelteRaw).toContain(token);
    }
  });

  it('M5: serializes concurrent writeMemory, updateComponentProps (loadNetlist), and readMemory in strict FIFO order without breaking workerQueue on error', async () => {
    const { logic, simClient } = createTestWorkspace();
    disposables.push(logic);
    await logic.init();

    const mem = logic.placeComponent('mem_rw_64k', { x: 2, y: 2 });
    expect(mem).not.toBeNull();
    if (!mem) return;
    await logic.waitForWorkerSync();

    const events: string[] = [];
    const delay = (ms: number): Promise<void> =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      });

    const realWriteMemory = simClient.writeMemory.bind(simClient);
    const realReadMemory = simClient.readMemory.bind(simClient);
    const realLoadNetlist = simClient.loadNetlist.bind(simClient);

    vi.spyOn(simClient, 'writeMemory').mockImplementation(async (componentId, offset, data) => {
      events.push(`writeMemory:start:${offset}:${data[0] ?? 0}`);
      await delay(20);
      await realWriteMemory(componentId, offset, data);
      events.push(`writeMemory:end:${offset}:${data[0] ?? 0}`);
    });
    vi.spyOn(simClient, 'loadNetlist').mockImplementation(async (netlist, mode) => {
      events.push(`loadNetlist:start:${mode}`);
      await delay(20);
      await realLoadNetlist(netlist, mode);
      events.push(`loadNetlist:end:${mode}`);
    });
    vi.spyOn(simClient, 'readMemory').mockImplementation(async (componentId, offset, length) => {
      events.push(`readMemory:start:${offset}`);
      await delay(20);
      const res = await realReadMemory(componentId, offset, length);
      events.push(`readMemory:end:${offset}`);
      return res;
    });

    // Issue writeMemory without awaiting, yield a microtask, then call updateComponentProps + readMemory
    const writePromise = logic.writeMemory(mem.id, 0x10, new Uint8Array([0x55]));
    await Promise.resolve();
    logic.updateComponentProps(mem.id, { params: { readOnly: true } });
    const readPromise = logic.readMemory(mem.id, 0x10, 1);

    const [, readRes] = await Promise.all([writePromise, readPromise]);
    expect(readRes.data[0]).toBe(0x55);
    expect(events).toEqual([
      'writeMemory:start:16:85',
      'writeMemory:end:16:85',
      'loadNetlist:start:preserveState',
      'loadNetlist:end:preserveState',
      'readMemory:start:16',
      'readMemory:end:16',
    ]);

    // Caller error propagation leaves workerQueue intact for subsequent RPCs
    vi.spyOn(simClient, 'readMemory').mockRejectedValueOnce(new Error('Simulated read failure'));
    await expect(logic.readMemory(mem.id, 0x10, 1)).rejects.toThrow('Simulated read failure');

    const followUp = await logic.readMemory(mem.id, 0x10, 1);
    expect(followUp.data[0]).toBe(0x55);
  });

  it('M5/M6: exposes sessionEpoch on WorkspaceLogic & WorkspaceStore and guards post-await MemoryDetailModal mutations on same-project-ID reload', async () => {
    const memStorage = new InMemoryStorage();
    let idSeq = 1;
    let timeSeq = 1;
    const storageService = createProjectStorageService({
      localStorage: memStorage,
      idbFactory: new MemoryIDBFactory(),
      now: () => `2026-11-27T00:00:${String(timeSeq++).padStart(2, '0')}Z`,
      generateId: () => `id-${idSeq++}`,
    });
    storageService.savePreferences({
      gridVisible: true,
      snapToGrid: true,
      paletteCollapsed: false,
      zoomPercent: 100,
      pinnedEnabled: true,
    });
    const simClient = new SimulationClient({
      strictIsolation: false,
      initialMaxNodes: 128,
      ringCapacity: 64,
    });
    const store = createWorkspaceStore({
      simClient,
      storageService,
      rafScheduler: new MockRafScheduler(),
      autoStartPolling: false,
      now: () => `2026-11-27T00:00:${String(timeSeq++).padStart(2, '0')}Z`,
      generateId: () => `id-${idSeq++}`,
    });
    try {
      await store.init();
      const mem = store.placeComponent('mem_rw_64k', { x: 2, y: 2 });
      expect(mem).not.toBeNull();
      if (!mem) return;
      await store.waitForWorkerSync();
      expect(await store.saveActiveProject()).toBe(true);
      expect(store.isDirty).toBe(false);

      store.openMemoryDetail(mem.id);
      expect(store.activeModal).toBe('memory-detail');

      const targetId = mem.id;
      const targetProjectId = store.project.id;
      const targetSessionEpoch = store.sessionEpoch;
      expect(store.logic.sessionEpoch).toBe(targetSessionEpoch);

      let markWriteStarted!: () => void;
      const writeStarted = new Promise<void>((resolve) => {
        markWriteStarted = resolve;
      });
      let resolveWrite!: () => void;
      const writeGate = new Promise<void>((resolve) => {
        resolveWrite = resolve;
      });
      const realWriteMemory = simClient.writeMemory.bind(simClient);
      vi.spyOn(simClient, 'writeMemory').mockImplementationOnce(
        async (componentId, offset, data) => {
          markWriteStarted();
          await writeGate;
          await realWriteMemory(componentId, offset, data);
        },
      );

      const memBuf = new Uint8Array(65_536);
      memBuf[0] = 0xab;
      const nextChunks = encodeMemoryChunks(memBuf);
      const inFlightWrite = store.writeMemory(targetId, 0, new Uint8Array([0xab]));
      await writeStarted;

      // Reload the exact same project ID while writeMemory is still in flight
      await store.requestOpenProject(targetProjectId);
      expect(store.project.id).toBe(targetProjectId);
      expect(store.sessionEpoch).toBeGreaterThan(targetSessionEpoch);
      expect(store.logic.sessionEpoch).toBe(store.sessionEpoch);
      expect(store.activeModal).toBe('none');

      resolveWrite();
      await inFlightWrite;
      await store.waitForWorkerSync();

      // Mirror MemoryDetailModal.commitMemoryWrite post-await guard: project.id matches, but sessionEpoch does not
      expect(store.project.id === targetProjectId).toBe(true);
      expect(store.project.schematic.components.some((c) => c.id === targetId)).toBe(true);
      expect(store.sessionEpoch === targetSessionEpoch).toBe(false);
      if (
        store.sessionEpoch === targetSessionEpoch &&
        store.project.id === targetProjectId &&
        store.project.schematic.components.some((c) => c.id === targetId)
      ) {
        store.updateComponentProps(targetId, {
          params: { initialChunks: nextChunks },
        });
      }

      expect(store.isDirty).toBe(false);
      const reloadedMem = store.project.schematic.components.find((c) => c.id === targetId);
      expect(reloadedMem?.params.initialChunks).toBeUndefined();

      expect(memoryDetailModalSvelteRaw).toContain(
        'const targetSessionEpoch = workspace.sessionEpoch;',
      );
      expect(memoryDetailModalSvelteRaw).toContain('workspace.sessionEpoch === targetSessionEpoch');
      expect(memoryDetailModalSvelteRaw).toContain('workspace.sessionEpoch !== targetSessionEpoch');
      expect(memoryDetailModalSvelteRaw).toContain('lastLoadedSessionEpoch');
    } finally {
      store.dispose();
    }
  });

  it('T5: activePeekIc suppresses getComponentPinNodes, getComponentPinStates, and readVramRegion root ID aliasing', async () => {
    const { logic: setupLogic } = createTestWorkspace();
    disposables.push(setupLogic);
    await setupLogic.init();

    // Create a Custom IC containing an io_ascii_display
    const pIn = setupLogic.placeComponent('port_input', { x: 0, y: 0 }, { label: 'clk' });
    const innerDisp = setupLogic.placeComponent('io_ascii_display', {
      x: 10,
      y: 0,
    });
    expect(pIn && innerDisp).toBeTruthy();
    if (!pIn || !innerDisp) return;

    setupLogic.setPackageIcName('PeekGuard');
    expect(setupLogic.confirmPackageIc()).toBe(true);
    const peekType = normalizeCustomIcTypeId('PeekGuard');
    const icDef = setupLogic.customIcRegistry.get(peekType);
    expect(icDef).toBeDefined();
    if (!icDef) return;

    setupLogic.selectComponents(
      setupLogic.activeProject.schematic.components.map((c) => c.id),
      setupLogic.activeProject.schematic.wires.map((w) => w.id),
    );
    setupLogic.deleteSelected();

    const rootDisp = setupLogic.placeComponent('io_ascii_display', {
      x: 20,
      y: 0,
    });
    const icComp = setupLogic.placeComponent(peekType, { x: 0, y: 0 });
    const rootClk = setupLogic.placeComponent('io_clock', { x: 0, y: 12 });
    expect(rootDisp && icComp && rootClk).toBeTruthy();
    if (!rootDisp || !icComp || !rootClk) return;

    const remappedIc = {
      ...icDef,
      schematic: {
        ...icDef.schematic,
        components: icDef.schematic.components.map((c) =>
          c.typeId === 'io_ascii_display' ? { ...c, id: rootDisp.id } : c,
        ),
      },
    };
    const { storageService, raf } = createTestWorkspace();
    const logic = createWorkspaceLogic({
      initialProject: { ...setupLogic.activeProject, customIcs: [remappedIc] },
      autoStartPolling: false,
      simClient: new SimulationClient({
        strictIsolation: false,
        initialMaxNodes: 128,
        ringCapacity: 64,
      }),
      storageService,
      rafScheduler: raf,
    });
    disposables.push(logic);
    await logic.init();
    await logic.waitForWorkerSync();

    expect(logic.getComponentPinNodes(rootDisp.id)).toBeDefined();
    expect(logic.readVramRegion(rootDisp.id)).not.toBeNull();

    logic.enterIcPeek(icComp.typeId);
    expect(logic.activePeekIc).not.toBeNull();
    // Colliding ID inside activePeekIc is isolated from root pin/VRAM state
    expect(logic.getComponentPinNodes(rootDisp.id)).toBeUndefined();
    expect(logic.getComponentPinStates(rootDisp.id)).toEqual({});
    expect(logic.readVramRegion(rootDisp.id)).toBeNull();
    // Non-aliased root simulation components remain inspectable while peeking (T1-P3-F11-03)
    expect(logic.getComponentPinStates(rootClk.id).out).toBeDefined();
  });

  it('R4: isolates overlapping pins on placeComponent and duplicateSelected while restoring auto-connect on drag-move and explicit commitWireRoute', async () => {
    const { logic } = createTestWorkspace();
    disposables.push(logic);
    await logic.init();

    // Base circuit: SW (0,0) [out=(2,1)] -> wire (2,1)->(12,1) -> LED (12,0) [in=(12,1)]
    const sw = logic.placeComponent('io_switch', { x: 0, y: 0 });
    const led = logic.placeComponent('io_led', { x: 12, y: 0 });
    expect(sw && led).toBeTruthy();
    if (!sw || !led) return;
    logic.commitWireRoute([
      { x: asGridX(2), y: asGridY(1) },
      { x: asGridX(12), y: asGridY(1) },
    ]);
    const mainNode = logic.getComponentPinNodes(sw.id)?.out;
    expect(mainNode).toBeDefined();
    expect(logic.getComponentPinNodes(led.id)?.in).toBe(mainNode);
    expect(logic.lastValidJunctionPoints).toHaveLength(0);

    // 1. placeComponent (canvas drop) onto live wire isolates overlapping pins & avoids contention/junctions
    const droppedNot = logic.placeComponent('gate_not', { x: 5, y: 0 }); // in=(5,1), out=(8,1) both on wire!
    expect(droppedNot).not.toBeNull();
    if (!droppedNot) return;
    expect(droppedNot.isolatedPins).toEqual(['in', 'out']);
    expect(logic.hasCompileErrors).toBe(false);
    expect(logic.lastValidJunctionPoints).toHaveLength(0);
    expect(logic.getComponentPinNodes(droppedNot.id)?.in).not.toBe(mainNode);
    expect(logic.getComponentPinNodes(droppedNot.id)?.out).not.toBe(mainNode);

    // Undo/Redo of dropped component preserves/removes isolation cleanly
    expect(logic.undo()).toBe(true);
    expect(logic.activeProject.schematic.components).toHaveLength(2);
    expect(logic.redo()).toBe(true);
    expect(
      logic.activeProject.schematic.components.find((c) => c.id === droppedNot.id)?.isolatedPins,
    ).toEqual(['in', 'out']);

    // 2. Dragging the dropped isolated component along/onto wire clears isolatedPins, splits wire, and auto-connects
    const sw2 = logic.placeComponent('io_switch', { x: 4, y: 4 }); // out=(6,5)
    const led2 = logic.placeComponent('io_led', { x: 14, y: 4 }); // in=(14,5)
    expect(sw2 && led2).toBeTruthy();
    if (!sw2 || !led2) return;
    logic.commitWireRoute([
      { x: asGridX(6), y: asGridY(5) },
      { x: asGridX(14), y: asGridY(5) },
    ]);
    const net2Node = logic.getComponentPinNodes(sw2.id)?.out;
    expect(net2Node).toBeDefined();

    // Drop a second io_switch at (8,4) -> out=(10,5) on net2 wire (isolated -> zero contention)
    const droppedSw = logic.placeComponent('io_switch', { x: 8, y: 4 });
    expect(droppedSw?.isolatedPins).toEqual(['out']);
    expect(logic.hasCompileErrors).toBe(false);

    // Drop an LED onto net2 wire at (12,4) -> in=(12,5) isolated, then drag it by (1,0) to (13,4) -> in=(13,5) on net2!
    const droppedLed = logic.placeComponent('io_led', { x: 12, y: 4 });
    expect(droppedLed?.isolatedPins).toEqual(['in']);
    if (!droppedLed) return;
    expect(logic.getComponentPinNodes(droppedLed.id)?.in).not.toBe(net2Node);

    logic.moveComponentsWithRubberBand([droppedLed.id], 1, 0);
    const draggedLed = logic.activeProject.schematic.components.find((c) => c.id === droppedLed.id);
    expect(draggedLed?.x).toBe(13);
    expect(Object.hasOwn(draggedLed ?? {}, 'isolatedPins')).toBe(false);
    expect(logic.getComponentPinNodes(droppedLed.id)?.in).toBe(net2Node);

    // Undo drag restores isolatedPins and disconnects from net2
    expect(logic.undo()).toBe(true);
    const undoneLed = logic.activeProject.schematic.components.find((c) => c.id === droppedLed.id);
    expect(undoneLed?.isolatedPins).toEqual(['in']);
    expect(logic.getComponentPinNodes(droppedLed.id)?.in).not.toBe(net2Node);

    // 3. Explicit commitWireRoute ending on isolated pin clears ONLY that endpoint's isolation
    // First test mid-segment pass-through does NOT clear droppedNot's 'in' at (5,1)
    logic.commitWireRoute([
      { x: asGridX(5), y: asGridY(-1) },
      { x: asGridX(5), y: asGridY(3) },
    ]);
    expect(
      logic.activeProject.schematic.components.find((c) => c.id === droppedNot.id)?.isolatedPins,
    ).toEqual(['in', 'out']);

    // Connect explicit wire from (12,7) -> (12,5) ending at droppedLed.in (12,5): clears 'in' and attaches to net2!
    logic.commitWireRoute([
      { x: asGridX(12), y: asGridY(7) },
      { x: asGridX(12), y: asGridY(5) },
    ]);
    const routedLed = logic.activeProject.schematic.components.find((c) => c.id === droppedLed.id);
    expect(Object.hasOwn(routedLed ?? {}, 'isolatedPins')).toBe(false);
    expect(logic.getComponentPinNodes(droppedLed.id)?.in).toBe(net2Node);

    expect(logic.undo()).toBe(true);
    expect(
      logic.activeProject.schematic.components.find((c) => c.id === droppedLed.id)?.isolatedPins,
    ).toEqual(['in']);
    expect(logic.getComponentPinNodes(droppedLed.id)?.in).not.toBe(net2Node);
  });

  it('M4-R3: updateComponentProps gates pinned by isPinnableIoType, normalizes false no-op, supports Undo/Redo, and PropertyInspector exposes zoom-pinning controls', async () => {
    const { logic } = createTestWorkspace();
    disposables.push(logic);
    await logic.init();

    const pinnableTypes = [
      'io_button',
      'io_switch',
      'io_input_8',
      'io_led',
      'io_7seg',
      'io_color_led',
      'io_scope_8',
      'io_ascii_display',
      'io_dot_matrix_16',
    ] as const;

    for (const [i, typeId] of pinnableTypes.entries()) {
      const comp = logic.placeComponent(typeId, { x: i * 20, y: 0 });
      expect(comp).not.toBeNull();
      if (!comp) return;

      // false -> false is a clean no-op without emitting an undo entry or dirtying project
      await logic.saveActiveProject();
      expect(logic.isDirty).toBe(false);
      const projBeforeNoop = logic.activeProject;
      logic.updateComponentProps(comp.id, { params: { pinned: false } });
      expect(logic.isDirty).toBe(false);
      expect(logic.activeProject).toBe(projBeforeNoop);

      // false -> true sets pinned: true and is undoable
      logic.updateComponentProps(comp.id, { params: { pinned: true } });
      expect(logic.canUndo).toBe(true);
      expect(logic.isDirty).toBe(true);
      expect(
        logic.activeProject.schematic.components.find((c) => c.id === comp.id)?.params.pinned,
      ).toBe(true);

      // true -> true is a clean no-op
      const projPinned = logic.activeProject;
      logic.updateComponentProps(comp.id, { params: { pinned: true } });
      expect(logic.activeProject).toBe(projPinned);

      // true -> false omits pinned and is undoable back to pinned: true
      logic.updateComponentProps(comp.id, { params: { pinned: false } });
      const unpinned = logic.activeProject.schematic.components.find((c) => c.id === comp.id);
      expect(Object.hasOwn(unpinned?.params ?? {}, 'pinned')).toBe(false);

      expect(logic.undo()).toBe(true);
      expect(
        logic.activeProject.schematic.components.find((c) => c.id === comp.id)?.params.pinned,
      ).toBe(true);
    }

    // Non-pinnable types reject pinned: true and invalid types are rejected cleanly
    const clk = logic.placeComponent('io_clock', { x: 0, y: 20 });
    const gate = logic.placeComponent('gate_not', { x: 6, y: 20 });
    expect(clk && gate).toBeTruthy();
    if (!clk || !gate) return;
    await logic.saveActiveProject();
    expect(logic.isDirty).toBe(false);
    const projClock = logic.activeProject;
    logic.updateComponentProps(clk.id, { params: { pinned: true } });
    logic.updateComponentProps(gate.id, { params: { pinned: true } });
    logic.updateComponentProps(clk.id, {
      params: { pinned: 'yes' as unknown as boolean },
    });
    expect(logic.isDirty).toBe(false);
    expect(logic.activeProject).toBe(projClock);
    expect(
      Object.hasOwn(
        logic.activeProject.schematic.components.find((c) => c.id === clk.id)?.params ?? {},
        'pinned',
      ),
    ).toBe(false);

    // PropertyInspector.svelte contract tokens
    expect(propertyInspectorSvelteRaw).toContain('isPinnableIoType(selectedComp.typeId)');
    expect(propertyInspectorSvelteRaw).toContain('PINNED HUD DISPLAY');
    expect(propertyInspectorSvelteRaw).toContain('Pin to corner HUD');
    expect(propertyInspectorSvelteRaw).toContain(
      'Docks a live 100%-scale card in the top-right corner HUD across all zoom and pan views without wires.',
    );
    expect(propertyInspectorSvelteRaw).toContain('(Global Pinned toggle is currently OFF.)');
    expect(propertyInspectorSvelteRaw).toContain('disabled={workspace.activePeekIc !== null}');
  });

  it('toggles global pinnedEnabled via togglePinnedEnabled() and plain P shortcut non-destructively with input/modal/peek guards', async () => {
    const { logic, storageService } = createTestWorkspace();
    disposables.push(logic);
    await logic.init();

    // Place and pin a display, then save so project starts clean with empty undo history
    const dot = logic.placeComponent(
      'io_dot_matrix_16',
      { x: 4, y: 4 },
      { params: { pinned: true } },
    );
    expect(dot).not.toBeNull();
    if (!dot) return;
    await logic.saveActiveProject();
    expect(logic.isDirty).toBe(false);
    expect(logic.preferences.pinnedEnabled).toBe(true);

    const revBeforeToggle = logic.activeProject;
    const canUndoBefore = logic.canUndo;

    // 1. togglePinnedEnabled updates preference & persists without dirtying project or mutating params.pinned
    logic.togglePinnedEnabled();
    expect(logic.preferences.pinnedEnabled).toBe(false);
    expect(storageService.loadPreferences().pinnedEnabled).toBe(false);
    expect(logic.isDirty).toBe(false);
    expect(logic.canUndo).toBe(canUndoBefore);
    expect(logic.activeProject).toBe(revBeforeToggle);
    expect(
      logic.activeProject.schematic.components.find((c) => c.id === dot.id)?.params.pinned,
    ).toBe(true);

    // 2. Plain P / p toggles back ON and OFF
    expect(logic.handleKeyDown({ key: 'p', targetTagName: 'BODY' })).toEqual({
      handled: true,
      preventDefault: true,
    });
    expect(logic.preferences.pinnedEnabled).toBe(true);
    expect(logic.handleKeyDown({ key: 'P', targetTagName: 'BODY' })).toEqual({
      handled: true,
      preventDefault: true,
    });
    expect(logic.preferences.pinnedEnabled).toBe(false);

    // 3. Modifiers (Shift, Ctrl, Meta, Alt) do not trigger P shortcut
    expect(logic.handleKeyDown({ key: 'P', shiftKey: true, targetTagName: 'BODY' }).handled).toBe(
      false,
    );
    expect(logic.handleKeyDown({ key: 'p', ctrlKey: true, targetTagName: 'BODY' }).handled).toBe(
      false,
    );
    expect(logic.handleKeyDown({ key: 'p', metaKey: true, targetTagName: 'BODY' }).handled).toBe(
      false,
    );
    expect(logic.handleKeyDown({ key: 'p', altKey: true, targetTagName: 'BODY' }).handled).toBe(
      false,
    );
    expect(logic.preferences.pinnedEnabled).toBe(false);

    // 4. Text input & modal guards ignore P
    expect(logic.handleKeyDown({ key: 'p', targetTagName: 'INPUT' }).handled).toBe(false);
    expect(logic.handleKeyDown({ key: 'p', targetTagName: 'TEXTAREA' }).handled).toBe(false);
    expect(logic.handleKeyDown({ key: 'p', targetIsContentEditable: true }).handled).toBe(false);
    await logic.openProjectManagerModal();
    expect(logic.activeModal).toBe('project-manager');
    expect(logic.handleKeyDown({ key: 'p', targetTagName: 'BODY' }).handled).toBe(false);
    logic.closeModal();

    // 5. Subcircuit peek mode ignores P shortcut
    const sw = logic.placeComponent('port_input', { x: 0, y: 0 }, { label: 'A' });
    const out = logic.placeComponent('port_output', { x: 6, y: 0 }, { label: 'Y' });
    expect(sw && out).toBeTruthy();
    logic.openPackageIcModal();
    logic.setPackageIcName('Peek Pin Test');
    expect(logic.confirmPackageIc()).toBe(true);
    const ic = logic.placeComponent('custom_peek_pin_test', { x: 10, y: 10 });
    expect(ic).not.toBeNull();
    if (!ic) return;
    logic.enterIcPeek(ic.typeId);
    expect(logic.activePeekIc).not.toBeNull();
    expect(logic.handleKeyDown({ key: 'p', targetTagName: 'BODY' })).toEqual({
      handled: false,
      preventDefault: false,
    });
    expect(logic.preferences.pinnedEnabled).toBe(false);
    logic.exitIcPeek();

    // 6. SchematicViewport.svelte & PixiCanvas.svelte contract tokens for corner HUD toggle & inset
    expect(schematicViewportSvelteRaw).toContain('.pinned-pill');
    expect(schematicViewportSvelteRaw).toContain('workspace.togglePinnedEnabled()');
    expect(schematicViewportSvelteRaw).toContain(
      "Pinned: {workspace.preferences.pinnedEnabled ? 'ON' : 'OFF'}",
    );
    expect(schematicViewportSvelteRaw).toContain(
      'aria-pressed={workspace.preferences.pinnedEnabled}',
    );
    expect(schematicViewportSvelteRaw).toContain('hudTopInset');
    expect(pixiCanvasSvelteRaw).toContain('pinnedEnabled:');
    expect(pixiCanvasSvelteRaw).toContain('hudTopInset:');

    // 7. WorkspaceStore forwards togglePinnedEnabled() and exposes updated preferences
    const store = createWorkspaceStore({
      storageService,
      autoStartPolling: false,
      rafScheduler: new MockRafScheduler(),
    });
    try {
      await store.init();
      const before = store.preferences.pinnedEnabled;
      const revBefore = store.revision;
      store.togglePinnedEnabled();
      expect(store.preferences.pinnedEnabled).toBe(!before);
      expect(store.revision).toBeGreaterThan(revBefore);
      store.togglePinnedEnabled();
      expect(store.preferences.pinnedEnabled).toBe(before);
    } finally {
      store.dispose();
    }
  });

  it('M4: manages NoteEditorModal state across openNoteEditor, Peek read-only, clearing lifecycle, updateComponentProps text validation, and UI templates', async () => {
    const { logic, storageService } = createTestWorkspace();
    disposables.push(logic);
    await logic.init();

    const note = logic.placeComponent('anno_note', { x: 2, y: 2 });
    const inlineNote = logic.placeComponent('anno_inline_note', { x: 8, y: 2 });
    const box = logic.placeComponent('anno_box', { x: 24, y: 2 });
    const andGate = logic.placeComponent('gate_and', { x: 2, y: 10 });
    expect(note && inlineNote && box && andGate).toBeTruthy();
    if (!note || !inlineNote || !box || !andGate) return;

    // 1. openNoteEditor rejects non-note and missing component IDs
    logic.openNoteEditor(box.id);
    expect(logic.activeModal).toBe('none');
    expect(logic.activeNoteComponentId).toBeNull();

    logic.openNoteEditor(andGate.id);
    expect(logic.activeModal).toBe('none');
    expect(logic.activeNoteComponentId).toBeNull();

    logic.openNoteEditor(asComponentId(999_999));
    expect(logic.activeModal).toBe('none');
    expect(logic.activeNoteComponentId).toBeNull();

    // 2. openNoteEditor opens for anno_note & anno_inline_note and clears on closeModal / modal switch
    logic.openNoteEditor(note.id);
    expect(logic.activeModal).toBe('note-editor');
    expect(logic.activeNoteComponentId).toBe(note.id);
    expect(logic.activeMemoryComponentId).toBeNull();

    // Escape inside TEXTAREA or INPUT closes note-editor
    expect(logic.handleKeyDown({ key: 'Enter', targetTagName: 'TEXTAREA' })).toEqual({
      handled: false,
      preventDefault: false,
    });
    expect(
      logic.handleKeyDown({
        key: 'Enter',
        ctrlKey: true,
        targetTagName: 'TEXTAREA',
      }),
    ).toEqual({
      handled: false,
      preventDefault: false,
    });
    expect(logic.handleKeyDown({ key: 'Escape', targetTagName: 'TEXTAREA' })).toEqual({
      handled: true,
      preventDefault: true,
    });
    expect(logic.activeModal).toBe('none');
    expect(logic.activeNoteComponentId).toBeNull();

    logic.openNoteEditor(inlineNote.id);
    expect(logic.activeModal).toBe('note-editor');
    expect(logic.activeNoteComponentId).toBe(inlineNote.id);

    logic.closeModal();
    expect(logic.activeModal).toBe('none');
    expect(logic.activeNoteComponentId).toBeNull();

    // Switching to other modals clears activeNoteComponentId
    logic.openNoteEditor(note.id);
    await logic.openProjectManagerModal();
    expect(logic.activeModal).toBe('project-manager');
    expect(logic.activeNoteComponentId).toBeNull();

    logic.openNoteEditor(note.id);
    logic.openPackageIcModal();
    expect(logic.activeModal).toBe('package-ic');
    expect(logic.activeNoteComponentId).toBeNull();

    const mem = logic.placeComponent('mem_rw_64k', { x: 40, y: 2 });
    expect(mem).not.toBeNull();
    if (!mem) return;
    logic.openNoteEditor(note.id);
    logic.openMemoryDetail(mem.id);
    expect(logic.activeModal).toBe('memory-detail');
    expect(logic.activeMemoryComponentId).toBe(mem.id);
    expect(logic.activeNoteComponentId).toBeNull();

    logic.openNoteEditor(note.id);
    expect(logic.activeModal).toBe('note-editor');
    expect(logic.activeNoteComponentId).toBe(note.id);
    expect(logic.activeMemoryComponentId).toBeNull();
    logic.closeModal();

    // 3. Delete / Undo / Redo clearNoteEditorIfTargetMissing behavior
    logic.openNoteEditor(note.id);
    // Unrelated update on inlineNote keeps note-editor open
    logic.updateComponentProps(inlineNote.id, {
      params: { lineStyle: 'solid' },
    });
    expect(logic.activeModal).toBe('note-editor');
    expect(logic.activeNoteComponentId).toBe(note.id);

    // Deleting active note target closes modal; undo keeps closed; deleting after reopen closes
    logic.deleteComponents([note.id]);
    expect(logic.activeModal).toBe('none');
    expect(logic.activeNoteComponentId).toBeNull();
    expect(logic.undo()).toBe(true);
    expect(logic.activeProject.schematic.components.some((c) => c.id === note.id)).toBe(true);

    // Reopen note, then redo the delete -> clearNoteEditorIfTargetMissing closes modal
    logic.openNoteEditor(note.id);
    expect(logic.activeModal).toBe('note-editor');
    expect(logic.redo()).toBe(true);
    expect(logic.activeModal).toBe('none');
    expect(logic.activeNoteComponentId).toBeNull();

    // Undo restoring note, then place+open another note and undo its placement -> closes modal
    expect(logic.undo()).toBe(true);
    const tempNote = logic.placeComponent('anno_note', { x: 30, y: 10 });
    expect(tempNote).not.toBeNull();
    if (!tempNote) return;
    logic.openNoteEditor(tempNote.id);
    expect(logic.activeModal).toBe('note-editor');
    expect(logic.undo()).toBe(true);
    expect(logic.activeModal).toBe('none');
    expect(logic.activeNoteComponentId).toBeNull();

    // 4. updateComponentProps text normalization, length guard, empty undefined-vs-'' no-op, and anno_inline_note props
    await logic.saveActiveProject();
    expect(logic.isDirty).toBe(false);

    // Build a component missing params.text (legacy/imported shape) via executeCommand or check initial
    const legacyId = asComponentId(8888);
    const legacyDoc = {
      ...logic.activeProject,
      schematic: {
        ...logic.activeProject.schematic,
        components: [
          ...logic.activeProject.schematic.components,
          {
            id: legacyId,
            typeId: 'anno_note' as const,
            x: asGridX(10),
            y: asGridY(12),
            rotation: 0 as const,
            label: 'Legacy Note',
            params: {},
          },
        ],
      },
    };
    const legacyLogic = createWorkspaceLogic({
      initialProject: legacyDoc,
      storageService,
      autoStartPolling: false,
      rafScheduler: new MockRafScheduler(),
    });
    disposables.push(legacyLogic);
    await legacyLogic.init();
    expect(legacyLogic.canUndo).toBe(false);
    expect(legacyLogic.isDirty).toBe(false);

    // Saving empty text '' on component with params.text === undefined must NOT push no-op undo entry
    legacyLogic.updateComponentProps(legacyId, {
      label: 'Legacy Note',
      params: { text: '' },
    });
    expect(legacyLogic.canUndo).toBe(false);
    expect(legacyLogic.isDirty).toBe(false);

    // Non-string or > MAX_NOTE_TEXT_LENGTH rejected silently
    legacyLogic.updateComponentProps(legacyId, {
      params: { text: 123 as unknown as string },
    });
    expect(legacyLogic.canUndo).toBe(false);
    legacyLogic.updateComponentProps(legacyId, {
      params: { text: 'a'.repeat(MAX_NOTE_TEXT_LENGTH + 1) },
    });
    expect(legacyLogic.canUndo).toBe(false);

    // Normalization of \r\n, \r, and stripping control chars (keeping \n and \t) in atomic command
    legacyLogic.updateComponentProps(legacyId, {
      label: 'Updated Title',
      rotation: 90,
      params: { text: 'Line 1\r\nLine\t2\u0007\rLine 3' },
    });
    expect(legacyLogic.canUndo).toBe(true);
    const updatedLegacy = legacyLogic.activeProject.schematic.components.find(
      (c) => c.id === legacyId,
    );
    expect(updatedLegacy?.label).toBe('Updated Title');
    expect(updatedLegacy?.rotation).toBe(0);
    expect(updatedLegacy?.params.text).toBe('Line 1\nLine\t2\nLine 3');
    expect(legacyLogic.undo()).toBe(true);
    const undoneLegacy = legacyLogic.activeProject.schematic.components.find(
      (c) => c.id === legacyId,
    );
    expect(undoneLegacy?.label).toBe('Legacy Note');
    expect(undoneLegacy?.params.text).toBeUndefined();

    // anno_inline_note width/height (2..100), lineStyle, fontSize validation
    logic.updateComponentProps(inlineNote.id, {
      label: 'Opcode Ref',
      params: {
        width: 18,
        height: 10,
        lineStyle: 'dashed',
        fontSize: 'lg',
        text: '000 ADD\n001 SUB',
      },
    });
    const editedInline = logic.activeProject.schematic.components.find(
      (c) => c.id === inlineNote.id,
    );
    expect(editedInline?.label).toBe('Opcode Ref');
    expect(editedInline?.params.width).toBe(18);
    expect(editedInline?.params.height).toBe(10);
    expect(editedInline?.params.lineStyle).toBe('dashed');
    expect(editedInline?.params.fontSize).toBe('lg');
    expect(editedInline?.params.text).toBe('000 ADD\n001 SUB');

    // Out-of-range dimensions rejected
    logic.updateComponentProps(inlineNote.id, { params: { width: 1 } });
    logic.updateComponentProps(inlineNote.id, { params: { height: 101 } });
    const afterInvalidDim = logic.activeProject.schematic.components.find(
      (c) => c.id === inlineNote.id,
    );
    expect(afterInvalidDim?.params.width).toBe(18);
    expect(afterInvalidDim?.params.height).toBe(10);

    // 5. Custom IC Peek read-only note access & peek transitions clear modal
    const pIn = logic.placeComponent('port_input', { x: 0, y: 20 }, { label: 'A' });
    const pOut = logic.placeComponent('port_output', { x: 6, y: 20 }, { label: 'Y' });
    const icNote = logic.placeComponent(
      'anno_note',
      { x: 2, y: 24 },
      { label: 'Internal Note', params: { text: 'Inside IC' } },
    );
    expect(pIn && pOut && icNote).toBeTruthy();
    if (!pIn || !pOut || !icNote) return;
    logic.openPackageIcModal();
    logic.setPackageIcName('Note Peek Chip');
    expect(logic.confirmPackageIc()).toBe(true);
    const customIc = logic.placeComponent('custom_note_peek_chip', {
      x: 20,
      y: 20,
    });
    expect(customIc).not.toBeNull();
    if (!customIc) return;

    // Entering IC Peek closes any open note-editor
    logic.openNoteEditor(note.id);
    expect(logic.activeModal).toBe('note-editor');
    logic.enterIcPeek(customIc.typeId);
    expect(logic.activeModal).toBe('none');
    expect(logic.activeNoteComponentId).toBeNull();

    // Opening note inside Peek resolves from cachedPeekIc.schematic.components
    const peekNoteComp = logic.activePeekIc?.schematic.components.find(
      (c) => c.typeId === 'anno_note' && c.label === 'Internal Note',
    );
    expect(peekNoteComp).toBeDefined();
    if (!peekNoteComp) return;
    logic.openNoteEditor(peekNoteComp.id);
    expect(logic.activeModal).toBe('note-editor');
    expect(logic.activeNoteComponentId).toBe(peekNoteComp.id);

    // Exiting Peek closes note-editor
    logic.exitIcPeek();
    expect(logic.activeModal).toBe('none');
    expect(logic.activeNoteComponentId).toBeNull();

    // Re-enter and test exitAllIcPeek
    logic.enterIcPeek(customIc.typeId);
    logic.openNoteEditor(peekNoteComp.id);
    expect(logic.activeModal).toBe('note-editor');
    logic.exitAllIcPeek();
    expect(logic.activeModal).toBe('none');
    expect(logic.activeNoteComponentId).toBeNull();

    // resetSessionForLoadedProject (new blank project) closes note-editor
    logic.openNoteEditor(note.id);
    await logic.saveActiveProject();
    await logic.requestNewBlankProject();
    expect(logic.activeModal).toBe('none');
    expect(logic.activeNoteComponentId).toBeNull();

    // 6. WorkspaceStore exposes activeNoteComponentId & openNoteEditor
    const store = createWorkspaceStore({
      storageService,
      autoStartPolling: false,
      rafScheduler: new MockRafScheduler(),
    });
    try {
      await store.init();
      const sNote = store.placeComponent('anno_note', { x: 4, y: 4 });
      expect(sNote).not.toBeNull();
      if (!sNote) return;
      const revBefore = store.revision;
      store.openNoteEditor(sNote.id);
      expect(store.activeModal).toBe('note-editor');
      expect(store.activeNoteComponentId).toBe(sNote.id);
      expect(store.revision).toBeGreaterThan(revBefore);
      store.closeModal();
      expect(store.activeModal).toBe('none');
      expect(store.activeNoteComponentId).toBeNull();
    } finally {
      store.dispose();
    }

    // 7. ?raw template contracts for NoteEditorModal, App, PixiCanvas, PropertyInspector, PartsPalette
    for (const token of [
      'role="dialog"',
      'aria-modal="true"',
      'aria-labelledby="note-editor-title"',
      'setupModalFocus',
      'trapModalTabKey',
      'MAX_NOTE_TEXT_LENGTH',
      'normalizeNoteText',
      'readonly={isPeekMode}',
      'disabled={isPeekMode}',
      'Custom IC Peek Mode (Read-Only)',
      'Save Note',
      'Unsaved changes',
    ]) {
      expect(noteEditorModalSvelteRaw).toContain(token);
    }
    expect(noteEditorModalSvelteRaw).not.toContain('contenteditable');
    expect(noteEditorModalSvelteRaw).not.toContain('execCommand');
    expect(noteEditorModalSvelteRaw).not.toContain('<script src="http');

    expect(appSvelteRaw).toContain('NoteEditorModal');
    expect(appSvelteRaw).toContain("'note-editor'");
    expect(appSvelteRaw).toContain('onkeydown={handleGlobalKeyDown}');
    expect(appSvelteRaw).toContain('onblur={() => workspace.handleWindowBlur()}');

    expect(pixiCanvasSvelteRaw).toContain('onOpenNoteEditor');
    expect(pixiCanvasSvelteRaw).toContain('workspace.openNoteEditor(componentId)');

    for (const token of [
      "selectedComp.typeId === 'anno_box'",
      "selectedComp.typeId === 'anno_label'",
      "selectedComp.typeId === 'anno_note'",
      "selectedComp.typeId === 'anno_inline_note'",
      "comp.typeId === 'anno_inline_note' ? 10 : 8",
      'Header Label',
      'Edit Note Text...',
      'View Note Text...',
      'openNoteEditor',
      'white-space: pre-wrap',
      'Width (u)',
      'Height (u)',
      'Line Style',
      'Text Size',
    ]) {
      expect(propertyInspectorSvelteRaw).toContain(token);
    }

    expect(partsPaletteSvelteRaw).toContain("item.typeId === 'anno_box'");
    expect(partsPaletteSvelteRaw).toContain("item.typeId === 'anno_label'");
    expect(partsPaletteSvelteRaw).toContain("item.typeId === 'anno_note'");
    expect(partsPaletteSvelteRaw).toContain("item.typeId === 'anno_inline_note'");
    expect(partsPaletteSvelteRaw).not.toContain('W×H');
  });

  it('M4: manages io_ascii_input default 65, live capture state machine, Enter/Backspace/Delete/Escape/shortcut guards, reset preservation, Store parity, and UI templates', async () => {
    const { logic } = createTestWorkspace();
    disposables.push(logic);
    await logic.init();

    // 1. Placed io_ascii_input defaults omitted value to 65 ('A'), while io_input_8 stays 0
    const asciiKey = logic.placeComponent('io_ascii_input', { x: 2, y: 2 });
    const in8 = logic.placeComponent('io_input_8', { x: 10, y: 2 });
    expect(asciiKey).not.toBeNull();
    expect(in8).not.toBeNull();
    if (asciiKey === null || in8 === null) return;

    expect(asciiKey.params.value).toBe(65);
    expect(logic.getComponentPinStates(asciiKey.id)).toEqual({
      out0: 1,
      out1: 0,
      out2: 0,
      out3: 0,
      out4: 0,
      out5: 0,
      out6: 1,
      out7: 0,
    });
    expect(logic.getComponentPinStates(in8.id).out0).toBe(0);

    // 2. toggleArmAsciiInput & keyboard capture lifecycle
    logic.selectComponent(asciiKey.id);
    expect(logic.armedAsciiInputId).toBeNull();
    logic.toggleArmAsciiInput(asciiKey.id);
    expect(logic.armedAsciiInputId).toBe(asciiKey.id);

    // Printable ASCII key ('Z' = 0x5A) and Space (0x20) poke byte input without triggering Space-pan
    expect(logic.handleKeyDown({ key: 'Z', code: 'KeyZ' })).toEqual({
      handled: true,
      preventDefault: true,
    });
    expect(logic.getPendingByteInput(asciiKey.id)).toBe(90);

    expect(logic.handleKeyDown({ key: ' ', code: 'Space' })).toEqual({
      handled: true,
      preventDefault: true,
    });
    expect(logic.getPendingByteInput(asciiKey.id)).toBe(0x20);
    expect(logic.isSpacePanning).toBe(false);

    // Enter sends 0x0A, Backspace sends 0x08 (does NOT delete component!), Delete is swallowed
    expect(logic.handleKeyDown({ key: 'Enter', code: 'Enter' })).toEqual({
      handled: true,
      preventDefault: true,
    });
    expect(logic.getPendingByteInput(asciiKey.id)).toBe(0x0a);

    expect(logic.handleKeyDown({ key: 'Backspace', code: 'Backspace' })).toEqual({
      handled: true,
      preventDefault: true,
    });
    expect(logic.getPendingByteInput(asciiKey.id)).toBe(0x08);
    expect(logic.activeProject.schematic.components.some((c) => c.id === asciiKey.id)).toBe(true);

    expect(logic.handleKeyDown({ key: 'Delete', code: 'Delete' })).toEqual({
      handled: true,
      preventDefault: true,
    });
    expect(logic.activeProject.schematic.components.some((c) => c.id === asciiKey.id)).toBe(true);

    // Ctrl/Cmd+D duplicate still passes through while armed
    expect(logic.handleKeyDown({ key: 'd', code: 'KeyD', ctrlKey: true })).toEqual({
      handled: true,
      preventDefault: true,
    });
    expect(logic.activeProject.schematic.components).toHaveLength(3);
    logic.undo();
    logic.selectComponent(asciiKey.id);
    expect(logic.armedAsciiInputId).toBe(asciiKey.id);

    // Text input target bypasses ASCII capture
    expect(logic.handleKeyDown({ key: 'a', code: 'KeyA', targetTagName: 'INPUT' })).toEqual({
      handled: false,
      preventDefault: false,
    });

    // Simulation reset() preserves armedAsciiInputId if target still exists
    await logic.reset();
    expect(logic.armedAsciiInputId).toBe(asciiKey.id);

    // Escape disarms capture without clearing selection
    expect(logic.handleKeyDown({ key: 'Escape', code: 'Escape' })).toEqual({
      handled: true,
      preventDefault: true,
    });
    expect(logic.armedAsciiInputId).toBeNull();
    expect(logic.selectedComponentIds).toEqual([asciiKey.id]);

    // 3. Auto-disarm triggers: selection change, toolMode wire/pan, armPlacement, modal open, handleWindowBlur, Undo deleting component
    logic.armAsciiInput(asciiKey.id);
    logic.selectComponent(in8.id);
    expect(logic.armedAsciiInputId).toBeNull();

    logic.armAsciiInput(asciiKey.id);
    logic.setToolMode('wire');
    expect(logic.armedAsciiInputId).toBeNull();
    logic.setToolMode('select');

    logic.armAsciiInput(asciiKey.id);
    logic.armPlacement('io_const_1');
    expect(logic.armedAsciiInputId).toBeNull();
    logic.armPlacement(null);

    logic.armAsciiInput(asciiKey.id);
    logic.openPackageIcModal();
    expect(logic.armedAsciiInputId).toBeNull();
    logic.closeModal();

    logic.armAsciiInput(asciiKey.id);
    logic.handleWindowBlur();
    expect(logic.armedAsciiInputId).toBeNull();

    logic.armAsciiInput(asciiKey.id);
    logic.deleteComponents([asciiKey.id]);
    expect(logic.armedAsciiInputId).toBeNull();
    logic.undo();

    const restoredAscii = logic.activeProject.schematic.components.find(
      (c) => c.id === asciiKey.id,
    );
    expect(restoredAscii).toBeDefined();
    if (restoredAscii) {
      logic.armAsciiInput(restoredAscii.id);
      logic.clearSelection();
      expect(logic.armedAsciiInputId).toBeNull();
    }

    // 4. WorkspaceStore parity
    const store = createWorkspaceStore({
      autoStartPolling: false,
      rafScheduler: new MockRafScheduler(),
    });
    try {
      await store.init();
      const sKey = store.placeComponent('io_ascii_input', { x: 2, y: 2 });
      expect(sKey).not.toBeNull();
      if (sKey) {
        const revBefore = store.revision;
        store.toggleArmAsciiInput(sKey.id);
        expect(store.armedAsciiInputId).toBe(sKey.id);
        expect(store.revision).toBeGreaterThan(revBefore);
        store.armAsciiInput(null);
        expect(store.armedAsciiInputId).toBeNull();
      }
    } finally {
      store.dispose();
    }

    // 5. ?raw Svelte template wiring for COMP-037..047, anno_tunnel, and io_ascii_input
    expect(pixiCanvasSvelteRaw).toContain('armedAsciiInputId');
    expect(pixiCanvasSvelteRaw).toContain('prevArmedAscii');
    expect(pixiCanvasSvelteRaw).toContain('onToggleAsciiCapture');
    expect(pixiCanvasSvelteRaw).toContain('toggleArmAsciiInput');

    for (const token of [
      'seq_reg_8',
      'seq_reg_4',
      'seq_pc_8',
      'seq_regfile_4x8',
      'seq_ring_4',
      'dec_2to4',
      'dec_3to8',
      'mux_4to1_8',
      'mux_8to1_1',
      'io_ascii_input',
      'io_const_1',
      'anno_tunnel',
    ]) {
      expect(partsPaletteSvelteRaw).toContain(token);
      expect(propertyInspectorSvelteRaw).toContain(token);
    }
    expect(propertyInspectorSvelteRaw).toContain('Start Keyboard Capture');
    expect(propertyInspectorSvelteRaw).toContain('Stop Keyboard Capture (Esc)');
    expect(propertyInspectorSvelteRaw).toContain('.blur()');
  });
});
