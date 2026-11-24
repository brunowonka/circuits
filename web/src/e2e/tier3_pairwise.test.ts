import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ComponentIdAllocator,
  asComponentId,
  asGridX,
  asGridY,
  asWireId,
  compileSchematic,
  createCustomIcRegistry,
  createEmptyProject,
  getComponentPinWorldPositions,
} from '../core';
import { createProjectStorageService, loadPreferences } from '../storage';
import {
  ArenaReader,
  SIM_STATUS_PAUSED,
  SIM_STATUS_RUNNING,
  type WorkerToMainMessage,
} from '../worker';
import { buildNandSrLatchCircuit, buildOversizedProject, makeGridCoords } from './circuits';
import { type E2EWorkspaceHarness, createE2EWorkspaceHarness } from './harness';
import { MemoryIDBFactory, MemoryStorage } from './mocks';

import biomeJsonRaw from '../../biome.json?raw';
import packageJsonRaw from '../../package.json?raw';
import tsconfigJsonRaw from '../../tsconfig.json?raw';
import viteConfigRaw from '../../vite.config.ts?raw';
import { LED_COLOR_TOKENS } from '../core';
import mainTsRaw from '../main.ts?raw';
import pixiSchematicRendererRaw from '../renderer/PixiSchematicRenderer.ts?raw';
import appSvelteRaw from '../ui/App.svelte?raw';
import pixiCanvasSvelteRaw from '../ui/components/PixiCanvas.svelte?raw';
import schematicViewportSvelteRaw from '../ui/components/SchematicViewport.svelte?raw';

const coreSources = import.meta.glob('../core/**/*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const prodSources = import.meta.glob(
  [
    '../core/**/*.ts',
    '../renderer/**/*.ts',
    '../worker/**/*.ts',
    '../storage/**/*.ts',
    '../ui/**/*.ts',
    '../ui/**/*.svelte',
  ],
  {
    query: '?raw',
    import: 'default',
    eager: true,
  },
) as Record<string, string>;

const activeHarnesses: E2EWorkspaceHarness[] = [];

async function makeHarness(
  options?: Parameters<typeof createE2EWorkspaceHarness>[0],
): Promise<E2EWorkspaceHarness> {
  const h = await createE2EWorkspaceHarness(options);
  activeHarnesses.push(h);
  return h;
}

afterEach(() => {
  while (activeHarnesses.length > 0) {
    activeHarnesses.pop()?.dispose();
  }
  vi.unstubAllGlobals();
});

describe('Tier 3: Pairwise Combinatorial Interaction Tests (T3-01 .. T3-18)', () => {
  it('T3-01 (F1+F3+F4+F9): Placement + Undo/Redo + Netlist Hot-Reload preserveState keeps SR latch intact', async () => {
    const alloc = new ComponentIdAllocator();
    const latch = buildNandSrLatchCircuit(alloc);
    const notComp = {
      id: alloc.allocate(),
      typeId: 'gate_not' as const,
      ...makeGridCoords(0, 14),
      rotation: 0 as const,
      label: 'EXTRA_NOT',
      params: {},
    };
    const project = {
      ...createEmptyProject('t3-01', 'Latch + Undo'),
      schematic: {
        components: [...latch.schematic.components, notComp],
        wires: latch.schematic.wires,
      },
    };
    const h = await makeHarness({ initialProject: project });
    const swS = h.workspace.activeProject.schematic.components.find((c) => c.label === '~S');
    const ledQ = h.workspace.activeProject.schematic.components.find((c) => c.label === 'Q');
    const ledNQ = h.workspace.activeProject.schematic.components.find((c) => c.label === '~Q');
    expect(swS && ledQ && ledNQ).toBeTruthy();
    if (!swS || !ledQ || !ledNQ) return;

    h.workspace.toggleSwitch(swS.id); // ~S = 0, ~R = 1 => Q = 1, ~Q = 0
    await h.workspace.stepTick();
    await h.workspace.stepTick();
    h.workspace.toggleSwitch(swS.id); // ~S = 1, ~R = 1 => hold
    await h.workspace.stepTick();
    expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
    expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);

    h.workspace.deleteComponents([notComp.id]);
    await h.workspace.waitForWorkerSync();
    expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
    expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);

    h.dispatchKeydown({ key: 'z', ctrlKey: true, targetTagName: 'BODY' });
    await h.workspace.waitForWorkerSync();
    const restored = h.workspace.activeProject.schematic.components.find(
      (c) => c.label === 'EXTRA_NOT',
    );
    expect(restored?.id).toBe(notComp.id);
    expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
    expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);
  });

  it('T3-02 (F2+F5+F9+F10+F12): Clock/Switch/Button -> SAB Telemetry -> Blue LED live state', async () => {
    const h = await makeHarness();
    const sw = h.workspace.placeComponent(
      'io_switch',
      { x: 0, y: 0 },
      { params: { defaultState: 0 } },
    );
    const btn = h.workspace.placeComponent('io_button', { x: 0, y: 4 });
    const orGate = h.workspace.placeComponent('gate_or', { x: 6, y: 0 });
    const led = h.workspace.placeComponent(
      'io_led',
      { x: 12, y: 0 },
      { params: { color: 'blue' } },
    );
    const clk = h.workspace.placeComponent(
      'io_clock',
      { x: 0, y: 10 },
      { params: { halfPeriodTicks: 4 } },
    );
    expect(sw && btn && orGate && led && clk).toBeTruthy();
    if (!sw || !btn || !orGate || !led || !clk) return;

    const swOut = getComponentPinWorldPositions(sw)[0];
    const btnOut = getComponentPinWorldPositions(btn)[0];
    const orPins = getComponentPinWorldPositions(orGate);
    const orA = orPins.find((p) => p.name === 'a');
    const orB = orPins.find((p) => p.name === 'b');
    const orOut = orPins.find((p) => p.name === 'out');
    const ledIn = getComponentPinWorldPositions(led)[0];
    if (!swOut || !btnOut || !orA || !orB || !orOut || !ledIn) return;

    h.workspace.addWires([
      { id: asWireId('w1a'), x1: swOut.x, y1: swOut.y, x2: asGridX(3), y2: swOut.y, bitWidth: 1 },
      { id: asWireId('w1b'), x1: asGridX(3), y1: swOut.y, x2: asGridX(3), y2: orA.y, bitWidth: 1 },
      { id: asWireId('w1c'), x1: asGridX(3), y1: orA.y, x2: orA.x, y2: orA.y, bitWidth: 1 },
      { id: asWireId('w2'), x1: btnOut.x, y1: btnOut.y, x2: asGridX(4), y2: btnOut.y, bitWidth: 1 },
      { id: asWireId('w3'), x1: asGridX(4), y1: btnOut.y, x2: asGridX(4), y2: orB.y, bitWidth: 1 },
      { id: asWireId('w4'), x1: asGridX(4), y1: orB.y, x2: orB.x, y2: orB.y, bitWidth: 1 },
      { id: asWireId('w5'), x1: orOut.x, y1: orOut.y, x2: ledIn.x, y2: ledIn.y, bitWidth: 1 },
    ]);
    await h.workspace.waitForWorkerSync();

    h.workspace.toggleSwitch(sw.id);
    await h.workspace.setRunState(false);
    expect(h.workspace.telemetry.tick).toBe(0n);
    expect(h.workspace.getComponentPinStates(sw.id).out).toBe(1);

    await h.workspace.stepTick();
    expect(h.workspace.getComponentPinStates(orGate.id).out).toBe(1);
    expect(h.workspace.getLedVisualState(led)).toEqual({
      level: 1,
      color: 'blue',
      hex: '#2EA8FF',
    });

    await h.workspace.stepClockEdge();
    expect(h.workspace.telemetry.tick).toBe(4n);
    expect(h.workspace.getComponentPinStates(clk.id).out).toBe(1);
  });

  it('T3-03 (F2+F4+F8+F11+F15): Package IC -> Custom IC Palette -> Bundle Export/Import -> Reopen', async () => {
    const sharedStorage = new MemoryStorage();
    const sharedIdb = new MemoryIDBFactory();
    const h1 = await makeHarness({ sharedStorage, sharedIdbFactory: sharedIdb });

    const pIn = h1.workspace.placeComponent('port_input', { x: 0, y: 2 }, { label: 'x' });
    const notG = h1.workspace.placeComponent('gate_not', { x: 4, y: 2 });
    const pOut = h1.workspace.placeComponent('port_output', { x: 8, y: 2 }, { label: 'y' });
    expect(pIn && notG && pOut).toBeTruthy();
    if (!pIn || !notG || !pOut) return;

    const pInOut = getComponentPinWorldPositions(pIn)[0];
    const notIn = getComponentPinWorldPositions(notG).find((p) => p.name === 'in');
    const notOut = getComponentPinWorldPositions(notG).find((p) => p.name === 'out');
    const pOutIn = getComponentPinWorldPositions(pOut)[0];
    if (!pInOut || !notIn || !notOut || !pOutIn) return;

    h1.workspace.addWires([
      { id: asWireId('ic1'), x1: pInOut.x, y1: pInOut.y, x2: notIn.x, y2: notIn.y, bitWidth: 1 },
      { id: asWireId('ic2'), x1: notOut.x, y1: notOut.y, x2: pOutIn.x, y2: pOutIn.y, bitWidth: 1 },
    ]);

    h1.workspace.openPackageIcModal();
    h1.workspace.setPackageIcName('Buf Inv');
    expect(h1.workspace.confirmPackageIc()).toBe(true);
    expect(h1.workspace.filteredCatalog.some((d) => d.typeId === 'custom_buf_inv')).toBe(true);

    // Replace root schematic components with io_switch -> custom_buf_inv -> io_led
    h1.workspace.deleteComponents([pIn.id, notG.id, pOut.id]);
    const sw = h1.workspace.placeComponent(
      'io_switch',
      { x: 0, y: 2 },
      { params: { defaultState: 0 } },
    );
    const ic = h1.workspace.placeComponent('custom_buf_inv', { x: 4, y: 2 });
    const led = h1.workspace.placeComponent('io_led', { x: 10, y: 2 });
    expect(sw && ic && led).toBeTruthy();
    if (!sw || !ic || !led) return;

    const reg = h1.workspace.customIcRegistry;
    const swOut = getComponentPinWorldPositions(sw, reg)[0];
    const icIn = getComponentPinWorldPositions(ic, reg).find((p) => p.name === 'x');
    const icOut = getComponentPinWorldPositions(ic, reg).find((p) => p.name === 'y');
    const ledIn = getComponentPinWorldPositions(led, reg)[0];
    if (!swOut || !icIn || !icOut || !ledIn) return;

    h1.workspace.addWires([
      { id: asWireId('top1'), x1: swOut.x, y1: swOut.y, x2: icIn.x, y2: icIn.y, bitWidth: 1 },
      { id: asWireId('top2'), x1: icOut.x, y1: icOut.y, x2: ledIn.x, y2: ledIn.y, bitWidth: 1 },
    ]);
    await h1.workspace.saveActiveProject('indexeddb');
    const exported = await h1.workspace.exportProjectBundle();
    expect(exported).not.toBeNull();
    if (!exported) return;
    h1.dispose();

    // Wipe storage and re-import into fresh workspace
    const freshStorage = new MemoryStorage();
    const freshIdb = new MemoryIDBFactory();
    const h2 = await makeHarness({ sharedStorage: freshStorage, sharedIdbFactory: freshIdb });
    await h2.workspace.openProjectManagerModal();
    await h2.workspace.requestImportBundle(exported.jsonText, 'indexeddb');
    await h2.workspace.waitForWorkerSync();
    expect(h2.workspace.hasCompileErrors).toBe(false);

    const impLed = h2.workspace.activeProject.schematic.components.find(
      (c) => c.typeId === 'io_led',
    );
    expect(impLed).toBeDefined();
    if (!impLed) return;
    await h2.workspace.stepTick();
    expect(h2.workspace.getLedVisualState(impLed).level).toBe(1);
  });

  it('T3-04 (F6+F7+F15): localStorage Quota -> Modal 03C -> Switch & Save to IndexedDB', async () => {
    const h = await makeHarness({
      localStorageQuotaBytes: 4_096,
      defaultBackend: 'localstorage',
    });
    const safeProject = createEmptyProject('safe-a', 'Safe A');
    await h.storageService.saveProject(safeProject, 'localstorage');
    const safeSnap = h.storage.snapshot();

    const alloc = new ComponentIdAllocator();
    const big = buildOversizedProject(alloc, 8_192);
    for (const c of big.schematic.components) {
      h.workspace.placeComponent(c.typeId, { x: c.x, y: c.y }, { label: c.label });
    }
    expect(await h.workspace.saveActiveProject('localstorage')).toBe(false);
    expect(h.workspace.activeModal).toBe('quota-exceeded');
    expect(h.storage.snapshot()).toEqual(safeSnap);

    expect(await h.workspace.switchAndSaveToIndexedDb()).toBe(true);
    expect(h.workspace.preferences.defaultBackend).toBe('indexeddb');
    expect(
      await h.storageService.loadProject(h.workspace.activeProject.id, 'indexeddb'),
    ).not.toBeNull();
  });

  it('T3-05 (F2+F9+F11+F12+F13): Palette search/arm -> drop -> Inspector A2 edit -> StatusStrip sync', async () => {
    const h = await makeHarness();
    h.workspace.setPaletteSearchQuery('clock');
    expect(h.workspace.filteredCatalog.map((d) => d.typeId)).toEqual(['io_clock']);

    h.workspace.armPlacement('io_clock');
    const clk = h.workspace.placeComponent(h.workspace.armedComponentTypeId ?? 'io_clock', {
      x: 4,
      y: 4,
    });
    expect(clk).not.toBeNull();
    if (!clk) return;

    expect(h.workspace.inspectorMode).toBe('single');
    h.workspace.updateComponentProps(clk.id, {
      label: 'CLK_MAIN',
      params: { halfPeriodTicks: 25 },
    });
    await h.workspace.waitForWorkerSync();

    const updated = h.workspace.activeProject.schematic.components[0];
    expect(updated?.label).toBe('CLK_MAIN');
    expect(updated?.params.halfPeriodTicks).toBe(25);
    expect(h.workspace.hasCompileErrors).toBe(false);
    expect(h.workspace.lastValidPrimitiveCount).toBe(1);
    expect(h.workspace.telemetry.appliedNetlistGen).toBe(h.workspace.netlistGeneration);
  });

  it('T3-06 (F3+F13+F14): Multi-Select -> Batch Rotate/Duplicate/Delete -> Undo', async () => {
    const h = await makeHarness();
    const sw = h.workspace.placeComponent('io_switch', { x: 0, y: 0 });
    const g = h.workspace.placeComponent('gate_and', { x: 4, y: 0 });
    const led = h.workspace.placeComponent('io_led', { x: 8, y: 0 });
    expect(sw && g && led).toBeTruthy();
    if (!sw || !g || !led) return;

    h.workspace.selectComponents([sw.id, g.id, led.id]);
    expect(h.workspace.inspectorMode).toBe('multi');

    h.workspace.rotateSelectedOrGhost(90);
    expect(h.workspace.activeProject.schematic.components).toHaveLength(3);
    expect(h.workspace.selectedComponents.every((c) => c.rotation === 90)).toBe(true);

    h.dispatchKeydown({ key: 'd', ctrlKey: true, targetTagName: 'BODY' });
    expect(h.workspace.activeProject.schematic.components).toHaveLength(6);

    h.dispatchKeydown({ key: 'Delete', targetTagName: 'BODY' });
    expect(h.workspace.activeProject.schematic.components).toHaveLength(3);

    h.dispatchKeydown({ key: 'z', ctrlKey: true, targetTagName: 'BODY' });
    expect(h.workspace.activeProject.schematic.components).toHaveLength(6);

    h.dispatchKeydown({ key: 'z', ctrlKey: true, targetTagName: 'BODY' });
    expect(h.workspace.activeProject.schematic.components).toHaveLength(3);
    h.dispatchKeydown({ key: 'z', ctrlKey: true, targetTagName: 'BODY' });
    expect(h.workspace.activeProject.schematic.components.every((c) => c.rotation === 0)).toBe(
      true,
    );
  });

  it('T3-07 (F5+F10): Continuous Run + SetTargetHz + Implicit Pause on +1 Tick', async () => {
    const h = await makeHarness({ manualStepping: true });
    h.workspace.placeComponent('io_clock', { x: 0, y: 0 }, { params: { halfPeriodTicks: 2 } });
    await h.workspace.waitForWorkerSync();

    await h.workspace.setTargetHz(60);
    await h.workspace.setRunState(true);
    for (let t = 16; t <= 300; t += 16) {
      h.workerTransport.stepScheduledSlice(t);
    }
    h.tickFrame(300);
    expect(h.workspace.telemetry.tick).toBeGreaterThan(0n);
    expect(h.workspace.telemetry.achievedMilliHz).toBeGreaterThan(0n);

    await h.workspace.setTargetHz(1000);
    const tickBefore = h.workspace.telemetry.tick;
    await h.workspace.stepTick();
    expect(h.workspace.simStatus).toBe(SIM_STATUS_PAUSED);
    expect(h.workspace.telemetry.achievedMilliHz).toBe(0n);
    expect(h.workspace.telemetry.tick).toBe(tickBefore + 1n);
  });

  it('T3-08 (F5+F9): SAB Arena Growth (nodeCount > initialMaxNodes) + In-Flight Button Release', async () => {
    const workerMessages: WorkerToMainMessage[] = [];
    const h = await makeHarness({
      initialMaxNodes: 64,
      ringCapacity: 64,
      workerHooks: {
        onWorkerToMain: (msg) => workerMessages.push(msg),
      },
    });
    const btn = h.workspace.placeComponent('io_button', { x: 0, y: 0 });
    expect(btn).not.toBeNull();
    if (!btn) return;
    await h.workspace.waitForWorkerSync();

    h.workspace.pressButton(btn.id);
    // Add 35 gates (70 nodes) so nodeCount > 64 triggers Gen 2 arena reallocation
    for (let i = 0; i < 35; i++) {
      h.workspace.placeComponent('gate_not', {
        x: (i % 10) * 4,
        y: (Math.floor(i / 10) + 1) * 4,
      });
    }
    h.workspace.releaseButton(btn.id);
    await h.workspace.waitForWorkerSync();
    await h.workspace.setRunState(false);

    expect(h.workspace.telemetry.activeNodeCount).toBeGreaterThan(64);
    expect(h.workspace.getComponentPinStates(btn.id).out).toBe(0);

    const gen2Ack = workerMessages.find(
      (msg): msg is Extract<WorkerToMainMessage, { type: 'CommandAck' }> =>
        msg.type === 'CommandAck' && msg.arenaGeneration === 2,
    );
    expect(gen2Ack?.arenaGeneration).toBe(2);

    const gen1Sab = h.workerTransport.getArenaSab(1);
    const activeSab = h.getActiveSab();
    expect(gen1Sab).toBeDefined();
    expect(activeSab).not.toBeNull();
    if (activeSab !== null) {
      expect(activeSab).not.toBe(gen1Sab);
      const reader = new ArenaReader(activeSab);
      expect(reader.getArenaGeneration()).toBe(2);
      expect(reader.getMaxNodes()).toBe(128);
      expect(reader.readTelemetry().activeNodeCount).toBeGreaterThan(64);
      const btnOutNode = h.workspace.getComponentPinNodes(btn.id)?.out;
      expect(btnOutNode).toBeDefined();
      if (btnOutNode !== undefined) {
        expect(reader.readNodeState(btnOutNode)).toBe(0);
      }
    }
  });

  it('T3-09 (F6+F12): Viewport HUD Preferences (Grid/Snap/Zoom) <-> UIPreferences Persistence', async () => {
    const sharedStorage = new MemoryStorage();
    const sharedIdb = new MemoryIDBFactory();
    const h1 = await makeHarness({ sharedStorage, sharedIdbFactory: sharedIdb });

    h1.workspace.toggleGridVisible();
    h1.workspace.toggleSnapToGrid();
    h1.workspace.setZoomPercent(150);
    expect(loadPreferences(sharedStorage)).toMatchObject({
      gridVisible: false,
      snapToGrid: false,
      zoomPercent: 150,
    });
    h1.dispose();

    const h2 = await makeHarness({ sharedStorage, sharedIdbFactory: sharedIdb });
    expect(h2.workspace.preferences.gridVisible).toBe(false);
    expect(h2.workspace.preferences.snapToGrid).toBe(false);
    expect(h2.workspace.preferences.zoomPercent).toBe(150);
  });

  it('T3-10 (F6+F7): Cross-Backend listProjects integrity under localStorage Quota Fault', async () => {
    const storage = new MemoryStorage({ maxBytes: 4_096 });
    const idb = new MemoryIDBFactory();
    const svc = createProjectStorageService({
      localStorage: storage,
      idbFactory: idb,
      localStorageLimitBytes: 4_096,
    });
    await svc.saveProject(createEmptyProject('idb-1', 'Project One'), 'indexeddb');
    await svc.saveProject(createEmptyProject('ls-2', 'Project Two'), 'localstorage');

    const alloc = new ComponentIdAllocator();
    const oversized = buildOversizedProject(alloc, 8_192);
    const failed = await svc.saveProject(oversized, 'localstorage');
    expect(failed.ok).toBe(false);

    const summaries = await svc.listProjects();
    expect(summaries.map((s) => `${s.id}:${s.backend}`).sort()).toEqual([
      'idb-1:indexeddb',
      'ls-2:localstorage',
    ]);
    expect((await svc.loadProject('ls-2', 'localstorage'))?.title).toBe('Project Two');
    svc.close();
  });

  it('T3-11 (F8+F15): Modal 03A Export/Import conflict-safe naming & dirty guard', async () => {
    const h = await makeHarness();
    h.workspace.renameProject('Counter');
    await h.workspace.saveActiveProject('indexeddb');

    h.workspace.placeComponent('gate_not', { x: 2, y: 2 });
    expect(h.workspace.isDirty).toBe(true);

    await h.workspace.openProjectManagerModal();
    const exported = await h.workspace.exportProjectBundle();
    expect(exported).not.toBeNull();
    if (!exported) return;

    // Dirty guard triggers on import while dirty
    await h.workspace.requestImportBundle(exported.jsonText, 'indexeddb');
    expect(h.workspace.pendingUnsavedAction?.type).toBe('import-bundle');

    await h.workspace.resolvePendingUnsavedAction('save');
    await h.workspace.openProjectManagerModal();
    expect(h.workspace.projectsList.map((p) => p.title).sort()).toEqual([
      'Counter',
      'Counter (Imported)',
    ]);
  });

  it('T3-12 (F1+F11+F14): Keyboard Escape precedence across Modal, Armed Placement & Palette Search', async () => {
    const h = await makeHarness();
    const g = h.workspace.placeComponent('gate_not', { x: 0, y: 0 });
    expect(g).not.toBeNull();
    if (!g) return;

    h.workspace.setPaletteSearchQuery('nand');
    h.workspace.armPlacement('gate_nand');
    await h.workspace.openProjectManagerModal();
    expect(h.workspace.activeModal).toBe('project-manager');

    // 1st Escape: closes Modal 03A
    h.dispatchKeydown({ key: 'Escape', targetTagName: 'BODY' });
    expect(h.workspace.activeModal).toBe('none');
    expect(h.workspace.armedComponentTypeId).toBe('gate_nand');
    expect(h.workspace.paletteSearchQuery).toBe('nand');

    // 2nd Escape (canvas/BODY): disarms placement
    h.dispatchKeydown({ key: 'Escape', targetTagName: 'BODY' });
    expect(h.workspace.armedComponentTypeId).toBeNull();
    expect(h.workspace.paletteSearchQuery).toBe('nand');

    // 3rd Escape (canvas/BODY): clears palette search without deleting component
    h.dispatchKeydown({ key: 'Escape', targetTagName: 'BODY' });
    expect(h.workspace.paletteSearchQuery).toBe('');
    expect(h.workspace.activeProject.schematic.components[0]?.id).toBe(g.id);
  });

  it('T3-13 (F3+F10): TopBar dirty * indicator across Save -> Edit -> Undo-to-Clean / Save', async () => {
    const h = await makeHarness();
    expect(h.workspace.isDirty).toBe(false);

    const c = h.workspace.placeComponent('gate_and', { x: 2, y: 2 });
    expect(c).not.toBeNull();
    if (!c) return;
    expect(h.workspace.isDirty).toBe(true);

    expect(await h.workspace.saveActiveProject()).toBe(true);
    expect(h.workspace.isDirty).toBe(false);

    h.workspace.updateComponentProps(c.id, { label: 'U1' });
    expect(h.workspace.isDirty).toBe(true);

    h.workspace.undo();
    expect(h.workspace.isDirty).toBe(false);

    h.workspace.updateComponentProps(c.id, { label: 'U2' });
    expect(h.workspace.isDirty).toBe(true);
    expect(await h.workspace.saveActiveProject()).toBe(true);
    expect(h.workspace.isDirty).toBe(false);
  });

  it('T3-14 (F4+F12): Multi-driver ErrorBanner blocks invalid upload without blocking UI edits', async () => {
    const h = await makeHarness();
    const sw1 = h.workspace.placeComponent('io_switch', { x: 0, y: 0 });
    const sw2 = h.workspace.placeComponent('io_switch', { x: 0, y: 4 });
    expect(sw1 && sw2).toBeTruthy();
    if (!sw1 || !sw2) return;
    await h.workspace.waitForWorkerSync();
    const validGen = h.workspace.telemetry.appliedNetlistGen;

    const p1 = getComponentPinWorldPositions(sw1)[0];
    const p2 = getComponentPinWorldPositions(sw2)[0];
    if (!p1 || !p2) return;
    h.workspace.addWires([
      { id: asWireId('short'), x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, bitWidth: 1 },
    ]);
    await h.workspace.waitForWorkerSync();
    expect(h.workspace.hasCompileErrors).toBe(true);
    expect(h.workspace.telemetry.appliedNetlistGen).toBe(validGen);

    // Editor interactions remain unblocked
    h.workspace.selectComponent(sw1.id);
    expect(h.workspace.selectedComponentIds).toEqual([sw1.id]);
    h.workspace.setToolMode('wire');
    expect(h.workspace.toolMode).toBe('wire');

    h.workspace.undo();
    await h.workspace.waitForWorkerSync();
    expect(h.workspace.hasCompileErrors).toBe(false);
    expect(h.workspace.telemetry.appliedNetlistGen).toBe(h.workspace.netlistGeneration);
  });

  it('T3-15 (F5+F13): io_switch.defaultState edit at tick===0 vs tick>0 + Reset', async () => {
    const h = await makeHarness();
    const sw = h.workspace.placeComponent(
      'io_switch',
      { x: 0, y: 0 },
      { params: { defaultState: 0 } },
    );
    expect(sw).not.toBeNull();
    if (!sw) return;
    await h.workspace.waitForWorkerSync();

    h.workspace.updateComponentProps(sw.id, { params: { defaultState: 1 } });
    await h.workspace.waitForWorkerSync();
    expect(h.workspace.getComponentPinStates(sw.id).out).toBe(1);

    await h.workspace.stepTick();
    await h.workspace.stepTick();
    expect(h.workspace.telemetry.tick).toBe(2n);

    h.workspace.updateComponentProps(sw.id, { params: { defaultState: 0 } });
    await h.workspace.waitForWorkerSync();
    expect(h.workspace.getComponentPinStates(sw.id).out).toBe(1);

    await h.workspace.reset();
    expect(h.workspace.getComponentPinStates(sw.id).out).toBe(0);
  });

  it('T3-16 (F14+F14): Focus guard blocks shortcuts in INPUT/TEXTAREA/SELECT, allows on BODY', async () => {
    const h = await makeHarness();
    const g = h.workspace.placeComponent('gate_not', { x: 2, y: 2 });
    expect(g).not.toBeNull();

    for (const tag of ['INPUT', 'TEXTAREA', 'SELECT'] as const) {
      expect(h.dispatchKeydown({ key: 'w', targetTagName: tag }).handled).toBe(false);
      expect(h.dispatchKeydown({ key: 'r', targetTagName: tag }).handled).toBe(false);
      expect(h.dispatchKeydown({ key: 'Delete', targetTagName: tag }).handled).toBe(false);
      expect(h.dispatchKeydown({ key: ' ', targetTagName: tag }).handled).toBe(false);
    }
    expect(h.workspace.toolMode).toBe('select');
    expect(h.workspace.activeProject.schematic.components).toHaveLength(1);
    expect(h.workspace.selectedComponents[0]?.rotation).toBe(0);

    expect(h.dispatchKeydown({ key: 'w', targetTagName: 'BODY' }).handled).toBe(true);
    expect(h.workspace.toolMode).toBe('wire');
    expect(h.dispatchKeydown({ key: 'v', targetTagName: 'BODY' }).handled).toBe(true);
    expect(h.workspace.toolMode).toBe('select');
    expect(h.dispatchKeydown({ key: 'r', targetTagName: 'BODY' }).handled).toBe(true);
    expect(h.workspace.selectedComponents[0]?.rotation).toBe(90);
    expect(h.dispatchKeydown({ key: 'Delete', targetTagName: 'BODY' }).handled).toBe(true);
    expect(h.workspace.activeProject.schematic.components).toHaveLength(0);
  });

  it('T3-17 (F16+F17): Core boundary purity + strict TypeScript/Biome/package script parity', () => {
    const forbidden =
      /svelte|pixi\.js|\.\.\/renderer|\.\.\/ui|\.\.\/worker|\bwindow\.|\bdocument\./;
    for (const [path, src] of Object.entries(coreSources)) {
      if (path.endsWith('.test.ts')) continue;
      expect(src, `Boundary leak in ${path}`).not.toMatch(forbidden);
    }
    const ts = JSON.parse(tsconfigJsonRaw) as { compilerOptions: Record<string, unknown> };
    const biome = JSON.parse(biomeJsonRaw) as { linter: { rules: { recommended: boolean } } };
    const pkg = JSON.parse(packageJsonRaw) as { scripts: Record<string, string> };
    expect(ts.compilerOptions.strict).toBe(true);
    expect(ts.compilerOptions.exactOptionalPropertyTypes).toBe(true);
    expect(biome.linter.rules.recommended).toBe(true);
    expect(pkg.scripts.check).toContain('npm run test');
  });

  it('T3-18 (F16+F17): Svelte DOM event bindings + LED tokens + COOP/COEP + build isolation trio', () => {
    expect(appSvelteRaw).toContain('onkeydown={handleGlobalKeyDown}');
    expect(appSvelteRaw).toContain('onblur={() => workspace.handleWindowBlur()}');
    expect(schematicViewportSvelteRaw).toContain('<PixiCanvas {workspace} />');
    expect(pixiCanvasSvelteRaw).toContain('new PixiSchematicRenderer(');
    expect(pixiSchematicRendererRaw).toContain(
      "canvas.addEventListener('pointerdown', onPointerDown)",
    );
    expect(pixiSchematicRendererRaw).toContain("canvas.addEventListener('pointerup', onPointerUp)");
    expect(pixiSchematicRendererRaw).toContain(
      "canvas.addEventListener('pointercancel', onPointerCancel)",
    );
    expect(pixiSchematicRendererRaw).toContain(
      "globalThis.window.addEventListener('pointerup', onWindowPointerUp)",
    );
    expect(pixiSchematicRendererRaw).toContain(
      "globalThis.window.addEventListener('blur', onWindowBlur)",
    );

    expect(mainTsRaw).toContain("import './ui/styles/tokens.css'");
    expect(LED_COLOR_TOKENS).toEqual({
      red: { lit: '#FF2E4C', unlit: '#3D1018' },
      green: { lit: '#22FF66', unlit: '#0E3B1D' },
      yellow: { lit: '#FFD426', unlit: '#3D330D' },
      blue: { lit: '#2EA8FF', unlit: '#0E2A40' },
    });

    expect(viteConfigRaw).toContain("'Cross-Origin-Opener-Policy': 'same-origin'");
    expect(viteConfigRaw).toContain("'Cross-Origin-Embedder-Policy': 'require-corp'");

    for (const [path, src] of Object.entries(prodSources)) {
      expect(src, `Prod file ${path} must not import e2e`).not.toMatch(/from\s+['"][^'"]*e2e/);
    }
  });
});
