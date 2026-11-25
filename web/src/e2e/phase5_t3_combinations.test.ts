import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ComponentId,
  ComponentIdAllocator,
  type ComponentParams,
  type ComponentTypeId,
  type CustomIcRegistry,
  type FlattenedNetlist,
  type LogicLevel,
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
  formatByteValue,
  getComponentPinWorldPositions,
  rgb332ToColor,
  rgb332ToRgb,
} from '../core';
import {
  createCanvasInteractionController,
  getComponentWorldBounds,
  hitTestCanvasPoint,
} from '../renderer';
import { createProjectStorageService } from '../storage';
import type { WorkspaceLogic } from '../ui/state/workspaceLogic';
import {
  type BackendCommandResult,
  INPUT_KIND_BUTTON_SET,
  INPUT_KIND_BYTE_SET,
  INPUT_KIND_SWITCH_SET,
  MockSimBackend,
  type SimBackend,
  WasmSimBackend,
  createDefaultSimBackend,
} from '../worker';
import {
  type E2EWorkspaceHarness,
  assertComponentPinSignals,
  createE2EWorkspaceHarness,
  runWorkerTicksAndPoll,
} from './harness';
import { MemoryIDBFactory, MemoryStorage } from './mocks';

const OUT_PINS_8 = ['out0', 'out1', 'out2', 'out3', 'out4', 'out5', 'out6', 'out7'] as const;
const Q_PINS_8 = ['q0', 'q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7'] as const;
const SUM_PINS_8 = ['sum0', 'sum1', 'sum2', 'sum3', 'sum4', 'sum5', 'sum6', 'sum7'] as const;
const IN_PINS_8 = ['in0', 'in1', 'in2', 'in3', 'in4', 'in5', 'in6', 'in7'] as const;
const SEG_PINS_8 = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'dp'] as const;
const COLOR_LED_PINS_8 = ['b0', 'b1', 'g0', 'g1', 'g2', 'r0', 'r1', 'r2'] as const;

const activeHarnesses: E2EWorkspaceHarness[] = [];

async function makeHarness(
  options?: Parameters<typeof createE2EWorkspaceHarness>[0],
): Promise<E2EWorkspaceHarness> {
  const h = await createE2EWorkspaceHarness(options);
  activeHarnesses.push(h);
  return h;
}

function readPinByte(
  workspace: WorkspaceLogic,
  componentId: ComponentId,
  pinNames: readonly string[],
): number {
  const states = workspace.getComponentPinStates(componentId);
  let value = 0;
  for (let i = 0; i < pinNames.length; i++) {
    const name = pinNames[i];
    if (name !== undefined && states[name] === 1) {
      value |= 1 << i;
    }
  }
  return value;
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
    private readonly prefix = 'p5t3',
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
      x: asGridX(k * 36),
      y: asGridY(y),
      rotation: 0,
      label,
      params,
    };
    this.components.push(comp);
    return comp;
  }

  nextSlotX(): number {
    return this.slotIndex++ * 36;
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

    const busY = asGridY(200 + this.netIndex++ * 2);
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

function buildCompositeSubcircuit(alloc: ComponentIdAllocator): SubcircuitDefinition {
  const b = new CollisionFreeBuilder(alloc, undefined, 'comp_ic');
  const pX0 = b.place('port_input', 'x0', {}, 0);
  const pX1 = b.place('port_input', 'x1', {}, 1);
  const pClk = b.place('port_input', 'clk', {}, 2);
  const pEn = b.place('port_input', 'en', {}, 3);

  const dff = b.place('ff_d', 'STAGE_DFF');
  const adder = b.place('arith_adder_8', 'STAGE_ADD');
  const latch = b.place('seq_latch_8', 'STAGE_LATCH');

  const pY0 = b.place('port_output', 'y0', {}, 0);
  const pY1 = b.place('port_output', 'y1', {}, 1);
  const pY2 = b.place('port_output', 'y2', {}, 2);
  const pFfQ = b.place('port_output', 'ffq', {}, 3);

  b.connect(b.pin(pX0, 'out'), [b.pin(dff, 'd'), b.pin(adder, 'a0')]);
  b.connect(b.pin(pX1, 'out'), [b.pin(adder, 'a1'), b.pin(adder, 'b0')]);
  b.connect(b.pin(pClk, 'out'), [b.pin(dff, 'clk')]);
  b.connect(b.pin(dff, 'q'), [b.pin(adder, 'cin'), b.pin(pFfQ, 'in')]);

  for (let i = 0; i < 8; i++) {
    b.connect(b.pin(adder, `sum${i}`), [b.pin(latch, `d${i}`)]);
  }
  b.connect(b.pin(pEn, 'out'), [b.pin(latch, 'en')]);
  b.connect(b.pin(latch, 'q0'), [b.pin(pY0, 'in')]);
  b.connect(b.pin(latch, 'q1'), [b.pin(pY1, 'in')]);
  b.connect(b.pin(latch, 'q2'), [b.pin(pY2, 'in')]);

  const schematic = b.buildSchematic();
  const extracted = extractSortedPorts(schematic);
  return {
    id: asSubcircuitId('ic-p5-composite'),
    typeId: 'custom_p5_stage',
    name: 'P5 Stage',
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
  vi.unstubAllGlobals();
});

describe('Phase 5 Tier 3: Cross-Feature Combinations (COMP-011..021)', () => {
  it('T3-P5-01: io_input_8 (A, B) + io_switch (cin) -> arith_adder_8 -> io_scope_8 (sum) + io_led (cout)', async () => {
    const alloc = new ComponentIdAllocator();
    const b = new CollisionFreeBuilder(alloc);
    const inA = b.place('io_input_8', 'A', { value: 0x3a, radix: 'hex' });
    const inB = b.place('io_input_8', 'B', { value: 0x45, radix: 'dec' });
    const swCin = b.place('io_switch', 'CIN', { defaultState: 0 });
    const adder = b.place('arith_adder_8', 'ADD8');
    const scope = b.place('io_scope_8', 'SUM', { radix: 'hex', signed: false });
    const ledCout = b.place('io_led', 'COUT', { color: 'red' });

    for (let i = 0; i < 8; i++) {
      b.connect(b.pin(inA, `out${i}`), [b.pin(adder, `a${i}`)]);
      b.connect(b.pin(inB, `out${i}`), [b.pin(adder, `b${i}`)]);
      b.connect(b.pin(adder, `sum${i}`), [b.pin(scope, `in${i}`)]);
    }
    b.connect(b.pin(swCin, 'out'), [b.pin(adder, 'cin')]);
    b.connect(b.pin(adder, 'cout'), [b.pin(ledCout, 'in')]);

    const h = await makeHarness({
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject('t3-p5-01', 'Adder + Input8 + Scope'),
        schematic: b.buildSchematic(),
      },
    });
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();

    expect(readPinByte(h.workspace, inA.id, OUT_PINS_8)).toBe(0x3a);
    expect(readPinByte(h.workspace, inB.id, OUT_PINS_8)).toBe(0x45);

    await runWorkerTicksAndPoll(h, 1);
    const sum1 = readPinByte(h.workspace, scope.id, IN_PINS_8);
    expect(sum1).toBe(0x7f);
    expect(formatByteValue(sum1, 'hex', false)).toBe('0x7F');
    expect(h.workspace.getLedVisualState(ledCout).level).toBe(0);

    // Live ByteSet pokes + cin=1 overflow: 0xFF + 0x01 + 1 = 0x101 -> sum=0x01, cout=1
    h.workspace.pokeByteInput(inA.id, 0xff);
    h.workspace.pokeByteInput(inB.id, 0x01);
    h.workspace.toggleSwitch(swCin.id);
    await runWorkerTicksAndPoll(h, 1);

    const sum2 = readPinByte(h.workspace, scope.id, IN_PINS_8);
    expect(sum2).toBe(0x01);
    expect(formatByteValue(sum2, 'hex', false)).toBe('0x01');
    expect(h.workspace.getLedVisualState(ledCout).level).toBe(1);
    expect(readPinByte(h.workspace, adder.id, SUM_PINS_8)).toBe(0x01);
  });

  it('T3-P5-02: io_clock -> seq_counter_8 -> io_color_led cycles RGB332 colors across clock edges', async () => {
    const alloc = new ComponentIdAllocator();
    const b = new CollisionFreeBuilder(alloc);
    const clk = b.place('io_clock', 'CLK', { halfPeriodTicks: 2 });
    const ctr = b.place('seq_counter_8', 'CTR8');
    const cled = b.place('io_color_led', 'RGB');

    b.connect(b.pin(clk, 'out'), [b.pin(ctr, 'clk')]);
    for (let i = 0; i < 8; i++) {
      const targetPin = COLOR_LED_PINS_8[i];
      if (targetPin !== undefined) {
        b.connect(b.pin(ctr, `q${i}`), [b.pin(cled, targetPin)]);
      }
    }

    const h = await makeHarness({
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject('t3-p5-02', 'Clock Counter ColorLED'),
        schematic: b.buildSchematic(),
      },
    });
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();

    expect(readPinByte(h.workspace, cled.id, COLOR_LED_PINS_8)).toBe(0x00);
    expect(rgb332ToRgb(0x00)).toEqual({ r: 0, g: 0, b: 0 });

    const expectedBytes = [0x01, 0x02, 0x03, 0x04] as const;
    const expectedRgb = [
      { r: 0, g: 0, b: 85 },
      { r: 0, g: 0, b: 170 },
      { r: 0, g: 0, b: 255 },
      { r: 0, g: 36, b: 0 },
    ] as const;

    for (let idx = 0; idx < expectedBytes.length; idx++) {
      if (idx > 0) {
        await h.workspace.stepClockEdge(); // falling edge
      }
      await h.workspace.stepClockEdge(); // rising edge
      await runWorkerTicksAndPoll(h, 1);

      const observedByte = readPinByte(h.workspace, cled.id, COLOR_LED_PINS_8);
      expect(observedByte).toBe(expectedBytes[idx]);
      expect(rgb332ToRgb(observedByte)).toEqual(expectedRgb[idx]);
    }
    expect(rgb332ToColor(0x03)).toBe(0x0000ff);
    expect(rgb332ToColor(0xe0)).toBe(0xff0000);
  });

  it('T3-P5-03: io_input_8 + io_switch (en) -> seq_latch_8 -> io_7seg (activeLow false and true)', async () => {
    const alloc = new ComponentIdAllocator();
    const b = new CollisionFreeBuilder(alloc);
    const in8 = b.place('io_input_8', 'SEG_BITS', { value: 0x7f, radix: 'hex' });
    const swEn = b.place('io_switch', 'EN', { defaultState: 1 });
    const latch = b.place('seq_latch_8', 'LATCH8');
    const seg = b.place('io_7seg', 'DISP', { color: 'red', activeLow: false });

    for (let i = 0; i < 8; i++) {
      b.connect(b.pin(in8, `out${i}`), [b.pin(latch, `d${i}`)]);
      const segPin = SEG_PINS_8[i];
      if (segPin !== undefined) {
        b.connect(b.pin(latch, `q${i}`), [b.pin(seg, segPin)]);
      }
    }
    b.connect(b.pin(swEn, 'out'), [b.pin(latch, 'en')]);

    const h = await makeHarness({
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject('t3-p5-03', 'Input8 Latch 7Seg'),
        schematic: b.buildSchematic(),
      },
    });
    await h.workspace.waitForWorkerSync();

    // Tick(1): latch captures 0x7F (a..g=1, dp=0)
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinByte(h.workspace, seg.id, SEG_PINS_8)).toBe(0x7f);
    assertComponentPinSignals(h.workspace, seg.id, {
      a: 1,
      b: 1,
      c: 1,
      d: 1,
      e: 1,
      f: 1,
      g: 1,
      dp: 0,
    });

    // Disable latch (en=0), change input to 0x80 (only dp=1), step -> latch holds 0x7F
    h.workspace.toggleSwitch(swEn.id);
    h.workspace.pokeByteInput(in8.id, 0x80);
    await runWorkerTicksAndPoll(h, 2);
    expect(readPinByte(h.workspace, seg.id, SEG_PINS_8)).toBe(0x7f);

    // Switch io_7seg to activeLow: true + color: 'green' via PreserveState
    h.workspace.updateComponentProps(seg.id, {
      params: { activeLow: true, color: 'green' },
    });
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();

    const updatedSeg = h.workspace.activeProject.schematic.components.find((c) => c.id === seg.id);
    expect(updatedSeg?.params.activeLow).toBe(true);
    expect(updatedSeg?.params.color).toBe('green');
    // Latch preserved 0x7F across visual-only param update
    expect(readPinByte(h.workspace, seg.id, SEG_PINS_8)).toBe(0x7f);

    // Under activeLow: true, pinState === 0 illuminates (so only dp=0 is lit, a..g=1 are unlit)
    const segPins = h.workspace.getComponentPinStates(seg.id);
    const activeLow = updatedSeg?.params.activeLow ?? false;
    const litMask = SEG_PINS_8.reduce((mask, name, idx) => {
      const lvl = segPins[name] ?? 0;
      const isLit = activeLow ? lvl === 0 : lvl === 1;
      return isLit ? mask | (1 << idx) : mask;
    }, 0);
    expect(litMask).toBe(0x80);

    // Enable latch & capture 0x00 -> under activeLow: true, all 8 segments illuminate (0xFF)
    h.workspace.toggleSwitch(swEn.id);
    h.workspace.pokeByteInput(in8.id, 0x00);
    await runWorkerTicksAndPoll(h, 1);
    const segPinsZero = h.workspace.getComponentPinStates(seg.id);
    const litMaskZero = SEG_PINS_8.reduce((mask, name, idx) => {
      const lvl = segPinsZero[name] ?? 0;
      const isLit = activeLow ? lvl === 0 : lvl === 1;
      return isLit ? mask | (1 << idx) : mask;
    }, 0);
    expect(litMaskZero).toBe(0xff);
  });

  it('T3-P5-04: cascaded flip-flop chain (ff_d + ff_t + ff_jk + ff_sr) driven by io_clock', async () => {
    const alloc = new ComponentIdAllocator();
    const b = new CollisionFreeBuilder(alloc);
    const clk = b.place('io_clock', 'CLK', { halfPeriodTicks: 2 });
    const swHigh = b.place('io_switch', 'HIGH', { defaultState: 1 });
    const ffD = b.place('ff_d', 'FF_D');
    const ffT = b.place('ff_t', 'FF_T');
    const ffJk = b.place('ff_jk', 'FF_JK');
    const ffSr = b.place('ff_sr', 'FF_SR');

    b.connect(b.pin(clk, 'out'), [b.pin(ffD, 'clk'), b.pin(ffSr, 'clk')]);
    b.connect(b.pin(ffD, 'q_bar'), [b.pin(ffD, 'd')]);
    b.connect(b.pin(swHigh, 'out'), [b.pin(ffT, 't'), b.pin(ffJk, 'j'), b.pin(ffJk, 'k')]);
    b.connect(b.pin(ffD, 'q'), [b.pin(ffT, 'clk')]);
    b.connect(b.pin(ffT, 'q'), [b.pin(ffJk, 'clk')]);
    b.connect(b.pin(ffJk, 'q'), [b.pin(ffSr, 's')]);
    b.connect(b.pin(ffJk, 'q_bar'), [b.pin(ffSr, 'r')]);

    const h = await makeHarness({
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject('t3-p5-04', 'Cascaded Flip-Flop Chain'),
        schematic: b.buildSchematic(),
      },
    });
    await h.workspace.waitForWorkerSync();

    // Tick(1): all FFs settle to q=0, q_bar=1
    await runWorkerTicksAndPoll(h, 1);
    assertComponentPinSignals(h.workspace, ffD.id, { q: 0, q_bar: 1 });
    assertComponentPinSignals(h.workspace, ffT.id, { q: 0, q_bar: 1 });
    assertComponentPinSignals(h.workspace, ffJk.id, { q: 0, q_bar: 1 });
    assertComponentPinSignals(h.workspace, ffSr.id, { q: 0, q_bar: 1 });

    // Advance to Tick(5): rising clk at Tick(2) -> ffD(Tick 3)=1 -> ffT(Tick 4)=1 -> ffJk(Tick 5)=1
    await runWorkerTicksAndPoll(h, 4);
    expect(h.workspace.telemetry.tick).toBe(5n);
    assertComponentPinSignals(h.workspace, ffD.id, { q: 1, q_bar: 0 });
    assertComponentPinSignals(h.workspace, ffT.id, { q: 1, q_bar: 0 });
    assertComponentPinSignals(h.workspace, ffJk.id, { q: 1, q_bar: 0 });
    assertComponentPinSignals(h.workspace, ffSr.id, { q: 0, q_bar: 1 });

    // Tick(7): rising clk at Tick(6) toggles ffD -> 0 and sets ffSr (S=1, R=0) -> 1
    await runWorkerTicksAndPoll(h, 2);
    expect(h.workspace.telemetry.tick).toBe(7n);
    assertComponentPinSignals(h.workspace, ffD.id, { q: 0, q_bar: 1 });
    assertComponentPinSignals(h.workspace, ffSr.id, { q: 1, q_bar: 0 });

    // Tick(12): rising clk at Tick(10) -> ffD(11)=1 -> ffT(12)=0
    await runWorkerTicksAndPoll(h, 5);
    expect(h.workspace.telemetry.tick).toBe(12n);
    assertComponentPinSignals(h.workspace, ffD.id, { q: 1, q_bar: 0 });
    assertComponentPinSignals(h.workspace, ffT.id, { q: 0, q_bar: 1 });
    assertComponentPinSignals(h.workspace, ffJk.id, { q: 1, q_bar: 0 });

    // Tick(23): clk rises at 18 -> ffD(19)=1 -> ffT(20)=1 -> ffJk(21)=0 -> clk rises at 22 -> ffSr(23)=0
    await runWorkerTicksAndPoll(h, 11);
    expect(h.workspace.telemetry.tick).toBe(23n);
    assertComponentPinSignals(h.workspace, ffJk.id, { q: 0, q_bar: 1 });
    assertComponentPinSignals(h.workspace, ffSr.id, { q: 0, q_bar: 1 });
  });

  it('T3-P5-05: WasmSimBackend vs MockSimBackend differential parity across COMP-011..021, ByteSet, StepClockEdge, and PreserveState', async () => {
    const maybeWasm = createDefaultSimBackend();
    expect(maybeWasm instanceof Promise).toBe(false);
    if (maybeWasm instanceof Promise) return;
    expect(maybeWasm).toBeInstanceOf(WasmSimBackend);

    const wasmBackend: SimBackend = maybeWasm;
    const mockBackend: SimBackend = new MockSimBackend();

    const assertBackendsEqual = (label: string): void => {
      expect(wasmBackend.getCurrentTick(), `${label}: tick`).toBe(mockBackend.getCurrentTick());
      const nodeCount = wasmBackend.getNodeCount();
      expect(nodeCount, `${label}: nodeCount`).toBe(mockBackend.getNodeCount());
      expect(wasmBackend.getNetlistGeneration(), `${label}: gen`).toBe(
        mockBackend.getNetlistGeneration(),
      );
      const wasmNodes = new Uint8Array(nodeCount);
      const mockNodes = new Uint8Array(nodeCount);
      wasmBackend.copyNodeStatesTo(wasmNodes);
      mockBackend.copyNodeStatesTo(mockNodes);
      expect([...wasmNodes], `${label}: node_states`).toEqual([...mockNodes]);
    };

    const assertCmdEqual = (
      label: string,
      wRes: BackendCommandResult,
      mRes: BackendCommandResult,
    ): void => {
      expect(wRes.ok, `${label}: ok`).toBe(mRes.ok);
      if (!wRes.ok && !mRes.ok) {
        expect(wRes.code, `${label}: code`).toBe(mRes.code);
        expect(wRes.diagnostic?.kind, `${label}: diag.kind`).toBe(mRes.diagnostic?.kind);
      }
    };

    const pin = (nodeIdx: number) => ({ bitWidth: 1 as const, nodes: [asNodeId(nodeIdx)] });
    const pins = (startIdx: number, count: number) =>
      Array.from({ length: count }, (_, i) => pin(startIdx + i));

    const makeTemplateJson = (templateIdx: number, gen: number): string => {
      // Nodes:
      // 0: clk, 1: swEn, 2: swRst, 3: btn, 4..11: in8A, 12..19: in8B
      // 20..21: ff_d (q, q_bar), 22..23: ff_sr, 24..25: ff_jk, 26..27: ff_t
      // 28..35: seq_latch_8, 36..43: seq_counter_8, 44..52: arith_adder_8 (sum0..7, cout)
      // 53: gate_xor
      const inAVal = templateIdx === 0 ? 0x2a : templateIdx === 1 ? 0xa5 : 0x55;
      const inBVal = templateIdx === 0 ? 0x13 : 0x77;
      const halfPeriod = templateIdx === 0 ? 4 : templateIdx === 1 ? 3 : 5;
      const swEnDef: LogicLevel = templateIdx === 1 ? 0 : 1;

      const components: NetlistComponent[] = [
        {
          id: asComponentId(1),
          typeId: 'io_clock',
          inputs: [],
          outputs: [pin(0)],
          params: { halfPeriodTicks: halfPeriod },
        },
        {
          id: asComponentId(2),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(1)],
          params: { defaultState: swEnDef },
        },
        {
          id: asComponentId(3),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(2)],
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(4),
          typeId: 'io_button',
          inputs: [],
          outputs: [pin(3)],
          params: {},
        },
        {
          id: asComponentId(5),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(4, 8),
          params: { value: inAVal },
        },
        {
          id: asComponentId(6),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(12, 8),
          params: { value: inBVal },
        },
        // Swap id=7 between ff_d and ff_t on templateIdx === 2 to test ComponentKind mismatch
        templateIdx === 2
          ? {
              id: asComponentId(7),
              typeId: 'ff_t',
              inputs: [pin(4), pin(0)],
              outputs: [pin(20), pin(21)],
              params: {},
            }
          : {
              id: asComponentId(7),
              typeId: 'ff_d',
              inputs: [pin(4), pin(0)],
              outputs: [pin(20), pin(21)],
              params: {},
            },
        {
          id: asComponentId(8),
          typeId: 'ff_sr',
          inputs: [pin(4), pin(0), pin(5)],
          outputs: [pin(22), pin(23)],
          params: {},
        },
        {
          id: asComponentId(9),
          typeId: 'ff_jk',
          inputs: [pin(6), pin(0), pin(7)],
          outputs: [pin(24), pin(25)],
          params: {},
        },
        {
          id: asComponentId(10),
          typeId: 'ff_t',
          inputs: [pin(3), pin(0)],
          outputs: [pin(26), pin(27)],
          params: {},
        },
        {
          id: asComponentId(11),
          typeId: 'seq_latch_8',
          inputs: [...pins(4, 8), pin(1)],
          outputs: pins(28, 8),
          params: {},
        },
        {
          id: asComponentId(12),
          typeId: 'seq_counter_8',
          inputs: [pin(0), pin(2)],
          outputs: pins(36, 8),
          params: {},
        },
        {
          id: asComponentId(13),
          typeId: 'arith_adder_8',
          inputs: [...pins(28, 8), ...pins(12, 8), pin(20)],
          outputs: [...pins(44, 8), pin(52)],
          params: {},
        },
        {
          id: asComponentId(14),
          typeId: 'gate_xor',
          inputs: [pin(22), pin(24)],
          outputs: [pin(53)],
          params: {},
        },
        {
          id: asComponentId(15),
          typeId: 'io_7seg',
          inputs: pins(44, 8),
          outputs: [],
          params: {},
        },
        {
          id: asComponentId(16),
          typeId: 'io_color_led',
          inputs: pins(36, 8),
          outputs: [],
          params: {},
        },
        {
          id: asComponentId(17),
          typeId: 'io_scope_8',
          inputs: pins(44, 8),
          outputs: [],
          params: {},
        },
      ];

      return JSON.stringify(makeRawNetlist(components, 54, gen));
    };

    try {
      let seed = 0x5a5a_c3c3;
      const nextRand = (): number => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed;
      };

      let nextGen = 1;
      let heldButton = false;
      const heldButtons = (): readonly ComponentId[] => (heldButton ? [asComponentId(4)] : []);

      const initJson = makeTemplateJson(0, nextGen++);
      assertCmdEqual(
        'init',
        wasmBackend.loadNetlist(initJson, 'coldReset', heldButtons(), 64),
        mockBackend.loadNetlist(initJson, 'coldReset', heldButtons(), 64),
      );
      assertBackendsEqual('init');

      for (let step = 0; step < 60; step++) {
        const op = nextRand() % 9;
        if (op === 0) {
          const tmpl = nextRand() % 3;
          const mode = (nextRand() & 1) === 0 ? 'preserveState' : 'coldReset';
          const json = makeTemplateJson(tmpl, nextGen++);
          assertCmdEqual(
            `step ${step} load(${mode}, t=${tmpl})`,
            wasmBackend.loadNetlist(json, mode, heldButtons(), 64),
            mockBackend.loadNetlist(json, mode, heldButtons(), 64),
          );
        } else if (op === 1 || op === 2) {
          const byteVal = nextRand() & 0xff;
          const targetId = asComponentId((nextRand() & 1) === 0 ? 5 : 6);
          expect(
            wasmBackend.applyInputPoke(targetId, INPUT_KIND_BYTE_SET, byteVal),
            `step ${step} ByteSet(${targetId}, ${byteVal})`,
          ).toBe(mockBackend.applyInputPoke(targetId, INPUT_KIND_BYTE_SET, byteVal));
        } else if (op === 3) {
          const isBtn = (nextRand() & 1) === 0;
          const lvl: LogicLevel = (nextRand() & 1) === 0 ? 0 : 1;
          if (isBtn) {
            heldButton = lvl === 1;
            expect(wasmBackend.applyInputPoke(asComponentId(4), INPUT_KIND_BUTTON_SET, lvl)).toBe(
              mockBackend.applyInputPoke(asComponentId(4), INPUT_KIND_BUTTON_SET, lvl),
            );
          } else {
            const swId = asComponentId((nextRand() & 1) === 0 ? 2 : 3);
            expect(wasmBackend.applyInputPoke(swId, INPUT_KIND_SWITCH_SET, lvl)).toBe(
              mockBackend.applyInputPoke(swId, INPUT_KIND_SWITCH_SET, lvl),
            );
          }
        } else if (op === 4) {
          expect(wasmBackend.stepSingleTick(), `step ${step} stepSingleTick`).toBe(
            mockBackend.stepSingleTick(),
          );
        } else if (op === 5) {
          const ticks = BigInt((nextRand() % 11) + 1);
          expect(wasmBackend.advanceTicks(ticks), `step ${step} advanceTicks`).toBe(
            mockBackend.advanceTicks(ticks),
          );
        } else if (op === 6) {
          const budget = BigInt((nextRand() % 20) + 1);
          expect(wasmBackend.stepClockEdge(budget), `step ${step} stepClockEdge`).toEqual(
            mockBackend.stepClockEdge(budget),
          );
        } else if (op === 7) {
          assertCmdEqual(
            `step ${step} reset`,
            wasmBackend.reset(heldButtons()),
            mockBackend.reset(heldButtons()),
          );
        } else {
          // InvalidParam probe on io_input_8 must fail identically and preserve prior state
          const badValue = (nextRand() & 1) === 0 ? 256 : -1;
          const badJson = JSON.stringify(
            makeRawNetlist(
              [
                {
                  id: asComponentId(5),
                  typeId: 'io_input_8',
                  inputs: [],
                  outputs: pins(0, 8),
                  params: { value: badValue },
                },
              ],
              8,
              nextGen,
            ),
          );
          assertCmdEqual(
            `step ${step} invalidParam`,
            wasmBackend.loadNetlist(badJson, 'preserveState', heldButtons(), 64),
            mockBackend.loadNetlist(badJson, 'preserveState', heldButtons(), 64),
          );
        }

        assertBackendsEqual(`step ${step}`);
      }
    } finally {
      wasmBackend.dispose?.();
    }
  });

  it('T3-P5-06: Custom IC wrapping ff_d + arith_adder_8 + seq_latch_8 instantiates twice independently', async () => {
    const alloc = new ComponentIdAllocator();
    const stageDef = buildCompositeSubcircuit(alloc);
    const customIcs = createCustomIcRegistry([stageDef]);

    const b = new CollisionFreeBuilder(alloc, customIcs, 't3_ic_root');
    const clk = b.place('io_clock', 'CLK', { halfPeriodTicks: 3 });
    const swEn1 = b.place('io_switch', 'EN1', { defaultState: 1 });
    const swEn2 = b.place('io_switch', 'EN2', { defaultState: 1 });
    const swX0A = b.place('io_switch', 'X0A', { defaultState: 1 });
    const swX1A = b.place('io_switch', 'X1A', { defaultState: 0 });
    const swX0B = b.place('io_switch', 'X0B', { defaultState: 0 });
    const swX1B = b.place('io_switch', 'X1B', { defaultState: 1 });

    const ic1 = b.place('custom_p5_stage', 'U1');
    const ic2 = b.place('custom_p5_stage', 'U2');

    const led1Y0 = b.place('io_led', 'U1_Y0');
    const led1Y1 = b.place('io_led', 'U1_Y1');
    const led1Y2 = b.place('io_led', 'U1_Y2');
    const led1Ff = b.place('io_led', 'U1_FF');

    const led2Y0 = b.place('io_led', 'U2_Y0');
    const led2Y1 = b.place('io_led', 'U2_Y1');
    const led2Y2 = b.place('io_led', 'U2_Y2');
    const led2Ff = b.place('io_led', 'U2_FF');

    b.connect(b.pin(clk, 'out'), [b.pin(ic1, 'clk'), b.pin(ic2, 'clk')]);
    b.connect(b.pin(swEn1, 'out'), [b.pin(ic1, 'en')]);
    b.connect(b.pin(swEn2, 'out'), [b.pin(ic2, 'en')]);
    b.connect(b.pin(swX0A, 'out'), [b.pin(ic1, 'x0')]);
    b.connect(b.pin(swX1A, 'out'), [b.pin(ic1, 'x1')]);
    b.connect(b.pin(swX0B, 'out'), [b.pin(ic2, 'x0')]);
    b.connect(b.pin(swX1B, 'out'), [b.pin(ic2, 'x1')]);

    b.connect(b.pin(ic1, 'y0'), [b.pin(led1Y0, 'in')]);
    b.connect(b.pin(ic1, 'y1'), [b.pin(led1Y1, 'in')]);
    b.connect(b.pin(ic1, 'y2'), [b.pin(led1Y2, 'in')]);
    b.connect(b.pin(ic1, 'ffq'), [b.pin(led1Ff, 'in')]);

    b.connect(b.pin(ic2, 'y0'), [b.pin(led2Y0, 'in')]);
    b.connect(b.pin(ic2, 'y1'), [b.pin(led2Y1, 'in')]);
    b.connect(b.pin(ic2, 'y2'), [b.pin(led2Y2, 'in')]);
    b.connect(b.pin(ic2, 'ffq'), [b.pin(led2Ff, 'in')]);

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

    for (const comp of compiled.netlist.components) {
      expect(comp.typeId.startsWith('custom_')).toBe(false);
      expect(comp.typeId.startsWith('port_')).toBe(false);
    }
    expect(compiled.netlist.components.filter((c) => c.typeId === 'ff_d')).toHaveLength(2);
    expect(compiled.netlist.components.filter((c) => c.typeId === 'arith_adder_8')).toHaveLength(2);
    expect(compiled.netlist.components.filter((c) => c.typeId === 'seq_latch_8')).toHaveLength(2);

    const h = await makeHarness({
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject('t3-p5-06', 'Custom IC P5 Components'),
        schematic,
        customIcs: [stageDef],
      },
    });
    await h.workspace.waitForWorkerSync();

    // Before rising clk:
    // U1: x0=1, x1=0, ffq=0 -> a=1, b=0, cin=0 -> sum=1 -> after 2 ticks y=[1,0,0]
    // U2: x0=0, x1=1, ffq=0 -> a=2, b=1, cin=0 -> sum=3 -> after 2 ticks y=[1,1,0]
    await runWorkerTicksAndPoll(h, 2);
    expect(h.workspace.getLedVisualState(led1Ff).level).toBe(0);
    expect(h.workspace.getLedVisualState(led1Y0).level).toBe(1);
    expect(h.workspace.getLedVisualState(led1Y1).level).toBe(0);
    expect(h.workspace.getLedVisualState(led2Ff).level).toBe(0);
    expect(h.workspace.getLedVisualState(led2Y0).level).toBe(1);
    expect(h.workspace.getLedVisualState(led2Y1).level).toBe(1);

    // Rising clk at Tick(3): U1 ff_d captures x0=1, U2 ff_d captures x0=0; +3 ticks settle
    await runWorkerTicksAndPoll(h, 4);
    expect(h.workspace.getLedVisualState(led1Ff).level).toBe(1);
    expect(h.workspace.getLedVisualState(led2Ff).level).toBe(0);
    // U1 now has a=1, b=0, cin=1 -> sum=2 (y0=0, y1=1, y2=0)
    expect(h.workspace.getLedVisualState(led1Y0).level).toBe(0);
    expect(h.workspace.getLedVisualState(led1Y1).level).toBe(1);
    expect(h.workspace.getLedVisualState(led1Y2).level).toBe(0);
    // U2 still has sum=3 (y0=1, y1=1, y2=0)
    expect(h.workspace.getLedVisualState(led2Y0).level).toBe(1);
    expect(h.workspace.getLedVisualState(led2Y1).level).toBe(1);

    // Freeze U1 latch (EN1=0), toggle X0A=0, step rising clk -> U1 latch holds y1=1 even as U1 ff_d goes 0
    h.workspace.toggleSwitch(swEn1.id);
    h.workspace.toggleSwitch(swX0A.id);
    await h.workspace.stepClockEdge(); // falling edge at 6
    await h.workspace.stepClockEdge(); // rising edge at 9
    await runWorkerTicksAndPoll(h, 4);
    expect(h.workspace.getLedVisualState(led1Ff).level).toBe(0);
    expect(h.workspace.getLedVisualState(led1Y1).level).toBe(1);
  });

  it('T3-P5-07: paused io_input_8 canvas ▲/▼ hit-test pokes + seq_latch_8 + StepTick + Reset lifecycle', async () => {
    const alloc = new ComponentIdAllocator();
    const b = new CollisionFreeBuilder(alloc);
    const in8 = b.place('io_input_8', 'IN8', { value: 10, radix: 'dec' });
    const swEn = b.place('io_switch', 'EN', { defaultState: 1 });
    const latch = b.place('seq_latch_8', 'LATCH');
    const scope = b.place('io_scope_8', 'OUT', { radix: 'dec', signed: false });

    for (let i = 0; i < 8; i++) {
      b.connect(b.pin(in8, `out${i}`), [b.pin(latch, `d${i}`)]);
      b.connect(b.pin(latch, `q${i}`), [b.pin(scope, `in${i}`)]);
    }
    b.connect(b.pin(swEn, 'out'), [b.pin(latch, 'en')]);

    const h = await makeHarness({
      manualStepping: true,
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject('t3-p5-07', 'Paused BytePoke Lifecycle'),
        schematic: b.buildSchematic(),
      },
    });
    await h.workspace.waitForWorkerSync();

    // Verify inner actuator hit-zones on io_input_8 distinguish ▲/▼ from center well
    const bounds = getComponentWorldBounds(in8);
    const probeX = (bounds.minX + bounds.maxX) / 2;
    const midY = (bounds.minY + bounds.maxY) / 2;
    const topActuatorYs: number[] = [];
    const bottomActuatorYs: number[] = [];
    let centerWellY: number | null = null;
    for (let y = bounds.minY + 8; y <= bounds.maxY - 8; y += 4) {
      const hit = hitTestCanvasPoint(probeX, y, h.workspace.activeProject.schematic, 1.0);
      if (hit?.kind === 'inner-actuator' && hit.component.id === in8.id) {
        if (y < midY) {
          topActuatorYs.push(y);
        } else {
          bottomActuatorYs.push(y);
        }
      } else if (
        hit?.kind === 'component' &&
        hit.component.id === in8.id &&
        Math.abs(y - midY) < 20
      ) {
        centerWellY = y;
      }
    }
    expect(topActuatorYs.length).toBeGreaterThan(0);
    expect(bottomActuatorYs.length).toBeGreaterThan(0);
    expect(centerWellY).not.toBeNull();
    const incY = topActuatorYs[Math.floor(topActuatorYs.length / 2)];
    const decY = bottomActuatorYs[Math.floor(bottomActuatorYs.length / 2)];
    expect(incY !== undefined && decY !== undefined && centerWellY !== null).toBe(true);
    if (incY === undefined || decY === undefined || centerWellY === null) return;

    const ctrl = createCanvasInteractionController({
      schematic: h.workspace.activeProject.schematic,
      toolMode: 'select',
      armedComponentTypeId: null,
      ghostRotation: 0,
      selectedComponentIds: [],
      selectedWireIds: [],
      snapToGrid: true,
      readOnly: false,
      camera: { panX: 0, panY: 0, zoom: 1.0 },
      viewport: { width: 1200, height: 800 },
    });
    const incEffects = ctrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: probeX,
      screenY: incY,
    });
    ctrl.handlePointerMove({ pointerId: 1, button: 0, screenX: probeX + 40, screenY: incY });
    expect(ctrl.getSnapshot().dragPreview).toBeNull();
    expect(incEffects.length).toBeGreaterThan(0);
    ctrl.handlePointerUp({ pointerId: 1, button: 0, screenX: probeX + 40, screenY: incY });

    const decEffects = ctrl.handlePointerDown({
      pointerId: 2,
      button: 0,
      screenX: probeX,
      screenY: decY,
    });
    expect(decEffects.length).toBeGreaterThan(0);
    ctrl.handlePointerUp({ pointerId: 2, button: 0, screenX: probeX, screenY: decY });

    // Center well selects & drags without firing actuator
    ctrl.handlePointerDown({
      pointerId: 3,
      button: 0,
      screenX: probeX,
      screenY: centerWellY,
    });
    ctrl.handlePointerMove({
      pointerId: 3,
      button: 0,
      screenX: probeX + 48,
      screenY: centerWellY + 24,
    });
    expect(ctrl.getSnapshot().mode).toBe('dragging-components');
    ctrl.handlePointerUp({
      pointerId: 3,
      button: 0,
      screenX: probeX + 48,
      screenY: centerWellY + 24,
    });

    // Paused ▲ poke: 0-delay update at Tick(0), no undo entry, params.value stays 10
    h.workspace.stepByteInput(in8.id, 1);
    await h.workspace.setRunState(false);
    h.workspace.pollTelemetryNow();
    expect(h.workspace.telemetry.tick).toBe(0n);
    expect(h.workspace.canUndo).toBe(false);
    expect(readPinByte(h.workspace, in8.id, OUT_PINS_8)).toBe(11);
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(0);
    expect(
      h.workspace.activeProject.schematic.components.find((c) => c.id === in8.id)?.params.value,
    ).toBe(10);

    // StepTick propagates 11 through latch -> scope
    await h.workspace.stepTick();
    h.workspace.pollTelemetryNow();
    expect(h.workspace.telemetry.tick).toBe(1n);
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(11);

    // Hold latch (en=0) and poke ▼ twice (11 -> 10 -> 9); latch stays at 11
    h.workspace.toggleSwitch(swEn.id);
    h.workspace.stepByteInput(in8.id, -1);
    h.workspace.stepByteInput(in8.id, -1);
    await h.workspace.stepTick();
    h.workspace.pollTelemetryNow();
    expect(readPinByte(h.workspace, in8.id, OUT_PINS_8)).toBe(9);
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(11);

    // Reset restores io_input_8 to params.value=10 and clears latch to 0
    await h.workspace.reset();
    h.workspace.pollTelemetryNow();
    expect(h.workspace.telemetry.tick).toBe(0n);
    expect(readPinByte(h.workspace, in8.id, OUT_PINS_8)).toBe(10);
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(0);
  });

  it('T3-P5-08: modulo-10 BCD counter (seq_counter_8 + gate_and q3 & q1 -> rst) wraps 0..9 -> 0', async () => {
    const alloc = new ComponentIdAllocator();
    const b = new CollisionFreeBuilder(alloc);
    const clk = b.place('io_clock', 'CLK', { halfPeriodTicks: 5 });
    const ctr = b.place('seq_counter_8', 'BCD_CTR');
    const andRst = b.place('gate_and', 'RST_10');
    const scope = b.place('io_scope_8', 'BCD_OUT', { radix: 'dec', signed: false });

    b.connect(b.pin(clk, 'out'), [b.pin(ctr, 'clk')]);
    b.connect(b.pin(andRst, 'out'), [b.pin(ctr, 'rst')]);
    for (let i = 0; i < 8; i++) {
      const targets = [b.pin(scope, `in${i}`)];
      if (i === 1) targets.push(b.pin(andRst, 'a'));
      if (i === 3) targets.push(b.pin(andRst, 'b'));
      b.connect(b.pin(ctr, `q${i}`), targets);
    }

    const h = await makeHarness({
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject('t3-p5-08', 'BCD Counter'),
        schematic: b.buildSchematic(),
      },
    });
    await h.workspace.waitForWorkerSync();

    const observed: number[] = [];
    for (let cycle = 0; cycle < 12; cycle++) {
      if (cycle > 0) {
        await h.workspace.stepClockEdge(); // falling edge
      }
      await h.workspace.stepClockEdge(); // rising edge
      // 4 ticks: 1t counter increment + 1t AND decode + 1t async rst + 1t settle
      await runWorkerTicksAndPoll(h, 4);
      observed.push(readPinByte(h.workspace, scope.id, IN_PINS_8));
    }

    expect(observed).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 1, 2]);
  });

  it('T3-P5-09: arith_adder_8 driving io_7seg (sum0..sum6 -> a..g, cout -> dp) with activeLow: true and color: green', async () => {
    const alloc = new ComponentIdAllocator();
    const b = new CollisionFreeBuilder(alloc);
    const inA = b.place('io_input_8', 'A', { value: 0x3f, radix: 'hex' });
    const inB = b.place('io_input_8', 'B', { value: 0x00, radix: 'hex' });
    const adder = b.place('arith_adder_8', 'ADD');
    const seg = b.place('io_7seg', 'SEG', { color: 'green', activeLow: true });

    for (let i = 0; i < 8; i++) {
      b.connect(b.pin(inA, `out${i}`), [b.pin(adder, `a${i}`)]);
      b.connect(b.pin(inB, `out${i}`), [b.pin(adder, `b${i}`)]);
    }
    const segAlpha = ['a', 'b', 'c', 'd', 'e', 'f', 'g'] as const;
    for (let i = 0; i < 7; i++) {
      const pName = segAlpha[i];
      if (pName !== undefined) {
        b.connect(b.pin(adder, `sum${i}`), [b.pin(seg, pName)]);
      }
    }
    b.connect(b.pin(adder, 'cout'), [b.pin(seg, 'dp')]);

    const h = await makeHarness({
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject('t3-p5-09', 'Adder + 7Seg ActiveLow'),
        schematic: b.buildSchematic(),
      },
    });
    await h.workspace.waitForWorkerSync();

    await runWorkerTicksAndPoll(h, 1);
    // 0x3F + 0x00 = 0x3F (a..f=1, g=0), cout=0 (dp=0) -> under activeLow: true, g & dp are lit
    assertComponentPinSignals(h.workspace, seg.id, {
      a: 1,
      b: 1,
      c: 1,
      d: 1,
      e: 1,
      f: 1,
      g: 0,
      dp: 0,
    });

    // 0xFF + 0x01 -> sum=0x00 (a..g=0), cout=1 (dp=1) -> under activeLow: true, a..g lit, dp unlit
    h.workspace.pokeByteInput(inA.id, 0xff);
    h.workspace.pokeByteInput(inB.id, 0x01);
    await runWorkerTicksAndPoll(h, 1);
    assertComponentPinSignals(h.workspace, seg.id, {
      a: 0,
      b: 0,
      c: 0,
      d: 0,
      e: 0,
      f: 0,
      g: 0,
      dp: 1,
    });
  });

  it('T3-P5-10: PreserveState + UpdateComponentPropsCommand undo/redo on io_input_8 feeding seq_counter_8', async () => {
    const alloc = new ComponentIdAllocator();
    const b = new CollisionFreeBuilder(alloc);
    const in8 = b.place('io_input_8', 'CLK_SRC', { value: 0, radix: 'dec' });
    const ctr = b.place('seq_counter_8', 'CTR');
    const scope = b.place('io_scope_8', 'OBS', { radix: 'dec', signed: false });

    b.connect(b.pin(in8, 'out0'), [b.pin(ctr, 'clk')]);
    for (let i = 0; i < 8; i++) {
      b.connect(b.pin(ctr, `q${i}`), [b.pin(scope, `in${i}`)]);
    }

    const h = await makeHarness({
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject('t3-p5-10', 'PreserveState + Undo/Redo'),
        schematic: b.buildSchematic(),
      },
    });
    await h.workspace.waitForWorkerSync();

    // Poke 0 -> 1 (rising out0), step -> ctr=1
    h.workspace.stepByteInput(in8.id, 1);
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(1);

    // Poke 1 -> 2 (falling out0), step, then 2 -> 3 (rising out0), step -> ctr=2
    h.workspace.stepByteInput(in8.id, 1);
    await runWorkerTicksAndPoll(h, 1);
    h.workspace.stepByteInput(in8.id, 1);
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(2);

    // Unrelated PreserveState edit preserves poked current_value=3 and ctr=2
    const extraLed = h.workspace.placeComponent('io_led', { x: asGridX(150), y: asGridY(0) });
    expect(extraLed).not.toBeNull();
    if (!extraLed) return;
    wirePinToPin(h, ctr, 'q1', extraLed, 'in');
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();
    expect(readPinByte(h.workspace, in8.id, OUT_PINS_8)).toBe(3);
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(2);
    expect(h.workspace.getLedVisualState(extraLed).level).toBe(1);

    // UpdateComponentPropsCommand changes default value 0 -> 4: updates both default & current_value to 4, preserves ctr=2
    h.workspace.updateComponentProps(in8.id, { params: { value: 4, radix: 'hex' } });
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();
    expect(readPinByte(h.workspace, in8.id, OUT_PINS_8)).toBe(4);
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(2);

    // Undo restores params.value=0 & radix='dec', updates current_value=0, preserves ctr=2
    expect(h.workspace.undo()).toBe(true);
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();
    const afterUndo = h.workspace.activeProject.schematic.components.find((c) => c.id === in8.id);
    expect(afterUndo?.params.value).toBe(0);
    expect(afterUndo?.params.radix).toBe('dec');
    expect(readPinByte(h.workspace, in8.id, OUT_PINS_8)).toBe(0);
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(2);

    // Redo restores params.value=4 & radix='hex', preserves ctr=2;
    // step 1 tick with out0=0 so ctr registers falling edge (1 -> 0), then ▲ (4->5) increments ctr to 3
    expect(h.workspace.redo()).toBe(true);
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();
    expect(readPinByte(h.workspace, in8.id, OUT_PINS_8)).toBe(4);
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(2);

    await runWorkerTicksAndPoll(h, 1);
    h.workspace.stepByteInput(in8.id, 1);
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(3);
  });

  it('T3-P5-11: codec JSON export/import bundle preserves all 11 new components, params, rotations, and simulation parity', async () => {
    const alloc = new ComponentIdAllocator();
    const b = new CollisionFreeBuilder(alloc);

    const in8 = b.place('io_input_8', 'IN_HEX', { value: 0x2a, radix: 'hex' });
    const swClk = b.place('io_switch', 'CLK_SW', { defaultState: 0 });
    const swEn = b.place('io_switch', 'EN_SW', { defaultState: 1 });
    const ffD = b.place('ff_d', 'U_FFD');
    const ffSr = b.place('ff_sr', 'U_FFSR');
    const ffJk = b.place('ff_jk', 'U_FFJK');
    const ffT = b.place('ff_t', 'U_FFT');
    const latch = b.place('seq_latch_8', 'U_LATCH8');
    const ctr = b.place('seq_counter_8', 'U_CTR8');
    const adder = b.place('arith_adder_8', 'U_ADD8');
    const seg = b.place('io_7seg', 'U_7SEG', { color: 'yellow', activeLow: true });
    const cled = b.place('io_color_led', 'U_CLED');
    const scope = b.place('io_scope_8', 'U_SCOPE', { radix: 'dec', signed: true });

    // Assign varied rotations cleanly before wiring? Wait: CollisionFreeBuilder wired at 0°,
    // so place rotated instances on unconnected pins or rotate indicators with no wires?
    // Better: wire all at 0° first, and also include rotated standalone/post-wired checks via a dedicated rotated pair!
    b.connect(b.pin(swClk, 'out'), [
      b.pin(ffD, 'clk'),
      b.pin(ffSr, 'clk'),
      b.pin(ffJk, 'clk'),
      b.pin(ffT, 'clk'),
      b.pin(ctr, 'clk'),
    ]);
    for (let i = 0; i < 8; i++) {
      const outTargets = [b.pin(latch, `d${i}`)];
      if (i === 0) {
        outTargets.push(b.pin(ffD, 'd'), b.pin(ffSr, 's'), b.pin(ffJk, 'j'));
      } else if (i === 1) {
        outTargets.push(b.pin(ffSr, 'r'), b.pin(ffJk, 'k'), b.pin(ffT, 't'));
      }
      b.connect(b.pin(in8, `out${i}`), outTargets);
      b.connect(b.pin(latch, `q${i}`), [b.pin(adder, `a${i}`)]);
      b.connect(b.pin(ctr, `q${i}`), [b.pin(adder, `b${i}`)]);
      b.connect(b.pin(adder, `sum${i}`), [b.pin(scope, `in${i}`)]);
    }
    b.connect(b.pin(swEn, 'out'), [b.pin(latch, 'en')]);
    b.connect(b.pin(ffD, 'q'), [b.pin(seg, 'a')]);
    b.connect(b.pin(ffSr, 'q'), [b.pin(seg, 'b')]);
    b.connect(b.pin(ffJk, 'q'), [b.pin(seg, 'c')]);
    b.connect(b.pin(ffT, 'q'), [b.pin(seg, 'd')]);
    b.connect(b.pin(adder, 'cout'), [b.pin(cled, 'r2')]);

    // Add rotated components at 90°, 180°, 270° to verify rotation persistence through codec
    const baseSchematic = b.buildSchematic();
    const rotFfD: PlacedComponent = {
      id: alloc.allocate(),
      typeId: 'ff_d',
      ...{ x: asGridX(500), y: asGridY(0) },
      rotation: 90,
      label: 'ROT90',
      params: {},
    };
    const rotSeg: PlacedComponent = {
      id: alloc.allocate(),
      typeId: 'io_7seg',
      ...{ x: asGridX(510), y: asGridY(0) },
      rotation: 180,
      label: 'ROT180',
      params: { color: 'blue', activeLow: false },
    };
    const rotScope: PlacedComponent = {
      id: alloc.allocate(),
      typeId: 'io_scope_8',
      ...{ x: asGridX(520), y: asGridY(0) },
      rotation: 270,
      label: 'ROT270',
      params: { radix: 'bin', signed: false },
    };

    const origProject = {
      ...createEmptyProject('t3-p5-11', 'All 11 P5 Components'),
      schematic: {
        components: [...baseSchematic.components, rotFfD, rotSeg, rotScope],
        wires: baseSchematic.wires,
      },
    };

    const hOrig = await makeHarness({ autoStartPolling: false, initialProject: origProject });
    await hOrig.workspace.waitForWorkerSync();

    // Verify visual-only params stripped from FlattenedNetlist
    const netlist = hOrig.workspace.lastValidNetlist;
    expect(netlist).not.toBeNull();
    const nlIn8 = netlist?.components.find((c) => c.id === in8.id);
    const nlSeg = netlist?.components.find((c) => c.id === seg.id);
    const nlScope = netlist?.components.find((c) => c.id === scope.id);
    expect(nlIn8?.params).toEqual({ value: 0x2a });
    expect(nlSeg?.params).toEqual({});
    expect(nlScope?.params).toEqual({});

    const svc = createProjectStorageService({
      localStorage: new MemoryStorage(),
      idbFactory: new MemoryIDBFactory(),
    });
    const bundleJson = svc.exportBundle(hOrig.workspace.activeProject, () => undefined);
    const imported = svc.importBundle(bundleJson);
    svc.close();

    const hImported = await makeHarness({ autoStartPolling: false, initialProject: imported });
    await hImported.workspace.waitForWorkerSync();

    expect(hImported.workspace.activeProject.schematic.components).toHaveLength(
      origProject.schematic.components.length,
    );
    expect(
      hImported.workspace.activeProject.schematic.components.find((c) => c.id === in8.id)?.params,
    ).toEqual({ value: 0x2a, radix: 'hex' });
    expect(
      hImported.workspace.activeProject.schematic.components.find((c) => c.id === seg.id)?.params,
    ).toEqual({ color: 'yellow', activeLow: true });
    expect(
      hImported.workspace.activeProject.schematic.components.find((c) => c.id === scope.id)?.params,
    ).toEqual({ radix: 'dec', signed: true });
    expect(
      hImported.workspace.activeProject.schematic.components.find((c) => c.id === rotFfD.id)
        ?.rotation,
    ).toBe(90);
    expect(
      hImported.workspace.activeProject.schematic.components.find((c) => c.id === rotSeg.id)
        ?.rotation,
    ).toBe(180);
    expect(
      hImported.workspace.activeProject.schematic.components.find((c) => c.id === rotScope.id)
        ?.rotation,
    ).toBe(270);

    // Run identical stimulus in both workspaces and compare outputs
    for (const h of [hOrig, hImported]) {
      h.workspace.toggleSwitch(swClk.id); // rising edge
      await runWorkerTicksAndPoll(h, 4);
    }

    expect(readPinByte(hImported.workspace, scope.id, IN_PINS_8)).toBe(
      readPinByte(hOrig.workspace, scope.id, IN_PINS_8),
    );
    expect(readPinByte(hImported.workspace, scope.id, IN_PINS_8)).toBe(0x2a + 1);
    expect(hImported.workspace.getComponentPinStates(seg.id)).toEqual(
      hOrig.workspace.getComponentPinStates(seg.id),
    );
  });

  it('T3-P5-12: StepClockEdge across falling-edge preserves curr_clk != prev_clk on ff_d and seq_counter_8', async () => {
    const alloc = new ComponentIdAllocator();
    const b = new CollisionFreeBuilder(alloc);
    const clk = b.place('io_clock', 'CLK', { halfPeriodTicks: 20 });
    const swD = b.place('io_switch', 'D', { defaultState: 1 });
    const ffD = b.place('ff_d', 'FFD');
    const ctr = b.place('seq_counter_8', 'CTR');
    const scope = b.place('io_scope_8', 'OUT', { radix: 'dec', signed: false });

    b.connect(b.pin(clk, 'out'), [b.pin(ffD, 'clk'), b.pin(ctr, 'clk')]);
    b.connect(b.pin(swD, 'out'), [b.pin(ffD, 'd')]);
    for (let i = 0; i < 8; i++) {
      b.connect(b.pin(ctr, `q${i}`), [b.pin(scope, `in${i}`)]);
    }

    const h = await makeHarness({
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject('t3-p5-12', 'Falling-Edge PrevClk Guard'),
        schematic: b.buildSchematic(),
      },
    });
    await h.workspace.waitForWorkerSync();

    // First rising edge at Tick(20)
    const e1 = await h.workspace.stepClockEdge();
    expect(e1).toEqual({ stepOutcome: 'clock_edge_reached', ticksAdvanced: 20n });
    await runWorkerTicksAndPoll(h, 1); // Tick(21): settled idle
    assertComponentPinSignals(h.workspace, ffD.id, { q: 1, q_bar: 0 });
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(1);

    // Falling edge at Tick(40) via O(1) idle jump: no output changes, MUST still update prev_clk=0
    const e2 = await h.workspace.stepClockEdge();
    expect(e2).toEqual({ stepOutcome: 'clock_edge_reached', ticksAdvanced: 19n });
    expect(h.workspace.telemetry.tick).toBe(40n);
    assertComponentPinSignals(h.workspace, clk.id, { out: 0 });
    assertComponentPinSignals(h.workspace, ffD.id, { q: 1, q_bar: 0 });

    // Flip D=0 while clk=0, then jump across idle ticks 41..59 to rising edge at Tick(60)
    h.workspace.toggleSwitch(swD.id);
    const e3 = await h.workspace.stepClockEdge();
    expect(e3).toEqual({ stepOutcome: 'clock_edge_reached', ticksAdvanced: 20n });
    expect(h.workspace.telemetry.tick).toBe(60n);
    assertComponentPinSignals(h.workspace, clk.id, { out: 1 });

    await runWorkerTicksAndPoll(h, 1); // Tick(61): rising edge MUST capture D=0 and increment ctr to 2
    assertComponentPinSignals(h.workspace, ffD.id, { q: 0, q_bar: 1 });
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(2);
  });
});
