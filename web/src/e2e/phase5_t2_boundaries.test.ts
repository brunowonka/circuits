import { Container, Graphics, type Text } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type BuiltinComponentTypeId,
  ComponentIdAllocator,
  type ComponentParams,
  type FlattenedNetlist,
  type GridPoint,
  type LedColor,
  type LogicLevel,
  type NetlistComponent,
  type PlacedComponent,
  type ProjectDocument,
  type RotationDeg,
  type SchematicDocument,
  type WireSegment,
  asComponentId,
  asGridX,
  asGridY,
  asNodeId,
  compileSchematic,
  createCustomIcRegistry,
  createEmptyProject,
  formatByteValue,
  getComponentDescriptor,
  getComponentPinWorldPositions,
  getDefaultParams,
  rgb332ToColor,
  rgb332ToRgb,
} from '../core';
import {
  type InteractionContext,
  RENDERER_LED_COLORS,
  SchematicScene,
  UNIT_PX,
  createCanvasInteractionController,
  createRendererAssets,
  destroyRendererAssets,
  getComponentLabelAnchor,
  getComponentWorldBounds,
  getInnerActuatorZones,
  getRotatedFootprint,
  hitTestCanvasPoint,
} from '../renderer';
import {
  StorageError,
  exportProjectBundle,
  importProjectBundle,
  parseProjectDocument,
  parseSchematicDocument,
  toPlainProjectDocument,
} from '../storage';
import propertyInspectorSvelteRaw from '../ui/components/PropertyInspector.svelte?raw';
import {
  ArenaConsumer,
  ArenaProducer,
  INPUT_KIND_BYTE_SET,
  INPUT_KIND_SWITCH_SET,
  type MainToWorkerMessage,
  MockSimBackend,
  type SimBackend,
  SimulationClient,
  type WorkerToMainMessage,
  allocateArena,
  createDefaultSimBackend,
  parseAndValidateNetlist,
} from '../worker';
import {
  type E2EWorkspaceHarness,
  createE2EWorkspaceHarness,
  runWorkerTicksAndPoll,
} from './harness';
import { InMemoryWorkerTransport } from './mocks';

const activeHarnesses: E2EWorkspaceHarness[] = [];
const activeClients: SimulationClient[] = [];
const activeTransports: InMemoryWorkerTransport[] = [];
const activeScenes: SchematicScene[] = [];
const activeAssets: ReturnType<typeof createRendererAssets>[] = [];

afterEach(() => {
  while (activeHarnesses.length > 0) {
    activeHarnesses.pop()?.dispose();
  }
  while (activeClients.length > 0) {
    activeClients.pop()?.dispose();
  }
  while (activeTransports.length > 0) {
    activeTransports.pop()?.terminate();
  }
  while (activeScenes.length > 0) {
    activeScenes.pop()?.destroy();
  }
  while (activeAssets.length > 0) {
    const asset = activeAssets.pop();
    if (asset !== undefined) {
      destroyRendererAssets(asset);
    }
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function makeHarness(
  options?: Parameters<typeof createE2EWorkspaceHarness>[0],
): Promise<E2EWorkspaceHarness> {
  const h = await createE2EWorkspaceHarness({
    autoStartPolling: false,
    ...options,
  });
  activeHarnesses.push(h);
  return h;
}

async function makeClient(
  options: {
    readonly initialMaxNodes?: number;
    readonly ringCapacity?: number;
    readonly manualStepping?: boolean;
    readonly crossOriginIsolated?: boolean;
    readonly onWorkerToMain?: (msg: WorkerToMainMessage) => void;
    readonly onMainToWorker?: (msg: MainToWorkerMessage) => void;
  } = {},
): Promise<{
  readonly client: SimulationClient;
  readonly transport: InMemoryWorkerTransport;
}> {
  vi.stubGlobal('crossOriginIsolated', options.crossOriginIsolated ?? true);
  vi.stubGlobal('isSecureContext', true);
  const transport = new InMemoryWorkerTransport({
    manualStepping: options.manualStepping ?? false,
    ...(options.onWorkerToMain !== undefined ? { onWorkerToMain: options.onWorkerToMain } : {}),
    ...(options.onMainToWorker !== undefined ? { onMainToWorker: options.onMainToWorker } : {}),
  });
  activeTransports.push(transport);
  const client = new SimulationClient({
    workerFactory: () => transport,
    strictIsolation: true,
    ...(options.initialMaxNodes !== undefined ? { initialMaxNodes: options.initialMaxNodes } : {}),
    ...(options.ringCapacity !== undefined ? { ringCapacity: options.ringCapacity } : {}),
  });
  activeClients.push(client);
  await client.init();
  return { client, transport };
}

function makeRawNetlist(
  components: readonly NetlistComponent[],
  nodeCount: number,
  netlistGeneration = 1,
): FlattenedNetlist {
  return {
    schemaVersion: 1,
    netlistGeneration,
    nodeCount,
    components,
  };
}

function findAck(
  messages: readonly WorkerToMainMessage[],
  command: MainToWorkerMessage['type'],
): Extract<WorkerToMainMessage, { readonly type: 'CommandAck' }> | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg !== undefined && msg.type === 'CommandAck' && msg.command === command) {
      return msg;
    }
  }
  return undefined;
}

function pt(x: number, y: number): GridPoint {
  return { x: asGridX(x), y: asGridY(y) };
}

function makeComp(
  id: number,
  typeId: BuiltinComponentTypeId,
  x: number,
  y: number,
  options: {
    readonly rotation?: RotationDeg;
    readonly label?: string;
    readonly params?: ComponentParams;
  } = {},
): PlacedComponent {
  return {
    id: asComponentId(id),
    typeId,
    x: asGridX(x),
    y: asGridY(y),
    rotation: options.rotation ?? 0,
    label: options.label ?? '',
    params: options.params ?? getDefaultParams(typeId),
  };
}

function getPinPos(comp: PlacedComponent, pinName: string): GridPoint {
  const pins = getComponentPinWorldPositions(comp);
  const found = pins.find((p) => p.name === pinName);
  if (found === undefined) {
    throw new Error(`Missing pin "${pinName}" on ${comp.typeId}#${comp.id}`);
  }
  return { x: found.x, y: found.y };
}

function wirePinToPin(
  h: E2EWorkspaceHarness,
  fromComp: PlacedComponent,
  fromPin: string,
  toComp: PlacedComponent,
  toPin: string,
  midX?: number,
): void {
  const a = getPinPos(fromComp, fromPin);
  const b = getPinPos(toComp, toPin);
  if (a.x === b.x || a.y === b.y) {
    h.workspace.commitWireRoute([a, b]);
    return;
  }
  const elbowX = asGridX(midX ?? Math.trunc((a.x + b.x) / 2));
  h.workspace.commitWireRoute([a, { x: elbowX, y: a.y }, { x: elbowX, y: b.y }, b]);
}

function wirePinGroup(
  h: E2EWorkspaceHarness,
  fromComp: PlacedComponent,
  fromPins: readonly string[],
  toComp: PlacedComponent,
  toPins: readonly string[],
  baseMidX?: number,
): void {
  expect(fromPins.length).toBe(toPins.length);
  for (let i = 0; i < fromPins.length; i++) {
    const fName = fromPins[i];
    const tName = toPins[i];
    if (fName !== undefined && tName !== undefined) {
      const a = getPinPos(fromComp, fName);
      const b = getPinPos(toComp, tName);
      if (a.y === b.y || a.x === b.x) {
        h.workspace.commitWireRoute([a, b]);
      } else {
        const mx = (baseMidX ?? Math.min(a.x, b.x) + 1) + i;
        wirePinToPin(h, fromComp, fName, toComp, tName, mx);
      }
    }
  }
}

function readPinByte(
  h: E2EWorkspaceHarness,
  comp: PlacedComponent,
  pinNames: readonly string[],
): number {
  const states = h.workspace.getComponentPinStates(comp.id);
  let byte = 0;
  for (let i = 0; i < pinNames.length; i++) {
    const name = pinNames[i];
    if (name !== undefined && states[name] === 1) {
      byte |= 1 << i;
    }
  }
  return byte;
}

function readClientByte(client: SimulationClient, baseNode: number): number {
  let byte = 0;
  for (let i = 0; i < 8; i++) {
    if (client.readNodeState(asNodeId(baseNode + i)) === 1) {
      byte |= 1 << i;
    }
  }
  return byte;
}

function bytePins(prefix: string): readonly string[] {
  return Array.from({ length: 8 }, (_, i) => `${prefix}${i}`);
}

const OUT_PINS = bytePins('out');
const Q_PINS = bytePins('q');
const D_PINS = bytePins('d');
const A_PINS = bytePins('a');
const B_PINS = bytePins('b');
const SUM_PINS = bytePins('sum');
const IN_PINS = bytePins('in');
const SEG_PINS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'dp'] as const;
const CLED_PINS = ['b0', 'b1', 'g0', 'g1', 'g2', 'r0', 'r1', 'r2'] as const;

function makeScene(): {
  readonly stage: Container;
  readonly assets: ReturnType<typeof createRendererAssets>;
  readonly scene: SchematicScene;
} {
  const stage = new Container();
  const assets = createRendererAssets();
  const scene = new SchematicScene(stage, assets);
  activeAssets.push(assets);
  activeScenes.push(scene);
  scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 1600, height: 1000 });
  return { stage, assets, scene };
}

function collectDisplayObjects(root: Container): Container[] {
  const out: Container[] = [];
  const visit = (node: Container): void => {
    out.push(node);
    for (const child of node.children) {
      visit(child);
    }
  };
  visit(root);
  return out;
}

function collectTexts(root: Container): Text[] {
  const out: Text[] = [];
  for (const obj of collectDisplayObjects(root)) {
    if ('text' in obj && typeof (obj as { text?: unknown }).text === 'string') {
      out.push(obj as Text);
    }
  }
  return out;
}

function makeInteractionCtx(overrides: Partial<InteractionContext> = {}): InteractionContext {
  return {
    schematic: { components: [], wires: [] },
    toolMode: 'select',
    armedComponentTypeId: null,
    ghostRotation: 0,
    selectedComponentIds: [],
    selectedWireIds: [],
    snapToGrid: true,
    readOnly: false,
    camera: { panX: 0, panY: 0, zoom: 1.0 },
    viewport: { width: 1200, height: 800 },
    ...overrides,
  };
}

function expectedRotatedPinPos(
  comp: PlacedComponent,
  localX: number,
  localY: number,
  gridWidth: number,
  gridHeight: number,
): { readonly x: number; readonly y: number } {
  if (comp.rotation === 0) {
    return { x: comp.x + localX, y: comp.y + localY };
  }
  if (comp.rotation === 90) {
    return { x: comp.x + gridHeight - localY, y: comp.y + localX };
  }
  if (comp.rotation === 180) {
    return { x: comp.x + gridWidth - localX, y: comp.y + gridHeight - localY };
  }
  return { x: comp.x + localY, y: comp.y + gridWidth - localX };
}

describe('Phase 5 Tier 2: Boundary & Corner Cases (62 tests)', () => {
  // =========================================================================
  // 1. ff_d (COMP-011) — 5 tests
  // =========================================================================
  describe('COMP-011 ff_d boundaries', () => {
    it('T2-P5-FFD-01: Tick(0) cold load with clk=1 captures d into Tick(1)', async () => {
      const h = await makeHarness();
      const swD1 = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 0 },
        { params: { defaultState: 1 } },
      );
      const swClk1 = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 4 },
        { params: { defaultState: 1 } },
      );
      const ff1 = h.workspace.placeComponent('ff_d', { x: 6, y: 1 });

      const swD0 = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 10 },
        { params: { defaultState: 0 } },
      );
      const swClk0 = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 14 },
        { params: { defaultState: 1 } },
      );
      const ff0 = h.workspace.placeComponent('ff_d', { x: 6, y: 11 });

      expect(swD1 && swClk1 && ff1 && swD0 && swClk0 && ff0).toBeTruthy();
      if (!swD1 || !swClk1 || !ff1 || !swD0 || !swClk0 || !ff0) return;

      wirePinToPin(h, swD1, 'out', ff1, 'd', 4);
      wirePinToPin(h, swClk1, 'out', ff1, 'clk', 5);
      wirePinToPin(h, swD0, 'out', ff0, 'd', 4);
      wirePinToPin(h, swClk0, 'out', ff0, 'clk', 5);

      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.tick).toBe(0n);
      expect(h.workspace.getComponentPinStates(ff1.id)).toEqual({
        d: 1,
        clk: 1,
        q: 0,
        q_bar: 0,
      });

      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.telemetry.tick).toBe(1n);
      expect(h.workspace.getComponentPinStates(ff1.id)).toEqual({
        d: 1,
        clk: 1,
        q: 1,
        q_bar: 0,
      });
      expect(h.workspace.getComponentPinStates(ff0.id)).toEqual({
        d: 0,
        clk: 1,
        q: 0,
        q_bar: 1,
      });
    });

    it('T2-P5-FFD-02: falling edge (1->0) and sustained clk=1 while d toggles do not alter q', async () => {
      const h = await makeHarness();
      const swD = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 0 },
        { params: { defaultState: 1 } },
      );
      const swClk = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 4 },
        { params: { defaultState: 0 } },
      );
      const ff = h.workspace.placeComponent('ff_d', { x: 6, y: 1 });
      expect(swD && swClk && ff).toBeTruthy();
      if (!swD || !swClk || !ff) return;

      wirePinToPin(h, swD, 'out', ff, 'd', 4);
      wirePinToPin(h, swClk, 'out', ff, 'clk', 5);
      await h.workspace.waitForWorkerSync();

      // Rising edge captures d=1 -> q=1, q_bar=0
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.getComponentPinStates(ff.id).q).toBe(1);
      expect(h.workspace.getComponentPinStates(ff.id).q_bar).toBe(0);

      // Sustained clk=1 while d toggles 1 -> 0 -> 1 -> 0
      h.workspace.toggleSwitch(swD.id); // d=0
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.getComponentPinStates(ff.id).q).toBe(1);

      h.workspace.toggleSwitch(swD.id); // d=1
      await runWorkerTicksAndPoll(h, 1);
      h.workspace.toggleSwitch(swD.id); // d=0
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.getComponentPinStates(ff.id).q).toBe(1);

      // Falling edge clk 1 -> 0 with d=0 does not alter q
      h.workspace.toggleSwitch(swClk.id); // clk=0
      await runWorkerTicksAndPoll(h, 2);
      expect(h.workspace.getComponentPinStates(ff.id).q).toBe(1);
      expect(h.workspace.getComponentPinStates(ff.id).q_bar).toBe(0);

      // Next rising edge 0 -> 1 captures d=0
      h.workspace.toggleSwitch(swClk.id); // clk=1
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.getComponentPinStates(ff.id).q).toBe(0);
      expect(h.workspace.getComponentPinStates(ff.id).q_bar).toBe(1);
    });

    it('T2-P5-FFD-03: falling-edge StepClockEdge curr_clk!=prev_clk guard preserves next rising edge', async () => {
      const { client } = await makeClient();
      const netlist = makeRawNetlist(
        [
          {
            id: asComponentId(1),
            typeId: 'io_switch',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
            params: { defaultState: 1 },
          },
          {
            id: asComponentId(2),
            typeId: 'io_clock',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
            params: { halfPeriodTicks: 10 },
          },
          {
            id: asComponentId(3),
            typeId: 'ff_d',
            inputs: [
              { bitWidth: 1, nodes: [asNodeId(0)] },
              { bitWidth: 1, nodes: [asNodeId(1)] },
            ],
            outputs: [
              { bitWidth: 1, nodes: [asNodeId(2)] },
              { bitWidth: 1, nodes: [asNodeId(3)] },
            ],
            params: {},
          },
        ],
        4,
      );
      await client.loadNetlist(netlist, 'coldReset');

      // Rising edge at Tick(10), Tick(11) settles q=1
      await client.stepClockEdge();
      expect(client.readTelemetry().tick).toBe(10n);
      await client.stepTick();
      expect(client.readNodeState(asNodeId(2))).toBe(1);
      expect(client.readNodeState(asNodeId(3))).toBe(0);

      // Change d=0, step directly across falling edge (Tick 20) and next rising edge (Tick 30)
      client.pokeInput(asComponentId(1), 'switch', 0);
      await client.stepClockEdge(); // clk: 1 -> 0 at Tick 20
      expect(client.readNodeState(asNodeId(1))).toBe(0);
      expect(client.readNodeState(asNodeId(2))).toBe(1);

      await client.stepClockEdge(); // fast-forward must still update prev_clk=0 first, then reach Tick 30
      expect(client.readTelemetry().tick).toBe(30n);
      expect(client.readNodeState(asNodeId(1))).toBe(1);
      await client.stepTick(); // Tick 31 settles new q=0
      expect(client.readNodeState(asNodeId(2))).toBe(0);
      expect(client.readNodeState(asNodeId(3))).toBe(1);

      // Verify MockSimBackend parity on the exact same guard
      const mock: SimBackend = new MockSimBackend();
      mock.loadNetlist(JSON.stringify(netlist), 'coldReset', [], 16);
      mock.stepClockEdge(100n);
      mock.stepSingleTick();
      const mockSnap1 = new Uint8Array(4);
      mock.copyNodeStatesTo(mockSnap1);
      expect(mockSnap1[2]).toBe(1);
      mock.applyInputPoke(asComponentId(1), INPUT_KIND_SWITCH_SET, 0);
      mock.stepClockEdge(100n);
      mock.stepClockEdge(100n);
      mock.stepSingleTick();
      const mockSnap2 = new Uint8Array(4);
      mock.copyNodeStatesTo(mockSnap2);
      expect(mockSnap2[2]).toBe(0);
      expect(mockSnap2[3]).toBe(1);
    });

    it('T2-P5-FFD-04: PreserveState preserves (stored_q, prev_clk) while type change resets fresh', async () => {
      const { client } = await makeClient();
      const baseNetlist = (
        ffType: 'ff_d' | 'ff_t',
        gen: number,
        extraLed: boolean,
      ): FlattenedNetlist =>
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              params: { defaultState: 1 },
            },
            {
              id: asComponentId(2),
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
              params: { defaultState: 0 },
            },
            {
              id: asComponentId(10),
              typeId: ffType,
              inputs: [
                { bitWidth: 1, nodes: [asNodeId(0)] },
                { bitWidth: 1, nodes: [asNodeId(1)] },
              ],
              outputs: [
                { bitWidth: 1, nodes: [asNodeId(2)] },
                { bitWidth: 1, nodes: [asNodeId(3)] },
              ],
              params: {},
            },
            ...(extraLed
              ? [
                  {
                    id: asComponentId(20),
                    typeId: 'io_led' as const,
                    inputs: [{ bitWidth: 1 as const, nodes: [asNodeId(2)] }],
                    outputs: [],
                    params: {},
                  },
                ]
              : []),
          ],
          4,
          gen,
        );

      await client.loadNetlist(baseNetlist('ff_d', 1, false), 'coldReset');
      client.pokeInput(asComponentId(2), 'switch', 1); // clk=1 with d=1
      await client.stepTick();
      expect(client.readNodeState(asNodeId(2))).toBe(1);
      expect(client.readNodeState(asNodeId(3))).toBe(0);

      // Set d=0 while clk=1, then hot-reload adding an unrelated LED
      client.pokeInput(asComponentId(1), 'switch', 0);
      await client.loadNetlist(baseNetlist('ff_d', 2, true), 'preserveState');
      expect(client.readNodeState(asNodeId(2))).toBe(1);
      await client.stepTick();
      // prev_clk=1 preserved, so steady clk=1 does NOT latch d=0
      expect(client.readNodeState(asNodeId(2))).toBe(1);
      expect(client.readNodeState(asNodeId(3))).toBe(0);

      // Replace type at same ComponentId (ff_d -> ff_t) under preserveState: resets fresh
      await client.loadNetlist(baseNetlist('ff_t', 3, true), 'preserveState');
      expect(client.readNodeState(asNodeId(2))).toBe(0);
      expect(client.readNodeState(asNodeId(3))).toBe(0);
      await client.stepTick();
      expect(client.readNodeState(asNodeId(2))).toBe(0);
      expect(client.readNodeState(asNodeId(3))).toBe(1);
    });

    it('T2-P5-FFD-05: rotation 0/90/180/270 pin world positions and codec round-trip', async () => {
      const desc = getComponentDescriptor('ff_d');
      expect(desc).toBeDefined();
      if (!desc) return;
      expect(desc.gridWidth).toBe(3);
      expect(desc.gridHeight).toBe(3);

      const rotations: readonly RotationDeg[] = [0, 90, 180, 270];
      const placed: PlacedComponent[] = [];
      for (const rot of rotations) {
        const comp = makeComp(1 + rot, 'ff_d', 10, 20, { rotation: rot, label: `FF_${rot}` });
        placed.push(comp);
        const fp = getRotatedFootprint(desc, rot);
        expect(fp).toEqual({ gridWidth: 3, gridHeight: 3 });
        const bounds = getComponentWorldBounds(comp);
        expect(bounds).toEqual({
          minX: 10 * UNIT_PX,
          minY: 20 * UNIT_PX,
          maxX: 13 * UNIT_PX,
          maxY: 23 * UNIT_PX,
        });

        const pins = getComponentPinWorldPositions(comp);
        expect(pins.find((p) => p.name === 'd')).toMatchObject(
          expectedRotatedPinPos(comp, 0, 1, 3, 3),
        );
        expect(pins.find((p) => p.name === 'clk')).toMatchObject(
          expectedRotatedPinPos(comp, 0, 2, 3, 3),
        );
        expect(pins.find((p) => p.name === 'q')).toMatchObject(
          expectedRotatedPinPos(comp, 3, 1, 3, 3),
        );
        expect(pins.find((p) => p.name === 'q_bar')).toMatchObject(
          expectedRotatedPinPos(comp, 3, 2, 3, 3),
        );
      }

      const proj: ProjectDocument = {
        ...createEmptyProject('ffd-rot', 'FFD Rotations', '2026-01-01T00:00:00.000Z'),
        schematic: { components: placed, wires: [] },
      };
      const roundTripped = parseProjectDocument(
        JSON.parse(JSON.stringify(toPlainProjectDocument(proj))),
      );
      expect(roundTripped.schematic.components.map((c) => c.rotation)).toEqual([0, 90, 180, 270]);

      const h = await makeHarness();
      const swD = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 0 },
        { params: { defaultState: 1 } },
      );
      const swClk = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 4 },
        { params: { defaultState: 0 } },
      );
      const ff90 = h.workspace.placeComponent('ff_d', { x: 6, y: 2 }, { rotation: 90 });
      expect(swD && swClk && ff90).toBeTruthy();
      if (!swD || !swClk || !ff90) return;

      wirePinToPin(h, swD, 'out', ff90, 'd', 4);
      wirePinToPin(h, swClk, 'out', ff90, 'clk', 5);
      await h.workspace.waitForWorkerSync();
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.getComponentPinStates(ff90.id)).toMatchObject({ q: 1, q_bar: 0 });
    });
  });

  // =========================================================================
  // 2. ff_sr (COMP-012) — 5 tests
  // =========================================================================
  describe('COMP-012 ff_sr boundaries', () => {
    it('T2-P5-FFSR-01: S=1, R=1 on rising clk HOLDS Q+=Q (both Q=0 and Q=1)', async () => {
      const h = await makeHarness();
      const swS = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 0 },
        { params: { defaultState: 1 } },
      );
      const swClk = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 4 },
        { params: { defaultState: 0 } },
      );
      const swR = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 8 },
        { params: { defaultState: 1 } },
      );
      const ff = h.workspace.placeComponent('ff_sr', { x: 8, y: 2 });
      expect(swS && swClk && swR && ff).toBeTruthy();
      if (!swS || !swClk || !swR || !ff) return;

      wirePinToPin(h, swS, 'out', ff, 's', 4);
      wirePinToPin(h, swClk, 'out', ff, 'clk', 5);
      wirePinToPin(h, swR, 'out', ff, 'r', 6);
      await h.workspace.waitForWorkerSync();

      // Tick 1 settles Q=0, Q_bar=1
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.getComponentPinStates(ff.id)).toMatchObject({ q: 0, q_bar: 1 });

      // Case A: S=1, R=1 rising edge while Q=0 -> HOLD Q=0, Q_bar=1
      h.workspace.toggleSwitch(swClk.id); // clk=1
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.getComponentPinStates(ff.id)).toMatchObject({ q: 0, q_bar: 1 });
      expect(h.workspace.telemetry.lastFaultCode).toBe(0);

      // Set Q=1 via S=1, R=0
      h.workspace.toggleSwitch(swClk.id); // clk=0
      h.workspace.toggleSwitch(swR.id); // R=0
      await runWorkerTicksAndPoll(h, 1);
      h.workspace.toggleSwitch(swClk.id); // clk=1
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.getComponentPinStates(ff.id)).toMatchObject({ q: 1, q_bar: 0 });

      // Case B: S=1, R=1 rising edge while Q=1 -> HOLD Q=1, Q_bar=0
      h.workspace.toggleSwitch(swClk.id); // clk=0
      h.workspace.toggleSwitch(swR.id); // R=1 (now S=1, R=1)
      await runWorkerTicksAndPoll(h, 1);
      h.workspace.toggleSwitch(swClk.id); // clk=1
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.getComponentPinStates(ff.id)).toMatchObject({ q: 1, q_bar: 0 });
      expect(h.workspace.telemetry.lastFaultCode).toBe(0);
    });

    it('T2-P5-FFSR-02: unwired s, r, clk default to 0, settling q=0, q_bar=1 at Tick(1)', async () => {
      const h = await makeHarness();
      const ff = h.workspace.placeComponent('ff_sr', { x: 4, y: 2 });
      expect(ff).not.toBeNull();
      if (!ff) return;

      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      expect(h.workspace.getComponentPinStates(ff.id)).toEqual({
        s: 0,
        clk: 0,
        r: 0,
        q: 0,
        q_bar: 0,
      });

      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.getComponentPinStates(ff.id)).toEqual({
        s: 0,
        clk: 0,
        r: 0,
        q: 0,
        q_bar: 1,
      });

      await runWorkerTicksAndPoll(h, 5);
      expect(h.workspace.getComponentPinStates(ff.id)).toEqual({
        s: 0,
        clk: 0,
        r: 0,
        q: 0,
        q_bar: 1,
      });
    });

    it('T2-P5-FFSR-03: Tick(0) cold load with clk=1, S=1, R=0 captures q=1 at Tick(1)', async () => {
      const { client } = await makeClient();
      await client.loadNetlist(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              params: { defaultState: 1 },
            },
            {
              id: asComponentId(2),
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
              params: { defaultState: 1 },
            },
            {
              id: asComponentId(3),
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
              params: { defaultState: 0 },
            },
            {
              id: asComponentId(4),
              typeId: 'ff_sr',
              inputs: [
                { bitWidth: 1, nodes: [asNodeId(0)] },
                { bitWidth: 1, nodes: [asNodeId(1)] },
                { bitWidth: 1, nodes: [asNodeId(2)] },
              ],
              outputs: [
                { bitWidth: 1, nodes: [asNodeId(3)] },
                { bitWidth: 1, nodes: [asNodeId(4)] },
              ],
              params: {},
            },
          ],
          5,
        ),
        'coldReset',
      );
      expect(client.readNodeState(asNodeId(3))).toBe(0);
      expect(client.readNodeState(asNodeId(4))).toBe(0);

      await client.stepTick();
      expect(client.readNodeState(asNodeId(3))).toBe(1);
      expect(client.readNodeState(asNodeId(4))).toBe(0);
    });

    it('T2-P5-FFSR-04: falling edge 1->0 before StepClockEdge preserves prev_clk for next rising edge', async () => {
      const { client } = await makeClient();
      await client.loadNetlist(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              params: { defaultState: 1 },
            },
            {
              id: asComponentId(2),
              typeId: 'io_clock',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
              params: { halfPeriodTicks: 5 },
            },
            {
              id: asComponentId(3),
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
              params: { defaultState: 0 },
            },
            {
              id: asComponentId(4),
              typeId: 'ff_sr',
              inputs: [
                { bitWidth: 1, nodes: [asNodeId(0)] },
                { bitWidth: 1, nodes: [asNodeId(1)] },
                { bitWidth: 1, nodes: [asNodeId(2)] },
              ],
              outputs: [
                { bitWidth: 1, nodes: [asNodeId(3)] },
                { bitWidth: 1, nodes: [asNodeId(4)] },
              ],
              params: {},
            },
          ],
          5,
        ),
        'coldReset',
      );

      await client.stepClockEdge(); // Tick 5: clk=1
      await client.stepTick(); // Tick 6: q=1
      expect(client.readNodeState(asNodeId(3))).toBe(1);

      client.pokeInput(asComponentId(1), 'switch', 0); // S=0
      client.pokeInput(asComponentId(3), 'switch', 1); // R=1
      await client.stepClockEdge(); // Tick 10: clk=0 (falling)
      await client.stepClockEdge(); // Tick 15: clk=1 (rising)
      await client.stepTick(); // Tick 16: q=0
      expect(client.readNodeState(asNodeId(3))).toBe(0);
      expect(client.readNodeState(asNodeId(4))).toBe(1);
    });

    it('T2-P5-FFSR-05: PreserveState preserves q=1 and prev_clk across wiring edits', async () => {
      const { client } = await makeClient();
      const makeNet = (gen: number, withLed: boolean): FlattenedNetlist =>
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              params: { defaultState: 1 },
            },
            {
              id: asComponentId(2),
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
              params: { defaultState: 0 },
            },
            {
              id: asComponentId(3),
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
              params: { defaultState: 0 },
            },
            {
              id: asComponentId(4),
              typeId: 'ff_sr',
              inputs: [
                { bitWidth: 1, nodes: [asNodeId(0)] },
                { bitWidth: 1, nodes: [asNodeId(1)] },
                { bitWidth: 1, nodes: [asNodeId(2)] },
              ],
              outputs: [
                { bitWidth: 1, nodes: [asNodeId(3)] },
                { bitWidth: 1, nodes: [asNodeId(4)] },
              ],
              params: {},
            },
            ...(withLed
              ? [
                  {
                    id: asComponentId(5),
                    typeId: 'io_led' as const,
                    inputs: [{ bitWidth: 1 as const, nodes: [asNodeId(4)] }],
                    outputs: [],
                    params: {},
                  },
                ]
              : []),
          ],
          5,
          gen,
        );

      await client.loadNetlist(makeNet(1, false), 'coldReset');
      client.pokeInput(asComponentId(2), 'switch', 1); // clk=1, S=1, R=0
      await client.stepTick();
      expect(client.readNodeState(asNodeId(3))).toBe(1);

      // Prepare R=1, S=0 while clk stays 1, then hot-reload
      client.pokeInput(asComponentId(1), 'switch', 0);
      client.pokeInput(asComponentId(3), 'switch', 1);
      await client.loadNetlist(makeNet(2, true), 'preserveState');
      expect(client.readNodeState(asNodeId(3))).toBe(1);
      expect(client.readNodeState(asNodeId(4))).toBe(0);
      await client.stepTick();
      expect(client.readNodeState(asNodeId(3))).toBe(1);

      // Lower clk=0, raise clk=1 -> resets to q=0
      client.pokeInput(asComponentId(2), 'switch', 0);
      await client.stepTick();
      client.pokeInput(asComponentId(2), 'switch', 1);
      await client.stepTick();
      expect(client.readNodeState(asNodeId(3))).toBe(0);
      expect(client.readNodeState(asNodeId(4))).toBe(1);
    });
  });

  // =========================================================================
  // 3. ff_jk (COMP-013) — 5 tests
  // =========================================================================
  describe('COMP-013 ff_jk boundaries', () => {
    it('T2-P5-FFJK-01: rapid J=1, K=1 toggle across falling + rising StepClockEdge stepping', async () => {
      const { client } = await makeClient();
      await client.loadNetlist(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              params: { defaultState: 1 },
            },
            {
              id: asComponentId(2),
              typeId: 'io_clock',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
              params: { halfPeriodTicks: 4 },
            },
            {
              id: asComponentId(3),
              typeId: 'ff_jk',
              inputs: [
                { bitWidth: 1, nodes: [asNodeId(0)] },
                { bitWidth: 1, nodes: [asNodeId(1)] },
                { bitWidth: 1, nodes: [asNodeId(0)] },
              ],
              outputs: [
                { bitWidth: 1, nodes: [asNodeId(2)] },
                { bitWidth: 1, nodes: [asNodeId(3)] },
              ],
              params: {},
            },
          ],
          4,
        ),
        'coldReset',
      );

      await client.stepClockEdge(); // Tick 4: rising
      await client.stepTick(); // Tick 5: q=1
      expect(client.readNodeState(asNodeId(2))).toBe(1);

      await client.stepClockEdge(); // Tick 8: falling
      await client.stepTick(); // Tick 9: holds q=1
      expect(client.readNodeState(asNodeId(2))).toBe(1);

      await client.stepClockEdge(); // Tick 12: rising
      await client.stepTick(); // Tick 13: q=0
      expect(client.readNodeState(asNodeId(2))).toBe(0);
      expect(client.readNodeState(asNodeId(3))).toBe(1);

      await client.stepClockEdge(); // Tick 16: falling
      await client.stepClockEdge(); // Tick 20: rising (without intermediate stepTick)
      await client.stepTick(); // Tick 21: q=1
      expect(client.readNodeState(asNodeId(2))).toBe(1);
      expect(client.readNodeState(asNodeId(3))).toBe(0);
    });

    it('T2-P5-FFJK-02: changing J/K while clk=1 steady or on 1->0 falling edge has no effect until rising edge', async () => {
      const h = await makeHarness();
      const swJ = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 0 },
        { params: { defaultState: 1 } },
      );
      const swClk = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 4 },
        { params: { defaultState: 0 } },
      );
      const swK = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 8 },
        { params: { defaultState: 0 } },
      );
      const ff = h.workspace.placeComponent('ff_jk', { x: 8, y: 2 });
      expect(swJ && swClk && swK && ff).toBeTruthy();
      if (!swJ || !swClk || !swK || !ff) return;

      wirePinToPin(h, swJ, 'out', ff, 'j', 4);
      wirePinToPin(h, swClk, 'out', ff, 'clk', 5);
      wirePinToPin(h, swK, 'out', ff, 'k', 6);
      await h.workspace.waitForWorkerSync();

      // Set q=1 on rising edge
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.getComponentPinStates(ff.id).q).toBe(1);

      // Change J=0, K=1 while clk=1 -> holds q=1
      h.workspace.toggleSwitch(swJ.id);
      h.workspace.toggleSwitch(swK.id);
      await runWorkerTicksAndPoll(h, 3);
      expect(h.workspace.getComponentPinStates(ff.id).q).toBe(1);

      // Falling edge clk 1->0 -> holds q=1
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 3);
      expect(h.workspace.getComponentPinStates(ff.id).q).toBe(1);

      // Next rising edge 0->1 -> resets q=0
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.getComponentPinStates(ff.id).q).toBe(0);
      expect(h.workspace.getComponentPinStates(ff.id).q_bar).toBe(1);
    });

    it('T2-P5-FFJK-03: Tick(0) cold load with clk=1, J=1, K=1 toggles 0->1 at Tick(1)', async () => {
      const { client } = await makeClient();
      await client.loadNetlist(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              params: { defaultState: 1 },
            },
            {
              id: asComponentId(2),
              typeId: 'ff_jk',
              inputs: [
                { bitWidth: 1, nodes: [asNodeId(0)] },
                { bitWidth: 1, nodes: [asNodeId(0)] },
                { bitWidth: 1, nodes: [asNodeId(0)] },
              ],
              outputs: [
                { bitWidth: 1, nodes: [asNodeId(1)] },
                { bitWidth: 1, nodes: [asNodeId(2)] },
              ],
              params: {},
            },
          ],
          3,
        ),
        'coldReset',
      );
      expect(client.readNodeState(asNodeId(1))).toBe(0);
      await client.stepTick();
      expect(client.readNodeState(asNodeId(1))).toBe(1);
      expect(client.readNodeState(asNodeId(2))).toBe(0);
    });

    it('T2-P5-FFJK-04: PreserveState preserves q=1, q_bar=0 and prev_clk', async () => {
      const { client } = await makeClient();
      const makeNet = (gen: number, nodeCount: number): FlattenedNetlist =>
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              params: { defaultState: 1 },
            },
            {
              id: asComponentId(2),
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
              params: { defaultState: 0 },
            },
            {
              id: asComponentId(3),
              typeId: 'ff_jk',
              inputs: [
                { bitWidth: 1, nodes: [asNodeId(0)] },
                { bitWidth: 1, nodes: [asNodeId(1)] },
                { bitWidth: 1, nodes: [asNodeId(0)] },
              ],
              outputs: [
                { bitWidth: 1, nodes: [asNodeId(2)] },
                { bitWidth: 1, nodes: [asNodeId(3)] },
              ],
              params: {},
            },
          ],
          nodeCount,
          gen,
        );

      await client.loadNetlist(makeNet(1, 4), 'coldReset');
      client.pokeInput(asComponentId(2), 'switch', 1); // rising edge toggles 0 -> 1
      await client.stepTick();
      expect(client.readNodeState(asNodeId(2))).toBe(1);
      expect(client.readNodeState(asNodeId(3))).toBe(0);

      await client.loadNetlist(makeNet(2, 5), 'preserveState');
      expect(client.readNodeState(asNodeId(2))).toBe(1);
      expect(client.readNodeState(asNodeId(3))).toBe(0);
      await client.stepTick(); // clk stays 1 -> no spurious toggle
      expect(client.readNodeState(asNodeId(2))).toBe(1);

      client.pokeInput(asComponentId(2), 'switch', 0);
      await client.stepTick();
      client.pokeInput(asComponentId(2), 'switch', 1);
      await client.stepTick();
      expect(client.readNodeState(asNodeId(2))).toBe(0);
      expect(client.readNodeState(asNodeId(3))).toBe(1);
    });

    it('T2-P5-FFJK-05: rotation 90/180/270 world bounds and pin connectivity', async () => {
      const desc = getComponentDescriptor('ff_jk');
      expect(desc).toBeDefined();
      if (!desc) return;
      expect(desc.gridWidth).toBe(3);
      expect(desc.gridHeight).toBe(4);

      const expectedDims: Readonly<Record<RotationDeg, readonly [number, number]>> = {
        0: [3, 4],
        90: [4, 3],
        180: [3, 4],
        270: [4, 3],
      };

      for (const rot of [90, 180, 270] as const) {
        const comp = makeComp(1, 'ff_jk', 5, 5, { rotation: rot });
        const [ew, eh] = expectedDims[rot];
        expect(getRotatedFootprint(desc, rot)).toEqual({ gridWidth: ew, gridHeight: eh });
        expect(getComponentWorldBounds(comp)).toEqual({
          minX: 5 * UNIT_PX,
          minY: 5 * UNIT_PX,
          maxX: (5 + ew) * UNIT_PX,
          maxY: (5 + eh) * UNIT_PX,
        });
        const pins = getComponentPinWorldPositions(comp);
        expect(pins.find((p) => p.name === 'j')).toMatchObject(
          expectedRotatedPinPos(comp, 0, 1, 3, 4),
        );
        expect(pins.find((p) => p.name === 'clk')).toMatchObject(
          expectedRotatedPinPos(comp, 0, 2, 3, 4),
        );
        expect(pins.find((p) => p.name === 'k')).toMatchObject(
          expectedRotatedPinPos(comp, 0, 3, 3, 4),
        );
        expect(pins.find((p) => p.name === 'q')).toMatchObject(
          expectedRotatedPinPos(comp, 3, 1, 3, 4),
        );
        expect(pins.find((p) => p.name === 'q_bar')).toMatchObject(
          expectedRotatedPinPos(comp, 3, 3, 3, 4),
        );
      }

      const h = await makeHarness();
      const swJ = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 0 },
        { params: { defaultState: 1 } },
      );
      const swClk = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 4 },
        { params: { defaultState: 0 } },
      );
      const ff180 = h.workspace.placeComponent('ff_jk', { x: 10, y: 8 }, { rotation: 180 });
      expect(swJ && swClk && ff180).toBeTruthy();
      if (!swJ || !swClk || !ff180) return;

      // In 180°, inputs are on East side (x=13): j at (13,11), clk at (13,10)
      wirePinToPin(h, swJ, 'out', ff180, 'j', 15);
      wirePinToPin(h, swClk, 'out', ff180, 'clk', 16);
      await h.workspace.waitForWorkerSync();
      expect(h.workspace.hasCompileErrors).toBe(false);
      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.getComponentPinStates(ff180.id)).toMatchObject({ q: 1, q_bar: 0 });
    });
  });

  // =========================================================================
  // 4. ff_t (COMP-014) — 5 tests
  // =========================================================================
  describe('COMP-014 ff_t boundaries', () => {
    it('T2-P5-FFT-01: falling edge 1->0 with T=1 before StepClockEdge does not toggle, next rising toggles', async () => {
      const { client } = await makeClient();
      await client.loadNetlist(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              params: { defaultState: 1 },
            },
            {
              id: asComponentId(2),
              typeId: 'io_clock',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
              params: { halfPeriodTicks: 6 },
            },
            {
              id: asComponentId(3),
              typeId: 'ff_t',
              inputs: [
                { bitWidth: 1, nodes: [asNodeId(0)] },
                { bitWidth: 1, nodes: [asNodeId(1)] },
              ],
              outputs: [
                { bitWidth: 1, nodes: [asNodeId(2)] },
                { bitWidth: 1, nodes: [asNodeId(3)] },
              ],
              params: {},
            },
          ],
          4,
        ),
        'coldReset',
      );

      await client.stepClockEdge(); // Tick 6: rising
      await client.stepTick(); // Tick 7: q=1
      expect(client.readNodeState(asNodeId(2))).toBe(1);

      await client.stepClockEdge(); // Tick 12: falling
      await client.stepTick(); // Tick 13: must NOT toggle
      expect(client.readNodeState(asNodeId(2))).toBe(1);

      await client.stepClockEdge(); // Tick 18: rising
      await client.stepTick(); // Tick 19: toggles 1 -> 0
      expect(client.readNodeState(asNodeId(2))).toBe(0);
      expect(client.readNodeState(asNodeId(3))).toBe(1);
    });

    it('T2-P5-FFT-02: T glitches 0->1->0 between rising edges leave q unchanged', async () => {
      const h = await makeHarness();
      const swT = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 0 },
        { params: { defaultState: 1 } },
      );
      const swClk = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 4 },
        { params: { defaultState: 0 } },
      );
      const ff = h.workspace.placeComponent('ff_t', { x: 6, y: 1 });
      expect(swT && swClk && ff).toBeTruthy();
      if (!swT || !swClk || !ff) return;

      wirePinToPin(h, swT, 'out', ff, 't', 4);
      wirePinToPin(h, swClk, 'out', ff, 'clk', 5);
      await h.workspace.waitForWorkerSync();

      // Toggle to q=1
      h.workspace.toggleSwitch(swClk.id); // clk=1
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.getComponentPinStates(ff.id).q).toBe(1);

      // Drop T=0, glitch T=1 -> T=0 while clk=1
      h.workspace.toggleSwitch(swT.id); // T=0
      await runWorkerTicksAndPoll(h, 1);
      h.workspace.toggleSwitch(swT.id); // T=1
      await runWorkerTicksAndPoll(h, 1);
      h.workspace.toggleSwitch(swT.id); // T=0
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.getComponentPinStates(ff.id).q).toBe(1);

      // Glitch T=0->1->0 while clk=0 before rising edge
      h.workspace.toggleSwitch(swClk.id); // clk=0
      await runWorkerTicksAndPoll(h, 1);
      h.workspace.toggleSwitch(swT.id); // T=1
      await runWorkerTicksAndPoll(h, 1);
      h.workspace.toggleSwitch(swT.id); // T=0
      await runWorkerTicksAndPoll(h, 1);
      h.workspace.toggleSwitch(swClk.id); // clk=1 rising with T=0
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.getComponentPinStates(ff.id).q).toBe(1);
    });

    it('T2-P5-FFT-03: Tick(0) cold load with clk=1, T=1 toggles 0->1 at Tick(1)', async () => {
      const { client } = await makeClient();
      await client.loadNetlist(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              params: { defaultState: 1 },
            },
            {
              id: asComponentId(2),
              typeId: 'ff_t',
              inputs: [
                { bitWidth: 1, nodes: [asNodeId(0)] },
                { bitWidth: 1, nodes: [asNodeId(0)] },
              ],
              outputs: [
                { bitWidth: 1, nodes: [asNodeId(1)] },
                { bitWidth: 1, nodes: [asNodeId(2)] },
              ],
              params: {},
            },
          ],
          3,
        ),
        'coldReset',
      );
      expect(client.readNodeState(asNodeId(1))).toBe(0);
      await client.stepTick();
      expect(client.readNodeState(asNodeId(1))).toBe(1);
      expect(client.readNodeState(asNodeId(2))).toBe(0);
    });

    it('T2-P5-FFT-04: PreserveState preserves toggled state q=1 across hot-reload', async () => {
      const h = await makeHarness();
      const swT = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 0 },
        { params: { defaultState: 1 } },
      );
      const swClk = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 4 },
        { params: { defaultState: 0 } },
      );
      const ff = h.workspace.placeComponent('ff_t', { x: 6, y: 1 });
      expect(swT && swClk && ff).toBeTruthy();
      if (!swT || !swClk || !ff) return;

      wirePinToPin(h, swT, 'out', ff, 't', 4);
      wirePinToPin(h, swClk, 'out', ff, 'clk', 5);
      await h.workspace.waitForWorkerSync();

      h.workspace.toggleSwitch(swClk.id); // clk=1 -> q=1
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.getComponentPinStates(ff.id).q).toBe(1);

      // Hot-reload via placing an LED wired to q
      const led = h.workspace.placeComponent('io_led', { x: 12, y: 1 });
      expect(led).not.toBeNull();
      if (!led) return;
      wirePinToPin(h, ff, 'q', led, 'in');
      await runWorkerTicksAndPoll(h, 2);
      expect(h.workspace.getComponentPinStates(ff.id)).toMatchObject({ q: 1, q_bar: 0 });
      expect(h.workspace.getLedVisualState(led).level).toBe(1);
    });

    it('T2-P5-FFT-05: ff_t rotated 180 and 270 compiles and simulates identically to 0', async () => {
      const h = await makeHarness();
      const swT = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 0 },
        { params: { defaultState: 1 } },
      );
      const swClk = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 4 },
        { params: { defaultState: 0 } },
      );
      const ff0 = h.workspace.placeComponent('ff_t', { x: 8, y: 10 }, { rotation: 0 });
      const ff180 = h.workspace.placeComponent('ff_t', { x: 16, y: 10 }, { rotation: 180 });
      const ff270 = h.workspace.placeComponent('ff_t', { x: 8, y: 18 }, { rotation: 270 });
      expect(swT && swClk && ff0 && ff180 && ff270).toBeTruthy();
      if (!swT || !swClk || !ff0 || !ff180 || !ff270) return;

      wirePinToPin(h, swT, 'out', ff0, 't', 4);
      wirePinToPin(h, swClk, 'out', ff0, 'clk', 5);
      wirePinToPin(h, swT, 'out', ff180, 't', 21);
      wirePinToPin(h, swClk, 'out', ff180, 'clk', 22);
      const swTOut = getPinPos(swT, 'out');
      const swClkOut = getPinPos(swClk, 'out');
      const ff270T = getPinPos(ff270, 't');
      const ff270Clk = getPinPos(ff270, 'clk');
      h.workspace.commitWireRoute([
        swTOut,
        { x: asGridX(3), y: swTOut.y },
        { x: asGridX(3), y: asGridY(22) },
        { x: ff270T.x, y: asGridY(22) },
        ff270T,
      ]);
      h.workspace.commitWireRoute([
        swClkOut,
        { x: asGridX(6), y: swClkOut.y },
        { x: asGridX(6), y: asGridY(23) },
        { x: ff270Clk.x, y: asGridY(23) },
        ff270Clk,
      ]);
      await h.workspace.waitForWorkerSync();
      expect(h.workspace.hasCompileErrors).toBe(false);

      h.workspace.toggleSwitch(swClk.id); // edge 1 -> q=1
      await runWorkerTicksAndPoll(h, 1);
      for (const ff of [ff0, ff180, ff270]) {
        expect(h.workspace.getComponentPinStates(ff.id)).toMatchObject({ q: 1, q_bar: 0 });
      }

      h.workspace.toggleSwitch(swClk.id); // clk=0
      await runWorkerTicksAndPoll(h, 1);
      h.workspace.toggleSwitch(swClk.id); // edge 2 -> q=0
      await runWorkerTicksAndPoll(h, 1);
      for (const ff of [ff0, ff180, ff270]) {
        expect(h.workspace.getComponentPinStates(ff.id)).toMatchObject({ q: 0, q_bar: 1 });
      }
    });
  });

  // =========================================================================
  // 5. seq_latch_8 (COMP-015) — 5 tests
  // =========================================================================
  describe('COMP-015 seq_latch_8 boundaries', () => {
    it('T2-P5-LATCH8-01: unwired en defaults to 0, holding 0x00 even when d0..d7 toggle', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent(
        'io_input_8',
        { x: 0, y: 0 },
        { params: { value: 0xa5, radix: 'hex' } },
      );
      const latch = h.workspace.placeComponent('seq_latch_8', { x: 10, y: 0 });
      expect(inp && latch).toBeTruthy();
      if (!inp || !latch) return;

      wirePinGroup(h, inp, OUT_PINS, latch, D_PINS);
      await h.workspace.waitForWorkerSync();

      await runWorkerTicksAndPoll(h, 3);
      expect(readPinByte(h, latch, Q_PINS)).toBe(0x00);

      h.workspace.pokeByteInput(inp.id, 0xff);
      await runWorkerTicksAndPoll(h, 3);
      expect(readPinByte(h, latch, Q_PINS)).toBe(0x00);
    });

    it('T2-P5-LATCH8-02: boundary byte values 0x00, 0xFF, 0x80, 0x01 captured cleanly when en=1', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent(
        'io_input_8',
        { x: 0, y: 0 },
        { params: { value: 0x00 } },
      );
      const swEn = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 10 },
        { params: { defaultState: 1 } },
      );
      const latch = h.workspace.placeComponent('seq_latch_8', { x: 10, y: 0 });
      expect(inp && swEn && latch).toBeTruthy();
      if (!inp || !swEn || !latch) return;

      wirePinGroup(h, inp, OUT_PINS, latch, D_PINS);
      wirePinToPin(h, swEn, 'out', latch, 'en', 8);
      await h.workspace.waitForWorkerSync();

      for (const byteVal of [0xff, 0x80, 0x01, 0x00]) {
        h.workspace.pokeByteInput(inp.id, byteVal);
        await runWorkerTicksAndPoll(h, 1);
        expect(readPinByte(h, latch, Q_PINS)).toBe(byteVal);
      }
      // Verify LSB vs MSB pin mapping explicitly for 0x80 and 0x01
      h.workspace.pokeByteInput(inp.id, 0x80);
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.getComponentPinStates(latch.id)).toMatchObject({
        q0: 0,
        q6: 0,
        q7: 1,
      });
      h.workspace.pokeByteInput(inp.id, 0x01);
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.getComponentPinStates(latch.id)).toMatchObject({
        q0: 1,
        q1: 0,
        q7: 0,
      });
    });

    it('T2-P5-LATCH8-03: narrow 1-tick en=1 pulse captures d and holds when en drops to 0', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent(
        'io_input_8',
        { x: 0, y: 0 },
        { params: { value: 0x5a } },
      );
      const swEn = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 10 },
        { params: { defaultState: 0 } },
      );
      const latch = h.workspace.placeComponent('seq_latch_8', { x: 10, y: 0 });
      expect(inp && swEn && latch).toBeTruthy();
      if (!inp || !swEn || !latch) return;

      wirePinGroup(h, inp, OUT_PINS, latch, D_PINS);
      wirePinToPin(h, swEn, 'out', latch, 'en', 8);
      await h.workspace.waitForWorkerSync();

      // Enable for 1 tick -> captures 0x5A
      h.workspace.toggleSwitch(swEn.id); // en=1
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, latch, Q_PINS)).toBe(0x5a);

      // Drop en=0 and change d=0xC3 simultaneously -> holds 0x5A
      h.workspace.toggleSwitch(swEn.id); // en=0
      h.workspace.pokeByteInput(inp.id, 0xc3);
      await runWorkerTicksAndPoll(h, 3);
      expect(readPinByte(h, latch, Q_PINS)).toBe(0x5a);
    });

    it('T2-P5-LATCH8-04: PreserveState preserves stored_value while en=0 across rewiring', async () => {
      const { client } = await makeClient();
      const dNodes = [0, 1, 2, 3, 4, 5, 6, 7];
      const makeLatchNet = (dVal: number, enDefault: LogicLevel, gen: number): FlattenedNetlist =>
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_input_8',
              inputs: [],
              outputs: dNodes.map((n) => ({ bitWidth: 1 as const, nodes: [asNodeId(n)] })),
              params: { value: dVal },
            },
            {
              id: asComponentId(2),
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(8)] }],
              params: { defaultState: enDefault },
            },
            {
              id: asComponentId(3),
              typeId: 'seq_latch_8',
              inputs: [
                ...dNodes.map((n) => ({ bitWidth: 1 as const, nodes: [asNodeId(n)] })),
                { bitWidth: 1, nodes: [asNodeId(8)] },
              ],
              outputs: Array.from({ length: 8 }, (_, i) => ({
                bitWidth: 1 as const,
                nodes: [asNodeId(9 + i)],
              })),
              params: {},
            },
          ],
          17,
          gen,
        );

      await client.loadNetlist(makeLatchNet(0x6d, 1, 1), 'coldReset');
      await client.stepTick();
      expect(readClientByte(client, 9)).toBe(0x6d);

      // Disable en=0, then hot-reload with completely different input d=0xFF while en=0
      client.pokeInput(asComponentId(2), 'switch', 0);
      await client.stepTick();
      await client.loadNetlist(makeLatchNet(0xff, 0, 2), 'preserveState');
      expect(readClientByte(client, 9)).toBe(0x6d);
      await client.stepTick();
      expect(readClientByte(client, 9)).toBe(0x6d);
    });

    it('T2-P5-LATCH8-05: rotation 90/270 flips 4x11 footprint to 11x4 and compiles LSB-first pins', async () => {
      const desc = getComponentDescriptor('seq_latch_8');
      expect(desc).toBeDefined();
      if (!desc) return;
      expect(desc.gridWidth).toBe(4);
      expect(desc.gridHeight).toBe(11);

      for (const rot of [90, 270] as const) {
        expect(getRotatedFootprint(desc, rot)).toEqual({ gridWidth: 11, gridHeight: 4 });
        const comp = makeComp(1, 'seq_latch_8', 2, 2, { rotation: rot });
        const pins = getComponentPinWorldPositions(comp);
        expect(pins.find((p) => p.name === 'd0')).toMatchObject(
          expectedRotatedPinPos(comp, 0, 1, 4, 11),
        );
        expect(pins.find((p) => p.name === 'd7')).toMatchObject(
          expectedRotatedPinPos(comp, 0, 8, 4, 11),
        );
        expect(pins.find((p) => p.name === 'en')).toMatchObject(
          expectedRotatedPinPos(comp, 0, 10, 4, 11),
        );
        expect(pins.find((p) => p.name === 'q0')).toMatchObject(
          expectedRotatedPinPos(comp, 4, 1, 4, 11),
        );
        expect(pins.find((p) => p.name === 'q7')).toMatchObject(
          expectedRotatedPinPos(comp, 4, 8, 4, 11),
        );
      }

      const h = await makeHarness();
      const inp = h.workspace.placeComponent(
        'io_input_8',
        { x: 0, y: 10 },
        { params: { value: 0xa5 } },
      );
      const swEn = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 22 },
        { params: { defaultState: 1 } },
      );
      const latch90 = h.workspace.placeComponent('seq_latch_8', { x: 20, y: 2 }, { rotation: 90 });
      expect(inp && swEn && latch90).toBeTruthy();
      if (!inp || !swEn || !latch90) return;

      // Route each bit on its own distinct laneX (6..13) and laneY (-1..-8) above latch90
      for (let i = 0; i < 8; i++) {
        const outP = getPinPos(inp, `out${i}`);
        const dP = getPinPos(latch90, `d${i}`);
        const laneX = asGridX(6 + i);
        const laneY = asGridY(-1 - i);
        h.workspace.commitWireRoute([
          outP,
          { x: laneX, y: outP.y },
          { x: laneX, y: laneY },
          { x: dP.x, y: laneY },
          dP,
        ]);
      }
      const enP = getPinPos(latch90, 'en');
      const swP = getPinPos(swEn, 'out');
      h.workspace.commitWireRoute([
        swP,
        { x: asGridX(3), y: swP.y },
        { x: asGridX(3), y: asGridY(-9) },
        { x: enP.x, y: asGridY(-9) },
        enP,
      ]);

      await h.workspace.waitForWorkerSync();
      expect(h.workspace.hasCompileErrors).toBe(false);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, latch90, Q_PINS)).toBe(0xa5);
    });
  });

  // =========================================================================
  // 6. seq_counter_8 (COMP-016) — 6 tests
  // =========================================================================
  describe('COMP-016 seq_counter_8 boundaries', () => {
    it('T2-P5-CTR8-01: mod-256 wraparound 254 -> 255 (0xFF) -> 0 (0x00) -> 1 (0x01)', async () => {
      const { client } = await makeClient();
      await client.loadNetlist(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_clock',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              params: { halfPeriodTicks: 1 },
            },
            {
              id: asComponentId(2),
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
              params: { defaultState: 0 },
            },
            {
              id: asComponentId(3),
              typeId: 'seq_counter_8',
              inputs: [
                { bitWidth: 1, nodes: [asNodeId(0)] },
                { bitWidth: 1, nodes: [asNodeId(1)] },
              ],
              outputs: Array.from({ length: 8 }, (_, i) => ({
                bitWidth: 1 as const,
                nodes: [asNodeId(2 + i)],
              })),
              params: {},
            },
          ],
          10,
        ),
        'coldReset',
      );

      // With halfPeriodTicks=1: Tick(2k) has count = k % 256
      for (let t = 0; t < 254 * 2; t++) {
        await client.stepTick();
      }
      expect(readClientByte(client, 2)).toBe(254);

      await client.stepTick();
      await client.stepTick();
      expect(readClientByte(client, 2)).toBe(255);

      await client.stepTick();
      await client.stepTick();
      expect(readClientByte(client, 2)).toBe(0);

      await client.stepTick();
      await client.stepTick();
      expect(readClientByte(client, 2)).toBe(1);
    });

    it('T2-P5-CTR8-02: async rst=1 overrides simultaneous rising clk edge', async () => {
      const h = await makeHarness();
      const swClk = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 0 },
        { params: { defaultState: 0 } },
      );
      const swRst = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 4 },
        { params: { defaultState: 0 } },
      );
      const ctr = h.workspace.placeComponent('seq_counter_8', { x: 8, y: 0 });
      expect(swClk && swRst && ctr).toBeTruthy();
      if (!swClk || !swRst || !ctr) return;

      wirePinToPin(h, swClk, 'out', ctr, 'clk', 4);
      wirePinToPin(h, swRst, 'out', ctr, 'rst', 5);
      await h.workspace.waitForWorkerSync();

      // Count up to 3
      for (let i = 0; i < 3; i++) {
        h.workspace.toggleSwitch(swClk.id); // 1
        await runWorkerTicksAndPoll(h, 1);
        h.workspace.toggleSwitch(swClk.id); // 0
        await runWorkerTicksAndPoll(h, 1);
      }
      expect(readPinByte(h, ctr, Q_PINS)).toBe(3);

      // Simultaneous rising clk (0->1) AND rst (0->1) -> rst wins -> 0
      h.workspace.toggleSwitch(swClk.id);
      h.workspace.toggleSwitch(swRst.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, ctr, Q_PINS)).toBe(0);
    });

    it('T2-P5-CTR8-03: releasing rst (1->0) while clk stays 1 does NOT trigger spurious increment', async () => {
      const h = await makeHarness();
      const swClk = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 0 },
        { params: { defaultState: 0 } },
      );
      const swRst = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 4 },
        { params: { defaultState: 0 } },
      );
      const ctr = h.workspace.placeComponent('seq_counter_8', { x: 8, y: 0 });
      expect(swClk && swRst && ctr).toBeTruthy();
      if (!swClk || !swRst || !ctr) return;

      wirePinToPin(h, swClk, 'out', ctr, 'clk', 4);
      wirePinToPin(h, swRst, 'out', ctr, 'rst', 5);
      await h.workspace.waitForWorkerSync();

      // Increment to 2
      for (let i = 0; i < 2; i++) {
        h.workspace.toggleSwitch(swClk.id);
        await runWorkerTicksAndPoll(h, 1);
        h.workspace.toggleSwitch(swClk.id);
        await runWorkerTicksAndPoll(h, 1);
      }
      expect(readPinByte(h, ctr, Q_PINS)).toBe(2);

      // Assert rst=1 and clk=1 together
      h.workspace.toggleSwitch(swRst.id); // rst=1
      h.workspace.toggleSwitch(swClk.id); // clk=1
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, ctr, Q_PINS)).toBe(0);

      // Release rst=0 while clk remains 1 -> prev_clk was updated to 1, so NO increment
      h.workspace.toggleSwitch(swRst.id); // rst=0
      await runWorkerTicksAndPoll(h, 4);
      expect(readPinByte(h, ctr, Q_PINS)).toBe(0);

      // Next real rising edge increments to 1
      h.workspace.toggleSwitch(swClk.id); // clk=0
      await runWorkerTicksAndPoll(h, 1);
      h.workspace.toggleSwitch(swClk.id); // clk=1
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, ctr, Q_PINS)).toBe(1);
    });

    it('T2-P5-CTR8-04: Tick(0) cold load clk=1,rst=0 increments to 1; clk=1,rst=1 stays 0 and tracks prev_clk=1', async () => {
      // Part A: clk=1, rst=0 -> 1 at Tick(1)
      {
        const { client } = await makeClient();
        await client.loadNetlist(
          makeRawNetlist(
            [
              {
                id: asComponentId(1),
                typeId: 'io_switch',
                inputs: [],
                outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
                params: { defaultState: 1 },
              },
              {
                id: asComponentId(2),
                typeId: 'io_switch',
                inputs: [],
                outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
                params: { defaultState: 0 },
              },
              {
                id: asComponentId(3),
                typeId: 'seq_counter_8',
                inputs: [
                  { bitWidth: 1, nodes: [asNodeId(0)] },
                  { bitWidth: 1, nodes: [asNodeId(1)] },
                ],
                outputs: Array.from({ length: 8 }, (_, i) => ({
                  bitWidth: 1 as const,
                  nodes: [asNodeId(2 + i)],
                })),
                params: {},
              },
            ],
            10,
          ),
          'coldReset',
        );
        expect(readClientByte(client, 2)).toBe(0);
        await client.stepTick();
        expect(readClientByte(client, 2)).toBe(1);
      }

      // Part B: clk=1, rst=1 -> stays 0 and tracks prev_clk=1
      {
        const { client } = await makeClient();
        await client.loadNetlist(
          makeRawNetlist(
            [
              {
                id: asComponentId(1),
                typeId: 'io_switch',
                inputs: [],
                outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
                params: { defaultState: 1 },
              },
              {
                id: asComponentId(2),
                typeId: 'io_switch',
                inputs: [],
                outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
                params: { defaultState: 1 },
              },
              {
                id: asComponentId(3),
                typeId: 'seq_counter_8',
                inputs: [
                  { bitWidth: 1, nodes: [asNodeId(0)] },
                  { bitWidth: 1, nodes: [asNodeId(1)] },
                ],
                outputs: Array.from({ length: 8 }, (_, i) => ({
                  bitWidth: 1 as const,
                  nodes: [asNodeId(2 + i)],
                })),
                params: {},
              },
            ],
            10,
          ),
          'coldReset',
        );
        await client.stepTick();
        expect(readClientByte(client, 2)).toBe(0);

        client.pokeInput(asComponentId(2), 'switch', 0); // release rst while clk=1
        await client.stepTick();
        await client.stepTick();
        expect(readClientByte(client, 2)).toBe(0);
      }
    });

    it('T2-P5-CTR8-05: falling-edge StepClockEdge curr_clk!=prev_clk guard preserves next rising increment', async () => {
      const { client } = await makeClient();
      const netlist = makeRawNetlist(
        [
          {
            id: asComponentId(1),
            typeId: 'io_clock',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
            params: { halfPeriodTicks: 10 },
          },
          {
            id: asComponentId(2),
            typeId: 'io_switch',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
            params: { defaultState: 0 },
          },
          {
            id: asComponentId(3),
            typeId: 'seq_counter_8',
            inputs: [
              { bitWidth: 1, nodes: [asNodeId(0)] },
              { bitWidth: 1, nodes: [asNodeId(1)] },
            ],
            outputs: Array.from({ length: 8 }, (_, i) => ({
              bitWidth: 1 as const,
              nodes: [asNodeId(2 + i)],
            })),
            params: {},
          },
        ],
        10,
      );
      await client.loadNetlist(netlist, 'coldReset');

      await client.stepClockEdge(); // Tick 10: clk=1
      await client.stepTick(); // Tick 11: count=1
      expect(readClientByte(client, 2)).toBe(1);

      await client.stepClockEdge(); // Tick 20: falling clk=0
      await client.stepClockEdge(); // Tick 30: rising clk=1 (after prev_clk=0 update at Tick 21)
      await client.stepTick(); // Tick 31: count=2
      expect(readClientByte(client, 2)).toBe(2);

      await client.stepClockEdge(); // Tick 40: falling
      await client.stepClockEdge(); // Tick 50: rising
      await client.stepTick(); // Tick 51: count=3
      expect(readClientByte(client, 2)).toBe(3);

      // Verify MockSimBackend parity
      const mock: SimBackend = new MockSimBackend();
      mock.loadNetlist(JSON.stringify(netlist), 'coldReset', [], 16);
      mock.stepClockEdge(100n);
      mock.stepSingleTick();
      mock.stepClockEdge(100n);
      mock.stepClockEdge(100n);
      mock.stepSingleTick();
      const mockNodes = new Uint8Array(10);
      mock.copyNodeStatesTo(mockNodes);
      let mockByte = 0;
      for (let i = 0; i < 8; i++) {
        if (mockNodes[2 + i] === 1) mockByte |= 1 << i;
      }
      expect(mockByte).toBe(2);
    });

    it('T2-P5-CTR8-06: PreserveState preserves mid-run counter value (42) across unrelated edit', async () => {
      const h = await makeHarness();
      const swClk = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 0 },
        { params: { defaultState: 0 } },
      );
      const ctr = h.workspace.placeComponent('seq_counter_8', { x: 8, y: 0 });
      expect(swClk && ctr).toBeTruthy();
      if (!swClk || !ctr) return;

      wirePinToPin(h, swClk, 'out', ctr, 'clk', 4);
      await h.workspace.waitForWorkerSync();

      for (let i = 0; i < 42; i++) {
        h.workspace.toggleSwitch(swClk.id);
        await h.workspace.stepTick();
        h.workspace.toggleSwitch(swClk.id);
        await h.workspace.stepTick();
      }
      h.workspace.pollTelemetryNow();
      expect(readPinByte(h, ctr, Q_PINS)).toBe(42);

      // Unrelated edit triggers PreserveState reload
      const scope = h.workspace.placeComponent('io_scope_8', { x: 18, y: 0 });
      expect(scope).not.toBeNull();
      if (!scope) return;
      wirePinGroup(h, ctr, Q_PINS, scope, IN_PINS);
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      expect(readPinByte(h, ctr, Q_PINS)).toBe(42);

      h.workspace.toggleSwitch(swClk.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, ctr, Q_PINS)).toBe(43);
      expect(readPinByte(h, scope, IN_PINS)).toBe(43);
    });
  });

  // =========================================================================
  // 7. arith_adder_8 (COMP-017) — 5 tests
  // =========================================================================
  describe('COMP-017 arith_adder_8 boundaries', () => {
    it('T2-P5-ADD8-01: zero boundary 0+0+0=0x00,cout=0 and 0+0+1=0x01,cout=0', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent(
        'io_input_8',
        { x: 0, y: 0 },
        { params: { value: 0 } },
      );
      const inB = h.workspace.placeComponent(
        'io_input_8',
        { x: 0, y: 10 },
        { params: { value: 0 } },
      );
      const swCin = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 20 },
        { params: { defaultState: 0 } },
      );
      const adder = h.workspace.placeComponent('arith_adder_8', { x: 16, y: 0 });
      expect(inA && inB && swCin && adder).toBeTruthy();
      if (!inA || !inB || !swCin || !adder) return;

      wirePinGroup(h, inA, OUT_PINS, adder, A_PINS, 6);
      wirePinGroup(h, inB, OUT_PINS, adder, B_PINS, 7);
      wirePinToPin(h, swCin, 'out', adder, 'cin', 15);
      await h.workspace.waitForWorkerSync();

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, adder, SUM_PINS)).toBe(0x00);
      expect(h.workspace.getComponentPinStates(adder.id).cout).toBe(0);

      h.workspace.toggleSwitch(swCin.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, adder, SUM_PINS)).toBe(0x01);
      expect(h.workspace.getComponentPinStates(adder.id).cout).toBe(0);
    });

    it('T2-P5-ADD8-02: exact 8-bit overflow 255+1+0=0x00,cout=1 and 255+0+1=0x00,cout=1', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent(
        'io_input_8',
        { x: 0, y: 0 },
        { params: { value: 255 } },
      );
      const inB = h.workspace.placeComponent(
        'io_input_8',
        { x: 0, y: 10 },
        { params: { value: 1 } },
      );
      const swCin = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 20 },
        { params: { defaultState: 0 } },
      );
      const adder = h.workspace.placeComponent('arith_adder_8', { x: 16, y: 0 });
      expect(inA && inB && swCin && adder).toBeTruthy();
      if (!inA || !inB || !swCin || !adder) return;

      wirePinGroup(h, inA, OUT_PINS, adder, A_PINS, 6);
      wirePinGroup(h, inB, OUT_PINS, adder, B_PINS, 7);
      wirePinToPin(h, swCin, 'out', adder, 'cin', 15);
      await h.workspace.waitForWorkerSync();

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, adder, SUM_PINS)).toBe(0x00);
      expect(h.workspace.getComponentPinStates(adder.id).cout).toBe(1);

      h.workspace.pokeByteInput(inB.id, 0);
      h.workspace.toggleSwitch(swCin.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, adder, SUM_PINS)).toBe(0x00);
      expect(h.workspace.getComponentPinStates(adder.id).cout).toBe(1);
    });

    it('T2-P5-ADD8-03: maximum input boundary 255+255+1=511 -> sum=0xFF, cout=1', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent(
        'io_input_8',
        { x: 0, y: 0 },
        { params: { value: 255 } },
      );
      const inB = h.workspace.placeComponent(
        'io_input_8',
        { x: 0, y: 10 },
        { params: { value: 255 } },
      );
      const swCin = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 20 },
        { params: { defaultState: 1 } },
      );
      const adder = h.workspace.placeComponent('arith_adder_8', { x: 16, y: 0 });
      expect(inA && inB && swCin && adder).toBeTruthy();
      if (!inA || !inB || !swCin || !adder) return;

      wirePinGroup(h, inA, OUT_PINS, adder, A_PINS, 6);
      wirePinGroup(h, inB, OUT_PINS, adder, B_PINS, 7);
      wirePinToPin(h, swCin, 'out', adder, 'cin', 15);
      await h.workspace.waitForWorkerSync();

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, adder, SUM_PINS)).toBe(0xff);
      expect(h.workspace.getComponentPinStates(adder.id).cout).toBe(1);
    });

    it('T2-P5-ADD8-04: MSB carry boundary 128+128+0=0x00,cout=1 and 127+127+1=0xFF,cout=0', async () => {
      const h = await makeHarness();
      const inA = h.workspace.placeComponent(
        'io_input_8',
        { x: 0, y: 0 },
        { params: { value: 128 } },
      );
      const inB = h.workspace.placeComponent(
        'io_input_8',
        { x: 0, y: 10 },
        { params: { value: 128 } },
      );
      const swCin = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 20 },
        { params: { defaultState: 0 } },
      );
      const adder = h.workspace.placeComponent('arith_adder_8', { x: 16, y: 0 });
      expect(inA && inB && swCin && adder).toBeTruthy();
      if (!inA || !inB || !swCin || !adder) return;

      wirePinGroup(h, inA, OUT_PINS, adder, A_PINS, 6);
      wirePinGroup(h, inB, OUT_PINS, adder, B_PINS, 7);
      wirePinToPin(h, swCin, 'out', adder, 'cin', 15);
      await h.workspace.waitForWorkerSync();

      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, adder, SUM_PINS)).toBe(0x00);
      expect(h.workspace.getComponentPinStates(adder.id).cout).toBe(1);

      h.workspace.pokeByteInput(inA.id, 127);
      h.workspace.pokeByteInput(inB.id, 127);
      h.workspace.toggleSwitch(swCin.id); // cin=1
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, adder, SUM_PINS)).toBe(0xff);
      expect(h.workspace.getComponentPinStates(adder.id).cout).toBe(0);
    });

    it('T2-P5-ADD8-05: unwired inputs default to 0 (sum=A, cout=0) and 90-deg rotation (5x20 -> 20x5)', async () => {
      const desc = getComponentDescriptor('arith_adder_8');
      expect(desc).toBeDefined();
      if (!desc) return;
      expect(getRotatedFootprint(desc, 90)).toEqual({ gridWidth: 20, gridHeight: 5 });

      const adderRotComp = makeComp(1, 'arith_adder_8', 2, 2, { rotation: 90 });
      const rotPins = getComponentPinWorldPositions(adderRotComp);
      expect(rotPins.find((p) => p.name === 'a0')).toMatchObject(
        expectedRotatedPinPos(adderRotComp, 0, 1, 5, 20),
      );
      expect(rotPins.find((p) => p.name === 'cin')).toMatchObject(
        expectedRotatedPinPos(adderRotComp, 0, 19, 5, 20),
      );
      expect(rotPins.find((p) => p.name === 'cout')).toMatchObject(
        expectedRotatedPinPos(adderRotComp, 5, 15, 5, 20),
      );

      // Part A: unwired B and cin -> sum=A, cout=0
      const h = await makeHarness();
      const inA = h.workspace.placeComponent(
        'io_input_8',
        { x: 0, y: 0 },
        { params: { value: 0x5a } },
      );
      const adder = h.workspace.placeComponent('arith_adder_8', { x: 8, y: 0 });
      expect(inA && adder).toBeTruthy();
      if (!inA || !adder) return;

      wirePinGroup(h, inA, OUT_PINS, adder, A_PINS);
      await h.workspace.waitForWorkerSync();
      await runWorkerTicksAndPoll(h, 1);
      expect(readPinByte(h, adder, SUM_PINS)).toBe(0x5a);
      expect(h.workspace.getComponentPinStates(adder.id).cout).toBe(0);

      // Part B: 90-deg rotated adder in WorkspaceLogic
      const h2 = await makeHarness();
      const rotA = h2.workspace.placeComponent(
        'io_input_8',
        { x: 0, y: 10 },
        { params: { value: 0x30 } },
      );
      const rotB = h2.workspace.placeComponent(
        'io_input_8',
        { x: 0, y: 20 },
        { params: { value: 0x12 } },
      );
      const rotCin = h2.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 30 },
        { params: { defaultState: 1 } },
      );
      const rotAdder = h2.workspace.placeComponent(
        'arith_adder_8',
        { x: 30, y: 2 },
        { rotation: 90 },
      );
      expect(rotA && rotB && rotCin && rotAdder).toBeTruthy();
      if (!rotA || !rotB || !rotCin || !rotAdder) return;

      for (let i = 0; i < 8; i++) {
        const aOut = getPinPos(rotA, `out${i}`);
        const aIn = getPinPos(rotAdder, `a${i}`);
        const lane = asGridX(6 + i);
        const laneY = asGridY(-1 - i);
        h2.workspace.commitWireRoute([
          aOut,
          { x: lane, y: aOut.y },
          { x: lane, y: laneY },
          { x: aIn.x, y: laneY },
          aIn,
        ]);
      }
      for (let i = 0; i < 8; i++) {
        const bOut = getPinPos(rotB, `out${i}`);
        const bIn = getPinPos(rotAdder, `b${i}`);
        const lane = asGridX(15 + i);
        const laneY = asGridY(-9 - i);
        h2.workspace.commitWireRoute([
          bOut,
          { x: lane, y: bOut.y },
          { x: lane, y: laneY },
          { x: bIn.x, y: laneY },
          bIn,
        ]);
      }
      const cinOut = getPinPos(rotCin, 'out');
      const cinIn = getPinPos(rotAdder, 'cin');
      h2.workspace.commitWireRoute([
        cinOut,
        { x: asGridX(24), y: cinOut.y },
        { x: asGridX(24), y: asGridY(-17) },
        { x: cinIn.x, y: asGridY(-17) },
        cinIn,
      ]);

      await h2.workspace.waitForWorkerSync();
      expect(h2.workspace.hasCompileErrors).toBe(false);
      await runWorkerTicksAndPoll(h2, 1);
      expect(readPinByte(h2, rotAdder, SUM_PINS)).toBe(0x43);
      expect(h2.workspace.getComponentPinStates(rotAdder.id).cout).toBe(0);
    });
  });

  // =========================================================================
  // 8. io_input_8 (COMP-018) — 8 tests
  // =========================================================================
  describe('COMP-018 io_input_8 boundaries', () => {
    it('T2-P5-IN8-01: boundary values 0 (0x00) and 255 (0xFF) in params.value and live pokes', async () => {
      const h = await makeHarness();
      const inp0 = h.workspace.placeComponent(
        'io_input_8',
        { x: 0, y: 0 },
        { params: { value: 0 } },
      );
      const inp255 = h.workspace.placeComponent(
        'io_input_8',
        { x: 8, y: 0 },
        { params: { value: 255 } },
      );
      expect(inp0 && inp255).toBeTruthy();
      if (!inp0 || !inp255) return;

      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      expect(readPinByte(h, inp0, OUT_PINS)).toBe(0x00);
      expect(readPinByte(h, inp255, OUT_PINS)).toBe(0xff);

      h.workspace.pokeByteInput(inp0.id, 255);
      h.workspace.pokeByteInput(inp255.id, 0);
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      expect(readPinByte(h, inp0, OUT_PINS)).toBe(0xff);
      expect(readPinByte(h, inp255, OUT_PINS)).toBe(0x00);
    });

    it('T2-P5-IN8-02: wraparound pokes: inc at 255 -> 0 and dec at 0 -> 255', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent(
        'io_input_8',
        { x: 0, y: 0 },
        { params: { value: 255 } },
      );
      expect(inp).not.toBeNull();
      if (!inp) return;

      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      expect(readPinByte(h, inp, OUT_PINS)).toBe(255);

      h.workspace.stepByteInput(inp.id, 1);
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      expect(readPinByte(h, inp, OUT_PINS)).toBe(0);

      h.workspace.stepByteInput(inp.id, -1);
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      expect(readPinByte(h, inp, OUT_PINS)).toBe(255);

      // Verify controller zone clicks emit poke-byte-input with wraparound
      const ctrl = createCanvasInteractionController(
        makeInteractionCtx({
          schematic: {
            components: [makeComp(1, 'io_input_8', 2, 2, { params: { value: 255, radix: 'dec' } })],
            wires: [],
          },
        }),
      );
      const zones = getInnerActuatorZones(
        makeComp(1, 'io_input_8', 2, 2, { params: { value: 255, radix: 'dec' } }),
      );
      const incZone = zones.find((z) => z.id === 'input8-inc');
      const decZone = zones.find((z) => z.id === 'input8-dec');
      expect(incZone && decZone).toBeTruthy();
      if (!incZone || !decZone) return;

      const incEff = ctrl.handlePointerDown({
        pointerId: 1,
        button: 0,
        screenX: (incZone.zone.bounds.minX + incZone.zone.bounds.maxX) / 2,
        screenY: (incZone.zone.bounds.minY + incZone.zone.bounds.maxY) / 2,
      });
      const decEff = ctrl.handlePointerDown({
        pointerId: 2,
        button: 0,
        screenX: (decZone.zone.bounds.minX + decZone.zone.bounds.maxX) / 2,
        screenY: (decZone.zone.bounds.minY + decZone.zone.bounds.maxY) / 2,
      });
      expect(incEff).toEqual([{ type: 'step-byte-input', componentId: 1, delta: 1 }]);
      expect(decEff).toEqual([{ type: 'step-byte-input', componentId: 1, delta: -1 }]);
    });

    it('T2-P5-IN8-03: Paused poke updates out0..out7 at current_tick without advancing tick, queuing fanout for stepTick', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent(
        'io_input_8',
        { x: 0, y: 0 },
        { params: { value: 10 } },
      );
      const inB = h.workspace.placeComponent(
        'io_input_8',
        { x: 0, y: 10 },
        { params: { value: 5 } },
      );
      const adder = h.workspace.placeComponent('arith_adder_8', { x: 16, y: 0 });
      expect(inp && inB && adder).toBeTruthy();
      if (!inp || !inB || !adder) return;

      wirePinGroup(h, inp, OUT_PINS, adder, A_PINS, 6);
      wirePinGroup(h, inB, OUT_PINS, adder, B_PINS, 7);
      await h.workspace.waitForWorkerSync();

      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.telemetry.tick).toBe(1n);
      expect(readPinByte(h, adder, SUM_PINS)).toBe(15);

      // Paused poke: out0..out7 update immediately at Tick(1), tickCount stays 1n, adder still 15
      h.workspace.stepByteInput(inp.id, 1);
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.tick).toBe(1n);
      expect(readPinByte(h, inp, OUT_PINS)).toBe(11);
      expect(readPinByte(h, adder, SUM_PINS)).toBe(15);

      // Next stepTick advances to Tick(2) and propagates queued fanout
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.telemetry.tick).toBe(2n);
      expect(readPinByte(h, adder, SUM_PINS)).toBe(16);
    });

    it('T2-P5-IN8-04: PreserveState 3-branch rule: Tick(0) pre-actuation uses default; post-actuation & Tick>0 keep poked value; Inspector value edit updates both', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent(
        'io_input_8',
        { x: 0, y: 0 },
        { params: { value: 10 } },
      );
      expect(inp).not.toBeNull();
      if (!inp) return;
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.tick).toBe(0n);
      expect(readPinByte(h, inp, OUT_PINS)).toBe(10);

      // Branch (c): !old.has_been_actuated && current_tick == Tick(0) -> keeps default_value (10) on unrelated edit
      h.workspace.placeComponent('io_led', { x: 10, y: 0 });
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.tick).toBe(0n);
      expect(readPinByte(h, inp, OUT_PINS)).toBe(10);

      // Poke live value 10 -> 11 at Tick(0) (sets has_been_actuated = true)
      h.workspace.stepByteInput(inp.id, 1);
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.tick).toBe(0n);
      expect(readPinByte(h, inp, OUT_PINS)).toBe(11);

      // Branch (a) at Tick(0): old.has_been_actuated -> unrelated edit preserves poked live value 11
      h.workspace.placeComponent('io_led', { x: 10, y: 4 });
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.tick).toBe(0n);
      expect(readPinByte(h, inp, OUT_PINS)).toBe(11);

      // Branch (a) at Tick(1): unrelated edit still preserves poked live value 11
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.telemetry.tick).toBe(1n);
      h.workspace.placeComponent('io_led', { x: 10, y: 8 });
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      expect(readPinByte(h, inp, OUT_PINS)).toBe(11);

      // Branch (b): Inspector params.value edit (10 -> 42) updates both default_value & current_value immediately
      h.workspace.updateComponentProps(inp.id, { params: { value: 42 } });
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      expect(readPinByte(h, inp, OUT_PINS)).toBe(42);

      // Reset keeps new default_value 42
      await h.workspace.reset();
      h.workspace.pollTelemetryNow();
      expect(readPinByte(h, inp, OUT_PINS)).toBe(42);
    });

    it('T2-P5-IN8-05: invalid params.value (-1, 256, 1.5, NaN, "42") rejected by compiler, MockSimEngine, WasmSimBackend, codec, and Inspector', async () => {
      const invalidValues: readonly unknown[] = [-1, 256, 1.5, Number.NaN, '42'];
      const wasmBackend = await createDefaultSimBackend();
      const mockBackend = new MockSimBackend();

      for (const badVal of invalidValues) {
        const comp: PlacedComponent = {
          id: asComponentId(1),
          typeId: 'io_input_8',
          x: asGridX(0),
          y: asGridY(0),
          rotation: 0,
          label: 'IN8',
          params: { value: badVal as number },
        };
        const compiled = compileSchematic(
          { components: [comp], wires: [] },
          { netlistGeneration: 1 },
        );
        expect(compiled.ok).toBe(false);
        if (!compiled.ok) {
          expect(compiled.diagnostics.some((d) => d.code === 'INVALID_COMPONENT_PARAM')).toBe(true);
        }

        const rawJson = JSON.stringify({
          schemaVersion: 1,
          netlistGeneration: 1,
          nodeCount: 8,
          components: [
            {
              id: 1,
              typeId: 'io_input_8',
              inputs: [],
              outputs: Array.from({ length: 8 }, (_, i) => ({ bitWidth: 1, nodes: [i] })),
              params: { value: badVal },
            },
          ],
        });
        const mockParsed = parseAndValidateNetlist(rawJson);
        expect(mockParsed.ok).toBe(false);
        if (!mockParsed.ok) {
          expect(mockParsed.diagnostic?.kind).toBe('InvalidParam');
        }
        const mockLoad = mockBackend.loadNetlist(rawJson, 'coldReset', [], 16);
        expect(mockLoad.ok).toBe(false);
        if (!mockLoad.ok) {
          expect(mockLoad.diagnostic?.kind).toBe('InvalidParam');
        }

        const wasmLoad = wasmBackend.loadNetlist(rawJson, 'coldReset', [], 16);
        expect(wasmLoad.ok).toBe(false);
        if (!wasmLoad.ok) {
          expect(wasmLoad.diagnostic?.kind).toBe('InvalidParam');
        }

        // codec.ts validation rejects invalid values on schematic/project parse
        const docPayload = {
          components: [
            {
              id: 1,
              typeId: 'io_input_8',
              x: 0,
              y: 0,
              rotation: 0,
              label: 'IN8',
              params: { value: badVal },
            },
          ],
          wires: [],
        };
        expect(() => parseSchematicDocument(docPayload)).toThrow();
      }

      // Inspector inline validation template contract
      expect(propertyInspectorSvelteRaw).toContain('parseInput8Value');
      expect(propertyInspectorSvelteRaw).toContain('input8ValidationError');
      expect(propertyInspectorSvelteRaw).toContain('Value must be an integer 0..255');
    });

    it('T2-P5-IN8-06: SPSC 256-slot ring backpressure coalesces ByteSet (10, 11, 12 -> 12) and rejects invalid ByteSet values', () => {
      const { sab } = allocateArena({ arenaGeneration: 1, ringCapacity: 256, maxNodes: 64 });
      const producer = new ArenaProducer(sab);
      const consumer = new ArenaConsumer(sab);

      // Invalid ByteSet values throw synchronously (empty ring and full ring)
      for (const bad of [-1, 256, 1.5, Number.NaN]) {
        expect(() => producer.enqueue(asComponentId(1), INPUT_KIND_BYTE_SET, bad)).toThrow(
          RangeError,
        );
      }

      for (let i = 0; i < 256; i++) {
        producer.enqueue(asComponentId(100 + i), INPUT_KIND_SWITCH_SET, 1);
      }
      expect(producer.getCoalescedOverflowCount()).toBe(0);

      for (const bad of [-1, 256, 1.5]) {
        expect(() => producer.enqueue(asComponentId(1), INPUT_KIND_BYTE_SET, bad)).toThrow(
          RangeError,
        );
      }

      // Rapid ByteSet pokes 10, 11, 12 coalesce to 12
      producer.enqueue(asComponentId(1), INPUT_KIND_BYTE_SET, 10);
      producer.enqueue(asComponentId(1), INPUT_KIND_BYTE_SET, 11);
      producer.enqueue(asComponentId(1), INPUT_KIND_BYTE_SET, 12);
      expect(producer.getCoalescedOverflowCount()).toBe(3);
      expect(producer.getPendingPokeCount()).toBe(1);

      const initial = consumer.drainUpTo();
      expect(initial).toHaveLength(256);

      const flushed = producer.flushPendingPokes();
      expect(flushed).toBe(1);
      expect(producer.getPendingPokeCount()).toBe(0);

      const tail = consumer.drainUpTo();
      expect(tail).toHaveLength(1);
      expect(tail[0]?.componentId).toBe(1);
      expect(tail[0]?.kind).toBe(INPUT_KIND_BYTE_SET);
      expect(tail[0]?.value).toBe(12);
    });

    it('T2-P5-IN8-07: UpdateComponentPropsCommand Undo/Redo restores value & radix without undo entries for live pokes', async () => {
      const h = await makeHarness();
      const inp = h.workspace.placeComponent(
        'io_input_8',
        { x: 0, y: 0 },
        { params: { value: 10, radix: 'dec' } },
      );
      expect(inp).not.toBeNull();
      if (!inp) return;

      h.workspace.updateComponentProps(inp.id, { params: { value: 25, radix: 'hex' } });
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      expect(readPinByte(h, inp, OUT_PINS)).toBe(25);

      // Canvas live poke creates NO undo entry and does NOT mutate params.value
      h.workspace.stepByteInput(inp.id, 1);
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      expect(readPinByte(h, inp, OUT_PINS)).toBe(26);
      const compBeforeUndo = h.workspace.activeProject.schematic.components.find(
        (c) => c.id === inp.id,
      );
      expect(compBeforeUndo?.params).toEqual({ value: 25, radix: 'hex' });

      // Single undo reverts updateComponentProps (not the live poke)
      expect(h.workspace.undo()).toBe(true);
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      const compAfterUndo = h.workspace.activeProject.schematic.components.find(
        (c) => c.id === inp.id,
      );
      expect(compAfterUndo?.params).toEqual({ value: 10, radix: 'dec' });
      expect(readPinByte(h, inp, OUT_PINS)).toBe(10);

      expect(h.workspace.redo()).toBe(true);
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      const compAfterRedo = h.workspace.activeProject.schematic.components.find(
        (c) => c.id === inp.id,
      );
      expect(compAfterRedo?.params).toEqual({ value: 25, radix: 'hex' });
      expect(readPinByte(h, inp, OUT_PINS)).toBe(25);
    });

    it('T2-P5-IN8-08: multi-zone hit-test across rotations 0/90/180/270 and codec round-trip', () => {
      const comps: PlacedComponent[] = [];
      for (const rot of [0, 90, 180, 270] as const) {
        const comp = makeComp(1 + rot, 'io_input_8', 4, 4, {
          rotation: rot,
          params: { value: 172, radix: 'hex' },
        });
        comps.push(comp);
        const doc: SchematicDocument = { components: [comp], wires: [] };

        // Compute ▲ (52, 43) and ▼ (52, 173) click coordinates independently via clockwise
        // rotation inside the 5x9 (120x216 px) body around the component world origin.
        const bodyW = 5 * UNIT_PX;
        const bodyH = 9 * UNIT_PX;
        const originX = comp.x * UNIT_PX;
        const originY = comp.y * UNIT_PX;
        const rotateSpecPoint = (
          lx: number,
          ly: number,
        ): { readonly x: number; readonly y: number } => {
          if (rot === 0) return { x: originX + lx, y: originY + ly };
          if (rot === 90) return { x: originX + (bodyH - ly), y: originY + lx };
          if (rot === 180) return { x: originX + (bodyW - lx), y: originY + (bodyH - ly) };
          return { x: originX + ly, y: originY + (bodyW - lx) };
        };
        const incPt = rotateSpecPoint(52, 43);
        const decPt = rotateSpecPoint(52, 173);

        const hitInc = hitTestCanvasPoint(incPt.x, incPt.y, doc, 1.0);
        const hitDec = hitTestCanvasPoint(decPt.x, decPt.y, doc, 1.0);
        expect(hitInc).toMatchObject({
          kind: 'inner-actuator',
          component: { id: comp.id },
          actuatorId: 'input8-inc',
        });
        expect(hitDec).toMatchObject({
          kind: 'inner-actuator',
          component: { id: comp.id },
          actuatorId: 'input8-dec',
        });

        const ctrl = createCanvasInteractionController(makeInteractionCtx({ schematic: doc }));
        const incEff = ctrl.handlePointerDown({
          pointerId: 1,
          button: 0,
          screenX: incPt.x,
          screenY: incPt.y,
        });
        ctrl.handlePointerUp({ pointerId: 1, button: 0, screenX: incPt.x, screenY: incPt.y });
        const decEff = ctrl.handlePointerDown({
          pointerId: 2,
          button: 0,
          screenX: decPt.x,
          screenY: decPt.y,
        });
        ctrl.handlePointerUp({ pointerId: 2, button: 0, screenX: decPt.x, screenY: decPt.y });
        expect(incEff).toEqual([{ type: 'step-byte-input', componentId: comp.id, delta: 1 }]);
        expect(decEff).toEqual([{ type: 'step-byte-input', componentId: comp.id, delta: -1 }]);

        // Center well hits component (selection/drag), NOT inner-actuator
        const bounds = getComponentWorldBounds(comp);
        const centerHit = hitTestCanvasPoint(
          (bounds.minX + bounds.maxX) / 2,
          (bounds.minY + bounds.maxY) / 2,
          doc,
          1.0,
        );
        expect(centerHit).toMatchObject({ kind: 'component' });
      }

      const proj: ProjectDocument = {
        ...createEmptyProject('in8-codec', 'Input8 Codec', '2026-01-01T00:00:00.000Z'),
        schematic: { components: comps, wires: [] },
      };
      const json = exportProjectBundle(proj, () => undefined);
      const imported = importProjectBundle(json);
      expect(imported.schematic.components).toHaveLength(4);
      for (const c of imported.schematic.components) {
        expect(c.params).toEqual({ value: 172, radix: 'hex' });
      }
    });
  });

  // =========================================================================
  // 9. io_7seg (COMP-019) — 6 tests
  // =========================================================================
  describe('COMP-019 io_7seg boundaries', () => {
    it('T2-P5-7SEG-01: activeLow:true with all 8 pins unwired (0) illuminates all 7 segments + dp', () => {
      const { scene } = makeScene();
      const segComp = makeComp(1, 'io_7seg', 2, 2, {
        params: { color: 'green', activeLow: true },
      });
      scene.syncState({
        components: [segComp],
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

      scene.updateLiveSignals(new Uint8Array(8), 0, new Set(), () => undefined);
      const root = scene.componentLayer.children[0];
      expect(root).toBeDefined();
      if (!root) return;

      const objs = collectDisplayObjects(root);
      const litObjs = objs.filter((o) => o.tint === RENDERER_LED_COLORS.green.lit && o.visible);
      const unlitObjs = objs.filter((o) => o.tint === RENDERER_LED_COLORS.green.unlit);
      expect(litObjs.length).toBeGreaterThanOrEqual(8);
      expect(unlitObjs.length).toBe(0);
    });

    it('T2-P5-7SEG-02: activeLow:true with g=1 and others=0 turns OFF only g (all others lit)', () => {
      const { scene } = makeScene();
      const segComp = makeComp(1, 'io_7seg', 2, 2, {
        params: { color: 'red', activeLow: true },
      });
      const pinNodes: Record<string, ReturnType<typeof asNodeId>> = {};
      SEG_PINS.forEach((name, idx) => {
        pinNodes[name] = asNodeId(idx);
      });

      scene.syncState({
        components: [segComp],
        wires: [],
        customIcs: createCustomIcRegistry(),
        selectedComponentIds: [],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes: new Map([[segComp.id, pinNodes]]),
        wireNodes: new Map(),
        junctionPoints: [],
        gridVisible: true,
      });

      // Baseline all 0 (all 8 lit)
      const statesAll0 = new Uint8Array(8);
      scene.updateLiveSignals(statesAll0, 8, new Set(), () => undefined);
      const root = scene.componentLayer.children[0];
      expect(root).toBeDefined();
      if (!root) return;

      const litBefore = collectDisplayObjects(root).filter(
        (o) => o.tint === RENDERER_LED_COLORS.red.lit && o.visible && o.alpha > 0,
      ).length;

      // Drive g=1 (index 6) -> only g turns OFF
      const statesGHigh = new Uint8Array(8);
      statesGHigh[6] = 1;
      scene.updateLiveSignals(statesGHigh, 8, new Set(), () => undefined);
      const allObjs = collectDisplayObjects(root);
      const litAfter = allObjs.filter(
        (o) => o.tint === RENDERER_LED_COLORS.red.lit && o.visible && o.alpha > 0,
      ).length;
      const unlitObjs = allObjs.filter((o) => o.tint === RENDERER_LED_COLORS.red.unlit);
      const unlitAfter = unlitObjs.length;

      expect(unlitAfter).toBe(1);
      expect(litAfter).toBeLessThan(litBefore);
      expect({ x: unlitObjs[0]?.x, y: unlitObjs[0]?.y }).toEqual({ x: 64, y: 104 });

      const litSegmentCoords = allObjs
        .filter(
          (o) =>
            o.tint === RENDERER_LED_COLORS.red.lit &&
            o.visible &&
            o.alpha > 0 &&
            o.blendMode !== 'add',
        )
        .map((o) => ({ x: o.x, y: o.y }));
      expect(litSegmentCoords).toHaveLength(7);
      expect(litSegmentCoords).toEqual(
        expect.arrayContaining([
          { x: 64, y: 32 },
          { x: 84, y: 68 },
          { x: 84, y: 140 },
          { x: 64, y: 176 },
          { x: 44, y: 140 },
          { x: 44, y: 68 },
          { x: 97, y: 178 },
        ]),
      );
    });

    it('T2-P5-7SEG-03: all 0x00 vs all 0xFF patterns under activeLow:false', () => {
      const { scene } = makeScene();
      const segComp = makeComp(1, 'io_7seg', 2, 2, {
        params: { color: 'blue', activeLow: false },
      });
      const pinNodes: Record<string, ReturnType<typeof asNodeId>> = {};
      SEG_PINS.forEach((name, idx) => {
        pinNodes[name] = asNodeId(idx);
      });

      scene.syncState({
        components: [segComp],
        wires: [],
        customIcs: createCustomIcRegistry(),
        selectedComponentIds: [],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes: new Map([[segComp.id, pinNodes]]),
        wireNodes: new Map(),
        junctionPoints: [],
        gridVisible: true,
      });

      const root = scene.componentLayer.children[0];
      expect(root).toBeDefined();
      if (!root) return;

      // 0x00 -> all 8 unlit
      scene.updateLiveSignals(new Uint8Array(8).fill(0), 8, new Set(), () => undefined);
      let objs = collectDisplayObjects(root);
      expect(objs.filter((o) => o.tint === RENDERER_LED_COLORS.blue.unlit).length).toBe(8);
      expect(
        objs.filter((o) => o.tint === RENDERER_LED_COLORS.blue.lit && o.visible && o.alpha > 0)
          .length,
      ).toBe(0);

      // 0xFF -> all 8 lit
      scene.updateLiveSignals(new Uint8Array(8).fill(1), 8, new Set(), () => undefined);
      objs = collectDisplayObjects(root);
      expect(objs.filter((o) => o.tint === RENDERER_LED_COLORS.blue.unlit).length).toBe(0);
      expect(
        objs.filter((o) => o.tint === RENDERER_LED_COLORS.blue.lit && o.visible && o.alpha > 0)
          .length,
      ).toBeGreaterThanOrEqual(8);
    });

    it('T2-P5-7SEG-04: Undo/Redo color and activeLow changes via UpdateComponentPropsCommand', async () => {
      const h = await makeHarness();
      const seg = h.workspace.placeComponent('io_7seg', { x: 2, y: 2 });
      expect(seg).not.toBeNull();
      if (!seg) return;
      expect(seg.params).toEqual({ color: 'red', activeLow: false });

      h.workspace.updateComponentProps(seg.id, { params: { color: 'blue' } });
      h.workspace.updateComponentProps(seg.id, { params: { activeLow: true } });
      await h.workspace.waitForWorkerSync();

      const getSeg = () =>
        h.workspace.activeProject.schematic.components.find((c) => c.id === seg.id);
      expect(getSeg()?.params).toEqual({ color: 'blue', activeLow: true });

      expect(h.workspace.undo()).toBe(true);
      expect(getSeg()?.params).toEqual({ color: 'blue', activeLow: false });

      expect(h.workspace.undo()).toBe(true);
      expect(getSeg()?.params).toEqual({ color: 'red', activeLow: false });

      expect(h.workspace.redo()).toBe(true);
      expect(h.workspace.redo()).toBe(true);
      expect(getSeg()?.params).toEqual({ color: 'blue', activeLow: true });
    });

    it('T2-P5-7SEG-05: codec.ts round-trip preserves color & activeLow and handles invalid values cleanly', () => {
      const validProj: ProjectDocument = {
        ...createEmptyProject('seg-codec', '7Seg Codec', '2026-01-01T00:00:00.000Z'),
        schematic: {
          components: [
            makeComp(1, 'io_7seg', 2, 2, { params: { color: 'yellow', activeLow: true } }),
          ],
          wires: [],
        },
      };
      const bundleJson = exportProjectBundle(validProj, () => undefined);
      const imported = importProjectBundle(bundleJson);
      expect(imported.schematic.components[0]?.params).toEqual({
        color: 'yellow',
        activeLow: true,
      });

      const invalidPayload = {
        components: [
          {
            id: 1,
            typeId: 'io_7seg',
            x: 0,
            y: 0,
            rotation: 0,
            label: 'SEG',
            params: { color: 'purple', activeLow: 'yes' },
          },
        ],
        wires: [],
      };
      expect(() => parseSchematicDocument(invalidPayload)).toThrow(StorageError);

      const invalidColorPayload = {
        components: [
          {
            id: 1,
            typeId: 'io_7seg',
            x: 0,
            y: 0,
            rotation: 0,
            label: 'SEG',
            params: { color: 'purple', activeLow: false },
          },
        ],
        wires: [],
      };
      expect(() => parseSchematicDocument(invalidColorPayload)).toThrow(StorageError);

      const invalidActiveLowPayload = {
        components: [
          {
            id: 1,
            typeId: 'io_7seg',
            x: 0,
            y: 0,
            rotation: 0,
            label: 'SEG',
            params: { color: 'red', activeLow: 'yes' },
          },
        ],
        wires: [],
      };
      expect(() => parseSchematicDocument(invalidActiveLowPayload)).toThrow(StorageError);
    });

    it('T2-P5-7SEG-06: rotation 90/180/270 pin positions and upright label rendering', () => {
      const desc = getComponentDescriptor('io_7seg');
      expect(desc).toBeDefined();
      if (!desc) return;

      const comps: PlacedComponent[] = [];
      for (const rot of [90, 180, 270] as const) {
        const comp = makeComp(1 + rot, 'io_7seg', 4, 4, { rotation: rot, label: `SEG_${rot}` });
        comps.push(comp);
        const fp = getRotatedFootprint(desc, rot);
        expect(fp).toEqual(
          rot === 180 ? { gridWidth: 5, gridHeight: 9 } : { gridWidth: 9, gridHeight: 5 },
        );
        const pins = getComponentPinWorldPositions(comp);
        SEG_PINS.forEach((name, idx) => {
          expect(pins.find((p) => p.name === name)).toMatchObject(
            expectedRotatedPinPos(comp, 0, 1 + idx, 5, 9),
          );
        });
        expect(getComponentLabelAnchor(comp, false).rotation).toBe(0);
      }

      const { scene } = makeScene();
      scene.syncState({
        components: comps,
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
      for (const labelContainer of scene.labelLayer.children) {
        expect(labelContainer.rotation).toBe(0);
      }
    });
  });

  // =========================================================================
  // 10. io_color_led (COMP-020) — 6 tests
  // =========================================================================
  describe('COMP-020 io_color_led boundaries', () => {
    function renderColorLed(byteVal: number): {
      readonly root: Container;
      readonly objs: readonly Container[];
    } {
      const { scene } = makeScene();
      const led = makeComp(1, 'io_color_led', 2, 2);
      const pinNodes: Record<string, ReturnType<typeof asNodeId>> = {};
      const nodeStates = new Uint8Array(8);
      CLED_PINS.forEach((name, idx) => {
        pinNodes[name] = asNodeId(idx);
        nodeStates[idx] = (byteVal >> idx) & 1;
      });
      scene.syncState({
        components: [led],
        wires: [],
        customIcs: createCustomIcRegistry(),
        selectedComponentIds: [],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes: new Map([[led.id, pinNodes]]),
        wireNodes: new Map(),
        junctionPoints: [],
        gridVisible: true,
      });
      scene.updateLiveSignals(nodeStates, 8, new Set(), () => undefined);
      const root = scene.componentLayer.children[0];
      if (!root) {
        throw new Error('Missing io_color_led container');
      }
      return { root, objs: collectDisplayObjects(root) };
    }

    it('T2-P5-CLED-01: 0x00 unlit dark lens (#1E2430/#1a1f26) and additive halo hidden', () => {
      expect(rgb332ToRgb(0x00)).toEqual({ r: 0, g: 0, b: 0 });
      const { objs } = renderColorLed(0x00);
      const hasDarkLens = objs.some((o) => o.tint === 0x1e2430 || o.tint === 0x1a1f26);
      expect(hasDarkLens).toBe(true);
      const activeHalos = objs.filter(
        (o) => o instanceof Graphics && o.blendMode === 'add' && o.visible && o.alpha > 0,
      );
      expect(activeHalos).toHaveLength(0);
    });

    it('T2-P5-CLED-02: 0xFF full-scale white #FFFFFF with halo active', () => {
      expect(rgb332ToColor(0xff)).toBe(0xffffff);
      expect(rgb332ToRgb(0xff)).toEqual({ r: 255, g: 255, b: 255 });
      const { objs } = renderColorLed(0xff);
      expect(objs.some((o) => o.tint === 0xffffff)).toBe(true);
      expect(objs.some((o) => o.tint === 0xffffff && o.visible && o.alpha > 0)).toBe(true);
    });

    it('T2-P5-CLED-03: single-bit LSB weights b0=0x01->#000055, g0=0x04->#002400, r0=0x20->#240000', () => {
      expect(rgb332ToColor(0x01)).toBe(0x000055);
      expect(rgb332ToColor(0x04)).toBe(0x002400);
      expect(rgb332ToColor(0x20)).toBe(0x240000);

      expect(renderColorLed(0x01).objs.some((o) => o.tint === 0x000055)).toBe(true);
      expect(renderColorLed(0x04).objs.some((o) => o.tint === 0x002400)).toBe(true);
      expect(renderColorLed(0x20).objs.some((o) => o.tint === 0x240000)).toBe(true);
    });

    it('T2-P5-CLED-04: max single channels 0xE0 (#FF0000), 0x1C (#00FF00), 0x03 (#0000FF) with unwired others', () => {
      expect(rgb332ToColor(0xe0)).toBe(0xff0000);
      expect(rgb332ToColor(0x1c)).toBe(0x00ff00);
      expect(rgb332ToColor(0x03)).toBe(0x0000ff);

      expect(renderColorLed(0xe0).objs.some((o) => o.tint === 0xff0000)).toBe(true);
      expect(renderColorLed(0x1c).objs.some((o) => o.tint === 0x00ff00)).toBe(true);
      expect(renderColorLed(0x03).objs.some((o) => o.tint === 0x0000ff)).toBe(true);
    });

    it('T2-P5-CLED-05: codec.ts round-trip and rotation 0/90/180/270', () => {
      const desc = getComponentDescriptor('io_color_led');
      expect(desc).toBeDefined();
      if (!desc) return;
      expect(desc.gridWidth).toBe(4);
      expect(desc.gridHeight).toBe(9);

      const comps: PlacedComponent[] = [];
      for (const rot of [0, 90, 180, 270] as const) {
        const comp = makeComp(1 + rot, 'io_color_led', 2, 2, {
          rotation: rot,
          label: `CLED_${rot}`,
        });
        comps.push(comp);
        expect(getRotatedFootprint(desc, rot)).toEqual(
          rot === 0 || rot === 180
            ? { gridWidth: 4, gridHeight: 9 }
            : { gridWidth: 9, gridHeight: 4 },
        );
        const pins = getComponentPinWorldPositions(comp);
        CLED_PINS.forEach((name, idx) => {
          expect(pins.find((p) => p.name === name)).toMatchObject(
            expectedRotatedPinPos(comp, 0, 1 + idx, 4, 9),
          );
        });
      }

      const proj: ProjectDocument = {
        ...createEmptyProject('cled-codec', 'Color LED Codec', '2026-01-01T00:00:00.000Z'),
        schematic: { components: comps, wires: [] },
      };
      const imported = importProjectBundle(exportProjectBundle(proj, () => undefined));
      expect(imported.schematic.components.map((c) => c.rotation)).toEqual([0, 90, 180, 270]);
    });

    it('T2-P5-CLED-06: visual-only check: zero simulation events scheduled and zero params in FlattenedNetlist', async () => {
      const cled = makeComp(1, 'io_color_led', 4, 2, {
        params: { color: 'red' as LedColor, radix: 'hex' } as ComponentParams,
      });
      const compiled = compileSchematic(
        { components: [cled], wires: [] },
        { netlistGeneration: 1 },
      );
      expect(compiled.ok).toBe(true);
      if (!compiled.ok) return;
      expect(compiled.netlist.components[0]?.params).toEqual({});
      expect(compiled.netlist.components[0]?.outputs).toEqual([]);

      const acks: WorkerToMainMessage[] = [];
      const { client } = await makeClient({ onWorkerToMain: (msg) => acks.push(msg) });
      await client.loadNetlist(compiled.netlist, 'coldReset');
      await client.stepClockEdge();
      expect(findAck(acks, 'StepClockEdge')?.stepOutcome).toBe('no_clocks');
      expect(client.readTelemetry().lastFaultCode).toBe(0);
    });
  });

  // =========================================================================
  // 11. io_scope_8 (COMP-021) — 6 tests
  // =========================================================================
  describe('COMP-021 io_scope_8 boundaries', () => {
    function renderScopeTexts(
      byteVal: number,
      params: ComponentParams,
      rotation: RotationDeg = 0,
    ): { readonly texts: readonly string[]; readonly scene: SchematicScene } {
      const { scene } = makeScene();
      const scope = makeComp(1, 'io_scope_8', 2, 2, { rotation, params, label: 'SCOPE' });
      const pinNodes: Record<string, ReturnType<typeof asNodeId>> = {};
      const nodeStates = new Uint8Array(8);
      IN_PINS.forEach((name, idx) => {
        pinNodes[name] = asNodeId(idx);
        nodeStates[idx] = (byteVal >> idx) & 1;
      });
      scene.syncState({
        components: [scope],
        wires: [],
        customIcs: createCustomIcRegistry(),
        selectedComponentIds: [],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes: new Map([[scope.id, pinNodes]]),
        wireNodes: new Map(),
        junctionPoints: [],
        gridVisible: true,
      });
      scene.updateLiveSignals(nodeStates, 8, new Set(), () => undefined);
      const root = scene.labelLayer.children[0];
      expect(root).toBeDefined();
      const texts = collectTexts(scene.labelLayer).map((t) => t.text);
      return { texts, scene };
    }

    it('T2-P5-SCOPE8-01: signed decimal extremes 0x00->0, 0x7F->127, 0x80->-128, 0xAC->-84, 0xFF->-1 with DEC± badge', () => {
      const cases: readonly [number, string][] = [
        [0x00, '0'],
        [0x7f, '127'],
        [0x80, '-128'],
        [0xac, '-84'],
        [0xff, '-1'],
      ];
      for (const [byteVal, expected] of cases) {
        expect(formatByteValue(byteVal, 'dec', true)).toBe(expected);
        const { texts } = renderScopeTexts(byteVal, { radix: 'dec', signed: true });
        expect(texts).toContain(expected);
        expect(texts.some((t) => t === 'DEC±' || t === 'SDEC')).toBe(true);
      }
    });

    it('T2-P5-SCOPE8-02: signed:true is ignored when radix is bin or hex', () => {
      expect(formatByteValue(0xff, 'bin', true)).toBe('11111111');
      expect(formatByteValue(0xff, 'hex', true)).toBe('0xFF');

      const binRes = renderScopeTexts(0xff, { radix: 'bin', signed: true });
      expect(binRes.texts).toContain('11111111');
      expect(binRes.texts).toContain('BIN');

      const hexRes = renderScopeTexts(0xff, { radix: 'hex', signed: true });
      expect(hexRes.texts).toContain('0xFF');
      expect(hexRes.texts).toContain('HEX');
    });

    it('T2-P5-SCOPE8-03: zero padding on low bytes (0x00 and 0x0F)', () => {
      expect(formatByteValue(0x00, 'bin', false)).toBe('00000000');
      expect(formatByteValue(0x00, 'hex', false)).toBe('0x00');
      expect(formatByteValue(0x0f, 'bin', false)).toBe('00001111');
      expect(formatByteValue(0x0f, 'hex', false)).toBe('0x0F');

      expect(renderScopeTexts(0x00, { radix: 'bin', signed: false }).texts).toContain('00000000');
      expect(renderScopeTexts(0x00, { radix: 'hex', signed: false }).texts).toContain('0x00');
      expect(renderScopeTexts(0x0f, { radix: 'bin', signed: false }).texts).toContain('00001111');
      expect(renderScopeTexts(0x0f, { radix: 'hex', signed: false }).texts).toContain('0x0F');
    });

    it('T2-P5-SCOPE8-04: Undo/Redo radix and signed toggling via UpdateComponentPropsCommand', async () => {
      const h = await makeHarness();
      const scope = h.workspace.placeComponent('io_scope_8', { x: 2, y: 2 });
      expect(scope).not.toBeNull();
      if (!scope) return;
      expect(scope.params).toEqual({ radix: 'dec', signed: false });

      h.workspace.updateComponentProps(scope.id, { params: { signed: true } });
      h.workspace.updateComponentProps(scope.id, { params: { radix: 'hex' } });

      const getScope = () =>
        h.workspace.activeProject.schematic.components.find((c) => c.id === scope.id);
      expect(getScope()?.params).toEqual({ radix: 'hex', signed: true });

      expect(h.workspace.undo()).toBe(true);
      expect(getScope()?.params).toEqual({ radix: 'dec', signed: true });
      expect(h.workspace.undo()).toBe(true);
      expect(getScope()?.params).toEqual({ radix: 'dec', signed: false });

      expect(h.workspace.redo()).toBe(true);
      expect(h.workspace.redo()).toBe(true);
      expect(getScope()?.params).toEqual({ radix: 'hex', signed: true });
    });

    it('T2-P5-SCOPE8-05: codec.ts round-trip preserves radix and signed across export/import bundle', () => {
      const proj: ProjectDocument = {
        ...createEmptyProject('scope-codec', 'Scope Codec', '2026-01-01T00:00:00.000Z'),
        schematic: {
          components: [
            makeComp(1, 'io_scope_8', 2, 2, { params: { radix: 'dec', signed: true } }),
            makeComp(2, 'io_scope_8', 10, 2, { params: { radix: 'hex', signed: false } }),
            makeComp(3, 'io_scope_8', 18, 2, { params: { radix: 'bin', signed: true } }),
          ],
          wires: [],
        },
      };
      const imported = importProjectBundle(exportProjectBundle(proj, () => undefined));
      expect(imported.schematic.components.map((c) => c.params)).toEqual([
        { radix: 'dec', signed: true },
        { radix: 'hex', signed: false },
        { radix: 'bin', signed: true },
      ]);
    });

    it('T2-P5-SCOPE8-06: rotation 90/180/270 keeps readout text upright (0 deg) and aligns in0..in7 pins', () => {
      const desc = getComponentDescriptor('io_scope_8');
      expect(desc).toBeDefined();
      if (!desc) return;

      for (const rot of [90, 180, 270] as const) {
        const comp = makeComp(1, 'io_scope_8', 3, 3, {
          rotation: rot,
          label: `SCP_${rot}`,
          params: { radix: 'hex', signed: false },
        });
        const pins = getComponentPinWorldPositions(comp);
        IN_PINS.forEach((name, idx) => {
          expect(pins.find((p) => p.name === name)).toMatchObject(
            expectedRotatedPinPos(comp, 0, 1 + idx, 5, 9),
          );
        });

        const { texts, scene } = renderScopeTexts(0xac, { radix: 'hex', signed: false }, rot);
        expect(texts).toContain('0xAC');
        const labelRoot = scene.labelLayer;
        for (const txt of collectTexts(labelRoot)) {
          let cumulativeRot = 0;
          let cur: Container | null = txt;
          while (cur !== null && cur !== labelRoot) {
            cumulativeRot += cur.rotation;
            cur = cur.parent;
          }
          const normalized = Math.abs(Math.sin(cumulativeRot));
          expect(normalized).toBeLessThan(1e-6);
        }
        for (const labelContainer of scene.labelLayer.children) {
          expect(labelContainer.rotation).toBe(0);
        }
      }
    });
  });
});
