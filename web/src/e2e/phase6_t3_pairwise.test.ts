import { Container } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type GridX,
  type GridY,
  type PlacedComponent,
  asGridX,
  asGridY,
  compileSchematic,
  createCustomIcRegistry,
  getComponentPinWorldPositions,
} from '../core';
import {
  SchematicScene,
  UNIT_PX,
  createRendererAssets,
  destroyRendererAssets,
  getComponentWorldBounds,
  hitTestCanvasPoint,
  marqueeSelect,
} from '../renderer';
import {
  type E2EWorkspaceHarness,
  assertAllWiresOrthogonal,
  assertComponentPinSignals,
  createE2EWorkspaceHarness,
  runWorkerTicksAndPoll,
} from './harness';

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
  const fromPin = getComponentPinWorldPositions(fromComp).find((p) => p.name === fromPinName);
  const toPin = getComponentPinWorldPositions(toComp).find((p) => p.name === toPinName);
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

interface DisplayNodeLike {
  readonly children?: readonly DisplayNodeLike[];
  readonly text?: string;
}

function walkDisplayTree(root: DisplayNodeLike, visit: (node: DisplayNodeLike) => void): void {
  visit(root);
  if (root.children !== undefined) {
    for (const child of root.children) {
      walkDisplayTree(child, visit);
    }
  }
}

function collectTexts(root: DisplayNodeLike): string[] {
  const texts: string[] = [];
  walkDisplayTree(root, (node) => {
    if (typeof node.text === 'string') {
      texts.push(node.text);
    }
  });
  return texts;
}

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

describe('Phase 6 Tier 3: Pairwise Cross-Feature Combinations (6 Tests)', () => {
  it('T3-P6-01 (F1 x F2): live io_clock added inside an anno_box at T = 15 (hollow click + clock sync + zero box sim effect)', async () => {
    const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
    const clkAnchor = h.workspace.placeComponent('io_clock', pt(0, 14), {
      params: { halfPeriodTicks: 10 },
    });
    const box = h.workspace.placeComponent('anno_box', pt(2, 2), {
      label: 'Clock Region',
      params: { width: 12, height: 8, lineStyle: 'dashed' },
    });
    const gateNot = h.workspace.placeComponent('gate_not', pt(8, 5));
    const led = h.workspace.placeComponent('io_led', pt(16, 5));
    expect(clkAnchor && box && gateNot && led).toBeTruthy();
    if (!clkAnchor || !box || !gateNot || !led) return;

    wirePinToPin(h, gateNot, 'out', led, 'in');

    // Step to T = 15 (clkAnchor is High with 5 ticks remaining until T = 20)
    await runWorkerTicksAndPoll(h, 15);
    expect(h.workspace.telemetry.tick).toBe(15n);
    assertComponentPinSignals(h.workspace, clkAnchor.id, { out: 1 });
    assertComponentPinSignals(h.workspace, gateNot.id, { out: 1 });
    assertComponentPinSignals(h.workspace, led.id, { in: 1 });

    // Confirm interior click inside anno_box at (5u, 6u) is hollow (returns null)
    const interiorHit = hitTestCanvasPoint(
      5 * UNIT_PX,
      6 * UNIT_PX,
      h.workspace.activeProject.schematic,
      1.0,
    );
    expect(interiorHit).toBeNull();

    // Live-place io_clock (H=10) inside anno_box at (4, 5) and wire to gateNot
    const clkInside = h.workspace.placeComponent('io_clock', pt(4, 5), {
      params: { halfPeriodTicks: 10 },
    });
    expect(clkInside).toBeTruthy();
    if (!clkInside) return;
    wirePinToPin(h, clkInside, 'out', gateNot, 'in');
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();

    // anno_box adds zero nodes/components to netlist; clkInside starts High (1) at T = 15
    const netlist = h.workspace.lastValidNetlist;
    expect(netlist).not.toBeNull();
    expect(netlist?.components.map((c) => c.typeId).sort()).toEqual([
      'gate_not',
      'io_clock',
      'io_clock',
      'io_led',
    ]);
    expect(h.workspace.getComponentPinNodes(box.id)).toBeUndefined();
    assertComponentPinSignals(h.workspace, clkInside.id, { out: 1 });

    // T = 16: gateNot propagates inverted High -> 0 -> led = 0
    await runWorkerTicksAndPoll(h, 1);
    assertComponentPinSignals(h.workspace, gateNot.id, { out: 0 });
    assertComponentPinSignals(h.workspace, led.id, { in: 0 });

    // T = 20 (4 more ticks): both clocks toggle 1 -> 0 simultaneously
    await runWorkerTicksAndPoll(h, 4);
    expect(h.workspace.telemetry.tick).toBe(20n);
    assertComponentPinSignals(h.workspace, clkAnchor.id, { out: 0 });
    assertComponentPinSignals(h.workspace, clkInside.id, { out: 0 });
  });

  it('T3-P6-02 (F1 x F3): anno_label overlapping io_clock wire & pin during live simulation', async () => {
    const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
    const clk1 = h.workspace.placeComponent('io_clock', pt(2, 4), {
      params: { halfPeriodTicks: 4 },
    });
    const led1 = h.workspace.placeComponent('io_led', pt(10, 4));
    expect(clk1 && led1).toBeTruthy();
    if (!clk1 || !led1) return;
    wirePinToPin(h, clk1, 'out', led1, 'in');

    const clk1OutPin = getComponentPinWorldPositions(clk1).find((p) => p.name === 'out');
    expect(clk1OutPin).toBeDefined();
    if (!clk1OutPin) return;

    // Place anno_label right over the output pin & wire path
    const lbl = h.workspace.placeComponent('anno_label', pt(clk1OutPin.x, clk1OutPin.y), {
      label: 'CLK_4_LINE',
      params: { fontSize: 'lg' },
    });
    expect(lbl).toBeTruthy();
    if (!lbl) return;

    const schematic = h.workspace.activeProject.schematic;
    // Pin wins over wire & anno_label
    const pinHit = hitTestCanvasPoint(
      clk1OutPin.x * UNIT_PX,
      clk1OutPin.y * UNIT_PX,
      schematic,
      1.0,
    );
    expect(pinHit?.kind).toBe('pin');

    // Wire midpoint wins over anno_label
    const wireHit = hitTestCanvasPoint(
      (clk1OutPin.x + 2) * UNIT_PX,
      clk1OutPin.y * UNIT_PX,
      schematic,
      1.0,
    );
    expect(wireHit?.kind).toBe('wire');

    // Portion of anno_label vertically clear of wire (y + 0.45u) hits anno_label
    const labelHit = hitTestCanvasPoint(
      (clk1OutPin.x + 1.5) * UNIT_PX,
      (clk1OutPin.y + 0.85) * UNIT_PX,
      schematic,
      1.0,
    );
    expect(labelHit?.kind).toBe('component');
    if (labelHit?.kind === 'component') {
      expect(labelHit.component.id).toBe(lbl.id);
    }

    // Run ticks 0..6: clk1 toggles 0 -> 1 at T = 4; live-add clk2 (H=4) at T = 6 -> High, toggles at T = 8
    await runWorkerTicksAndPoll(h, 4);
    assertComponentPinSignals(h.workspace, clk1.id, { out: 1 });
    assertComponentPinSignals(h.workspace, led1.id, { in: 1 });

    await runWorkerTicksAndPoll(h, 2);
    expect(h.workspace.telemetry.tick).toBe(6n);
    const clk2 = h.workspace.placeComponent('io_clock', pt(2, 10), {
      params: { halfPeriodTicks: 4 },
    });
    const led2 = h.workspace.placeComponent('io_led', pt(10, 10));
    expect(clk2 && led2).toBeTruthy();
    if (!clk2 || !led2) return;
    wirePinToPin(h, clk2, 'out', led2, 'in');
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();

    assertComponentPinSignals(h.workspace, clk2.id, { out: 1 });
    await runWorkerTicksAndPoll(h, 2);
    expect(h.workspace.telemetry.tick).toBe(8n);
    assertComponentPinSignals(h.workspace, clk1.id, { out: 0 });
    assertComponentPinSignals(h.workspace, clk2.id, { out: 0 });
  });

  it('T3-P6-03 (F2 x F3): anno_label overlapping anno_box header, layering, marquee, duplicate & rotate', async () => {
    const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
    const box = h.workspace.placeComponent('anno_box', pt(0, 0), {
      label: 'Stage 1',
      params: { width: 10, height: 8, lineStyle: 'dashed' },
    });
    const lbl = h.workspace.placeComponent('anno_label', pt(0, 0), {
      label: 'Sub-note',
      params: { fontSize: 'md' },
    });
    expect(box && lbl).toBeTruthy();
    if (!box || !lbl) return;

    // Layering check in SchematicScene
    const stage = new Container();
    const assets = createRendererAssets();
    activeAssets.push(assets);
    const scene = new SchematicScene(stage, assets);
    activeScenes.push(scene);
    scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 800, height: 600 });
    scene.syncState({
      components: h.workspace.activeProject.schematic.components,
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
    const backIdx = scene.worldContainer.children.indexOf(scene.annotationBackLayer);
    const labelIdx = scene.worldContainer.children.indexOf(scene.labelLayer);
    expect(backIdx).toBe(0);
    expect(labelIdx).toBe(4);
    expect(labelIdx).toBeGreaterThan(backIdx);
    expect(collectTexts(scene.annotationBackLayer)).toContain('Stage 1');
    expect(collectTexts(scene.labelLayer)).toContain('Sub-note');

    // Hit-test on overlapping top-left header area -> anno_label wins over anno_box header
    const hitOverlap = hitTestCanvasPoint(14, 12, h.workspace.activeProject.schematic, 1.0);
    expect(hitOverlap?.kind).toBe('component');
    if (hitOverlap?.kind === 'component') {
      expect(hitOverlap.component.id).toBe(lbl.id);
    }

    // Marquee covering top-left corner selects both anno_label and anno_box
    const marquee = marqueeSelect(
      { minX: -4, minY: -4, maxX: 40, maxY: 40 },
      h.workspace.activeProject.schematic,
    );
    expect(marquee.componentIds).toContain(box.id);
    expect(marquee.componentIds).toContain(lbl.id);

    // Duplicate offsets both by (+2, +2) with rotation 0; R leaves both at rotation 0
    h.workspace.selectComponents(marquee.componentIds);
    const dupes = h.workspace.duplicateSelected();
    expect(dupes).toHaveLength(2);
    for (const d of dupes) {
      expect(d.x).toBe(2);
      expect(d.y).toBe(2);
      expect(d.rotation).toBe(0);
    }
    h.workspace.rotateSelectedOrGhost(90);
    for (const c of h.workspace.activeProject.schematic.components) {
      expect(c.rotation).toBe(0);
    }
  });

  it('T3-P6-04 (F1 x F2 x F3): Custom IC containing io_clock + anno_box + anno_label instantiated at T = 9', async () => {
    const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
    const icBox = h.workspace.placeComponent('anno_box', pt(0, 0), {
      label: 'Internal Stage',
      params: { width: 12, height: 6, lineStyle: 'solid' },
    });
    const icLbl = h.workspace.placeComponent('anno_label', pt(2, 4), {
      label: 'Divided',
      params: { fontSize: 'sm' },
    });
    const icClk = h.workspace.placeComponent('io_clock', pt(1, 2), {
      params: { halfPeriodTicks: 6 },
    });
    const icNot = h.workspace.placeComponent('gate_not', pt(5, 2));
    const pOut = h.workspace.placeComponent('port_output', pt(9, 2), { label: 'CLK_INV' });
    expect(icBox && icLbl && icClk && icNot && pOut).toBeTruthy();
    if (!icBox || !icLbl || !icClk || !icNot || !pOut) return;

    wirePinToPin(h, icClk, 'out', icNot, 'in');
    wirePinToPin(h, icNot, 'out', pOut, 'in');

    h.workspace.setPackageIcName('ClockStage');
    expect(h.workspace.confirmPackageIc()).toBe(true);

    // Clear subcircuit draft components (keeping customIcs), reset to T = 0, and build root circuit
    h.workspace.deleteComponents(h.workspace.activeProject.schematic.components.map((c) => c.id));
    await h.workspace.reset();

    const refClk = h.workspace.placeComponent('io_clock', pt(0, 0), {
      params: { halfPeriodTicks: 6 },
    });
    expect(refClk).toBeTruthy();
    if (!refClk) return;

    await runWorkerTicksAndPoll(h, 9);
    expect(h.workspace.telemetry.tick).toBe(9n);
    assertComponentPinSignals(h.workspace, refClk.id, { out: 1 });

    // Place Custom IC instance at T = 9 -> internal io_clock syncs to High (1) with rem = 3
    const icInst = h.workspace.placeComponent('custom_clockstage', pt(4, 4));
    const led = h.workspace.placeComponent('io_led', pt(12, 4));
    expect(icInst && led).toBeTruthy();
    if (!icInst || !led) return;

    const icPin = getComponentPinWorldPositions(icInst, h.workspace.customIcRegistry).find(
      (p) => p.name === 'CLK_INV',
    );
    const ledPin = getComponentPinWorldPositions(led).find((p) => p.name === 'in');
    expect(icPin && ledPin).toBeTruthy();
    if (!icPin || !ledPin) return;
    h.workspace.commitWireRoute([
      { x: icPin.x, y: icPin.y },
      { x: ledPin.x, y: icPin.y },
      { x: ledPin.x, y: ledPin.y },
    ]);
    await h.workspace.waitForWorkerSync();

    // Compile check: annotations stripped, only refClk + icClk + icNot + led = 4 primitives
    const compiled = compileSchematic(h.workspace.activeProject.schematic, {
      netlistGeneration: 1,
      customIcs: h.workspace.customIcRegistry,
    });
    expect(compiled.ok).toBe(true);
    if (compiled.ok) {
      expect(compiled.primitiveCount).toBe(4);
      expect(compiled.netlist.components.map((c) => c.typeId)).not.toContain('anno_box');
      expect(compiled.netlist.components.map((c) => c.typeId)).not.toContain('anno_label');
    }

    // At T = 10: internal gate_not evaluates High -> 0 -> led = 0
    await runWorkerTicksAndPoll(h, 1);
    expect(h.workspace.telemetry.tick).toBe(10n);
    assertComponentPinSignals(h.workspace, led.id, { in: 0 });

    // At T = 12 (2 more ticks): internal io_clock toggles 1 -> 0 in sync with refClk; at T = 13 gate_not -> 1
    await runWorkerTicksAndPoll(h, 2);
    expect(h.workspace.telemetry.tick).toBe(12n);
    assertComponentPinSignals(h.workspace, refClk.id, { out: 0 });

    await runWorkerTicksAndPoll(h, 1);
    expect(h.workspace.telemetry.tick).toBe(13n);
    assertComponentPinSignals(h.workspace, led.id, { in: 1 });
  });

  it('T3-P6-05 (F2 x Rubber-Banding & Mixed Selection): marquee moves anno_box + enclosed gates, rotates only gates, and undoes', async () => {
    const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
    const box = h.workspace.placeComponent('anno_box', pt(0, 0), {
      label: 'Moveable',
      params: { width: 12, height: 8, lineStyle: 'dashed' },
    });
    const sw = h.workspace.placeComponent('io_switch', pt(2, 3));
    const gate = h.workspace.placeComponent('gate_not', pt(7, 3));
    const led = h.workspace.placeComponent('io_led', pt(16, 3));
    expect(box && sw && gate && led).toBeTruthy();
    if (!box || !sw || !gate || !led) return;

    wirePinToPin(h, sw, 'out', gate, 'in');
    wirePinToPin(h, gate, 'out', led, 'in');

    // Marquee spans left border of box + sw + gate (leaving led outside at x=16)
    const marquee = marqueeSelect(
      {
        minX: -10,
        minY: 1 * UNIT_PX,
        maxX: 11 * UNIT_PX,
        maxY: 7 * UNIT_PX,
      },
      h.workspace.activeProject.schematic,
    );
    expect(marquee.componentIds).toContain(box.id);
    expect(marquee.componentIds).toContain(sw.id);
    expect(marquee.componentIds).toContain(gate.id);
    expect(marquee.componentIds).not.toContain(led.id);

    h.workspace.moveComponentsWithRubberBand(marquee.componentIds, 2, 3);
    assertAllWiresOrthogonal(h.workspace.activeProject.schematic.wires);

    const movedBox = h.workspace.activeProject.schematic.components.find((c) => c.id === box.id);
    const movedSw = h.workspace.activeProject.schematic.components.find((c) => c.id === sw.id);
    const movedGate = h.workspace.activeProject.schematic.components.find((c) => c.id === gate.id);
    const staticLed = h.workspace.activeProject.schematic.components.find((c) => c.id === led.id);
    expect(movedBox?.x).toBe(2);
    expect(movedBox?.y).toBe(3);
    expect(movedSw?.x).toBe(4);
    expect(movedSw?.y).toBe(6);
    expect(movedGate?.x).toBe(9);
    expect(movedGate?.y).toBe(6);
    expect(staticLed?.x).toBe(16);
    expect(staticLed?.y).toBe(3);

    // Rotate mixed selection: sw & gate rotate 90deg, box stays 0deg
    h.workspace.selectComponents(marquee.componentIds);
    h.workspace.rotateSelectedOrGhost(90);
    expect(
      h.workspace.activeProject.schematic.components.find((c) => c.id === box.id)?.rotation,
    ).toBe(0);
    expect(
      h.workspace.activeProject.schematic.components.find((c) => c.id === sw.id)?.rotation,
    ).toBe(90);
    expect(
      h.workspace.activeProject.schematic.components.find((c) => c.id === gate.id)?.rotation,
    ).toBe(90);

    // Undo twice restores rotation and position
    expect(h.workspace.undo()).toBe(true);
    expect(
      h.workspace.activeProject.schematic.components.find((c) => c.id === gate.id)?.rotation,
    ).toBe(0);
    expect(h.workspace.undo()).toBe(true);
    expect(h.workspace.activeProject.schematic.components.find((c) => c.id === box.id)?.x).toBe(0);
    expect(h.workspace.activeProject.schematic.components.find((c) => c.id === sw.id)?.x).toBe(2);
  });

  it('T3-P6-06 (F1 x F2 x F3 x Persistence): full project round-trips via localStorage, IndexedDB, and .json bundle with clock reset parity', async () => {
    const h = await makeHarness({ manualStepping: true, autoStartPolling: false });
    const box = h.workspace.placeComponent('anno_box', pt(1, 1), {
      label: 'Sync Domain',
      params: { width: 14, height: 9, lineStyle: 'solid' },
    });
    const lbl = h.workspace.placeComponent('anno_label', pt(2, 8), {
      label: 'Clock Domain A',
      params: { fontSize: 'lg' },
    });
    const clk1 = h.workspace.placeComponent('io_clock', pt(3, 3), {
      params: { halfPeriodTicks: 5 },
    });
    const led1 = h.workspace.placeComponent('io_led', pt(8, 3));
    expect(box && lbl && clk1 && led1).toBeTruthy();
    if (!box || !lbl || !clk1 || !led1) return;
    wirePinToPin(h, clk1, 'out', led1, 'in');

    await runWorkerTicksAndPoll(h, 7);
    const clk2 = h.workspace.placeComponent('io_clock', pt(3, 6), {
      params: { halfPeriodTicks: 5 },
    });
    const led2 = h.workspace.placeComponent('io_led', pt(8, 6));
    expect(clk2 && led2).toBeTruthy();
    if (!clk2 || !led2) return;
    wirePinToPin(h, clk2, 'out', led2, 'in');
    await h.workspace.waitForWorkerSync();

    expect(await h.workspace.saveActiveProject('localstorage')).toBe(true);
    expect(await h.workspace.saveActiveProject('indexeddb')).toBe(true);
    const bundle = await h.workspace.exportProjectBundle();
    expect(bundle).not.toBeNull();
    if (!bundle) return;

    const hClean = await makeHarness({ manualStepping: true, autoStartPolling: false });
    await hClean.workspace.requestImportBundle(bundle.jsonText, 'indexeddb');
    await hClean.workspace.waitForWorkerSync();
    hClean.workspace.pollTelemetryNow();

    const restoredBox = hClean.workspace.activeProject.schematic.components.find(
      (c) => c.typeId === 'anno_box',
    );
    const restoredLbl = hClean.workspace.activeProject.schematic.components.find(
      (c) => c.typeId === 'anno_label',
    );
    const restoredClocks = hClean.workspace.activeProject.schematic.components.filter(
      (c) => c.typeId === 'io_clock',
    );
    expect(restoredBox?.params).toEqual({ width: 14, height: 9, lineStyle: 'solid' });
    expect(restoredBox?.rotation).toBe(0);
    expect(restoredLbl?.label).toBe('Clock Domain A');
    expect(restoredLbl?.params).toEqual({ fontSize: 'lg' });
    expect(restoredLbl?.rotation).toBe(0);
    expect(restoredClocks).toHaveLength(2);

    // Both imported clocks start at T=0 -> (0, 5) and toggle identically at T = 5, 10, 15
    expect(hClean.workspace.telemetry.tick).toBe(0n);
    for (const c of restoredClocks) {
      assertComponentPinSignals(hClean.workspace, c.id, { out: 0 });
    }

    await runWorkerTicksAndPoll(hClean, 5);
    expect(hClean.workspace.telemetry.tick).toBe(5n);
    for (const c of restoredClocks) {
      assertComponentPinSignals(hClean.workspace, c.id, { out: 1 });
    }

    await runWorkerTicksAndPoll(hClean, 5);
    expect(hClean.workspace.telemetry.tick).toBe(10n);
    for (const c of restoredClocks) {
      assertComponentPinSignals(hClean.workspace, c.id, { out: 0 });
    }

    await runWorkerTicksAndPoll(hClean, 5);
    expect(hClean.workspace.telemetry.tick).toBe(15n);
    for (const c of restoredClocks) {
      assertComponentPinSignals(hClean.workspace, c.id, { out: 1 });
    }
  });
});
