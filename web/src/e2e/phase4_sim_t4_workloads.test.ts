import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ComponentId,
  ComponentIdAllocator,
  type ComponentParams,
  type ComponentTypeId,
  type CustomIcRegistry,
  type LogicLevel,
  type PlacedComponent,
  type SchematicDocument,
  type SubcircuitDefinition,
  type WireSegment,
  asGridX,
  asGridY,
  asSubcircuitId,
  asWireId,
  compileSchematic,
  createCustomIcRegistry,
  createEmptyProject,
  extractSortedPorts,
  getComponentPinWorldPositions,
} from '../core';
import { SIM_STATUS_PAUSED, SIM_STATUS_RUNNING } from '../worker';
import { buildNorSrLatchCircuit } from './circuits';
import {
  type E2EWorkspaceHarness,
  createE2EWorkspaceHarness,
  runWorkerTicksAndPoll,
} from './harness';

const activeHarnesses: E2EWorkspaceHarness[] = [];

async function makeHarness(
  options?: Parameters<typeof createE2EWorkspaceHarness>[0],
): Promise<E2EWorkspaceHarness> {
  const h = await createE2EWorkspaceHarness(options);
  activeHarnesses.push(h);
  return h;
}

interface PinRef {
  readonly comp: PlacedComponent;
  readonly pinName: string;
}

class CollisionFreeBuilder {
  private readonly components: PlacedComponent[] = [];
  private readonly wires: WireSegment[] = [];
  private readonly connectedDrivers = new Set<string>();
  private readonly driverDropPoints = new Map<string, { readonly x: number; readonly y: number }>();
  private wireSeq = 1;
  private slotIndex = 0;
  private netIndex = 0;

  constructor(
    private readonly alloc: ComponentIdAllocator,
    private readonly customIcs?: CustomIcRegistry,
    private readonly prefix = 't4',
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

  nextSlotX(): number {
    return this.slotIndex++ * 24;
  }

  pin(comp: PlacedComponent, pinName: string): PinRef {
    return { comp, pinName };
  }

  getDriverDropPoint(
    compId: ComponentId,
    pinName: string,
  ): { readonly x: number; readonly y: number } {
    const found = this.driverDropPoints.get(`${compId}:${pinName}`);
    if (found === undefined) {
      throw new Error(`Missing recorded driver drop point for ${compId}:${pinName}`);
    }
    return found;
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
    this.driverDropPoints.set(driverKey, { x: driverDropX, y: driverResolved.y });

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

function makeSubcircuitDef(
  id: string,
  typeId: SubcircuitDefinition['typeId'],
  name: string,
  schematic: SchematicDocument,
): SubcircuitDefinition {
  const extracted = extractSortedPorts(schematic);
  return {
    id: asSubcircuitId(id),
    typeId,
    name,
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

function buildDLatchSubcircuit(alloc: ComponentIdAllocator): SubcircuitDefinition {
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

  return makeSubcircuitDef('ic-d-latch', 'custom_d_latch', 'D Latch', b.buildSchematic());
}

function buildDffPosSubcircuit(
  alloc: ComponentIdAllocator,
  dLatchDef: SubcircuitDefinition,
): SubcircuitDefinition {
  const customIcs = createCustomIcRegistry([dLatchDef]);
  const b = new CollisionFreeBuilder(alloc, customIcs, 'dffp');
  const pD = b.place('port_input', 'd', {}, 0);
  const pClk = b.place('port_input', 'clk', {}, 1);
  const clkInv = b.place('gate_not', 'CLK_INV');
  const master = b.place('custom_d_latch', 'MASTER');
  const slave = b.place('custom_d_latch', 'SLAVE');
  const pQ = b.place('port_output', 'q', {}, 0);
  const pNQ = b.place('port_output', 'nq', {}, 1);

  b.connect(b.pin(pD, 'out'), [b.pin(master, 'd')]);
  b.connect(b.pin(pClk, 'out'), [b.pin(clkInv, 'in'), b.pin(slave, 'e')]);
  b.connect(b.pin(clkInv, 'out'), [b.pin(master, 'e')]);
  b.connect(b.pin(master, 'q'), [b.pin(slave, 'd')]);
  b.connect(b.pin(slave, 'q'), [b.pin(pQ, 'in')]);
  b.connect(b.pin(slave, 'nq'), [b.pin(pNQ, 'in')]);

  return makeSubcircuitDef('ic-dff-pos', 'custom_dff_pos', 'DFF Pos', b.buildSchematic());
}

function buildDffNegSubcircuit(
  alloc: ComponentIdAllocator,
  dLatchDef: SubcircuitDefinition,
): SubcircuitDefinition {
  const customIcs = createCustomIcRegistry([dLatchDef]);
  const b = new CollisionFreeBuilder(alloc, customIcs, 'dffn');
  const pD = b.place('port_input', 'd', {}, 0);
  const pClk = b.place('port_input', 'clk', {}, 1);
  const clkInv = b.place('gate_not', 'CLK_INV');
  const master = b.place('custom_d_latch', 'MASTER');
  const slave = b.place('custom_d_latch', 'SLAVE');
  const pQ = b.place('port_output', 'q', {}, 0);
  const pNQ = b.place('port_output', 'nq', {}, 1);

  b.connect(b.pin(pD, 'out'), [b.pin(master, 'd')]);
  b.connect(b.pin(pClk, 'out'), [b.pin(master, 'e'), b.pin(clkInv, 'in')]);
  b.connect(b.pin(clkInv, 'out'), [b.pin(slave, 'e')]);
  b.connect(b.pin(master, 'q'), [b.pin(slave, 'd')]);
  b.connect(b.pin(slave, 'q'), [b.pin(pQ, 'in')]);
  b.connect(b.pin(slave, 'nq'), [b.pin(pNQ, 'in')]);

  return makeSubcircuitDef('ic-dff-neg', 'custom_dff_neg', 'DFF Neg', b.buildSchematic());
}

function buildHalfAdderDef(alloc: ComponentIdAllocator): SubcircuitDefinition {
  const b = new CollisionFreeBuilder(alloc, undefined, 'ha');
  const pA = b.place('port_input', 'a', {}, 0);
  const pB = b.place('port_input', 'b', {}, 1);
  const xorGate = b.place('gate_xor', 'SUM');
  const andGate = b.place('gate_and', 'COUT');
  const pSum = b.place('port_output', 'sum', {}, 0);
  const pCout = b.place('port_output', 'cout', {}, 1);

  b.connect(b.pin(pA, 'out'), [b.pin(xorGate, 'a'), b.pin(andGate, 'a')]);
  b.connect(b.pin(pB, 'out'), [b.pin(xorGate, 'b'), b.pin(andGate, 'b')]);
  b.connect(b.pin(xorGate, 'out'), [b.pin(pSum, 'in')]);
  b.connect(b.pin(andGate, 'out'), [b.pin(pCout, 'in')]);

  return makeSubcircuitDef('ic-ha', 'custom_half_adder', 'Half Adder', b.buildSchematic());
}

function buildFullAdderDef(
  alloc: ComponentIdAllocator,
  haDef: SubcircuitDefinition,
): SubcircuitDefinition {
  const customIcs = createCustomIcRegistry([haDef]);
  const b = new CollisionFreeBuilder(alloc, customIcs, 'fa');
  const pA = b.place('port_input', 'a', {}, 0);
  const pB = b.place('port_input', 'b', {}, 1);
  const pCin = b.place('port_input', 'cin', {}, 2);
  const ha1 = b.place('custom_half_adder', 'HA1');
  const ha2 = b.place('custom_half_adder', 'HA2');
  const orCarry = b.place('gate_or', 'OR_CARRY');
  const pSum = b.place('port_output', 'sum', {}, 0);
  const pCout = b.place('port_output', 'cout', {}, 1);

  b.connect(b.pin(pA, 'out'), [b.pin(ha1, 'a')]);
  b.connect(b.pin(pB, 'out'), [b.pin(ha1, 'b')]);
  b.connect(b.pin(pCin, 'out'), [b.pin(ha2, 'b')]);
  b.connect(b.pin(ha1, 'sum'), [b.pin(ha2, 'a')]);
  b.connect(b.pin(ha1, 'cout'), [b.pin(orCarry, 'a')]);
  b.connect(b.pin(ha2, 'cout'), [b.pin(orCarry, 'b')]);
  b.connect(b.pin(ha2, 'sum'), [b.pin(pSum, 'in')]);
  b.connect(b.pin(orCarry, 'out'), [b.pin(pCout, 'in')]);

  return makeSubcircuitDef('ic-fa', 'custom_full_adder', 'Full Adder', b.buildSchematic());
}

function readLedsValue(h: E2EWorkspaceHarness, ledsLsbToMsb: readonly PlacedComponent[]): number {
  let value = 0;
  for (let i = 0; i < ledsLsbToMsb.length; i++) {
    const led = ledsLsbToMsb[i];
    if (led !== undefined && h.workspace.getLedVisualState(led).level === 1) {
      value |= 1 << i;
    }
  }
  return value;
}

function setSwitchLevel(h: E2EWorkspaceHarness, sw: PlacedComponent, desired: LogicLevel): void {
  const cur = h.workspace.getComponentPinStates(sw.id).out ?? 0;
  if (cur !== desired) {
    h.workspace.toggleSwitch(sw.id);
  }
}

afterEach(() => {
  while (activeHarnesses.length > 0) {
    activeHarnesses.pop()?.dispose();
  }
  vi.unstubAllGlobals();
});

describe('Phase 4 Tier 4: Realistic Digital-Logic Workloads', () => {
  it('T4-P4-01: NOR SR Latch & 4-NAND Gated D-Latch hold state across live preserveState LED tap without glitch', async () => {
    // Part A: NOR SR Latch
    {
      const alloc = new ComponentIdAllocator();
      const sr = buildNorSrLatchCircuit(alloc);
      const h = await makeHarness({
        autoStartPolling: false,
        initialProject: {
          ...createEmptyProject('t4-01a', 'NOR SR Latch', '2026-01-01T00:00:00.000Z'),
          schematic: sr.schematic,
        },
      });
      await h.workspace.waitForWorkerSync();
      h.workspace.pollTelemetryNow();

      const swS = sr.schematic.components.find((c) => c.label === 'S');
      const swR = sr.schematic.components.find((c) => c.label === 'R');
      const ledQ = sr.schematic.components.find((c) => c.label === 'Q');
      const ledNQ = sr.schematic.components.find((c) => c.label === '~Q');
      expect(swS && swR && ledQ && ledNQ).toBeDefined();
      if (!swS || !swR || !ledQ || !ledNQ) return;

      expect(h.workspace.getLedVisualState(ledQ).level).toBe(0);
      expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);

      await runWorkerTicksAndPoll(h, 1);
      expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
      expect(h.workspace.getLedVisualState(ledNQ).level).toBe(1);

      // Set (S=1, R=0) -> steady Q=1, ~Q=0
      h.workspace.toggleSwitch(swS.id);
      await runWorkerTicksAndPoll(h, 3);
      expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
      expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);

      // Hold (S=0, R=0) -> holds Q=1, ~Q=0
      h.workspace.toggleSwitch(swS.id);
      await runWorkerTicksAndPoll(h, 3);
      expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
      expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);

      // Reset (S=0, R=1) -> steady Q=0, ~Q=1
      h.workspace.toggleSwitch(swR.id);
      await runWorkerTicksAndPoll(h, 3);
      expect(h.workspace.getLedVisualState(ledQ).level).toBe(0);
      expect(h.workspace.getLedVisualState(ledNQ).level).toBe(1);

      // Hold (S=0, R=0) -> holds Q=0, ~Q=1
      h.workspace.toggleSwitch(swR.id);
      await runWorkerTicksAndPoll(h, 3);
      expect(h.workspace.getLedVisualState(ledQ).level).toBe(0);
      expect(h.workspace.getLedVisualState(ledNQ).level).toBe(1);
    }

    // Part B: 4-NAND + 1-NOT Gated D-Latch + live preserveState LED tap at y=-2
    {
      const alloc = new ComponentIdAllocator();
      const b = new CollisionFreeBuilder(alloc, undefined, 'gdl');
      const swD = b.place('io_switch', 'D', { defaultState: 0 });
      const swE = b.place('io_switch', 'E', { defaultState: 0 });
      const notD = b.place('gate_not', 'NOT_D');
      const nandS = b.place('gate_nand', 'NAND_S');
      const nandR = b.place('gate_nand', 'NAND_R');
      const nandQ = b.place('gate_nand', 'NAND_Q');
      const nandNQ = b.place('gate_nand', 'NAND_NQ');
      const ledQ = b.place('io_led', 'Q');
      const ledNQ = b.place('io_led', 'NQ');

      b.connect(b.pin(swD, 'out'), [b.pin(notD, 'in'), b.pin(nandS, 'a')]);
      b.connect(b.pin(swE, 'out'), [b.pin(nandS, 'b'), b.pin(nandR, 'b')]);
      b.connect(b.pin(notD, 'out'), [b.pin(nandR, 'a')]);
      b.connect(b.pin(nandS, 'out'), [b.pin(nandQ, 'a')]);
      b.connect(b.pin(nandR, 'out'), [b.pin(nandNQ, 'b')]);
      b.connect(b.pin(nandQ, 'out'), [b.pin(nandNQ, 'a'), b.pin(ledQ, 'in')]);
      b.connect(b.pin(nandNQ, 'out'), [b.pin(nandQ, 'b'), b.pin(ledNQ, 'in')]);

      const h = await makeHarness({
        autoStartPolling: false,
        initialProject: {
          ...createEmptyProject('t4-01b', '4-NAND Gated D-Latch', '2026-01-01T00:00:00.000Z'),
          schematic: b.buildSchematic(),
        },
      });
      await h.workspace.waitForWorkerSync();

      // Enable E=1 with D=0 -> Q=0, ~Q=1
      h.workspace.toggleSwitch(swE.id);
      await runWorkerTicksAndPoll(h, 4);
      expect(h.workspace.getLedVisualState(ledQ).level).toBe(0);
      expect(h.workspace.getLedVisualState(ledNQ).level).toBe(1);

      // Transparent: D=1 while E=1 -> Q=1, ~Q=0
      h.workspace.toggleSwitch(swD.id);
      await runWorkerTicksAndPoll(h, 4);
      expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
      expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);

      // Hold: E=0 -> keeps Q=1, ~Q=0 even when D toggles 1 -> 0 -> 1
      h.workspace.toggleSwitch(swE.id);
      await runWorkerTicksAndPoll(h, 2);
      expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
      expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);

      h.workspace.toggleSwitch(swD.id);
      await runWorkerTicksAndPoll(h, 4);
      expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
      expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);

      h.workspace.toggleSwitch(swD.id);
      await runWorkerTicksAndPoll(h, 4);
      expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
      expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);

      // Live preserveState tap onto nandQ.out via y = -2 corridor while E=0
      const drop = b.getDriverDropPoint(nandQ.id, 'out');
      const ledProbe = h.workspace.placeComponent('io_led', {
        x: asGridX(b.nextSlotX()),
        y: asGridY(0),
      });
      expect(ledProbe).not.toBeNull();
      if (ledProbe === null) return;
      const probeIn = getComponentPinWorldPositions(ledProbe).find((p) => p.name === 'in');
      expect(probeIn).toBeDefined();
      if (probeIn === undefined) return;

      h.workspace.commitWireRoute([
        { x: asGridX(drop.x), y: asGridY(drop.y) },
        { x: asGridX(drop.x), y: asGridY(-2) },
        { x: probeIn.x, y: asGridY(-2) },
        { x: probeIn.x, y: probeIn.y },
      ]);
      await h.workspace.waitForWorkerSync();
      await runWorkerTicksAndPoll(h, 4);

      expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
      expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);
      expect(h.workspace.getLedVisualState(ledProbe).level).toBe(1);
    }
  });

  it('T4-P4-02: Edge-Triggered Master-Slave Positive D Flip-Flop captures only on CLK 0->1 rising edge', async () => {
    const alloc = new ComponentIdAllocator();
    const dLatchDef = buildDLatchSubcircuit(alloc);
    const dffPosDef = buildDffPosSubcircuit(alloc, dLatchDef);
    const customIcs = createCustomIcRegistry([dLatchDef, dffPosDef]);

    const b = new CollisionFreeBuilder(alloc, customIcs, 'dffpos_root');
    const clk = b.place('io_clock', 'CLK', { halfPeriodTicks: 20 });
    const swD = b.place('io_switch', 'D', { defaultState: 0 });
    const dff = b.place('custom_dff_pos', 'DFF');
    const ledQ = b.place('io_led', 'Q');
    const ledNQ = b.place('io_led', 'NQ');

    b.connect(b.pin(swD, 'out'), [b.pin(dff, 'd')]);
    b.connect(b.pin(clk, 'out'), [b.pin(dff, 'clk')]);
    b.connect(b.pin(dff, 'q'), [b.pin(ledQ, 'in')]);
    b.connect(b.pin(dff, 'nq'), [b.pin(ledNQ, 'in')]);

    const h = await makeHarness({
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject('t4-02', 'Master-Slave DFF', '2026-01-01T00:00:00.000Z'),
        schematic: b.buildSchematic(),
        customIcs: [dLatchDef, dffPosDef],
      },
    });
    await h.workspace.waitForWorkerSync();

    // Tick(1): cold-reset settles cleanly to Q=0, ~Q=1
    await runWorkerTicksAndPoll(h, 1);
    expect(h.workspace.getLedVisualState(ledQ).level).toBe(0);
    expect(h.workspace.getLedVisualState(ledNQ).level).toBe(1);

    // Tick(2) while CLK=0: toggle D=1, step 6 ticks -> Master captures 1, Slave Q remains 0
    await runWorkerTicksAndPoll(h, 1);
    h.workspace.toggleSwitch(swD.id);
    await runWorkerTicksAndPoll(h, 6);
    expect(h.workspace.telemetry.tick).toBe(8n);
    expect(h.workspace.getLedVisualState(ledQ).level).toBe(0);
    expect(h.workspace.getLedVisualState(ledNQ).level).toBe(1);

    // Rising edge at Tick(20): Q still 0 at edge, then Slave captures 1 by Tick(25)
    await h.workspace.stepClockEdge();
    h.workspace.pollTelemetryNow();
    expect(h.workspace.telemetry.tick).toBe(20n);
    expect(h.workspace.getLedVisualState(ledQ).level).toBe(0);

    await runWorkerTicksAndPoll(h, 5);
    expect(h.workspace.telemetry.tick).toBe(25n);
    expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
    expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);

    // While CLK=1: toggle D=0, step 6 ticks -> Master locked, Q remains 1
    h.workspace.toggleSwitch(swD.id);
    await runWorkerTicksAndPoll(h, 6);
    expect(h.workspace.telemetry.tick).toBe(31n);
    expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
    expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);

    // Falling edge Tick(40) -> Master captures 0; next rising edge Tick(60) + 5 ticks -> Q=0, ~Q=1
    await h.workspace.stepClockEdge();
    await h.workspace.stepClockEdge();
    await runWorkerTicksAndPoll(h, 5);
    expect(h.workspace.telemetry.tick).toBe(65n);
    expect(h.workspace.getLedVisualState(ledQ).level).toBe(0);
    expect(h.workspace.getLedVisualState(ledNQ).level).toBe(1);

    // Reset restores Q=0, ~Q=1
    await h.workspace.reset();
    await runWorkerTicksAndPoll(h, 1);
    expect(h.workspace.telemetry.tick).toBe(1n);
    expect(h.workspace.getLedVisualState(ledQ).level).toBe(0);
    expect(h.workspace.getLedVisualState(ledNQ).level).toBe(1);
  });

  it('T4-P4-03: 4-Bit Binary Ripple Counter counts 0000..1111 -> 0000 modulo-16 and resets cleanly', async () => {
    const alloc = new ComponentIdAllocator();
    const dLatchDef = buildDLatchSubcircuit(alloc);
    const dffNegDef = buildDffNegSubcircuit(alloc, dLatchDef);
    const customIcs = createCustomIcRegistry([dLatchDef, dffNegDef]);

    const b = new CollisionFreeBuilder(alloc, customIcs, 'rcnt');
    const clk = b.place('io_clock', 'CLK', { halfPeriodTicks: 30 });
    const ff0 = b.place('custom_dff_neg', 'FF0');
    const ff1 = b.place('custom_dff_neg', 'FF1');
    const ff2 = b.place('custom_dff_neg', 'FF2');
    const ff3 = b.place('custom_dff_neg', 'FF3');
    const led0 = b.place('io_led', 'Q0');
    const led1 = b.place('io_led', 'Q1');
    const led2 = b.place('io_led', 'Q2');
    const led3 = b.place('io_led', 'Q3');

    b.connect(b.pin(clk, 'out'), [b.pin(ff0, 'clk')]);
    b.connect(b.pin(ff0, 'nq'), [b.pin(ff0, 'd')]);
    b.connect(b.pin(ff0, 'q'), [b.pin(ff1, 'clk'), b.pin(led0, 'in')]);
    b.connect(b.pin(ff1, 'nq'), [b.pin(ff1, 'd')]);
    b.connect(b.pin(ff1, 'q'), [b.pin(ff2, 'clk'), b.pin(led1, 'in')]);
    b.connect(b.pin(ff2, 'nq'), [b.pin(ff2, 'd')]);
    b.connect(b.pin(ff2, 'q'), [b.pin(ff3, 'clk'), b.pin(led2, 'in')]);
    b.connect(b.pin(ff3, 'nq'), [b.pin(ff3, 'd')]);
    b.connect(b.pin(ff3, 'q'), [b.pin(led3, 'in')]);

    const h = await makeHarness({
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject('t4-03', '4-Bit Ripple Counter', '2026-01-01T00:00:00.000Z'),
        schematic: b.buildSchematic(),
        customIcs: [dLatchDef, dffNegDef],
      },
    });
    await h.workspace.waitForWorkerSync();

    const qLeds = [led0, led1, led2, led3];
    await runWorkerTicksAndPoll(h, 1);
    expect(readLedsValue(h, qLeds)).toBe(0);

    const observedCounts: number[] = [];
    for (let cycle = 1; cycle <= 16; cycle++) {
      await h.workspace.stepClockEdge();
      await h.workspace.stepClockEdge();
      await runWorkerTicksAndPoll(h, 25);
      const count = readLedsValue(h, qLeds);
      observedCounts.push(count);
      expect(count).toBe(cycle % 16);
    }
    expect(observedCounts).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 0]);

    // Step one more cycle to non-zero, then verify Reset restores 0000
    await h.workspace.stepClockEdge();
    await h.workspace.stepClockEdge();
    await runWorkerTicksAndPoll(h, 25);
    expect(readLedsValue(h, qLeds)).toBe(1);

    await h.workspace.reset();
    await runWorkerTicksAndPoll(h, 1);
    expect(readLedsValue(h, qLeds)).toBe(0);
  });

  it('T4-P4-04: 4-Bit Ripple-Carry Full Adder (3-level hierarchy) verifies internedPaths, carry ripple timing, and sums', async () => {
    const alloc = new ComponentIdAllocator();
    const haDef = buildHalfAdderDef(alloc);
    const faDef = buildFullAdderDef(alloc, haDef);
    const customIcs = createCustomIcRegistry([haDef, faDef]);

    const b = new CollisionFreeBuilder(alloc, customIcs, 'rca');
    const swA = [
      b.place('io_switch', 'A0', { defaultState: 0 }),
      b.place('io_switch', 'A1', { defaultState: 0 }),
      b.place('io_switch', 'A2', { defaultState: 0 }),
      b.place('io_switch', 'A3', { defaultState: 0 }),
    ] as const;
    const swB = [
      b.place('io_switch', 'B0', { defaultState: 0 }),
      b.place('io_switch', 'B1', { defaultState: 0 }),
      b.place('io_switch', 'B2', { defaultState: 0 }),
      b.place('io_switch', 'B3', { defaultState: 0 }),
    ] as const;
    const swCin = b.place('io_switch', 'Cin', { defaultState: 0 });
    const fa0 = b.place('custom_full_adder', 'FA0');
    const fa1 = b.place('custom_full_adder', 'FA1');
    const fa2 = b.place('custom_full_adder', 'FA2');
    const fa3 = b.place('custom_full_adder', 'FA3');
    const ledS = [
      b.place('io_led', 'S0'),
      b.place('io_led', 'S1'),
      b.place('io_led', 'S2'),
      b.place('io_led', 'S3'),
    ] as const;
    const ledCout = b.place('io_led', 'Cout');

    const fas = [fa0, fa1, fa2, fa3] as const;
    for (let i = 0; i < 4; i++) {
      const aSw = swA[i];
      const bSw = swB[i];
      const fa = fas[i];
      const sLed = ledS[i];
      if (aSw && bSw && fa && sLed) {
        b.connect(b.pin(aSw, 'out'), [b.pin(fa, 'a')]);
        b.connect(b.pin(bSw, 'out'), [b.pin(fa, 'b')]);
        b.connect(b.pin(fa, 'sum'), [b.pin(sLed, 'in')]);
      }
    }
    b.connect(b.pin(swCin, 'out'), [b.pin(fa0, 'cin')]);
    b.connect(b.pin(fa0, 'cout'), [b.pin(fa1, 'cin')]);
    b.connect(b.pin(fa1, 'cout'), [b.pin(fa2, 'cin')]);
    b.connect(b.pin(fa2, 'cout'), [b.pin(fa3, 'cin')]);
    b.connect(b.pin(fa3, 'cout'), [b.pin(ledCout, 'in')]);

    const schematic = b.buildSchematic();
    const interned = new Map<string, ComponentId>();
    const compiled = compileSchematic(schematic, {
      netlistGeneration: 1,
      customIcs,
      allocator: alloc,
      internedPaths: interned,
    });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    // 3-level \x1f paths (FA\x1fHA\x1fgate), 20 primitive gates + 14 I/O = 34 primitives
    expect([...interned.keys()].some((k) => k.split('\x1f').length === 3)).toBe(true);
    expect(compiled.netlist.components).toHaveLength(34);
    for (const comp of compiled.netlist.components) {
      expect(comp.typeId.startsWith('custom_')).toBe(false);
      expect(comp.typeId.startsWith('port_')).toBe(false);
    }

    const h = await makeHarness({
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject('t4-04', '4-Bit RCA', '2026-01-01T00:00:00.000Z'),
        schematic,
        customIcs: [haDef, faDef],
      },
    });
    await h.workspace.waitForWorkerSync();

    // Carry-chain unit-delay test: 0xF + 0x0 + Cin (0 -> 1)
    for (const s of swA) setSwitchLevel(h, s, 1);
    for (const s of swB) setSwitchLevel(h, s, 0);
    setSwitchLevel(h, swCin, 0);
    await runWorkerTicksAndPoll(h, 4);
    expect(readLedsValue(h, ledS)).toBe(0xf);
    expect(h.workspace.getLedVisualState(ledCout).level).toBe(0);

    setSwitchLevel(h, swCin, 1);
    const expectedWave: readonly (readonly [number, LogicLevel])[] = [
      [0b1110, 0], // T+1: S0=0
      [0b1110, 0], // T+2: C1 settles
      [0b1100, 0], // T+3: S1=0
      [0b1100, 0], // T+4: C2 settles
      [0b1000, 0], // T+5: S2=0
      [0b1000, 0], // T+6: C3 settles
      [0b0000, 0], // T+7: S3=0
      [0b0000, 1], // T+8: Cout=1
    ];
    for (const [expSum, expCout] of expectedWave) {
      await runWorkerTicksAndPoll(h, 1);
      expect(readLedsValue(h, ledS)).toBe(expSum);
      expect(h.workspace.getLedVisualState(ledCout).level).toBe(expCout);
    }

    // Arithmetic truth cases
    const cases: readonly (readonly [number, number, LogicLevel, number, LogicLevel])[] = [
      [0, 0, 0, 0, 0],
      [5, 3, 0, 8, 0],
      [15, 1, 0, 0, 1],
      [15, 15, 1, 15, 1],
    ];
    for (const [aVal, bVal, cinVal, expSum, expCout] of cases) {
      for (let i = 0; i < 4; i++) {
        const aSw = swA[i];
        const bSw = swB[i];
        if (aSw) setSwitchLevel(h, aSw, ((aVal >> i) & 1) as LogicLevel);
        if (bSw) setSwitchLevel(h, bSw, ((bVal >> i) & 1) as LogicLevel);
      }
      setSwitchLevel(h, swCin, cinVal);
      await runWorkerTicksAndPoll(h, 10);
      expect(readLedsValue(h, ledS)).toBe(expSum);
      expect(h.workspace.getLedVisualState(ledCout).level).toBe(expCout);
    }
  });

  it('T4-P4-05: 4-Bit Maximal-Length LFSR (x^4 + x^3 + 1) cycles through all 15 non-zero states', async () => {
    const alloc = new ComponentIdAllocator();
    const dLatchDef = buildDLatchSubcircuit(alloc);
    const dffPosDef = buildDffPosSubcircuit(alloc, dLatchDef);
    const customIcs = createCustomIcRegistry([dLatchDef, dffPosDef]);

    const b = new CollisionFreeBuilder(alloc, customIcs, 'lfsr');
    const clk = b.place('io_clock', 'CLK', { halfPeriodTicks: 10 });
    const btnSeed = b.place('io_button', 'SEED');
    const xorFb = b.place('gate_xor', 'XOR_FB');
    const orSeed = b.place('gate_or', 'OR_SEED');
    const ff0 = b.place('custom_dff_pos', 'FF0');
    const ff1 = b.place('custom_dff_pos', 'FF1');
    const ff2 = b.place('custom_dff_pos', 'FF2');
    const ff3 = b.place('custom_dff_pos', 'FF3');
    const led0 = b.place('io_led', 'Q0');
    const led1 = b.place('io_led', 'Q1');
    const led2 = b.place('io_led', 'Q2');
    const led3 = b.place('io_led', 'Q3');

    b.connect(b.pin(clk, 'out'), [
      b.pin(ff0, 'clk'),
      b.pin(ff1, 'clk'),
      b.pin(ff2, 'clk'),
      b.pin(ff3, 'clk'),
    ]);
    b.connect(b.pin(btnSeed, 'out'), [b.pin(orSeed, 'b')]);
    b.connect(b.pin(xorFb, 'out'), [b.pin(orSeed, 'a')]);
    b.connect(b.pin(orSeed, 'out'), [b.pin(ff0, 'd')]);
    b.connect(b.pin(ff0, 'q'), [b.pin(ff1, 'd'), b.pin(led0, 'in')]);
    b.connect(b.pin(ff1, 'q'), [b.pin(ff2, 'd'), b.pin(led1, 'in')]);
    b.connect(b.pin(ff2, 'q'), [b.pin(ff3, 'd'), b.pin(xorFb, 'b'), b.pin(led2, 'in')]);
    b.connect(b.pin(ff3, 'q'), [b.pin(xorFb, 'a'), b.pin(led3, 'in')]);

    const h = await makeHarness({
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject('t4-05', '4-Bit LFSR', '2026-01-01T00:00:00.000Z'),
        schematic: b.buildSchematic(),
        customIcs: [dLatchDef, dffPosDef],
      },
    });
    await h.workspace.waitForWorkerSync();

    const qLeds = [led0, led1, led2, led3];
    await runWorkerTicksAndPoll(h, 1);
    expect(readLedsValue(h, qLeds)).toBe(0);

    // Inject seed 0001 via io_button while CLK=0, then clock rising edge -> Tick(15)
    await runWorkerTicksAndPoll(h, 1);
    h.workspace.pressButton(btnSeed.id);
    await runWorkerTicksAndPoll(h, 4);
    await h.workspace.stepClockEdge();
    await runWorkerTicksAndPoll(h, 5);
    expect(readLedsValue(h, qLeds)).toBe(1);

    h.workspace.releaseButton(btnSeed.id);

    const observed: number[] = [];
    for (let cycle = 0; cycle < 15; cycle++) {
      await h.workspace.stepClockEdge(); // falling CLK=0
      await h.workspace.stepClockEdge(); // rising CLK=1
      await runWorkerTicksAndPoll(h, 6);
      observed.push(readLedsValue(h, qLeds));
    }

    const expectedSequence = [2, 4, 9, 3, 6, 13, 10, 5, 11, 7, 15, 14, 12, 8, 1];
    expect(observed).toEqual(expectedSequence);
    expect(new Set(observed).size).toBe(15);
    expect(observed).not.toContain(0);
    expect(observed[14]).toBe(1);
  });

  it('T4-P4-06: Clocked 101 Sequence Detector Moore FSM detects overlapping sequences accurately', async () => {
    const alloc = new ComponentIdAllocator();
    const dLatchDef = buildDLatchSubcircuit(alloc);
    const dffPosDef = buildDffPosSubcircuit(alloc, dLatchDef);
    const customIcs = createCustomIcRegistry([dLatchDef, dffPosDef]);

    const b = new CollisionFreeBuilder(alloc, customIcs, 'fsm101');
    const clk = b.place('io_clock', 'CLK', { halfPeriodTicks: 12 });
    const swX = b.place('io_switch', 'X', { defaultState: 0 });
    const ff0 = b.place('custom_dff_pos', 'FF0');
    const ff1 = b.place('custom_dff_pos', 'FF1');
    const notX = b.place('gate_not', 'NOT_X');
    const t1And = b.place('gate_and', 'T1');
    const t2aAnd = b.place('gate_and', 'T2A');
    const t2And = b.place('gate_and', 'T2');
    const n1Or = b.place('gate_or', 'N1');
    const zAnd = b.place('gate_and', 'Z_OUT');
    const ledZ = b.place('io_led', 'Z');

    b.connect(b.pin(clk, 'out'), [b.pin(ff0, 'clk'), b.pin(ff1, 'clk')]);
    b.connect(b.pin(swX, 'out'), [b.pin(ff0, 'd'), b.pin(notX, 'in'), b.pin(t2And, 'b')]);
    b.connect(b.pin(notX, 'out'), [b.pin(t1And, 'b')]);
    b.connect(b.pin(ff0, 'q'), [b.pin(t1And, 'a'), b.pin(zAnd, 'b')]);
    b.connect(b.pin(ff0, 'nq'), [b.pin(t2aAnd, 'b')]);
    b.connect(b.pin(ff1, 'q'), [b.pin(t2aAnd, 'a'), b.pin(zAnd, 'a')]);
    b.connect(b.pin(t2aAnd, 'out'), [b.pin(t2And, 'a')]);
    b.connect(b.pin(t1And, 'out'), [b.pin(n1Or, 'a')]);
    b.connect(b.pin(t2And, 'out'), [b.pin(n1Or, 'b')]);
    b.connect(b.pin(n1Or, 'out'), [b.pin(ff1, 'd')]);
    b.connect(b.pin(zAnd, 'out'), [b.pin(ledZ, 'in')]);

    const h = await makeHarness({
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject('t4-06', '101 Moore FSM', '2026-01-01T00:00:00.000Z'),
        schematic: b.buildSchematic(),
        customIcs: [dLatchDef, dffPosDef],
      },
    });
    await h.workspace.waitForWorkerSync();

    const stream: readonly LogicLevel[] = [0, 1, 0, 1, 0, 1, 1, 0];
    const outputs: LogicLevel[] = [];

    for (let i = 0; i < stream.length; i++) {
      const bit = stream[i] ?? 0;
      if (i > 0) {
        await h.workspace.stepClockEdge(); // falling edge CLK=0
      }
      setSwitchLevel(h, swX, bit);
      await h.workspace.stepClockEdge(); // rising edge CLK=1
      await runWorkerTicksAndPoll(h, 6);
      outputs.push(h.workspace.getLedVisualState(ledZ).level);
    }

    expect(outputs).toEqual([0, 0, 0, 1, 0, 1, 0, 0]);
  });

  it('T4-P4-07: 4-stage divider + concurrent 3-NOT ring oscillator runs at 25 MHz, handles live preserveState tap, pauses, and steps 1 tick', async () => {
    const alloc = new ComponentIdAllocator();
    const dLatchDef = buildDLatchSubcircuit(alloc);
    const dffNegDef = buildDffNegSubcircuit(alloc, dLatchDef);
    const customIcs = createCustomIcRegistry([dLatchDef, dffNegDef]);

    const b = new CollisionFreeBuilder(alloc, customIcs, 'divosc');
    const clk = b.place('io_clock', 'CLK', { halfPeriodTicks: 30 });
    const ff0 = b.place('custom_dff_neg', 'FF0');
    const ff1 = b.place('custom_dff_neg', 'FF1');
    const ff2 = b.place('custom_dff_neg', 'FF2');
    const ff3 = b.place('custom_dff_neg', 'FF3');
    const led0 = b.place('io_led', 'Q0');
    const led1 = b.place('io_led', 'Q1');
    const led2 = b.place('io_led', 'Q2');
    const led3 = b.place('io_led', 'Q3');

    const inv1 = b.place('gate_not', 'RING_1');
    const inv2 = b.place('gate_not', 'RING_2');
    const inv3 = b.place('gate_not', 'RING_3');

    b.connect(b.pin(clk, 'out'), [b.pin(ff0, 'clk')]);
    b.connect(b.pin(ff0, 'nq'), [b.pin(ff0, 'd')]);
    b.connect(b.pin(ff0, 'q'), [b.pin(ff1, 'clk'), b.pin(led0, 'in')]);
    b.connect(b.pin(ff1, 'nq'), [b.pin(ff1, 'd')]);
    b.connect(b.pin(ff1, 'q'), [b.pin(ff2, 'clk'), b.pin(led1, 'in')]);
    b.connect(b.pin(ff2, 'nq'), [b.pin(ff2, 'd')]);
    b.connect(b.pin(ff2, 'q'), [b.pin(ff3, 'clk'), b.pin(led2, 'in')]);
    b.connect(b.pin(ff3, 'nq'), [b.pin(ff3, 'd')]);
    b.connect(b.pin(ff3, 'q'), [b.pin(led3, 'in')]);

    b.connect(b.pin(inv1, 'out'), [b.pin(inv2, 'in')]);
    b.connect(b.pin(inv2, 'out'), [b.pin(inv3, 'in')]);
    b.connect(b.pin(inv3, 'out'), [b.pin(inv1, 'in')]);

    const h = await makeHarness({
      manualStepping: true,
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject('t4-07', 'Divider + Ring Osc 25MHz', '2026-01-01T00:00:00.000Z'),
        schematic: b.buildSchematic(),
        customIcs: [dLatchDef, dffNegDef],
      },
    });
    await h.workspace.waitForWorkerSync();

    const qLeds = [led0, led1, led2, led3];
    // Phase 1: 4 divider cycles + verify concurrent ring oscillator inversion
    const divCounts: number[] = [];
    for (let cycle = 1; cycle <= 4; cycle++) {
      await h.workspace.stepClockEdge();
      await h.workspace.stepClockEdge();
      await runWorkerTicksAndPoll(h, 20);
      divCounts.push(readLedsValue(h, qLeds));
    }
    expect(divCounts).toEqual([1, 2, 3, 4]);

    const ringBefore = h.workspace.getComponentPinStates(inv1.id).out ?? 0;
    await runWorkerTicksAndPoll(h, 1);
    const ringAfter = h.workspace.getComponentPinStates(inv1.id).out ?? 0;
    expect(ringAfter).toBe(ringBefore === 1 ? 0 : 1);

    // Phase 2: SetTargetHz(25_000_000) + Run
    await h.workspace.setTargetHz(25_000_000);
    h.workspace.pollTelemetryNow();
    expect(h.workspace.telemetry.targetMilliHz).toBe(25_000_000_000n);

    await h.workspace.setRunState(true);
    h.workspace.pollTelemetryNow();
    expect(h.workspace.telemetry.simStatus).toBe(SIM_STATUS_RUNNING);

    // Phase 3: Advance >= 10_000 ticks in short 0.4ms burst
    const tickBeforeBurst = h.workspace.telemetry.tick;
    h.workerTransport.stepScheduledSlice(0.4);
    h.workspace.pollTelemetryNow();
    expect(h.workspace.telemetry.tick - tickBeforeBurst).toBeGreaterThanOrEqual(10_000n);

    // Phase 4: Live preserveState edit adding LED_DIV_TAP to FF0.q while Running
    const genBeforeTap = h.workspace.telemetry.appliedNetlistGen;
    const tickAtTap = h.workspace.telemetry.tick;
    const drop = b.getDriverDropPoint(ff0.id, 'q');
    const ledDivTap = h.workspace.placeComponent('io_led', {
      x: asGridX(b.nextSlotX()),
      y: asGridY(0),
    });
    expect(ledDivTap).not.toBeNull();
    if (ledDivTap === null) return;
    const tapIn = getComponentPinWorldPositions(ledDivTap).find((p) => p.name === 'in');
    expect(tapIn).toBeDefined();
    if (tapIn === undefined) return;

    h.workspace.pollTelemetryNow();
    const divBeforeTap = readLedsValue(h, qLeds);
    expect(divBeforeTap).toBeGreaterThan(0);

    h.workspace.commitWireRoute([
      { x: asGridX(drop.x), y: asGridY(drop.y) },
      { x: asGridX(drop.x), y: asGridY(-2) },
      { x: tapIn.x, y: asGridY(-2) },
      { x: tapIn.x, y: tapIn.y },
    ]);
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();

    expect(h.workspace.telemetry.appliedNetlistGen).toBeGreaterThan(genBeforeTap);
    expect(h.workspace.telemetry.tick).toBeGreaterThanOrEqual(tickAtTap);
    expect(readLedsValue(h, qLeds)).toBe(divBeforeTap);
    expect(h.workspace.getLedVisualState(ledDivTap).level).toBe(
      h.workspace.getLedVisualState(led0).level,
    );

    // Phase 5: Burst again, Pause, then StepTick
    h.workerTransport.stepScheduledSlice(0.8);
    await h.workspace.setRunState(false);
    h.workspace.pollTelemetryNow();
    expect(h.workspace.telemetry.simStatus).toBe(SIM_STATUS_PAUSED);
    expect(h.workspace.telemetry.achievedMilliHz).toBe(0n);

    const tickBeforeStep = h.workspace.telemetry.tick;
    const ringBeforeStep1 = h.workspace.getComponentPinStates(inv1.id).out ?? 0;
    const ringBeforeStep2 = h.workspace.getComponentPinStates(inv2.id).out ?? 0;
    const ringBeforeStep3 = h.workspace.getComponentPinStates(inv3.id).out ?? 0;
    await h.workspace.stepTick();
    h.workspace.pollTelemetryNow();

    expect(h.workspace.telemetry.tick).toBe(tickBeforeStep + 1n);
    expect(h.workspace.getComponentPinStates(inv1.id).out ?? 0).toBe(ringBeforeStep1 === 1 ? 0 : 1);
    expect(h.workspace.getComponentPinStates(inv2.id).out ?? 0).toBe(ringBeforeStep2 === 1 ? 0 : 1);
    expect(h.workspace.getComponentPinStates(inv3.id).out ?? 0).toBe(ringBeforeStep3 === 1 ? 0 : 1);
    expect(h.workspace.getLedVisualState(ledDivTap).level).toBe(
      h.workspace.getLedVisualState(led0).level,
    );
  });
});
