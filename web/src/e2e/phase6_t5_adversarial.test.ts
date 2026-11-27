import { Container, type Graphics, type Text } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  asComponentId,
  asGridX,
  asGridY,
  compileSchematic,
  createCustomIcRegistry,
  getComponentPinWorldPositions,
} from '../core';
import {
  RENDERER_ALPHAS,
  RENDERER_COLORS,
  SchematicScene,
  UNIT_PX,
  createCanvasInteractionController,
  createRendererAssets,
  destroyRendererAssets,
  getAnnotationResizeHandles,
  hitTestCanvasPoint,
} from '../renderer';
import { parseProjectDocument } from '../storage';
import partsPaletteRaw from '../ui/components/PartsPalette.svelte?raw';
import { parseAnnotationDimension } from '../ui/state/workspaceLogic';
import { MockSimBackend, createDefaultSimBackend } from '../worker';
import { createE2EWorkspaceHarness, runWorkerTicksAndPoll } from './harness';

const harnesses: Awaited<ReturnType<typeof createE2EWorkspaceHarness>>[] = [];
const scenes: SchematicScene[] = [];
const assetsList: ReturnType<typeof createRendererAssets>[] = [];

afterEach(() => {
  while (scenes.length) scenes.pop()?.destroy();
  while (assetsList.length) {
    const a = assetsList.pop();
    if (a) destroyRendererAssets(a);
  }
  while (harnesses.length) harnesses.pop()?.dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Phase 6 Tier-5: Clock Sync & Visual Annotations Adversarial Hardening', () => {
  it('T5-P6-01: pure-R and updateComponentProps({ rotation: 90 }) on anno_box/anno_label are clean no-ops with unchanged undo/isDirty', async () => {
    const h = await createE2EWorkspaceHarness({ manualStepping: true, autoStartPolling: false });
    harnesses.push(h);

    const box = h.workspace.placeComponent('anno_box', { x: asGridX(2), y: asGridY(2) });
    const lbl = h.workspace.placeComponent('anno_label', { x: asGridX(4), y: asGridY(10) });
    expect(box && lbl).toBeTruthy();
    if (!box || !lbl) return;

    await h.workspace.saveActiveProject('indexeddb');
    expect(h.workspace.isDirty).toBe(false);

    // Pure R key on anno_box -> no undo entry, isDirty remains false
    h.workspace.selectComponent(box.id);
    h.dispatchKeydown({ key: 'r', code: 'KeyR' });
    expect(h.workspace.isDirty).toBe(false);
    expect(
      h.workspace.activeProject.schematic.components.find((c) => c.id === box.id)?.rotation,
    ).toBe(0);

    // Direct updateComponentProps({ rotation: 90/180 }), missing component, & unchanged params -> no phantom undo
    h.workspace.updateComponentProps(box.id, { rotation: 90 });
    h.workspace.updateComponentProps(lbl.id, { rotation: 180 });
    h.workspace.updateComponentProps(box.id, { params: { width: 8 } });
    h.workspace.updateComponentProps(asComponentId(99999), { label: 'Ghost' });
    expect(h.workspace.isDirty).toBe(false);

    // Undo pops the original lbl placement, NOT a phantom no-op edit
    expect(h.workspace.undo()).toBe(true);
    expect(h.workspace.activeProject.schematic.components.some((c) => c.id === lbl.id)).toBe(false);
    expect(h.workspace.activeProject.schematic.components.some((c) => c.id === box.id)).toBe(true);
  });

  it('T5-P6-02: mixed-selection RotateComponentsCommand leaves annotations at 0 deg and undo restores only regular gates', async () => {
    const h = await createE2EWorkspaceHarness({ manualStepping: true, autoStartPolling: false });
    harnesses.push(h);

    const box = h.workspace.placeComponent('anno_box', { x: asGridX(0), y: asGridY(0) });
    const lbl = h.workspace.placeComponent('anno_label', { x: asGridX(2), y: asGridY(8) });
    const gate = h.workspace.placeComponent('gate_and', { x: asGridX(12), y: asGridY(4) });
    expect(box && lbl && gate).toBeTruthy();
    if (!box || !lbl || !gate) return;

    h.workspace.selectComponents([box.id, lbl.id, gate.id]);
    h.workspace.rotateSelectedOrGhost(90);

    const compsAfter = h.workspace.activeProject.schematic.components;
    expect(compsAfter.find((c) => c.id === box.id)?.rotation).toBe(0);
    expect(compsAfter.find((c) => c.id === lbl.id)?.rotation).toBe(0);
    expect(compsAfter.find((c) => c.id === gate.id)?.rotation).toBe(90);

    expect(h.workspace.undo()).toBe(true);
    expect(
      h.workspace.activeProject.schematic.components.find((c) => c.id === gate.id)?.rotation,
    ).toBe(0);
  });

  it('T5-P6-03: anno_box Graphics instructions differentiate solid vs dashed strokes, 0.25 fill alpha, and empty {} params fallback', () => {
    const stage = new Container();
    const assets = createRendererAssets();
    assetsList.push(assets);
    const scene = new SchematicScene(stage, assets);
    scenes.push(scene);
    scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 800, height: 600 });

    const dashedBox = {
      id: asComponentId(1),
      typeId: 'anno_box' as const,
      x: asGridX(0),
      y: asGridY(0),
      rotation: 0 as const,
      label: 'Dashed',
      params: { width: 8, height: 6, lineStyle: 'dashed' as const },
    };
    const solidBox = {
      id: asComponentId(2),
      typeId: 'anno_box' as const,
      x: asGridX(10),
      y: asGridY(0),
      rotation: 0 as const,
      label: 'Solid',
      params: { width: 8, height: 6, lineStyle: 'solid' as const },
    };
    const defaultBox = {
      id: asComponentId(3),
      typeId: 'anno_box' as const,
      x: asGridX(20),
      y: asGridY(0),
      rotation: 0 as const,
      label: '',
      params: {},
    };

    scene.syncState({
      components: [dashedBox, solidBox, defaultBox],
      wires: [],
      customIcs: createCustomIcRegistry(),
      selectedComponentIds: [solidBox.id],
      selectedWireIds: [],
      compileDiagnostics: [],
      componentNodes: new Map(),
      wireNodes: new Map(),
      junctionPoints: [],
      gridVisible: true,
    });

    const getGfx = (idx: number): Graphics =>
      ((scene.annotationBackLayer.children[idx] as Container).children[0] as Container)
        .children[0] as Graphics;
    const dashedGfx = getGfx(0);
    const solidGfx = getGfx(1);
    const defaultGfx = getGfx(2);

    type FillInstr = { action: string; data: { style: { color: number; alpha: number } } };
    type StrokeInstr = {
      action: string;
      data: { style: { color: number }; path: { instructions: Array<{ action: string }> } };
    };

    const dashedFill = dashedGfx.context.instructions.find((i) => i.action === 'fill') as FillInstr;
    const solidFill = solidGfx.context.instructions.find((i) => i.action === 'fill') as FillInstr;
    const dashedStroke = dashedGfx.context.instructions.find(
      (i) => i.action === 'stroke',
    ) as StrokeInstr;
    const solidStroke = solidGfx.context.instructions.find(
      (i) => i.action === 'stroke',
    ) as StrokeInstr;
    const defaultStroke = defaultGfx.context.instructions.find(
      (i) => i.action === 'stroke',
    ) as StrokeInstr;

    expect(dashedFill.data.style.alpha).toBe(0.25);
    expect(dashedFill.data.style.color).toBe(RENDERER_COLORS.annoBoxFill);
    expect(solidFill.data.style.alpha).toBe(RENDERER_ALPHAS.annoBoxFill);

    const dashedActions = dashedStroke.data.path.instructions.map((i) => i.action);
    const solidActions = solidStroke.data.path.instructions.map((i) => i.action);
    const defaultActions = defaultStroke.data.path.instructions.map((i) => i.action);

    expect(dashedActions).toContain('moveTo');
    expect(dashedActions).toContain('lineTo');
    expect(dashedActions.filter((a) => a === 'arc')).toHaveLength(4);
    expect(solidActions).toContain('roundRect');
    expect(solidActions).not.toContain('lineTo');
    expect(solidStroke.data.style.color).toBe(RENDERER_COLORS.accentBright);
    expect(dashedActions.length).toBeGreaterThan(solidActions.length);
    // Empty params {} defaults to dashed
    expect(defaultActions.filter((a) => a === 'arc')).toHaveLength(4);
  });

  it('T5-P6-04: anno_label Text.style.fontSize (12/14/18px), #e6edf3 tint, < 0.35 LOD threshold, placeholder, and live rebuild', () => {
    const stage = new Container();
    const assets = createRendererAssets();
    assetsList.push(assets);
    const scene = new SchematicScene(stage, assets);
    scenes.push(scene);
    scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 800, height: 600 });

    const lblSm = {
      id: asComponentId(1),
      typeId: 'anno_label' as const,
      x: asGridX(0),
      y: asGridY(0),
      rotation: 0 as const,
      label: 'Sm',
      params: { fontSize: 'sm' as const },
    };
    const lblMd = {
      id: asComponentId(2),
      typeId: 'anno_label' as const,
      x: asGridX(0),
      y: asGridY(2),
      rotation: 0 as const,
      label: 'Md',
      params: { fontSize: 'md' as const },
    };
    const lblLg = {
      id: asComponentId(3),
      typeId: 'anno_label' as const,
      x: asGridX(0),
      y: asGridY(4),
      rotation: 0 as const,
      label: 'Lg',
      params: { fontSize: 'lg' as const },
    };
    const lblEmpty = {
      id: asComponentId(4),
      typeId: 'anno_label' as const,
      x: asGridX(0),
      y: asGridY(6),
      rotation: 0 as const,
      label: '',
      params: { fontSize: 'sm' as const },
    };

    scene.syncState({
      components: [lblSm, lblMd, lblLg, lblEmpty],
      wires: [],
      customIcs: createCustomIcRegistry(),
      selectedComponentIds: [lblLg.id, lblEmpty.id],
      selectedWireIds: [],
      compileDiagnostics: [],
      componentNodes: new Map(),
      wireNodes: new Map(),
      junctionPoints: [],
      gridVisible: true,
    });

    const tSm = (scene.labelLayer.children[0] as Container).children[0] as Text;
    const tMd = (scene.labelLayer.children[1] as Container).children[0] as Text;
    const tLg = (scene.labelLayer.children[2] as Container).children[0] as Text;
    const tEmpty = (scene.labelLayer.children[3] as Container).children[0] as Text;

    expect(tSm.style.fontSize).toBe(12);
    expect(tMd.style.fontSize).toBe(14);
    expect(tLg.style.fontSize).toBe(18);
    expect(tSm.tint).toBe(0xe6edf3);
    expect(tMd.tint).toBe(RENDERER_COLORS.annoLabelDefault);
    expect(tLg.tint).toBe(RENDERER_COLORS.annoLabelSelected);
    expect(tEmpty.text).toBe('[Empty Label]');
    expect(tEmpty.tint).toBe(RENDERER_COLORS.annoLabelPlaceholder);
    expect(tEmpty.alpha).toBe(RENDERER_ALPHAS.annoLabelPlaceholder);

    scene.setCamera({ panX: 0, panY: 0, zoom: 0.34 }, { width: 800, height: 600 });
    expect(tSm.visible).toBe(false);
    expect(tMd.visible).toBe(false);
    expect(tLg.visible).toBe(true);

    scene.setCamera({ panX: 0, panY: 0, zoom: 0.35 }, { width: 800, height: 600 });
    expect(tSm.visible).toBe(true);
    expect(tMd.visible).toBe(true);

    // Live update empty -> populated lg unselected, and verify unselected empty omits Text
    scene.syncState({
      components: [
        { ...lblEmpty, label: 'Updated', params: { fontSize: 'lg' as const } },
        { ...lblSm, label: '' },
      ],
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
    const tUpdated = (scene.labelLayer.children[0] as Container).children[0] as Text;
    expect(tUpdated.text).toBe('Updated');
    expect(tUpdated.tint).toBe(RENDERER_COLORS.annoLabelDefault);
    expect(tUpdated.style.fontSize).toBe(18);
    expect((scene.labelLayer.children[1] as Container).children).toHaveLength(0);
  });

  it('T5-P6-05: PartsPalette CATEGORIES ordering puts Annotations at index 8 before Custom ICs, and parseAnnotationDimension validates 2..100', () => {
    const match = partsPaletteRaw.match(
      /const CATEGORIES:\s*readonly PaletteCategory\[\]\s*=\s*\[([\s\S]*?)\];/,
    );
    expect(match).not.toBeNull();
    const block = match?.[1];
    expect(block).toBeDefined();
    if (block === undefined) return;
    const categories = Array.from(block.matchAll(/'([^']+)'/g)).map((m) => m[1]);
    expect(categories).toEqual([
      'Logic Gates',
      'Multiplexers',
      'Sequential',
      'Memory',
      'Arithmetic',
      'Inputs & Sources',
      'Indicators & Displays',
      'Subcircuit Ports',
      'Annotations',
      'Custom ICs',
    ]);
    expect(categories.indexOf('Annotations')).toBe(8);
    expect(categories.indexOf('Custom ICs')).toBe(9);

    expect(parseAnnotationDimension('2')).toBe(2);
    expect(parseAnnotationDimension(' 100 ')).toBe(100);
    expect(parseAnnotationDimension('1')).toBeNull();
    expect(parseAnnotationDimension('101')).toBeNull();
    expect(parseAnnotationDimension('8.5')).toBeNull();
    expect(parseAnnotationDimension('-4')).toBeNull();
    expect(parseAnnotationDimension('')).toBeNull();
  });

  it('T5-P6-06: WorkspaceLogic.stepClockEdge() after live clock insertion & border drag/resize/inversion at zoom!=1, pan!=0', async () => {
    const h = await createE2EWorkspaceHarness({ manualStepping: true, autoStartPolling: false });
    harnesses.push(h);

    expect(await h.workspace.stepClockEdge()).toEqual({
      stepOutcome: 'no_clocks',
      ticksAdvanced: 0n,
    });
    expect(h.workspace.statusNotice?.text).toBe('Edge: no clocks');

    h.workspace.placeComponent('io_switch', { x: asGridX(0), y: asGridY(0) });
    await runWorkerTicksAndPoll(h, 13);

    const clk = h.workspace.placeComponent(
      'io_clock',
      { x: asGridX(0), y: asGridY(4) },
      { params: { halfPeriodTicks: 10 } },
    );
    expect(clk).toBeTruthy();
    if (!clk) return;
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();
    expect(h.workspace.getComponentPinStates(clk.id).out).toBe(1);

    const edgeRes = await h.workspace.stepClockEdge();
    expect(edgeRes).toEqual({ stepOutcome: 'clock_edge_reached', ticksAdvanced: 7n });
    expect(h.workspace.telemetry.tick).toBe(20n);
    expect(h.workspace.statusNotice).toBeNull();
    expect(h.workspace.getComponentPinStates(clk.id).out).toBe(0);

    // Zoomed/panned CanvasInteractionController border drag, NW resize, and inversion clamp
    const box = h.workspace.placeComponent(
      'anno_box',
      { x: asGridX(4), y: asGridY(4) },
      { params: { width: 8, height: 6, lineStyle: 'dashed' } },
    );
    expect(box).toBeTruthy();
    if (!box) return;

    const camera = { panX: 120, panY: -60, zoom: 1.5 };
    const toScreen = (wx: number, wy: number) => ({
      x: wx * camera.zoom + camera.panX,
      y: wy * camera.zoom + camera.panY,
    });
    const ctrl = createCanvasInteractionController({
      schematic: h.workspace.activeProject.schematic,
      customIcs: h.workspace.customIcRegistry,
      selectedComponentIds: [box.id],
      selectedWireIds: [],
      camera,
      viewport: { width: 1000, height: 700 },
      toolMode: 'select',
      armedComponentTypeId: null,
      ghostRotation: 0,
      snapToGrid: true,
      readOnly: false,
    });

    const borderStart = toScreen(8 * UNIT_PX, 4 * UNIT_PX);
    const borderEnd = toScreen(10 * UNIT_PX, 3 * UNIT_PX);
    ctrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: borderStart.x,
      screenY: borderStart.y,
    });
    ctrl.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: borderEnd.x,
      screenY: borderEnd.y,
    });
    expect(
      ctrl.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: borderEnd.x,
        screenY: borderEnd.y,
      }),
    ).toEqual([{ type: 'move-components-rubberband', componentIds: [box.id], dx: 2, dy: -1 }]);

    const nw = getAnnotationResizeHandles(box).find((item) => item.corner === 'nw');
    expect(nw).toBeDefined();
    if (nw === undefined) return;
    const nwStart = toScreen(nw.x, nw.y);
    const nwEnd = toScreen(nw.x - 1 * UNIT_PX, nw.y - 2 * UNIT_PX);
    ctrl.handlePointerDown({ pointerId: 2, button: 0, screenX: nwStart.x, screenY: nwStart.y });
    ctrl.handlePointerMove({ pointerId: 2, button: 0, screenX: nwEnd.x, screenY: nwEnd.y });
    expect(
      ctrl.handlePointerUp({ pointerId: 2, button: 0, screenX: nwEnd.x, screenY: nwEnd.y }),
    ).toEqual([
      {
        type: 'resize-annotation-box',
        componentId: box.id,
        x: asGridX(3),
        y: asGridY(2),
        width: 9,
        height: 8,
      },
    ]);

    // Drag NW past SE corner (12, 10) -> clamps to min 2x2 anchored at (10, 8)
    const invertEnd = toScreen(16 * UNIT_PX, 16 * UNIT_PX);
    ctrl.handlePointerDown({ pointerId: 3, button: 0, screenX: nwStart.x, screenY: nwStart.y });
    ctrl.handlePointerMove({ pointerId: 3, button: 0, screenX: invertEnd.x, screenY: invertEnd.y });
    expect(
      ctrl.handlePointerUp({ pointerId: 3, button: 0, screenX: invertEnd.x, screenY: invertEnd.y }),
    ).toEqual([
      {
        type: 'resize-annotation-box',
        componentId: box.id,
        x: asGridX(10),
        y: asGridY(8),
        width: 2,
        height: 2,
      },
    ]);
    ctrl.dispose();
  });

  it('T5-P6-07: Nested Custom IC (Outer -> Inner -> io_clock + anno_box) delete/advance/undo re-sync & duplicateSelected', async () => {
    const h = await createE2EWorkspaceHarness({ manualStepping: true, autoStartPolling: false });
    harnesses.push(h);

    const innerBox = h.workspace.placeComponent('anno_box', { x: asGridX(0), y: asGridY(0) });
    const innerClk = h.workspace.placeComponent(
      'io_clock',
      { x: asGridX(1), y: asGridY(2) },
      { params: { halfPeriodTicks: 6 } },
    );
    const innerOut = h.workspace.placeComponent(
      'port_output',
      { x: asGridX(5), y: asGridY(2) },
      { label: 'Y' },
    );
    expect(innerBox && innerClk && innerOut).toBeTruthy();
    if (!innerBox || !innerClk || !innerOut) return;
    const clkPin = getComponentPinWorldPositions(innerClk)[0];
    const outPin = getComponentPinWorldPositions(innerOut)[0];
    expect(clkPin && outPin).toBeTruthy();
    if (!clkPin || !outPin) return;
    h.workspace.commitWireRoute([
      { x: clkPin.x, y: clkPin.y },
      { x: outPin.x, y: outPin.y },
    ]);
    h.workspace.setPackageIcName('InnerClk');
    expect(h.workspace.confirmPackageIc()).toBe(true);

    h.workspace.deleteComponents(h.workspace.activeProject.schematic.components.map((c) => c.id));
    const outerInner = h.workspace.placeComponent('custom_innerclk', {
      x: asGridX(4),
      y: asGridY(2),
    });
    const outerOut = h.workspace.placeComponent(
      'port_output',
      { x: asGridX(10), y: asGridY(2) },
      { label: 'OUT' },
    );
    expect(outerInner && outerOut).toBeTruthy();
    if (!outerInner || !outerOut) return;
    const oInPin = getComponentPinWorldPositions(outerInner, h.workspace.customIcRegistry)[0];
    const oOutPin = getComponentPinWorldPositions(outerOut)[0];
    expect(oInPin && oOutPin).toBeTruthy();
    if (!oInPin || !oOutPin) return;
    h.workspace.commitWireRoute([
      { x: oInPin.x, y: oInPin.y },
      { x: oOutPin.x, y: oOutPin.y },
    ]);
    h.workspace.setPackageIcName('OuterClk');
    expect(h.workspace.confirmPackageIc()).toBe(true);

    h.workspace.deleteComponents(h.workspace.activeProject.schematic.components.map((c) => c.id));
    await h.workspace.reset();

    await runWorkerTicksAndPoll(h, 9);
    const outerInst = h.workspace.placeComponent('custom_outerclk', {
      x: asGridX(2),
      y: asGridY(2),
    });
    expect(outerInst).toBeTruthy();
    if (!outerInst) return;
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();
    expect(h.workspace.getComponentPinStates(outerInst.id).OUT).toBe(1);

    h.workspace.deleteComponents([outerInst.id]);
    await runWorkerTicksAndPoll(h, 5);
    expect(h.workspace.telemetry.tick).toBe(14n);
    expect(h.workspace.undo()).toBe(true);
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();
    expect(h.workspace.getComponentPinStates(outerInst.id).OUT).toBe(0);

    h.workspace.selectComponent(outerInst.id);
    const dupes = h.workspace.duplicateSelected();
    expect(dupes).toHaveLength(1);
    const dupe = dupes[0];
    expect(dupe).toBeDefined();
    if (dupe === undefined) return;
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();
    expect(h.workspace.getComponentPinStates(dupe.id).OUT).toBe(0);

    await runWorkerTicksAndPoll(h, 4);
    expect(h.workspace.telemetry.tick).toBe(18n);
    expect(h.workspace.getComponentPinStates(outerInst.id).OUT).toBe(1);
    expect(h.workspace.getComponentPinStates(dupe.id).OUT).toBe(1);
  });

  it('T5-P6-08: hitTestCanvasPoint gives selected resize-handle priority over overlapping pin, and negative-coord resize undo/redo + duplicate', async () => {
    const h = await createE2EWorkspaceHarness({ manualStepping: true, autoStartPolling: false });
    harnesses.push(h);

    const gate = {
      id: asComponentId(2),
      typeId: 'gate_and' as const,
      x: asGridX(4),
      y: asGridY(3),
      rotation: 0 as const,
      label: '',
      params: {},
    };
    const gatePin = getComponentPinWorldPositions(gate)[0];
    expect(gatePin).toBeDefined();
    if (gatePin === undefined) return;
    const boxAtPin = {
      id: asComponentId(1),
      typeId: 'anno_box' as const,
      x: asGridX(gatePin.x),
      y: asGridY(gatePin.y),
      rotation: 0 as const,
      label: '',
      params: { width: 4, height: 4, lineStyle: 'dashed' as const },
    };
    const nwHandle = getAnnotationResizeHandles(boxAtPin).find((item) => item.corner === 'nw');
    expect(nwHandle).toBeDefined();
    if (nwHandle === undefined) return;

    expect(
      hitTestCanvasPoint(
        nwHandle.x,
        nwHandle.y,
        { components: [boxAtPin, gate], wires: [] },
        1.0,
        createCustomIcRegistry(),
        {
          selectedComponentIds: [boxAtPin.id],
        },
      ),
    ).toMatchObject({ kind: 'resize-handle', component: { id: boxAtPin.id }, corner: 'nw' });

    expect(
      hitTestCanvasPoint(
        nwHandle.x,
        nwHandle.y,
        { components: [boxAtPin, gate], wires: [] },
        1.0,
        createCustomIcRegistry(),
        {
          selectedComponentIds: [],
        },
      )?.kind,
    ).toBe('pin');

    const negBox = h.workspace.placeComponent(
      'anno_box',
      { x: asGridX(-4), y: asGridY(-3) },
      { params: { width: 8, height: 6, lineStyle: 'solid' } },
    );
    expect(negBox).toBeTruthy();
    if (!negBox) return;
    h.workspace.updateComponentProps(negBox.id, {
      x: asGridX(-6),
      y: asGridY(-5),
      params: { width: 10, height: 8 },
    });
    expect(h.workspace.undo()).toBe(true);
    expect(
      h.workspace.activeProject.schematic.components.find((c) => c.id === negBox.id),
    ).toMatchObject({
      x: -4,
      y: -3,
      params: { width: 8, height: 6, lineStyle: 'solid' },
    });
    expect(h.workspace.redo()).toBe(true);
    h.workspace.selectComponent(negBox.id);
    const dupes = h.workspace.duplicateSelected();
    expect(dupes[0]?.params).toEqual({ width: 10, height: 8, lineStyle: 'solid' });
  });

  it('T5-P6-09: Number.MAX_SAFE_INTEGER halfPeriodTicks Wasm/Mock parity past 2^53 & codec empty-params/customIcs annotation validation', async () => {
    const compiled = compileSchematic(
      {
        components: [
          {
            id: asComponentId(1),
            typeId: 'io_clock',
            x: asGridX(0),
            y: asGridY(0),
            rotation: 0,
            label: 'CLK',
            params: { halfPeriodTicks: Number.MAX_SAFE_INTEGER },
          },
        ],
        wires: [],
      },
      { netlistGeneration: 1, customIcs: createCustomIcRegistry() },
    );
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const outNode = compiled.componentNodes.get(asComponentId(1))?.out;
    expect(outNode).toBeDefined();
    if (outNode === undefined) return;

    const wasm = await createDefaultSimBackend();
    const mock = new MockSimBackend();
    try {
      const json = JSON.stringify(compiled.netlist);
      expect(wasm.loadNetlist(json, 'coldReset', [], 4096)).toEqual({ ok: true });
      expect(mock.loadNetlist(json, 'coldReset', [], 4096)).toEqual({ ok: true });

      const half = BigInt(Number.MAX_SAFE_INTEGER);
      expect(wasm.stepClockEdge(5n)).toEqual({
        stepOutcome: 'clock_edge_reached',
        ticksAdvanced: half,
      });
      expect(mock.stepClockEdge(5n)).toEqual({
        stepOutcome: 'clock_edge_reached',
        ticksAdvanced: half,
      });
      expect(wasm.getCurrentTick()).toBe(half);
      expect(mock.getCurrentTick()).toBe(half);

      expect(wasm.stepClockEdge(5n)).toEqual({
        stepOutcome: 'clock_edge_reached',
        ticksAdvanced: half,
      });
      expect(mock.stepClockEdge(5n)).toEqual({
        stepOutcome: 'clock_edge_reached',
        ticksAdvanced: half,
      });
      expect(wasm.getCurrentTick()).toBe(half * 2n);
      expect(mock.getCurrentTick()).toBe(half * 2n);

      const wasmNodes = new Uint8Array(wasm.getNodeCount());
      const mockNodes = new Uint8Array(mock.getNodeCount());
      wasm.copyNodeStatesTo(wasmNodes);
      mock.copyNodeStatesTo(mockNodes);
      expect(wasmNodes[outNode]).toBe(0);
      expect(mockNodes[outNode]).toBe(0);
    } finally {
      wasm.dispose?.();
    }

    const parsedEmptyAnno = parseProjectDocument({
      schemaVersion: 1,
      id: 'empty-anno-params',
      title: 'Empty Anno Params',
      schematic: {
        components: [
          { id: 1, typeId: 'anno_box', x: 0, y: 0, rotation: 0, label: 'Box', params: {} },
          { id: 2, typeId: 'anno_label', x: 2, y: 8, rotation: 0, label: 'Note', params: {} },
        ],
        wires: [],
      },
      customIcs: [],
      createdAt: '2026-11-25T00:00:00Z',
      updatedAt: '2026-11-25T00:00:00Z',
    });
    expect(parsedEmptyAnno.schematic.components[0]?.params).toEqual({});
    expect(parsedEmptyAnno.schematic.components[1]?.params).toEqual({});

    expect(() =>
      parseProjectDocument({
        schemaVersion: 1,
        id: 'bad-ic',
        title: 'Bad IC',
        schematic: { components: [], wires: [] },
        customIcs: [
          {
            id: 'ic1',
            name: 'Bad',
            ports: [{ name: 'Y', direction: 'output', side: 'right', order: 0 }],
            schematic: {
              components: [
                {
                  id: 1,
                  typeId: 'anno_box',
                  x: 0,
                  y: 0,
                  rotation: 90,
                  label: '',
                  params: { width: 8, height: 6, lineStyle: 'dashed' },
                },
              ],
              wires: [],
            },
          },
        ],
        createdAt: '2026-11-25T00:00:00Z',
        updatedAt: '2026-11-25T00:00:00Z',
      }),
    ).toThrow();
  });
});
