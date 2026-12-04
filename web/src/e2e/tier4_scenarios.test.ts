import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ComponentIdAllocator,
  LED_COLOR_TOKENS,
  MAX_SAFE_COMPONENT_ID,
  asComponentId,
  asGridX,
  asGridY,
  asWireId,
  buildCustomIcDescriptor,
  createEmptyProject,
  getComponentPinWorldPositions,
} from '../core';
import {
  ArenaReader,
  SIM_STATUS_PAUSED,
  SIM_STATUS_RUNNING,
  SimulationBridgeError,
  SimulationClient,
} from '../worker';
import {
  buildClockedBlinkerCircuit,
  buildHalfAdderSubcircuit,
  buildNandSrLatchCircuit,
  buildNestedSubcircuitChain,
  buildOversizedProject,
  makeGridCoords,
} from './circuits';
import { type E2EWorkspaceHarness, createE2EWorkspaceHarness, e2eTestSources } from './harness';
import { InMemoryWorkerTransport, MemoryIDBFactory, MemoryStorage } from './mocks';

import tsconfigJsonRaw from '../../tsconfig.json?raw';
import viteConfigRaw from '../../vite.config.ts?raw';
import mainTsRaw from '../main.ts?raw';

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
const activeClients: SimulationClient[] = [];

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
  while (activeClients.length > 0) {
    activeClients.pop()?.dispose();
  }
  vi.unstubAllGlobals();
});

describe('Tier 4: Real-World End-to-End Application Scenarios (T4-01 .. T4-10)', () => {
  it('T4-01: Half-Adder packaging & 2-stage Full-Adder custom IC reuse across all 8 input combinations', async () => {
    const alloc = new ComponentIdAllocator();
    const { schematic: haSchematic } = buildHalfAdderSubcircuit(alloc);
    const h = await makeHarness({
      initialProject: { ...createEmptyProject('t4-01', 'Full Adder Lab'), schematic: haSchematic },
    });

    h.workspace.openPackageIcModal();
    h.workspace.setPackageIcName('Half Adder');
    expect(h.workspace.packageValidation.derivedTypeId).toBe('custom_half_adder');
    expect(h.workspace.packageValidation.inputs.map((p) => p.name)).toEqual(['a', 'b']);
    expect(h.workspace.packageValidation.outputs.map((p) => p.name)).toEqual(['sum', 'cout']);
    expect(h.workspace.confirmPackageIc()).toBe(true);

    const haDef = h.workspace.customIcRegistry.get('custom_half_adder');
    expect(haDef).toBeDefined();
    if (!haDef) return;
    const haDesc = buildCustomIcDescriptor(haDef);
    expect(haDesc.gridWidth).toBe(4);
    expect(haDesc.gridHeight).toBe(3);

    // Clear half-adder markers/gates from root and assemble 1-bit Full Adder using HA1, HA2, OR
    h.workspace.deleteComponents(h.workspace.activeProject.schematic.components.map((c) => c.id));
    const swA = h.workspace.placeComponent(
      'io_switch',
      { x: 0, y: 0 },
      { label: 'A', params: { defaultState: 0 } },
    );
    const swB = h.workspace.placeComponent(
      'io_switch',
      { x: 0, y: 4 },
      { label: 'B', params: { defaultState: 0 } },
    );
    const swCin = h.workspace.placeComponent(
      'io_switch',
      { x: 0, y: 10 },
      { label: 'Cin', params: { defaultState: 0 } },
    );
    const ha1 = h.workspace.placeComponent('custom_half_adder', { x: 6, y: 0 }, { label: 'HA1' });
    const ha2 = h.workspace.placeComponent('custom_half_adder', { x: 14, y: 0 }, { label: 'HA2' });
    const orG = h.workspace.placeComponent('gate_or', { x: 22, y: 6 }, { label: 'COUT_OR' });
    const ledS = h.workspace.placeComponent(
      'io_led',
      { x: 28, y: 0 },
      { label: 'S', params: { color: 'green' } },
    );
    const ledCout = h.workspace.placeComponent(
      'io_led',
      { x: 28, y: 6 },
      { label: 'Cout', params: { color: 'red' } },
    );
    expect(swA && swB && swCin && ha1 && ha2 && orG && ledS && ledCout).toBeTruthy();
    if (!swA || !swB || !swCin || !ha1 || !ha2 || !orG || !ledS || !ledCout) return;

    const reg = h.workspace.customIcRegistry;
    const pin = (c: typeof swA, name: string) => {
      const found = getComponentPinWorldPositions(c, reg).find((p) => p.name === name);
      if (!found) throw new Error(`Missing pin ${name}`);
      return found;
    };

    let wSeq = 1;
    const wire = (from: { x: number; y: number }, to: { x: number; y: number }, midX?: number) => {
      const segs = [];
      const ex = midX ?? to.x;
      if (ex !== from.x) {
        segs.push({
          id: asWireId(`fa_w${wSeq++}`),
          x1: asGridX(from.x),
          y1: asGridY(from.y),
          x2: asGridX(ex),
          y2: asGridY(from.y),
          bitWidth: 1 as const,
        });
      }
      if (from.y !== to.y) {
        segs.push({
          id: asWireId(`fa_w${wSeq++}`),
          x1: asGridX(ex),
          y1: asGridY(from.y),
          x2: asGridX(ex),
          y2: asGridY(to.y),
          bitWidth: 1 as const,
        });
      }
      if (ex !== to.x) {
        segs.push({
          id: asWireId(`fa_w${wSeq++}`),
          x1: asGridX(ex),
          y1: asGridY(to.y),
          x2: asGridX(to.x),
          y2: asGridY(to.y),
          bitWidth: 1 as const,
        });
      }
      return segs;
    };

    const wireVerticalFirst = (from: { x: number; y: number }, to: { x: number; y: number }) => {
      const segs = [];
      if (from.y !== to.y) {
        segs.push({
          id: asWireId(`fa_w${wSeq++}`),
          x1: asGridX(from.x),
          y1: asGridY(from.y),
          x2: asGridX(from.x),
          y2: asGridY(to.y),
          bitWidth: 1 as const,
        });
      }
      if (from.x !== to.x) {
        segs.push({
          id: asWireId(`fa_w${wSeq++}`),
          x1: asGridX(from.x),
          y1: asGridY(to.y),
          x2: asGridX(to.x),
          y2: asGridY(to.y),
          bitWidth: 1 as const,
        });
      }
      return segs;
    };

    h.workspace.addWires([
      ...wire(pin(swA, 'out'), pin(ha1, 'a')),
      ...wire(pin(swB, 'out'), pin(ha1, 'b'), 4),
      ...wire(pin(ha1, 'sum'), pin(ha2, 'a')),
      ...wire(pin(swCin, 'out'), pin(ha2, 'b'), 12),
      ...wire(pin(ha2, 'sum'), pin(ledS, 'in')),
      ...wireVerticalFirst(pin(ha1, 'cout'), pin(orG, 'a')),
      ...wireVerticalFirst(pin(ha2, 'cout'), pin(orG, 'b')),
      ...wire(pin(orG, 'out'), pin(ledCout, 'in')),
    ]);
    await h.workspace.waitForWorkerSync();

    expect(h.workspace.hasCompileErrors).toBe(false);
    expect(h.workspace.lastValidNetlist).not.toBeNull();
    const leafIds = h.workspace.lastValidNetlist?.components.map((c) => c.id) ?? [];
    expect(new Set(leafIds).size).toBe(leafIds.length);
    for (const id of leafIds) {
      expect(id).toBeGreaterThanOrEqual(1);
      expect(id).toBeLessThanOrEqual(MAX_SAFE_COMPONENT_ID);
    }

    let prevA: 0 | 1 = 0;
    let prevB: 0 | 1 = 0;
    let prevC: 0 | 1 = 0;
    for (let combo = 0; combo < 8; combo++) {
      const a = ((combo >> 2) & 1) as 0 | 1;
      const b = ((combo >> 1) & 1) as 0 | 1;
      const cin = (combo & 1) as 0 | 1;
      if (a !== prevA) {
        h.workspace.toggleSwitch(swA.id);
        prevA = a;
      }
      if (b !== prevB) {
        h.workspace.toggleSwitch(swB.id);
        prevB = b;
      }
      if (cin !== prevC) {
        h.workspace.toggleSwitch(swCin.id);
        prevC = cin;
      }
      // Step 4 ticks for full 2-stage + OR combinational settling
      for (let t = 0; t < 4; t++) {
        await h.workspace.stepTick();
      }
      expect(h.workspace.getLedVisualState(ledS).level).toBe(a ^ b ^ cin);
      expect(h.workspace.getLedVisualState(ledCout).level).toBe((a & b) | (cin & (a ^ b)));
    }
  });

  it('T4-02: Clocked Blinker with Switch Enable & Live Inspector halfPeriodTicks tuning', async () => {
    const alloc = new ComponentIdAllocator();
    const blinker = buildClockedBlinkerCircuit(alloc, {
      halfPeriodTicks: 10,
      defaultSwitchState: 0,
    });
    const h = await makeHarness({
      initialProject: {
        ...createEmptyProject('t4-02', 'Clocked Blinker'),
        schematic: blinker.schematic,
      },
      manualStepping: true,
    });

    const clk = h.workspace.activeProject.schematic.components.find((c) => c.typeId === 'io_clock');
    const sw = h.workspace.activeProject.schematic.components.find((c) => c.typeId === 'io_switch');
    const led = h.workspace.activeProject.schematic.components.find((c) => c.typeId === 'io_led');
    expect(clk && sw && led).toBeTruthy();
    if (!clk || !sw || !led) return;

    expect(h.workspace.telemetry.tick).toBe(0n);
    expect(h.workspace.getComponentPinStates(clk.id).out).toBe(0);
    expect(h.workspace.getComponentPinStates(sw.id).out).toBe(0);
    expect(h.workspace.getLedVisualState(led)).toEqual({
      level: 0,
      color: 'green',
      hex: '#0E3B1D',
    });

    await h.workspace.stepClockEdge();
    expect(h.workspace.telemetry.tick).toBe(10n);
    expect(h.workspace.getComponentPinStates(clk.id).out).toBe(1);

    h.workspace.toggleSwitch(sw.id);
    await h.workspace.setRunState(false); // drain SPSC ring while Paused
    expect(h.workspace.getComponentPinStates(sw.id).out).toBe(1);
    expect(h.workspace.getLedVisualState(led).level).toBe(0);

    await h.workspace.stepTick();
    expect(h.workspace.telemetry.tick).toBe(11n);
    expect(h.workspace.getLedVisualState(led)).toEqual({
      level: 1,
      color: 'green',
      hex: '#22FF66',
    });

    await h.workspace.setTargetHz(60);
    await h.workspace.setRunState(true);
    h.workerTransport.stepScheduledSlice(50);

    h.workspace.updateComponentProps(clk.id, { params: { halfPeriodTicks: 3 } });
    await h.workspace.waitForWorkerSync();

    const tickAtEdit = h.workspace.telemetry.tick;
    await h.workspace.stepClockEdge();
    expect(h.workspace.simStatus).toBe(SIM_STATUS_PAUSED);
    expect(h.workspace.telemetry.tick - tickAtEdit).toBeLessThanOrEqual(3n);

    await h.workspace.setRunState(true);
    await h.workspace.stepTick();
    expect(h.workspace.simStatus).toBe(SIM_STATUS_PAUSED);
    expect(h.workspace.telemetry.achievedMilliHz).toBe(0n);
  });

  it('T4-03: Cross-coupled NAND SR-Latch preserves Q=1, ~Q=0 across live hot-reload and Undo/Redo', async () => {
    const alloc = new ComponentIdAllocator();
    const latch = buildNandSrLatchCircuit(alloc);
    const h = await makeHarness({
      initialProject: { ...createEmptyProject('t4-03', 'SR Latch'), schematic: latch.schematic },
    });

    const swS = h.workspace.activeProject.schematic.components.find((c) => c.label === '~S');
    const ledQ = h.workspace.activeProject.schematic.components.find((c) => c.label === 'Q');
    const ledNQ = h.workspace.activeProject.schematic.components.find((c) => c.label === '~Q');
    expect(swS && ledQ && ledNQ).toBeTruthy();
    if (!swS || !ledQ || !ledNQ) return;

    h.workspace.toggleSwitch(swS.id); // ~S = 0, ~R = 1 => Q = 1, ~Q = 0
    await h.workspace.stepTick();
    await h.workspace.stepTick();
    expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
    expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);

    h.workspace.toggleSwitch(swS.id); // ~S = 1, ~R = 1 (Hold)
    await h.workspace.stepTick();
    await h.workspace.stepTick();
    expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
    expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);

    const extra = h.workspace.placeComponent('io_led', { x: 20, y: 0 }, { label: 'STATUS_LED' });
    expect(extra).not.toBeNull();
    if (!extra) return;
    await h.workspace.waitForWorkerSync();
    expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);

    h.workspace.deleteComponents([extra.id]);
    await h.workspace.waitForWorkerSync();
    expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);

    h.dispatchKeydown({ key: 'z', ctrlKey: true, targetTagName: 'BODY' });
    await h.workspace.waitForWorkerSync();
    const restored = h.workspace.activeProject.schematic.components.find(
      (c) => c.label === 'STATUS_LED',
    );
    expect(restored?.id).toBe(extra.id);
    expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
    expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);

    h.dispatchKeydown({ key: 'Z', ctrlKey: true, shiftKey: true, targetTagName: 'BODY' });
    await h.workspace.waitForWorkerSync();
    expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
    expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);
  });

  it('T4-04: Momentary push button SPSC saturation + blur coalescing & post-fence Reset reconciliation', async () => {
    const h = await makeHarness({ manualStepping: true, ringCapacity: 256 });
    const btn = h.workspace.placeComponent('io_button', { x: 0, y: 0 });
    const led = h.workspace.placeComponent('io_led', { x: 4, y: 0 });
    const sw = h.workspace.placeComponent('io_switch', { x: 0, y: 6 });
    expect(btn && led && sw).toBeTruthy();
    if (!btn || !led || !sw) return;

    const btnOut = getComponentPinWorldPositions(btn)[0];
    const ledIn = getComponentPinWorldPositions(led)[0];
    if (!btnOut || !ledIn) return;
    h.workspace.addWires([
      {
        id: asWireId('btn-led'),
        x1: btnOut.x,
        y1: btnOut.y,
        x2: ledIn.x,
        y2: ledIn.y,
        bitWidth: 1,
      },
    ]);
    await h.workspace.waitForWorkerSync();

    // Fill all 256 SPSC slots while consumer is paused (manualStepping: true)
    for (let i = 0; i < 256; i++) {
      h.simClient.pokeInput(asComponentId(5000 + i), 'switch', 1);
    }
    h.workspace.pressButton(btn.id);
    h.dispatchWindowBlur(); // releases btn via ButtonSet(0) -> coalesced into pendingPokes

    h.workerTransport.stepScheduledSlice(16);
    h.simClient.flushPendingPokes();
    await h.workspace.stepTick();
    expect(h.workspace.getComponentPinStates(btn.id).out).toBe(0);
    expect(h.workspace.getLedVisualState(led).level).toBe(0);
    const activeSab = h.getActiveSab();
    expect(activeSab).not.toBeNull();
    if (activeSab !== null) {
      expect(
        new ArenaReader(activeSab).getRingStats().coalescedOverflowCount,
      ).toBeGreaterThanOrEqual(2);
    }

    // Step 2: Reconcile post-fence ButtonSet(0) drained by a Running slice before Reset arrives
    await h.workspace.setRunState(true);
    h.workspace.pressButton(btn.id);
    h.workerTransport.stepScheduledSlice(32);
    h.tickFrame(32);
    expect(h.workspace.getComponentPinStates(btn.id).out).toBe(1);

    // Initiate Reset while btn is still in simClient.heldButtons (snapshots ringWriteIdxAtSend)
    const resetPromise = h.simClient.reset();
    // Release button post-fence and drain via Running worker slice BEFORE Reset microtask executes
    h.workspace.releaseButton(btn.id);
    h.workerTransport.stepScheduledSlice(48);
    await resetPromise;

    await h.workspace.setRunState(false);
    h.tickFrame(64);
    expect(h.workspace.telemetry.tick).toBe(0n);
    expect(h.workspace.getComponentPinStates(btn.id).out).toBe(0);
    expect(h.workspace.getLedVisualState(led).level).toBe(0);
    if (activeSab !== null) {
      const btnOutNode = h.workspace.getComponentPinNodes(btn.id)?.out;
      expect(btnOutNode).toBeDefined();
      if (btnOutNode !== undefined) {
        expect(new ArenaReader(activeSab).readNodeState(btnOutNode)).toBe(0);
      }
    }
  });

  it('T4-05: Multi-project lifecycle, dirty * guard & transitive custom IC .json bundle round-trip', async () => {
    const alloc = new ComponentIdAllocator();
    const { project, customIcs } = buildNestedSubcircuitChain(alloc);
    const h1 = await makeHarness({
      initialProject: { ...project, title: 'System_Top' },
    });

    expect(await h1.workspace.saveActiveProject()).toBe(true);
    expect(h1.workspace.isDirty).toBe(false);

    const topSwitch = h1.workspace.activeProject.schematic.components.find(
      (c) => c.typeId === 'io_switch',
    );
    expect(topSwitch).toBeDefined();
    if (!topSwitch) return;
    h1.workspace.updateComponentProps(topSwitch.id, { label: 'EN_IN' });
    expect(h1.workspace.isDirty).toBe(true);

    await h1.workspace.openProjectManagerModal();
    await h1.workspace.requestNewBlankProject();
    expect(h1.workspace.pendingUnsavedAction?.type).toBe('new-blank');
    await h1.workspace.resolvePendingUnsavedAction('cancel');

    expect(await h1.workspace.saveActiveProject()).toBe(true);
    expect(await h1.workspace.duplicateStoredProject(h1.workspace.activeProject.id)).toBe(true);
    const copy = h1.workspace.projectsList.find((p) => p.title.includes('(Copy)'));
    expect(copy).toBeDefined();
    if (!copy) return;

    expect(await h1.workspace.renameStoredProject(copy.id, 'System_Top_V2')).toBe(true);
    const exported = await h1.workspace.exportProjectBundle(copy.id);
    expect(exported).not.toBeNull();
    if (!exported) return;

    const parsedBundle = JSON.parse(exported.jsonText) as { customIcs: { typeId: string }[] };
    expect(parsedBundle.customIcs.map((ic) => ic.typeId).sort()).toEqual([
      'custom_ic_inner',
      'custom_ic_outer',
    ]);
    h1.dispose();

    // Fresh workspace with wiped storage imports bundle
    const h2 = await makeHarness();
    await h2.workspace.openProjectManagerModal();
    await h2.workspace.requestImportBundle(exported.jsonText);
    await h2.workspace.waitForWorkerSync();
    expect(h2.workspace.isDirty).toBe(false);
    expect(h2.workspace.hasCompileErrors).toBe(false);

    const sw2 = h2.workspace.activeProject.schematic.components.find(
      (c) => c.typeId === 'io_switch',
    );
    const led2 = h2.workspace.activeProject.schematic.components.find((c) => c.typeId === 'io_led');
    expect(sw2 && led2).toBeTruthy();
    if (!sw2 || !led2) return;

    h2.workspace.toggleSwitch(sw2.id);
    await h2.workspace.stepTick();
    await h2.workspace.stepTick();
    expect(h2.workspace.getLedVisualState(led2).level).toBe(1);
    expect(customIcs.size).toBe(2);
  });

  it('T4-06: Large-project IndexedDB save, reload, and portable .json bundle export/import without localStorage project writes', async () => {
    const h = await makeHarness();
    h.workspace.renameProject('Small_Gate_Test');
    h.workspace.placeComponent('gate_not', { x: 2, y: 2 });
    expect(await h.workspace.saveActiveProject()).toBe(true);
    const smallId = h.workspace.activeProject.id;

    await h.workspace.openProjectManagerModal();
    await h.workspace.requestNewBlankProject();
    h.workspace.renameProject('Large_Array_Project');

    const alloc = new ComponentIdAllocator();
    const big = buildOversizedProject(alloc, 20_000);
    for (const c of big.schematic.components) {
      h.workspace.placeComponent(c.typeId, { x: c.x, y: c.y }, { label: c.label });
    }

    h.dispatchKeydown({ key: 's', ctrlKey: true, targetTagName: 'BODY' });
    await vi.waitFor(() => {
      expect(h.workspace.isDirty).toBe(false);
    });
    expect(h.storage.length).toBe(0);

    const exported = await h.workspace.exportProjectBundle();
    expect(exported).not.toBeNull();
    expect(JSON.parse(exported?.jsonText ?? '{}')).toMatchObject({
      format: 'circuits-project-bundle',
      schemaVersion: 1,
    });

    const largeId = h.workspace.activeProject.id;
    expect(h.workspace.activeProject.schematic.components).toHaveLength(
      big.schematic.components.length,
    );
    expect(await h.storageService.loadProject(largeId)).not.toBeNull();
    expect(await h.storageService.loadProject(smallId)).not.toBeNull();

    await h.workspace.requestOpenProject(smallId);
    expect(h.workspace.activeProject.title).toBe('Small_Gate_Test');
    await h.workspace.requestOpenProject(largeId);
    expect(h.workspace.activeProject.schematic.components).toHaveLength(
      big.schematic.components.length,
    );
  });

  it('T4-07: Multi-driver contention blocking & non-blocking editor recovery via Undo', async () => {
    const h = await makeHarness();
    const sw1 = h.workspace.placeComponent('io_switch', { x: 0, y: 0 }, { label: 'SW1' });
    const not1 = h.workspace.placeComponent('gate_not', { x: 6, y: 0 }, { label: 'NOT1' });
    const led1 = h.workspace.placeComponent('io_led', { x: 10, y: 0 }, { label: 'LED1' });
    const sw2 = h.workspace.placeComponent('io_switch', { x: 0, y: 4 }, { label: 'SW2' });
    expect(sw1 && not1 && led1 && sw2).toBeTruthy();
    if (!sw1 || !not1 || !led1 || !sw2) return;

    const sw1Out = getComponentPinWorldPositions(sw1)[0];
    const sw2Out = getComponentPinWorldPositions(sw2)[0];
    const notIn = getComponentPinWorldPositions(not1).find((p) => p.name === 'in');
    const notOut = getComponentPinWorldPositions(not1).find((p) => p.name === 'out');
    const ledIn = getComponentPinWorldPositions(led1)[0];
    if (!sw1Out || !sw2Out || !notIn || !notOut || !ledIn) return;

    h.workspace.addWires([
      { id: asWireId('ok1'), x1: sw1Out.x, y1: sw1Out.y, x2: notIn.x, y2: notIn.y, bitWidth: 1 },
      { id: asWireId('ok2'), x1: notOut.x, y1: notOut.y, x2: ledIn.x, y2: ledIn.y, bitWidth: 1 },
    ]);
    await h.workspace.waitForWorkerSync();
    await h.workspace.stepTick();
    const validGen = h.workspace.telemetry.appliedNetlistGen;

    // Short SW2.out onto SW1.out -> NOT1.in at (4, 1)
    h.workspace.addWires([
      {
        id: asWireId('bad1'),
        x1: sw2Out.x,
        y1: sw2Out.y,
        x2: asGridX(4),
        y2: sw2Out.y,
        bitWidth: 1,
      },
      {
        id: asWireId('bad2'),
        x1: asGridX(4),
        y1: sw2Out.y,
        x2: asGridX(4),
        y2: notIn.y,
        bitWidth: 1,
      },
    ]);
    await h.workspace.waitForWorkerSync();

    expect(h.workspace.hasCompileErrors).toBe(true);
    const mdDiag = h.workspace.compileDiagnostics.find((d) => d.code === 'MULTI_DRIVER_CONTENTION');
    expect([mdDiag?.componentId, mdDiag?.secondaryComponentId]).toContain(sw1.id);
    expect([mdDiag?.componentId, mdDiag?.secondaryComponentId]).toContain(sw2.id);
    expect(h.workspace.telemetry.appliedNetlistGen).toBe(validGen);

    h.dispatchKeydown({ key: 'z', ctrlKey: true, targetTagName: 'BODY' });
    await h.workspace.waitForWorkerSync();
    expect(h.workspace.hasCompileErrors).toBe(false);
    expect(h.workspace.telemetry.appliedNetlistGen).toBe(h.workspace.netlistGeneration);
  });

  it('T4-08: Degraded crossOriginIsolated === false startup & UI/persistence resilience', async () => {
    const hSecure = await makeHarness({
      crossOriginIsolated: false,
      isSecureContext: true,
      strictIsolation: false,
    });
    expect(hSecure.simClient.mode).toBe('degraded-mock');
    expect(hSecure.simClient.isolationError?.code).toBe('CROSS_ORIGIN_ISOLATION_MISSING');
    expect(hSecure.simClient.isolationError?.message).toContain('Cross-Origin-Opener-Policy');
    expect(hSecure.workspace.isSabIsolated).toBe(false);

    const comp = hSecure.workspace.placeComponent('gate_and', { x: 2, y: 2 });
    expect(comp).not.toBeNull();
    if (!comp) return;
    hSecure.workspace.updateComponentProps(comp.id, { label: 'DEGRADED_OK' });
    expect(hSecure.workspace.undo()).toBe(true);
    expect(hSecure.workspace.redo()).toBe(true);
    expect(await hSecure.workspace.saveActiveProject()).toBe(true);
    hSecure.dispose();

    const hInsecure = await makeHarness({
      crossOriginIsolated: false,
      isSecureContext: false,
      strictIsolation: false,
    });
    expect(hInsecure.simClient.isolationError?.message).toContain('Secure Context');
    hInsecure.dispose();

    vi.stubGlobal('crossOriginIsolated', false);
    vi.stubGlobal('isSecureContext', true);
    const strictTransport = new InMemoryWorkerTransport();
    const strictClient = new SimulationClient({
      workerFactory: () => strictTransport,
      strictIsolation: true,
    });
    activeClients.push(strictClient);
    await expect(strictClient.init()).rejects.toThrow(SimulationBridgeError);
    strictTransport.terminate();
  });

  it('T4-09: Full keyboard-driven authoring respecting focus guards', async () => {
    const h = await makeHarness();

    h.workspace.setPaletteSearchQuery('and');
    h.dispatchKeydown({ key: 'Escape', targetTagName: 'INPUT' });
    expect(h.workspace.paletteSearchQuery).toBe('');

    h.workspace.armPlacement('gate_and');
    h.dispatchKeydown({ key: 'r', targetTagName: 'BODY' });
    expect(h.workspace.ghostRotation).toBe(90);
    const placed = h.workspace.placeComponent('gate_and', { x: 4, y: 4 });
    expect(placed?.rotation).toBe(90);

    h.dispatchKeydown({ key: 'w', targetTagName: 'BODY' });
    expect(h.workspace.toolMode).toBe('wire');
    h.dispatchKeydown({ key: 'v', targetTagName: 'BODY' });
    expect(h.workspace.toolMode).toBe('select');

    h.dispatchKeydown({ key: 'R', shiftKey: true, targetTagName: 'BODY' });
    expect(h.workspace.selectedComponents[0]?.rotation).toBe(0);

    h.dispatchKeydown({ key: 'd', ctrlKey: true, targetTagName: 'BODY' });
    expect(h.workspace.activeProject.schematic.components).toHaveLength(2);
    h.dispatchKeydown({ key: 's', ctrlKey: true, targetTagName: 'BODY' });
    await vi.waitFor(() => {
      expect(h.workspace.isDirty).toBe(false);
    });

    for (const tag of ['INPUT', 'TEXTAREA', 'SELECT'] as const) {
      for (const key of ['v', 'w', 'r', 'Delete', 'Backspace', ' ']) {
        expect(h.dispatchKeydown({ key, targetTagName: tag }).handled).toBe(false);
      }
    }
    expect(h.workspace.activeProject.schematic.components).toHaveLength(2);
    expect(h.workspace.selectedComponents[0]?.rotation).toBe(0);

    h.dispatchKeydown({ key: 'Delete', targetTagName: 'BODY' });
    expect(h.workspace.activeProject.schematic.components).toHaveLength(1);
    h.dispatchKeydown({ key: 'z', ctrlKey: true, targetTagName: 'BODY' });
    expect(h.workspace.activeProject.schematic.components).toHaveLength(2);
    h.dispatchKeydown({ key: 'Z', ctrlKey: true, shiftKey: true, targetTagName: 'BODY' });
    expect(h.workspace.activeProject.schematic.components).toHaveLength(1);
    void makeGridCoords;
  });

  it('T4-10: Full suite coverage count (198 Phase 1-2 + 116 Phase 3 = 314 Tier 1-4 IDs), core purity, tokens & build isolation gate', () => {
    const requiredE2eTestFiles = [
      './phase4_sim_t1_features.test.ts',
      './phase4_sim_t2_boundaries.test.ts',
      './phase4_sim_t3_combinations.test.ts',
      './phase4_sim_t4_workloads.test.ts',
      './tier1_features.test.ts',
      './tier1_phase3_features.test.ts',
      './tier2_boundaries.test.ts',
      './tier2_phase3_boundaries.test.ts',
      './tier3_pairwise.test.ts',
      './tier3_phase3_pairwise.test.ts',
      './tier4_phase3_scenarios.test.ts',
      './tier4_scenarios.test.ts',
      './tier5_adversarial.test.ts',
    ] as const;
    const allowedE2eTestFiles = new Set<string>([
      ...requiredE2eTestFiles,
      './phase4_sim_t5_adversarial.test.ts',
      './phase5_t1_features.test.ts',
      './phase5_t2_boundaries.test.ts',
      './phase5_t3_combinations.test.ts',
      './phase5_t4_workloads.test.ts',
      './phase5_t5_adversarial.test.ts',
      './phase6_t1_features.test.ts',
      './phase6_t2_boundaries.test.ts',
      './phase6_t3_pairwise.test.ts',
      './phase6_t4_scenarios.test.ts',
      './phase6_t5_adversarial.test.ts',
      './phase7_t1_features.test.ts',
      './phase7_t2_boundaries.test.ts',
      './phase7_t3_pairwise.test.ts',
      './phase7_t4_scenarios.test.ts',
      './phase7_t5_adversarial.test.ts',
      './phase8_t1_features.test.ts',
      './phase8_t2_boundaries.test.ts',
      './phase8_t3_pairwise.test.ts',
      './phase8_t4_scenarios.test.ts',
      './phase8_t5_adversarial.test.ts',
      './phase9_samples.test.ts',
      './phase10_r1_r5.test.ts',
      './phase11_multiline_notes.test.ts',
      './phase12_cpu_components.test.ts',
      './phase13_cpu_sample.test.ts',
    ]);
    const actualTestFiles = Object.keys(e2eTestSources).sort();
    for (const file of actualTestFiles) {
      expect(allowedE2eTestFiles.has(file), `Unexpected e2e test file ${file}`).toBe(true);
    }
    for (const required of requiredE2eTestFiles) {
      expect(e2eTestSources, `Missing required e2e test file ${required}`).toHaveProperty(required);
    }

    const itDeclarationPattern = /\bit\(\s*['"](T[12]-F\d{1,2}-\d{2}|T[34]-\d{2})\b/g;
    const declaredIds: string[] = [];
    const foundIds = new Set<string>();
    for (const src of Object.values(e2eTestSources)) {
      for (const match of src.matchAll(itDeclarationPattern)) {
        const id = match[1];
        if (id !== undefined) {
          declaredIds.push(id);
          foundIds.add(id);
        }
      }
    }

    const expectedIds: string[] = [];
    for (let f = 1; f <= 17; f++) {
      for (let n = 1; n <= 5; n++) {
        expectedIds.push(`T1-F${f}-0${n}`);
        expectedIds.push(`T2-F${f}-0${n}`);
      }
    }
    for (let n = 1; n <= 18; n++) {
      expectedIds.push(`T3-${String(n).padStart(2, '0')}`);
    }
    for (let n = 1; n <= 10; n++) {
      expectedIds.push(`T4-${String(n).padStart(2, '0')}`);
    }

    expect(declaredIds).toHaveLength(198);
    expect(foundIds.size).toBe(198);
    for (const expectedId of expectedIds) {
      expect(foundIds.has(expectedId), `Missing test ID ${expectedId}`).toBe(true);
    }

    const p3ItDeclarationPattern =
      /\bit\(\s*['"](T[12]-P3-F(?:0[2-9]|1[01])-0[1-5]|T3-P3-(?:0[1-9]|1[01])|T4-P3-0[1-5])\b/g;
    const declaredP3Ids: string[] = [];
    const foundP3Ids = new Set<string>();
    for (const src of Object.values(e2eTestSources)) {
      for (const match of src.matchAll(p3ItDeclarationPattern)) {
        const id = match[1];
        if (id !== undefined) {
          declaredP3Ids.push(id);
          foundP3Ids.add(id);
        }
      }
    }

    const expectedP3Ids: string[] = [];
    for (let f = 2; f <= 11; f++) {
      const fStr = String(f).padStart(2, '0');
      for (let n = 1; n <= 5; n++) {
        expectedP3Ids.push(`T1-P3-F${fStr}-0${n}`);
        expectedP3Ids.push(`T2-P3-F${fStr}-0${n}`);
      }
    }
    for (let n = 1; n <= 11; n++) {
      expectedP3Ids.push(`T3-P3-${String(n).padStart(2, '0')}`);
    }
    for (let n = 1; n <= 5; n++) {
      expectedP3Ids.push(`T4-P3-${String(n).padStart(2, '0')}`);
    }

    expect(declaredP3Ids).toHaveLength(116);
    expect(foundP3Ids.size).toBe(116);
    expect(foundIds.size + foundP3Ids.size).toBe(314);
    for (const expectedP3Id of expectedP3Ids) {
      expect(foundP3Ids.has(expectedP3Id), `Missing Phase 3 test ID ${expectedP3Id}`).toBe(true);
    }

    const forbidden =
      /svelte|pixi\.js|\.\.\/renderer|\.\.\/ui|\.\.\/worker|\bwindow\.|\bdocument\./;
    for (const [path, src] of Object.entries(coreSources)) {
      if (path.endsWith('.test.ts')) continue;
      expect(src, `Boundary leak in ${path}`).not.toMatch(forbidden);
    }

    expect(mainTsRaw).toContain("import './ui/styles/tokens.css'");
    expect(Object.keys(LED_COLOR_TOKENS)).toEqual(['red', 'green', 'yellow', 'blue']);

    const ts = JSON.parse(tsconfigJsonRaw) as { compilerOptions: Record<string, unknown> };
    expect(ts.compilerOptions.strict).toBe(true);
    expect(viteConfigRaw).toContain("'Cross-Origin-Opener-Policy': 'same-origin'");
    expect(viteConfigRaw).toContain("'Cross-Origin-Embedder-Policy': 'require-corp'");

    for (const [path, src] of Object.entries(prodSources)) {
      expect(src, `Prod file ${path} imports e2e`).not.toMatch(/from\s+['"][^'"]*e2e/);
    }
  });
});
