import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CommandHistory,
  ComponentIdAllocator,
  MoveComponentsCommand,
  type PlacedComponent,
  type ProjectDocument,
  SaveCustomIcCommand,
  type SchematicDocument,
  type SubcircuitDefinition,
  type WireSegment,
  asComponentId,
  asGridX,
  asGridY,
  asNodeId,
  asSubcircuitId,
  asWireId,
  compileSchematic,
  createCustomIcRegistry,
  createEmptyProject,
  createPlaceComponentCommand,
  getComponentPinWorldPositions,
} from '../core';
import {
  LocalStorageProjectStore,
  createProjectStorageService,
  exportProjectBundle,
  importProjectBundle,
} from '../storage';
import {
  ArenaConsumer,
  ArenaProducer,
  ArenaReader,
  INPUT_KIND_BUTTON_SET,
  INPUT_KIND_SWITCH_SET,
  type MainToWorkerMessage,
  MockSimEngine,
  SIM_STATUS_PAUSED,
  SIM_STATUS_RUNNING,
  SimulationBridgeError,
  SimulationClient,
  type WorkerLike,
  type WorkerMessagePort,
  type WorkerToMainMessage,
  allocateArena,
  createWorkerRuntime,
} from '../worker';
import { buildOversizedProject } from './circuits';
import { type E2EWorkspaceHarness, createE2EWorkspaceHarness } from './harness';
import { MemoryIDBFactory, MemoryStorage } from './mocks';

import partsPaletteSourceRaw from '../ui/components/PartsPalette.svelte?raw';
import propertyInspectorSourceRaw from '../ui/components/PropertyInspector.svelte?raw';
import packageIcModalSourceRaw from '../ui/modals/PackageIcModal.svelte?raw';
import projectManagerModalSourceRaw from '../ui/modals/ProjectManagerModal.svelte?raw';
import quotaExceededModalSourceRaw from '../ui/modals/QuotaExceededModal.svelte?raw';
import modalFocusSourceRaw from '../ui/modals/modalFocus.ts?raw';

const activeHarnesses: E2EWorkspaceHarness[] = [];
const activeClients: SimulationClient[] = [];

async function makeHarness(
  options: Parameters<typeof createE2EWorkspaceHarness>[0] = {},
): Promise<E2EWorkspaceHarness> {
  const harness = await createE2EWorkspaceHarness(options);
  activeHarnesses.push(harness);
  return harness;
}

afterEach(() => {
  while (activeHarnesses.length > 0) {
    activeHarnesses.pop()?.dispose();
  }
  while (activeClients.length > 0) {
    activeClients.pop()?.dispose();
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function mkWire(id: string, x1: number, y1: number, x2: number, y2: number): WireSegment {
  return {
    id: asWireId(id),
    x1: asGridX(x1),
    y1: asGridY(y1),
    x2: asGridX(x2),
    y2: asGridY(y2),
    bitWidth: 1,
  };
}

describe('Tier 5: Adversarial Hardening & Regression Suite', () => {
  it('T5-01: rejects unsafe-integer halfPeriodTicks (1e20, MAX_SAFE_INTEGER+1) and restores PropertyInspector DOM value', async () => {
    const h = await makeHarness({ defaultBackend: 'indexeddb' });
    const clk = h.workspace.placeComponent(
      'io_clock',
      { x: 2, y: 2 },
      { params: { halfPeriodTicks: 10 } },
    );
    expect(clk).not.toBeNull();
    if (!clk) return;
    await h.workspace.waitForWorkerSync();

    for (const bad of [
      1e20,
      Number.MAX_SAFE_INTEGER + 1,
      0,
      -5,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]) {
      h.workspace.updateComponentProps(clk.id, { params: { halfPeriodTicks: bad } });
      await h.workspace.waitForWorkerSync();
      const stored = h.workspace.activeProject.schematic.components.find((c) => c.id === clk.id);
      expect(stored?.params.halfPeriodTicks).toBe(10);
      expect(h.workspace.hasCompileErrors).toBe(false);
    }

    expect(await h.workspace.saveActiveProject('indexeddb')).toBe(true);
    expect(h.workspace.modalError).toBeNull();

    // MAX_SAFE_INTEGER itself is accepted cleanly
    h.workspace.updateComponentProps(clk.id, {
      params: { halfPeriodTicks: Number.MAX_SAFE_INTEGER },
    });
    await h.workspace.waitForWorkerSync();
    expect(
      h.workspace.activeProject.schematic.components.find((c) => c.id === clk.id)?.params
        .halfPeriodTicks,
    ).toBe(Number.MAX_SAFE_INTEGER);
    expect(h.workspace.hasCompileErrors).toBe(false);

    // PropertyInspector enforces Number.isSafeInteger and restores DOM .value on invalid commit & preset click
    expect(propertyInspectorSourceRaw).toContain('!Number.isSafeInteger(parsed)');
    expect(propertyInspectorSourceRaw).toContain(
      'input.value = String(comp.params.halfPeriodTicks ?? 10)',
    );
    expect(propertyInspectorSourceRaw).toContain('clockInputEl.value = String(ticks)');
  });

  it('T5-02: rejects targetHz / targetMilliHz float overflow cleanly without RangeError or ENGINE_INTERNAL_FAULT', async () => {
    // Degraded-mock mode
    vi.stubGlobal('crossOriginIsolated', false);
    const degraded = new SimulationClient({ strictIsolation: false });
    activeClients.push(degraded);
    await degraded.init();
    expect(degraded.mode).toBe('degraded-mock');

    for (const overflowHz of [1e306, 1e20, 1e13]) {
      await expect(degraded.setTargetHz(overflowHz)).rejects.toThrow(SimulationBridgeError);
      expect(degraded.readTelemetry().targetMilliHz).toBe(1000n);
    }
    await expect(degraded.setTargetMilliHz(1e308)).rejects.toThrow(SimulationBridgeError);

    // Worker-SAB mode via harness
    const h = await makeHarness();
    await h.workspace.setTargetHz(25);
    expect(h.workspace.targetHz).toBe(25);

    await h.workspace.setTargetHz(1e306);
    expect(h.workspace.targetHz).toBe(25);
    expect(h.workspace.workerError).toBeNull();

    await expect(h.simClient.setTargetHz(1e306)).rejects.toThrow(SimulationBridgeError);
    await expect(h.simClient.setTargetMilliHz(1e20)).rejects.toThrow(SimulationBridgeError);

    // Direct worker SetTargetHz message returns INVALID_COMMAND_ARGS, never ENGINE_INTERNAL_FAULT
    const workerMessages: WorkerToMainMessage[] = [];
    let listener: ((ev: { readonly data: MainToWorkerMessage }) => void) | null = null;
    const port: WorkerMessagePort = {
      addEventListener: (_type, l) => {
        listener = l;
      },
      postMessage: (m) => workerMessages.push(m),
    };
    const runtime = createWorkerRuntime(port);
    try {
      (listener as ((ev: { readonly data: MainToWorkerMessage }) => void) | null)?.({
        data: { type: 'SetTargetHz', requestId: 99, targetHz: 1e306 },
      });
      const errMsg = workerMessages.find((m) => m.type === 'CommandError');
      expect(errMsg).toBeDefined();
      if (errMsg?.type === 'CommandError') {
        expect(errMsg.code).toBe('INVALID_COMMAND_ARGS');
      }
    } finally {
      runtime.dispose();
    }
  });

  it('T5-03: eliminates pendingSwitchTargets flicker race under worker-sab framePublishSeq skew', async () => {
    const h = await makeHarness({ manualStepping: true });
    const sw = h.workspace.placeComponent('io_switch', { x: 2, y: 2 });
    expect(sw).not.toBeNull();
    if (!sw) return;
    await h.workspace.waitForWorkerSync();
    h.tickFrame(0);

    // 1. Toggle switch ON (#1)
    h.workspace.toggleSwitch(sw.id);
    expect(h.workspace.getComponentPinStates(sw.id).out).toBe(1);

    // 2. Worker drains poke #1 and increments SAB framePublishSeq BEFORE rAF tickFrame runs
    h.workerTransport.stepScheduledSlice(16);
    const activeSab = h.getActiveSab();
    expect(activeSab).not.toBeNull();
    if (activeSab !== null) {
      expect(new ArenaReader(activeSab).readTelemetry().framePublishSeq).toBeGreaterThan(
        h.workspace.telemetry.framePublishSeq,
      );
    }

    // 3. User toggles switch OFF (#2) before tickFrame ran -> must stay 0, never snap back to 1
    h.workspace.toggleSwitch(sw.id);
    expect(h.workspace.getComponentPinStates(sw.id).out).toBe(0);

    // 4. Rapidly toggle ON (#3) then OFF (#4) before worker drains either; worker only drains next slice
    h.workspace.toggleSwitch(sw.id);
    expect(h.workspace.getComponentPinStates(sw.id).out).toBe(1);
    h.workspace.toggleSwitch(sw.id);
    expect(h.workspace.getComponentPinStates(sw.id).out).toBe(0);

    // 5. Worker drains remaining pokes and publishes; rAF reads 0 cleanly from SAB
    h.workerTransport.stepScheduledSlice(32);
    h.tickFrame(32);
    expect(h.workspace.getComponentPinStates(sw.id).out).toBe(0);
    if (activeSab !== null) {
      const swNode = h.workspace.getComponentPinNodes(sw.id)?.out;
      expect(swNode).toBeDefined();
      if (swNode !== undefined) {
        expect(new ArenaReader(activeSab).readNodeState(swNode)).toBe(0);
      }
    }
  });

  it('T5-04: PartsPalette search Escape stops propagation so clearing query preserves armedComponentTypeId', async () => {
    expect(partsPaletteSourceRaw).toContain('event.stopPropagation()');

    const h = await makeHarness();
    h.workspace.armPlacement('gate_nand');
    h.workspace.setPaletteSearchQuery('nand');

    // Simulating the workspaceLogic fallback when search input had query vs empty
    const res1 = h.dispatchKeydown({ key: 'Escape', targetTagName: 'INPUT' });
    expect(res1.handled).toBe(true);
    expect(h.workspace.paletteSearchQuery).toBe('');
    expect(h.workspace.armedComponentTypeId).toBe('gate_nand');

    const res2 = h.dispatchKeydown({ key: 'Escape', targetTagName: 'INPUT' });
    expect(res2.handled).toBe(true);
    expect(h.workspace.armedComponentTypeId).toBeNull();
  });

  it('T5-05: Modal focus management, Tab/Shift+Tab trapping, and PackageIcModal Enter submit are wired across all 3 modals', () => {
    expect(modalFocusSourceRaw).toContain('export function trapModalTabKey');
    expect(modalFocusSourceRaw).toContain('export function setupModalFocus');
    expect(modalFocusSourceRaw).toContain('export function getFocusableElements');

    for (const modalSrc of [
      projectManagerModalSourceRaw,
      packageIcModalSourceRaw,
      quotaExceededModalSourceRaw,
    ]) {
      expect(modalSrc).toContain('setupModalFocus');
      expect(modalSrc).toContain('trapModalTabKey');
      expect(modalSrc).toContain('tabindex="-1"');
    }
    expect(packageIcModalSourceRaw).toContain("event.key === 'Enter' && validation.ok");
    expect(packageIcModalSourceRaw).toContain('workspace.confirmPackageIc()');
  });

  it('T5-06: resolvePendingUnsavedAction("save") clears pendingUnsavedAction on QuotaExceededError so Escape dismisses cleanly', async () => {
    const h = await makeHarness({
      localStorageQuotaBytes: 4096,
      defaultBackend: 'localstorage',
    });
    h.workspace.placeComponent('io_switch', { x: 2, y: 2 });
    const oversized = buildOversizedProject(new ComponentIdAllocator(), 6000);
    // Add components into active project to exceed 4KB localStorage quota
    for (const comp of oversized.schematic.components) {
      h.workspace.placeComponent(comp.typeId, { x: comp.x, y: comp.y }, { label: comp.label });
    }
    expect(h.workspace.isDirty).toBe(true);

    await h.workspace.openProjectManagerModal();
    await h.workspace.requestNewBlankProject();
    expect(h.workspace.pendingUnsavedAction).toEqual({ type: 'new-blank' });

    await h.workspace.resolvePendingUnsavedAction('save');
    expect(h.workspace.activeModal).toBe('quota-exceeded');
    expect(h.workspace.pendingUnsavedAction).toBeNull();

    // First Escape closes QuotaExceededModal directly instead of silently clearing stale pendingUnsavedAction
    const esc = h.dispatchKeydown({ key: 'Escape', targetTagName: 'BODY' });
    expect(esc.handled).toBe(true);
    expect(h.workspace.activeModal).toBe('none');
  });

  it('T5-07: SimulationClient.reset() and project switching pause a Running simulation in worker-sab and degraded-mock', async () => {
    const h = await makeHarness({ defaultBackend: 'indexeddb' });
    h.workspace.placeComponent('io_clock', { x: 2, y: 2 }, { params: { halfPeriodTicks: 2 } });
    await h.workspace.waitForWorkerSync();

    // 1. Direct simClient.reset() pauses Running worker-sab simulation
    await h.workspace.setRunState(true);
    expect(h.workspace.simStatus).toBe(SIM_STATUS_RUNNING);
    await h.simClient.reset();
    h.tickFrame(16);
    expect(h.workspace.simStatus).toBe(SIM_STATUS_PAUSED);
    expect(h.workspace.telemetry.tick).toBe(0n);

    // 2. Switching to a new blank project pauses Running simulation
    await h.workspace.setRunState(true);
    expect(h.workspace.isRunning).toBe(true);
    await h.workspace.requestNewBlankProject();
    await h.workspace.resolvePendingUnsavedAction('discard');
    await h.workspace.waitForWorkerSync();
    expect(h.workspace.isRunning).toBe(false);
    expect(h.workspace.simStatus).toBe(SIM_STATUS_PAUSED);
    expect(h.workspace.telemetry.tick).toBe(0n);

    // 3. Degraded-mock simClient.reset() also pauses Running simulation
    vi.stubGlobal('crossOriginIsolated', false);
    const degraded = new SimulationClient({ strictIsolation: false });
    activeClients.push(degraded);
    await degraded.init();
    await degraded.setRunState(true);
    expect(degraded.readTelemetry().simStatus).toBe(SIM_STATUS_RUNNING);
    await degraded.reset();
    expect(degraded.readTelemetry().simStatus).toBe(SIM_STATUS_PAUSED);
    expect(degraded.readTelemetry().tick).toBe(0n);
  });

  it('T5-08: compileSchematic rejects duplicate ComponentIds in root and nested custom IC schematics', () => {
    const dupRoot: SchematicDocument = {
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_switch',
          x: asGridX(0),
          y: asGridY(0),
          rotation: 0,
          label: 'A',
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(1),
          typeId: 'io_led',
          x: asGridX(6),
          y: asGridY(0),
          rotation: 0,
          label: 'L',
          params: { color: 'red' },
        },
      ],
      wires: [],
    };
    const rootRes = compileSchematic(dupRoot, { netlistGeneration: 1 });
    expect(rootRes.ok).toBe(false);
    if (!rootRes.ok) {
      expect(rootRes.diagnostics.some((d) => d.code === 'DUPLICATE_COMPONENT_ID')).toBe(true);
    }

    const badSub: SubcircuitDefinition = {
      id: asSubcircuitId('ic-dup'),
      typeId: 'custom_dup',
      name: 'DupIc',
      inputs: [{ name: 'a', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 }],
      outputs: [{ name: 'y', direction: 'output', x: asGridX(8), y: asGridY(0), bitWidth: 1 }],
      schematic: {
        components: [
          {
            id: asComponentId(5),
            typeId: 'port_input',
            x: asGridX(0),
            y: asGridY(0),
            rotation: 0,
            label: 'a',
            params: {},
          },
          {
            id: asComponentId(5),
            typeId: 'port_output',
            x: asGridX(8),
            y: asGridY(0),
            rotation: 0,
            label: 'y',
            params: {},
          },
        ],
        wires: [],
      },
      updatedAt: '2026-11-22T00:00:00.000Z',
    };
    const caller: SchematicDocument = {
      components: [
        {
          id: asComponentId(10),
          typeId: 'custom_dup',
          x: asGridX(2),
          y: asGridY(2),
          rotation: 0,
          label: 'U1',
          params: {},
        },
      ],
      wires: [],
    };
    const subRes = compileSchematic(caller, {
      netlistGeneration: 1,
      customIcs: createCustomIcRegistry([badSub]),
    });
    expect(subRes.ok).toBe(false);
    if (!subRes.ok) {
      expect(subRes.diagnostics.some((d) => d.code === 'DUPLICATE_COMPONENT_ID')).toBe(true);
    }
  });

  it('T5-09: loadProject("") returns null consistently across IndexedDB, localStorage, and omitted backend; delete missing ID is safe', async () => {
    const storage = new MemoryStorage();
    const idb = new MemoryIDBFactory();
    const lsStore = new LocalStorageProjectStore({ storage });
    const svc = createProjectStorageService({ localStorage: storage, idbFactory: idb });

    expect(lsStore.get('')).toBeNull();
    expect(lsStore.get('   ')).toBeNull();
    lsStore.delete('');
    lsStore.delete('nonexistent-id');
    expect(storage.getItem('circuits:v1:projects-index')).toBeNull();

    expect(await svc.loadProject('', 'indexeddb')).toBeNull();
    expect(await svc.loadProject('', 'localstorage')).toBeNull();
    expect(await svc.loadProject('')).toBeNull();
  });

  it('T5-10: pass-through Custom IC merges caller nets cleanly for fan-out and multi-driver contention detection', () => {
    const passIc: SubcircuitDefinition = {
      id: asSubcircuitId('ic-wire'),
      typeId: 'custom_wire',
      name: 'WireThrough',
      inputs: [{ name: 'in', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 }],
      outputs: [{ name: 'out', direction: 'output', x: asGridX(6), y: asGridY(0), bitWidth: 1 }],
      schematic: {
        components: [
          {
            id: asComponentId(1),
            typeId: 'port_input',
            x: asGridX(0),
            y: asGridY(0),
            rotation: 0,
            label: 'in',
            params: {},
          },
          {
            id: asComponentId(2),
            typeId: 'port_output',
            x: asGridX(6),
            y: asGridY(0),
            rotation: 0,
            label: 'out',
            params: {},
          },
        ],
        wires: [
          // port_input pin out is (2, 1); port_output pin in is (6, 1)
          mkWire('w-pass', 2, 1, 6, 1),
        ],
      },
      updatedAt: '2026-11-22T00:00:00.000Z',
    };
    const registry = createCustomIcRegistry([passIc]);

    // 1. Fan-out through pass-through IC to two NOT gates
    const sw: PlacedComponent = {
      id: asComponentId(10),
      typeId: 'io_switch',
      x: asGridX(0),
      y: asGridY(0),
      rotation: 0,
      label: 'SW',
      params: { defaultState: 1 },
    };
    const u1: PlacedComponent = {
      id: asComponentId(11),
      typeId: 'custom_wire',
      x: asGridX(4),
      y: asGridY(0),
      rotation: 0,
      label: 'U1',
      params: {},
    };
    const not1: PlacedComponent = {
      id: asComponentId(12),
      typeId: 'gate_not',
      x: asGridX(10),
      y: asGridY(0),
      rotation: 0,
      label: 'N1',
      params: {},
    };
    const not2: PlacedComponent = {
      id: asComponentId(13),
      typeId: 'gate_not',
      x: asGridX(10),
      y: asGridY(4),
      rotation: 0,
      label: 'N2',
      params: {},
    };
    const swOut = getComponentPinWorldPositions(sw, registry)[0];
    const u1Pins = getComponentPinWorldPositions(u1, registry);
    const n1In = getComponentPinWorldPositions(not1, registry)[0];
    const n2In = getComponentPinWorldPositions(not2, registry)[0];
    expect(swOut && u1Pins[0] && u1Pins[1] && n1In && n2In).toBeTruthy();
    if (!swOut || !u1Pins[0] || !u1Pins[1] || !n1In || !n2In) return;

    const fanoutRes = compileSchematic(
      {
        components: [sw, u1, not1, not2],
        wires: [
          mkWire('w1', swOut.x, swOut.y, u1Pins[0].x, u1Pins[0].y),
          mkWire('w2', u1Pins[1].x, u1Pins[1].y, n1In.x, n1In.y),
          mkWire('w3', u1Pins[1].x, u1Pins[1].y, u1Pins[1].x, n2In.y),
          mkWire('w4', u1Pins[1].x, n2In.y, n2In.x, n2In.y),
        ],
      },
      { netlistGeneration: 1, customIcs: registry },
    );
    expect(fanoutRes.ok).toBe(true);
    if (fanoutRes.ok) {
      const swNode = fanoutRes.componentNodes.get(sw.id)?.out;
      expect(fanoutRes.componentNodes.get(not1.id)?.in).toBe(swNode);
      expect(fanoutRes.componentNodes.get(not2.id)?.in).toBe(swNode);
    }

    // 2. Multi-driver contention across pass-through IC (SW1 -> U1 -> SW2.out)
    const sw2: PlacedComponent = {
      id: asComponentId(14),
      typeId: 'io_switch',
      x: asGridX(10),
      y: asGridY(0),
      rotation: 0,
      label: 'SW2',
      params: { defaultState: 0 },
    };
    const sw2Out = getComponentPinWorldPositions(sw2, registry)[0];
    expect(sw2Out).toBeDefined();
    if (!sw2Out) return;

    const contentionRes = compileSchematic(
      {
        components: [sw, u1, sw2],
        wires: [
          mkWire('wc1', swOut.x, swOut.y, u1Pins[0].x, u1Pins[0].y),
          mkWire('wc2', u1Pins[1].x, u1Pins[1].y, sw2Out.x, sw2Out.y),
        ],
      },
      { netlistGeneration: 2, customIcs: registry },
    );
    expect(contentionRes.ok).toBe(false);
    if (!contentionRes.ok) {
      expect(contentionRes.diagnostics.some((d) => d.code === 'MULTI_DRIVER_CONTENTION')).toBe(
        true,
      );
    }
  });

  it('T5-11: rotated port_input and port_output markers (90/180/270 deg) compute exact pin positions and compile in Custom IC', () => {
    const rotations = [90, 180, 270] as const;
    for (const rot of rotations) {
      const pIn: PlacedComponent = {
        id: asComponentId(1),
        typeId: 'port_input',
        x: asGridX(2),
        y: asGridY(2),
        rotation: rot,
        label: 'a',
        params: {},
      };
      const notGate: PlacedComponent = {
        id: asComponentId(2),
        typeId: 'gate_not',
        x: asGridX(6),
        y: asGridY(2),
        rotation: 0,
        label: 'INV',
        params: {},
      };
      const pOut: PlacedComponent = {
        id: asComponentId(3),
        typeId: 'port_output',
        x: asGridX(12),
        y: asGridY(2),
        rotation: rot,
        label: 'y',
        params: {},
      };
      const pInPin = getComponentPinWorldPositions(pIn)[0];
      const gatePins = getComponentPinWorldPositions(notGate);
      const pOutPin = getComponentPinWorldPositions(pOut)[0];
      expect(pInPin && gatePins[0] && gatePins[1] && pOutPin).toBeTruthy();
      if (!pInPin || !gatePins[0] || !gatePins[1] || !pOutPin) return;

      const subDef: SubcircuitDefinition = {
        id: asSubcircuitId(`ic-rot-${rot}`),
        typeId: `custom_rot_${rot}`,
        name: `Rot${rot}`,
        inputs: [{ name: 'a', direction: 'input', x: pIn.x, y: pIn.y, bitWidth: 1 }],
        outputs: [{ name: 'y', direction: 'output', x: pOut.x, y: pOut.y, bitWidth: 1 }],
        schematic: {
          components: [pIn, notGate, pOut],
          wires: [
            mkWire('wa1', pInPin.x, pInPin.y, pInPin.x, gatePins[0].y),
            mkWire('wa2', pInPin.x, gatePins[0].y, gatePins[0].x, gatePins[0].y),
            mkWire('wb1', gatePins[1].x, gatePins[1].y, pOutPin.x, gatePins[1].y),
            mkWire('wb2', pOutPin.x, gatePins[1].y, pOutPin.x, pOutPin.y),
          ],
        },
        updatedAt: '2026-11-22T00:00:00.000Z',
      };

      const registry = createCustomIcRegistry([subDef]);
      const sw: PlacedComponent = {
        id: asComponentId(10),
        typeId: 'io_switch',
        x: asGridX(0),
        y: asGridY(0),
        rotation: 0,
        label: 'S',
        params: { defaultState: 1 },
      };
      const icInst: PlacedComponent = {
        id: asComponentId(11),
        typeId: subDef.typeId,
        x: asGridX(4),
        y: asGridY(0),
        rotation: 0,
        label: 'U',
        params: {},
      };
      const swPin = getComponentPinWorldPositions(sw, registry)[0];
      const icIn = getComponentPinWorldPositions(icInst, registry)[0];
      expect(swPin && icIn).toBeTruthy();
      if (!swPin || !icIn) return;

      const compiled = compileSchematic(
        {
          components: [sw, icInst],
          wires: [mkWire('wt', swPin.x, swPin.y, icIn.x, icIn.y)],
        },
        { netlistGeneration: 1, customIcs: registry },
      );
      expect(compiled.ok).toBe(true);
      if (compiled.ok) {
        const engine = new MockSimEngine();
        engine.loadNetlist(JSON.stringify(compiled.netlist), 'coldReset');
        engine.stepSingleTick();
        const outNode = compiled.componentNodes.get(icInst.id)?.y;
        expect(outNode).toBeDefined();
        if (outNode !== undefined) {
          expect(engine.getNodeState(outNode)).toBe(0);
        }
      }
    }
  });

  it('T5-12: SaveCustomIcCommand overwrite/undo/redo, MoveComponentsCommand, and CommandHistory bounded eviction', () => {
    const history = new CommandHistory(2);
    const alloc = new ComponentIdAllocator();
    let proj: ProjectDocument = createEmptyProject('p-cmd', 'CmdTest', '2026-11-22T00:00:00.000Z');

    const v1: SubcircuitDefinition = {
      id: asSubcircuitId('ic-1'),
      typeId: 'custom_block',
      name: 'BlockV1',
      inputs: [{ name: 'a', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 }],
      outputs: [],
      schematic: { components: [], wires: [] },
      updatedAt: '2026-11-22T00:00:01.000Z',
    };
    const v2: SubcircuitDefinition = {
      ...v1,
      name: 'BlockV2',
      updatedAt: '2026-11-22T00:00:02.000Z',
    };

    proj = history.execute(new SaveCustomIcCommand(v1), proj);
    expect(proj.customIcs[0]?.name).toBe('BlockV1');

    proj = history.execute(new SaveCustomIcCommand(v2), proj);
    expect(proj.customIcs).toHaveLength(1);
    expect(proj.customIcs[0]?.name).toBe('BlockV2');

    proj = history.undo(proj) ?? proj;
    expect(proj.customIcs[0]?.name).toBe('BlockV1');

    proj = history.redo(proj) ?? proj;
    expect(proj.customIcs[0]?.name).toBe('BlockV2');

    // Place + Move + Bounded eviction (maxEntries = 2 evicts oldest entries)
    const placeCmd = createPlaceComponentCommand(alloc, {
      typeId: 'gate_and',
      x: asGridX(2),
      y: asGridY(2),
    });
    proj = history.execute(placeCmd, proj);
    const compId = proj.schematic.components[0]?.id;
    expect(compId).toBeDefined();
    if (compId === undefined) return;

    proj = history.execute(new MoveComponentsCommand([compId], 3, -1), proj);
    expect(proj.schematic.components[0]?.x).toBe(5);
    expect(proj.schematic.components[0]?.y).toBe(1);

    // Undo Move restores (2, 2); only 2 entries exist in history so oldest SaveCustomIc was evicted
    proj = history.undo(proj) ?? proj;
    expect(proj.schematic.components[0]?.x).toBe(2);
    expect(proj.schematic.components[0]?.y).toBe(2);
    expect(history.undo(proj)).not.toBeNull(); // undoes placeCmd
    expect(history.canUndo).toBe(false); // SaveCustomIc entries evicted at capacity 2
  });

  it('T5-13: MockSimEngine.applyInputPoke rejects mismatched input kind and unknown ComponentId without mutation', () => {
    const engine = new MockSimEngine();
    const res = engine.loadNetlist(
      JSON.stringify({
        schemaVersion: 1,
        netlistGeneration: 1,
        nodeCount: 2,
        components: [
          {
            id: 1,
            typeId: 'io_button',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [0] }],
            params: {},
          },
          {
            id: 2,
            typeId: 'io_switch',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [1] }],
            params: { defaultState: 0 },
          },
        ],
      }),
      'coldReset',
    );
    expect(res.ok).toBe(true);

    expect(engine.applyInputPoke(asComponentId(1), INPUT_KIND_SWITCH_SET, 1)).toBe(false);
    expect(engine.getNodeState(asNodeId(0))).toBe(0);

    expect(engine.applyInputPoke(asComponentId(2), INPUT_KIND_BUTTON_SET, 1)).toBe(false);
    expect(engine.getNodeState(asNodeId(1))).toBe(0);

    expect(engine.applyInputPoke(asComponentId(999), INPUT_KIND_SWITCH_SET, 1)).toBe(false);
  });

  it('T5-14: StepClockEdge handles multiple coprime clocks (3 & 5) and toggles shared edge at tick 15', () => {
    const engine = new MockSimEngine();
    engine.loadNetlist(
      JSON.stringify({
        schemaVersion: 1,
        netlistGeneration: 1,
        nodeCount: 2,
        components: [
          {
            id: 1,
            typeId: 'io_clock',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [0] }],
            params: { halfPeriodTicks: 3 },
          },
          {
            id: 2,
            typeId: 'io_clock',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [1] }],
            params: { halfPeriodTicks: 5 },
          },
        ],
      }),
      'coldReset',
    );

    const observed: Array<{ tick: bigint; c3: number; c5: number }> = [];
    while (engine.getCurrentTick() < 15n) {
      const step = engine.stepClockEdge();
      expect(step.stepOutcome).toBe('clock_edge_reached');
      observed.push({
        tick: engine.getCurrentTick(),
        c3: engine.getNodeState(asNodeId(0)),
        c5: engine.getNodeState(asNodeId(1)),
      });
    }

    expect(observed).toEqual([
      { tick: 3n, c3: 1, c5: 0 },
      { tick: 5n, c3: 1, c5: 1 },
      { tick: 6n, c3: 0, c5: 1 },
      { tick: 9n, c3: 1, c5: 1 },
      { tick: 10n, c3: 1, c5: 0 },
      { tick: 12n, c3: 0, c5: 0 },
      { tick: 15n, c3: 1, c5: 1 },
    ]);
  });

  it('T5-15: SimulationClient rejects commands before init() and rejects pending commands on worker.onerror with WORKER_FAULTED', async () => {
    const uninit = new SimulationClient();
    activeClients.push(uninit);

    await expect(
      uninit.loadNetlist(
        { schemaVersion: 1, netlistGeneration: 1, nodeCount: 0, components: [] },
        'coldReset',
      ),
    ).rejects.toThrow(SimulationBridgeError);
    await expect(uninit.setRunState(true)).rejects.toThrow(SimulationBridgeError);
    await expect(uninit.stepTick()).rejects.toThrow(SimulationBridgeError);
    await expect(uninit.stepClockEdge()).rejects.toThrow(SimulationBridgeError);
    await expect(uninit.reset()).rejects.toThrow(SimulationBridgeError);
    await expect(uninit.setTargetHz(10)).rejects.toThrow(SimulationBridgeError);
    expect(() => uninit.pokeInput(asComponentId(1), 'button', 1)).toThrow(SimulationBridgeError);

    vi.stubGlobal('crossOriginIsolated', true);
    let errorCb: ((ev: { readonly message?: string }) => void) | null = null;
    let msgCb: ((ev: { readonly data?: unknown }) => void) | null = null;
    const crashingWorker: WorkerLike = {
      addEventListener(type, listener) {
        if (type === 'error') errorCb = listener;
        if (type === 'message') msgCb = listener;
      },
      removeEventListener() {},
      postMessage(msg) {
        if (msg.type === 'InitArena') {
          queueMicrotask(() => {
            msgCb?.({
              data: {
                type: 'CommandAck',
                requestId: msg.requestId,
                command: 'InitArena',
                tick: 0n,
                arenaGeneration: msg.arenaGeneration,
                netlistGeneration: 0,
              } satisfies WorkerToMainMessage,
            });
          });
        } else if (msg.type === 'Run') {
          // Simulate uncaught worker crash while Run command is in flight
          queueMicrotask(() => {
            errorCb?.({ message: 'Simulated OOM worker crash' });
          });
        }
      },
      terminate() {},
    };

    const faultClient = new SimulationClient({ workerFactory: () => crashingWorker });
    activeClients.push(faultClient);

    const initP = faultClient.init();
    queueMicrotask(() => {
      msgCb?.({
        data: {
          type: 'WorkerReady',
          protocolVersion: 1,
          backend: 'mock-ts',
        } satisfies WorkerToMainMessage,
      });
    });
    await initP;

    let caughtErr: unknown;
    try {
      await faultClient.setRunState(true);
    } catch (err) {
      caughtErr = err;
    }
    expect(caughtErr).toBeInstanceOf(SimulationBridgeError);
    expect((caughtErr as SimulationBridgeError).code).toBe('WORKER_FAULTED');
    expect(faultClient.lastError?.code).toBe('WORKER_FAULTED');
  });

  it('T5-16: ArenaProducer.flushPendingPokes handles partial ring drain across distinct ComponentIds', () => {
    const { sab } = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 64 });
    const producer = new ArenaProducer(sab);
    const consumer = new ArenaConsumer(sab);

    // Fill all 64 slots
    for (let i = 1; i <= 64; i++) {
      producer.enqueue(asComponentId(i), INPUT_KIND_SWITCH_SET, 1);
    }
    // Overflow 3 distinct ComponentIds
    producer.enqueue(asComponentId(201), INPUT_KIND_SWITCH_SET, 1);
    producer.enqueue(asComponentId(202), INPUT_KIND_BUTTON_SET, 1);
    producer.enqueue(asComponentId(203), INPUT_KIND_SWITCH_SET, 0);
    expect(producer.getPendingPokeCount()).toBe(3);

    // Drain only 1 slot (fence at readIdx + 1) -> flushPendingPokes drains 1, keeps 2
    const firstDrain = consumer.drainUpTo((consumer.getReadIdx() + 1) >>> 0);
    expect(firstDrain).toHaveLength(1);
    expect(producer.flushPendingPokes()).toBe(1);
    expect(producer.getPendingPokeCount()).toBe(2);

    // Drain all remaining 64 slots -> flushPendingPokes drains remaining 2
    expect(consumer.drainUpTo()).toHaveLength(64);
    expect(producer.flushPendingPokes()).toBe(2);
    expect(producer.getPendingPokeCount()).toBe(0);

    const finalOverflow = consumer.drainUpTo();
    expect(finalOverflow.map((e) => [e.componentId, e.kind, e.level])).toEqual([
      [asComponentId(202), INPUT_KIND_BUTTON_SET, 1],
      [asComponentId(203), INPUT_KIND_SWITCH_SET, 0],
    ]);
  });

  it('T5-17: bundle import accepts matching project.customIcs/bundle.customIcs, rejects conflicts, and remaps custom_a + custom_a_2 -> custom_a_3', () => {
    const icA: SubcircuitDefinition = {
      id: asSubcircuitId('ic-a'),
      typeId: 'custom_a',
      name: 'Alpha',
      inputs: [],
      outputs: [],
      schematic: { components: [], wires: [] },
      updatedAt: '2026-11-22T00:00:00.000Z',
    };
    const baseProject: ProjectDocument = {
      ...createEmptyProject('p-bundle', 'BundleCheck', '2026-11-22T00:00:00.000Z'),
      schematic: {
        components: [
          {
            id: asComponentId(1),
            typeId: 'custom_a',
            x: asGridX(2),
            y: asGridY(2),
            rotation: 0,
            label: 'U1',
            params: {},
          },
        ],
        wires: [],
      },
      customIcs: [icA],
    };

    const exported = JSON.parse(
      exportProjectBundle(baseProject, (id) => (id === 'custom_a' ? icA : undefined)),
    ) as {
      format: string;
      schemaVersion: number;
      exportedAt: string;
      project: ProjectDocument;
      customIcs: SubcircuitDefinition[];
    };

    // Matching embedded customIcs succeeds cleanly
    const matchingBundle = JSON.stringify({
      ...exported,
      project: { ...exported.project, customIcs: [icA] },
    });
    const importedMatch = importProjectBundle(matchingBundle, {
      existingCustomIcTypeIds: new Set(['custom_a', 'custom_a_2']),
      existingSubcircuitIds: new Set([asSubcircuitId('ic-a')]),
    });
    expect(importedMatch.customIcs[0]?.typeId).toBe('custom_a_3');
    expect(importedMatch.schematic.components[0]?.typeId).toBe('custom_a_3');

    // Conflicting embedded customIcs rejects with INVALID_BUNDLE_SCHEMA
    const conflictingBundle = JSON.stringify({
      ...exported,
      project: {
        ...exported.project,
        customIcs: [{ ...icA, name: 'DifferentAlpha' }],
      },
    });
    expect(() => importProjectBundle(conflictingBundle)).toThrow(
      /Conflicting custom IC definition/,
    );
  });

  it('T5-18: workspaceLogic shortcuts handle Ctrl+Y redo, Ctrl+= / Ctrl+- zoom, ignore Alt+R, and ignore Space on BUTTON', async () => {
    const h = await makeHarness();
    const g = h.workspace.placeComponent('gate_not', { x: 2, y: 2 });
    expect(g).not.toBeNull();
    if (!g) return;

    h.workspace.undo();
    expect(h.workspace.activeProject.schematic.components).toHaveLength(0);

    const redoRes = h.dispatchKeydown({ key: 'y', ctrlKey: true, targetTagName: 'BODY' });
    expect(redoRes.handled).toBe(true);
    expect(h.workspace.activeProject.schematic.components).toHaveLength(1);

    const zoomBefore = h.workspace.preferences.zoomPercent;
    expect(h.dispatchKeydown({ key: '=', ctrlKey: true, targetTagName: 'BODY' }).handled).toBe(
      true,
    );
    expect(h.workspace.preferences.zoomPercent).toBe(zoomBefore + 25);

    expect(h.dispatchKeydown({ key: '-', ctrlKey: true, targetTagName: 'BODY' }).handled).toBe(
      true,
    );
    expect(h.workspace.preferences.zoomPercent).toBe(zoomBefore);

    // Alt+R does not rotate
    h.workspace.selectComponent(g.id);
    expect(h.dispatchKeydown({ key: 'r', altKey: true, targetTagName: 'BODY' }).handled).toBe(
      false,
    );
    expect(h.workspace.selectedComponents[0]?.rotation).toBe(0);

    // Space on BUTTON passes through so native button activation works without panning
    expect(h.dispatchKeydown({ key: ' ', code: 'Space', targetTagName: 'BUTTON' }).handled).toBe(
      false,
    );
    expect(h.workspace.isSpacePanning).toBe(false);
  });

  it('T5-19: pendingSwitchTargets preserves optimistic switch state during in-flight LoadNetlist arena growth cutover', async () => {
    const h = await makeHarness({ initialMaxNodes: 64, manualStepping: true });
    const sw = h.workspace.placeComponent(
      'io_switch',
      { x: 0, y: 0 },
      { params: { defaultState: 0 } },
    );
    expect(sw).not.toBeNull();
    if (!sw) return;

    // Fill remaining 63 nodes (21 * 3-node gate_and = 63, total 64 == initialMaxNodes)
    for (let i = 0; i < 21; i++) {
      const col = (i % 6) * 8 + 8;
      const row = Math.floor(i / 6) * 6;
      expect(h.workspace.placeComponent('gate_and', { x: col, y: row })).not.toBeNull();
    }
    await h.workspace.waitForWorkerSync();
    h.tickFrame(0);
    expect(h.simClient.getInputRingProgress()?.producerArenaGeneration).toBe(1);
    expect(h.simClient.getInputRingProgress()?.readerArenaGeneration).toBe(1);

    // 22nd gate_and pushes nodeCount to 67 (> 64), triggering LoadNetlist with nextArena (gen 2)
    expect(h.workspace.placeComponent('gate_and', { x: 8, y: 30 })).not.toBeNull();
    // Advance one microtask so workerQueue invokes simClient.loadNetlist() and switches producer to gen 2
    // while CommandAck has not yet resolved and reader remains on gen 1.
    await Promise.resolve();

    const duringCutover = h.simClient.getInputRingProgress();
    expect(duringCutover).not.toBeNull();
    expect(duringCutover?.producerArenaGeneration).toBe(2);
    expect(duringCutover?.readerArenaGeneration).toBe(1);

    // Toggle switch while arena growth is in flight: optimistic level 1 must survive pollTelemetryNow()
    h.workspace.toggleSwitch(sw.id);
    expect(h.workspace.getComponentPinStates(sw.id).out).toBe(1);

    // Complete LoadNetlist and drain/publish on the new arena
    await h.workspace.waitForWorkerSync();
    h.workerTransport.stepScheduledSlice(16);
    h.tickFrame(16);

    expect(h.simClient.getInputRingProgress()?.readerArenaGeneration).toBe(2);
    expect(h.workspace.getComponentPinStates(sw.id).out).toBe(1);

    const activeSab = h.getActiveSab();
    expect(activeSab).not.toBeNull();
    const swNode = h.workspace.getComponentPinNodes(sw.id)?.out;
    expect(swNode).toBeDefined();
    if (activeSab !== null && swNode !== undefined) {
      expect(new ArenaReader(activeSab).readNodeState(swNode)).toBe(1);
    }
  });

  it('T5-20: pollTelemetryNow flushes ArenaProducer.pendingPokes on rAF ticks after ring saturation', async () => {
    const h = await makeHarness({
      initialMaxNodes: 64,
      ringCapacity: 64,
      manualStepping: true,
    });
    const btn = h.workspace.placeComponent('io_button', { x: 2, y: 2 });
    const sw = h.workspace.placeComponent(
      'io_switch',
      { x: 2, y: 8 },
      { params: { defaultState: 0 } },
    );
    expect(btn && sw).toBeTruthy();
    if (!btn || !sw) return;

    await h.workspace.waitForWorkerSync();
    h.tickFrame(0);

    // 1. Press button (slot 0), fill remaining 63 ring slots, then release button (overflows to pendingPokes)
    h.workspace.pressButton(btn.id);
    for (let i = 0; i < 63; i++) {
      h.simClient.pokeInput(asComponentId(9999), 'switch', 0);
    }
    h.workspace.releaseButton(btn.id);
    expect(h.simClient.getInputRingProgress()?.pendingPokeCount).toBe(1);

    // Worker drains the 64 saturated slots; button is now 1 in SAB while releaseButton remains stranded in pendingPokes
    h.workerTransport.stepScheduledSlice(16);
    expect(h.simClient.getInputRingProgress()?.pendingPokeCount).toBe(1);
    const sabDuringBtn = h.getActiveSab();
    const btnNode = h.workspace.getComponentPinNodes(btn.id)?.out;
    expect(sabDuringBtn).not.toBeNull();
    expect(btnNode).toBeDefined();
    if (sabDuringBtn !== null && btnNode !== undefined) {
      expect(new ArenaReader(sabDuringBtn).readNodeState(btnNode)).toBe(1);
    }

    // Next rAF frame flushes overflowed releaseButton poke into the freed ring
    h.tickFrame(32);
    expect(h.simClient.getInputRingProgress()?.pendingPokeCount).toBe(0);
    expect(h.workspace.getComponentPinStates(btn.id).out).toBe(1);

    // Worker drains the flushed releaseButton poke and publishes 0
    h.workerTransport.stepScheduledSlice(48);
    h.tickFrame(64);
    expect(h.workspace.getComponentPinStates(btn.id).out).toBe(0);
    if (sabDuringBtn !== null && btnNode !== undefined) {
      expect(new ArenaReader(sabDuringBtn).readNodeState(btnNode)).toBe(0);
    }

    // 2. Overflowed toggleSwitch also flushes on rAF tick without losing optimistic target or stalling
    for (let i = 0; i < 64; i++) {
      h.simClient.pokeInput(asComponentId(9999), 'switch', 0);
    }
    h.workspace.toggleSwitch(sw.id);
    expect(h.simClient.getInputRingProgress()?.pendingPokeCount).toBe(1);
    expect(h.workspace.getComponentPinStates(sw.id).out).toBe(1);

    h.workerTransport.stepScheduledSlice(80);
    h.tickFrame(96);
    expect(h.simClient.getInputRingProgress()?.pendingPokeCount).toBe(0);
    expect(h.workspace.getComponentPinStates(sw.id).out).toBe(1);

    h.workerTransport.stepScheduledSlice(112);
    h.tickFrame(128);
    expect(h.workspace.getComponentPinStates(sw.id).out).toBe(1);
    const activeSab = h.getActiveSab();
    const swNode = h.workspace.getComponentPinNodes(sw.id)?.out;
    expect(activeSab).not.toBeNull();
    expect(swNode).toBeDefined();
    if (activeSab !== null && swNode !== undefined) {
      expect(new ArenaReader(activeSab).readNodeState(swNode)).toBe(1);
    }
  });

  it('T5-21: resetSessionForLoadedProject clears stale lastValid* and Worker state when loaded project fails compilation', async () => {
    const h = await makeHarness({ defaultBackend: 'indexeddb' });

    // Build and save a valid Project A (switch defaultState=1 -> LED)
    const swA = h.workspace.placeComponent(
      'io_switch',
      { x: 2, y: 2 },
      { params: { defaultState: 1 } },
    );
    const ledA = h.workspace.placeComponent('io_led', { x: 8, y: 2 });
    expect(swA && ledA).toBeTruthy();
    if (!swA || !ledA) return;
    const swOut = getComponentPinWorldPositions(swA).find((p) => p.name === 'out');
    const ledIn = getComponentPinWorldPositions(ledA).find((p) => p.name === 'in');
    expect(swOut && ledIn).toBeTruthy();
    if (!swOut || !ledIn) return;
    h.workspace.addWires([mkWire('w-a', swOut.x, swOut.y, ledIn.x, ledIn.y)]);
    await h.workspace.waitForWorkerSync();
    h.tickFrame(16);

    expect(h.workspace.lastValidPrimitiveCount).toBe(2);
    expect(h.workspace.lastValidNetlist).not.toBeNull();
    expect(h.workspace.getComponentPinStates(swA.id).out).toBe(1);
    expect(h.workspace.telemetry.activeNodeCount).toBeGreaterThan(0);
    expect(await h.workspace.saveActiveProject('indexeddb')).toBe(true);

    // Save Project B with MULTI_DRIVER_CONTENTION (two switches shorted together, defaultState=0)
    const badSw1: PlacedComponent = {
      id: asComponentId(1),
      typeId: 'io_switch',
      x: asGridX(2),
      y: asGridY(2),
      rotation: 0,
      label: 'S1',
      params: { defaultState: 0 },
    };
    const badSw2: PlacedComponent = {
      id: asComponentId(2),
      typeId: 'io_switch',
      x: asGridX(2),
      y: asGridY(6),
      rotation: 0,
      label: 'S2',
      params: { defaultState: 0 },
    };
    const bad1Out = getComponentPinWorldPositions(badSw1)[0];
    const bad2Out = getComponentPinWorldPositions(badSw2)[0];
    expect(bad1Out && bad2Out).toBeTruthy();
    if (!bad1Out || !bad2Out) return;

    const shortedProject: ProjectDocument = {
      ...createEmptyProject('proj-shorted', 'ShortedProject', '2026-11-22T00:00:00.000Z'),
      schematic: {
        components: [badSw1, badSw2],
        wires: [mkWire('w-short', bad1Out.x, bad1Out.y, bad2Out.x, bad2Out.y)],
      },
    };
    await h.storageService.saveProject(shortedProject, 'indexeddb');

    // Open Project B -> must clear Project A's lastValid* and Worker state cleanly
    await h.workspace.requestOpenProject('proj-shorted', 'indexeddb');
    await h.workspace.waitForWorkerSync();
    h.tickFrame(32);

    expect(h.workspace.activeProject.id).toBe('proj-shorted');
    expect(h.workspace.hasCompileErrors).toBe(true);
    expect(h.workspace.compileDiagnostics.some((d) => d.code === 'MULTI_DRIVER_CONTENTION')).toBe(
      true,
    );
    expect(h.workspace.lastValidNetlist).toBeNull();
    expect(h.workspace.lastValidPrimitiveCount).toBe(0);
    expect(h.workspace.lastValidPorts).toEqual([]);
    expect(h.workspace.lastValidComponentNodes.size).toBe(0);
    expect(h.workspace.getComponentPinNodes(asComponentId(1))).toBeUndefined();
    expect(h.workspace.getComponentPinStates(asComponentId(1))).toEqual({});
    expect(h.workspace.telemetry.activeNodeCount).toBe(0);
    expect(h.workspace.telemetry.appliedNetlistGen).toBe(h.workspace.netlistGeneration);
  });
});
