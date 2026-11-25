import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ComponentId,
  ComponentIdAllocator,
  type CustomIcRegistry,
  type FlattenedNetlist,
  type LogicLevel,
  MAX_SAFE_COMPONENT_ID,
  type NetlistComponent,
  type PlacedComponent,
  type SchematicDocument,
  asComponentId,
  asNodeId,
  asWireId,
  compileSchematic,
  createCustomIcRegistry,
  createEmptyProject,
  getComponentPinWorldPositions,
} from '../core';
import { createWorkspaceStore } from '../ui/state/workspace.svelte';
import {
  formatFrequencyHz,
  formatFrequencyMilliHz,
  formatTickCount,
} from '../ui/state/workspaceLogic';
import {
  ARENA_LAYOUT_VERSION,
  ARENA_MAGIC,
  ArenaReader,
  type BackendCommandResult,
  INPUT_KIND_BUTTON_SET,
  INPUT_KIND_SWITCH_SET,
  type MainToWorkerMessage,
  MockSimBackend,
  RING_CONSUMER_OFFSET,
  RING_PRODUCER_OFFSET,
  RING_SLOTS_OFFSET,
  SIM_STATUS_PAUSED,
  SIM_STATUS_RUNNING,
  type SimBackend,
  SimulationClient,
  type StepClockEdgeResult,
  WasmSimBackend,
  type WorkerToMainMessage,
  createDefaultSimBackend,
  validateArenaHeader,
} from '../worker';
import {
  buildClockedBlinkerCircuit,
  buildGateSmokeCircuit,
  buildHalfAdderSubcircuit,
  buildNandSrLatchCircuit,
  makeGridCoords,
} from './circuits';
import {
  type E2EWorkspaceHarness,
  assertComponentPinSignals,
  createE2EWorkspaceHarness,
  readSabNodeLogicLevel,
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
    readonly onMainToWorker?: (msg: MainToWorkerMessage) => void;
    readonly onWorkerToMain?: (msg: WorkerToMainMessage) => void;
  } = {},
): Promise<{
  readonly client: SimulationClient;
  readonly transport: InMemoryWorkerTransport;
}> {
  vi.stubGlobal('crossOriginIsolated', true);
  vi.stubGlobal('isSecureContext', true);
  const transport = new InMemoryWorkerTransport({
    manualStepping: options.manualStepping ?? false,
    ...(options.onMainToWorker !== undefined ? { onMainToWorker: options.onMainToWorker } : {}),
    ...(options.onWorkerToMain !== undefined ? { onWorkerToMain: options.onWorkerToMain } : {}),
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

describe('Phase 4 Tier 1: Simulation Engine Features (Happy Path)', () => {
  // ---------------------------------------------------------------------------
  // Group 1A: Built-In Components (COMP-001..010)
  // ---------------------------------------------------------------------------
  describe('Group 1A: Built-In Components (COMP-001..010)', () => {
    it('T1-P4-A1: gate_not (COMP-001) settles 0->1 on Tick(0)->Tick(1) and follows full truth table', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const sw = h.workspace.placeComponent('io_switch', makeGridCoords(0, 2), {
        label: 'SW',
        params: { defaultState: 0 },
      });
      const inv = h.workspace.placeComponent('gate_not', makeGridCoords(6, 2), { label: 'INV' });
      const led = h.workspace.placeComponent('io_led', makeGridCoords(12, 2), { label: 'LED' });
      expect(sw).not.toBeNull();
      expect(inv).not.toBeNull();
      expect(led).not.toBeNull();
      if (sw === null || inv === null || led === null) return;

      wirePinToPin(h, sw, 'out', inv, 'in');
      wirePinToPin(h, inv, 'out', led, 'in');
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();

      const swNodes = h.workspace.getComponentPinNodes(sw.id);
      const invNodes = h.workspace.getComponentPinNodes(inv.id);
      expect(swNodes?.out).toBeDefined();
      expect(invNodes?.out).toBeDefined();
      if (swNodes?.out === undefined || invNodes?.out === undefined) return;

      expect(h.workspace.telemetry.tick).toBe(0n);
      assertComponentPinSignals(h.workspace, sw.id, { out: 0 });
      assertComponentPinSignals(h.workspace, inv.id, { in: 0, out: 0 });
      expect(h.workspace.getLedVisualState(led).level).toBe(0);

      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.telemetry.tick).toBe(1n);
      assertComponentPinSignals(h.workspace, inv.id, { in: 0, out: 1 });
      expect(h.workspace.getLedVisualState(led).level).toBe(1);

      // 0-delay primary input poke updates switch in SAB node_states at 0 ticks;
      // downstream gate_not stays at its old value until stepTick().
      h.workspace.toggleSwitch(sw.id);
      h.workerTransport.stepScheduledSlice(16);
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.tick).toBe(1n);
      expect(readSabNodeLogicLevel(h, swNodes.out)).toBe(1);
      expect(readSabNodeLogicLevel(h, invNodes.out)).toBe(1);
      assertComponentPinSignals(h.workspace, sw.id, { out: 1 });
      assertComponentPinSignals(h.workspace, inv.id, { out: 1 });

      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.telemetry.tick).toBe(2n);
      expect(readSabNodeLogicLevel(h, invNodes.out)).toBe(0);
      assertComponentPinSignals(h.workspace, inv.id, { in: 1, out: 0 });
      expect(h.workspace.getLedVisualState(led).level).toBe(0);

      h.workspace.toggleSwitch(sw.id);
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.telemetry.tick).toBe(3n);
      assertComponentPinSignals(h.workspace, inv.id, { in: 0, out: 1 });
    });

    it('T1-P4-A2: gate_and (COMP-002) and gate_nand (COMP-003) execute exhaustive 4-row truth tables', async () => {
      const alloc = new ComponentIdAllocator();
      const fixture = buildGateSmokeCircuit(alloc);
      const h = await makeHarness({
        autoStartPolling: false,
        initialProject: {
          ...createEmptyProject('p4-a2', 'AND/NAND Truth Table', '2026-01-01T00:00:00.000Z'),
          schematic: fixture.schematic,
        },
      });
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();

      const swA = fixture.schematic.components.find((c) => c.label === 'A');
      const swB = fixture.schematic.components.find((c) => c.label === 'B');
      const andGate = fixture.schematic.components.find((c) => c.label === 'AND_AB');
      const nandGate = fixture.schematic.components.find((c) => c.label === 'NAND_AB');
      expect(swA && swB && andGate && nandGate).toBeDefined();
      if (!swA || !swB || !andGate || !nandGate) return;

      // Tick(0): all gate outputs start 0
      assertComponentPinSignals(h.workspace, andGate.id, { out: 0 });
      assertComponentPinSignals(h.workspace, nandGate.id, { out: 0 });

      const rows: readonly (readonly [LogicLevel, LogicLevel, LogicLevel, LogicLevel])[] = [
        [0, 0, 0, 1],
        [0, 1, 0, 1],
        [1, 0, 0, 1],
        [1, 1, 1, 0],
        [0, 0, 0, 1],
      ];

      let curA: LogicLevel = 0;
      let curB: LogicLevel = 0;
      for (const [a, b, expAnd, expNand] of rows) {
        if (curA !== a) {
          h.workspace.toggleSwitch(swA.id);
          curA = a;
        }
        if (curB !== b) {
          h.workspace.toggleSwitch(swB.id);
          curB = b;
        }
        await runWorkerTicksAndPoll(h, 1);
        assertComponentPinSignals(h.workspace, andGate.id, { out: expAnd });
        assertComponentPinSignals(h.workspace, nandGate.id, { out: expNand });
      }
    });

    it('T1-P4-A3: gate_or (COMP-004), gate_nor (COMP-005), and gate_xor (COMP-006) execute exhaustive 4-row truth tables', async () => {
      const alloc = new ComponentIdAllocator();
      const fixture = buildGateSmokeCircuit(alloc);
      const h = await makeHarness({
        autoStartPolling: false,
        initialProject: {
          ...createEmptyProject('p4-a3', 'OR/NOR/XOR Truth Table', '2026-01-01T00:00:00.000Z'),
          schematic: fixture.schematic,
        },
      });
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();

      const swA = fixture.schematic.components.find((c) => c.label === 'A');
      const swB = fixture.schematic.components.find((c) => c.label === 'B');
      const orGate = fixture.schematic.components.find((c) => c.label === 'OR_AB');
      const norGate = fixture.schematic.components.find((c) => c.label === 'NOR_AB');
      const xorGate = fixture.schematic.components.find((c) => c.label === 'XOR_AB');
      expect(swA && swB && orGate && norGate && xorGate).toBeDefined();
      if (!swA || !swB || !orGate || !norGate || !xorGate) return;

      // Tick(0): power-on reset state is 0 for all gates
      assertComponentPinSignals(h.workspace, norGate.id, { out: 0 });

      const rows: readonly (readonly [
        LogicLevel,
        LogicLevel,
        LogicLevel,
        LogicLevel,
        LogicLevel,
      ])[] = [
        [0, 0, 0, 1, 0],
        [0, 1, 1, 0, 1],
        [1, 0, 1, 0, 1],
        [1, 1, 1, 0, 0],
        [1, 0, 1, 0, 1],
        [0, 0, 0, 1, 0],
      ];

      let curA: LogicLevel = 0;
      let curB: LogicLevel = 0;
      for (const [a, b, expOr, expNor, expXor] of rows) {
        if (curA !== a) {
          h.workspace.toggleSwitch(swA.id);
          curA = a;
        }
        if (curB !== b) {
          h.workspace.toggleSwitch(swB.id);
          curB = b;
        }
        await runWorkerTicksAndPoll(h, 1);
        assertComponentPinSignals(h.workspace, orGate.id, { out: expOr });
        assertComponentPinSignals(h.workspace, norGate.id, { out: expNor });
        assertComponentPinSignals(h.workspace, xorGate.id, { out: expXor });
      }
    });

    it('T1-P4-A4: io_button (COMP-007) momentary poke and io_switch (COMP-008) defaultState: 1 + Reset', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const btn = h.workspace.placeComponent('io_button', makeGridCoords(0, 0), { label: 'BTN' });
      const btnInv = h.workspace.placeComponent('gate_not', makeGridCoords(6, 0), {
        label: 'BTN_INV',
      });
      const ledBtn = h.workspace.placeComponent('io_led', makeGridCoords(12, 0), {
        label: 'L_BTN',
      });
      const sw = h.workspace.placeComponent('io_switch', makeGridCoords(0, 6), {
        label: 'SW',
        params: { defaultState: 1 },
      });
      const ledSw = h.workspace.placeComponent('io_led', makeGridCoords(6, 6), { label: 'L_SW' });
      expect(btn && btnInv && ledBtn && sw && ledSw).toBeTruthy();
      if (!btn || !btnInv || !ledBtn || !sw || !ledSw) return;

      wirePinToPin(h, btn, 'out', btnInv, 'in');
      wirePinToPin(h, btnInv, 'out', ledBtn, 'in');
      wirePinToPin(h, sw, 'out', ledSw, 'in');
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();

      const btnNodes = h.workspace.getComponentPinNodes(btn.id);
      const btnInvNodes = h.workspace.getComponentPinNodes(btnInv.id);
      expect(btnNodes?.out).toBeDefined();
      expect(btnInvNodes?.out).toBeDefined();
      if (btnNodes?.out === undefined || btnInvNodes?.out === undefined) return;

      expect(h.workspace.telemetry.tick).toBe(0n);
      assertComponentPinSignals(h.workspace, btn.id, { out: 0 });
      assertComponentPinSignals(h.workspace, btnInv.id, { out: 0 });
      assertComponentPinSignals(h.workspace, sw.id, { out: 1 });
      expect(h.workspace.getLedVisualState(ledSw).level).toBe(1);

      // Settle btnInv -> 1 at Tick(1)
      await h.workspace.stepTick();
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.tick).toBe(1n);
      expect(readSabNodeLogicLevel(h, btnInvNodes.out)).toBe(1);

      // Momentary press takes effect in SAB node_states at 0 ticks; gate_not waits for stepTick()
      h.workspace.pressButton(btn.id);
      h.workerTransport.stepScheduledSlice(16);
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.tick).toBe(1n);
      expect(readSabNodeLogicLevel(h, btnNodes.out)).toBe(1);
      expect(readSabNodeLogicLevel(h, btnInvNodes.out)).toBe(1);
      assertComponentPinSignals(h.workspace, btn.id, { out: 1 });
      expect(h.workspace.getLedVisualState(ledBtn).level).toBe(1);

      await h.workspace.stepTick();
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.tick).toBe(2n);
      expect(readSabNodeLogicLevel(h, btnInvNodes.out)).toBe(0);
      expect(h.workspace.getLedVisualState(ledBtn).level).toBe(0);

      // Momentary release takes effect in SAB node_states at 0 ticks; gate_not waits for stepTick()
      h.workspace.releaseButton(btn.id);
      h.workerTransport.stepScheduledSlice(32);
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.tick).toBe(2n);
      expect(readSabNodeLogicLevel(h, btnNodes.out)).toBe(0);
      expect(readSabNodeLogicLevel(h, btnInvNodes.out)).toBe(0);
      assertComponentPinSignals(h.workspace, btn.id, { out: 0 });

      await h.workspace.stepTick();
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.tick).toBe(3n);
      expect(readSabNodeLogicLevel(h, btnInvNodes.out)).toBe(1);
      expect(h.workspace.getLedVisualState(ledBtn).level).toBe(1);

      // Toggle switch off, then Reset restores defaultState: 1
      h.workspace.toggleSwitch(sw.id);
      await h.workspace.stepTick();
      h.workspace.pollTelemetryNow();
      assertComponentPinSignals(h.workspace, sw.id, { out: 0 });

      await h.workspace.reset();
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.tick).toBe(0n);
      assertComponentPinSignals(h.workspace, sw.id, { out: 1 });
      expect(h.workspace.getLedVisualState(ledSw).level).toBe(1);
    });

    it('T1-P4-A5: io_clock (COMP-009) generates 50% duty cycle and io_led (COMP-010) strips UI color on wire', async () => {
      const h = await makeHarness({ autoStartPolling: false });
      const clk = h.workspace.placeComponent('io_clock', makeGridCoords(0, 2), {
        label: 'CLK',
        params: { halfPeriodTicks: 4 },
      });
      const inv = h.workspace.placeComponent('gate_not', makeGridCoords(6, 2), { label: 'INV' });
      const led = h.workspace.placeComponent('io_led', makeGridCoords(12, 2), {
        label: 'LED',
        params: { color: 'green' },
      });
      expect(clk && inv && led).toBeTruthy();
      if (!clk || !inv || !led) return;

      wirePinToPin(h, clk, 'out', inv, 'in');
      wirePinToPin(h, inv, 'out', led, 'in');
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();

      const netlistLed = h.workspace.lastValidNetlist?.components.find((c) => c.id === led.id);
      expect(netlistLed).toBeDefined();
      expect(netlistLed?.typeId).toBe('io_led');
      expect(netlistLed?.params).toEqual({});
      expect('color' in (netlistLed?.params ?? {})).toBe(false);

      const expectedClk: readonly LogicLevel[] = [0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0];
      const expectedInv: readonly LogicLevel[] = [0, 1, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1];

      for (let tick = 0; tick < expectedClk.length; tick++) {
        if (tick > 0) {
          await runWorkerTicksAndPoll(h, 1);
        }
        expect(h.workspace.telemetry.tick).toBe(BigInt(tick));
        assertComponentPinSignals(h.workspace, clk.id, { out: expectedClk[tick] ?? 0 });
        assertComponentPinSignals(h.workspace, inv.id, { out: expectedInv[tick] ?? 0 });
      }
    });

    it('T1-P4-A6: multi-stage combinational chain enforces strict 1 tick = 1 gate delay ripple', async () => {
      const h = await makeHarness({ autoStartPolling: false });
      const sw = h.workspace.placeComponent('io_switch', makeGridCoords(0, 2), {
        label: 'SW',
        params: { defaultState: 0 },
      });
      expect(sw).not.toBeNull();
      if (sw === null) return;

      const gates: PlacedComponent[] = [];
      for (let i = 0; i < 5; i++) {
        const g = h.workspace.placeComponent('gate_not', makeGridCoords(4 + i * 4, 2), {
          label: `G${i + 1}`,
        });
        expect(g).not.toBeNull();
        if (g === null) return;
        gates.push(g);
      }
      const led = h.workspace.placeComponent('io_led', makeGridCoords(24, 2), { label: 'OUT' });
      expect(led).not.toBeNull();
      if (led === null) return;

      let prev: PlacedComponent = sw;
      for (const g of gates) {
        wirePinToPin(h, prev, 'out', g, 'in');
        prev = g;
      }
      wirePinToPin(h, prev, 'out', led, 'in');
      await h.workspace.waitForWorkerSync();

      // Settle steady-state chain: sw=0 -> G1=1, G2=0, G3=1, G4=0, G5=1
      await runWorkerTicksAndPoll(h, 6);
      const settled: readonly LogicLevel[] = [1, 0, 1, 0, 1];
      for (let i = 0; i < gates.length; i++) {
        const g = gates[i];
        if (g !== undefined) {
          assertComponentPinSignals(h.workspace, g.id, { out: settled[i] ?? 0 });
        }
      }

      // Toggle sw=1: 0-delay switch update, gates unchanged before next tick
      h.workspace.toggleSwitch(sw.id);
      h.workspace.pollTelemetryNow();
      assertComponentPinSignals(h.workspace, sw.id, { out: 1 });
      const g0 = gates[0];
      if (g0 !== undefined) {
        assertComponentPinSignals(h.workspace, g0.id, { out: 1 });
      }

      // Each tick advances the wavefront by exactly one gate stage
      const expectedPerStep: readonly (readonly LogicLevel[])[] = [
        [0, 0, 1, 0, 1],
        [0, 1, 1, 0, 1],
        [0, 1, 0, 0, 1],
        [0, 1, 0, 1, 1],
        [0, 1, 0, 1, 0],
      ];
      for (const expectedRow of expectedPerStep) {
        await runWorkerTicksAndPoll(h, 1);
        for (let i = 0; i < gates.length; i++) {
          const g = gates[i];
          if (g !== undefined) {
            assertComponentPinSignals(h.workspace, g.id, { out: expectedRow[i] ?? 0 });
          }
        }
      }
      expect(h.workspace.getLedVisualState(led).level).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------
  // Group 1B: Timing, Clocks, Stepping & Speed (REQ-SIM-001..010)
  // ---------------------------------------------------------------------------
  describe('Group 1B: Timing, Stepping, Clocks & Speed', () => {
    it('T1-P4-B1: StepTick advances exactly 1 tick and implicitly pauses a Running simulation', async () => {
      const acks: WorkerToMainMessage[] = [];
      const alloc = new ComponentIdAllocator();
      const fixture = buildClockedBlinkerCircuit(alloc, {
        halfPeriodTicks: 5,
        defaultSwitchState: 1,
      });
      const h = await makeHarness({
        manualStepping: true,
        autoStartPolling: false,
        workerHooks: {
          onWorkerToMain: (msg) => acks.push(msg),
        },
        initialProject: {
          ...createEmptyProject('p4-b1', 'StepTick Pause', '2026-01-01T00:00:00.000Z'),
          schematic: fixture.schematic,
        },
      });
      await h.workspace.waitForWorkerSync();

      await h.workspace.setTargetHz(100);
      await h.workspace.setRunState(true);
      h.workerTransport.stepScheduledSlice(50);
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.simStatus).toBe(SIM_STATUS_RUNNING);
      const tickBeforeStep = h.workspace.telemetry.tick;

      await h.workspace.stepTick();
      h.workspace.pollTelemetryNow();

      expect(h.workspace.telemetry.simStatus).toBe(SIM_STATUS_PAUSED);
      expect(h.workspace.telemetry.achievedMilliHz).toBe(0n);
      expect(h.workspace.telemetry.tick).toBe(tickBeforeStep + 1n);

      const ack = findAck(acks, 'StepTick');
      expect(ack?.stepOutcome).toBe('tick_advanced');
      expect(ack?.ticksAdvanced).toBe(1n);
    });

    it('T1-P4-B2: StepClockEdge advances to exact rising/falling edges for single and multiple clocks', async () => {
      const acks: WorkerToMainMessage[] = [];
      const { client } = await makeClient({
        onWorkerToMain: (msg) => acks.push(msg),
      });

      const netlist = makeRawNetlist(
        [
          {
            id: asComponentId(1),
            typeId: 'io_clock',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
            params: { halfPeriodTicks: 3 },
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
            typeId: 'gate_xor',
            inputs: [
              { bitWidth: 1, nodes: [asNodeId(0)] },
              { bitWidth: 1, nodes: [asNodeId(1)] },
            ],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
            params: {},
          },
        ],
        3,
      );
      await client.loadNetlist(netlist, 'coldReset');

      const expectedEdges: readonly (readonly [
        bigint,
        bigint,
        LogicLevel,
        LogicLevel,
        LogicLevel,
      ])[] = [
        [3n, 3n, 1, 0, 0],
        [5n, 2n, 1, 1, 1],
        [6n, 1n, 0, 1, 0],
        [9n, 3n, 1, 1, 1],
        [10n, 1n, 1, 0, 0],
        [12n, 2n, 0, 0, 1],
        [15n, 3n, 1, 1, 0],
      ];

      for (const [expTick, expAdvanced, expClkA, expClkB, expXorAtEdge] of expectedEdges) {
        await client.stepClockEdge();
        const telemetry = client.readTelemetry();
        const ack = findAck(acks, 'StepClockEdge');
        expect(telemetry.tick).toBe(expTick);
        expect(ack?.stepOutcome).toBe('clock_edge_reached');
        expect(ack?.ticksAdvanced).toBe(expAdvanced);
        expect(client.readNodeState(asNodeId(0))).toBe(expClkA);
        expect(client.readNodeState(asNodeId(1))).toBe(expClkB);
        expect(client.readNodeState(asNodeId(2))).toBe(expXorAtEdge);
      }

      // Next edge at T_edge = 18 flips clkA (1->0) while clkB = 1: gate_xor holds 0 at T_edge,
      // then transitions to 1 at T_edge + 1 (verifying StepClockEdge queues clock fanout).
      await client.stepClockEdge();
      const ack18 = findAck(acks, 'StepClockEdge');
      expect(client.readTelemetry().tick).toBe(18n);
      expect(ack18?.stepOutcome).toBe('clock_edge_reached');
      expect(ack18?.ticksAdvanced).toBe(3n);
      expect(client.readNodeState(asNodeId(0))).toBe(0);
      expect(client.readNodeState(asNodeId(1))).toBe(1);
      expect(client.readNodeState(asNodeId(2))).toBe(0);

      await client.stepTick();
      expect(client.readTelemetry().tick).toBe(19n);
      expect(client.readNodeState(asNodeId(2))).toBe(1);
    });

    it('T1-P4-B3: StepClockEdge fast-forwards idle circuits in O(1) time with halfPeriodTicks = 1_000_000_000', async () => {
      const acks: WorkerToMainMessage[] = [];
      const { client } = await makeClient({
        onWorkerToMain: (msg) => acks.push(msg),
      });

      const giantHalf = 1_000_000_000;
      await client.loadNetlist(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_clock',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              params: { halfPeriodTicks: giantHalf },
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
        ),
        'coldReset',
      );

      const startMs = performance.now();
      await client.stepClockEdge();
      const elapsedMs = performance.now() - startMs;

      const telemetry = client.readTelemetry();
      const ack = findAck(acks, 'StepClockEdge');
      expect(elapsedMs).toBeLessThan(250);
      expect(telemetry.tick).toBe(1_000_000_000n);
      expect(ack?.stepOutcome).toBe('clock_edge_reached');
      expect(ack?.ticksAdvanced).toBe(1_000_000_000n);
      expect(client.readNodeState(asNodeId(0))).toBe(1);
      // Pre-edge gate_not output remains 1 at T_edge, then flips to 0 on stepTick() at T_edge + 1
      expect(client.readNodeState(asNodeId(1))).toBe(1);

      await client.stepTick();
      expect(client.readTelemetry().tick).toBe(1_000_000_001n);
      expect(client.readNodeState(asNodeId(1))).toBe(0);
    });

    it('T1-P4-B4: continuous Run, Pause, and SetTargetHz update SAB status and achievedMilliHz telemetry', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const clk = h.workspace.placeComponent('io_clock', makeGridCoords(0, 0), {
        params: { halfPeriodTicks: 2 },
      });
      expect(clk).not.toBeNull();
      await h.workspace.waitForWorkerSync();

      await h.workspace.setTargetHz(1000);
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.targetMilliHz).toBe(1_000_000n);
      expect(h.workspace.telemetry.simStatus).toBe(SIM_STATUS_PAUSED);

      await h.workspace.setRunState(true);
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.simStatus).toBe(SIM_STATUS_RUNNING);

      // Advance deterministic worker slices across >250ms window
      const sliceTimes = [50, 100, 150, 200, 260, 310];
      for (const t of sliceTimes) {
        h.workerTransport.stepScheduledSlice(t);
      }
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.tick).toBeGreaterThan(0n);
      expect(h.workspace.telemetry.achievedMilliHz).toBeGreaterThan(0n);

      await h.workspace.setRunState(false);
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.simStatus).toBe(SIM_STATUS_PAUSED);
      expect(h.workspace.telemetry.achievedMilliHz).toBe(0n);
    });

    it('T1-P4-B5: cross-coupled NAND SR latch holds Set and Reset states via async feedback (REQ-SIM-006)', async () => {
      const alloc = new ComponentIdAllocator();
      const fixture = buildNandSrLatchCircuit(alloc);
      const h = await makeHarness({
        autoStartPolling: false,
        initialProject: {
          ...createEmptyProject('p4-b5', 'NAND SR Latch', '2026-01-01T00:00:00.000Z'),
          schematic: fixture.schematic,
        },
      });
      await h.workspace.waitForWorkerSync();

      const swSetBar = fixture.schematic.components.find((c) => c.label === '~S');
      const swResetBar = fixture.schematic.components.find((c) => c.label === '~R');
      const ledQ = fixture.schematic.components.find((c) => c.label === 'Q');
      const ledNQ = fixture.schematic.components.find((c) => c.label === '~Q');
      expect(swSetBar && swResetBar && ledQ && ledNQ).toBeDefined();
      if (!swSetBar || !swResetBar || !ledQ || !ledNQ) return;

      // Active-low Set: (~S=0, ~R=1) => Q=1, ~Q=0
      h.workspace.toggleSwitch(swSetBar.id);
      await runWorkerTicksAndPoll(h, 4);
      expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
      expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);

      // Hold: (~S=1, ~R=1) => keeps Q=1, ~Q=0
      h.workspace.toggleSwitch(swSetBar.id);
      await runWorkerTicksAndPoll(h, 4);
      expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
      expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);

      // Active-low Reset: (~S=1, ~R=0) => Q=0, ~Q=1
      h.workspace.toggleSwitch(swResetBar.id);
      await runWorkerTicksAndPoll(h, 4);
      expect(h.workspace.getLedVisualState(ledQ).level).toBe(0);
      expect(h.workspace.getLedVisualState(ledNQ).level).toBe(1);

      // Hold: (~S=1, ~R=1) => keeps Q=0, ~Q=1
      h.workspace.toggleSwitch(swResetBar.id);
      await runWorkerTicksAndPoll(h, 4);
      expect(h.workspace.getLedVisualState(ledQ).level).toBe(0);
      expect(h.workspace.getLedVisualState(ledNQ).level).toBe(1);
    });

    it('T1-P4-B6: Reset restores Tick(0), switch defaultState, clock phase, and gate reset state', async () => {
      const h = await makeHarness({ autoStartPolling: false });
      const sw1 = h.workspace.placeComponent('io_switch', makeGridCoords(0, 0), {
        params: { defaultState: 1 },
      });
      const sw0 = h.workspace.placeComponent('io_switch', makeGridCoords(0, 4), {
        params: { defaultState: 0 },
      });
      const inv = h.workspace.placeComponent('gate_not', makeGridCoords(6, 4));
      const clk = h.workspace.placeComponent('io_clock', makeGridCoords(0, 8), {
        params: { halfPeriodTicks: 3 },
      });
      expect(sw1 && sw0 && inv && clk).toBeTruthy();
      if (!sw1 || !sw0 || !inv || !clk) return;

      wirePinToPin(h, sw0, 'out', inv, 'in');
      await h.workspace.waitForWorkerSync();

      // Toggle switches away from defaults and advance 22 ticks (clk=1 at tick 22)
      h.workspace.toggleSwitch(sw1.id);
      h.workspace.toggleSwitch(sw0.id);
      await runWorkerTicksAndPoll(h, 22);

      expect(h.workspace.telemetry.tick).toBe(22n);
      assertComponentPinSignals(h.workspace, sw1.id, { out: 0 });
      assertComponentPinSignals(h.workspace, inv.id, { out: 0 });
      assertComponentPinSignals(h.workspace, clk.id, { out: 1 });

      await h.workspace.reset();
      h.workspace.pollTelemetryNow();

      expect(h.workspace.telemetry.tick).toBe(0n);
      expect(h.workspace.telemetry.simStatus).toBe(SIM_STATUS_PAUSED);
      assertComponentPinSignals(h.workspace, sw1.id, { out: 1 });
      assertComponentPinSignals(h.workspace, sw0.id, { out: 0 });
      assertComponentPinSignals(h.workspace, inv.id, { out: 0 });
      assertComponentPinSignals(h.workspace, clk.id, { out: 0 });

      // Gate settles cleanly on Tick(1) after Reset
      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.telemetry.tick).toBe(1n);
      assertComponentPinSignals(h.workspace, inv.id, { out: 1 });
    });
  });

  // ---------------------------------------------------------------------------
  // Group 1C: Compilation, Subcircuits & preserveState Hot-Reload
  // ---------------------------------------------------------------------------
  describe('Group 1C: Compilation, Subcircuits & preserveState Hot-Reload', () => {
    it('T1-P4-C1: compileSchematic assigns dense NodeIds 0..nodeCount-1 including unwired gate stubs', async () => {
      const alloc = new ComponentIdAllocator();
      const sw = {
        id: alloc.allocate(),
        typeId: 'io_switch' as const,
        ...makeGridCoords(0, 0),
        rotation: 0 as const,
        label: 'SW',
        params: { defaultState: 0 as const },
      };
      const inv = {
        id: alloc.allocate(),
        typeId: 'gate_not' as const,
        ...makeGridCoords(6, 0),
        rotation: 0 as const,
        label: 'INV',
        params: {},
      };
      const unwiredAnd = {
        id: alloc.allocate(),
        typeId: 'gate_and' as const,
        ...makeGridCoords(6, 6),
        rotation: 0 as const,
        label: 'UNWIRED',
        params: {},
      };
      const swOut = getComponentPinWorldPositions(sw).find((p) => p.name === 'out');
      const invIn = getComponentPinWorldPositions(inv).find((p) => p.name === 'in');
      expect(swOut && invIn).toBeDefined();
      if (!swOut || !invIn) return;

      const schematic: SchematicDocument = {
        components: [sw, inv, unwiredAnd],
        wires: [
          {
            id: asWireId('w1'),
            x1: swOut.x,
            y1: swOut.y,
            x2: invIn.x,
            y2: invIn.y,
            bitWidth: 1,
          },
        ],
      };

      const compiled = compileSchematic(schematic, { netlistGeneration: 1 });
      expect(compiled.ok).toBe(true);
      if (!compiled.ok) return;

      // 2 nodes for connected sw->inv + inv.out, plus 3 nodes for unwired AND (a, b, out) = 5
      expect(compiled.netlist.nodeCount).toBe(5);
      const seenNodes = new Set<number>();
      for (const comp of compiled.netlist.components) {
        for (const pin of [...comp.inputs, ...comp.outputs]) {
          expect(pin.bitWidth).toBe(1);
          expect(pin.nodes).toHaveLength(1);
          const nid = pin.nodes[0];
          expect(nid).toBeDefined();
          if (nid !== undefined) {
            expect(nid).toBeGreaterThanOrEqual(0);
            expect(nid).toBeLessThan(compiled.netlist.nodeCount);
            seenNodes.add(nid);
          }
        }
      }
      expect(seenNodes.size).toBe(5);

      const { client } = await makeClient();
      await client.loadNetlist(compiled.netlist, 'coldReset');
      await client.stepTick();

      const andNodes = compiled.componentNodes.get(unwiredAnd.id);
      const invNodes = compiled.componentNodes.get(inv.id);
      expect(andNodes?.a).toBeDefined();
      expect(andNodes?.b).toBeDefined();
      expect(andNodes?.out).toBeDefined();
      expect(invNodes?.out).toBeDefined();
      if (
        andNodes?.a !== undefined &&
        andNodes.b !== undefined &&
        andNodes.out !== undefined &&
        invNodes?.out !== undefined
      ) {
        expect(client.readNodeState(andNodes.a)).toBe(0);
        expect(client.readNodeState(andNodes.b)).toBe(0);
        expect(client.readNodeState(andNodes.out)).toBe(0);
        expect(client.readNodeState(invNodes.out)).toBe(1);
      }
    });

    it('T1-P4-C2: recursive subcircuit flattening strips port markers and evaluates Half Adder accurately', async () => {
      const alloc = new ComponentIdAllocator();
      const ha = buildHalfAdderSubcircuit(alloc);
      const customIcs = createCustomIcRegistry([ha.definition]);

      const h = await makeHarness({
        autoStartPolling: false,
        initialProject: {
          ...createEmptyProject('p4-c2', 'Half Adder Subcircuit', '2026-01-01T00:00:00.000Z'),
          customIcs: [ha.definition],
        },
      });

      const swA = h.workspace.placeComponent('io_switch', makeGridCoords(0, 2), {
        params: { defaultState: 0 },
      });
      const swB = h.workspace.placeComponent('io_switch', makeGridCoords(0, 6), {
        params: { defaultState: 0 },
      });
      const haInst = h.workspace.placeComponent('custom_half_adder', makeGridCoords(6, 2));
      const ledSum = h.workspace.placeComponent('io_led', makeGridCoords(14, 2));
      const ledCout = h.workspace.placeComponent('io_led', makeGridCoords(14, 6));
      expect(swA && swB && haInst && ledSum && ledCout).toBeTruthy();
      if (!swA || !swB || !haInst || !ledSum || !ledCout) return;

      wirePinToPin(h, swA, 'out', haInst, 'a', customIcs);
      wirePinToPin(h, swB, 'out', haInst, 'b', customIcs);
      wirePinToPin(h, haInst, 'sum', ledSum, 'in', customIcs);
      wirePinToPin(h, haInst, 'cout', ledCout, 'in', customIcs);
      await h.workspace.waitForWorkerSync();

      const netlist = h.workspace.lastValidNetlist;
      expect(netlist).not.toBeNull();
      if (netlist === null) return;

      for (const comp of netlist.components) {
        expect(comp.typeId).not.toBe('port_input');
        expect(comp.typeId).not.toBe('port_output');
        expect(comp.typeId.startsWith('custom_')).toBe(false);
        expect(comp.id).toBeGreaterThanOrEqual(1);
        expect(comp.id).toBeLessThanOrEqual(MAX_SAFE_COMPONENT_ID);
      }

      // Verify internedPaths deterministic IDs with \x1f delimiter
      const interned = new Map<string, ComponentId>();
      const c1 = compileSchematic(h.workspace.activeProject.schematic, {
        netlistGeneration: 1,
        customIcs,
        internedPaths: interned,
      });
      expect(c1.ok).toBe(true);
      expect([...interned.keys()].some((k) => k.includes('\x1f'))).toBe(true);

      const truthRows: readonly (readonly [LogicLevel, LogicLevel, LogicLevel, LogicLevel])[] = [
        [0, 0, 0, 0],
        [0, 1, 1, 0],
        [1, 0, 1, 0],
        [1, 1, 0, 1],
      ];
      let curA: LogicLevel = 0;
      let curB: LogicLevel = 0;
      for (const [a, b, expSum, expCout] of truthRows) {
        if (curA !== a) {
          h.workspace.toggleSwitch(swA.id);
          curA = a;
        }
        if (curB !== b) {
          h.workspace.toggleSwitch(swB.id);
          curB = b;
        }
        await runWorkerTicksAndPoll(h, 2);
        expect(h.workspace.getLedVisualState(ledSum).level).toBe(expSum);
        expect(h.workspace.getLedVisualState(ledCout).level).toBe(expCout);
      }
    });

    it('T1-P4-C3: preserveState hot-reload preserves SR latch and actuated switch state across live edit', async () => {
      const alloc = new ComponentIdAllocator();
      const fixture = buildNandSrLatchCircuit(alloc);
      const h = await makeHarness({
        manualStepping: true,
        autoStartPolling: false,
        initialProject: {
          ...createEmptyProject('p4-c3', 'Hot Reload SR Latch', '2026-01-01T00:00:00.000Z'),
          schematic: fixture.schematic,
        },
      });
      await h.workspace.waitForWorkerSync();

      const swSetBar = fixture.schematic.components.find((c) => c.label === '~S');
      const ledQ = fixture.schematic.components.find((c) => c.label === 'Q');
      const ledNQ = fixture.schematic.components.find((c) => c.label === '~Q');
      expect(swSetBar && ledQ && ledNQ).toBeDefined();
      if (!swSetBar || !ledQ || !ledNQ) return;

      // Latch Q=1, ~Q=0 and return to hold (~S=1, ~R=1)
      h.workspace.toggleSwitch(swSetBar.id);
      await runWorkerTicksAndPoll(h, 4);
      h.workspace.toggleSwitch(swSetBar.id);
      await runWorkerTicksAndPoll(h, 4);
      expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
      expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);

      // Add an actuated unrelated switch
      const extraSw = h.workspace.placeComponent('io_switch', makeGridCoords(0, 14), {
        params: { defaultState: 0 },
      });
      expect(extraSw).not.toBeNull();
      if (extraSw === null) return;
      await h.workspace.waitForWorkerSync();
      h.workspace.toggleSwitch(extraSw.id);
      await h.workspace.stepTick();
      h.workspace.pollTelemetryNow();
      assertComponentPinSignals(h.workspace, extraSw.id, { out: 1 });

      const genBefore = h.workspace.telemetry.appliedNetlistGen;
      const tickBefore = h.workspace.telemetry.tick;

      // Live edit: add a new gate_not -> io_led while Running
      await h.workspace.setTargetHz(100);
      await h.workspace.setRunState(true);
      h.workerTransport.stepScheduledSlice(50);

      const newInv = h.workspace.placeComponent('gate_not', makeGridCoords(10, 14));
      const newLed = h.workspace.placeComponent('io_led', makeGridCoords(16, 14));
      expect(newInv && newLed).toBeTruthy();
      if (!newInv || !newLed) return;
      wirePinToPin(h, newInv, 'out', newLed, 'in');
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();

      expect(h.workspace.telemetry.appliedNetlistGen).toBeGreaterThan(genBefore);
      expect(h.workspace.telemetry.tick).toBeGreaterThanOrEqual(tickBefore);
      expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
      expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);
      assertComponentPinSignals(h.workspace, extraSw.id, { out: 1 });

      // Step 1 tick so the newly added gate_not settles to 1
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, newInv.id, { out: 1 });
      expect(h.workspace.getLedVisualState(newLed).level).toBe(1);
    });

    it('T1-P4-C4: preserveState preserves io_clock phase and remaining ticks_until_next_edge', async () => {
      const acks: WorkerToMainMessage[] = [];
      const h = await makeHarness({
        autoStartPolling: false,
        workerHooks: {
          onWorkerToMain: (msg) => acks.push(msg),
        },
      });
      const clk = h.workspace.placeComponent('io_clock', makeGridCoords(0, 2), {
        params: { halfPeriodTicks: 10 },
      });
      const led1 = h.workspace.placeComponent('io_led', makeGridCoords(6, 2));
      expect(clk && led1).toBeTruthy();
      if (!clk || !led1) return;

      wirePinToPin(h, clk, 'out', led1, 'in');
      await h.workspace.waitForWorkerSync();

      // Advance 3 ticks => ticks_until_next_edge = 7
      await runWorkerTicksAndPoll(h, 3);
      expect(h.workspace.telemetry.tick).toBe(3n);
      assertComponentPinSignals(h.workspace, clk.id, { out: 0 });

      // Live hot-reload edit: place another LED
      const led2 = h.workspace.placeComponent('io_led', makeGridCoords(6, 6));
      expect(led2).not.toBeNull();
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.tick).toBe(3n);

      // StepClockEdge must advance exactly the remaining 7 ticks to Tick(10)
      await h.workspace.stepClockEdge();
      h.workspace.pollTelemetryNow();

      const ack = findAck(acks, 'StepClockEdge');
      expect(ack?.stepOutcome).toBe('clock_edge_reached');
      expect(ack?.ticksAdvanced).toBe(7n);
      expect(h.workspace.telemetry.tick).toBe(10n);
      assertComponentPinSignals(h.workspace, clk.id, { out: 1 });
    });

    it('T1-P4-C5: Undo and Redo preserve ComponentId and simulation continuity', async () => {
      const h = await makeHarness({ autoStartPolling: false });
      const sw = h.workspace.placeComponent('io_switch', makeGridCoords(0, 2), {
        params: { defaultState: 0 },
      });
      const inv = h.workspace.placeComponent('gate_not', makeGridCoords(6, 2));
      expect(sw && inv).toBeTruthy();
      if (!sw || !inv) return;

      const originalSwId = sw.id;
      wirePinToPin(h, sw, 'out', inv, 'in');
      await h.workspace.waitForWorkerSync();

      h.workspace.toggleSwitch(originalSwId);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, inv.id, { out: 0 });

      const genBeforeDelete = h.workspace.telemetry.appliedNetlistGen;
      h.workspace.deleteComponents([originalSwId]);
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.appliedNetlistGen).toBeGreaterThan(genBeforeDelete);
      expect(
        h.workspace.activeProject.schematic.components.find((c) => c.id === originalSwId),
      ).toBeUndefined();

      // Undo restores the switch with its exact original ComponentId
      const genBeforeUndo = h.workspace.telemetry.appliedNetlistGen;
      expect(h.workspace.undo()).toBe(true);
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.appliedNetlistGen).toBeGreaterThan(genBeforeUndo);

      const restored = h.workspace.activeProject.schematic.components.find(
        (c) => c.id === originalSwId,
      );
      expect(restored?.id).toBe(originalSwId);

      // Simulation remains functional on restored component
      h.workspace.toggleSwitch(originalSwId);
      await runWorkerTicksAndPoll(h, 1);
      assertComponentPinSignals(h.workspace, sw.id, { out: 1 });
      assertComponentPinSignals(h.workspace, inv.id, { out: 0 });

      expect(h.workspace.redo()).toBe(true);
      await h.workspace.waitForWorkerSync();
      expect(
        h.workspace.activeProject.schematic.components.find((c) => c.id === originalSwId),
      ).toBeUndefined();
    });

    it('T1-P4-C6: ComponentId 53-bit safe integer boundaries (1, 2^32 + 1, MAX_SAFE_COMPONENT_ID) round-trip through JSON & SPSC ring', async () => {
      const { client } = await makeClient();

      const idLow = asComponentId(1);
      const idMid = asComponentId(2 ** 32 + 1);
      const idMax = asComponentId(MAX_SAFE_COMPONENT_ID);

      await client.loadNetlist(
        makeRawNetlist(
          [
            {
              id: idLow,
              typeId: 'io_button',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              params: {},
            },
            {
              id: idMid,
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
              params: { defaultState: 0 },
            },
            {
              id: idMax,
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
              params: { defaultState: 0 },
            },
            {
              id: asComponentId(2),
              typeId: 'gate_and',
              inputs: [
                { bitWidth: 1, nodes: [asNodeId(1)] },
                { bitWidth: 1, nodes: [asNodeId(2)] },
              ],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(3)] }],
              params: {},
            },
          ],
          4,
        ),
        'coldReset',
      );

      client.pokeInput(idLow, 'button', 1);
      client.pokeInput(idMid, 'switch', 1);
      client.pokeInput(idMax, 'switch', 1);
      await client.stepTick();

      expect(client.readNodeState(asNodeId(0))).toBe(1);
      expect(client.readNodeState(asNodeId(1))).toBe(1);
      expect(client.readNodeState(asNodeId(2))).toBe(1);
      expect(client.readNodeState(asNodeId(3))).toBe(1);
    });
  });

  // ---------------------------------------------------------------------------
  // Group 1D: IPC, SAB Arena, SPSC Ring, Growth & Telemetry
  // ---------------------------------------------------------------------------
  describe('Group 1D: IPC, SAB Arena, SPSC Ring & Capacity Growth', () => {
    it('T1-P4-D1: Worker startup reaches worker-sab mode and initializes 64B-aligned SAB header', async () => {
      const readyMessages: WorkerToMainMessage[] = [];
      const { client, transport } = await makeClient({
        onWorkerToMain: (msg) => {
          if (msg.type === 'WorkerReady') {
            readyMessages.push(msg);
          }
        },
      });

      expect(client.mode).toBe('worker-sab');
      expect(readyMessages).toHaveLength(1);
      const ready = readyMessages[0];
      expect(ready?.type).toBe('WorkerReady');
      if (ready?.type === 'WorkerReady') {
        expect(ready.protocolVersion).toBe(1);
      }

      const sab = transport.activeSab;
      expect(sab).not.toBeNull();
      if (sab === null) return;

      const layout = validateArenaHeader(sab);
      expect(layout.arenaGeneration).toBe(1);
      expect(layout.ringSlotsOffset).toBe(RING_SLOTS_OFFSET);
      expect(layout.ringSlotsOffset % 64).toBe(0);
      expect(layout.nodeStatesOffset % 64).toBe(0);
      expect(layout.vramDirOffset % 64).toBe(0);
      expect(layout.vramPoolOffset % 64).toBe(0);
      expect(layout.totalByteLength % 64).toBe(0);
      expect(RING_PRODUCER_OFFSET).toBe(0x0080);
      expect(RING_CONSUMER_OFFSET).toBe(0x00c0);

      const u32 = new Uint32Array(sab);
      const u16 = new Uint16Array(sab);
      expect(u32[0]).toBe(ARENA_MAGIC);
      expect(u16[2]).toBe(ARENA_LAYOUT_VERSION);
    });

    it('T1-P4-D2: SAB FRAME_PUBLISH_SEQ increments monotonically and node_states updates zero-copy', async () => {
      const h = await makeHarness({ autoStartPolling: false });
      const sab = h.getActiveSab();
      expect(sab).not.toBeNull();
      if (sab === null) return;

      const reader = new ArenaReader(sab);
      const seqAfterInit = reader.readTelemetry().framePublishSeq;
      expect(seqAfterInit).toBeGreaterThan(0);

      const sw = h.workspace.placeComponent('io_switch', makeGridCoords(0, 0), {
        params: { defaultState: 0 },
      });
      const inv = h.workspace.placeComponent('gate_not', makeGridCoords(6, 0));
      expect(sw && inv).toBeTruthy();
      if (!sw || !inv) return;

      wirePinToPin(h, sw, 'out', inv, 'in');
      await h.workspace.waitForWorkerSync();

      const tAfterLoad = reader.readTelemetry();
      expect(tAfterLoad.framePublishSeq).toBeGreaterThan(seqAfterInit);
      expect(tAfterLoad.activeNodeCount).toBe(2);
      expect(tAfterLoad.appliedNetlistGen).toBe(h.workspace.netlistGeneration);

      await h.workspace.stepTick();
      const tAfterStep = reader.readTelemetry();
      expect(tAfterStep.framePublishSeq).toBeGreaterThan(tAfterLoad.framePublishSeq);
      expect(tAfterStep.tick).toBe(1n);

      const invOutNode = h.workspace.getComponentPinNodes(inv.id)?.out;
      expect(invOutNode).toBeDefined();
      if (invOutNode !== undefined) {
        expect(readSabNodeLogicLevel(h, invOutNode)).toBe(1);
        const snap = new Uint8Array(4);
        const count = h.simClient.readNodeStatesSnapshot(snap);
        expect(count).toBe(2);
        expect(snap[invOutNode]).toBe(1);
      }
    });

    it('T1-P4-D3: SPSC Atomics input ring enqueues and drains pokes with zero overflow', async () => {
      const { client, transport } = await makeClient({
        manualStepping: true,
        ringCapacity: 64,
      });

      await client.loadNetlist(
        makeRawNetlist(
          [
            {
              id: asComponentId(10),
              typeId: 'io_button',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              params: {},
            },
            {
              id: asComponentId(11),
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
              params: { defaultState: 0 },
            },
          ],
          2,
        ),
        'coldReset',
      );

      client.pokeInput(asComponentId(10), 'button', 1);
      client.pokeInput(asComponentId(11), 'switch', 1);

      const beforeDrain = client.getInputRingProgress();
      expect(beforeDrain).not.toBeNull();
      expect(beforeDrain?.producerWriteIdx).toBe(2);
      expect(beforeDrain?.consumerReadIdx).toBe(0);
      expect(beforeDrain?.pendingPokeCount).toBe(0);

      transport.stepScheduledSlice(16);

      const sab = transport.activeSab;
      expect(sab).not.toBeNull();
      if (sab !== null) {
        const stats = new ArenaReader(sab).getRingStats();
        expect(stats.writeIdx).toBe(2);
        expect(stats.readIdx).toBe(2);
        expect(stats.coalescedOverflowCount).toBe(0);
      }
      expect(client.readNodeState(asNodeId(0))).toBe(1);
      expect(client.readNodeState(asNodeId(1))).toBe(1);
    });

    it('T1-P4-D4: exceeding initialMaxNodes triggers automatic 2x SAB growth (nextArena) cleanly', async () => {
      const acks: WorkerToMainMessage[] = [];
      const { client, transport } = await makeClient({
        initialMaxNodes: 64,
        onWorkerToMain: (msg) => acks.push(msg),
      });

      const gen1Sab = transport.getArenaSab(1);
      expect(gen1Sab).toBeDefined();
      if (gen1Sab !== undefined) {
        expect(new ArenaReader(gen1Sab).getMaxNodes()).toBe(64);
      }

      // Populate & step Gen 1 arena before growing to Gen 2
      const gen1Components: readonly NetlistComponent[] = [
        {
          id: asComponentId(1),
          typeId: 'io_switch',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(2),
          typeId: 'gate_not',
          inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
          params: {},
        },
      ];
      await client.loadNetlist(makeRawNetlist(gen1Components, 2, 1), 'coldReset');
      await client.stepTick();
      expect(client.readNodeState(asNodeId(1))).toBe(1);
      client.pokeInput(asComponentId(1), 'switch', 1);

      const components: NetlistComponent[] = [...gen1Components];
      for (let i = 2; i < 100; i++) {
        components.push({
          id: asComponentId(i + 1),
          typeId: 'io_switch',
          inputs: [],
          outputs: [{ bitWidth: 1, nodes: [asNodeId(i)] }],
          params: { defaultState: i === 99 ? 1 : 0 },
        });
      }

      await client.loadNetlist(makeRawNetlist(components, 100, 2), 'preserveState');

      const gen2Sab = transport.getArenaSab(2);
      expect(gen2Sab).toBeDefined();
      if (gen2Sab !== undefined) {
        const reader2 = new ArenaReader(gen2Sab);
        expect(reader2.getMaxNodes()).toBe(128);
        expect(reader2.getArenaGeneration()).toBe(2);
      }

      const ack = findAck(acks, 'LoadNetlist');
      expect(ack?.arenaGeneration).toBe(2);
      expect(ack?.netlistGeneration).toBe(2);
      expect(client.getInputRingProgress()?.producerArenaGeneration).toBe(2);
      expect(client.getInputRingProgress()?.readerArenaGeneration).toBe(2);
      expect(client.readTelemetry().tick).toBe(1n);
      expect(client.readTelemetry().activeNodeCount).toBe(100);
      // Gen 1 actuated switch (node 0) and gate_not output (node 1) survive into Gen 2
      expect(client.readNodeState(asNodeId(0))).toBe(1);
      expect(client.readNodeState(asNodeId(1))).toBe(1);
      expect(client.readNodeState(asNodeId(99))).toBe(1);

      // Gen 2 gate_not evaluates poked Gen 1 switch on next tick
      await client.stepTick();
      expect(client.readTelemetry().tick).toBe(2n);
      expect(client.readNodeState(asNodeId(1))).toBe(0);
    });

    it('T1-P4-D5: SetTargetHz(25_000_000) updates TARGET_MILLIHZ and formats as 25.00 MHz', async () => {
      const h = await makeHarness({ autoStartPolling: false });
      await h.workspace.setTargetHz(25_000_000);
      h.workspace.pollTelemetryNow();

      expect(h.workspace.telemetry.targetMilliHz).toBe(25_000_000_000n);
      expect(formatFrequencyMilliHz(h.workspace.telemetry.targetMilliHz)).toBe('25.00 MHz');
      expect(formatFrequencyHz(25_000_000)).toBe('25.00 MHz');
    });

    it('T1-P4-D6: StepClockEdge on a clockless circuit emits CommandAck with stepOutcome no_clocks', async () => {
      const acks: WorkerToMainMessage[] = [];
      const h = await makeHarness({
        autoStartPolling: false,
        workerHooks: {
          onWorkerToMain: (msg) => acks.push(msg),
        },
      });
      const sw = h.workspace.placeComponent('io_switch', makeGridCoords(0, 0));
      const inv = h.workspace.placeComponent('gate_not', makeGridCoords(6, 0));
      expect(sw && inv).toBeTruthy();
      if (!sw || !inv) return;
      wirePinToPin(h, sw, 'out', inv, 'in');
      await h.workspace.waitForWorkerSync();

      await h.workspace.stepClockEdge();
      h.workspace.pollTelemetryNow();

      const ack = findAck(acks, 'StepClockEdge');
      expect(ack?.stepOutcome).toBe('no_clocks');
      expect(ack?.ticksAdvanced).toBe(0n);
      expect(h.workspace.telemetry.tick).toBe(0n);
      expect(h.workspace.telemetry.simStatus).toBe(SIM_STATUS_PAUSED);
    });
  });

  // ---------------------------------------------------------------------------
  // Group 1E: Phase 4 Wasm/UI Integration & Differential Parity
  // ---------------------------------------------------------------------------
  describe('Group 1E: Phase 4 Wasm/UI Integration & Differential Parity', () => {
    it('T1-P4-E1: client.backend, WorkerReady.backend, WorkspaceLogic, and WorkspaceStore report wasm-rust vs degraded-mock', async () => {
      const readyMessages: WorkerToMainMessage[] = [];
      const { client } = await makeClient({
        onWorkerToMain: (msg) => {
          if (msg.type === 'WorkerReady') {
            readyMessages.push(msg);
          }
        },
      });

      expect(client.mode).toBe('worker-sab');
      expect(client.backend).toBe('wasm-rust');
      expect(readyMessages).toHaveLength(1);
      const ready = readyMessages[0];
      expect(ready?.type).toBe('WorkerReady');
      if (ready?.type === 'WorkerReady') {
        expect(ready.backend).toBe('wasm-rust');
      }

      client.dispose();
      expect(client.backend).toBe('uninitialized');
      expect(client.mode).toBe('uninitialized');

      vi.stubGlobal('crossOriginIsolated', false);
      vi.stubGlobal('isSecureContext', true);
      const degradedClient = new SimulationClient({ strictIsolation: false });
      activeClients.push(degradedClient);
      expect(degradedClient.backend).toBe('uninitialized');
      expect(degradedClient.mode).toBe('uninitialized');

      await degradedClient.init();
      expect(degradedClient.backend).toBe('degraded-mock');
      expect(degradedClient.mode).toBe('degraded-mock');
      await degradedClient.loadNetlist(
        makeRawNetlist(
          [
            {
              id: asComponentId(1),
              typeId: 'io_switch',
              inputs: [],
              outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
              params: { defaultState: 0 },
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
        ),
        'coldReset',
      );
      await degradedClient.stepTick();
      expect(degradedClient.readNodeState(asNodeId(1))).toBe(1);
      degradedClient.dispose();
      expect(degradedClient.backend).toBe('uninitialized');

      const hWasm = await makeHarness({ autoStartPolling: false });
      expect(hWasm.workspace.simBackend).toBe('wasm-rust');

      const storeClientRes = await makeClient();
      const store = createWorkspaceStore({
        simClient: storeClientRes.client,
        storageService: hWasm.storageService,
        rafScheduler: hWasm.raf,
        autoStartPolling: false,
      });
      try {
        await store.init();
        expect(store.simBackend).toBe('wasm-rust');
        expect(store.statusNotice).toBeNull();
      } finally {
        store.dispose();
      }

      const hDegraded = await makeHarness({
        crossOriginIsolated: false,
        strictIsolation: false,
        autoStartPolling: false,
      });
      expect(hDegraded.workspace.simBackend).toBe('degraded-mock');
    });

    it('T1-P4-E2: StepClockEdgeResult, WorkspaceLogic statusNotice lifecycle, 25 MHz/GHz tiers, and formatTickCount work on live wasm-rust worker', async () => {
      const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
      const sw = h.workspace.placeComponent('io_switch', makeGridCoords(0, 0), {
        params: { defaultState: 0 },
      });
      const inv = h.workspace.placeComponent('gate_not', makeGridCoords(6, 0));
      const led = h.workspace.placeComponent('io_led', makeGridCoords(12, 0));
      expect(sw && inv && led).toBeTruthy();
      if (!sw || !inv || !led) return;

      wirePinToPin(h, sw, 'out', inv, 'in');
      wirePinToPin(h, inv, 'out', led, 'in');
      await h.workspace.waitForWorkerSync();

      const noClk: StepClockEdgeResult = await h.workspace.stepClockEdge();
      expect(noClk).toEqual({ stepOutcome: 'no_clocks', ticksAdvanced: 0n });
      expect(h.workspace.statusNotice).toEqual({
        tone: 'info',
        text: 'Edge: no clocks',
        title: 'Step Next Clock Edge skipped: netlist contains no io_clock component.',
      });

      await h.workspace.stepTick();
      expect(h.workspace.statusNotice).toBeNull();

      await h.workspace.stepClockEdge();
      expect(h.workspace.statusNotice?.tone).toBe('info');
      await h.workspace.setRunState(true);
      expect(h.workspace.statusNotice).toBeNull();
      await h.workspace.setRunState(false);

      await h.workspace.stepClockEdge();
      expect(h.workspace.statusNotice?.tone).toBe('info');
      await h.workspace.reset();
      expect(h.workspace.statusNotice).toBeNull();

      const clk = h.workspace.placeComponent('io_clock', makeGridCoords(0, 6), {
        params: { halfPeriodTicks: 100 },
      });
      const selfInv = h.workspace.placeComponent('gate_not', makeGridCoords(8, 6));
      expect(clk && selfInv).toBeTruthy();
      if (!clk || !selfInv) return;

      const selfPins = getComponentPinWorldPositions(selfInv);
      const selfIn = selfPins.find((p) => p.name === 'in');
      const selfOut = selfPins.find((p) => p.name === 'out');
      expect(selfIn && selfOut).toBeDefined();
      if (!selfIn || !selfOut) return;
      h.workspace.commitWireRoute([
        { x: selfOut.x, y: selfOut.y },
        makeGridCoords(selfOut.x, selfOut.y - 2),
        makeGridCoords(selfIn.x, selfOut.y - 2),
        { x: selfIn.x, y: selfIn.y },
      ]);
      await h.workspace.waitForWorkerSync();

      const exhausted = await h.workspace.stepClockEdge(7);
      expect(exhausted).toEqual({ stepOutcome: 'budget_exhausted', ticksAdvanced: 7n });
      expect(h.workspace.statusNotice).toEqual({
        tone: 'warn',
        text: 'Edge paused (7t limit)',
        title: 'Active gate oscillations prevented reaching the next clock edge within 7 ticks.',
      });

      h.workspace.deleteComponents([selfInv.id]);
      await h.workspace.waitForWorkerSync();
      expect(h.workspace.statusNotice).toBeNull();

      const reached = await h.workspace.stepClockEdge();
      expect(reached).toEqual({ stepOutcome: 'clock_edge_reached', ticksAdvanced: 93n });
      expect(h.workspace.statusNotice).toBeNull();

      h.workspace.deleteComponents([clk.id]);
      await h.workspace.waitForWorkerSync();

      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        await h.workspace.stepClockEdge();
        expect(h.workspace.statusNotice?.text).toBe('Edge: no clocks');
        vi.advanceTimersByTime(4_999);
        expect(h.workspace.statusNotice).not.toBeNull();
        vi.advanceTimersByTime(1);
        expect(h.workspace.statusNotice).toBeNull();
      } finally {
        vi.useRealTimers();
      }

      await h.workspace.setTargetHz(25_000_000);
      h.workspace.pollTelemetryNow();
      expect(h.workspace.telemetry.targetMilliHz).toBe(25_000_000_000n);
      expect(formatFrequencyMilliHz(h.workspace.telemetry.targetMilliHz)).toBe('25.00 MHz');
      expect(formatFrequencyHz(1_000_000_000)).toBe('1.00 GHz');
      expect(formatFrequencyMilliHz(1_500_000_000_000n)).toBe('1.50 GHz');
      expect(formatTickCount(-1n)).toBe('0');
      expect(formatTickCount(0n)).toBe('0');
      expect(formatTickCount(999_999_999_999n)).toBe('999,999,999,999');
      expect(formatTickCount(1_000_000_000_000n)).toBe('1.00T');
      expect(formatTickCount(1_250_000_000_000n)).toBe('1.25T');
    });

    it('T1-P4-E3: WasmSimBackend vs MockSimBackend differential parity on 50-step PRNG trace and WebAssembly.Memory.grow() SAB sync', async () => {
      // Part A: Differential parity on seeded PRNG trace
      const maybeWasm = createDefaultSimBackend();
      expect(maybeWasm instanceof Promise).toBe(false);
      if (maybeWasm instanceof Promise) return;
      expect(maybeWasm).toBeInstanceOf(WasmSimBackend);

      const wasmBackend: SimBackend = maybeWasm;
      const mockBackend: SimBackend = new MockSimBackend();

      const assertBackendsEqual = (stepLabel: string): void => {
        expect(wasmBackend.getCurrentTick(), `${stepLabel}: tick`).toBe(
          mockBackend.getCurrentTick(),
        );
        const nodeCount = wasmBackend.getNodeCount();
        expect(nodeCount, `${stepLabel}: nodeCount`).toBe(mockBackend.getNodeCount());
        expect(wasmBackend.getNetlistGeneration(), `${stepLabel}: gen`).toBe(
          mockBackend.getNetlistGeneration(),
        );
        const wasmNodes = new Uint8Array(nodeCount);
        const mockNodes = new Uint8Array(nodeCount);
        wasmBackend.copyNodeStatesTo(wasmNodes);
        mockBackend.copyNodeStatesTo(mockNodes);
        expect([...wasmNodes], `${stepLabel}: node_states`).toEqual([...mockNodes]);
      };

      const assertCommandResultEqual = (
        stepLabel: string,
        wasmRes: BackendCommandResult,
        mockRes: BackendCommandResult,
      ): void => {
        expect(wasmRes.ok, `${stepLabel}: ok`).toBe(mockRes.ok);
        if (!wasmRes.ok && !mockRes.ok) {
          expect(wasmRes.code, `${stepLabel}: code`).toBe(mockRes.code);
          expect(wasmRes.diagnostic?.kind, `${stepLabel}: diagnostic.kind`).toBe(
            mockRes.diagnostic?.kind,
          );
        }
      };

      const makeTemplateJson = (templateIdx: number, gen: number): string => {
        if (templateIdx === 0) {
          return JSON.stringify(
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
                  params: { defaultState: 1 },
                },
                {
                  id: asComponentId(4),
                  typeId: 'gate_nand',
                  inputs: [
                    { bitWidth: 1, nodes: [asNodeId(0)] },
                    { bitWidth: 1, nodes: [asNodeId(4)] },
                  ],
                  outputs: [{ bitWidth: 1, nodes: [asNodeId(3)] }],
                  params: {},
                },
                {
                  id: asComponentId(5),
                  typeId: 'gate_nand',
                  inputs: [
                    { bitWidth: 1, nodes: [asNodeId(1)] },
                    { bitWidth: 1, nodes: [asNodeId(3)] },
                  ],
                  outputs: [{ bitWidth: 1, nodes: [asNodeId(4)] }],
                  params: {},
                },
                {
                  id: asComponentId(6),
                  typeId: 'gate_xor',
                  inputs: [
                    { bitWidth: 1, nodes: [asNodeId(2)] },
                    { bitWidth: 1, nodes: [asNodeId(3)] },
                  ],
                  outputs: [{ bitWidth: 1, nodes: [asNodeId(5)] }],
                  params: {},
                },
                {
                  id: asComponentId(7),
                  typeId: 'gate_not',
                  inputs: [{ bitWidth: 1, nodes: [asNodeId(5)] }],
                  outputs: [{ bitWidth: 1, nodes: [asNodeId(6)] }],
                  params: {},
                },
                {
                  id: asComponentId(8),
                  typeId: 'io_led',
                  inputs: [{ bitWidth: 1, nodes: [asNodeId(6)] }],
                  outputs: [],
                  params: {},
                },
              ],
              8,
              gen,
            ),
          );
        }

        const halfPeriodTicks = templateIdx === 1 ? 3 : 5;
        const switchDefault = templateIdx === 1 ? 1 : 0;
        return JSON.stringify(
          makeRawNetlist(
            [
              {
                id: asComponentId(9),
                typeId: 'io_clock',
                inputs: [],
                outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
                params: { halfPeriodTicks },
              },
              {
                id: asComponentId(1),
                typeId: 'io_button',
                inputs: [],
                outputs: [{ bitWidth: 1, nodes: [asNodeId(1)] }],
                params: {},
              },
              {
                id: asComponentId(2),
                typeId: 'io_switch',
                inputs: [],
                outputs: [{ bitWidth: 1, nodes: [asNodeId(2)] }],
                params: { defaultState: switchDefault },
              },
              {
                id: asComponentId(10),
                typeId: 'gate_and',
                inputs: [
                  { bitWidth: 1, nodes: [asNodeId(0)] },
                  { bitWidth: 1, nodes: [asNodeId(1)] },
                ],
                outputs: [{ bitWidth: 1, nodes: [asNodeId(3)] }],
                params: {},
              },
              {
                id: asComponentId(11),
                typeId: 'gate_or',
                inputs: [
                  { bitWidth: 1, nodes: [asNodeId(2)] },
                  { bitWidth: 1, nodes: [asNodeId(3)] },
                ],
                outputs: [{ bitWidth: 1, nodes: [asNodeId(4)] }],
                params: {},
              },
              {
                id: asComponentId(12),
                typeId: 'gate_nor',
                inputs: [
                  { bitWidth: 1, nodes: [asNodeId(3)] },
                  { bitWidth: 1, nodes: [asNodeId(4)] },
                ],
                outputs: [{ bitWidth: 1, nodes: [asNodeId(5)] }],
                params: {},
              },
              {
                id: asComponentId(13),
                typeId: 'gate_not',
                inputs: [{ bitWidth: 1, nodes: [asNodeId(5)] }],
                outputs: [{ bitWidth: 1, nodes: [asNodeId(6)] }],
                params: {},
              },
            ],
            7,
            gen,
          ),
        );
      };

      try {
        let seed = 0x1357_2468;
        const nextRand = (): number => {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          return seed;
        };

        let nextGen = 1;
        let heldButton = false;
        const currentHeldButtons = (): readonly ComponentId[] =>
          heldButton ? [asComponentId(1)] : [];

        // Initial load
        const initJson = makeTemplateJson(0, nextGen++);
        assertCommandResultEqual(
          'init',
          wasmBackend.loadNetlist(initJson, 'coldReset', currentHeldButtons(), 16),
          mockBackend.loadNetlist(initJson, 'coldReset', currentHeldButtons(), 16),
        );
        assertBackendsEqual('init');

        for (let step = 0; step < 50; step++) {
          const op = nextRand() % 8;
          if (op === 0) {
            // loadNetlist preserveState or coldReset
            const tmpl = nextRand() % 3;
            const mode = (nextRand() & 1) === 0 ? 'preserveState' : 'coldReset';
            const json = makeTemplateJson(tmpl, nextGen++);
            assertCommandResultEqual(
              `step ${step} loadNetlist`,
              wasmBackend.loadNetlist(json, mode, currentHeldButtons(), 16),
              mockBackend.loadNetlist(json, mode, currentHeldButtons(), 16),
            );
          } else if (op === 1 || op === 2) {
            // applyInputPoke button or switch
            const isButton = (nextRand() & 1) === 0;
            const lvl: LogicLevel = (nextRand() & 1) === 0 ? 0 : 1;
            if (isButton) {
              heldButton = lvl === 1;
              expect(
                wasmBackend.applyInputPoke(asComponentId(1), INPUT_KIND_BUTTON_SET, lvl),
                `step ${step} button poke`,
              ).toBe(mockBackend.applyInputPoke(asComponentId(1), INPUT_KIND_BUTTON_SET, lvl));
            } else {
              const swId = asComponentId((nextRand() & 1) === 0 ? 2 : 3);
              expect(
                wasmBackend.applyInputPoke(swId, INPUT_KIND_SWITCH_SET, lvl),
                `step ${step} switch poke`,
              ).toBe(mockBackend.applyInputPoke(swId, INPUT_KIND_SWITCH_SET, lvl));
            }
          } else if (op === 3) {
            expect(wasmBackend.stepSingleTick(), `step ${step} stepSingleTick`).toBe(
              mockBackend.stepSingleTick(),
            );
          } else if (op === 4) {
            const ticks = BigInt((nextRand() % 17) + 1);
            expect(wasmBackend.advanceTicks(ticks), `step ${step} advanceTicks(${ticks})`).toBe(
              mockBackend.advanceTicks(ticks),
            );
          } else if (op === 5) {
            const budget = BigInt((nextRand() % 25) + 1);
            const wasmEdge = wasmBackend.stepClockEdge(budget);
            const mockEdge = mockBackend.stepClockEdge(budget);
            expect(wasmEdge, `step ${step} stepClockEdge(${budget})`).toEqual(mockEdge);
          } else if (op === 6) {
            assertCommandResultEqual(
              `step ${step} reset`,
              wasmBackend.reset(currentHeldButtons()),
              mockBackend.reset(currentHeldButtons()),
            );
          } else {
            // Atomic error / capacity rejection probe
            const errVariant = nextRand() % 3;
            const badJson =
              errVariant === 0
                ? '{bad json'
                : errVariant === 1
                  ? JSON.stringify(
                      makeRawNetlist(
                        [
                          {
                            id: asComponentId(1),
                            typeId: 'io_clock',
                            inputs: [],
                            outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
                            params: { halfPeriodTicks: 0 },
                          },
                        ],
                        1,
                        nextGen,
                      ),
                    )
                  : JSON.stringify(
                      makeRawNetlist(
                        [
                          {
                            id: asComponentId(1),
                            typeId: 'gate_not',
                            inputs: [{ bitWidth: 1, nodes: [asNodeId(99)] }],
                            outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
                            params: {},
                          },
                        ],
                        1,
                        nextGen,
                      ),
                    );
            const capJson =
              errVariant === 2 && (nextRand() & 1) === 0 ? makeTemplateJson(0, nextGen) : badJson;
            const effectiveMax = capJson === badJson ? 16 : 4;
            assertCommandResultEqual(
              `step ${step} errorProbe`,
              wasmBackend.loadNetlist(capJson, 'preserveState', currentHeldButtons(), effectiveMax),
              mockBackend.loadNetlist(capJson, 'preserveState', currentHeldButtons(), effectiveMax),
            );
          }

          assertBackendsEqual(`step ${step}`);
        }
      } finally {
        wasmBackend.dispose?.();
      }

      // Part B: WebAssembly.Memory.grow() + End-to-End SAB Growth Synchronization
      const { client, transport } = await makeClient({
        initialMaxNodes: 64,
        manualStepping: true,
      });

      const gen1Netlist = makeRawNetlist(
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
      );
      await client.loadNetlist(gen1Netlist, 'coldReset');
      await client.stepTick();
      expect(client.readNodeState(asNodeId(0))).toBe(0);
      expect(client.readNodeState(asNodeId(1))).toBe(1);

      const largeNodeCount = 320_000;
      const gen2Netlist = makeRawNetlist(
        [
          {
            id: asComponentId(1),
            typeId: 'io_button',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
            params: {},
          },
          {
            id: asComponentId(3),
            typeId: 'io_switch',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(largeNodeCount - 2)] }],
            params: { defaultState: 1 },
          },
          {
            id: asComponentId(2),
            typeId: 'gate_not',
            inputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
            outputs: [{ bitWidth: 1, nodes: [asNodeId(largeNodeCount - 1)] }],
            params: {},
          },
        ],
        largeNodeCount,
        2,
      );
      await client.loadNetlist(gen2Netlist, 'coldReset');
      expect(transport.activeSab).not.toBeNull();
      if (transport.activeSab !== null) {
        expect(new ArenaReader(transport.activeSab).getMaxNodes()).toBe(524_288);
      }

      await client.stepTick();
      client.pokeInput(asComponentId(1), 'button', 1);
      transport.stepScheduledSlice(16);
      await client.stepTick();

      const bigSnap = new Uint8Array(largeNodeCount);
      const copiedBig = client.readNodeStatesSnapshot(bigSnap);
      expect(copiedBig).toBe(largeNodeCount);
      expect(bigSnap[0]).toBe(1);
      expect(bigSnap[largeNodeCount - 2]).toBe(1);
      expect(bigSnap[largeNodeCount - 1]).toBe(0);

      await client.loadNetlist(makeRawNetlist(gen1Netlist.components, 2, 3), 'preserveState');
      expect(client.readTelemetry().activeNodeCount).toBe(2);

      const shrinkSnap = new Uint8Array(16).fill(1);
      const copiedShrink = client.readNodeStatesSnapshot(shrinkSnap);
      expect(copiedShrink).toBe(2);
      expect(shrinkSnap[0]).toBe(1);
      expect(shrinkSnap[1]).toBe(0);
      expect([...shrinkSnap.subarray(2)]).toEqual(new Array(14).fill(0));
    });
  });
});
