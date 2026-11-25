import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ComponentId,
  ComponentIdAllocator,
  type ComponentParams,
  type ComponentTypeId,
  type CustomIcRegistry,
  type FlattenedNetlist,
  type GridPoint,
  type LogicLevel,
  MAX_SAFE_COMPONENT_ID,
  type NetlistComponent,
  type PlacedComponent,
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
  extractSortedPorts,
  getComponentPinWorldPositions,
} from '../core';
import {
  ArenaProducer,
  ArenaReader,
  INPUT_KIND_BUTTON_SET,
  INPUT_KIND_SWITCH_SET,
  type MainToWorkerMessage,
  SIM_STATUS_PAUSED,
  SIM_STATUS_RUNNING,
  SimulationBridgeError,
  SimulationClient,
  U32_READ_IDX,
  U32_WRITE_IDX,
  type WorkerToMainMessage,
  allocateArena,
} from '../worker';
import { buildRingOscillatorCircuit, makeGridCoords } from './circuits';
import {
  type E2EWorkspaceHarness,
  assertComponentPinSignals,
  createE2EWorkspaceHarness,
  runWorkerTicksAndPoll,
} from './harness';
import { InMemoryWorkerTransport } from './mocks';

const activeHarnesses: E2EWorkspaceHarness[] = [];
const activeClients: SimulationClient[] = [];
const activeTransports: InMemoryWorkerTransport[] = [];

async function makeHarness(
  options?: Parameters<typeof createE2EWorkspaceHarness>[0],
): Promise<E2EWorkspaceHarness> {
  const h = await createE2EWorkspaceHarness(options);
  activeHarnesses.push(h);
  return h;
}

async function makeClient(
  options: {
    readonly initialMaxNodes?: number;
    readonly ringCapacity?: number;
    readonly manualStepping?: boolean;
    readonly strictIsolation?: boolean;
    readonly crossOriginIsolated?: boolean;
    readonly isSecureContext?: boolean;
    readonly onMainToWorker?: (msg: MainToWorkerMessage) => void;
    readonly onWorkerToMain?: (msg: WorkerToMainMessage) => void;
  } = {},
): Promise<{
  readonly client: SimulationClient;
  readonly transport: InMemoryWorkerTransport;
}> {
  vi.stubGlobal('crossOriginIsolated', options.crossOriginIsolated ?? true);
  vi.stubGlobal('isSecureContext', options.isSecureContext ?? true);
  const transport = new InMemoryWorkerTransport({
    manualStepping: options.manualStepping ?? false,
    ...(options.onMainToWorker !== undefined ? { onMainToWorker: options.onMainToWorker } : {}),
    ...(options.onWorkerToMain !== undefined ? { onWorkerToMain: options.onWorkerToMain } : {}),
  });
  activeTransports.push(transport);
  const client = new SimulationClient({
    workerFactory: () => transport,
    strictIsolation: options.strictIsolation ?? true,
    ...(options.initialMaxNodes !== undefined ? { initialMaxNodes: options.initialMaxNodes } : {}),
    ...(options.ringCapacity !== undefined ? { ringCapacity: options.ringCapacity } : {}),
  });
  activeClients.push(client);
  await client.init();
  return { client, transport };
}

function createRawTransportSession(manualStepping = false): {
  readonly transport: InMemoryWorkerTransport;
  sendAndWait(msg: MainToWorkerMessage): Promise<WorkerToMainMessage>;
  waitForReady(): Promise<WorkerToMainMessage>;
} {
  const received: WorkerToMainMessage[] = [];
  const waiters: Array<{
    readonly match: (msg: WorkerToMainMessage) => boolean;
    readonly resolve: (msg: WorkerToMainMessage) => void;
  }> = [];

  const transport = new InMemoryWorkerTransport({
    manualStepping,
    onWorkerToMain: (msg) => {
      received.push(msg);
      for (let i = 0; i < waiters.length; i++) {
        const w = waiters[i];
        if (w?.match(msg)) {
          waiters.splice(i, 1);
          w.resolve(msg);
          return;
        }
      }
    },
  });
  activeTransports.push(transport);

  const waitForMatch = (
    match: (msg: WorkerToMainMessage) => boolean,
  ): Promise<WorkerToMainMessage> => {
    const existingIdx = received.findIndex(match);
    if (existingIdx >= 0) {
      const found = received[existingIdx];
      if (found !== undefined) {
        return Promise.resolve(found);
      }
    }
    return new Promise((resolve) => {
      waiters.push({ match, resolve });
    });
  };

  return {
    transport,
    waitForReady: () => waitForMatch((msg) => msg.type === 'WorkerReady'),
    sendAndWait: (msg) => {
      const p = waitForMatch(
        (res) =>
          (res.type === 'CommandAck' || res.type === 'CommandError') &&
          res.requestId === msg.requestId,
      );
      transport.postMessage(msg);
      return p;
    },
  };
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

function wirePinToPin(
  h: E2EWorkspaceHarness,
  fromComp: PlacedComponent,
  fromPinName: string,
  toComp: PlacedComponent,
  toPinName: string,
  customIcs?: CustomIcRegistry,
): void {
  const fromPin = getComponentPinWorldPositions(fromComp, customIcs).find(
    (p) => p.name === fromPinName,
  );
  const toPin = getComponentPinWorldPositions(toComp, customIcs).find((p) => p.name === toPinName);
  if (fromPin === undefined || toPin === undefined) {
    throw new Error(`Missing pin ${fromPinName} or ${toPinName} while wiring schematic.`);
  }
  if (fromPin.x === toPin.x || fromPin.y === toPin.y) {
    h.workspace.commitWireRoute([
      { x: fromPin.x, y: fromPin.y },
      { x: toPin.x, y: toPin.y },
    ]);
  } else {
    h.workspace.commitWireRoute([
      { x: fromPin.x, y: fromPin.y },
      { x: toPin.x, y: fromPin.y },
      { x: toPin.x, y: toPin.y },
    ]);
  }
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

interface PinRef {
  readonly comp: PlacedComponent;
  readonly pinName: string;
}

class CollisionFreeBuilder {
  private readonly components: PlacedComponent[] = [];
  private readonly wires: WireSegment[] = [];
  private readonly connectedDrivers = new Set<string>();
  private wireSeq = 1;
  private slotIndex = 0;
  private netIndex = 0;

  constructor(
    private readonly alloc: ComponentIdAllocator,
    private readonly customIcs?: CustomIcRegistry,
    private readonly prefix = 't3',
  ) {}

  place(
    typeId: ComponentTypeId,
    label = '',
    params: ComponentParams = {},
    portOrderIndex?: number,
  ): PlacedComponent {
    const k = this.slotIndex++;
    const y = portOrderIndex !== undefined ? portOrderIndex * 3 : 0;
    const comp: PlacedComponent = {
      id: this.alloc.allocate(),
      typeId,
      x: asGridX(k * 24),
      y: asGridY(y),
      rotation: 0,
      label,
      params,
    };
    this.components.push(comp);
    return comp;
  }

  pin(comp: PlacedComponent, pinName: string): PinRef {
    return { comp, pinName };
  }

  connect(driver: PinRef, targets: readonly PinRef[]): void {
    if (targets.length === 0) {
      return;
    }
    const driverKey = `${driver.comp.id}:${driver.pinName}`;
    if (this.connectedDrivers.has(driverKey)) {
      throw new Error(`Driver ${driverKey} already connected in CollisionFreeBuilder.`);
    }
    this.connectedDrivers.add(driverKey);

    const busY = asGridY(100 + this.netIndex++ * 2);
    const driverResolved = getComponentPinWorldPositions(driver.comp, this.customIcs).find(
      (p) => p.name === driver.pinName,
    );
    if (driverResolved === undefined) {
      throw new Error(`Missing driver pin ${driver.pinName} on ${driver.comp.typeId}`);
    }
    const driverDropX = asGridX(
      driverResolved.direction === 'output'
        ? driverResolved.x + 1 + driverResolved.index
        : driverResolved.x - 1 - driverResolved.index,
    );

    const dropXs: number[] = [driverDropX];
    this.emitSegment(driverResolved.x, driverResolved.y, driverDropX, driverResolved.y);
    this.emitSegment(driverDropX, driverResolved.y, driverDropX, busY);

    for (const target of targets) {
      const targetResolved = getComponentPinWorldPositions(target.comp, this.customIcs).find(
        (p) => p.name === target.pinName,
      );
      if (targetResolved === undefined) {
        throw new Error(`Missing target pin ${target.pinName} on ${target.comp.typeId}`);
      }
      const targetDropX = asGridX(
        targetResolved.direction === 'input'
          ? targetResolved.x - 1 - targetResolved.index
          : targetResolved.x + 1 + targetResolved.index,
      );
      dropXs.push(targetDropX);
      this.emitSegment(targetResolved.x, targetResolved.y, targetDropX, targetResolved.y);
      this.emitSegment(targetDropX, targetResolved.y, targetDropX, busY);
    }

    const minX = asGridX(Math.min(...dropXs));
    const maxX = asGridX(Math.max(...dropXs));
    if (minX !== maxX) {
      this.emitSegment(minX, busY, maxX, busY);
    }
  }

  buildSchematic(): SchematicDocument {
    return {
      components: [...this.components],
      wires: [...this.wires],
    };
  }

  private emitSegment(x1: number, y1: number, x2: number, y2: number): void {
    if (x1 === x2 && y1 === y2) {
      return;
    }
    this.wires.push({
      id: asWireId(`${this.prefix}_w${this.wireSeq++}`),
      x1: asGridX(x1),
      y1: asGridY(y1),
      x2: asGridX(x2),
      y2: asGridY(y2),
      bitWidth: 1,
    });
  }
}

function buildDLatchesSubcircuit(alloc: ComponentIdAllocator): SubcircuitDefinition {
  const b = new CollisionFreeBuilder(alloc, undefined, 'dl');
  const pD = b.place('port_input', 'd', {}, 0);
  const pE = b.place('port_input', 'e', {}, 1);
  const notD = b.place('gate_not', 'NOT_D');
  const setG = b.place('gate_and', 'SET_G');
  const rstG = b.place('gate_and', 'RST_G');
  const notR = b.place('gate_not', 'NOT_R');
  const holdOr = b.place('gate_or', 'HOLD_OR');
  const qAnd = b.place('gate_and', 'Q_AND');
  const nqInv = b.place('gate_not', 'NQ_INV');
  const pQ = b.place('port_output', 'q', {}, 0);
  const pNQ = b.place('port_output', 'nq', {}, 1);

  b.connect(b.pin(pD, 'out'), [b.pin(notD, 'in'), b.pin(setG, 'a')]);
  b.connect(b.pin(pE, 'out'), [b.pin(setG, 'b'), b.pin(rstG, 'b')]);
  b.connect(b.pin(notD, 'out'), [b.pin(rstG, 'a')]);
  b.connect(b.pin(rstG, 'out'), [b.pin(notR, 'in')]);
  b.connect(b.pin(setG, 'out'), [b.pin(holdOr, 'a')]);
  b.connect(b.pin(notR, 'out'), [b.pin(qAnd, 'a')]);
  b.connect(b.pin(holdOr, 'out'), [b.pin(qAnd, 'b')]);
  b.connect(b.pin(qAnd, 'out'), [b.pin(holdOr, 'b'), b.pin(nqInv, 'in'), b.pin(pQ, 'in')]);
  b.connect(b.pin(nqInv, 'out'), [b.pin(pNQ, 'in')]);

  const schematic = b.buildSchematic();
  const extracted = extractSortedPorts(schematic);
  return {
    id: asSubcircuitId('ic-d-latch'),
    typeId: 'custom_d_latch',
    name: 'D Latch',
    inputs: extracted.inputs.map((p) => ({
      name: p.name,
      direction: 'input',
      x: p.x,
      y: p.y,
      bitWidth: 1,
    })),
    outputs: extracted.outputs.map((p) => ({
      name: p.name,
      direction: 'output',
      x: p.x,
      y: p.y,
      bitWidth: 1,
    })),
    schematic,
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function buildNorSrLatchSubcircuit(alloc: ComponentIdAllocator): SubcircuitDefinition {
  const b = new CollisionFreeBuilder(alloc, undefined, 'norsr');
  const pS = b.place('port_input', 's', {}, 0);
  const pR = b.place('port_input', 'r', {}, 1);
  const norQ = b.place('gate_nor', 'U_Q');
  const norNQ = b.place('gate_nor', 'U_NQ');
  const pQ = b.place('port_output', 'q', {}, 0);
  const pNQ = b.place('port_output', 'nq', {}, 1);

  b.connect(b.pin(pR, 'out'), [b.pin(norQ, 'a')]);
  b.connect(b.pin(pS, 'out'), [b.pin(norNQ, 'b')]);
  b.connect(b.pin(norQ, 'out'), [b.pin(norNQ, 'a'), b.pin(pQ, 'in')]);
  b.connect(b.pin(norNQ, 'out'), [b.pin(norQ, 'b'), b.pin(pNQ, 'in')]);

  const schematic = b.buildSchematic();
  const extracted = extractSortedPorts(schematic);
  return {
    id: asSubcircuitId('ic-nor-sr-latch'),
    typeId: 'custom_nor_sr_latch',
    name: 'NOR SR Latch',
    inputs: extracted.inputs.map((p) => ({
      name: p.name,
      direction: 'input',
      x: p.x,
      y: p.y,
      bitWidth: 1,
    })),
    outputs: extracted.outputs.map((p) => ({
      name: p.name,
      direction: 'output',
      x: p.x,
      y: p.y,
      bitWidth: 1,
    })),
    schematic,
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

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
  vi.unstubAllGlobals();
});

describe('Phase 4 Tier 3: Pairwise Cross-Feature Interactions', () => {
  it('T3-P4-01: LoadNetlist(nextArena) unconditionally swaps SAB while preserving valid simulation state on NetlistError', async () => {
    // Part A: SimulationClient with MultiDriverNode on 100-node netlist forcing 2x SAB growth
    const workerMessages: WorkerToMainMessage[] = [];
    const { client, transport } = await makeClient({
      initialMaxNodes: 64,
      onWorkerToMain: (msg) => workerMessages.push(msg),
    });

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
            typeId: 'gate_not',
            inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
            params: {},
          },
        ],
        2,
        1,
      ),
      'coldReset',
    );
    await client.stepTick();
    expect(client.readTelemetry().tick).toBe(1n);
    expect(client.readNodeState(asNodeId(0))).toBe(1);
    expect(client.readNodeState(asNodeId(1))).toBe(0);

    const multiDriverComponents: NetlistComponent[] = [
      {
        id: asComponentId(10),
        typeId: 'io_switch',
        inputs: [],
        outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
        params: { defaultState: 0 },
      },
      {
        id: asComponentId(11),
        typeId: 'io_switch',
        inputs: [],
        outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
        params: { defaultState: 1 },
      },
    ];
    for (let i = 2; i < 100; i++) {
      multiDriverComponents.push({
        id: asComponentId(100 + i),
        typeId: 'io_switch',
        inputs: [],
        outputs: [{ bitWidth: 1, nodes: [asNodeId(i)] }],
        params: { defaultState: 0 },
      });
    }

    let caughtErr: unknown = null;
    try {
      await client.loadNetlist(makeRawNetlist(multiDriverComponents, 100, 2), 'preserveState');
    } catch (err) {
      caughtErr = err;
    }
    expect(caughtErr).toBeInstanceOf(SimulationBridgeError);
    if (caughtErr instanceof SimulationBridgeError) {
      expect(caughtErr.code).toBe('COMMAND_FAILED');
    }

    expect(client.lastError?.code).toBe('NETLIST_VALIDATION_ERROR');
    expect(client.lastError?.diagnostic?.kind).toBe('MultiDriverNode');

    const cmdErrors = workerMessages.filter(
      (m): m is Extract<WorkerToMainMessage, { readonly type: 'CommandError' }> =>
        m.type === 'CommandError',
    );
    const lastCmdErr = cmdErrors.at(-1);
    expect(lastCmdErr?.code).toBe('NETLIST_VALIDATION_ERROR');
    expect(lastCmdErr?.arenaGeneration).toBe(2);

    const ringProgress = client.getInputRingProgress();
    expect(ringProgress?.producerArenaGeneration).toBe(2);
    expect(ringProgress?.readerArenaGeneration).toBe(2);

    const gen2Sab = transport.getArenaSab(2);
    expect(gen2Sab).toBeDefined();
    if (gen2Sab !== undefined) {
      expect(new ArenaReader(gen2Sab).getMaxNodes()).toBe(128);
    }

    expect(client.readTelemetry().tick).toBe(1n);
    expect(client.readTelemetry().appliedNetlistGen).toBe(1);
    expect(client.readTelemetry().activeNodeCount).toBe(2);
    expect(client.readNodeState(asNodeId(0))).toBe(1);
    expect(client.readNodeState(asNodeId(1))).toBe(0);

    await client.stepTick();
    expect(client.readTelemetry().tick).toBe(2n);

    // Part B: Raw transport LoadNetlist with malformed JSON + nextArena Gen 3 (maxNodes: 256)
    const session = createRawTransportSession();
    await session.waitForReady();
    const { sab: sab1 } = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 64 });
    await session.sendAndWait({ type: 'InitArena', requestId: 1, sab: sab1, arenaGeneration: 1 });
    await session.sendAndWait({
      type: 'LoadNetlist',
      requestId: 2,
      netlistJson: JSON.stringify(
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
              typeId: 'gate_not',
              inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
              params: {},
            },
          ],
          2,
          1,
        ),
      ),
      mode: 'coldReset',
      ringWriteIdxAtSend: 0,
    });
    await session.sendAndWait({ type: 'StepTick', requestId: 3 });

    const { sab: sab3 } = allocateArena({ arenaGeneration: 3, maxNodes: 256, ringCapacity: 64 });
    const badRes = await session.sendAndWait({
      type: 'LoadNetlist',
      requestId: 4,
      netlistJson: '{bad',
      mode: 'preserveState',
      ringWriteIdxAtSend: 0,
      nextArena: { sab: sab3, arenaGeneration: 3 },
    });
    expect(badRes.type).toBe('CommandError');
    if (badRes.type === 'CommandError') {
      expect(badRes.code).toBe('NETLIST_JSON_SYNTAX_ERROR');
      expect(badRes.arenaGeneration).toBe(3);
    }

    const reader3 = new ArenaReader(sab3);
    expect(reader3.readTelemetry().tick).toBe(1n);
    expect(reader3.readTelemetry().appliedNetlistGen).toBe(1);
    expect(reader3.readTelemetry().activeNodeCount).toBe(2);
    expect(reader3.readNodeState(asNodeId(0))).toBe(1);
    expect(reader3.readNodeState(asNodeId(1))).toBe(0);
  });

  it('T3-P4-02: Run + live preserveState edit preserves held io_button and releases cleanly mid-run', async () => {
    const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
    const btn = h.workspace.placeComponent('io_button', makeGridCoords(0, 0), { label: 'BTN' });
    const not1 = h.workspace.placeComponent('gate_not', makeGridCoords(6, 0), { label: 'NOT1' });
    const led1 = h.workspace.placeComponent('io_led', makeGridCoords(12, 0), { label: 'LED1' });
    const sw = h.workspace.placeComponent('io_switch', makeGridCoords(0, 6), {
      label: 'SW',
      params: { defaultState: 0 },
    });
    const led2 = h.workspace.placeComponent('io_led', makeGridCoords(6, 6), { label: 'LED2' });
    expect(btn && not1 && led1 && sw && led2).toBeTruthy();
    if (!btn || !not1 || !led1 || !sw || !led2) return;

    wirePinToPin(h, btn, 'out', not1, 'in');
    wirePinToPin(h, not1, 'out', led1, 'in');
    wirePinToPin(h, sw, 'out', led2, 'in');
    await h.workspace.waitForWorkerSync();

    await h.workspace.setTargetHz(1000);
    await h.workspace.setRunState(true);
    h.workspace.pressButton(btn.id);
    h.workerTransport.stepScheduledSlice(16);
    h.workspace.pollTelemetryNow();

    expect(h.workspace.telemetry.tick).toBe(16n);
    expect(h.workspace.telemetry.simStatus).toBe(SIM_STATUS_RUNNING);
    assertComponentPinSignals(h.workspace, btn.id, { out: 1 });
    assertComponentPinSignals(h.workspace, not1.id, { out: 0 });
    expect(h.workspace.getLedVisualState(led1).level).toBe(0);

    // Live preserveState edit while Running
    const newInv = h.workspace.placeComponent('gate_not', makeGridCoords(6, 12), {
      label: 'NEW_I',
    });
    const newLed = h.workspace.placeComponent('io_led', makeGridCoords(12, 12), { label: 'NEW_L' });
    expect(newInv && newLed).toBeTruthy();
    if (!newInv || !newLed) return;

    wirePinToPin(h, sw, 'out', newInv, 'in');
    wirePinToPin(h, newInv, 'out', newLed, 'in');
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();

    expect(h.workspace.telemetry.tick).toBeGreaterThanOrEqual(16n);
    expect(h.workspace.telemetry.simStatus).toBe(SIM_STATUS_RUNNING);
    assertComponentPinSignals(h.workspace, btn.id, { out: 1 });

    // Release button mid-run and advance another 16ms slice
    h.workspace.releaseButton(btn.id);
    h.workerTransport.stepScheduledSlice(32);
    h.workspace.pollTelemetryNow();

    expect(h.workspace.telemetry.tick).toBe(32n);
    assertComponentPinSignals(h.workspace, btn.id, { out: 0 });
    assertComponentPinSignals(h.workspace, not1.id, { out: 1 });
    assertComponentPinSignals(h.workspace, newInv.id, { out: 1 });
    expect(h.workspace.getLedVisualState(newLed).level).toBe(1);
  });

  it('T3-P4-03: StepClockEdge handles active 3-NOT ring oscillator budget_exhausted before reaching io_clock edge', async () => {
    const acks: WorkerToMainMessage[] = [];
    const alloc = new ComponentIdAllocator();
    const ring = buildRingOscillatorCircuit(alloc, 3);
    const clk: PlacedComponent = {
      id: alloc.allocate(),
      typeId: 'io_clock',
      ...makeGridCoords(0, 12),
      rotation: 0,
      label: 'CLK',
      params: { halfPeriodTicks: 200 },
    };
    const clkNot: PlacedComponent = {
      id: alloc.allocate(),
      typeId: 'gate_not',
      ...makeGridCoords(6, 12),
      rotation: 0,
      label: 'CLK_NOT',
      params: {},
    };
    const clkLed: PlacedComponent = {
      id: alloc.allocate(),
      typeId: 'io_led',
      ...makeGridCoords(12, 12),
      rotation: 0,
      label: 'CLK_LED',
      params: { color: 'green' },
    };
    const clkOut = getComponentPinWorldPositions(clk).find((p) => p.name === 'out');
    const notIn = getComponentPinWorldPositions(clkNot).find((p) => p.name === 'in');
    const notOut = getComponentPinWorldPositions(clkNot).find((p) => p.name === 'out');
    const ledIn = getComponentPinWorldPositions(clkLed).find((p) => p.name === 'in');
    expect(clkOut && notIn && notOut && ledIn).toBeDefined();
    if (!clkOut || !notIn || !notOut || !ledIn) return;

    const project = {
      ...createEmptyProject('t3-p4-03', 'Ring + Clock', '2026-01-01T00:00:00.000Z'),
      schematic: {
        components: [...ring.schematic.components, clk, clkNot, clkLed],
        wires: [
          ...ring.schematic.wires,
          {
            id: asWireId('clk_w1'),
            x1: clkOut.x,
            y1: clkOut.y,
            x2: notIn.x,
            y2: notIn.y,
            bitWidth: 1 as const,
          },
          {
            id: asWireId('clk_w2'),
            x1: notOut.x,
            y1: notOut.y,
            x2: ledIn.x,
            y2: ledIn.y,
            bitWidth: 1 as const,
          },
        ],
      },
    };

    const h = await makeHarness({
      autoStartPolling: false,
      workerHooks: { onWorkerToMain: (msg) => acks.push(msg) },
      initialProject: project,
    });
    await h.workspace.waitForWorkerSync();

    const inv1 = ring.schematic.components[0];
    const inv2 = ring.schematic.components[1];
    const inv3 = ring.schematic.components[2];
    expect(inv1 && inv2 && inv3).toBeDefined();
    if (!inv1 || !inv2 || !inv3) return;

    // Odd tick (25): ring gates all 1; budget_exhausted
    await h.workspace.stepClockEdge(25);
    h.workspace.pollTelemetryNow();
    const ack25 = findAck(acks, 'StepClockEdge');
    expect(ack25?.stepOutcome).toBe('budget_exhausted');
    expect(ack25?.ticksAdvanced).toBe(25n);
    expect(h.workspace.telemetry.tick).toBe(25n);
    assertComponentPinSignals(h.workspace, clk.id, { out: 0 });
    assertComponentPinSignals(h.workspace, inv1.id, { out: 1 });
    assertComponentPinSignals(h.workspace, inv2.id, { out: 1 });
    assertComponentPinSignals(h.workspace, inv3.id, { out: 1 });

    // Even tick (50): ring gates all 0; budget_exhausted
    await h.workspace.stepClockEdge(25);
    h.workspace.pollTelemetryNow();
    const ack50 = findAck(acks, 'StepClockEdge');
    expect(ack50?.stepOutcome).toBe('budget_exhausted');
    expect(ack50?.ticksAdvanced).toBe(25n);
    expect(h.workspace.telemetry.tick).toBe(50n);
    assertComponentPinSignals(h.workspace, clk.id, { out: 0 });
    assertComponentPinSignals(h.workspace, inv1.id, { out: 0 });
    assertComponentPinSignals(h.workspace, inv2.id, { out: 0 });
    assertComponentPinSignals(h.workspace, inv3.id, { out: 0 });

    // Budget 500 > 150 remaining ticks: reaches rising clock edge at Tick(200)
    await h.workspace.stepClockEdge(500);
    h.workspace.pollTelemetryNow();
    const ack200 = findAck(acks, 'StepClockEdge');
    expect(ack200?.stepOutcome).toBe('clock_edge_reached');
    expect(ack200?.ticksAdvanced).toBe(150n);
    expect(h.workspace.telemetry.tick).toBe(200n);
    assertComponentPinSignals(h.workspace, clk.id, { out: 1 });
    assertComponentPinSignals(h.workspace, clkNot.id, { out: 1 });

    // Next tick propagates clock edge fanout through clkNot -> clkLed
    await h.workspace.stepTick();
    h.workspace.pollTelemetryNow();
    expect(h.workspace.telemetry.tick).toBe(201n);
    assertComponentPinSignals(h.workspace, clkNot.id, { out: 0 });
    expect(h.workspace.getLedVisualState(clkLed).level).toBe(0);
  });

  it('T3-P4-04: StepClockEdge pairs cleanly with paused 0-delay io_switch poke and gated io_led', async () => {
    const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
    const clk = h.workspace.placeComponent('io_clock', makeGridCoords(0, 0), {
      params: { halfPeriodTicks: 4 },
    });
    const sw = h.workspace.placeComponent('io_switch', makeGridCoords(0, 6), {
      params: { defaultState: 0 },
    });
    const andGate = h.workspace.placeComponent('gate_and', makeGridCoords(6, 2));
    const led = h.workspace.placeComponent('io_led', makeGridCoords(12, 2));
    expect(clk && sw && andGate && led).toBeTruthy();
    if (!clk || !sw || !andGate || !led) return;

    wirePinToPin(h, clk, 'out', andGate, 'a');
    wirePinToPin(h, sw, 'out', andGate, 'b');
    wirePinToPin(h, andGate, 'out', led, 'in');
    await h.workspace.waitForWorkerSync();

    // Paused 0-delay poke at Tick(0)
    h.workspace.toggleSwitch(sw.id);
    h.workerTransport.stepScheduledSlice(16);
    h.workspace.pollTelemetryNow();
    expect(h.workspace.telemetry.tick).toBe(0n);
    assertComponentPinSignals(h.workspace, sw.id, { out: 1 });
    assertComponentPinSignals(h.workspace, andGate.id, { out: 0 });
    expect(h.workspace.getLedVisualState(led).level).toBe(0);

    // StepClockEdge jumps to Tick(4) where clk becomes 1, gate_and saw clk=0 at Tick(3)
    await h.workspace.stepClockEdge();
    h.workspace.pollTelemetryNow();
    expect(h.workspace.telemetry.tick).toBe(4n);
    assertComponentPinSignals(h.workspace, clk.id, { out: 1 });
    assertComponentPinSignals(h.workspace, andGate.id, { out: 0 });

    // Next tick propagates clk=1 & sw=1 -> gate_and=1 -> led=1
    await h.workspace.stepTick();
    h.workspace.pollTelemetryNow();
    expect(h.workspace.telemetry.tick).toBe(5n);
    assertComponentPinSignals(h.workspace, andGate.id, { out: 1 });
    expect(h.workspace.getLedVisualState(led).level).toBe(1);
  });

  it('T3-P4-05: Subcircuit flattening (NOR SR latch IC) preserves latched state across preserveState edit and Undo/Redo', async () => {
    const alloc = new ComponentIdAllocator();
    const srDef = buildNorSrLatchSubcircuit(alloc);
    const customIcs = createCustomIcRegistry([srDef]);

    const b = new CollisionFreeBuilder(alloc, customIcs, 'sr_root');
    const swS = b.place('io_switch', 'S', { defaultState: 0 });
    const swR = b.place('io_switch', 'R', { defaultState: 0 });
    const latch = b.place('custom_nor_sr_latch', 'LATCH');
    const ledQ = b.place('io_led', 'Q');
    const ledNQ = b.place('io_led', 'NQ');

    b.connect(b.pin(swS, 'out'), [b.pin(latch, 's')]);
    b.connect(b.pin(swR, 'out'), [b.pin(latch, 'r')]);
    b.connect(b.pin(latch, 'q'), [b.pin(ledQ, 'in')]);
    b.connect(b.pin(latch, 'nq'), [b.pin(ledNQ, 'in')]);

    const h = await makeHarness({
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject(
          't3-p4-05',
          'Flattened SR Latch Undo/Redo',
          '2026-01-01T00:00:00.000Z',
        ),
        schematic: b.buildSchematic(),
        customIcs: [srDef],
      },
    });
    await h.workspace.waitForWorkerSync();

    // Set S=1, R=0 -> 3 ticks -> return to S=0, R=0 -> 2 ticks => Q=1, ~Q=0
    h.workspace.toggleSwitch(swS.id);
    await runWorkerTicksAndPoll(h, 3);
    h.workspace.toggleSwitch(swS.id);
    await runWorkerTicksAndPoll(h, 2);
    expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
    expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);

    // Live preserveState edit: add external gate_not -> io_led
    const extraInv = h.workspace.placeComponent('gate_not', makeGridCoords(200, 0), {
      label: 'XINV',
    });
    const extraLed = h.workspace.placeComponent('io_led', makeGridCoords(208, 0), {
      label: 'XLED',
    });
    expect(extraInv && extraLed).toBeTruthy();
    if (!extraInv || !extraLed) return;
    wirePinToPin(h, extraInv, 'out', extraLed, 'in');
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();

    expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
    expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);

    await runWorkerTicksAndPoll(h, 1);
    assertComponentPinSignals(h.workspace, extraInv.id, { out: 1 });
    expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
    expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);

    // Undo preserves interned nested ComponentIds and latched Q=1, ~Q=0
    expect(h.workspace.undo()).toBe(true);
    await h.workspace.waitForWorkerSync();
    await runWorkerTicksAndPoll(h, 1);
    expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
    expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);

    // Redo preserves interned nested ComponentIds and latched Q=1, ~Q=0
    expect(h.workspace.redo()).toBe(true);
    await h.workspace.waitForWorkerSync();
    await runWorkerTicksAndPoll(h, 1);
    expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
    expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);
    expect(h.workspace.getLedVisualState(extraLed).level).toBe(1);
  });

  it('T3-P4-06: Reset reconciles heldButtons against active arenaGeneration across nextArena Gen 1 -> Gen 2 boundary', async () => {
    // Raw transport check targeting physicalButtonState.arenaGen boundary
    const session = createRawTransportSession(true);
    await session.waitForReady();
    const { sab: sab1 } = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 64 });
    const producer1 = new ArenaProducer(sab1);
    const reader1 = new ArenaReader(sab1);

    await session.sendAndWait({ type: 'InitArena', requestId: 1, sab: sab1, arenaGeneration: 1 });
    await session.sendAndWait({
      type: 'LoadNetlist',
      requestId: 2,
      netlistJson: JSON.stringify(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_button',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              params: {},
            },
          ],
          1,
          1,
        ),
      ),
      mode: 'coldReset',
      ringWriteIdxAtSend: 0,
    });

    // Step 1-2: Run in Gen 1, enqueue 5 dummy pokes (ringIdx=0..4) + ButtonSet(1, 0) at ringIdx=5
    await session.sendAndWait({ type: 'Run', requestId: 3 });
    for (let i = 0; i < 5; i++) {
      producer1.enqueue(asComponentId(999), INPUT_KIND_SWITCH_SET, (i % 2) as LogicLevel);
    }
    producer1.enqueue(asComponentId(1), INPUT_KIND_BUTTON_SET, 0);
    expect(producer1.getWriteIdx()).toBe(6);

    session.transport.stepScheduledSlice(16);
    expect(reader1.getRingStats().readIdx).toBe(6);
    await session.sendAndWait({ type: 'Pause', requestId: 4 });

    // Step 3: Allocate sab2 (Gen 2, maxNodes: 128) and grow via LoadNetlist('preserveState')
    const { sab: sab2 } = allocateArena({ arenaGeneration: 2, maxNodes: 128, ringCapacity: 64 });
    const producer2 = new ArenaProducer(sab2);
    const reader2 = new ArenaReader(sab2);

    const gen2Components: NetlistComponent[] = [
      {
        id: asComponentId(1),
        typeId: 'io_button',
        inputs: [],
        outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
        params: {},
      },
    ];
    for (let i = 1; i < 65; i++) {
      gen2Components.push({
        id: asComponentId(i + 1),
        typeId: 'io_switch',
        inputs: [],
        outputs: [{ bitWidth: 1, nodes: [asNodeId(i)] }],
        params: { defaultState: 0 },
      });
    }

    const growAck = await session.sendAndWait({
      type: 'LoadNetlist',
      requestId: 5,
      netlistJson: JSON.stringify(makeRawNetlist(gen2Components, 65, 2)),
      mode: 'preserveState',
      ringWriteIdxAtSend: 6,
      nextArena: { sab: sab2, arenaGeneration: 2 },
    });
    expect(growAck.type).toBe('CommandAck');
    expect(producer2.getWriteIdx()).toBe(0);

    // Step 4: Reset in Gen 2 at ringWriteIdxAtSend=0 with heldButtons=[1] and NO Gen 2 release.
    // Gen 1 ringIdx=5 MUST NOT falsely match Gen 2 writeIdx=0!
    await session.sendAndWait({
      type: 'Reset',
      requestId: 6,
      ringWriteIdxAtSend: 0,
      heldButtons: [asComponentId(1)],
    });
    expect(reader2.readNodeState(asNodeId(0))).toBe(1);

    // Step 5: Release on Gen 2 at ringIdx=0, drain, then Reset(ringWriteIdxAtSend=0, heldButtons=[1]) -> 0
    await session.sendAndWait({ type: 'Run', requestId: 7 });
    producer2.enqueue(asComponentId(1), INPUT_KIND_BUTTON_SET, 0);
    session.transport.stepScheduledSlice(32);
    expect(reader2.readNodeState(asNodeId(0))).toBe(0);

    await session.sendAndWait({
      type: 'Reset',
      requestId: 8,
      ringWriteIdxAtSend: 0,
      heldButtons: [asComponentId(1)],
    });
    expect(reader2.readNodeState(asNodeId(0))).toBe(0);

    // Step 6: High-level SimulationClient held button across preserveState 2x SAB growth + release + reset
    const { client, transport } = await makeClient({
      initialMaxNodes: 64,
      manualStepping: true,
    });
    await client.loadNetlist(
      makeRawNetlist(
        [
          {
            id: asComponentId(1),
            typeId: 'io_button',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
            params: {},
          },
          {
            id: asComponentId(2),
            typeId: 'gate_not',
            inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
            params: {},
          },
        ],
        2,
        1,
      ),
      'coldReset',
    );
    client.pokeInput(asComponentId(1), 'button', 1);
    transport.stepScheduledSlice(16);
    expect(client.readNodeState(asNodeId(0))).toBe(1);

    const grownList: NetlistComponent[] = [
      {
        id: asComponentId(1),
        typeId: 'io_button',
        inputs: [],
        outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
        params: {},
      },
      {
        id: asComponentId(2),
        typeId: 'gate_not',
        inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
        outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
        params: {},
      },
    ];
    for (let i = 2; i < 80; i++) {
      grownList.push({
        id: asComponentId(i + 1),
        typeId: 'io_switch',
        inputs: [],
        outputs: [{ bitWidth: 1, nodes: [asNodeId(i)] }],
        params: { defaultState: 0 },
      });
    }
    await client.loadNetlist(makeRawNetlist(grownList, 80, 2), 'preserveState');
    expect(client.getInputRingProgress()?.producerArenaGeneration).toBe(2);
    expect(client.readNodeState(asNodeId(0))).toBe(1);

    await client.reset();
    expect(client.readNodeState(asNodeId(0))).toBe(1);

    client.pokeInput(asComponentId(1), 'button', 0);
    transport.stepScheduledSlice(32);
    await client.reset();
    expect(client.readNodeState(asNodeId(0))).toBe(0);
  });

  it('T3-P4-07: 10_000-node netlist growth + MAX_SAFE_COMPONENT_ID + wrapped SPSC ring Reset fence', async () => {
    // Part A: SimulationClient 10_000-node netlist with MAX_SAFE_COMPONENT_ID button
    const { client, transport } = await makeClient({
      initialMaxNodes: 64,
      manualStepping: true,
    });
    const maxId = asComponentId(MAX_SAFE_COMPONENT_ID);
    const largeComponents: NetlistComponent[] = [
      {
        id: maxId,
        typeId: 'io_button',
        inputs: [],
        outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
        params: {},
      },
      {
        id: asComponentId(1),
        typeId: 'gate_not',
        inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
        outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
        params: {},
      },
    ];
    for (let i = 2; i < 10_000; i++) {
      largeComponents.push({
        id: asComponentId(i),
        typeId: 'io_switch',
        inputs: [],
        outputs: [{ bitWidth: 1, nodes: [asNodeId(i)] }],
        params: { defaultState: (i % 2) as LogicLevel },
      });
    }

    await client.loadNetlist(makeRawNetlist(largeComponents, 10_000, 1), 'coldReset');
    const sab2FromClient = transport.getArenaSab(2);
    expect(sab2FromClient).toBeDefined();
    if (sab2FromClient !== undefined) {
      expect(new ArenaReader(sab2FromClient).getMaxNodes()).toBeGreaterThanOrEqual(16_384);
    }

    client.pokeInput(maxId, 'button', 1);
    await client.stepTick();
    const snap = new Uint8Array(10_000);
    expect(client.readNodeStatesSnapshot(snap)).toBe(10_000);
    expect(snap[0]).toBe(1);
    expect(snap[1]).toBe(0);
    expect(snap[2]).toBe(0);
    expect(snap[9999]).toBe(1);

    // Part B: Raw transport wrapped SPSC ring (0xFFFF_FFFC -> 0x0000_0004) on Gen 2 10_000-node SAB
    const session = createRawTransportSession(true);
    await session.waitForReady();
    const { sab: rawSab1 } = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 64 });
    await session.sendAndWait({
      type: 'InitArena',
      requestId: 1,
      sab: rawSab1,
      arenaGeneration: 1,
    });
    await session.sendAndWait({
      type: 'LoadNetlist',
      requestId: 2,
      netlistJson: JSON.stringify(makeRawNetlist([], 1, 1)),
      mode: 'coldReset',
      ringWriteIdxAtSend: 0,
    });

    const { sab: rawSab2 } = allocateArena({
      arenaGeneration: 2,
      maxNodes: 16_384,
      ringCapacity: 64,
    });
    const u32Sab2 = new Uint32Array(rawSab2);
    Atomics.store(u32Sab2, U32_WRITE_IDX, 0xffff_fffc);
    Atomics.store(u32Sab2, U32_READ_IDX, 0xffff_fffc);

    await session.sendAndWait({
      type: 'LoadNetlist',
      requestId: 3,
      netlistJson: JSON.stringify(makeRawNetlist(largeComponents, 10_000, 2)),
      mode: 'coldReset',
      ringWriteIdxAtSend: 0,
      nextArena: { sab: rawSab2, arenaGeneration: 2 },
    });

    const producer2 = new ArenaProducer(rawSab2);
    const reader2 = new ArenaReader(rawSab2);
    await session.sendAndWait({ type: 'Run', requestId: 4 });

    // Enqueue 8 events wrapping 0xFFFF_FFFC -> 0x0000_0004; MAX_SAFE_COMPONENT_ID release at ringIdx=2
    for (let i = 0; i < 8; i++) {
      if (i === 6) {
        producer2.enqueue(maxId, INPUT_KIND_BUTTON_SET, 0);
      } else {
        producer2.enqueue(asComponentId(2), INPUT_KIND_SWITCH_SET, (i % 2) as LogicLevel);
      }
    }
    expect(producer2.getWriteIdx()).toBe(4);

    session.transport.stepScheduledSlice(16);
    expect(reader2.getRingStats().readIdx).toBe(4);

    await session.sendAndWait({
      type: 'Reset',
      requestId: 5,
      ringWriteIdxAtSend: 0xffff_fffe,
      heldButtons: [maxId],
    });
    expect(reader2.readNodeState(asNodeId(0))).toBe(0);
  });

  it('T3-P4-08: worker-sab and degraded-mock produce bit-identical telemetry and node_states across full command lifecycle', async () => {
    // 1. Initialize degraded-mock client
    vi.stubGlobal('crossOriginIsolated', false);
    vi.stubGlobal('isSecureContext', true);
    const clientMock = new SimulationClient({ strictIsolation: false });
    activeClients.push(clientMock);
    await clientMock.init();
    expect(clientMock.mode).toBe('degraded-mock');

    // 2. Initialize worker-sab client
    const { client: clientSab } = await makeClient({
      crossOriginIsolated: true,
      strictIsolation: true,
    });
    expect(clientSab.mode).toBe('worker-sab');

    // Build compiled Gated D-Latch + io_clock(P=5) + io_button + io_switch + gate_xor + io_led
    const alloc = new ComponentIdAllocator();
    const dLatchDef = buildDLatchesSubcircuit(alloc);
    const customIcs = createCustomIcRegistry([dLatchDef]);
    const b1 = new CollisionFreeBuilder(alloc, customIcs, 'parity1');
    const clk = b1.place('io_clock', 'CLK', { halfPeriodTicks: 5 });
    const btn = b1.place('io_button', 'BTN');
    const sw = b1.place('io_switch', 'SW', { defaultState: 0 });
    const xorGate = b1.place('gate_xor', 'XOR');
    const dLatch = b1.place('custom_d_latch', 'DLATCH');
    const led = b1.place('io_led', 'LED');

    b1.connect(b1.pin(btn, 'out'), [b1.pin(xorGate, 'a')]);
    b1.connect(b1.pin(sw, 'out'), [b1.pin(xorGate, 'b')]);
    b1.connect(b1.pin(xorGate, 'out'), [b1.pin(dLatch, 'd')]);
    b1.connect(b1.pin(clk, 'out'), [b1.pin(dLatch, 'e')]);
    b1.connect(b1.pin(dLatch, 'q'), [b1.pin(led, 'in')]);

    const interned = new Map<string, ComponentId>();
    const compiled1 = compileSchematic(b1.buildSchematic(), {
      netlistGeneration: 1,
      customIcs,
      allocator: alloc,
      internedPaths: interned,
    });
    expect(compiled1.ok).toBe(true);
    if (!compiled1.ok) return;

    const assertParity = (): void => {
      const tSab = clientSab.readTelemetry();
      const tMock = clientMock.readTelemetry();
      expect(tSab.tick).toBe(tMock.tick);
      expect(tSab.activeNodeCount).toBe(tMock.activeNodeCount);
      expect(tSab.appliedNetlistGen).toBe(tMock.appliedNetlistGen);

      const len = Math.max(1, tSab.activeNodeCount);
      const snapSab = new Uint8Array(len);
      const snapMock = new Uint8Array(len);
      expect(clientSab.readNodeStatesSnapshot(snapSab)).toBe(tSab.activeNodeCount);
      expect(clientMock.readNodeStatesSnapshot(snapMock)).toBe(tMock.activeNodeCount);
      expect([...snapSab]).toEqual([...snapMock]);
    };

    // Step 1: coldReset
    await clientSab.loadNetlist(compiled1.netlist, 'coldReset');
    await clientMock.loadNetlist(compiled1.netlist, 'coldReset');
    assertParity();

    // Step 2: 3x stepTick
    for (let i = 0; i < 3; i++) {
      await clientSab.stepTick();
      await clientMock.stepTick();
      assertParity();
    }

    // Step 3: pokeInput while Paused, flushed deterministically via setRunState(false)
    clientSab.pokeInput(sw.id, 'switch', 1);
    clientMock.pokeInput(sw.id, 'switch', 1);
    clientSab.pokeInput(btn.id, 'button', 1);
    clientMock.pokeInput(btn.id, 'button', 1);
    await clientSab.setRunState(false);
    await clientMock.setRunState(false);
    assertParity();

    // Step 4: stepClockEdge + 3x stepTick
    await clientSab.stepClockEdge();
    await clientMock.stepClockEdge();
    assertParity();

    for (let i = 0; i < 3; i++) {
      await clientSab.stepTick();
      await clientMock.stepTick();
      assertParity();
    }

    // Step 5: preserveState hot-reload (add gate_not, change io_clock halfPeriodTicks 5->3, switch defaultState 0->1)
    const updatedComponents = b1.buildSchematic().components.map((c) => {
      if (c.id === clk.id) {
        return { ...c, params: { halfPeriodTicks: 3 } };
      }
      if (c.id === sw.id) {
        return { ...c, params: { defaultState: 1 as LogicLevel } };
      }
      return c;
    });
    const extraInv: PlacedComponent = {
      id: alloc.allocate(),
      typeId: 'gate_not',
      ...makeGridCoords(192, 0),
      rotation: 0,
      label: 'EXTRA_INV',
      params: {},
    };
    const dLatchQ = getComponentPinWorldPositions(dLatch, customIcs).find((p) => p.name === 'q');
    const extraInvIn = getComponentPinWorldPositions(extraInv).find((p) => p.name === 'in');
    expect(dLatchQ && extraInvIn).toBeDefined();
    if (!dLatchQ || !extraInvIn) return;

    const extraPoints: readonly GridPoint[] = [
      { x: asGridX(dLatchQ.x + 1), y: dLatchQ.y },
      { x: asGridX(dLatchQ.x + 1), y: asGridY(-2) },
      { x: extraInvIn.x, y: asGridY(-2) },
      { x: extraInvIn.x, y: extraInvIn.y },
    ];
    const extraWires: WireSegment[] = [];
    for (let i = 0; i < extraPoints.length - 1; i++) {
      const p1 = extraPoints[i];
      const p2 = extraPoints[i + 1];
      if (p1 !== undefined && p2 !== undefined) {
        extraWires.push({
          id: asWireId(`parity_extra_${i}`),
          x1: p1.x,
          y1: p1.y,
          x2: p2.x,
          y2: p2.y,
          bitWidth: 1,
        });
      }
    }

    const compiled2 = compileSchematic(
      {
        components: [...updatedComponents, extraInv],
        wires: [...b1.buildSchematic().wires, ...extraWires],
      },
      {
        netlistGeneration: 2,
        customIcs,
        allocator: alloc,
        internedPaths: interned,
      },
    );
    expect(compiled2.ok).toBe(true);
    if (!compiled2.ok) return;

    await clientSab.loadNetlist(compiled2.netlist, 'preserveState');
    await clientMock.loadNetlist(compiled2.netlist, 'preserveState');
    assertParity();

    for (let i = 0; i < 2; i++) {
      await clientSab.stepTick();
      await clientMock.stepTick();
      assertParity();
    }

    // Step 6: reset with held button + 2x stepTick
    await clientSab.reset();
    await clientMock.reset();
    assertParity();

    for (let i = 0; i < 2; i++) {
      await clientSab.stepTick();
      await clientMock.stepTick();
      assertParity();
    }
  });

  it('T3-P4-09: SetTargetHz(25_000_000) + Run advances 50_000 ticks and StepTick implicitly pauses cleanly', async () => {
    const acks: WorkerToMainMessage[] = [];
    const { client, transport } = await makeClient({
      manualStepping: true,
      onWorkerToMain: (msg) => acks.push(msg),
    });

    await client.loadNetlist(
      makeRawNetlist(
        [
          {
            id: asComponentId(1),
            typeId: 'gate_not',
            inputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
            params: {},
          },
          {
            id: asComponentId(2),
            typeId: 'gate_not',
            inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
            params: {},
          },
          {
            id: asComponentId(3),
            typeId: 'gate_not',
            inputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
            params: {},
          },
          {
            id: asComponentId(4),
            typeId: 'io_clock',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(3)] }],
            params: { halfPeriodTicks: 10 },
          },
        ],
        4,
      ),
      'coldReset',
    );

    await client.setTargetHz(25_000_000);
    expect(client.readTelemetry().targetMilliHz).toBe(25_000_000_000n);

    await client.setRunState(true);
    expect(client.readTelemetry().simStatus).toBe(SIM_STATUS_RUNNING);

    transport.stepScheduledSlice(1);
    expect(client.readTelemetry().tick).toBe(25_000n);

    transport.stepScheduledSlice(2);
    expect(client.readTelemetry().tick).toBe(50_000n);

    await client.stepTick();
    const tAfterStep = client.readTelemetry();
    const ack = findAck(acks, 'StepTick');
    expect(tAfterStep.simStatus).toBe(SIM_STATUS_PAUSED);
    expect(tAfterStep.achievedMilliHz).toBe(0n);
    expect(tAfterStep.tick).toBe(50_001n);
    expect(ack?.stepOutcome).toBe('tick_advanced');
    expect(ack?.ticksAdvanced).toBe(1n);
  });

  it('T3-P4-10: COOP/COEP isolation modes, WorkspaceLogic CommandError recovery, and 25 MHz full lifecycle', async () => {
    // 1. crossOriginIsolated = false, strictIsolation = true -> rejects
    vi.stubGlobal('crossOriginIsolated', false);
    vi.stubGlobal('isSecureContext', true);
    const strictClient = new SimulationClient({ strictIsolation: true });
    activeClients.push(strictClient);
    let caughtStrict: unknown = null;
    try {
      await strictClient.init();
    } catch (err) {
      caughtStrict = err;
    }
    expect(caughtStrict).toBeInstanceOf(SimulationBridgeError);
    if (caughtStrict instanceof SimulationBridgeError) {
      expect(caughtStrict.code).toBe('CROSS_ORIGIN_ISOLATION_MISSING');
    }
    expect(strictClient.mode).toBe('uninitialized');

    const strictHarness = await makeHarness({
      crossOriginIsolated: false,
      strictIsolation: true,
      autoStartPolling: false,
    });
    expect(strictHarness.workspace.clientMode).toBe('uninitialized');
    expect(strictHarness.workspace.isSabIsolated).toBe(false);
    expect(strictHarness.workspace.workerError?.code).toBe('CROSS_ORIGIN_ISOLATION_MISSING');

    // 2. crossOriginIsolated = false, strictIsolation = false -> degraded-mock fallback
    const degradedHarness = await makeHarness({
      crossOriginIsolated: false,
      strictIsolation: false,
      autoStartPolling: false,
    });
    expect(degradedHarness.workspace.clientMode).toBe('degraded-mock');
    expect(degradedHarness.workspace.isSabIsolated).toBe(false);
    expect(degradedHarness.workspace.isolationError?.code).toBe('CROSS_ORIGIN_ISOLATION_MISSING');

    degradedHarness.workspace.placeComponent('gate_not', makeGridCoords(0, 0));
    await degradedHarness.workspace.waitForWorkerSync();
    await degradedHarness.workspace.stepTick();
    degradedHarness.workspace.pollTelemetryNow();
    expect(degradedHarness.workspace.telemetry.tick).toBe(1n);

    // 2b. isSecureContext = false variants (non-secure degraded fallback + isolated non-strict check)
    const insecureDegradedHarness = await makeHarness({
      crossOriginIsolated: false,
      isSecureContext: false,
      strictIsolation: false,
      autoStartPolling: false,
    });
    expect(insecureDegradedHarness.workspace.clientMode).toBe('degraded-mock');
    expect(insecureDegradedHarness.workspace.isSabIsolated).toBe(false);
    expect(insecureDegradedHarness.workspace.isolationError?.code).toBe(
      'CROSS_ORIGIN_ISOLATION_MISSING',
    );
    expect(insecureDegradedHarness.workspace.isolationError?.message).toContain('Secure Context');

    const isolatedInsecureHarness = await makeHarness({
      crossOriginIsolated: true,
      isSecureContext: false,
      strictIsolation: false,
      autoStartPolling: false,
    });
    expect(isolatedInsecureHarness.workspace.clientMode).toBe('worker-sab');
    expect(isolatedInsecureHarness.workspace.isSabIsolated).toBe(true);
    expect(isolatedInsecureHarness.workspace.isolationError).toBeNull();
    expect(isolatedInsecureHarness.workspace.workerError).toBeNull();

    // 3. crossOriginIsolated = true, isSecureContext = true -> worker-sab + recovery + 25 MHz lifecycle
    const h = await makeHarness({
      crossOriginIsolated: true,
      isSecureContext: true,
      strictIsolation: true,
      manualStepping: true,
      autoStartPolling: false,
    });
    expect(h.workspace.clientMode).toBe('worker-sab');
    expect(h.workspace.isSabIsolated).toBe(true);
    expect(h.workspace.isolationError).toBeNull();
    expect(h.workspace.workerError).toBeNull();

    // Inject invalid netlist CommandError directly through simClient, observe workerError, then recover
    const multiDriverNetlist: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 1,
      nodeCount: 1,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_switch',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(2),
          typeId: 'io_switch',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: { defaultState: 1 },
        },
      ],
    };
    let caughtInvalid: unknown = null;
    try {
      await h.simClient.loadNetlist(multiDriverNetlist, 'preserveState');
    } catch (err) {
      caughtInvalid = err;
    }
    expect(caughtInvalid).toBeInstanceOf(SimulationBridgeError);
    h.workspace.pollTelemetryNow();
    expect(h.workspace.workerError?.code).toBe('NETLIST_VALIDATION_ERROR');

    // Recover cleanly with valid workspace edit
    const clk = h.workspace.placeComponent('io_clock', makeGridCoords(0, 0), {
      params: { halfPeriodTicks: 10 },
    });
    const inv = h.workspace.placeComponent('gate_not', makeGridCoords(6, 0));
    expect(clk && inv).toBeTruthy();
    if (!clk || !inv) return;
    wirePinToPin(h, clk, 'out', inv, 'in');
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();
    expect(h.workspace.workerError).toBeNull();

    // Full 25 MHz Run -> live preserveState -> Pause -> StepTick lifecycle
    await h.workspace.setTargetHz(25_000_000);
    await h.workspace.setRunState(true);
    h.workerTransport.stepScheduledSlice(0.4);
    h.workspace.pollTelemetryNow();
    expect(h.workspace.telemetry.tick).toBe(10_000n);
    expect(h.workspace.telemetry.simStatus).toBe(SIM_STATUS_RUNNING);

    const led = h.workspace.placeComponent('io_led', makeGridCoords(12, 0));
    expect(led).not.toBeNull();
    if (led === null) return;
    wirePinToPin(h, inv, 'out', led, 'in');
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();

    await h.workspace.setRunState(false);
    h.workspace.pollTelemetryNow();
    expect(h.workspace.telemetry.simStatus).toBe(SIM_STATUS_PAUSED);
    expect(h.workspace.telemetry.achievedMilliHz).toBe(0n);

    const tickBeforeStep = h.workspace.telemetry.tick;
    await h.workspace.stepTick();
    h.workspace.pollTelemetryNow();
    expect(h.workspace.telemetry.tick).toBe(tickBeforeStep + 1n);
    expect(h.workspace.telemetry.simStatus).toBe(SIM_STATUS_PAUSED);
  });
});
