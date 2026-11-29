import { Container, Graphics } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CommandHistory,
  ComponentIdAllocator,
  type CustomComponentTypeId,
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
  buildManhattanPath,
  collectInternalWireIds,
  compileSchematic,
  computeJunctionPoints,
  computeRubberBandPlan,
  createCustomIcRegistry,
  createDuplicateComponentsCommand,
  createEmptyProject,
  createMoveWithRubberBandCommand,
  createPlaceComponentCommand,
  getComponentPinWorldPositions,
  normalizeWireSegments,
  planWireSplitCommit,
  pointsToWireSegments,
} from '../core';
import {
  type PixiApplicationLike,
  PixiSchematicRenderer,
  RENDERER_ALPHAS,
  RENDERER_COLORS,
  RENDERER_LED_COLORS,
  type SchematicRendererCallbacks,
  type SchematicRendererState,
  SchematicScene,
  UNIT_PX,
  computeGridLod,
  createCanvasInteractionController,
  createRendererAssets,
  destroyRendererAssets,
  getComponentWorldBounds,
  getInnerActuatorBounds,
  hitTestCanvasPoint,
} from '../renderer';
import {
  IndexedDbProjectStore,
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
import pixiCanvasSourceRaw from '../ui/components/PixiCanvas.svelte?raw';
import propertyInspectorSourceRaw from '../ui/components/PropertyInspector.svelte?raw';
import schematicViewportSourceRaw from '../ui/components/SchematicViewport.svelte?raw';
import topBarSourceRaw from '../ui/components/TopBar.svelte?raw';
import memoryDetailModalSourceRaw from '../ui/modals/MemoryDetailModal.svelte?raw';
import packageIcModalSourceRaw from '../ui/modals/PackageIcModal.svelte?raw';
import projectManagerModalSourceRaw from '../ui/modals/ProjectManagerModal.svelte?raw';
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
    const h = await makeHarness();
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

    expect(await h.workspace.saveActiveProject()).toBe(true);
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
      memoryDetailModalSourceRaw,
    ]) {
      expect(modalSrc).toContain('setupModalFocus');
      expect(modalSrc).toContain('trapModalTabKey');
      expect(modalSrc).toContain('tabindex="-1"');
    }
    expect(packageIcModalSourceRaw).toContain("event.key === 'Enter' && validation.ok");
    expect(packageIcModalSourceRaw).toContain('workspace.confirmPackageIc()');
  });

  it('T5-06: resolvePendingUnsavedAction("save") clears pendingUnsavedAction on IndexedDB error so Escape dismisses cleanly', async () => {
    const h = await makeHarness();
    h.workspace.placeComponent('io_switch', { x: 2, y: 2 });
    const oversized = buildOversizedProject(new ComponentIdAllocator(), 6000);
    for (const comp of oversized.schematic.components) {
      h.workspace.placeComponent(comp.typeId, { x: comp.x, y: comp.y }, { label: comp.label });
    }
    expect(h.workspace.isDirty).toBe(true);

    await h.workspace.openProjectManagerModal();
    await h.workspace.requestNewBlankProject();
    expect(h.workspace.pendingUnsavedAction).toEqual({ type: 'new-blank' });

    h.idbFactory.setAbortNextTransaction(new DOMException('Write aborted', 'AbortError'));
    await h.workspace.resolvePendingUnsavedAction('save');
    expect(h.workspace.activeModal).toBe('project-manager');
    expect(h.workspace.modalError).toBeTruthy();
    expect(h.workspace.pendingUnsavedAction).toBeNull();

    // First Escape closes Modal 03A directly instead of silently clearing stale pendingUnsavedAction
    const esc = h.dispatchKeydown({ key: 'Escape', targetTagName: 'BODY' });
    expect(esc.handled).toBe(true);
    expect(h.workspace.activeModal).toBe('none');
  });

  it('T5-07: SimulationClient.reset() and project switching pause a Running simulation in worker-sab and degraded-mock', async () => {
    const h = await makeHarness();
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

  it('T5-09: loadProject("") returns null consistently in IndexedDbProjectStore and ProjectStorageService; delete missing ID is safe', async () => {
    const storage = new MemoryStorage();
    const idb = new MemoryIDBFactory();
    const idbStore = new IndexedDbProjectStore({ idbFactory: idb });
    const svc = createProjectStorageService({ localStorage: storage, idbFactory: idb });

    expect(await idbStore.get('')).toBeNull();
    expect(await idbStore.get('   ')).toBeNull();
    await idbStore.delete('');
    await idbStore.delete('nonexistent-id');
    expect(storage.length).toBe(0);

    expect(await svc.loadProject('')).toBeNull();
    expect(await svc.loadProject('   ')).toBeNull();
    await svc.deleteProject('nonexistent-id');
    expect(storage.length).toBe(0);
    svc.close();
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
    const h = await makeHarness();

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
    expect(await h.workspace.saveActiveProject()).toBe(true);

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
    await h.storageService.saveProject(shortedProject);

    // Open Project B -> must clear Project A's lastValid* and Worker state cleanly
    await h.workspace.requestOpenProject('proj-shorted');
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

describe('Tier 5 Phase 3: Rendering, Routing, Rubber-Banding & Viewport Adversarial Suite', () => {
  it('T5-P3-01: interaction.ts multi-button chord (BUTTON_MIDDLE during BUTTON_LEFT) cleans up button, drag, and marquee on shared pointerId', () => {
    const btn: PlacedComponent = {
      id: asComponentId(1),
      typeId: 'io_button',
      x: asGridX(1),
      y: asGridY(1),
      rotation: 0,
      label: 'B1',
      params: {},
    };
    const gate: PlacedComponent = {
      id: asComponentId(2),
      typeId: 'gate_not',
      x: asGridX(8),
      y: asGridY(1),
      rotation: 0,
      label: 'N1',
      params: {},
    };
    const baseCtx = {
      schematic: { components: [btn, gate], wires: [] },
      toolMode: 'select' as const,
      armedComponentTypeId: null,
      ghostRotation: 0 as const,
      selectedComponentIds: [],
      selectedWireIds: [],
      snapToGrid: true,
      readOnly: false,
      camera: { panX: 0, panY: 0, zoom: 1.0 },
      viewport: { width: 800, height: 600 },
    };

    // 1. Left-hold io_button + middle-pan on same pointerId=1, releasing LEFT first
    const ctrlBtn = createCanvasInteractionController(baseCtx);
    expect(
      ctrlBtn.handlePointerDown({ pointerId: 1, button: 0, screenX: 46, screenY: 48 }),
    ).toEqual([{ type: 'press-button', componentId: btn.id }]);
    ctrlBtn.handlePointerDown({ pointerId: 1, button: 1, screenX: 46, screenY: 48 });
    const leftUpEff = ctrlBtn.handlePointerUp({
      pointerId: 1,
      button: 0,
      screenX: 46,
      screenY: 48,
    });
    const midUpEff = ctrlBtn.handlePointerUp({ pointerId: 1, button: 1, screenX: 60, screenY: 60 });
    expect([...leftUpEff, ...midUpEff]).toContainEqual({
      type: 'release-button',
      componentId: btn.id,
    });
    expect(ctrlBtn.getSnapshot().mode).toBe('idle');

    // 2. Left-drag component + middle-pan on same pointerId=1, releasing LEFT first
    const ctrlDrag = createCanvasInteractionController(baseCtx);
    ctrlDrag.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 8 * UNIT_PX + 24,
      screenY: UNIT_PX + 24,
    });
    ctrlDrag.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: 8 * UNIT_PX + 48,
      screenY: UNIT_PX + 24,
    });
    ctrlDrag.handlePointerDown({
      pointerId: 1,
      button: 1,
      screenX: 8 * UNIT_PX + 48,
      screenY: UNIT_PX + 24,
    });
    ctrlDrag.handlePointerUp({
      pointerId: 1,
      button: 0,
      screenX: 8 * UNIT_PX + 48,
      screenY: UNIT_PX + 24,
    });
    ctrlDrag.handlePointerUp({
      pointerId: 1,
      button: 1,
      screenX: 8 * UNIT_PX + 60,
      screenY: UNIT_PX + 36,
    });
    expect(ctrlDrag.getSnapshot().mode).toBe('idle');
    expect(ctrlDrag.getSnapshot().dragPreview).toBeNull();

    // 3. Left-marquee + middle-pan on same pointerId=1, releasing LEFT first
    const ctrlMarquee = createCanvasInteractionController(baseCtx);
    ctrlMarquee.handlePointerDown({ pointerId: 1, button: 0, screenX: 400, screenY: 400 });
    ctrlMarquee.handlePointerMove({ pointerId: 1, button: 0, screenX: 460, screenY: 460 });
    ctrlMarquee.handlePointerDown({ pointerId: 1, button: 1, screenX: 460, screenY: 460 });
    ctrlMarquee.handlePointerUp({ pointerId: 1, button: 0, screenX: 460, screenY: 460 });
    ctrlMarquee.handlePointerUp({ pointerId: 1, button: 1, screenX: 470, screenY: 470 });
    expect(ctrlMarquee.getSnapshot().mode).toBe('idle');
    expect(ctrlMarquee.getSnapshot().marqueeRect).toBeNull();
  });

  it('T5-P3-02: SchematicScene contention overlay highlights all shorted driver pins even with stale lastValidComponentNodes, 3-driver shorts, and zero-wire shorts', async () => {
    const h = await makeHarness({ manualStepping: true });
    const sw1 = h.workspace.placeComponent('io_switch', { x: 0, y: 0 });
    const sw2 = h.workspace.placeComponent('io_switch', { x: 8, y: 0 });
    expect(sw1 && sw2).toBeTruthy();
    if (!sw1 || !sw2) return;
    await h.workspace.waitForWorkerSync();

    // Short sw1.out (2,1) to sw2.out (10,1): lastValidComponentNodes stays stale (sw1->0, sw2->1)
    h.workspace.commitWireRoute([
      { x: asGridX(2), y: asGridY(1) },
      { x: asGridX(10), y: asGridY(1) },
    ]);
    expect(h.workspace.hasCompileErrors).toBe(true);

    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);
    try {
      scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 1200, height: 800 });
      scene.syncState({
        components: h.workspace.activeProject.schematic.components,
        wires: h.workspace.activeProject.schematic.wires,
        customIcs: h.workspace.customIcRegistry,
        selectedComponentIds: [],
        selectedWireIds: [],
        compileDiagnostics: h.workspace.compileDiagnostics,
        componentNodes: h.workspace.lastValidComponentNodes,
        wireNodes: h.workspace.lastValidWireNodes,
        junctionPoints: h.workspace.lastValidJunctionPoints,
        gridVisible: true,
      });

      const contentionContainer = scene.overlayLayer.children[0] as Container;
      const dotsGfx = contentionContainer.children[1] as Graphics;
      // sw2.out is at x = 10 * 24 = 240; its contention driver pin ring must be drawn
      expect(dotsGfx.getBounds().maxX).toBeGreaterThan(230);
    } finally {
      scene.destroy();
      destroyRendererAssets(assets);
    }

    // Zero-wire pin-to-pin contention omits conflictedWireIds; 3-driver contention reports both pairs
    const zeroWireFail = compileSchematic(
      {
        components: [
          {
            id: asComponentId(1),
            typeId: 'io_switch',
            x: asGridX(0),
            y: asGridY(0),
            rotation: 0,
            label: 'S1',
            params: { defaultState: 0 },
          },
          {
            id: asComponentId(2),
            typeId: 'io_switch',
            x: asGridX(0),
            y: asGridY(0),
            rotation: 0,
            label: 'S2',
            params: { defaultState: 1 },
          },
        ],
        wires: [],
      },
      { netlistGeneration: 1 },
    );
    expect(zeroWireFail.ok).toBe(false);
    if (!zeroWireFail.ok) {
      const d = zeroWireFail.diagnostics[0];
      expect(d?.code).toBe('MULTI_DRIVER_CONTENTION');
      expect(Object.hasOwn(d ?? {}, 'conflictedWireIds')).toBe(false);
    }

    const threeDrvFail = compileSchematic(
      {
        components: [
          {
            id: asComponentId(1),
            typeId: 'io_switch',
            x: asGridX(0),
            y: asGridY(0),
            rotation: 0,
            label: 'S1',
            params: { defaultState: 0 },
          },
          {
            id: asComponentId(2),
            typeId: 'io_switch',
            x: asGridX(4),
            y: asGridY(0),
            rotation: 0,
            label: 'S2',
            params: { defaultState: 0 },
          },
          {
            id: asComponentId(3),
            typeId: 'io_switch',
            x: asGridX(8),
            y: asGridY(0),
            rotation: 0,
            label: 'S3',
            params: { defaultState: 1 },
          },
        ],
        wires: [mkWire('w1', 2, 1, 6, 1), mkWire('w2', 6, 1, 10, 1)],
      },
      { netlistGeneration: 2 },
    );
    expect(threeDrvFail.ok).toBe(false);
    if (!threeDrvFail.ok) {
      const conts = threeDrvFail.diagnostics.filter((d) => d.code === 'MULTI_DRIVER_CONTENTION');
      expect(conts).toHaveLength(2);
      expect(conts[0]?.conflictedWireIds).toEqual([asWireId('w1'), asWireId('w2')]);
    }
  });

  it('T5-P3-03: PixiSchematicRenderer clears overlay on window.pointerup (effects=[]), suppresses post-destroy fitToView callbacks, guards NaN resize, and shares concurrent init', async () => {
    const winListeners = new Map<string, Set<(ev: unknown) => void>>();
    const canvasListeners = new Map<string, Set<(ev: unknown) => void>>();
    vi.stubGlobal('window', {
      addEventListener: (t: string, cb: (ev: unknown) => void) => {
        let set = winListeners.get(t);
        if (!set) {
          set = new Set();
          winListeners.set(t, set);
        }
        set.add(cb);
      },
      removeEventListener: (t: string, cb: (ev: unknown) => void) => {
        winListeners.get(t)?.delete(cb);
      },
    });

    try {
      const stage = new Container();
      const resizeSpy = vi.fn();
      let resolveInit!: () => void;
      let initCalls = 0;
      const app: PixiApplicationLike = {
        stage,
        canvas: {
          style: {} as CSSStyleDeclaration,
          addEventListener: (t: string, cb: (ev: unknown) => void) => {
            let set = canvasListeners.get(t);
            if (!set) {
              set = new Set();
              canvasListeners.set(t, set);
            }
            set.add(cb);
          },
          removeEventListener: (t: string, cb: (ev: unknown) => void) => {
            canvasListeners.get(t)?.delete(cb);
          },
          getBoundingClientRect: () => ({
            left: 0,
            top: 0,
            width: 800,
            height: 600,
            right: 800,
            bottom: 600,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          }),
        } as unknown as HTMLCanvasElement,
        renderer: { resize: resizeSpy },
        init: () => {
          initCalls += 1;
          return new Promise<void>((resolve) => {
            resolveInit = resolve;
          });
        },
        render: vi.fn(),
        destroy: vi.fn(),
      };

      const onZoomPercentChange = vi.fn();
      const callbacks: SchematicRendererCallbacks = {
        onZoomPercentChange,
        onCursorGridPos: vi.fn(),
        onSelect: vi.fn(),
        onClearSelection: vi.fn(),
        onPlaceArmedComponent: vi.fn(),
        onCancelArmedPlacement: vi.fn(),
        onMoveComponentsRubberBand: vi.fn(),
        onCommitWireRoute: vi.fn(),
        onPressButton: vi.fn(),
        onReleaseButton: vi.fn(),
        onReleaseAllButtons: vi.fn(),
        onToggleSwitch: vi.fn(),
      };

      const renderer = new PixiSchematicRenderer(callbacks, { createApplication: () => app });
      const host = {
        clientWidth: 800,
        clientHeight: 600,
        appendChild: vi.fn(),
      } as unknown as HTMLElement;

      const p1 = renderer.init(host);
      const p2 = renderer.init(host);
      let p2DoneBeforeResolve = false;
      void p2.then(() => {
        p2DoneBeforeResolve = true;
      });
      await Promise.resolve();
      expect(initCalls).toBe(1);
      expect(p2DoneBeforeResolve).toBe(false);
      resolveInit();
      await Promise.all([p1, p2]);

      const state: SchematicRendererState = {
        components: [
          {
            id: asComponentId(1),
            typeId: 'io_led',
            x: asGridX(2),
            y: asGridY(2),
            rotation: 0,
            label: 'L1',
            params: { color: 'red' },
          },
        ],
        wires: [],
        customIcs: createCustomIcRegistry(),
        selectedComponentIds: [],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes: new Map(),
        wireNodes: new Map(),
        junctionPoints: [],
        nodeStates: new Uint8Array(4),
        activeNodeCount: 0,
        heldButtons: new Set(),
        getPendingSwitchLevel: () => undefined,
        toolMode: 'select',
        armedTypeId: null,
        ghostRotation: 0,
        gridVisible: true,
        snapToGrid: true,
        zoomPercent: 100,
      };
      renderer.syncState(state);

      // NaN resize must be ignored cleanly
      renderer.resize(Number.NaN, 400);
      expect(renderer.getViewport()).toEqual({ width: 800, height: 600 });
      expect(resizeSpy).not.toHaveBeenCalled();

      // Window pointerup with effects=[] must clear marquee overlay
      for (const cb of canvasListeners.get('pointerdown') ?? []) {
        cb({ pointerId: 1, button: 0, clientX: 200, clientY: 200, detail: 1 });
      }
      for (const cb of canvasListeners.get('pointermove') ?? []) {
        cb({ pointerId: 1, button: 0, clientX: 350, clientY: 350, detail: 1 });
      }
      const overlayLayer = stage.children[1]?.children[5] as Container;
      const interactiveOverlayGfx = overlayLayer.children[3] as Graphics;
      expect(interactiveOverlayGfx.getBounds().width).toBeGreaterThan(50);

      for (const cb of winListeners.get('pointerup') ?? []) {
        cb({ pointerId: 1, button: 0, clientX: 900, clientY: 900, detail: 1 });
      }
      expect(interactiveOverlayGfx.getBounds().width).toBe(0);

      // Post-destroy fitToView() must not invoke onZoomPercentChange
      renderer.setZoomPercent(200);
      onZoomPercentChange.mockClear();
      renderer.destroy();
      renderer.fitToView();
      expect(onZoomPercentChange).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('T5-P3-04: core rubberband + commands handle duplicate wires, collinear flip past T-junction, crossover isolation, dense obstacle detour, and exact Undo/Redo', () => {
    let seq = 0;
    const nextW = (): ReturnType<typeof asWireId> => asWireId(`adv_${++seq}`);

    // 1. Dense obstacle corridor forces detour without shorting stationary obstacle wires
    const obsComps: PlacedComponent[] = [
      {
        id: asComponentId(1),
        typeId: 'io_switch',
        x: asGridX(0),
        y: asGridY(0),
        rotation: 0,
        label: '',
        params: {},
      },
      {
        id: asComponentId(2),
        typeId: 'io_led',
        x: asGridX(6),
        y: asGridY(0),
        rotation: 0,
        label: '',
        params: {},
      },
    ];
    const obsWires: WireSegment[] = [mkWire('w_target', 2, 1, 6, 1)];
    for (let x = 2; x <= 6; x++) {
      obsComps.push({
        id: asComponentId(10 + x),
        typeId: 'io_switch',
        x: asGridX(x - 2),
        y: asGridY(1),
        rotation: 0,
        label: '',
        params: {},
      });
      obsComps.push({
        id: asComponentId(20 + x),
        typeId: 'io_led',
        x: asGridX(x),
        y: asGridY(3),
        rotation: 0,
        label: '',
        params: {},
      });
      obsWires.push(mkWire(`obs_${x}`, x, 2, x, 4));
    }
    const detourPlan = computeRubberBandPlan(
      { components: obsComps, wires: obsWires },
      [asComponentId(1)],
      0,
      4,
      undefined,
      nextW,
    );
    const detourCompiled = compileSchematic(
      { components: detourPlan.nextComponents, wires: detourPlan.nextWires },
      { netlistGeneration: 1 },
    );
    expect(detourCompiled.ok).toBe(true);
    if (detourCompiled.ok) {
      const swNode = detourCompiled.componentNodes.get(asComponentId(1))?.out;
      const ledNode = detourCompiled.componentNodes.get(asComponentId(2))?.in;
      expect(swNode).toBeDefined();
      expect(swNode).toBe(ledNode);
      expect(detourCompiled.componentNodes.get(asComponentId(12))?.out).not.toBe(swNode);
    }

    // 2. Duplicate overlapping wire + collinear flip past T-junction + Undo/Redo exact WireId restoration
    const hist = new CommandHistory(20);
    let proj = createEmptyProject('p-rb', 'RBEdge', '2026-11-23T00:00:00Z');
    proj = {
      ...proj,
      schematic: {
        components: [
          {
            id: asComponentId(1),
            typeId: 'io_switch',
            x: asGridX(0),
            y: asGridY(0),
            rotation: 0,
            label: 'S',
            params: { defaultState: 0 },
          },
          {
            id: asComponentId(2),
            typeId: 'io_led',
            x: asGridX(10),
            y: asGridY(0),
            rotation: 0,
            label: 'L1',
            params: {},
          },
          {
            id: asComponentId(3),
            typeId: 'io_led',
            x: asGridX(6),
            y: asGridY(5),
            rotation: 0,
            label: 'L2',
            params: {},
          },
        ],
        wires: [mkWire('w1', 2, 1, 6, 1), mkWire('w2', 6, 1, 10, 1), mkWire('w3', 6, 1, 6, 6)],
      },
    };
    const origSnapshot = structuredClone(proj.schematic);
    proj = hist.execute(
      createMoveWithRubberBandCommand(proj.schematic, [asComponentId(1)], 6, 0, undefined, nextW),
      proj,
    );
    const flippedCompiled = compileSchematic(proj.schematic, { netlistGeneration: 2 });
    expect(flippedCompiled.ok).toBe(true);
    if (flippedCompiled.ok) {
      const sNode = flippedCompiled.componentNodes.get(asComponentId(1))?.out;
      expect(sNode).toBe(flippedCompiled.componentNodes.get(asComponentId(2))?.in);
      expect(sNode).toBe(flippedCompiled.componentNodes.get(asComponentId(3))?.in);
    }
    proj = hist.undo(proj) ?? proj;
    expect(proj.schematic).toEqual(origSnapshot);
    proj = hist.redo(proj) ?? proj;
    expect(proj.schematic.components[0]?.x).toBe(6);
  });

  it('T5-P3-05: core routing + collectInternalWireIds handle 180-deg backtrack, pinPoints split, idempotency, abutted pins, and crossover isolation', () => {
    let seq = 0;
    const nextW = (): ReturnType<typeof asWireId> => asWireId(`rt_${++seq}`);

    // 180-deg backtrack preserves reach then merges cleanly; zero-length degenerates to []
    const backtrack = buildManhattanPath(
      { x: asGridX(2), y: asGridY(2) },
      { x: asGridX(4), y: asGridY(2) },
      [{ x: asGridX(8), y: asGridY(2) }],
    );
    expect(backtrack).toEqual([
      { x: asGridX(2), y: asGridY(2) },
      { x: asGridX(8), y: asGridY(2) },
      { x: asGridX(4), y: asGridY(2) },
    ]);
    const segs = pointsToWireSegments(backtrack, nextW);
    expect(segs).toHaveLength(1);
    expect(pointsToWireSegments([{ x: asGridX(1), y: asGridY(1) }], nextW)).toEqual([]);

    // Split with pinPoints + crossover preservation + strict idempotency (zero allocations)
    const splitPlan = planWireSplitCommit(
      [mkWire('v_cross', 5, 0, 5, 10), mkWire('h_bus', 0, 4, 10, 4)],
      [mkWire('tap', 3, 4, 3, 8)],
      nextW,
      { pinPoints: [{ x: asGridX(7), y: asGridY(4) }] },
    );
    expect(splitPlan.changed).toBe(true);
    expect(splitPlan.nextWires.some((w) => w.id === 'v_cross')).toBe(true);
    expect(computeJunctionPoints(splitPlan.nextWires)).toEqual([{ x: asGridX(3), y: asGridY(4) }]);
    const idemp = normalizeWireSegments(
      splitPlan.nextWires,
      () => {
        throw new Error('Expected zero WireId allocations on normalized wires');
      },
      { pinPoints: [{ x: asGridX(7), y: asGridY(4) }] },
    );
    expect(idemp).toEqual(splitPlan.nextWires);

    // collectInternalWireIds excludes wire touching co-located unselected pin and isolates unbroken crossover
    const doc: SchematicDocument = {
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_switch',
          x: asGridX(0),
          y: asGridY(0),
          rotation: 0,
          label: '',
          params: {},
        }, // out (2,1) - selected
        {
          id: asComponentId(2),
          typeId: 'io_led',
          x: asGridX(2),
          y: asGridY(0),
          rotation: 0,
          label: '',
          params: {},
        }, // in (2,1) - UNSELECTED abutted!
        {
          id: asComponentId(3),
          typeId: 'io_switch',
          x: asGridX(3),
          y: asGridY(2),
          rotation: 90,
          label: '',
          params: {},
        }, // out (4,4) - selected
        {
          id: asComponentId(4),
          typeId: 'io_led',
          x: asGridX(3),
          y: asGridY(8),
          rotation: 90,
          label: '',
          params: {},
        }, // in (4,8) - selected
      ],
      wires: [
        mkWire('w_abut', 2, 1, 6, 1),
        mkWire('w_cross_sel', 4, 4, 4, 8),
        mkWire('w_cross_ext', 0, 6, 8, 6),
      ],
    };
    expect(
      collectInternalWireIds(doc, [asComponentId(1), asComponentId(3), asComponentId(4)]),
    ).toEqual([asWireId('w_cross_sel')]);

    // Pure-wire DuplicateComponentsCommand + Undo
    const alloc = new ComponentIdAllocator();
    const proj = {
      ...createEmptyProject('p-dup', 'Dup', '2026-11-23T00:00:00Z'),
      schematic: doc,
    };
    const dupCmd = createDuplicateComponentsCommand(proj.schematic, [], alloc, nextW, {
      offsetX: 2,
      offsetY: 2,
      wireIds: [asWireId('w_cross_ext')],
    });
    const afterDup = dupCmd.execute(proj);
    expect(afterDup.schematic.wires).toHaveLength(4);
    expect(dupCmd.undo(afterDup).schematic.wires).toEqual(doc.wires);
  });

  it('T5-P3-06: SchematicScene updateLiveSignals is strictly zero-allocation, OOB-safe, pan-back refreshed, and preserves shared assets on removal', () => {
    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);
    try {
      scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 400, height: 300 });
      scene.syncState({
        components: [
          {
            id: asComponentId(1),
            typeId: 'io_led',
            x: asGridX(25),
            y: asGridY(2),
            rotation: 0,
            label: 'FAR',
            params: { color: 'green' },
          },
        ],
        wires: [
          mkWire('w_far', 22, 3, 25, 3),
          mkWire('w_j1', 1, 1, 5, 1),
          mkWire('w_j2', 3, 1, 3, 4),
        ],
        customIcs: createCustomIcRegistry(),
        selectedComponentIds: [],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes: new Map([[asComponentId(1), { in: asNodeId(0) }]]),
        wireNodes: new Map([
          [asWireId('w_far'), asNodeId(0)],
          [asWireId('w_j1'), asNodeId(99)], // out-of-bounds NodeId
        ]),
        junctionPoints: [{ x: 3, y: 1, nodeId: asNodeId(99) }],
        gridVisible: true,
      });

      const spies = [
        vi.spyOn(Graphics.prototype, 'clear'),
        vi.spyOn(Graphics.prototype, 'moveTo'),
        vi.spyOn(Graphics.prototype, 'lineTo'),
        vi.spyOn(Graphics.prototype, 'rect'),
        vi.spyOn(Graphics.prototype, 'circle'),
        vi.spyOn(Graphics.prototype, 'stroke'),
        vi.spyOn(Graphics.prototype, 'fill'),
        vi.spyOn(Container.prototype, 'addChild'),
      ];
      try {
        const states = new Uint8Array([1]);
        scene.updateLiveSignals(states, 1, new Set(), () => undefined);
        for (const spy of spies) {
          expect(spy).not.toHaveBeenCalled();
        }
      } finally {
        vi.restoreAllMocks();
      }

      // Off-screen wire stayed culled Low; panning onto it refreshes immediately to High
      const farWireCore = (scene.wireLayer.children[0] as Container).children[1];
      expect(farWireCore?.tint).toBe(RENDERER_COLORS.signalLow);

      scene.setCamera({ panX: -450, panY: 0, zoom: 1.0 }, { width: 400, height: 300 });
      scene.updateLiveSignals(new Uint8Array([1]), 1, new Set(), () => undefined);
      expect(farWireCore?.tint).toBe(RENDERER_COLORS.signalHigh);

      // Removing wires/junctions must never destroy shared GraphicsContexts or textures
      scene.syncState({
        components: [],
        wires: [],
        customIcs: createCustomIcRegistry(),
        selectedComponentIds: [],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes: new Map(),
        wireNodes: new Map(),
        junctionPoints: [],
        gridVisible: true,
      });
      expect(assets.unitWireContext.destroyed).toBe(false);
      expect(assets.junctionDotContext.destroyed).toBe(false);
      expect(assets.ledHaloTexture.destroyed).toBe(false);
    } finally {
      scene.destroy();
      destroyRendererAssets(assets);
    }
  });

  it('T5-P3-07: LOD boundaries, 4-rotation Custom IC / port / LED / clock geometry, whitespace port warning pill, and low-zoom actuator hit priority', () => {
    expect(computeGridLod(0.34, true).showUnselectedPrimaryLabels).toBe(false);
    expect(computeGridLod(0.35, true).showUnselectedPrimaryLabels).toBe(true);
    expect(computeGridLod(0.44, true).showPinDots).toBe(false);
    expect(computeGridLod(0.45, true).showPinDots).toBe(true);
    expect(computeGridLod(0.5, true)).toMatchObject({
      showMinorDots: false,
      showMicroLabels: true,
    });
    expect(computeGridLod(0.75, true)).toMatchObject({
      showMinorDots: true,
      minorDotAlpha: RENDERER_ALPHAS.gridMinorFull,
    });

    const icTypeId = 'custom_rotcheck' as CustomComponentTypeId;
    const subDef: SubcircuitDefinition = {
      id: asSubcircuitId('ic-rot'),
      typeId: icTypeId,
      name: 'ROT',
      inputs: [
        { name: 'a', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 },
        { name: 'b', direction: 'input', x: asGridX(0), y: asGridY(2), bitWidth: 1 },
      ],
      outputs: [{ name: 'y', direction: 'output', x: asGridX(4), y: asGridY(0), bitWidth: 1 }],
      schematic: { components: [], wires: [] },
      updatedAt: '2026-11-23T00:00:00Z',
    };
    const registry = createCustomIcRegistry([subDef]);

    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);
    try {
      scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 1200, height: 900 });
      const comps: PlacedComponent[] = [];
      let cid = 1;
      for (const rot of [0, 90, 180, 270] as const) {
        comps.push({
          id: asComponentId(cid++),
          typeId: icTypeId,
          x: asGridX(rot / 10),
          y: asGridY(1),
          rotation: rot,
          label: `U${rot}`,
          params: {},
        });
        comps.push({
          id: asComponentId(cid++),
          typeId: 'port_input',
          x: asGridX(rot / 10),
          y: asGridY(7),
          rotation: rot,
          label: '   ',
          params: {},
        });
        comps.push({
          id: asComponentId(cid++),
          typeId: 'io_led',
          x: asGridX(rot / 10),
          y: asGridY(11),
          rotation: rot,
          label: `L${rot}`,
          params: { color: 'blue' },
        });
        comps.push({
          id: asComponentId(cid++),
          typeId: 'io_clock',
          x: asGridX(rot / 10),
          y: asGridY(15),
          rotation: rot,
          label: `C${rot}`,
          params: { halfPeriodTicks: 25 },
        });
      }
      const ledIds = comps.filter((c) => c.typeId === 'io_led').map((c) => c.id);
      scene.syncState({
        components: comps,
        wires: [],
        customIcs: registry,
        selectedComponentIds: [],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes: new Map(ledIds.map((id) => [id, { in: asNodeId(0) }])),
        wireNodes: new Map(),
        junctionPoints: [],
        gridVisible: true,
      });
      scene.updateLiveSignals(new Uint8Array([1]), 1, new Set(), () => undefined);
      expect(scene.getComponentCount()).toBe(16);

      // Verify rotated LED lens & halo lit at all 4 rotations
      for (let i = 0; i < comps.length; i++) {
        if (comps[i]?.typeId !== 'io_led') continue;
        const body = scene.componentLayer.children[i]?.children[0];
        expect(body?.children[1]?.tint).toBe(RENDERER_LED_COLORS.blue.lit);
        expect(body?.children[3]?.visible).toBe(true);
        expect(body?.children[3]?.alpha).toBe(RENDERER_ALPHAS.ledHaloLit);
      }
    } finally {
      scene.destroy();
      destroyRendererAssets(assets);
    }

    // Even at minimum zoom (0.25) where pin hit radius is 40px, inner-actuator beats pin at button center
    const btn90: PlacedComponent = {
      id: asComponentId(99),
      typeId: 'io_button',
      x: asGridX(2),
      y: asGridY(2),
      rotation: 90,
      label: '',
      params: {},
    };
    const bounds = getComponentWorldBounds(btn90);
    const zone = getInnerActuatorBounds(btn90);
    expect(zone?.kind).toBe('circle');
    if (zone?.kind === 'circle') {
      expect(zone.cx).toBeGreaterThan(bounds.minX);
      expect(zone.cx).toBeLessThan(bounds.maxX);
      const hit = hitTestCanvasPoint(zone.cx, zone.cy, { components: [btn90], wires: [] }, 0.25);
      expect(hit?.kind).toBe('inner-actuator');
      const deepHit = hitTestCanvasPoint(
        zone.cx,
        zone.cy,
        { components: [btn90], wires: [] },
        0.01,
      );
      expect(deepHit?.kind).toBe('inner-actuator');
    }
  });

  it('T5-P3-08: Mode A2 peek enforces total edit/shortcut isolation, releases held buttons on entry, and Escape clears search before popping peek', async () => {
    const h = await makeHarness({ manualStepping: true });
    const btn = h.workspace.placeComponent('io_button', { x: 0, y: 0 });
    const sw = h.workspace.placeComponent('io_switch', { x: 4, y: 0 });
    const pIn = h.workspace.placeComponent('port_input', { x: 0, y: 4 }, { label: 'a' });
    const pOut = h.workspace.placeComponent('port_output', { x: 6, y: 4 }, { label: 'y' });
    expect(btn && sw && pIn && pOut).toBeTruthy();
    if (!btn || !sw || !pIn || !pOut) return;

    const pInPos = getComponentPinWorldPositions(pIn)[0];
    const pOutPos = getComponentPinWorldPositions(pOut)[0];
    expect(pInPos && pOutPos).toBeTruthy();
    if (!pInPos || !pOutPos) return;
    h.workspace.commitWireRoute([
      { x: pInPos.x, y: pInPos.y },
      { x: pOutPos.x, y: pOutPos.y },
    ]);
    h.workspace.openPackageIcModal();
    h.workspace.setPackageIcName('AdversarialBuf');
    expect(h.workspace.confirmPackageIc()).toBe(true);
    await h.workspace.waitForWorkerSync();

    h.workspace.pressButton(btn.id);
    expect(h.workspace.isButtonHeld(btn.id)).toBe(true);
    h.workspace.setToolMode('wire');
    h.workspace.setPaletteSearchQuery('nand');

    h.workspace.enterIcPeek('custom_adversarialbuf' as CustomComponentTypeId);
    expect(h.workspace.isButtonHeld(btn.id)).toBe(false);
    expect(h.workspace.toolMode).toBe('select');
    expect(h.workspace.selectedComponentIds).toEqual([]);

    const beforeCount = h.workspace.activeProject.schematic.components.length;
    h.workspace.placeComponent('gate_not', { x: 10, y: 10 });
    h.workspace.moveComponents([btn.id], 2, 2);
    h.workspace.moveComponentsWithRubberBand([btn.id], 2, 2);
    h.workspace.rotateComponents([btn.id], 90);
    h.workspace.rotateSelectedOrGhost(90);
    h.workspace.duplicateSelected();
    h.workspace.deleteSelected();
    h.workspace.deleteComponents([btn.id]);
    h.workspace.updateComponentProps(btn.id, { label: 'NOPE' });
    h.workspace.commitWireRoute([
      { x: asGridX(0), y: asGridY(0) },
      { x: asGridX(5), y: asGridY(0) },
    ]);
    h.workspace.renameProject('NOPE');
    h.workspace.selectComponent(btn.id);
    h.workspace.selectComponents([btn.id]);
    h.workspace.openPackageIcModal();
    h.workspace.pressButton(btn.id);
    h.workspace.toggleSwitch(sw.id);
    h.workspace.armPlacement('gate_and');
    h.workspace.setToolMode('wire');
    expect(h.workspace.undo()).toBe(false);
    expect(h.workspace.redo()).toBe(false);

    for (const ev of [
      { key: 'w' },
      { key: 'r' },
      { key: 'Delete' },
      { key: 'Backspace' },
      { key: 'z', ctrlKey: true },
      { key: 'y', ctrlKey: true },
      { key: 'd', ctrlKey: true },
    ]) {
      expect(h.dispatchKeydown({ ...ev, targetTagName: 'BODY' }).handled).toBe(false);
    }

    expect(h.workspace.activeProject.schematic.components).toHaveLength(beforeCount);
    expect(h.workspace.activeProject.title).toBe('Untitled Circuit');
    expect(h.workspace.activeModal).toBe('none');
    expect(h.workspace.isButtonHeld(btn.id)).toBe(false);
    expect(h.workspace.getPendingSwitchLevel(sw.id)).toBeUndefined();

    // First Escape clears paletteSearchQuery, second Escape pops peekIcStack
    expect(h.dispatchKeydown({ key: 'Escape', targetTagName: 'BODY' }).handled).toBe(true);
    expect(h.workspace.paletteSearchQuery).toBe('');
    expect(h.workspace.activePeekIc).not.toBeNull();
    expect(h.dispatchKeydown({ key: 'Escape', targetTagName: 'BODY' }).handled).toBe(true);
    expect(h.workspace.activePeekIc).toBeNull();
  });

  it('T5-P3-09: workspaceLogic maintains single-rAF polling, stops frameHooks on dispose(), and skips dirty/undo pollution on no-op routes & moves', async () => {
    const h = await makeHarness({ autoStartPolling: false, manualStepping: true });
    let hookCalls = 0;
    h.workspace.registerFrameHook(() => {
      hookCalls += 1;
    });

    h.workspace.startPolling();
    h.workspace.startPolling(); // duplicate start must not schedule a second rAF loop
    expect(h.raf.pendingCount()).toBe(1);
    h.tickFrame(16);
    expect(hookCalls).toBe(1);
    expect(h.raf.pendingCount()).toBe(1);

    // No-op commitWireRoute (1-point, zero-length, redundant overlapping) & nonexistent-ID rubberband
    const sw = h.workspace.placeComponent('io_switch', { x: 0, y: 0 });
    const led = h.workspace.placeComponent('io_led', { x: 6, y: 0 });
    expect(sw && led).toBeTruthy();
    if (!sw || !led) return;
    h.workspace.commitWireRoute([
      { x: asGridX(2), y: asGridY(1) },
      { x: asGridX(6), y: asGridY(1) },
    ]);
    await h.workspace.saveActiveProject();
    expect(h.workspace.isDirty).toBe(false);

    h.workspace.commitWireRoute([{ x: asGridX(2), y: asGridY(1) }]);
    h.workspace.commitWireRoute([
      { x: asGridX(2), y: asGridY(1) },
      { x: asGridX(2), y: asGridY(1) },
    ]);
    h.workspace.commitWireRoute([
      { x: asGridX(2), y: asGridY(1) },
      { x: asGridX(6), y: asGridY(1) },
    ]);
    h.workspace.moveComponentsWithRubberBand([asComponentId(99999)], 3, 2);
    h.workspace.moveComponentsWithRubberBand([sw.id], 0, 0);
    expect(h.workspace.isDirty).toBe(false);

    const callsAtDispose = hookCalls;
    h.dispose();
    expect(h.raf.pendingCount()).toBe(0);
    h.tickFrame(32);
    expect(hookCalls).toBe(callsAtDispose);
  });

  it('T5-P3-10: PixiCanvas, SchematicViewport, TopBar, PartsPalette, and PropertyInspector enforce peek locks, single-rAF cleanup, and Mode A3 copy', () => {
    expect(pixiCanvasSourceRaw).toContain('workspace.registerFrameHook');
    expect(pixiCanvasSourceRaw).toContain('if (workspace.activePeekIc !== null) return;');
    expect(pixiCanvasSourceRaw).toContain('resizeObserver?.disconnect()');
    expect(pixiCanvasSourceRaw).toContain('renderer.destroy()');
    expect(schematicViewportSourceRaw).toContain('disabled={workspace.activePeekIc !== null}');
    expect(schematicViewportSourceRaw).toContain('workspace.fitToView()');
    expect(topBarSourceRaw).toContain('workspace.activePeekIc !== null');
    expect(partsPaletteSourceRaw).toContain('draggable={workspace.activePeekIc === null}');
    expect(partsPaletteSourceRaw).toContain('disabled={workspace.activePeekIc !== null}');
    expect(propertyInspectorSourceRaw).toContain('workspace.enterIcPeek(selectedComp.typeId)');
    expect(propertyInspectorSourceRaw).toContain(
      'disabled={totalSelectedCount === 0 || workspace.activePeekIc !== null}',
    );
  });

  it('T5-P10-R4-01: sibling overlap during multi-component duplicate isolates overlapping pins and mid-segment wire pass-through does not break isolation', async () => {
    const h = await makeHarness();
    // Place two switches at (0,0) [out=(2,1)] and (2,0) [out=(4,1)]? Wait: if we duplicate two components at (+2,+2)
    // where compA at (0,0) -> cloneA at (2,2) [out=(4,3)] and compB at (2,2) -> cloneB at (4,4)? No,
    // compB at (2,1) [in=(2,2)?]: use io_switch at (0,0) [out=(2,1)] and io_led at (0,2) [in=(0,3)]!
    // Wait: cloneA at (2,2) has out=(4,3); if compB is io_led at (2,0) [in=(2,1)], then compB ALREADY overlaps compA.out!
    // To avoid pre-existing overlap, place compA = io_switch at (0,0) [out=(2,1)], and compB = gate_and at (2,0) [a=(2,1)? No] ->
    // Place compA = io_switch at (0,0) [out=(2,1)] -> cloneA at (2,2) [out=(4,3)].
    // Place compB = io_led at (2,0) -> wait: io_led at (2,0) has in=(2,1), so put compA at (4,0) and compB at (2,2)?
    // Even simpler: use createDuplicateComponentsCommand directly with offset (2,0) where compA is io_switch at (0,0) [out=(2,1)]
    // and compB is io_led at (4,0) [in=(4,1)] -> with offset (+2,0): cloneA at (2,0) [out=(4,1) overlaps compB.in!], cloneB at (6,0) [in=(6,1)].
    // Or in workspaceLogic (fixed offset +2,+2):
    // compA = io_switch at (0,0) -> cloneA at (2,2) [out=(4,3)].
    // compB = io_led at (2,2)? -> cloneB at (4,4) [in=(4,5)].
    // Wait: compB = gate_and at (2,0)? No, compA = io_switch at (0,2) [out=(2,3)], compB = gate_not at (0,0) [in=(0,1), out=(3,1)] ->
    // cloneA at (2,4) [out=(4,5)], cloneB at (2,2) [in=(2,3), out=(5,3)]. Notice cloneB.in=(2,3) overlaps compA.out=(2,3)!
    // To test pure sibling-to-sibling overlap (where NEITHER clone overlaps any original component):
    // Consider a 3-unit tall component or rotated component:
    // compA = io_switch at (0,0) [out=(2,1)] -> cloneA at (2,2) [out=(4,3)].
    // If compB = io_led at (2,0), compB.in=(2,1) already touches compA.
    // What if compA is gate_not at (0,0) [in=(0,1), out=(3,1)] -> cloneA at (2,2) [in=(2,3), out=(5,3)].
    // And compB is io_led at (3,0)? No, compB at (5,0) [in=(5,1)] -> cloneB at (7,2) [in=(7,3)].
    // With createDuplicateComponentsCommand({ offsetX: 3, offsetY: 0, isolateOverlappingPins: true }):
    // compA = io_switch at (0,0) [out=(2,1)] -> cloneA at (3,0) [out=(5,1)]
    // compB = io_led at (6,0) [in=(6,1)] -> wait: offset +4,0 -> cloneA at (4,0) [out=(6,1) overlaps compB.in].
    // What about two clones colliding ONLY with each other? If offset is (+3,0), compA at (0,0) [out=(2,1)] -> cloneA at (3,0) [out=(5,1)];
    // if compB is io_led at (2,2) -> cloneB at (5,2)... wait: offset (+2, +2) IS a translation T(x+2, y+2) — a rigid translation of two non-overlapping components can NEVER make their clones overlap each other! (Because T is a bijection: T(p) = T(q) <=> p = q!)
    // Right! A rigid translation (+2,+2) can ONLY make a clone overlap an ORIGINAL component or wire, whereas non-uniform offsets or direct createDuplicateComponentsCommand with overlapping schematic/extraComponents can!
    // Let's test BOTH:
    // 1. workspaceLogic.duplicateSelected() where cloneB (+2,+2) lands on compA's pin/wire
    // 2. Direct findOverlappingPinNames / createDuplicateComponentsCommand sibling check
    // 3. Mid-segment wire pass-through over an isolated pin
    const sw = h.workspace.placeComponent('io_switch', { x: 0, y: 0 }); // out=(2,1)
    const led = h.workspace.placeComponent('io_led', { x: 4, y: 2 }); // in=(4,3)
    expect(sw && led).toBeTruthy();
    if (!sw || !led) return;
    // Note: sw.out=(2,1), led.in=(4,3); duplicate both (+2,+2) -> sw2 at (2,2) [out=(4,3) == orig led.in!], led2 at (6,4) [in=(6,5)]
    h.workspace.selectComponents([sw.id, led.id]);
    const clones = h.workspace.duplicateSelected();
    expect(clones).toHaveLength(2);
    const swClone = clones.find((c) => c.typeId === 'io_switch');
    expect(swClone?.isolatedPins).toEqual(['out']);
    if (!swClone) return;
    expect(h.workspace.getComponentPinNodes(swClone.id)?.out).not.toBe(
      h.workspace.getComponentPinNodes(led.id)?.in,
    );

    // Also verify pure sibling-to-sibling overlap (two dropped-on-same-coord parts duplicated away from original)
    const droppedOverlapLed = h.workspace.placeComponent('io_led', { x: 2, y: 0 }); // in=(2,1) overlapping sw.out=(2,1)
    expect(droppedOverlapLed?.isolatedPins).toEqual(['in']);
    if (!droppedOverlapLed) return;
    h.workspace.selectComponents([sw.id, droppedOverlapLed.id]);
    const siblingClones = h.workspace.duplicateSelected(); // (+2,+2) -> out=(4,3) [overlaps orig led.in] and in=(4,3) [overlaps orig led.in & cloneA]
    expect(siblingClones).toHaveLength(2);
    const sibSw = siblingClones.find((c) => c.typeId === 'io_switch');
    const sibLed = siblingClones.find((c) => c.typeId === 'io_led');
    expect(sibSw && sibLed).toBeTruthy();
    if (sibSw && sibLed) {
      expect(h.workspace.getComponentPinNodes(sibSw.id)?.out).not.toBe(
        h.workspace.getComponentPinNodes(sibLed.id)?.in,
      );
    }

    // Pure sibling-only collision away from original schematic via createDuplicateComponentsCommand
    const alloc = new ComponentIdAllocator();
    alloc.advancePast(asComponentId(102));
    const sibOnlyDoc: SchematicDocument = {
      components: [
        {
          id: asComponentId(101),
          typeId: 'io_switch',
          x: asGridX(20),
          y: asGridY(20),
          rotation: 0,
          label: '',
          params: {},
        },
        {
          id: asComponentId(102),
          typeId: 'io_led',
          x: asGridX(22),
          y: asGridY(20),
          rotation: 0,
          label: '',
          params: {},
          isolatedPins: ['in'],
        },
      ],
      wires: [],
    };
    const sibCmd = createDuplicateComponentsCommand(
      sibOnlyDoc,
      [asComponentId(101), asComponentId(102)],
      alloc,
      () => asWireId('sib-w'),
      { offsetX: 10, offsetY: 10, wireIds: [], isolateOverlappingPins: true },
    );
    expect(sibCmd.duplicatedComponents[0]?.isolatedPins).toBeUndefined();
    expect(sibCmd.duplicatedComponents[1]?.isolatedPins).toEqual(['in']);
    const sibCompiled = compileSchematic(
      { components: [...sibOnlyDoc.components, ...sibCmd.duplicatedComponents], wires: [] },
      { netlistGeneration: 1 },
    );
    expect(sibCompiled.ok).toBe(true);
    if (sibCompiled.ok && sibCmd.duplicatedComponents[0] && sibCmd.duplicatedComponents[1]) {
      expect(sibCompiled.componentNodes.get(sibCmd.duplicatedComponents[0].id)?.out).not.toBe(
        sibCompiled.componentNodes.get(sibCmd.duplicatedComponents[1].id)?.in,
      );
    }

    // Mid-segment pass-through wire: drop a gate_not onto wire (2,1)->(10,1) so its pins are isolated,
    // then draw an orthogonal wire passing vertically THROUGH its isolated 'in' pin at (5,1) without terminating there.
    const ledMain = h.workspace.placeComponent('io_led', { x: 10, y: 0 }); // in=(10,1)
    expect(ledMain).not.toBeNull();
    if (!ledMain) return;
    h.workspace.commitWireRoute([
      { x: asGridX(2), y: asGridY(1) },
      { x: asGridX(10), y: asGridY(1) },
    ]);
    const droppedNot = h.workspace.placeComponent('gate_not', { x: 5, y: 0 }); // in=(5,1), out=(8,1)
    expect(droppedNot?.isolatedPins).toEqual(['in', 'out']);
    if (!droppedNot) return;

    h.workspace.commitWireRoute([
      { x: asGridX(5), y: asGridY(-2) },
      { x: asGridX(5), y: asGridY(4) },
    ]);
    expect(
      h.workspace.activeProject.schematic.components.find((c) => c.id === droppedNot.id)
        ?.isolatedPins,
    ).toEqual(['in', 'out']);
    expect(h.workspace.getComponentPinNodes(droppedNot.id)?.in).not.toBe(
      h.workspace.getComponentPinNodes(sw.id)?.out,
    );
  });

  it('T5-P10-R4-02: explicit commitWireRoute onto an already-split wire endpoint (plan.changed === false) clears isolation with Undo/Redo, and (0,0) drag preserves isolation', async () => {
    const h = await makeHarness();
    const sw = h.workspace.placeComponent('io_switch', { x: 0, y: 0 }); // out=(2,1)
    const led = h.workspace.placeComponent('io_led', { x: 10, y: 0 }); // in=(10,1)
    expect(sw && led).toBeTruthy();
    if (!sw || !led) return;

    // Build an already-split wire at (4,1): (2,1)->(4,1) and (4,1)->(10,1) via a T-junction at (4,1)
    const tapLed = h.workspace.placeComponent('io_led', { x: 4, y: 4 }); // in=(4,5)
    expect(tapLed).not.toBeNull();
    if (!tapLed) return;
    h.workspace.commitWireRoute([
      { x: asGridX(2), y: asGridY(1) },
      { x: asGridX(10), y: asGridY(1) },
    ]);
    h.workspace.commitWireRoute([
      { x: asGridX(4), y: asGridY(1) },
      { x: asGridX(4), y: asGridY(5) },
    ]);
    const mainNode = h.workspace.getComponentPinNodes(sw.id)?.out;
    expect(mainNode).toBeDefined();

    // Drop an isolated LED at (4,0) -> in=(4,1), which sits directly on the already-split endpoint (4,1)
    const droppedLed = h.workspace.placeComponent('io_led', { x: 4, y: 0 });
    expect(droppedLed?.isolatedPins).toEqual(['in']);
    if (!droppedLed) return;
    expect(h.workspace.getComponentPinNodes(droppedLed.id)?.in).not.toBe(mainNode);

    // No-op (0,0) drag preserves isolatedPins without dirtying/modifying
    h.workspace.moveComponentsWithRubberBand([droppedLed.id], 0, 0);
    h.workspace.moveComponents([droppedLed.id], 0, 0);
    expect(
      h.workspace.activeProject.schematic.components.find((c) => c.id === droppedLed.id)
        ?.isolatedPins,
    ).toEqual(['in']);

    // Explicitly route along the existing segment (2,1)->(4,1) ending at (4,1) -> plan.changed is false,
    // yet isolation MUST clear so droppedLed connects to mainNode, and Undo MUST restore isolation!
    h.workspace.commitWireRoute([
      { x: asGridX(2), y: asGridY(1) },
      { x: asGridX(4), y: asGridY(1) },
    ]);
    const attached = h.workspace.activeProject.schematic.components.find(
      (c) => c.id === droppedLed.id,
    );
    expect(Object.hasOwn(attached ?? {}, 'isolatedPins')).toBe(false);
    expect(h.workspace.getComponentPinNodes(droppedLed.id)?.in).toBe(mainNode);

    expect(h.workspace.undo()).toBe(true);
    expect(
      h.workspace.activeProject.schematic.components.find((c) => c.id === droppedLed.id)
        ?.isolatedPins,
    ).toEqual(['in']);
    expect(h.workspace.getComponentPinNodes(droppedLed.id)?.in).not.toBe(mainNode);

    expect(h.workspace.redo()).toBe(true);
    expect(
      Object.hasOwn(
        h.workspace.activeProject.schematic.components.find((c) => c.id === droppedLed.id) ?? {},
        'isolatedPins',
      ),
    ).toBe(false);
    expect(h.workspace.getComponentPinNodes(droppedLed.id)?.in).toBe(mainNode);
  });

  it('T5-P10-R3-01: blocks pinning mutations in activePeekIc, rejects non-pinnable & non-boolean pinned in workspace/codec, and duplicates pinned IO cleanly', async () => {
    const h = await makeHarness();

    // Build and package a custom IC containing a pinned LED, then enter read-only Peek mode
    const inPort = h.workspace.placeComponent('port_input', { x: 0, y: 0 }, { label: 'A' });
    const outPort = h.workspace.placeComponent('port_output', { x: 6, y: 0 }, { label: 'Y' });
    const led = h.workspace.placeComponent('io_led', { x: 4, y: 2 }, { params: { pinned: true } });
    expect(inPort && outPort && led).toBeTruthy();
    if (!inPort || !outPort || !led) return;
    h.workspace.commitWireRoute([
      { x: asGridX(2), y: asGridY(1) },
      { x: asGridX(6), y: asGridY(1) },
    ]);
    h.workspace.openPackageIcModal();
    h.workspace.setPackageIcName('PinPeek');
    expect(h.workspace.confirmPackageIc()).toBe(true);
    await h.workspace.waitForWorkerSync();

    // Duplicate preserves pinned: true on eligible IO
    h.workspace.selectComponents([led.id]);
    const dups = h.workspace.duplicateSelected();
    expect(dups).toHaveLength(1);
    expect(dups[0]?.params.pinned).toBe(true);

    // Non-pinnable types reject pinned: true in workspaceLogic & codec
    const clk = h.workspace.placeComponent('io_clock', { x: 0, y: 6 });
    expect(clk).not.toBeNull();
    if (!clk) return;
    h.workspace.updateComponentProps(clk.id, { params: { pinned: true } });
    expect(
      Object.hasOwn(
        h.workspace.activeProject.schematic.components.find((c) => c.id === clk.id)?.params ?? {},
        'pinned',
      ),
    ).toBe(false);

    // Entering Peek mode blocks updateComponentProps on inner pinned LED
    const icTypeId = 'custom_pinpeek' as CustomComponentTypeId;
    h.workspace.enterIcPeek(icTypeId);
    expect(h.workspace.activePeekIc).not.toBeNull();
    const innerLed = h.workspace.activeProject.schematic.components.find(
      (c) => c.typeId === 'io_led',
    );
    expect(innerLed?.params.pinned).toBe(true);
    if (innerLed) {
      h.workspace.updateComponentProps(innerLed.id, { params: { pinned: false } });
      expect(
        h.workspace.activeProject.schematic.components.find((c) => c.id === innerLed.id)?.params
          .pinned,
      ).toBe(true);
    }
    h.workspace.exitIcPeek();

    // Bundle import rejects pinned: true on io_clock and non-boolean pinned
    const baseBundle = JSON.parse(
      exportProjectBundle(h.workspace.activeProject, (typeId) =>
        h.workspace.customIcRegistry.get(typeId as CustomComponentTypeId),
      ),
    ) as {
      project: { schematic: { components: Array<Record<string, unknown>> } };
    };
    const badClockBundle = structuredClone(baseBundle);
    const clkEntry = badClockBundle.project.schematic.components.find(
      (c) => c.typeId === 'io_clock',
    );
    if (clkEntry) {
      clkEntry.params = { halfPeriodTicks: 10, pinned: true };
    }
    expect(() => importProjectBundle(JSON.stringify(badClockBundle))).toThrow();

    const badTypeBundle = structuredClone(baseBundle);
    const ledEntry = badTypeBundle.project.schematic.components.find((c) => c.typeId === 'io_led');
    if (ledEntry) {
      ledEntry.params = { color: 'red', pinned: 'yes' };
    }
    expect(() => importProjectBundle(JSON.stringify(badTypeBundle))).toThrow();
  });
});
