import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ComponentId,
  ComponentIdAllocator,
  type ComponentParams,
  type ComponentTypeId,
  type CustomIcRegistry,
  type PlacedComponent,
  type SchematicDocument,
  type WireSegment,
  asGridX,
  asGridY,
  asWireId,
  createEmptyProject,
  formatByteValue,
  getComponentPinWorldPositions,
  rgb332ToColor,
  rgb332ToRgb,
} from '../core';
import { getComponentWorldBounds, hitTestCanvasPoint } from '../renderer';
import type { WorkspaceLogic } from '../ui/state/workspaceLogic';
import {
  type E2EWorkspaceHarness,
  assertComponentPinSignals,
  createE2EWorkspaceHarness,
  runWorkerTicksAndPoll,
} from './harness';

const OUT_PINS_8 = ['out0', 'out1', 'out2', 'out3', 'out4', 'out5', 'out6', 'out7'] as const;
const IN_PINS_8 = ['in0', 'in1', 'in2', 'in3', 'in4', 'in5', 'in6', 'in7'] as const;
const SEG_PINS_7 = ['a', 'b', 'c', 'd', 'e', 'f', 'g'] as const;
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
    private readonly prefix = 'p5t4',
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

afterEach(() => {
  while (activeHarnesses.length > 0) {
    activeHarnesses.pop()?.dispose();
  }
  vi.unstubAllGlobals();
});

describe('Phase 5 Tier 4: Real-World Application Workloads (COMP-011..021)', () => {
  it('T4-P5-01: 8-bit accumulator ALU (io_input_8 + arith_adder_8 + seq_latch_8 feedback + io_scope_8 DEC± + cout)', async () => {
    const alloc = new ComponentIdAllocator();
    const b = new CollisionFreeBuilder(alloc);
    const inX = b.place('io_input_8', 'X', { value: 50, radix: 'dec' });
    const swEn = b.place('io_switch', 'LATCH_EN', { defaultState: 0 });
    const adder = b.place('arith_adder_8', 'ALU_ADD');
    const latch = b.place('seq_latch_8', 'ACC_REG');
    const scope = b.place('io_scope_8', 'ACC_OUT', { radix: 'dec', signed: true });
    const ledCout = b.place('io_led', 'CARRY', { color: 'yellow' });

    for (let i = 0; i < 8; i++) {
      b.connect(b.pin(inX, `out${i}`), [b.pin(adder, `a${i}`)]);
      b.connect(b.pin(adder, `sum${i}`), [b.pin(latch, `d${i}`)]);
      b.connect(b.pin(latch, `q${i}`), [b.pin(adder, `b${i}`), b.pin(scope, `in${i}`)]);
    }
    b.connect(b.pin(swEn, 'out'), [b.pin(latch, 'en')]);
    b.connect(b.pin(adder, 'cout'), [b.pin(ledCout, 'in')]);

    const h = await makeHarness({
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject('t4-p5-01', '8-Bit Accumulator ALU'),
        schematic: b.buildSchematic(),
      },
    });
    await h.workspace.waitForWorkerSync();

    // Tick(1): ACC=0, adder computes 50 + 0 = 50 (cout=0)
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(0);
    expect(formatByteValue(0, 'dec', true)).toBe('0');
    expect(h.workspace.getLedVisualState(ledCout).level).toBe(0);

    // 1-tick en pulse captures 50 into ACC_REG
    h.workspace.toggleSwitch(swEn.id);
    await runWorkerTicksAndPoll(h, 1);
    h.workspace.toggleSwitch(swEn.id);
    await runWorkerTicksAndPoll(h, 1);

    const acc1 = readPinByte(h.workspace, scope.id, IN_PINS_8);
    expect(acc1).toBe(50);
    expect(formatByteValue(acc1, 'dec', true)).toBe('50');
    expect(h.workspace.getLedVisualState(ledCout).level).toBe(0);

    // Poke X=80 -> adder computes 80 + 50 = 130 (0x82 -> signed -126)
    h.workspace.pokeByteInput(inX.id, 80);
    await runWorkerTicksAndPoll(h, 1);
    h.workspace.toggleSwitch(swEn.id);
    await runWorkerTicksAndPoll(h, 1);
    h.workspace.toggleSwitch(swEn.id);
    await runWorkerTicksAndPoll(h, 1);

    const acc2 = readPinByte(h.workspace, scope.id, IN_PINS_8);
    expect(acc2).toBe(130);
    expect(formatByteValue(acc2, 'dec', true)).toBe('-126');
    expect(h.workspace.getLedVisualState(ledCout).level).toBe(0);

    // Poke X=140 -> adder computes 140 + 130 = 270 -> sum=14 (0x0E), cout=1
    h.workspace.pokeByteInput(inX.id, 140);
    await runWorkerTicksAndPoll(h, 1);
    expect(h.workspace.getLedVisualState(ledCout).level).toBe(1);

    h.workspace.toggleSwitch(swEn.id);
    await runWorkerTicksAndPoll(h, 1);
    const acc3 = readPinByte(h.workspace, scope.id, IN_PINS_8);
    expect(acc3).toBe(14);
    expect(formatByteValue(acc3, 'dec', true)).toBe('14');
    expect(h.workspace.getLedVisualState(ledCout).level).toBe(1);

    h.workspace.toggleSwitch(swEn.id);
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(14);
  });

  it('T4-P5-02: 4-bit counter driving 7-segment display via combinational gate decoder verifies digits 0..9', async () => {
    const alloc = new ComponentIdAllocator();
    const b = new CollisionFreeBuilder(alloc);

    const clk = b.place('io_clock', 'CLK', { halfPeriodTicks: 10 });
    const ctr = b.place('seq_counter_8', 'CTR');
    const seg = b.place('io_7seg', 'DISP', { color: 'red', activeLow: false });

    // Inverters for q0(A), q1(B), q2(C)
    const notA = b.place('gate_not', 'nA');
    const notB = b.place('gate_not', 'nB');
    const notC = b.place('gate_not', 'nC');

    // Shared intermediates
    const xorCA = b.place('gate_xor', 'C^A');
    const xnorCA = b.place('gate_not', '!(C^A)');
    const xorBA = b.place('gate_xor', 'B^A');
    const xnorBA = b.place('gate_not', '!(B^A)');
    const nandBA = b.place('gate_nand', '!(B&A)');

    // Segment a = D | B | !(C^A)
    const aOr1 = b.place('gate_or', 'a_or1');
    const aOut = b.place('gate_or', 'seg_a');

    // Segment b = nC | !(B^A)
    const bOut = b.place('gate_or', 'seg_b');

    // Segment c = C | nB | A
    const cOr1 = b.place('gate_or', 'c_or1');
    const cOut = b.place('gate_or', 'seg_c');

    // Segment d = D | (nC & (B | nA)) | (C & (B ^ A))
    const dBorNA = b.place('gate_or', 'B|nA');
    const dLeft = b.place('gate_and', 'nC&(B|nA)');
    const dRight = b.place('gate_and', 'C&(B^A)');
    const dOr1 = b.place('gate_or', 'd_or1');
    const dOut = b.place('gate_or', 'seg_d');

    // Segment e = nA & (nC | B)
    const eOr = b.place('gate_or', 'nC|B');
    const eOut = b.place('gate_and', 'seg_e');

    // Segment f = D | (nB & nA) | (C & (nB | nA))
    const fAnd1 = b.place('gate_and', 'nB&nA');
    const fOr1 = b.place('gate_or', 'nB|nA');
    const fAnd2 = b.place('gate_and', 'C&(nB|nA)');
    const fOr2 = b.place('gate_or', 'f_or2');
    const fOut = b.place('gate_or', 'seg_f');

    // Segment g = D | (B & nC) | (C & !(B & A))
    const gAnd1 = b.place('gate_and', 'B&nC');
    const gAnd2 = b.place('gate_and', 'C&!(B&A)');
    const gOr1 = b.place('gate_or', 'g_or1');
    const gOut = b.place('gate_or', 'seg_g');

    // Wire clock -> counter
    b.connect(b.pin(clk, 'out'), [b.pin(ctr, 'clk')]);

    // Counter outputs q0..q3 -> decoder
    b.connect(b.pin(ctr, 'q0'), [
      b.pin(notA, 'in'),
      b.pin(xorCA, 'b'),
      b.pin(xorBA, 'b'),
      b.pin(nandBA, 'b'),
      b.pin(cOr1, 'b'),
    ]);
    b.connect(b.pin(ctr, 'q1'), [
      b.pin(notB, 'in'),
      b.pin(xorBA, 'a'),
      b.pin(nandBA, 'a'),
      b.pin(aOr1, 'a'),
      b.pin(dBorNA, 'a'),
      b.pin(eOr, 'b'),
      b.pin(gAnd1, 'a'),
    ]);
    b.connect(b.pin(ctr, 'q2'), [
      b.pin(notC, 'in'),
      b.pin(xorCA, 'a'),
      b.pin(cOr1, 'a'),
      b.pin(dRight, 'a'),
      b.pin(fAnd2, 'a'),
      b.pin(gAnd2, 'a'),
    ]);
    b.connect(b.pin(ctr, 'q3'), [
      b.pin(aOut, 'a'),
      b.pin(dOut, 'a'),
      b.pin(fOut, 'a'),
      b.pin(gOut, 'a'),
    ]);

    // Inverted signals
    b.connect(b.pin(notA, 'out'), [
      b.pin(dBorNA, 'b'),
      b.pin(eOut, 'a'),
      b.pin(fAnd1, 'b'),
      b.pin(fOr1, 'b'),
    ]);
    b.connect(b.pin(notB, 'out'), [b.pin(cOut, 'b'), b.pin(fAnd1, 'a'), b.pin(fOr1, 'a')]);
    b.connect(b.pin(notC, 'out'), [
      b.pin(bOut, 'a'),
      b.pin(dLeft, 'a'),
      b.pin(eOr, 'a'),
      b.pin(gAnd1, 'b'),
    ]);

    // Shared intermediates
    b.connect(b.pin(xorCA, 'out'), [b.pin(xnorCA, 'in')]);
    b.connect(b.pin(xnorCA, 'out'), [b.pin(aOr1, 'b')]);
    b.connect(b.pin(xorBA, 'out'), [b.pin(xnorBA, 'in'), b.pin(dRight, 'b')]);
    b.connect(b.pin(xnorBA, 'out'), [b.pin(bOut, 'b')]);
    b.connect(b.pin(nandBA, 'out'), [b.pin(gAnd2, 'b')]);

    // Segment a..g wiring
    b.connect(b.pin(aOr1, 'out'), [b.pin(aOut, 'b')]);
    b.connect(b.pin(aOut, 'out'), [b.pin(seg, 'a')]);

    b.connect(b.pin(bOut, 'out'), [b.pin(seg, 'b')]);

    b.connect(b.pin(cOr1, 'out'), [b.pin(cOut, 'a')]);
    b.connect(b.pin(cOut, 'out'), [b.pin(seg, 'c')]);

    b.connect(b.pin(dBorNA, 'out'), [b.pin(dLeft, 'b')]);
    b.connect(b.pin(dLeft, 'out'), [b.pin(dOr1, 'a')]);
    b.connect(b.pin(dRight, 'out'), [b.pin(dOr1, 'b')]);
    b.connect(b.pin(dOr1, 'out'), [b.pin(dOut, 'b')]);
    b.connect(b.pin(dOut, 'out'), [b.pin(seg, 'd')]);

    b.connect(b.pin(eOr, 'out'), [b.pin(eOut, 'b')]);
    b.connect(b.pin(eOut, 'out'), [b.pin(seg, 'e')]);

    b.connect(b.pin(fOr1, 'out'), [b.pin(fAnd2, 'b')]);
    b.connect(b.pin(fAnd1, 'out'), [b.pin(fOr2, 'a')]);
    b.connect(b.pin(fAnd2, 'out'), [b.pin(fOr2, 'b')]);
    b.connect(b.pin(fOr2, 'out'), [b.pin(fOut, 'b')]);
    b.connect(b.pin(fOut, 'out'), [b.pin(seg, 'f')]);

    b.connect(b.pin(gAnd1, 'out'), [b.pin(gOr1, 'a')]);
    b.connect(b.pin(gAnd2, 'out'), [b.pin(gOr1, 'b')]);
    b.connect(b.pin(gOr1, 'out'), [b.pin(gOut, 'b')]);
    b.connect(b.pin(gOut, 'out'), [b.pin(seg, 'g')]);

    const h = await makeHarness({
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject('t4-p5-02', 'Counter to 7Seg Decoder'),
        schematic: b.buildSchematic(),
      },
    });
    await h.workspace.waitForWorkerSync();

    // Expected active-high 7-segment bitmaps (bit0=a .. bit6=g) for digits 0..9
    const expectedDigitBitmaps = [
      0x3f, // 0
      0x06, // 1
      0x5b, // 2
      0x4f, // 3
      0x66, // 4
      0x6d, // 5
      0x7d, // 6
      0x07, // 7
      0x7f, // 8
      0x6f, // 9
    ] as const;

    // Digit 0 settles within 6 ticks at Tick(6) before first rising edge at Tick(10)
    await runWorkerTicksAndPoll(h, 6);
    expect(readPinByte(h.workspace, seg.id, SEG_PINS_7)).toBe(expectedDigitBitmaps[0]);

    for (let digit = 1; digit <= 9; digit++) {
      if (digit > 1) {
        await h.workspace.stepClockEdge(); // falling edge
      }
      await h.workspace.stepClockEdge(); // rising edge
      await runWorkerTicksAndPoll(h, 6); // 1t counter + max 5t gate depth
      expect(readPinByte(h.workspace, seg.id, SEG_PINS_7)).toBe(expectedDigitBitmaps[digit]);
    }
  });

  it('T4-P5-03: RGB332 color cycler (io_clock -> seq_counter_8 -> io_color_led) verifies 256-step cycle & key palette milestones', async () => {
    const alloc = new ComponentIdAllocator();
    const b = new CollisionFreeBuilder(alloc);
    const clk = b.place('io_clock', 'CLK', { halfPeriodTicks: 1 });
    const ctr = b.place('seq_counter_8', 'CTR');
    const cled = b.place('io_color_led', 'CLED');

    b.connect(b.pin(clk, 'out'), [b.pin(ctr, 'clk')]);
    for (let i = 0; i < 8; i++) {
      const pinName = COLOR_LED_PINS_8[i];
      if (pinName !== undefined) {
        b.connect(b.pin(ctr, `q${i}`), [b.pin(cled, pinName)]);
      }
    }

    const h = await makeHarness({
      manualStepping: true,
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject('t4-p5-03', 'RGB332 Color Cycler'),
        schematic: b.buildSchematic(),
      },
    });
    await h.workspace.waitForWorkerSync();

    const milestoneMap = new Map<
      number,
      { readonly r: number; readonly g: number; readonly b: number; readonly hex: number }
    >([
      [0x00, { r: 0, g: 0, b: 0, hex: 0x000000 }],
      [0x03, { r: 0, g: 0, b: 255, hex: 0x0000ff }],
      [0x1c, { r: 0, g: 255, b: 0, hex: 0x00ff00 }],
      [0x1f, { r: 0, g: 255, b: 255, hex: 0x00ffff }],
      [0xe0, { r: 255, g: 0, b: 0, hex: 0xff0000 }],
      [0xe3, { r: 255, g: 0, b: 255, hex: 0xff00ff }],
      [0xfc, { r: 255, g: 255, b: 0, hex: 0xffff00 }],
      [0xff, { r: 255, g: 255, b: 255, hex: 0xffffff }],
    ]);

    const seenMilestones = new Set<number>();
    h.workspace.pollTelemetryNow();
    const byte0 = readPinByte(h.workspace, cled.id, COLOR_LED_PINS_8);
    expect(byte0).toBe(0x00);
    seenMilestones.add(byte0);

    // halfPeriodTicks: 1 -> rising edges at Tick(1, 3, 5, ...); counter updates at Tick(2, 4, 6, ...)
    for (let step = 1; step <= 256; step++) {
      await h.workspace.stepTick();
      await h.workspace.stepTick();
      h.workspace.pollTelemetryNow();
      const val = readPinByte(h.workspace, cled.id, COLOR_LED_PINS_8);
      expect(val).toBe(step & 0xff);
      const expected = milestoneMap.get(val);
      if (expected !== undefined) {
        seenMilestones.add(val);
        expect(rgb332ToRgb(val)).toEqual({ r: expected.r, g: expected.g, b: expected.b });
        expect(rgb332ToColor(val)).toBe(expected.hex);
      }
    }

    expect(seenMilestones.size).toBe(8);
    // Wrapped cleanly back to 0x00 at cycle 256
    expect(readPinByte(h.workspace, cled.id, COLOR_LED_PINS_8)).toBe(0x00);
  });

  it('T4-P5-04: 4-bit maximal-length LFSR built with ff_d + gate_xor cycles all 15 non-zero states', async () => {
    const alloc = new ComponentIdAllocator();
    const b = new CollisionFreeBuilder(alloc);
    const clk = b.place('io_clock', 'CLK', { halfPeriodTicks: 10 });
    const btnSeed = b.place('io_button', 'SEED');
    const xorFb = b.place('gate_xor', 'XOR_FB');
    const orSeed = b.place('gate_or', 'OR_SEED');
    const ff0 = b.place('ff_d', 'FF0');
    const ff1 = b.place('ff_d', 'FF1');
    const ff2 = b.place('ff_d', 'FF2');
    const ff3 = b.place('ff_d', 'FF3');
    const scope = b.place('io_scope_8', 'LFSR_STATE', { radix: 'bin', signed: false });

    b.connect(b.pin(clk, 'out'), [
      b.pin(ff0, 'clk'),
      b.pin(ff1, 'clk'),
      b.pin(ff2, 'clk'),
      b.pin(ff3, 'clk'),
    ]);
    b.connect(b.pin(btnSeed, 'out'), [b.pin(orSeed, 'b')]);
    b.connect(b.pin(xorFb, 'out'), [b.pin(orSeed, 'a')]);
    b.connect(b.pin(orSeed, 'out'), [b.pin(ff0, 'd')]);
    b.connect(b.pin(ff0, 'q'), [b.pin(ff1, 'd'), b.pin(scope, 'in0')]);
    b.connect(b.pin(ff1, 'q'), [b.pin(ff2, 'd'), b.pin(scope, 'in1')]);
    b.connect(b.pin(ff2, 'q'), [b.pin(ff3, 'd'), b.pin(xorFb, 'b'), b.pin(scope, 'in2')]);
    b.connect(b.pin(ff3, 'q'), [b.pin(xorFb, 'a'), b.pin(scope, 'in3')]);

    const h = await makeHarness({
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject('t4-p5-04', '4-Bit LFSR (ff_d)'),
        schematic: b.buildSchematic(),
      },
    });
    await h.workspace.waitForWorkerSync();

    // Load seed 0001 via button on first rising clock edge at Tick(10)
    await runWorkerTicksAndPoll(h, 1);
    h.workspace.pressButton(btnSeed.id);
    await runWorkerTicksAndPoll(h, 2);
    await h.workspace.stepClockEdge();
    await runWorkerTicksAndPoll(h, 2);
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(1);
    h.workspace.releaseButton(btnSeed.id);

    const observed: number[] = [];
    for (let cycle = 0; cycle < 15; cycle++) {
      await h.workspace.stepClockEdge(); // falling edge
      await h.workspace.stepClockEdge(); // rising edge
      await runWorkerTicksAndPoll(h, 3);
      observed.push(readPinByte(h.workspace, scope.id, IN_PINS_8));
    }

    expect(observed).toEqual([2, 4, 9, 3, 6, 13, 10, 5, 11, 7, 15, 14, 12, 8, 1]);
    expect(new Set(observed).size).toBe(15);
    expect(observed).not.toContain(0);
    expect(formatByteValue(observed[0] ?? 0, 'bin', false)).toBe('00000010');
  });

  it('T4-P5-05: interactive byte-stepping counter-loader workflow (hit-test ▲/▼, latch, adder, PreserveState, Undo/Redo, Reset)', async () => {
    const alloc = new ComponentIdAllocator();
    const b = new CollisionFreeBuilder(alloc);
    const inA = b.place('io_input_8', 'A', { value: 10, radix: 'dec' });
    const inB = b.place('io_input_8', 'B', { value: 5, radix: 'dec' });
    const swEn = b.place('io_switch', 'EN', { defaultState: 1 });
    const latch = b.place('seq_latch_8', 'LATCH');
    const adder = b.place('arith_adder_8', 'ADDER');
    const scope = b.place('io_scope_8', 'SUM', { radix: 'hex', signed: false });

    for (let i = 0; i < 8; i++) {
      b.connect(b.pin(inA, `out${i}`), [b.pin(latch, `d${i}`)]);
      b.connect(b.pin(latch, `q${i}`), [b.pin(adder, `a${i}`)]);
      b.connect(b.pin(inB, `out${i}`), [b.pin(adder, `b${i}`)]);
      b.connect(b.pin(adder, `sum${i}`), [b.pin(scope, `in${i}`)]);
    }
    b.connect(b.pin(swEn, 'out'), [b.pin(latch, 'en')]);

    const h = await makeHarness({
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject('t4-p5-05', 'Interactive Byte-Stepping Workflow'),
        schematic: b.buildSchematic(),
      },
    });
    await h.workspace.waitForWorkerSync();

    // Hit-test ▲ and ▼ actuator zones vs center well on inA
    const bounds = getComponentWorldBounds(inA);
    const probeX = (bounds.minX + bounds.maxX) / 2;
    const midY = (bounds.minY + bounds.maxY) / 2;
    let foundTopActuator = false;
    let foundBottomActuator = false;
    let foundCenterComponent = false;
    for (let y = bounds.minY + 8; y <= bounds.maxY - 8; y += 4) {
      const hit = hitTestCanvasPoint(probeX, y, h.workspace.activeProject.schematic, 1.0);
      if (hit?.kind === 'inner-actuator' && hit.component.id === inA.id) {
        if (y < midY) foundTopActuator = true;
        else foundBottomActuator = true;
      } else if (
        hit?.kind === 'component' &&
        hit.component.id === inA.id &&
        Math.abs(y - midY) < 20
      ) {
        foundCenterComponent = true;
      }
    }
    expect(foundTopActuator).toBe(true);
    expect(foundBottomActuator).toBe(true);
    expect(foundCenterComponent).toBe(true);

    // Interactive ▲▲▼ stepping (10 -> 11 -> 12 -> 11), zero undo entries created
    h.workspace.stepByteInput(inA.id, 1);
    h.workspace.stepByteInput(inA.id, 1);
    h.workspace.stepByteInput(inA.id, -1);
    expect(h.workspace.canUndo).toBe(false);

    await runWorkerTicksAndPoll(h, 2);
    expect(readPinByte(h.workspace, inA.id, OUT_PINS_8)).toBe(11);
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(16); // 11 + 5 = 0x10
    expect(formatByteValue(16, 'hex', false)).toBe('0x10');

    // Live PreserveState param edit on inB (5 -> 20): inA keeps poked 11, latch keeps 11
    h.workspace.updateComponentProps(inB.id, { params: { value: 20 } });
    await h.workspace.waitForWorkerSync();
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinByte(h.workspace, inA.id, OUT_PINS_8)).toBe(11);
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(31); // 11 + 20 = 0x1F

    // Undo restores inB to 5 -> 11 + 5 = 16
    expect(h.workspace.undo()).toBe(true);
    await h.workspace.waitForWorkerSync();
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(16);

    // Redo restores inB to 20 -> 11 + 20 = 31
    expect(h.workspace.redo()).toBe(true);
    await h.workspace.waitForWorkerSync();
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(31);

    // Reset restores inA to params.value=10, clears latch to 0 -> 0 + 20 = 20
    await h.workspace.reset();
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinByte(h.workspace, inA.id, OUT_PINS_8)).toBe(10);
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(20);
  });

  it("T4-P5-06: 8-bit two's-complement negator (~X + 1) with io_scope_8 signed decimal formatting", async () => {
    const alloc = new ComponentIdAllocator();
    const b = new CollisionFreeBuilder(alloc);
    const inX = b.place('io_input_8', 'X', { value: 0, radix: 'dec' });
    const swCin = b.place('io_switch', 'CIN_1', { defaultState: 1 });
    const notGates = Array.from({ length: 8 }, (_, i) => b.place('gate_not', `INV_${i}`));
    const adder = b.place('arith_adder_8', 'NEG_ADD');
    const scope = b.place('io_scope_8', 'NEG_X', { radix: 'dec', signed: true });
    const ledCout = b.place('io_led', 'COUT');

    for (let i = 0; i < 8; i++) {
      const inv = notGates[i];
      if (inv !== undefined) {
        b.connect(b.pin(inX, `out${i}`), [b.pin(inv, 'in')]);
        b.connect(b.pin(inv, 'out'), [b.pin(adder, `a${i}`)]);
      }
      b.connect(b.pin(adder, `sum${i}`), [b.pin(scope, `in${i}`)]);
    }
    b.connect(b.pin(swCin, 'out'), [b.pin(adder, 'cin')]);
    b.connect(b.pin(adder, 'cout'), [b.pin(ledCout, 'in')]);

    const h = await makeHarness({
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject('t4-p5-06', "Two's-Complement Negator"),
        schematic: b.buildSchematic(),
      },
    });
    await h.workspace.waitForWorkerSync();

    const cases: readonly {
      readonly inputByte: number;
      readonly expectedByte: number;
      readonly expectedCout: 0 | 1;
      readonly expectedText: string;
    }[] = [
      { inputByte: 0x00, expectedByte: 0x00, expectedCout: 1, expectedText: '0' },
      { inputByte: 0x01, expectedByte: 0xff, expectedCout: 0, expectedText: '-1' },
      { inputByte: 0xff, expectedByte: 0x01, expectedCout: 0, expectedText: '1' },
      { inputByte: 0x2a, expectedByte: 0xd6, expectedCout: 0, expectedText: '-42' },
      { inputByte: 0x80, expectedByte: 0x80, expectedCout: 0, expectedText: '-128' },
    ];

    for (const tc of cases) {
      h.workspace.pokeByteInput(inX.id, tc.inputByte);
      await runWorkerTicksAndPoll(h, 2); // 1t gate_not + 1t arith_adder_8
      const outByte = readPinByte(h.workspace, scope.id, IN_PINS_8);
      expect(outByte).toBe(tc.expectedByte);
      expect(h.workspace.getLedVisualState(ledCout).level).toBe(tc.expectedCout);
      expect(formatByteValue(outByte, 'dec', true)).toBe(tc.expectedText);
    }
  });

  it('T4-P5-07: pipelined dual-operand adder datapath tests back-to-back streaming and en pipeline stall', async () => {
    const alloc = new ComponentIdAllocator();
    const b = new CollisionFreeBuilder(alloc);
    const inA = b.place('io_input_8', 'OP_A', { value: 10, radix: 'dec' });
    const inB = b.place('io_input_8', 'OP_B', { value: 20, radix: 'dec' });
    const swEn = b.place('io_switch', 'PIPE_EN', { defaultState: 1 });
    const adder = b.place('arith_adder_8', 'STAGE1_ADD');
    const latch = b.place('seq_latch_8', 'STAGE2_REG');
    const scope = b.place('io_scope_8', 'PIPE_OUT', { radix: 'dec', signed: false });
    const seg = b.place('io_7seg', 'PIPE_DISP', { color: 'blue', activeLow: false });

    for (let i = 0; i < 8; i++) {
      b.connect(b.pin(inA, `out${i}`), [b.pin(adder, `a${i}`)]);
      b.connect(b.pin(inB, `out${i}`), [b.pin(adder, `b${i}`)]);
      b.connect(b.pin(adder, `sum${i}`), [b.pin(latch, `d${i}`)]);
      const targets = [b.pin(scope, `in${i}`)];
      if (i < 7) {
        const segPin = SEG_PINS_7[i];
        if (segPin !== undefined) {
          targets.push(b.pin(seg, segPin));
        }
      }
      b.connect(b.pin(latch, `q${i}`), targets);
    }
    b.connect(b.pin(swEn, 'out'), [b.pin(latch, 'en')]);
    b.connect(b.pin(adder, 'cout'), [b.pin(seg, 'dp')]);

    const h = await makeHarness({
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject('t4-p5-07', 'Pipelined Adder Datapath'),
        schematic: b.buildSchematic(),
      },
    });
    await h.workspace.waitForWorkerSync();

    // Tick(1): Stage 1 adder outputs 30 (cout=0); Stage 2 latch still 0
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(0);
    assertComponentPinSignals(h.workspace, seg.id, { dp: 0 });

    // Stream next operand pair (100 + 200 = 300 -> sum=44, cout=1) while Stage 2 captures 30
    h.workspace.pokeByteInput(inA.id, 100);
    h.workspace.pokeByteInput(inB.id, 200);
    await runWorkerTicksAndPoll(h, 1); // Tick(2): Stage 2 captures 30; Stage 1 computes 44, cout=1
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(30);
    assertComponentPinSignals(h.workspace, seg.id, { dp: 1 });

    // Tick(3): Stage 2 captures 44
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(44);

    // Pipeline stall (PIPE_EN = 0): Stage 1 computes 1 + 2 = 3 (cout=0), Stage 2 holds 44
    h.workspace.toggleSwitch(swEn.id);
    h.workspace.pokeByteInput(inA.id, 1);
    h.workspace.pokeByteInput(inB.id, 2);
    await runWorkerTicksAndPoll(h, 2);
    assertComponentPinSignals(h.workspace, seg.id, { dp: 0 });
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(44);

    // Resume pipeline (PIPE_EN = 1): Stage 2 captures 3
    h.workspace.toggleSwitch(swEn.id);
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinByte(h.workspace, scope.id, IN_PINS_8)).toBe(3);
  });
});
