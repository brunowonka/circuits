import { Container } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ComponentId,
  type GridX,
  type GridY,
  type PlacedComponent,
  asGridX,
  asGridY,
  compileSchematic,
  getComponentPinWorldPositions,
} from '../core';
import {
  type InteractionContext,
  SchematicScene,
  UNIT_PX,
  createCanvasInteractionController,
  createRendererAssets,
  destroyRendererAssets,
  getAnnotationResizeHandles,
  getComponentWorldBounds,
  getInnerActuatorZones,
  hitTestCanvasPoint,
} from '../renderer';
import {
  type E2EWorkspaceHarness,
  assertComponentPinSignals,
  createE2EWorkspaceHarness,
  runWorkerTicksAndPoll,
} from './harness';
import { MemoryIDBFactory, MemoryStorage } from './mocks';

const activeHarnesses: E2EWorkspaceHarness[] = [];
const activeScenes: SchematicScene[] = [];
const activeAssets: ReturnType<typeof createRendererAssets>[] = [];

async function makeHarness(
  options?: Parameters<typeof createE2EWorkspaceHarness>[0],
): Promise<E2EWorkspaceHarness> {
  const h = await createE2EWorkspaceHarness(options);
  activeHarnesses.push(h);
  return h;
}

function pt(x: number, y: number): { readonly x: GridX; readonly y: GridY } {
  return { x: asGridX(x), y: asGridY(y) };
}

function wirePinToPin(
  h: E2EWorkspaceHarness,
  fromComp: PlacedComponent,
  fromPinName: string,
  toComp: PlacedComponent,
  toPinName: string,
): void {
  const fromPin = getComponentPinWorldPositions(fromComp, h.workspace.customIcRegistry).find(
    (p) => p.name === fromPinName,
  );
  const toPin = getComponentPinWorldPositions(toComp, h.workspace.customIcRegistry).find(
    (p) => p.name === toPinName,
  );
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

function readPinByte(
  h: E2EWorkspaceHarness,
  componentId: ComponentId,
  pinNames: readonly string[],
): number {
  const states = h.workspace.getComponentPinStates(componentId);
  let value = 0;
  for (let i = 0; i < pinNames.length; i++) {
    const name = pinNames[i];
    if (name !== undefined && states[name] === 1) {
      value |= 1 << i;
    }
  }
  return value;
}

const SCOPE8_IN_PINS = ['in0', 'in1', 'in2', 'in3', 'in4', 'in5', 'in6', 'in7'] as const;

afterEach(() => {
  while (activeScenes.length > 0) {
    activeScenes.pop()?.destroy();
  }
  while (activeAssets.length > 0) {
    const asset = activeAssets.pop();
    if (asset !== undefined) {
      destroyRendererAssets(asset);
    }
  }
  while (activeHarnesses.length > 0) {
    activeHarnesses.pop()?.dispose();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Phase 6 Tier 4: Realistic End-to-End User Workflows (6 Tests)', () => {
  it('T4-P6-01: Multi-clock counter + register pipeline with live clock addition & Reset parity', async () => {
    const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
    const clk1 = h.workspace.placeComponent('io_clock', pt(0, 0), {
      label: 'SYS_CLK_1',
      params: { halfPeriodTicks: 5 },
    });
    const ctr = h.workspace.placeComponent('seq_counter_8', pt(6, 0));
    const scope = h.workspace.placeComponent('io_scope_8', pt(14, 0));
    expect(clk1 && ctr && scope).toBeTruthy();
    if (!clk1 || !ctr || !scope) return;

    wirePinToPin(h, clk1, 'out', ctr, 'clk');
    for (let i = 0; i < 8; i++) {
      wirePinToPin(h, ctr, `q${i}`, scope, `in${i}`);
    }

    // Run 12 ticks: rising edge at T = 5 -> counter = 1 at T = 6; at T = 12 clk1 = Low (12/5=2 -> even, rem=3)
    await runWorkerTicksAndPoll(h, 12);
    expect(h.workspace.telemetry.tick).toBe(12n);
    expect(readPinByte(h, scope.id, SCOPE8_IN_PINS)).toBe(1);
    assertComponentPinSignals(h.workspace, clk1.id, { out: 0 });

    // Live-add clk2 (H=5) + swD(1) + ff_d + io_led without resetting
    const swD = h.workspace.placeComponent('io_switch', pt(0, 12), {
      params: { defaultState: 1 },
    });
    const clk2 = h.workspace.placeComponent('io_clock', pt(0, 16), {
      label: 'SYS_CLK_2',
      params: { halfPeriodTicks: 5 },
    });
    const ffd = h.workspace.placeComponent('ff_d', pt(6, 13));
    const led = h.workspace.placeComponent('io_led', pt(12, 13));
    expect(swD && clk2 && ffd && led).toBeTruthy();
    if (!swD || !clk2 || !ffd || !led) return;

    wirePinToPin(h, swD, 'out', ffd, 'd');
    wirePinToPin(h, clk2, 'out', ffd, 'clk');
    wirePinToPin(h, ffd, 'q', led, 'in');
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();

    // At T = 12: clk2 initializes to Low (0), ff_d.q = 0
    assertComponentPinSignals(h.workspace, clk2.id, { out: 0 });
    assertComponentPinSignals(h.workspace, ffd.id, { q: 0 });

    // Step to T = 15: both clocks rise 0 -> 1 simultaneously
    await runWorkerTicksAndPoll(h, 3);
    expect(h.workspace.telemetry.tick).toBe(15n);
    assertComponentPinSignals(h.workspace, clk1.id, { out: 1 });
    assertComponentPinSignals(h.workspace, clk2.id, { out: 1 });

    // T = 16: counter increments to 2 and ff_d captures d=1 -> q=1
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinByte(h, scope.id, SCOPE8_IN_PINS)).toBe(2);
    assertComponentPinSignals(h.workspace, ffd.id, { q: 1 });

    // Step to T = 30 (rising edge at 25 -> counter = 3 at 26; falling edge at 30)
    await runWorkerTicksAndPoll(h, 14);
    expect(h.workspace.telemetry.tick).toBe(30n);
    const liveFinal = {
      clk1: h.workspace.getComponentPinStates(clk1.id).out,
      clk2: h.workspace.getComponentPinStates(clk2.id).out,
      counter: readPinByte(h, scope.id, SCOPE8_IN_PINS),
      ffq: h.workspace.getComponentPinStates(ffd.id).q,
    };
    expect(liveFinal).toEqual({ clk1: 0, clk2: 0, counter: 3, ffq: 1 });

    // Click Reset and re-run 30 ticks -> exact same final state
    await h.workspace.reset();
    await runWorkerTicksAndPoll(h, 30);
    expect(h.workspace.telemetry.tick).toBe(30n);
    expect({
      clk1: h.workspace.getComponentPinStates(clk1.id).out,
      clk2: h.workspace.getComponentPinStates(clk2.id).out,
      counter: readPinByte(h, scope.id, SCOPE8_IN_PINS),
      ffq: h.workspace.getComponentPinStates(ffd.id).q,
    }).toEqual(liveFinal);
  });

  it('T4-P6-02: Live clock delete + advance + Undo re-sync & surviving period tuning while running', async () => {
    const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
    const sw = h.workspace.placeComponent('io_switch', pt(0, 0), {
      params: { defaultState: 1 },
    });
    const clk = h.workspace.placeComponent('io_clock', pt(0, 4), {
      params: { halfPeriodTicks: 10 },
    });
    const gate = h.workspace.placeComponent('gate_and', pt(6, 1));
    const led = h.workspace.placeComponent('io_led', pt(12, 1));
    expect(sw && clk && gate && led).toBeTruthy();
    if (!sw || !clk || !gate || !led) return;

    wirePinToPin(h, sw, 'out', gate, 'a');
    wirePinToPin(h, clk, 'out', gate, 'b');
    wirePinToPin(h, gate, 'out', led, 'in');

    // Run to T = 25 (25/10 = 2 -> Low, rem = 5)
    await runWorkerTicksAndPoll(h, 25);
    expect(h.workspace.telemetry.tick).toBe(25n);
    assertComponentPinSignals(h.workspace, clk.id, { out: 0 });
    assertComponentPinSignals(h.workspace, led.id, { in: 0 });

    // Delete clock, advance 3 ticks to T = 28
    h.workspace.deleteComponents([clk.id]);
    await runWorkerTicksAndPoll(h, 3);
    expect(h.workspace.telemetry.tick).toBe(28n);

    // Undo deletion at T = 28 -> restored clock (and wire) re-syncs to T = 28 (Low, rem = 2)
    expect(h.workspace.undo()).toBe(true);
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();
    assertComponentPinSignals(h.workspace, clk.id, { out: 0 });

    // T = 30 (2 ticks later): clock toggles 0 -> 1; T = 31: gate_and -> 1 -> led = 1
    await runWorkerTicksAndPoll(h, 2);
    expect(h.workspace.telemetry.tick).toBe(30n);
    assertComponentPinSignals(h.workspace, clk.id, { out: 1 });

    await runWorkerTicksAndPoll(h, 1);
    expect(h.workspace.telemetry.tick).toBe(31n);
    assertComponentPinSignals(h.workspace, led.id, { in: 1 });

    // At T = 31 (clk=1, rem=9), narrow surviving clock halfPeriodTicks 10 -> 4 (clamped rem = 4)
    h.workspace.updateComponentProps(clk.id, { params: { halfPeriodTicks: 4 } });
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();
    assertComponentPinSignals(h.workspace, clk.id, { out: 1 });

    // T = 34 (3 ticks): still High; T = 35: toggles 1 -> 0; T = 36: led = 0
    await runWorkerTicksAndPoll(h, 3);
    assertComponentPinSignals(h.workspace, clk.id, { out: 1 });
    await runWorkerTicksAndPoll(h, 1);
    expect(h.workspace.telemetry.tick).toBe(35n);
    assertComponentPinSignals(h.workspace, clk.id, { out: 0 });
    await runWorkerTicksAndPoll(h, 1);
    assertComponentPinSignals(h.workspace, led.id, { in: 0 });
  });

  it('T4-P6-03: Organizing an 8-bit adder schematic with resized anno_box, anno_label & hollow-interior interaction', async () => {
    const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
    const inA = h.workspace.placeComponent('io_input_8', pt(4, 2), {
      label: 'A',
      params: { value: 12, radix: 'dec' },
    });
    const inB = h.workspace.placeComponent('io_input_8', pt(4, 11), {
      label: 'B',
      params: { value: 30, radix: 'dec' },
    });
    const adder = h.workspace.placeComponent('arith_adder_8', pt(14, 2), { label: 'ALU' });
    const scope = h.workspace.placeComponent('io_scope_8', pt(24, 7), {
      label: 'SUM',
      params: { radix: 'dec', signed: false },
    });
    expect(inA && inB && adder && scope).toBeTruthy();
    if (!inA || !inB || !adder || !scope) return;

    for (let i = 0; i < 8; i++) {
      wirePinToPin(h, inA, `out${i}`, adder, `a${i}`);
      wirePinToPin(h, inB, `out${i}`, adder, `b${i}`);
      wirePinToPin(h, adder, `sum${i}`, scope, `in${i}`);
    }

    // Place anno_box and resize via SE & NW corners to frame the datapath
    const box = h.workspace.placeComponent('anno_box', pt(2, 1));
    expect(box).toBeTruthy();
    if (!box) return;

    const makeCtx = (): InteractionContext => ({
      schematic: h.workspace.activeProject.schematic,
      customIcs: h.workspace.customIcRegistry,
      selectedComponentIds: h.workspace.selectedComponentIds,
      selectedWireIds: h.workspace.selectedWireIds,
      camera: { panX: 0, panY: 0, zoom: 1.0 },
      viewport: { width: 1200, height: 800 },
      toolMode: 'select',
      armedComponentTypeId: null,
      ghostRotation: 0,
      snapToGrid: true,
      readOnly: false,
    });
    const controller = createCanvasInteractionController(makeCtx());
    const resizeCorner = (corner: 'se' | 'nw', dx: number, dy: number) => {
      const cur = h.workspace.activeProject.schematic.components.find((c) => c.id === box.id);
      if (!cur) throw new Error('Box missing');
      controller.updateContext(makeCtx());
      const handle = getAnnotationResizeHandles(cur).find((item) => item.corner === corner);
      if (!handle) throw new Error('Missing handle');
      controller.handlePointerDown({
        pointerId: 1,
        button: 0,
        screenX: handle.x,
        screenY: handle.y,
      });
      controller.handlePointerMove({
        pointerId: 1,
        button: 0,
        screenX: handle.x + dx * UNIT_PX,
        screenY: handle.y + dy * UNIT_PX,
      });
      const effects = controller.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: handle.x + dx * UNIT_PX,
        screenY: handle.y + dy * UNIT_PX,
      });
      const res = effects.find((e) => e.type === 'resize-annotation-box');
      if (res?.type === 'resize-annotation-box') {
        h.workspace.updateComponentProps(res.componentId, {
          x: res.x,
          y: res.y,
          params: { width: res.width, height: res.height },
        });
      }
    };

    resizeCorner('se', 16, 18); // (2, 1, w=24, h=24)
    resizeCorner('nw', -1, -1); // (1, 0, w=25, h=25)
    h.workspace.updateComponentProps(box.id, {
      label: '8-Bit ALU',
      params: { lineStyle: 'solid' },
    });

    const lbl = h.workspace.placeComponent('anno_label', pt(24, 3), {
      label: 'Sum Out',
      params: { fontSize: 'lg' },
    });
    expect(lbl).toBeTruthy();
    if (!lbl) return;

    // Verify scene layering
    const stage = new Container();
    const assets = createRendererAssets();
    activeAssets.push(assets);
    const scene = new SchematicScene(stage, assets);
    activeScenes.push(scene);
    scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 1200, height: 800 });
    scene.syncState({
      components: h.workspace.activeProject.schematic.components,
      wires: h.workspace.activeProject.schematic.wires,
      customIcs: h.workspace.customIcRegistry,
      selectedComponentIds: [],
      selectedWireIds: [],
      compileDiagnostics: [],
      componentNodes: h.workspace.lastValidComponentNodes,
      wireNodes: h.workspace.lastValidWireNodes,
      junctionPoints: h.workspace.lastValidJunctionPoints,
      gridVisible: true,
    });
    expect(scene.annotationBackLayer.children).toHaveLength(1);

    // Click ▲ actuator of inA inside anno_box -> increments 12 -> 13 without selecting box
    const incZone = getInnerActuatorZones(inA).find((z) => z.id === 'input8-inc');
    expect(incZone).toBeDefined();
    if (incZone) {
      const hitActuator = hitTestCanvasPoint(
        (incZone.zone.bounds.minX + incZone.zone.bounds.maxX) / 2,
        (incZone.zone.bounds.minY + incZone.zone.bounds.maxY) / 2,
        h.workspace.activeProject.schematic,
        1.0,
      );
      expect(hitActuator?.kind).toBe('inner-actuator');
      if (hitActuator?.kind === 'inner-actuator') {
        h.workspace.stepByteInput(hitActuator.component.id, 1);
      }
    }

    // Click adder body inside anno_box -> selects adder, not anno_box
    const adderBounds = getComponentWorldBounds(adder);
    const hitAdder = hitTestCanvasPoint(
      (adderBounds.minX + adderBounds.maxX) / 2,
      (adderBounds.minY + adderBounds.maxY) / 2,
      h.workspace.activeProject.schematic,
      1.0,
    );
    expect(hitAdder?.kind).toBe('component');
    if (hitAdder?.kind === 'component') {
      expect(hitAdder.component.id).toBe(adder.id);
    }

    await runWorkerTicksAndPoll(h, 2);
    expect(readPinByte(h, scope.id, SCOPE8_IN_PINS)).toBe(43); // 13 + 30
    expect(h.workspace.lastValidNetlist?.components.map((c) => c.typeId)).not.toContain('anno_box');
    expect(h.workspace.lastValidNetlist?.components.map((c) => c.typeId)).not.toContain(
      'anno_label',
    );
    controller.dispose();
  });

  it('T4-P6-04: Packaging & peeking an annotated clocked Custom Subcircuit IC (ClkDiv) at T > 0', async () => {
    const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
    const icBox = h.workspace.placeComponent('anno_box', pt(0, 0), {
      label: 'Divider',
      params: { width: 14, height: 8, lineStyle: 'dashed' },
    });
    const icLbl = h.workspace.placeComponent('anno_label', pt(2, 6), {
      label: '÷2 Clock',
      params: { fontSize: 'md' },
    });
    const pEn = h.workspace.placeComponent('port_input', pt(1, 2), { label: 'EN' });
    const icClk = h.workspace.placeComponent('io_clock', pt(1, 4), {
      params: { halfPeriodTicks: 4 },
    });
    const fft = h.workspace.placeComponent('ff_t', pt(6, 2));
    const pOut = h.workspace.placeComponent('port_output', pt(11, 2), { label: 'OUT' });
    expect(icBox && icLbl && pEn && icClk && fft && pOut).toBeTruthy();
    if (!icBox || !icLbl || !pEn || !icClk || !fft || !pOut) return;

    wirePinToPin(h, pEn, 'out', fft, 't');
    wirePinToPin(h, icClk, 'out', fft, 'clk');
    wirePinToPin(h, fft, 'q', pOut, 'in');

    h.workspace.setPackageIcName('ClkDiv');
    expect(h.workspace.confirmPackageIc()).toBe(true);

    // Clear subcircuit draft components (keeping customIcs), reset to T = 0, and place swEn(1) + div1
    h.workspace.deleteComponents(h.workspace.activeProject.schematic.components.map((c) => c.id));
    await h.workspace.reset();

    const swEn = h.workspace.placeComponent('io_switch', pt(0, 2), {
      params: { defaultState: 1 },
    });
    const div1 = h.workspace.placeComponent('custom_clkdiv', pt(6, 2));
    const led1 = h.workspace.placeComponent('io_led', pt(14, 2));
    expect(swEn && div1 && led1).toBeTruthy();
    if (!swEn || !div1 || !led1) return;

    wirePinToPin(h, swEn, 'out', div1, 'EN');
    wirePinToPin(h, div1, 'OUT', led1, 'in');

    // Step 5 ticks (rising edge at T=4 -> ff_t toggles 0 -> 1 at T=5)
    await runWorkerTicksAndPoll(h, 5);
    expect(h.workspace.telemetry.tick).toBe(5n);
    assertComponentPinSignals(h.workspace, led1.id, { in: 1 });

    // Place div2 at T = 5: internal io_clock syncs to High (5/4 = 1 -> High, rem = 3 until T = 8)
    const div2 = h.workspace.placeComponent('custom_clkdiv', pt(6, 10));
    const led2 = h.workspace.placeComponent('io_led', pt(14, 10));
    expect(div2 && led2).toBeTruthy();
    if (!div2 || !led2) return;
    wirePinToPin(h, swEn, 'out', div2, 'EN');
    wirePinToPin(h, div2, 'OUT', led2, 'in');
    await h.workspace.waitForWorkerSync();

    // Inspect internal circuit in read-only peek mode
    h.workspace.enterIcPeek(div1.typeId);
    expect(h.workspace.activePeekIc).not.toBeNull();
    const peekSchematic = h.workspace.activePeekIc?.schematic;
    expect(peekSchematic).toBeDefined();
    if (peekSchematic) {
      const peekBox = peekSchematic.components.find((c) => c.typeId === 'anno_box');
      const peekLbl = peekSchematic.components.find((c) => c.typeId === 'anno_label');
      expect(peekBox?.label).toBe('Divider');
      expect(peekLbl?.label).toBe('÷2 Clock');
      if (peekBox) {
        const handle = getAnnotationResizeHandles(peekBox)[0];
        if (handle) {
          const hit = hitTestCanvasPoint(handle.x, handle.y, peekSchematic, 1.0, undefined, {
            selectedComponentIds: [peekBox.id],
            readOnly: true,
          });
          expect(hit?.kind).not.toBe('resize-handle');
        }
      }
    }
    h.workspace.exitIcPeek();
    expect(h.workspace.activePeekIc).toBeNull();

    // Advance to T = 6: div2's internal io_clock started High (5/4=1) -> ff_t sees rising edge 0->1 -> toggles to 1
    await runWorkerTicksAndPoll(h, 1);
    expect(h.workspace.telemetry.tick).toBe(6n);
    assertComponentPinSignals(h.workspace, led1.id, { in: 1 });
    assertComponentPinSignals(h.workspace, led2.id, { in: 1 });

    // Advance to T = 13: falling edge at T=8, rising edge at T=12 -> both div1 (1->0) and div2 (1->0) toggle together
    await runWorkerTicksAndPoll(h, 7);
    expect(h.workspace.telemetry.tick).toBe(13n);
    assertComponentPinSignals(h.workspace, led1.id, { in: 0 });
    assertComponentPinSignals(h.workspace, led2.id, { in: 0 });

    // Annotations excluded from flattening
    const compiled = compileSchematic(h.workspace.activeProject.schematic, {
      netlistGeneration: 1,
      customIcs: h.workspace.customIcRegistry,
    });
    expect(compiled.ok).toBe(true);
    if (compiled.ok) {
      expect(compiled.netlist.components.map((c) => c.typeId)).not.toContain('anno_box');
      expect(compiled.netlist.components.map((c) => c.typeId)).not.toContain('anno_label');
    }
  });

  it('T4-P6-05: Multi-domain schematic persistence, localStorage quota fallback to IndexedDB & .json portability', async () => {
    const tightStorage = new MemoryStorage({ maxBytes: 420 });
    const sharedIdb = new MemoryIDBFactory();
    const h = await makeHarness({
      manualStepping: true,
      autoStartPolling: false,
      defaultBackend: 'localstorage',
      sharedStorage: tightStorage,
      sharedIdbFactory: sharedIdb,
    });

    const box1 = h.workspace.placeComponent('anno_box', pt(0, 0), {
      label: 'Fast Clock Domain',
      params: { width: 12, height: 6, lineStyle: 'dashed' },
    });
    const box2 = h.workspace.placeComponent('anno_box', pt(0, 8), {
      label: 'Slow Clock Domain',
      params: { width: 14, height: 8, lineStyle: 'solid' },
    });
    const lblSm = h.workspace.placeComponent('anno_label', pt(1, 5), {
      label: '4-tick half-period',
      params: { fontSize: 'sm' },
    });
    const lblMd = h.workspace.placeComponent('anno_label', pt(1, 13), {
      label: '8-tick half-period',
      params: { fontSize: 'md' },
    });
    const lblLg = h.workspace.placeComponent('anno_label', pt(1, 15), {
      label: 'Cross-Domain Indicators',
      params: { fontSize: 'lg' },
    });
    const clk4 = h.workspace.placeComponent('io_clock', pt(2, 2), {
      params: { halfPeriodTicks: 4 },
    });
    const led4 = h.workspace.placeComponent('io_led', pt(8, 2));
    const clk8 = h.workspace.placeComponent('io_clock', pt(2, 10), {
      params: { halfPeriodTicks: 8 },
    });
    const led8 = h.workspace.placeComponent('io_led', pt(8, 10));
    expect(box1 && box2 && lblSm && lblMd && lblLg && clk4 && led4 && clk8 && led8).toBeTruthy();
    if (!box1 || !box2 || !lblSm || !lblMd || !lblLg || !clk4 || !led4 || !clk8 || !led8) return;

    wirePinToPin(h, clk4, 'out', led4, 'in');
    wirePinToPin(h, clk8, 'out', led8, 'in');

    // Trigger localStorage quota exhaustion -> switchAndSaveToIndexedDb
    expect(await h.workspace.saveActiveProject('localstorage')).toBe(false);
    expect(h.workspace.activeModal).toBe('quota-exceeded');
    expect(await h.workspace.switchAndSaveToIndexedDb()).toBe(true);
    expect(h.workspace.activeBackend).toBe('indexeddb');

    const bundle = await h.workspace.exportProjectBundle();
    expect(bundle).not.toBeNull();
    if (!bundle) return;

    // Import into fresh session
    const h2 = await makeHarness({
      manualStepping: true,
      autoStartPolling: false,
      defaultBackend: 'indexeddb',
    });
    await h2.workspace.requestImportBundle(bundle.jsonText, 'indexeddb');
    await h2.workspace.waitForWorkerSync();

    const importedBoxes = h2.workspace.activeProject.schematic.components.filter(
      (c) => c.typeId === 'anno_box',
    );
    const importedLabels = h2.workspace.activeProject.schematic.components.filter(
      (c) => c.typeId === 'anno_label',
    );
    const importedClocks = h2.workspace.activeProject.schematic.components.filter(
      (c) => c.typeId === 'io_clock',
    );
    expect(importedBoxes).toHaveLength(2);
    expect(importedBoxes.map((b) => b.params.lineStyle).sort()).toEqual(['dashed', 'solid']);
    expect(importedLabels).toHaveLength(3);
    expect(importedLabels.map((l) => l.params.fontSize).sort()).toEqual(['lg', 'md', 'sm']);
    for (const anno of [...importedBoxes, ...importedLabels]) {
      expect(anno.rotation).toBe(0);
    }

    const impClk4 = importedClocks.find((c) => c.params.halfPeriodTicks === 4);
    const impClk8 = importedClocks.find((c) => c.params.halfPeriodTicks === 8);
    expect(impClk4 && impClk8).toBeTruthy();
    if (!impClk4 || !impClk8) return;

    await runWorkerTicksAndPoll(h2, 4);
    assertComponentPinSignals(h2.workspace, impClk4.id, { out: 1 });
    assertComponentPinSignals(h2.workspace, impClk8.id, { out: 0 });
    await runWorkerTicksAndPoll(h2, 4);
    assertComponentPinSignals(h2.workspace, impClk4.id, { out: 0 });
    assertComponentPinSignals(h2.workspace, impClk8.id, { out: 1 });
  });

  it('T4-P6-06: Heavy mixed Undo/Redo editing session (annotations, corner resizes, live simulation, duplicate & rotate)', async () => {
    const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
    const box = h.workspace.placeComponent('anno_box', pt(2, 2));
    const lbl = h.workspace.placeComponent('anno_label', pt(3, 8));
    const clk = h.workspace.placeComponent('io_clock', pt(4, 4), {
      params: { halfPeriodTicks: 6 },
    });
    const gate = h.workspace.placeComponent('gate_not', pt(10, 4));
    const led = h.workspace.placeComponent('io_led', pt(16, 4));
    expect(box && lbl && clk && gate && led).toBeTruthy();
    if (!box || !lbl || !clk || !gate || !led) return;

    wirePinToPin(h, clk, 'out', gate, 'in');
    wirePinToPin(h, gate, 'out', led, 'in');

    // Resize box 3 times (via SE, NW, NE) and edit label text & fontSize
    h.workspace.updateComponentProps(box.id, { params: { width: 16, height: 8 } });
    h.workspace.updateComponentProps(box.id, {
      x: asGridX(1),
      y: asGridY(1),
      params: { width: 17, height: 9 },
    });
    h.workspace.updateComponentProps(box.id, {
      y: asGridY(2),
      params: { width: 18, height: 8 },
    });
    h.workspace.updateComponentProps(lbl.id, {
      label: 'Inverter Path',
      params: { fontSize: 'lg' },
    });

    // Run 15 ticks -> T = 15 (15/6 = 2 -> Low, rem = 3)
    await runWorkerTicksAndPoll(h, 15);
    expect(h.workspace.telemetry.tick).toBe(15n);
    assertComponentPinSignals(h.workspace, clk.id, { out: 0 });

    // Delete clk and box, advance 5 ticks -> T = 20 (20/6 = 3 -> High, rem = 4)
    h.workspace.deleteComponents([clk.id]);
    h.workspace.deleteComponents([box.id]);
    await runWorkerTicksAndPoll(h, 5);
    expect(h.workspace.telemetry.tick).toBe(20n);

    // Undo twice -> restores box (18x8) & clk (synced to T = 20 -> High!)
    expect(h.workspace.undo()).toBe(true);
    expect(h.workspace.undo()).toBe(true);
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();

    const restoredBox = h.workspace.activeProject.schematic.components.find((c) => c.id === box.id);
    expect(restoredBox?.params.width).toBe(18);
    expect(restoredBox?.params.height).toBe(8);
    assertComponentPinSignals(h.workspace, clk.id, { out: 1 });

    // Duplicate mixed selection [box, lbl, clk, gate] -> new clk syncs to High (1) at T = 20
    h.workspace.selectComponents([box.id, lbl.id, clk.id, gate.id]);
    const dupes = h.workspace.duplicateSelected();
    expect(dupes).toHaveLength(4);
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();

    const dupClk = dupes.find((c) => c.typeId === 'io_clock');
    expect(dupClk).toBeDefined();
    if (dupClk) {
      assertComponentPinSignals(h.workspace, dupClk.id, { out: 1 });
    }

    // Rotate mixed selection: annotations remain 0deg while clk & gate rotate 90deg
    h.workspace.rotateSelectedOrGhost(90);
    for (const c of h.workspace.activeProject.schematic.components) {
      if (c.typeId === 'anno_box' || c.typeId === 'anno_label') {
        expect(c.rotation).toBe(0);
      }
    }
    const rotatedDupGate = h.workspace.activeProject.schematic.components.find(
      (c) => c.id === dupes.find((d) => d.typeId === 'gate_not')?.id,
    );
    expect(rotatedDupGate?.rotation).toBe(90);

    // Step 4 ticks to T = 24 -> original clk and duplicated clk both toggle 1 -> 0 together
    await runWorkerTicksAndPoll(h, 4);
    expect(h.workspace.telemetry.tick).toBe(24n);
    assertComponentPinSignals(h.workspace, clk.id, { out: 0 });
    if (dupClk) {
      assertComponentPinSignals(h.workspace, dupClk.id, { out: 0 });
    }
  });
});
