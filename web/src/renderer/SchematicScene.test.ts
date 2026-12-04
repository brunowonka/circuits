import { BufferImageSource, Container, Graphics, Sprite, Text, TextStyle } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';
import {
  type CompilerDiagnostic,
  type ComponentId,
  type CustomComponentTypeId,
  type NodeId,
  type PlacedComponent,
  type SubcircuitDefinition,
  type WireId,
  type WireSegment,
  asComponentId,
  asGridX,
  asGridY,
  asNodeId,
  asSubcircuitId,
  asWireId,
  createCustomIcRegistry,
} from '../core';
import {
  SchematicScene,
  computeGridLod,
  diffIdKeys,
  resolveSignalLevel,
  resolveWireVisualState,
} from './SchematicScene';
import { createRendererAssets, destroyRendererAssets } from './assets';
import { RENDERER_ALPHAS, RENDERER_COLORS, RENDERER_LED_COLORS } from './theme';

function makeComp(
  id: number,
  typeId: PlacedComponent['typeId'],
  x: number,
  y: number,
  options: {
    readonly rotation?: PlacedComponent['rotation'];
    readonly label?: string;
    readonly params?: PlacedComponent['params'];
  } = {},
): PlacedComponent {
  return {
    id: asComponentId(id),
    typeId,
    x: asGridX(x),
    y: asGridY(y),
    rotation: options.rotation ?? 0,
    label: options.label ?? '',
    params: options.params ?? {},
  };
}

function makeWire(id: string, x1: number, y1: number, x2: number, y2: number): WireSegment {
  return {
    id: asWireId(id),
    x1: asGridX(x1),
    y1: asGridY(y1),
    x2: asGridX(x2),
    y2: asGridY(y2),
    bitWidth: 1,
  };
}

describe('SchematicScene.ts', () => {
  it('computes grid LOD, signal levels, wire visual states, and diff keys cleanly', () => {
    expect(computeGridLod(1.0, false)).toMatchObject({
      showGrid: false,
      showMinorDots: false,
      minorDotAlpha: 0,
      showMajorLines: false,
      majorGridStepUnits: 5,
      majorLineAlpha: 0,
    });
    expect(computeGridLod(0.75, true)).toMatchObject({
      showGrid: true,
      showMinorDots: true,
      minorDotAlpha: 0.75,
      showMajorLines: true,
      majorGridStepUnits: 5,
      majorLineAlpha: RENDERER_ALPHAS.gridMajorLine,
      showMicroLabels: true,
      showPinDots: true,
      showUnselectedPrimaryLabels: true,
    });
    expect(computeGridLod(0.4, true)).toMatchObject({
      showMinorDots: false,
      majorGridStepUnits: 5,
      majorLineAlpha: RENDERER_ALPHAS.gridMajorLine,
      showMicroLabels: false,
      showPinDots: false,
      showUnselectedPrimaryLabels: true,
    });
    expect(computeGridLod(0.3, true)).toMatchObject({
      majorGridStepUnits: 5,
      majorLineAlpha: RENDERER_ALPHAS.gridMajorLine,
      showUnselectedPrimaryLabels: false,
    });
    expect(computeGridLod(0.25, true)).toMatchObject({
      majorGridStepUnits: 5,
      majorLineAlpha: 0.85,
    });
    expect(computeGridLod(0.249, true)).toMatchObject({
      majorGridStepUnits: 5,
      majorLineAlpha: 0.55,
    });
    expect(computeGridLod(0.2, true)).toMatchObject({
      majorGridStepUnits: 5,
      majorLineAlpha: 0.55,
    });
    expect(computeGridLod(0.199, true)).toMatchObject({
      majorGridStepUnits: 25,
      majorLineAlpha: 0.55,
    });
    expect(computeGridLod(0.04, true)).toMatchObject({
      majorGridStepUnits: 25,
      majorLineAlpha: 0.55,
    });
    expect(computeGridLod(0.039, true)).toMatchObject({
      majorGridStepUnits: 125,
      majorLineAlpha: 0.4,
    });
    expect(computeGridLod(0.01, true)).toMatchObject({
      majorGridStepUnits: 125,
      majorLineAlpha: 0.4,
    });

    const states = new Uint8Array([0, 1, 0]);
    expect(resolveSignalLevel(asNodeId(1), states, 2)).toBe(1);
    expect(resolveSignalLevel(asNodeId(2), states, 2)).toBeNull();
    expect(resolveSignalLevel(asNodeId(0), states, 2, 1)).toBe(1);

    const highWire = resolveWireVisualState(asNodeId(1), states, 2, false, false, false, 1.0);
    expect(highWire.coreTint).toBe(RENDERER_COLORS.signalHigh);
    expect(highWire.coreWidthPx).toBe(3);

    const contendedWire = resolveWireVisualState(asNodeId(0), states, 2, false, false, true, 0.25);
    expect(contendedWire.coreTint).toBe(RENDERER_COLORS.dangerBright);
    expect(contendedWire.coreWidthPx * 0.25).toBeGreaterThanOrEqual(1.25);

    const diff = diffIdKeys(['a', 'b', 'c'], ['b', 'd']);
    expect(diff.toRemove).toEqual(['a', 'c']);
    expect(diff.nextSet.has('d')).toBe(true);
  });

  it('builds 6-layer hierarchy, incrementally diffs without destroying shared assets, and updates live signals with culling', () => {
    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);

    expect(stage.children).toHaveLength(3); // gridLayer + worldContainer + pinnedHudLayer
    expect(scene.worldContainer.children).toHaveLength(6); // annotationBack, wire, junction, component, label, overlay
    expect(scene.overlayLayer.children).toHaveLength(4); // contention, selectionOverlay, selectionHandles, interactiveOverlay

    const customDef: SubcircuitDefinition = {
      id: asSubcircuitId('ic-1'),
      typeId: 'custom_buf' as CustomComponentTypeId,
      name: 'BUF',
      inputs: [
        {
          name: 'in',
          direction: 'input',
          x: asGridX(0),
          y: asGridY(0),
          bitWidth: 1,
        },
      ],
      outputs: [
        {
          name: 'out',
          direction: 'output',
          x: asGridX(4),
          y: asGridY(0),
          bitWidth: 1,
        },
      ],
      schematic: { components: [], wires: [] },
      updatedAt: '2026-01-01T00:00:00Z',
    };
    const customIcs = createCustomIcRegistry([customDef]);

    const sw = makeComp(1, 'io_switch', 2, 2, {
      label: 'SW1',
      params: { defaultState: 0 },
    });
    const ledOnScreen = makeComp(2, 'io_led', 6, 2, {
      label: 'LED1',
      params: { color: 'green' },
    });
    const ledOffScreen = makeComp(3, 'io_led', 200, 200, {
      label: 'FAR',
      params: { color: 'red' },
    });
    const portEmpty = makeComp(4, 'port_input', 2, 6, { label: '' });
    const clock = makeComp(5, 'io_clock', 2, 10, {
      params: { halfPeriodTicks: 5 },
    });
    const custom = makeComp(6, 'custom_buf' as CustomComponentTypeId, 10, 10, {
      label: 'U1',
    });
    const unknown = makeComp(7, 'unknown_part_v99' as PlacedComponent['typeId'], 16, 10);

    const w1 = makeWire('w1', 4, 3, 6, 3);
    const wFar = makeWire('w_far', 190, 201, 200, 201);

    const componentNodes = new Map<ComponentId, Readonly<Record<string, NodeId>>>([
      [sw.id, { out: asNodeId(0) }],
      [ledOnScreen.id, { in: asNodeId(0) }],
      [ledOffScreen.id, { in: asNodeId(1) }],
      [clock.id, { out: asNodeId(2) }],
    ]);
    const wireNodes = new Map<WireId, NodeId>([
      [w1.id, asNodeId(0)],
      [wFar.id, asNodeId(1)],
    ]);

    scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 800, height: 600 });
    scene.syncState({
      components: [sw, ledOnScreen, ledOffScreen, portEmpty, clock, custom, unknown],
      wires: [w1, wFar],
      customIcs,
      selectedComponentIds: [ledOnScreen.id],
      selectedWireIds: [],
      compileDiagnostics: [],
      componentNodes,
      wireNodes,
      junctionPoints: [{ x: 5, y: 3, nodeId: asNodeId(0) }],
      gridVisible: true,
    });

    expect(scene.getComponentCount()).toBe(7);
    expect(scene.getWireCount()).toBe(2);
    expect(scene.getJunctionCount()).toBe(1);

    // Live signal update: node 0 = 1, node 1 = 1 (off-screen!), node 2 = 1
    const nodeStates = new Uint8Array([1, 1, 1]);
    scene.updateLiveSignals(nodeStates, 3, new Set(), () => undefined);

    // Off-screen wire & LED are culled -> remain at initial default Low/Unlit state
    const farWireContainer = scene.wireLayer.children[1];
    expect(farWireContainer?.children[1]?.tint).toBe(RENDERER_COLORS.signalLow);

    // On-screen wire & green LED illuminated
    const nearWireContainer = scene.wireLayer.children[0];
    expect(nearWireContainer?.children[1]?.tint).toBe(RENDERER_COLORS.signalHigh);

    const onScreenLedBody = scene.componentLayer.children[1]?.children[0];
    // bezel (0), lens (1), specular (2), halo (3)
    expect(onScreenLedBody?.children[1]?.tint).toBe(RENDERER_LED_COLORS.green.lit);
    expect(onScreenLedBody?.children[3]?.alpha).toBe(RENDERER_ALPHAS.ledHaloLit);
    expect(onScreenLedBody?.children[3]?.visible).toBe(true);

    // Off-screen LED remains unlit due to AABB culling
    const offScreenLedBody = scene.componentLayer.children[2]?.children[0];
    expect(offScreenLedBody?.children[1]?.tint).toBe(RENDERER_LED_COLORS.red.unlit);

    // Optimistic pending switch override overrides nodeStates[0] = 0 -> visual 1
    nodeStates[0] = 0;
    scene.updateLiveSignals(nodeStates, 3, new Set(), (id) => (id === sw.id ? 1 : undefined));
    const swBody = scene.componentLayer.children[0]?.children[0];
    // housing (0), border (1), thumb (2)
    expect(swBody?.children[2]?.x).toBe(28);
    expect(swBody?.children[2]?.tint).toBe(RENDERER_COLORS.actuatorActiveStroke);

    // Removing an LED must NOT destroy shared ledHaloTexture or shared GraphicsContexts
    const contentions: CompilerDiagnostic[] = [
      {
        code: 'MULTI_DRIVER_CONTENTION',
        message: 'Contention on net 0',
        componentId: sw.id,
        secondaryComponentId: clock.id,
        nodeId: asNodeId(0),
        conflictedWireIds: [w1.id],
      },
    ];
    scene.syncState({
      components: [sw, clock],
      wires: [w1],
      customIcs,
      selectedComponentIds: [],
      selectedWireIds: [],
      compileDiagnostics: contentions,
      componentNodes,
      wireNodes,
      junctionPoints: [{ x: 5, y: 3, nodeId: asNodeId(0) }],
      gridVisible: true,
    });

    expect(scene.getComponentCount()).toBe(2);
    expect(assets.ledHaloTexture.destroyed).toBe(false);
    expect(assets.ledLens.destroyed).toBe(false);
    expect(assets.unitWireContext.destroyed).toBe(false);

    // Contention pill visibility toggles with zoom >= 0.50
    scene.setCamera({ panX: 0, panY: 0, zoom: 0.45 }, { width: 800, height: 600 });
    expect(scene.overlayLayer.children[0]?.children[2]?.visible).toBe(false);
    scene.setCamera({ panX: 0, panY: 0, zoom: 0.5 }, { width: 800, height: 600 });
    expect(scene.overlayLayer.children[0]?.children[2]?.visible).toBe(true);

    scene.destroy();
    expect(assets.ledHaloTexture.destroyed).toBe(false);
    destroyRendererAssets(assets);
    expect(assets.ledHaloTexture.destroyed).toBe(true);
  });

  it('rebuilds contention overlay when conflicted wires/drivers/junctions move without changing counts', () => {
    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);
    scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 1200, height: 800 });

    const b1 = makeComp(1, 'io_button', 1, 1);
    const b2 = makeComp(2, 'io_button', 5, 1);
    const wire = makeWire('c1', 3, 2, 7, 2);
    const diag: CompilerDiagnostic = {
      code: 'MULTI_DRIVER_CONTENTION',
      message: 'Contention',
      componentId: b1.id,
      secondaryComponentId: b2.id,
      nodeId: asNodeId(0),
      conflictedWireIds: [wire.id],
    };

    scene.syncState({
      components: [b1, b2],
      wires: [wire],
      customIcs: createCustomIcRegistry(),
      selectedComponentIds: [],
      selectedWireIds: [],
      compileDiagnostics: [diag],
      componentNodes: new Map([
        [b1.id, { out: asNodeId(0) }],
        [b2.id, { out: asNodeId(0) }],
      ]),
      wireNodes: new Map([[wire.id, asNodeId(0)]]),
      junctionPoints: [{ x: 5, y: 2, nodeId: asNodeId(0) }],
      gridVisible: true,
    });

    const contentionContainer = scene.overlayLayer.children[0] as Container;
    const linesGfx = contentionContainer.children[0] as Graphics;
    const dotsGfx = contentionContainer.children[1] as Graphics;
    const beforeLinesMinX = linesGfx.getBounds().minX;
    const beforeDotsMinX = dotsGfx.getBounds().minX;

    // Move drivers, wire, and junction by +10 grid units (+240px) with identical counts
    const b1Moved = makeComp(1, 'io_button', 11, 1);
    const b2Moved = makeComp(2, 'io_button', 15, 1);
    const wireMoved = makeWire('c1', 13, 2, 17, 2);
    scene.syncState({
      components: [b1Moved, b2Moved],
      wires: [wireMoved],
      customIcs: createCustomIcRegistry(),
      selectedComponentIds: [],
      selectedWireIds: [],
      compileDiagnostics: [diag],
      componentNodes: new Map([
        [b1Moved.id, { out: asNodeId(0) }],
        [b2Moved.id, { out: asNodeId(0) }],
      ]),
      wireNodes: new Map([[wireMoved.id, asNodeId(0)]]),
      junctionPoints: [{ x: 15, y: 2, nodeId: asNodeId(0) }],
      gridVisible: true,
    });

    expect(linesGfx.getBounds().minX).toBeCloseTo(beforeLinesMinX + 240, 1);
    expect(dotsGfx.getBounds().minX).toBeCloseTo(beforeDotsMinX + 240, 1);

    scene.destroy();
    destroyRendererAssets(assets);
  });

  it('retains defaultState=1 styling for uncompiled io_switch in zero-alloc updateLiveSignals and moves pin hover ring during drag', () => {
    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);
    scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 800, height: 600 });

    const swDefaultOn = makeComp(1, 'io_switch', 1, 1, {
      params: { defaultState: 1 },
    });
    const btn = makeComp(2, 'io_button', 0, 0); // out pin at (48, 24)

    scene.syncState({
      components: [swDefaultOn, btn],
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

    const clearSpy = vi.spyOn(Graphics.prototype, 'clear');
    const moveToSpy = vi.spyOn(Graphics.prototype, 'moveTo');
    const lineToSpy = vi.spyOn(Graphics.prototype, 'lineTo');
    const rectSpy = vi.spyOn(Graphics.prototype, 'rect');
    const circleSpy = vi.spyOn(Graphics.prototype, 'circle');
    const strokeSpy = vi.spyOn(Graphics.prototype, 'stroke');
    const fillSpy = vi.spyOn(Graphics.prototype, 'fill');
    const addChildSpy = vi.spyOn(Container.prototype, 'addChild');

    try {
      const states = new Uint8Array(4);
      scene.updateLiveSignals(states, 0, new Set(), () => undefined);
      scene.updateLiveSignals(states, 0, new Set(), () => undefined);

      expect(clearSpy).not.toHaveBeenCalled();
      expect(moveToSpy).not.toHaveBeenCalled();
      expect(lineToSpy).not.toHaveBeenCalled();
      expect(rectSpy).not.toHaveBeenCalled();
      expect(circleSpy).not.toHaveBeenCalled();
      expect(strokeSpy).not.toHaveBeenCalled();
      expect(fillSpy).not.toHaveBeenCalled();
      expect(addChildSpy).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }

    const swBody = scene.componentLayer.children[0]?.children[0];
    // housing (0), border (1), thumb (2)
    expect(swBody?.children[1]?.tint).toBe(RENDERER_COLORS.actuatorActiveStroke);
    expect(swBody?.children[2]?.x).toBe(28);
    expect(swBody?.children[2]?.tint).toBe(RENDERER_COLORS.actuatorActiveStroke);

    // Pending override 0 overrides uncompiled defaultState=1
    scene.updateLiveSignals(new Uint8Array(4), 0, new Set(), (id) =>
      id === swDefaultOn.id ? 0 : undefined,
    );
    expect(swBody?.children[2]?.x).toBe(16);

    // Pin hover ring offsets with dragPreview when hovered pin belongs to a dragged component
    scene.syncInteraction({
      mode: 'dragging-components',
      cursor: 'move',
      hover: {
        kind: 'pin',
        componentId: btn.id,
        pinName: 'out',
        pinWorldX: 48,
        pinWorldY: 24,
      },
      marqueeRect: null,
      dragPreview: {
        componentIds: [btn.id],
        visualOffsetX: 120,
        visualOffsetY: 24,
        landingGridDx: 5,
        landingGridDy: 1,
        showLandingOutline: false,
        rubberBandPlan: null,
      },
      wiringPreview: null,
      ghostPreview: null,
    });

    const selectionOverlayGfx = scene.overlayLayer.children[1] as Graphics;
    const ringBounds = selectionOverlayGfx.getBounds();
    // Pin at (48, 24) + drag (120, 24) = (168, 48), radius 7 + stroke
    expect(ringBounds.minX).toBeGreaterThan(155);
    expect(ringBounds.maxX).toBeLessThan(180);
    expect(ringBounds.minY).toBeGreaterThan(35);
    expect(ringBounds.maxY).toBeLessThan(60);

    scene.destroy();
    destroyRendererAssets(assets);
  });

  it('rebuilds contention driver pin ring when rotated custom IC input port count changes', () => {
    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);
    scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 1200, height: 800 });

    const icTypeId = 'custom_chip' as CustomComponentTypeId;
    const baseDef: SubcircuitDefinition = {
      id: asSubcircuitId('sub_1'),
      typeId: icTypeId,
      name: 'Chip',
      inputs: [
        {
          name: 'a',
          direction: 'input',
          x: asGridX(0),
          y: asGridY(1),
          bitWidth: 1,
        },
      ],
      outputs: [
        {
          name: 'y',
          direction: 'output',
          x: asGridX(3),
          y: asGridY(1),
          bitWidth: 1,
        },
      ],
      schematic: { components: [], wires: [] },
      updatedAt: '2026-11-23T00:00:00Z',
    };
    const expandedDef: SubcircuitDefinition = {
      ...baseDef,
      inputs: [
        {
          name: 'a',
          direction: 'input',
          x: asGridX(0),
          y: asGridY(1),
          bitWidth: 1,
        },
        {
          name: 'b',
          direction: 'input',
          x: asGridX(0),
          y: asGridY(2),
          bitWidth: 1,
        },
        {
          name: 'c',
          direction: 'input',
          x: asGridX(0),
          y: asGridY(3),
          bitWidth: 1,
        },
      ],
    };

    const icComp = makeComp(1, icTypeId, 6, 2, { rotation: 90 });
    const btn = makeComp(2, 'io_button', 0, 2);
    const diag: CompilerDiagnostic = {
      code: 'MULTI_DRIVER_CONTENTION',
      message: 'Contention',
      componentId: icComp.id,
      secondaryComponentId: btn.id,
      nodeId: asNodeId(0),
    };

    scene.syncState({
      components: [icComp, btn],
      wires: [],
      customIcs: createCustomIcRegistry([baseDef]),
      selectedComponentIds: [],
      selectedWireIds: [],
      compileDiagnostics: [diag],
      componentNodes: new Map([
        [icComp.id, { y: asNodeId(0) }],
        [btn.id, { out: asNodeId(0) }],
      ]),
      wireNodes: new Map(),
      junctionPoints: [],
      gridVisible: true,
    });

    const dotsGfx = (scene.overlayLayer.children[0] as Container).children[1] as Graphics;
    const beforeMaxX = dotsGfx.getBounds().maxX;

    // Adding inputs changes rotated 90° height -> output pin localY/worldX shifts right
    scene.syncState({
      components: [icComp, btn],
      wires: [],
      customIcs: createCustomIcRegistry([expandedDef]),
      selectedComponentIds: [],
      selectedWireIds: [],
      compileDiagnostics: [diag],
      componentNodes: new Map([
        [icComp.id, { y: asNodeId(0) }],
        [btn.id, { out: asNodeId(0) }],
      ]),
      wireNodes: new Map(),
      junctionPoints: [],
      gridVisible: true,
    });

    expect(dotsGfx.getBounds().maxX).toBeGreaterThan(beforeMaxX);

    scene.destroy();
    destroyRendererAssets(assets);
  });

  it('highlights all shorted driver pins with stale componentNodes and isolates multi-output custom IC shorted pin', () => {
    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);
    scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 1200, height: 800 });

    const icTypeId = 'custom_dual_out' as CustomComponentTypeId;
    const dualOutDef: SubcircuitDefinition = {
      id: asSubcircuitId('sub_dual'),
      typeId: icTypeId,
      name: 'DualOut',
      inputs: [
        {
          name: 'a',
          direction: 'input',
          x: asGridX(0),
          y: asGridY(1),
          bitWidth: 1,
        },
      ],
      outputs: [
        {
          name: 'y1',
          direction: 'output',
          x: asGridX(3),
          y: asGridY(1),
          bitWidth: 1,
        },
        {
          name: 'y2',
          direction: 'output',
          x: asGridX(3),
          y: asGridY(3),
          bitWidth: 1,
        },
      ],
      schematic: { components: [], wires: [] },
      updatedAt: '2026-11-23T00:00:00Z',
    };

    const icComp = makeComp(1, icTypeId, 1, 1); // y1=(5,2), y2=(5,3) -> world (120,48) & (120,72)
    const sw = makeComp(2, 'io_switch', 8, 1); // out=(10,2) -> world (240,48)
    const wireShort = makeWire('w_short', 5, 2, 10, 2); // shorts icComp.y1 to sw.out

    const diag: CompilerDiagnostic = {
      code: 'MULTI_DRIVER_CONTENTION',
      message: 'Contention',
      componentId: icComp.id,
      secondaryComponentId: sw.id,
      nodeId: asNodeId(0),
      conflictedWireIds: [wireShort.id],
    };

    // Stale pre-short componentNodes: y1=1, y2=2, sw.out=3 (all !== diag.nodeId 0)
    scene.syncState({
      components: [icComp, sw],
      wires: [wireShort],
      customIcs: createCustomIcRegistry([dualOutDef]),
      selectedComponentIds: [],
      selectedWireIds: [],
      compileDiagnostics: [diag],
      componentNodes: new Map([
        [icComp.id, { y1: asNodeId(1), y2: asNodeId(2) }],
        [sw.id, { out: asNodeId(3) }],
      ]),
      wireNodes: new Map(),
      junctionPoints: [],
      gridVisible: true,
    });

    const dotsGfx = (scene.overlayLayer.children[0] as Container).children[1] as Graphics;
    const bounds = dotsGfx.getBounds();
    // Both icComp.y1 (x=120, y=48) and sw.out (x=240, y=48) highlighted, while icComp.y2 (y=72) is excluded
    expect(bounds.minX).toBeLessThan(120);
    expect(bounds.maxX).toBeGreaterThan(240);
    expect(bounds.maxY).toBeLessThan(65);

    scene.destroy();
    destroyRendererAssets(assets);
  });

  it('reconciles COMP-011..COMP-021 with upright 0-deg labels, positioned 8px pin stubs, LOD hiding, and param rebuilds', () => {
    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);
    scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 2400, height: 1600 });

    const comps: PlacedComponent[] = [
      makeComp(1, 'ff_d', 0, 0, { rotation: 90 }),
      makeComp(2, 'ff_sr', 5, 0),
      makeComp(3, 'ff_jk', 10, 0),
      makeComp(4, 'ff_t', 15, 0),
      makeComp(5, 'seq_latch_8', 20, 0),
      makeComp(6, 'seq_counter_8', 26, 0),
      makeComp(7, 'arith_adder_8', 32, 0),
      makeComp(8, 'io_input_8', 40, 0, { params: { value: 42, radix: 'hex' } }),
      makeComp(9, 'io_7seg', 48, 0, {
        params: { color: 'green', activeLow: true },
      }),
      makeComp(10, 'io_color_led', 56, 0),
      makeComp(11, 'io_scope_8', 62, 0, {
        params: { radix: 'dec', signed: true },
      }),
    ];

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

    expect(scene.getComponentCount()).toBe(11);

    // Every label & overbar in labelLayer stays at rotation 0 even on 90°-rotated ff_d
    const ffDLabels = scene.labelLayer.children[0] as Container;
    expect(ffDLabels.children.length).toBeGreaterThanOrEqual(5);
    for (const child of ffDLabels.children) {
      expect(child.rotation).toBe(0);
    }

    // Verify stubIcPin positioning on rotated ff_d (d input at localY=1 -> y=24, q output at x=72-8=64, y=24)
    const ffDBody = scene.componentLayer.children[0]?.children[0] as Container;
    const dStub = ffDBody.children[2] as Graphics;
    const qStub = ffDBody.children[6] as Graphics;
    expect(dStub.x).toBe(0);
    expect(dStub.y).toBe(24);
    expect(qStub.x).toBe(64);
    expect(qStub.y).toBe(24);

    // Zoom < 50% hides microObjects (pin labels + Q_bar overbar) while keeping valueReadoutText visible
    scene.setCamera({ panX: 0, panY: 0, zoom: 0.45 }, { width: 2400, height: 1600 });
    for (const child of ffDLabels.children) {
      expect(child.visible).toBe(false);
    }
    const input8Labels = scene.labelLayer.children[7] as Container;
    const readoutText = input8Labels.children.find(
      (ch) => ch instanceof Text && ch.text === '0x2A',
    ) as Text | undefined;
    expect(readoutText).toBeDefined();
    expect(readoutText?.visible).toBe(true);

    // Changing params (value, radix, signed, activeLow) triggers clean component rebuild
    scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 2400, height: 1600 });
    const prevInput8Container = scene.componentLayer.children[7];
    const updatedComps = comps.map((c) =>
      c.id === asComponentId(8) ? { ...c, params: { value: 172, radix: 'bin' as const } } : c,
    );
    scene.syncState({
      components: updatedComps,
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
    expect(scene.componentLayer.children[7]).not.toBe(prevInput8Container);
    const binText = scene.labelLayer.children
      .flatMap((layerChild) => layerChild.children)
      .find((ch) => ch instanceof Text && ch.text === '10101100');
    expect(binText).toBeDefined();

    scene.destroy();
    destroyRendererAssets(assets);
  });

  it('updates io_7seg, io_color_led, io_input_8, and io_scope_8 in updateLiveSignals with zero allocations and dirty-checked Text', () => {
    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);
    scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 2400, height: 1600 });

    const seg7 = makeComp(1, 'io_7seg', 0, 0, {
      params: { color: 'blue', activeLow: true },
    });
    const colorLed = makeComp(2, 'io_color_led', 6, 0);
    const input8 = makeComp(3, 'io_input_8', 11, 0, {
      params: { value: 5, radix: 'dec' },
    });
    const scope8 = makeComp(4, 'io_scope_8', 17, 0, {
      params: { radix: 'dec', signed: true },
    });

    // Nodes: 0..7 = seg7 (a..dp), 8..15 = colorLed (b0..r2), 16..23 = input8 (out0..out7), 24..31 = scope8 (in0..in7)
    const seg7Nodes: Record<string, NodeId> = {};
    for (const [idx, name] of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'dp'].entries()) {
      seg7Nodes[name] = asNodeId(idx);
    }
    const colorNodes: Record<string, NodeId> = {};
    for (const [idx, name] of ['b0', 'b1', 'g0', 'g1', 'g2', 'r0', 'r1', 'r2'].entries()) {
      colorNodes[name] = asNodeId(8 + idx);
    }
    const inputNodes: Record<string, NodeId> = {};
    const scopeNodes: Record<string, NodeId> = {};
    for (let i = 0; i < 8; i++) {
      inputNodes[`out${i}`] = asNodeId(16 + i);
      scopeNodes[`in${i}`] = asNodeId(24 + i);
    }

    scene.syncState({
      components: [seg7, colorLed, input8, scope8],
      wires: [],
      customIcs: createCustomIcRegistry(),
      selectedComponentIds: [],
      selectedWireIds: [],
      compileDiagnostics: [],
      componentNodes: new Map([
        [seg7.id, seg7Nodes],
        [colorLed.id, colorNodes],
        [input8.id, inputNodes],
        [scope8.id, scopeNodes],
      ]),
      wireNodes: new Map(),
      junctionPoints: [],
      gridVisible: true,
    });

    const nodeStates = new Uint8Array(32);
    // seg7 activeLow: a=0 (lit), b=1 (unlit), rest 0 (lit)
    nodeStates[1] = 1;
    // colorLed: 0x00 (unlit) initially
    // input8: 5 (101)
    nodeStates[16] = 1;
    nodeStates[18] = 1;
    // scope8: 0xAC (172 unsigned, -84 signed) = 10101100
    for (let b = 0; b < 8; b++) {
      nodeStates[24 + b] = (0xac >>> b) & 1;
    }

    const input8Labels = scene.labelLayer.children[2] as Container;
    const input8Readout = input8Labels.children.find(
      (ch) => ch instanceof Text && ch.text === '5',
    ) as Text;
    const scope8Labels = scene.labelLayer.children[3] as Container;
    const scope8Readout = scope8Labels.children.find(
      (ch) => ch instanceof Text && ch.text === '0',
    ) as Text;

    const clearSpy = vi.spyOn(Graphics.prototype, 'clear');
    const moveToSpy = vi.spyOn(Graphics.prototype, 'moveTo');
    const lineToSpy = vi.spyOn(Graphics.prototype, 'lineTo');
    const rectSpy = vi.spyOn(Graphics.prototype, 'rect');
    const circleSpy = vi.spyOn(Graphics.prototype, 'circle');
    const strokeSpy = vi.spyOn(Graphics.prototype, 'stroke');
    const fillSpy = vi.spyOn(Graphics.prototype, 'fill');
    const addChildSpy = vi.spyOn(Container.prototype, 'addChild');

    const findDescriptor = (obj: object, prop: PropertyKey): PropertyDescriptor | undefined => {
      let cur: object | null = obj;
      while (cur !== null) {
        const desc = Object.getOwnPropertyDescriptor(cur, prop);
        if (desc !== undefined) return desc;
        cur = Object.getPrototypeOf(cur);
      }
      return undefined;
    };

    let inputTextWrites = 0;
    let scopeTextWrites = 0;
    const origInputDesc = findDescriptor(Object.getPrototypeOf(input8Readout), 'text');
    const origScopeDesc = findDescriptor(Object.getPrototypeOf(scope8Readout), 'text');
    expect(origInputDesc?.get).toBeDefined();
    expect(origScopeDesc?.get).toBeDefined();
    Object.defineProperty(input8Readout, 'text', {
      configurable: true,
      get: () => origInputDesc?.get?.call(input8Readout) as string,
      set: (v: string) => {
        inputTextWrites += 1;
        origInputDesc?.set?.call(input8Readout, v);
      },
    });
    Object.defineProperty(scope8Readout, 'text', {
      configurable: true,
      get: () => origScopeDesc?.get?.call(scope8Readout) as string,
      set: (v: string) => {
        scopeTextWrites += 1;
        origScopeDesc?.set?.call(scope8Readout, v);
      },
    });

    try {
      // Frame 1: scope changes 0 -> -84, input8 stays 5 (no write!)
      scene.updateLiveSignals(
        nodeStates,
        32,
        new Set(),
        () => undefined,
        () => undefined,
      );
      // Frame 2: steady state -> ZERO Text.text writes and ZERO Graphics/addChild calls
      scene.updateLiveSignals(
        nodeStates,
        32,
        new Set(),
        () => undefined,
        () => undefined,
      );

      expect(inputTextWrites).toBe(0);
      expect(scopeTextWrites).toBe(1);
      expect(scope8Readout.text).toBe('-84');

      expect(clearSpy).not.toHaveBeenCalled();
      expect(moveToSpy).not.toHaveBeenCalled();
      expect(lineToSpy).not.toHaveBeenCalled();
      expect(rectSpy).not.toHaveBeenCalled();
      expect(circleSpy).not.toHaveBeenCalled();
      expect(strokeSpy).not.toHaveBeenCalled();
      expect(fillSpy).not.toHaveBeenCalled();
      expect(addChildSpy).not.toHaveBeenCalled();

      // Verify seg7 activeLow + halo
      const seg7Body = scene.componentLayer.children[0]?.children[0] as Container;
      // children[0]=housing, then pairs (halo, seg) for a..dp
      const segAHalo = seg7Body.children[1] as Graphics;
      const segA = seg7Body.children[2] as Graphics;
      const segBHalo = seg7Body.children[3] as Graphics;
      const segB = seg7Body.children[4] as Graphics;
      expect(segA.tint).toBe(RENDERER_LED_COLORS.blue.lit);
      expect(segAHalo.visible).toBe(true);
      expect(segB.tint).toBe(RENDERER_LED_COLORS.blue.unlit);
      expect(segBHalo.visible).toBe(false);

      // Verify colorLed 0x00 unlit (#1E2430, halo hidden)
      const colorBody = scene.componentLayer.children[1]?.children[0] as Container;
      const colorLens = colorBody.children[1] as Graphics;
      const colorHalo = colorBody.children[3] as Sprite;
      expect(colorLens.tint).toBe(RENDERER_COLORS.colorLedUnlit);
      expect(colorHalo.visible).toBe(false);

      // Drive colorLed to 0xE0 (pure red #FF0000) and then 0xFF (pure white #FFFFFF)
      nodeStates[13] = 1;
      nodeStates[14] = 1;
      nodeStates[15] = 1;
      scene.updateLiveSignals(
        nodeStates,
        32,
        new Set(),
        () => undefined,
        () => undefined,
      );
      expect(colorLens.tint).toBe(0xff0000);
      expect(colorHalo.visible).toBe(true);
      expect(colorHalo.tint).toBe(0xff0000);
      expect(colorHalo.alpha).toBe(RENDERER_ALPHAS.ledHaloLit);

      for (let b = 0; b < 8; b++) nodeStates[8 + b] = 1;
      scene.updateLiveSignals(
        nodeStates,
        32,
        new Set(),
        () => undefined,
        () => undefined,
      );
      expect(colorLens.tint).toBe(0xffffff);
      expect(colorHalo.tint).toBe(0xffffff);

      // Verify scope8 8-pip bit-bar (LSB=pips[0]..MSB=pips[7]) for 0xAC (10101100)
      const scopeBody = scene.componentLayer.children[3]?.children[0] as Container;
      // child[0]=housing, children[1..8]=pips[0..7]
      expect((scopeBody.children[1] as Graphics).tint).toBe(RENDERER_COLORS.scopePipOff); // bit 0 = 0
      expect((scopeBody.children[3] as Graphics).tint).toBe(RENDERER_COLORS.signalHigh); // bit 2 = 1
      expect((scopeBody.children[8] as Graphics).tint).toBe(RENDERER_COLORS.signalHigh); // bit 7 = 1

      // Verify getPendingByteInput overrides io_input_8 readout & output pin stubs
      scene.updateLiveSignals(
        nodeStates,
        32,
        new Set(),
        () => undefined,
        (id) => (id === input8.id ? 255 : undefined),
      );
      expect(input8Readout.text).toBe('255');
      expect(inputTextWrites).toBe(1);

      // Verify syncInteraction highlights io_input_8 ▲/▼ zones on hover & pressedActuator
      scene.syncInteraction({
        mode: 'idle',
        cursor: 'pointer',
        hover: {
          kind: 'inner-actuator',
          componentId: input8.id,
          actuatorId: 'input8-inc',
        },
        marqueeRect: null,
        dragPreview: null,
        wiringPreview: null,
        ghostPreview: null,
        pressedActuator: { componentId: input8.id, actuatorId: 'input8-dec' },
      });
      const input8Body = scene.componentLayer.children[2]?.children[0] as Container;
      // 0: housing, 1: incFill, 2: incBorder, 3: upArrow, 4: decFill, 5: decBorder, 6: downArrow
      expect((input8Body.children[1] as Graphics).alpha).toBe(RENDERER_ALPHAS.input8HoverFill);
      expect((input8Body.children[2] as Graphics).tint).toBe(RENDERER_COLORS.actuatorActiveStroke);
      expect((input8Body.children[4] as Graphics).alpha).toBe(RENDERER_ALPHAS.actuatorActiveFill);
      expect((input8Body.children[5] as Graphics).tint).toBe(RENDERER_COLORS.actuatorActiveStroke);
    } finally {
      vi.restoreAllMocks();
    }

    scene.destroy();
    destroyRendererAssets(assets);
  });

  it('renders anno_box in annotationBackLayer and anno_label in labelLayer with LOD, reconciliation, and resizePreview', () => {
    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);

    expect(scene.worldContainer.children).toEqual([
      scene.annotationBackLayer,
      scene.wireLayer,
      scene.junctionLayer,
      scene.componentLayer,
      scene.labelLayer,
      scene.overlayLayer,
    ]);

    const box: PlacedComponent = {
      id: asComponentId(201),
      typeId: 'anno_box',
      x: asGridX(1),
      y: asGridY(1),
      rotation: 0,
      label: 'ALU Stage',
      params: { width: 10, height: 8, lineStyle: 'dashed' },
    };
    const emptyBox: PlacedComponent = {
      id: asComponentId(202),
      typeId: 'anno_box',
      x: asGridX(14),
      y: asGridY(1),
      rotation: 0,
      label: '',
      params: { width: 6, height: 4, lineStyle: 'solid' },
    };
    const labelTextComp: PlacedComponent = {
      id: asComponentId(203),
      typeId: 'anno_label',
      x: asGridX(2),
      y: asGridY(10),
      rotation: 0,
      label: 'Control Path',
      params: { fontSize: 'lg' },
    };
    const emptyLabelComp: PlacedComponent = {
      id: asComponentId(204),
      typeId: 'anno_label',
      x: asGridX(2),
      y: asGridY(12),
      rotation: 0,
      label: '',
      params: { fontSize: 'sm' },
    };
    const gate = makeComp(205, 'gate_not', 4, 4);

    scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 1000, height: 800 });
    scene.syncState({
      components: [box, emptyBox, labelTextComp, emptyLabelComp, gate],
      wires: [],
      customIcs: createCustomIcRegistry([]),
      selectedComponentIds: [emptyLabelComp.id],
      selectedWireIds: [],
      compileDiagnostics: [],
      componentNodes: new Map(),
      wireNodes: new Map(),
      junctionPoints: [],
      gridVisible: true,
    });

    // Layer placement: 2 anno_box in annotationBackLayer, 1 gate in componentLayer, 5 labelContainers in labelLayer
    expect(scene.annotationBackLayer.children).toHaveLength(2);
    expect(scene.componentLayer.children).toHaveLength(1);
    expect(scene.labelLayer.children).toHaveLength(5);

    // anno_box inside header text lives in annotationBackLayer (not labelLayer)
    const boxOuter = scene.annotationBackLayer.children[0] as Container;
    const boxBody = boxOuter.children[0] as Container;
    const boxHeaderText = boxBody.children.find((ch): ch is Text => ch instanceof Text);
    expect(boxHeaderText?.text).toBe('ALU Stage');
    expect(boxHeaderText?.visible).toBe(true);
    // Empty anno_box omits header & has zero '! Needs label' warning pill
    const emptyBoxOuter = scene.annotationBackLayer.children[1] as Container;
    const emptyBoxBody = emptyBoxOuter.children[0] as Container;
    expect(emptyBoxBody.children.some((ch) => ch instanceof Text)).toBe(false);
    const emptyBoxLabelContainer = scene.labelLayer.children[1] as Container;
    expect(emptyBoxLabelContainer.children).toHaveLength(0);

    // anno_label renders upright text in labelLayer; selected & empty shows '[Empty Label]'
    const labelContainer3 = scene.labelLayer.children[2] as Container;
    const ctrlLabel = labelContainer3.children[0] as Text;
    expect(ctrlLabel.text).toBe('Control Path');
    expect(ctrlLabel.style.fontSize).toBe(18);
    expect(ctrlLabel.tint).toBe(RENDERER_COLORS.annoLabelDefault);
    expect(ctrlLabel.visible).toBe(true);

    const emptyLabelContainer = scene.labelLayer.children[3] as Container;
    const placeholder = emptyLabelContainer.children[0] as Text;
    expect(placeholder.text).toBe('[Empty Label]');
    expect(placeholder.style.fontSize).toBe(12);
    expect(placeholder.tint).toBe(RENDERER_COLORS.annoLabelPlaceholder);
    expect(placeholder.alpha).toBe(RENDERER_ALPHAS.annoLabelPlaceholder);

    const findLabelLayerText = (needle: string): Text | undefined => {
      for (const child of scene.labelLayer.children) {
        if (child instanceof Container) {
          const found = child.children.find(
            (ch): ch is Text => ch instanceof Text && ch.text === needle,
          );
          if (found !== undefined) return found;
        }
      }
      return undefined;
    };

    // Unselected empty anno_label hides placeholder cleanly; selected non-empty highlights #93c5fd
    scene.syncState({
      components: [box, emptyBox, labelTextComp, emptyLabelComp, gate],
      wires: [],
      customIcs: createCustomIcRegistry([]),
      selectedComponentIds: [labelTextComp.id],
      selectedWireIds: [],
      compileDiagnostics: [],
      componentNodes: new Map(),
      wireNodes: new Map(),
      junctionPoints: [],
      gridVisible: true,
    });
    expect(findLabelLayerText('[Empty Label]')).toBeUndefined();
    const selectedLabel = findLabelLayerText('Control Path');
    expect(selectedLabel).toBeDefined();
    expect(selectedLabel?.tint).toBe(RENDERER_COLORS.annoLabelSelected);

    // LOD < 35% hides unselected anno_box header while keeping selected anno_label visible
    scene.setCamera({ panX: 0, panY: 0, zoom: 0.3 }, { width: 1000, height: 800 });
    expect(boxHeaderText?.visible).toBe(false);
    expect(selectedLabel?.visible).toBe(true);
    scene.setCamera({ panX: 0, panY: 0, zoom: 0.35 }, { width: 1000, height: 800 });
    expect(boxHeaderText?.visible).toBe(true);

    // Reconciliation rebuilds when width/height/lineStyle/fontSize change
    const updatedBox: PlacedComponent = {
      ...box,
      params: { width: 14, height: 10, lineStyle: 'solid' },
    };
    const updatedLabel: PlacedComponent = {
      ...labelTextComp,
      params: { fontSize: 'sm' },
    };
    scene.syncState({
      components: [updatedBox, emptyBox, updatedLabel, emptyLabelComp, gate],
      wires: [],
      customIcs: createCustomIcRegistry([]),
      selectedComponentIds: [updatedBox.id],
      selectedWireIds: [],
      compileDiagnostics: [],
      componentNodes: new Map(),
      wireNodes: new Map(),
      junctionPoints: [],
      gridVisible: true,
    });
    expect(scene.annotationBackLayer.children.includes(boxOuter)).toBe(false);
    expect(findLabelLayerText('Control Path')?.style.fontSize).toBe(12);

    // Live signals do not throw or mutate annotations
    expect(() =>
      scene.updateLiveSignals(
        new Uint8Array(8),
        4,
        new Set(),
        () => undefined,
        () => undefined,
      ),
    ).not.toThrow();

    // resizePreview and 0-deg ghostPreview render into interactiveOverlayGfx
    scene.syncInteraction({
      mode: 'resizing-annotation',
      cursor: 'nwse-resize',
      hover: { kind: 'none' },
      marqueeRect: null,
      dragPreview: null,
      resizePreview: {
        componentId: updatedBox.id,
        corner: 'se',
        x: asGridX(1),
        y: asGridY(1),
        width: 16,
        height: 11,
      },
      wiringPreview: null,
      ghostPreview: null,
    });
    const overlayGfx = scene.overlayLayer.children[3] as Graphics;
    expect(overlayGfx.context.instructions.length).toBeGreaterThan(0);

    scene.syncInteraction({
      mode: 'placing-ghost',
      cursor: 'crosshair',
      hover: { kind: 'none' },
      marqueeRect: null,
      dragPreview: null,
      resizePreview: null,
      wiringPreview: null,
      ghostPreview: {
        typeId: 'anno_box',
        rotation: 0,
        visualWorldX: 48,
        visualWorldY: 48,
        landingGridX: asGridX(2),
        landingGridY: asGridY(2),
        showLandingOutline: false,
      },
    });
    expect(overlayGfx.context.instructions.length).toBeGreaterThan(0);

    scene.destroy();
    destroyRendererAssets(assets);
  });

  it('renders COMP-022..036 across all rotations, keeps labelLayer upright, and keeps mem_rw_64k sig invariant on initialChunks', () => {
    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);
    scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 2000, height: 1600 });

    const typeIds: readonly PlacedComponent['typeId'][] = [
      'seq_roll_latch_8',
      'mux_2to1_1',
      'mux_2to1_4',
      'mux_2to1_8',
      'mux_4to1_1',
      'mux_4to1_4',
      'gate_and_4',
      'gate_and_8',
      'gate_nor_4',
      'gate_nor_8',
      'gate_xnor',
      'arith_alu_8',
      'io_ascii_display',
      'mem_rw_64k',
      'io_dot_matrix_16',
    ];
    const rotations: readonly PlacedComponent['rotation'][] = [0, 90, 180, 270];
    const comps: PlacedComponent[] = typeIds.map((typeId, idx) =>
      makeComp(idx + 1, typeId, idx * 20, 0, {
        rotation: rotations[idx % rotations.length] ?? 0,
        label: `C_${typeId}`,
        params:
          typeId === 'mem_rw_64k'
            ? {
                readOnly: false,
                initialChunks: [{ offset: 0, dataB64: 'SGVsbG8=' }],
              }
            : typeId === 'io_dot_matrix_16'
              ? { color: 'green' }
              : {},
      }),
    );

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

    expect(scene.componentLayer.children).toHaveLength(15);

    const collectTexts = (root: Container): string[] => {
      const out: string[] = [];
      const walk = (node: Container): void => {
        if (node instanceof Text) {
          out.push(node.text);
        }
        for (const ch of node.children) {
          walk(ch);
        }
      };
      walk(root);
      return out;
    };

    const compLayerTexts = collectTexts(scene.componentLayer);
    expect(compLayerTexts).toContain('2:1');
    expect(compLayerTexts).toContain('4:1');
    expect(compLayerTexts).toContain('ALU 8b');
    expect(compLayerTexts).toContain('ADD');
    expect(compLayerTexts).toContain('ASCII DISPLAY');
    expect(compLayerTexts).toContain('RAM (R/W)');

    // Every Text node in labelLayer and componentLayer remains upright (rotation === 0)
    const assertAllTextUpright = (root: Container): void => {
      for (const ch of root.children) {
        if (ch instanceof Text) {
          expect(ch.rotation).toBe(0);
        }
        assertAllTextUpright(ch);
      }
    };
    assertAllTextUpright(scene.labelLayer);
    assertAllTextUpright(scene.componentLayer);

    // Changing only initialChunks on mem_rw_64k must NOT rebuild its outerContainer
    const memIdx = typeIds.indexOf('mem_rw_64k');
    const memOuterBefore = scene.componentLayer.children[memIdx];
    const updatedChunksComps = comps.map((c) =>
      c.typeId === 'mem_rw_64k'
        ? {
            ...c,
            params: {
              readOnly: false,
              initialChunks: [{ offset: 16, dataB64: 'AAAA' }],
            },
          }
        : c,
    );
    scene.syncState({
      components: updatedChunksComps,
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
    expect(scene.componentLayer.children[memIdx]).toBe(memOuterBefore);

    // Toggling readOnly MUST rebuild mem_rw_64k to show ROM (RO)
    const romComps = updatedChunksComps.map((c) =>
      c.typeId === 'mem_rw_64k' ? { ...c, params: { readOnly: true } } : c,
    );
    scene.syncState({
      components: romComps,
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
    expect(scene.componentLayer.children[memIdx]).not.toBe(memOuterBefore);
    expect(collectTexts(scene.componentLayer)).toContain('ROM (RO)');

    scene.destroy();
    destroyRendererAssets(assets);
  });

  it('updates arith_alu_8 mnemonic pill dirty-checked with zero rebuilds and respects frustum culling', () => {
    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);
    scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 800, height: 600 });

    const alu = makeComp(1, 'arith_alu_8', 2, 2);
    const aluNodes: Record<string, NodeId> = {
      op0: asNodeId(1),
      op1: asNodeId(2),
      op2: asNodeId(3),
    };
    scene.syncState({
      components: [alu],
      wires: [],
      customIcs: createCustomIcRegistry(),
      selectedComponentIds: [],
      selectedWireIds: [],
      compileDiagnostics: [],
      componentNodes: new Map([[alu.id, aluNodes]]),
      wireNodes: new Map(),
      junctionPoints: [],
      gridVisible: true,
    });

    const aluOuter = scene.componentLayer.children[0] as Container;
    const opText = aluOuter.children.find(
      (ch): ch is Text => ch instanceof Text && ch.text === 'ADD',
    );
    expect(opText).toBeDefined();
    if (!opText) return;

    const findDescriptor = (obj: object, prop: PropertyKey): PropertyDescriptor | undefined => {
      let cur: object | null = obj;
      while (cur !== null) {
        const desc = Object.getOwnPropertyDescriptor(cur, prop);
        if (desc !== undefined) return desc;
        cur = Object.getPrototypeOf(cur);
      }
      return undefined;
    };

    const protoDesc = findDescriptor(Object.getPrototypeOf(opText), 'text');
    let textWrites = 0;
    Object.defineProperty(opText, 'text', {
      configurable: true,
      get: () => protoDesc?.get?.call(opText) as string,
      set: (v: string) => {
        textWrites += 1;
        protoDesc?.set?.call(opText, v);
      },
    });

    const clearSpy = vi.spyOn(Graphics.prototype, 'clear');
    const nodeStates = new Uint8Array(8);

    try {
      // Steady frame at ADD (000) -> 0 writes
      scene.updateLiveSignals(nodeStates, 4, new Set(), () => undefined);
      expect(textWrites).toBe(0);
      expect(opText.text).toBe('ADD');

      // Step through opcodes 1..7 -> 1 write per change, 0 writes on repeat frame
      const expected = ['ADD', 'SUB', 'ROL', 'ROR', 'AND', 'OR', 'XOR', 'NEG'] as const;
      for (let op = 1; op < 8; op++) {
        nodeStates[1] = op & 1;
        nodeStates[2] = (op >> 1) & 1;
        nodeStates[3] = (op >> 2) & 1;
        scene.updateLiveSignals(nodeStates, 4, new Set(), () => undefined);
        scene.updateLiveSignals(nodeStates, 4, new Set(), () => undefined);
        expect(opText.text).toBe(expected[op]);
      }
      expect(textWrites).toBe(7);
      expect(clearSpy).not.toHaveBeenCalled();

      // Move viewport off-screen -> frustum-culled ALU does not update opText
      scene.setCamera({ panX: -5000, panY: 0, zoom: 1.0 }, { width: 800, height: 600 });
      nodeStates.fill(0); // back to ADD (000)
      scene.updateLiveSignals(nodeStates, 4, new Set(), () => undefined);
      expect(opText.text).toBe('NEG');
    } finally {
      clearSpy.mockRestore();
      scene.destroy();
      destroyRendererAssets(assets);
    }
  });

  it('updates io_ascii_display from VRAM dirty generation, sanitizes control bytes, and respects frustum culling', () => {
    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);
    scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 800, height: 600 });

    const ascii = makeComp(1, 'io_ascii_display', 1, 1);
    scene.syncState({
      components: [ascii],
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

    const asciiOuter = scene.componentLayer.children[0] as Container;
    const marqueeText = asciiOuter.children.find(
      (ch): ch is Text => ch instanceof Text && ch.text === ' '.repeat(25),
    );
    expect(marqueeText).toBeDefined();
    if (!marqueeText) return;

    const findDescriptor = (obj: object, prop: PropertyKey): PropertyDescriptor | undefined => {
      let cur: object | null = obj;
      while (cur !== null) {
        const desc = Object.getOwnPropertyDescriptor(cur, prop);
        if (desc !== undefined) return desc;
        cur = Object.getPrototypeOf(cur);
      }
      return undefined;
    };

    const protoDesc = findDescriptor(Object.getPrototypeOf(marqueeText), 'text');
    let textWrites = 0;
    Object.defineProperty(marqueeText, 'text', {
      configurable: true,
      get: () => protoDesc?.get?.call(marqueeText) as string,
      set: (v: string) => {
        textWrites += 1;
        protoDesc?.set?.call(marqueeText, v);
      },
    });

    let dirtyGen = 1;
    const vramBytes = new Uint8Array(25).fill(0x20);
    // Write "HELLO" + non-printable 0x01 and 0x7f
    const sample = 'HELLO';
    for (let i = 0; i < sample.length; i++) {
      vramBytes[i] = sample.charCodeAt(i);
    }
    vramBytes[5] = 0x01;
    vramBytes[6] = 0x7f;

    let observedOutBuf: Uint8Array | undefined;
    const readVram = (id: ComponentId, out?: Uint8Array) => {
      if (id !== ascii.id) return null;
      observedOutBuf = out;
      if (out) {
        out.set(vramBytes);
        return { dirtyGeneration: dirtyGen, data: out };
      }
      return { dirtyGeneration: dirtyGen, data: vramBytes };
    };

    const nodeStates = new Uint8Array(8);
    scene.updateLiveSignals(nodeStates, 0, new Set(), () => undefined, undefined, readVram);
    expect(observedOutBuf).toBeInstanceOf(Uint8Array);
    expect(observedOutBuf?.byteLength).toBe(25);
    expect(marqueeText.text).toBe(`HELLO??${' '.repeat(18)}`);
    expect(textWrites).toBe(1);

    // Steady frame with unchanged dirtyGeneration -> 0 writes, reuses exact same staging buffer
    const prevBuf = observedOutBuf;
    scene.updateLiveSignals(nodeStates, 0, new Set(), () => undefined, undefined, readVram);
    expect(observedOutBuf).toBe(prevBuf);
    expect(textWrites).toBe(1);

    // Off-screen frustum culling skips readVramRegion
    scene.setCamera({ panX: -5000, panY: 0, zoom: 1.0 }, { width: 800, height: 600 });
    dirtyGen = 2;
    vramBytes.fill(0x41);
    scene.updateLiveSignals(nodeStates, 0, new Set(), () => undefined, undefined, readVram);
    expect(textWrites).toBe(1);

    // Back in view + vram null resets to 25 spaces
    scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 800, height: 600 });
    scene.updateLiveSignals(
      nodeStates,
      0,
      new Set(),
      () => undefined,
      undefined,
      () => null,
    );
    expect(marqueeText.text).toBe(' '.repeat(25));
    expect(textWrites).toBe(2);

    scene.destroy();
    destroyRendererAssets(assets);
  });

  it('updates io_dot_matrix_16 via BufferImageSource (scaleMode nearest, rgba8unorm), dirty-gates uploads, maps LED colors, and destroys GPU texture on removal & scene destroy', () => {
    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);
    scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 1200, height: 900 });

    const matrixBlue = makeComp(1, 'io_dot_matrix_16', 0, 0, {
      params: { color: 'blue' },
    });
    const matrixYellow = makeComp(2, 'io_dot_matrix_16', 20, 0, {
      params: { color: 'yellow' },
    });
    scene.syncState({
      components: [matrixBlue, matrixYellow],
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

    const blueOuter = scene.componentLayer.children[0] as Container;
    const blueBody = blueOuter.children[0] as Container;
    const blueSprite = blueBody.children.find((ch): ch is Sprite => ch instanceof Sprite);
    expect(blueSprite).toBeDefined();
    if (!blueSprite) return;

    const yellowOuter = scene.componentLayer.children[1] as Container;
    const yellowBody = yellowOuter.children[0] as Container;
    const yellowSprite = yellowBody.children.find((ch): ch is Sprite => ch instanceof Sprite);
    expect(yellowSprite).toBeDefined();
    if (!yellowSprite) return;

    expect(blueSprite.tint).toBe(RENDERER_LED_COLORS.blue.lit);
    expect(yellowSprite.tint).toBe(RENDERER_LED_COLORS.yellow.lit);

    const blueSource = blueSprite.texture.source as BufferImageSource;
    expect(blueSource).toBeInstanceOf(BufferImageSource);
    expect(blueSource.style.scaleMode).toBe('nearest');
    expect(blueSource.format).toBe('rgba8unorm');
    expect(blueSource.alphaMode).toBe('premultiplied-alpha');
    expect(blueSource.width).toBe(16);
    expect(blueSource.height).toBe(16);

    const updateSpy = vi.spyOn(BufferImageSource.prototype, 'update');
    const dirtyGen = 1;
    const vram = new Uint8Array(256);
    vram[0] = 0xff; // (row 0, col 0) lit
    vram[255] = 0xff; // (row 15, col 15) lit
    let outBufRef: Uint8Array | undefined;

    const readVram = (id: ComponentId, out?: Uint8Array) => {
      if (id !== matrixBlue.id) return null;
      outBufRef = out;
      if (out) {
        out.set(vram);
        return { dirtyGeneration: dirtyGen, data: out };
      }
      return { dirtyGeneration: dirtyGen, data: vram };
    };

    try {
      scene.updateLiveSignals(
        new Uint8Array(8),
        0,
        new Set(),
        () => undefined,
        undefined,
        readVram,
      );
      expect(updateSpy).toHaveBeenCalledTimes(1);
      expect(outBufRef?.byteLength).toBe(256);

      const rgba = blueSource.resource as Uint8Array;
      expect(rgba.byteLength).toBe(1024);
      // Pixel 0 lit -> [255, 255, 255, 255]; Pixel 1 unlit -> [0, 0, 0, 0]; Pixel 255 lit -> [255, 255, 255, 255]
      expect([rgba[0], rgba[1], rgba[2], rgba[3]]).toEqual([255, 255, 255, 255]);
      expect([rgba[4], rgba[5], rgba[6], rgba[7]]).toEqual([0, 0, 0, 0]);
      expect([rgba[255 * 4], rgba[255 * 4 + 1], rgba[255 * 4 + 2], rgba[255 * 4 + 3]]).toEqual([
        255, 255, 255, 255,
      ]);

      // Steady frame -> zero source.update() calls and same staging buffer
      const firstBuf = outBufRef;
      scene.updateLiveSignals(
        new Uint8Array(8),
        0,
        new Set(),
        () => undefined,
        undefined,
        readVram,
      );
      expect(updateSpy).toHaveBeenCalledTimes(1);
      expect(outBufRef).toBe(firstBuf);

      // Removing matrixBlue destroys its Texture & BufferImageSource cleanly
      const blueTex = blueSprite.texture;
      const yellowTex = yellowSprite.texture;
      scene.syncState({
        components: [matrixYellow],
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
      expect(blueTex.destroyed).toBe(true);
      expect(yellowTex.destroyed).toBe(false);

      // Destroying the scene destroys remaining yellowTex cleanly
      scene.destroy();
      expect(yellowTex.destroyed).toBe(true);
    } finally {
      updateSpy.mockRestore();
      scene.destroy();
      destroyRendererAssets(assets);
    }
  });

  it('updates pin/ALU nodeIds in-place without rebuilding, skips identical SceneSyncInput references, and pools wires safely across swaps', () => {
    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);
    scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 1000, height: 800 });

    const sw = makeComp(1, 'io_switch', 2, 2);
    const alu = makeComp(2, 'arith_alu_8', 8, 2);
    const w1 = makeWire('w1', 4, 3, 8, 3);
    const w2 = makeWire('w2', 4, 5, 8, 5);

    const syncInput1 = {
      components: [sw, alu],
      wires: [w1, w2],
      customIcs: createCustomIcRegistry(),
      selectedComponentIds: [],
      selectedWireIds: [],
      compileDiagnostics: [],
      componentNodes: new Map<ComponentId, Readonly<Record<string, NodeId>>>(),
      wireNodes: new Map<WireId, NodeId>(),
      junctionPoints: [{ x: 4, y: 3, nodeId: asNodeId(0) }],
      gridVisible: true,
    };
    scene.syncState(syncInput1);

    const swOuterBefore = scene.componentLayer.children[0];
    const aluOuterBefore = scene.componentLayer.children[1] as Container;
    const wire1ContainerBefore = scene.wireLayer.children[0];
    const aluOpText = aluOuterBefore.children.find(
      (ch): ch is Text => ch instanceof Text && ch.text === 'ADD',
    );
    expect(aluOpText).toBeDefined();

    // Exact same SceneSyncInput reference short-circuits cleanly
    scene.syncState(syncInput1);
    expect(scene.componentLayer.children[0]).toBe(swOuterBefore);
    expect(scene.componentLayer.children[1]).toBe(aluOuterBefore);

    // Updating componentNodes must update pinEntries & aluOpNodeIds in-place without rebuilding outerContainers
    scene.syncState({
      ...syncInput1,
      componentNodes: new Map<ComponentId, Readonly<Record<string, NodeId>>>([
        [sw.id, { out: asNodeId(1) }],
        [alu.id, { op0: asNodeId(1), op1: asNodeId(0), op2: asNodeId(0) }],
      ]),
      wireNodes: new Map<WireId, NodeId>([
        [w1.id, asNodeId(1)],
        [w2.id, asNodeId(0)],
      ]),
    });

    expect(scene.componentLayer.children[0]).toBe(swOuterBefore);
    expect(scene.componentLayer.children[1]).toBe(aluOuterBefore);
    expect(scene.wireLayer.children[0]).toBe(wire1ContainerBefore);

    const states = new Uint8Array([0, 1]);
    scene.updateLiveSignals(states, 2, new Set(), () => undefined);
    expect(aluOpText?.text).toBe('SUB');
    expect(wire1ContainerBefore?.children[1]?.tint).toBe(RENDERER_COLORS.signalHigh);

    // Full swap clears layers in O(1), pools wire containers, and cleanly resets pooled wire properties on reuse
    const led = makeComp(3, 'io_led', 12, 2);
    const w3 = makeWire('w3', 6, 3, 12, 3);
    scene.syncState({
      components: [led],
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
    expect(scene.getComponentCount()).toBe(1);
    expect(scene.getWireCount()).toBe(0);
    expect(scene.getJunctionCount()).toBe(0);

    scene.syncState({
      components: [led],
      wires: [w3],
      customIcs: createCustomIcRegistry(),
      selectedComponentIds: [],
      selectedWireIds: [],
      compileDiagnostics: [],
      componentNodes: new Map(),
      wireNodes: new Map(),
      junctionPoints: [],
      gridVisible: true,
    });
    expect(scene.getWireCount()).toBe(1);
    const reusedWire = scene.wireLayer.children[0];
    expect(reusedWire?.visible).toBe(true);
    expect(reusedWire?.children[0]?.visible).toBe(false);
    expect(reusedWire?.children[1]?.tint).toBe(RENDERER_COLORS.signalLow);

    scene.destroy();
    expect(assets.unitWireContext.destroyed).toBe(false);
    destroyRendererAssets(assets);
    expect(assets.unitWireContext.destroyed).toBe(true);
  });

  it('bounds updateGridLayer major grid line count to O(viewport_px / 24) down to 1% zoom across large/negative pans and guards invalid cameras', () => {
    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);
    const moveToSpy = vi.spyOn(Graphics.prototype, 'moveTo');

    try {
      // 1920x1080 at zoom=0.01 (125u = 3000px major step -> ~30px screen spacing -> ~106 lines)
      moveToSpy.mockClear();
      scene.setCamera({ panX: 0, panY: 0, zoom: 0.01 }, { width: 1920, height: 1080 });
      const linesAtZeroPan = moveToSpy.mock.calls.length;
      expect(linesAtZeroPan).toBeGreaterThan(20);
      expect(linesAtZeroPan).toBeLessThanOrEqual(120);

      // Large negative pan stays O(1)-bounded without drift
      moveToSpy.mockClear();
      scene.setCamera(
        { panX: -500_000, panY: -500_000, zoom: 0.01 },
        { width: 1920, height: 1080 },
      );
      const linesAtLargeNegPan = moveToSpy.mock.calls.length;
      expect(linesAtLargeNegPan).toBeGreaterThan(20);
      expect(linesAtLargeNegPan).toBeLessThanOrEqual(120);

      // Mid-zoom tier (25u = 600px) at zoom=0.04 (24px screen spacing -> ~130 lines on 1920x1080)
      moveToSpy.mockClear();
      scene.setCamera({ panX: 120, panY: -240, zoom: 0.04 }, { width: 1920, height: 1080 });
      const linesAtMidTier = moveToSpy.mock.calls.length;
      expect(linesAtMidTier).toBeGreaterThan(30);
      expect(linesAtMidTier).toBeLessThanOrEqual(140);

      // Non-finite or non-positive camera zoom/pan does not throw, hang, or draw lines
      moveToSpy.mockClear();
      scene.setCamera({ panX: 0, panY: 0, zoom: 0 }, { width: 1920, height: 1080 });
      expect(moveToSpy).not.toHaveBeenCalled();

      scene.setCamera({ panX: Number.NaN, panY: 0, zoom: 0.01 }, { width: 1920, height: 1080 });
      expect(moveToSpy).not.toHaveBeenCalled();
    } finally {
      moveToSpy.mockRestore();
      scene.destroy();
      destroyRendererAssets(assets);
    }
  });

  it('renders all 10 pinnable IO types upright in stage.pinnedHudLayer across all zooms, shares dotMatrix Texture, bypasses culling off-screen with zero-alloc updateLiveSignals, and toggles via pinnedEnabled', () => {
    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);

    const btn = makeComp(1, 'io_button', 0, 0, { params: { pinned: true } });
    const sw = makeComp(2, 'io_switch', 6, 0, {
      rotation: 90,
      params: { pinned: true },
    });
    const in8 = makeComp(3, 'io_input_8', 12, 0, {
      rotation: 90,
      label: 'IN8',
      params: { value: 0x2a, radix: 'hex', pinned: true },
    });
    const led = makeComp(4, 'io_led', 24, 0, {
      label: 'L1',
      params: { color: 'green', pinned: true },
    });
    const seg7 = makeComp(5, 'io_7seg', 30, 0, {
      params: { color: 'red', pinned: true },
    });
    const colorLed = makeComp(6, 'io_color_led', 38, 0, {
      params: { pinned: true },
    });
    const scope8 = makeComp(7, 'io_scope_8', 44, 0, {
      params: { radix: 'dec', signed: false, pinned: true },
    });
    const ascii = makeComp(8, 'io_ascii_display', 52, 0, {
      rotation: 180,
      params: { pinned: true },
    });
    const matrix = makeComp(9, 'io_dot_matrix_16', 70, 0, {
      params: { color: 'blue', pinned: true },
    });
    const asciiKey = makeComp(10, 'io_ascii_input', 88, 0, {
      label: 'KEY',
      params: { pinned: true },
    });
    const clock = makeComp(11, 'io_clock', 96, 0, {
      params: { halfPeriodTicks: 10, pinned: true },
    });

    const components = [btn, sw, in8, led, seg7, colorLed, scope8, ascii, matrix, asciiKey, clock];

    try {
      expect(stage.children).toHaveLength(3);
      expect(stage.children[2]).toBe(scene.pinnedHudLayer);
      expect(scene.worldContainer.children).toHaveLength(6);
      expect(scene.overlayLayer.children).toHaveLength(4);

      scene.setCamera({ panX: 0, panY: 0, zoom: 0.25 }, { width: 3000, height: 1000 });
      scene.syncState({
        components,
        wires: [],
        customIcs: createCustomIcRegistry(),
        selectedComponentIds: [sw.id],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes: new Map([
          [led.id, { in: asNodeId(1) }],
          [in8.id, { out0: asNodeId(2) }],
        ]),
        wireNodes: new Map(),
        junctionPoints: [],
        gridVisible: true,
        pinnedEnabled: true,
      });

      // All 11 world components remain intact in componentLayer/labelLayer (PiP model, never reparented!)
      expect(scene.componentLayer.children).toHaveLength(11);
      expect(scene.labelLayer.children).toHaveLength(11);
      expect((scene.componentLayer.children[1] as Container).children[0]?.rotation).toBeCloseTo(
        Math.PI / 2,
        4,
      );
      expect((scene.componentLayer.children[7] as Container).children[0]?.rotation).toBeCloseTo(
        Math.PI,
        4,
      );

      // pinnedHudLayer holds trayGfx (index 0) + 10 eligible PiP cards (io_clock excluded)
      expect(scene.pinnedHudLayer.visible).toBe(true);
      expect(scene.pinnedHudLayer.children).toHaveLength(11);

      for (let i = 1; i < scene.pinnedHudLayer.children.length; i++) {
        const wrapper = scene.pinnedHudLayer.children[i] as Container;
        expect(wrapper.visible).toBe(true);
        expect(wrapper.scale.x).toBeCloseTo(1, 4);
      }

      // Selected switch card (index 2 = tray + btn + sw) shows selectedBorderGfx (child 3)
      const swHudWrapper = scene.pinnedHudLayer.children[2] as Container;
      expect(swHudWrapper.children[3]?.visible).toBe(true);

      // Rotated io_ascii_display (180°) HUD card is upright with text at (199, 75)
      const asciiHudWrapper = scene.pinnedHudLayer.children[8] as Container;
      const asciiDisplayContainer = asciiHudWrapper.children[4] as Container;
      const hudAsciiText = asciiDisplayContainer.children.find(
        (ch): ch is Text => ch instanceof Text && ch.text === ' '.repeat(25),
      ) as Text;
      expect(hudAsciiText.position.x).toBe(199);
      expect(hudAsciiText.position.y).toBe(75);
      expect(hudAsciiText.rotation).toBe(0);

      // io_dot_matrix_16 shares exact same Texture + BufferImageSource between world Sprite and HUD Sprite
      const worldMatrixBody = scene.componentLayer.children[8]?.children[0] as Container;
      const worldMatrixSprite = worldMatrixBody.children.find(
        (ch) => ch instanceof Sprite,
      ) as Sprite;
      const matrixHudWrapper = scene.pinnedHudLayer.children[9] as Container;
      const hudMatrixDisplay = matrixHudWrapper.children[4] as Container;
      const hudMatrixSprite = hudMatrixDisplay.children.find(
        (ch) => ch instanceof Sprite,
      ) as Sprite;
      expect(worldMatrixSprite).toBeDefined();
      expect(hudMatrixSprite).toBeDefined();
      expect(hudMatrixSprite.texture).toBe(worldMatrixSprite.texture);
      expect(hudMatrixSprite.texture.source).toBeInstanceOf(BufferImageSource);

      // Hover updates HUD card hoverFillGfx & borderGfx alpha
      scene.syncInteraction({
        mode: 'idle',
        cursor: 'pointer',
        hover: { kind: 'component', componentId: led.id, isHud: true },
        marqueeRect: null,
        dragPreview: null,
        wiringPreview: null,
        ghostPreview: null,
      });
      const ledHudWrapper = scene.pinnedHudLayer.children[4] as Container;
      expect(ledHudWrapper.children[1]?.visible).toBe(true); // hoverFillGfx
      expect(ledHudWrapper.children[2]?.alpha).toBeCloseTo(RENDERER_ALPHAS.pinnedBorderHover, 4);

      // Stays active at 100% zoom as well
      scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 3000, height: 1000 });
      expect(scene.pinnedHudLayer.visible).toBe(true);
      expect(ledHudWrapper.visible).toBe(true);

      // Pan far off-screen so worldVisible === false, while hudVisible === true -> culling bypassed!
      scene.setCamera({ panX: -50000, panY: -50000, zoom: 1.0 }, { width: 1280, height: 800 });
      const clearSpy = vi.spyOn(Graphics.prototype, 'clear');
      const addChildSpy = vi.spyOn(Container.prototype, 'addChild');
      try {
        const states = new Uint8Array([0, 1, 0]);
        const dotPixels = new Uint8Array(256);
        dotPixels[0] = 1;
        const asciiBytes = new Uint8Array(25).fill(0x20);
        asciiBytes[0] = 0x48; // 'H'
        asciiBytes[1] = 0x49; // 'I'
        scene.updateLiveSignals(
          states,
          3,
          new Set(),
          () => undefined,
          undefined,
          (id, out) => {
            if (id === matrix.id) {
              out?.set(dotPixels);
              return { dirtyGeneration: 1, data: out ?? dotPixels };
            }
            if (id === ascii.id) {
              out?.set(asciiBytes);
              return { dirtyGeneration: 1, data: out ?? asciiBytes };
            }
            return null;
          },
        );
        expect(clearSpy).not.toHaveBeenCalled();
        expect(addChildSpy).not.toHaveBeenCalled();

        // HUD LED updated even though world LED is off-screen
        const ledHudDisplay = ledHudWrapper.children[4] as Container;
        expect(ledHudDisplay.children[1]?.tint).toBe(RENDERER_LED_COLORS.green.lit);
        // World LED remained culled
        const worldLedBody = scene.componentLayer.children[3]?.children[0] as Container;
        expect(worldLedBody.children[1]?.tint).toBe(RENDERER_LED_COLORS.green.unlit);
        // HUD ASCII updated off-screen
        expect(hudAsciiText.text.startsWith('HI')).toBe(true);
        // Shared dotMatrix BufferImageSource updated off-screen
        const rgba = (hudMatrixSprite.texture.source as BufferImageSource).resource as Uint8Array;
        expect(rgba[0]).toBe(255);
        expect(rgba[3]).toBe(255);
      } finally {
        clearSpy.mockRestore();
        addChildSpy.mockRestore();
      }

      // Global pinnedEnabled: false hides pinnedHudLayer without destroying or rebuilding world entries
      const prevWorldMatrixComp = scene.componentLayer.children[8];
      scene.syncState({
        components,
        wires: [],
        customIcs: createCustomIcRegistry(),
        selectedComponentIds: [sw.id],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes: new Map([
          [led.id, { in: asNodeId(1) }],
          [in8.id, { out0: asNodeId(2) }],
        ]),
        wireNodes: new Map(),
        junctionPoints: [],
        gridVisible: true,
        pinnedEnabled: false,
      });
      expect(scene.pinnedHudLayer.visible).toBe(false);
      expect(scene.componentLayer.children[8]).toBe(prevWorldMatrixComp);

      // Re-enabling pinnedEnabled restores HUD cleanly
      scene.syncState({
        components,
        wires: [],
        customIcs: createCustomIcRegistry(),
        selectedComponentIds: [sw.id],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes: new Map([
          [led.id, { in: asNodeId(1) }],
          [in8.id, { out0: asNodeId(2) }],
        ]),
        wireNodes: new Map(),
        junctionPoints: [],
        gridVisible: true,
        pinnedEnabled: true,
      });
      expect(scene.pinnedHudLayer.visible).toBe(true);
      expect(scene.pinnedHudLayer.children).toHaveLength(11);
      expect(scene.componentLayer.children[8]).toBe(prevWorldMatrixComp);
    } finally {
      scene.destroy();
      destroyRendererAssets(assets);
    }
  });

  it('renders anno_inline_note in annotationBackLayer with wrapped/masked Text, placeholder, LOD, sig rebuilds, and deterministic GPU/style disposal', () => {
    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);
    scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 1200, height: 900 });

    const populatedNote: PlacedComponent = {
      id: asComponentId(401),
      typeId: 'anno_inline_note',
      x: asGridX(2),
      y: asGridY(2),
      rotation: 0,
      label: 'Opcode Reference',
      params: {
        width: 10,
        height: 6,
        lineStyle: 'solid',
        fontSize: 'sm',
        text: '000 ADD : A + B\n001 SUB : A - B',
      },
    };
    const headerlessNote: PlacedComponent = {
      id: asComponentId(402),
      typeId: 'anno_inline_note',
      x: asGridX(14),
      y: asGridY(2),
      rotation: 0,
      label: '',
      params: {
        width: 8,
        height: 5,
        lineStyle: 'dashed',
        fontSize: 'lg',
        text: 'Headerless multiline\nbody text',
      },
    };
    const emptyNote: PlacedComponent = {
      id: asComponentId(403),
      typeId: 'anno_inline_note',
      x: asGridX(2),
      y: asGridY(10),
      rotation: 0,
      label: 'Empty Note',
      params: {
        width: 10,
        height: 5,
        lineStyle: 'dashed',
        fontSize: 'sm',
        text: '',
      },
    };

    const styleDestroySpy = vi.spyOn(TextStyle.prototype, 'destroy');
    try {
      scene.syncState({
        components: [populatedNote, headerlessNote, emptyNote],
        wires: [],
        customIcs: createCustomIcRegistry(),
        selectedComponentIds: [emptyNote.id],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes: new Map(),
        wireNodes: new Map(),
        junctionPoints: [],
        gridVisible: true,
      });

      expect(scene.annotationBackLayer.children).toHaveLength(3);
      expect(scene.componentLayer.children).toHaveLength(0);
      expect(scene.labelLayer.children).toHaveLength(3);
      // labelContainers remain empty for anno_inline_note
      for (const lc of scene.labelLayer.children) {
        expect((lc as Container).children).toHaveLength(0);
      }

      // 1. Populated note with header + divider + wrapped masked body
      const popBody = (scene.annotationBackLayer.children[0] as Container).children[0] as Container;
      const popGfx = popBody.children[0] as Graphics;
      const popHeader = popBody.children[1] as Text;
      const popMask = popBody.children[2] as Graphics;
      const popBodyText = popBody.children[3] as Text;
      expect(popHeader.text).toBe('Opcode Reference');
      expect(popHeader.position.x).toBe(8);
      expect(popHeader.position.y).toBe(6);
      expect(popBodyText.text).toBe('000 ADD : A + B\n001 SUB : A - B');
      expect(popBodyText.position.x).toBe(8);
      expect(popBodyText.position.y).toBe(30);
      expect(popBodyText.mask).toBe(popMask);
      expect(popBodyText.style.wordWrap).toBe(true);
      expect(popBodyText.style.wordWrapWidth).toBe(10 * 24 - 16);
      expect(popBodyText.style.breakWords).toBe(true);
      expect(popBodyText.style.fontSize).toBe(12);
      expect(popBodyText.style.lineHeight).toBe(Math.round(12 * 1.4));
      expect(popBodyText.tint).toBe(RENDERER_COLORS.annoLabelDefault);

      // 2. Headerless note collapses bodyTopY to 8 and uses lg=18px
      const hdrlessBody = (scene.annotationBackLayer.children[1] as Container)
        .children[0] as Container;
      const hdrlessBodyText = hdrlessBody.children.find((ch): ch is Text => ch instanceof Text);
      expect(hdrlessBodyText?.position.y).toBe(8);
      expect(hdrlessBodyText?.style.fontSize).toBe(18);
      expect(hdrlessBodyText?.style.lineHeight).toBe(Math.round(18 * 1.4));

      // 3. Empty & selected note shows '[Double-click to edit note...]' placeholder
      const emptyBody = (scene.annotationBackLayer.children[2] as Container)
        .children[0] as Container;
      const placeholderText = emptyBody.children.filter((ch): ch is Text => ch instanceof Text)[1];
      expect(placeholderText?.text).toBe('[Double-click to edit note...]');
      expect(placeholderText?.tint).toBe(RENDERER_COLORS.annoLabelPlaceholder);
      expect(placeholderText?.alpha).toBe(RENDERER_ALPHAS.annoLabelPlaceholder);

      // Shared assets.annoLabelStyles were never mutated
      expect(assets.annoLabelStyles.sm.wordWrap).toBe(false);
      expect(assets.annoLabelStyles.md.wordWrap).toBe(false);
      expect(assets.annoLabelStyles.lg.wordWrap).toBe(false);

      // Identical syncState & updateLiveSignals do NOT rebuild
      const popOuterBefore = scene.annotationBackLayer.children[0];
      scene.syncState({
        components: [populatedNote, headerlessNote, emptyNote],
        wires: [],
        customIcs: createCustomIcRegistry(),
        selectedComponentIds: [emptyNote.id],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes: new Map(),
        wireNodes: new Map(),
        junctionPoints: [],
        gridVisible: true,
      });
      expect(scene.annotationBackLayer.children[0]).toBe(popOuterBefore);
      expect(() =>
        scene.updateLiveSignals(new Uint8Array(8), 0, new Set(), () => undefined),
      ).not.toThrow();

      // LOD < 0.35 hides unselected body/header, keeps selected visible; 0.35 shows all
      scene.setCamera({ panX: 0, panY: 0, zoom: 0.3 }, { width: 1200, height: 900 });
      expect(popHeader.visible).toBe(false);
      expect(popBodyText.visible).toBe(false);
      expect(placeholderText?.visible).toBe(true);
      scene.setCamera({ panX: 0, panY: 0, zoom: 0.35 }, { width: 1200, height: 900 });
      expect(popHeader.visible).toBe(true);
      expect(popBodyText.visible).toBe(true);

      // Unselecting empty note hides placeholder cleanly, and changing params.text rebuilds sig
      const editedPop: PlacedComponent = {
        ...populatedNote,
        params: { ...populatedNote.params, text: 'Updated line 1' },
      };
      scene.syncState({
        components: [editedPop, headerlessNote, emptyNote],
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
      expect(scene.annotationBackLayer.children[0]).not.toBe(popOuterBefore);
      // Old populated entry resources were deterministically disposed on rebuild
      expect(popBodyText.mask ?? null).toBeNull();
      expect(popBodyText.destroyed).toBe(true);
      expect(popMask.destroyed).toBe(true);
      expect(popGfx.destroyed).toBe(true);
      expect(styleDestroySpy).toHaveBeenCalledTimes(2); // rebuilt pop + removed selected empty style

      // Empty unselected note omits placeholder (headerlessNote stays at index 0; editedPop at 1; emptyNote rebuilt at 2)
      const unselectedEmptyBody = (scene.annotationBackLayer.children[2] as Container)
        .children[0] as Container;
      expect(
        unselectedEmptyBody.children.filter((ch): ch is Text => ch instanceof Text),
      ).toHaveLength(1);

      // Scene.destroy() clears mask and destroys remaining clip masks, box graphics, and styles
      const editedPopBody = (scene.annotationBackLayer.children[1] as Container)
        .children[0] as Container;
      const editedMask = editedPopBody.children[2] as Graphics;
      const editedBodyText = editedPopBody.children[3] as Text;
      scene.destroy();
      expect(editedBodyText.mask ?? null).toBeNull();
      expect(editedBodyText.destroyed).toBe(true);
      expect(editedMask.destroyed).toBe(true);
      expect(styleDestroySpy).toHaveBeenCalledTimes(4);
    } finally {
      styleDestroySpy.mockRestore();
      scene.destroy();
      destroyRendererAssets(assets);
    }
  });

  it('renders anno_note in componentLayer with populated/empty indicators, below-card label in labelLayer, 0-deg lock, and LOD', () => {
    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);
    scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 1000, height: 800 });

    const populated: PlacedComponent = {
      id: asComponentId(410),
      typeId: 'anno_note',
      x: asGridX(2),
      y: asGridY(2),
      rotation: 90, // forced upright 0 deg
      label: 'Clock Note',
      params: { text: '50MHz crystal' },
    };
    const emptyUnlabeled: PlacedComponent = {
      id: asComponentId(411),
      typeId: 'anno_note',
      x: asGridX(6),
      y: asGridY(2),
      rotation: 0,
      label: '',
      params: { text: '   ' },
    };

    try {
      scene.syncState({
        components: [populated, emptyUnlabeled],
        wires: [],
        customIcs: createCustomIcRegistry(),
        selectedComponentIds: [populated.id],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes: new Map(),
        wireNodes: new Map(),
        junctionPoints: [],
        gridVisible: true,
      });

      expect(scene.componentLayer.children).toHaveLength(2);
      expect(scene.annotationBackLayer.children).toHaveLength(0);
      expect(scene.labelLayer.children).toHaveLength(2);

      // 0-deg rotation lock on bodyContainer
      const popOuter = scene.componentLayer.children[0] as Container;
      const popBody = popOuter.children[0] as Container;
      expect(popBody.rotation).toBe(0);
      // Populated lines context used
      const popLinesGfx = popBody.children[3] as Graphics;
      expect(popLinesGfx.context).toBe(assets.annoNoteLinesPopulated);
      expect(popLinesGfx.tint).toBe(RENDERER_COLORS.annoNoteLinePopulated);
      // NOTE micro-badge present
      const badge = popOuter.children.find((ch): ch is Text => ch instanceof Text);
      expect(badge?.text).toBe('NOTE');
      expect(badge?.tint).toBe(RENDERER_COLORS.annoNoteSelected);

      // Below-card optional label in labelLayer
      const popLabelContainer = scene.labelLayer.children[0] as Container;
      const popLabel = popLabelContainer.children[0] as Text;
      expect(popLabel.text).toBe('Clock Note');
      expect(popLabel.position.y).toBeGreaterThan(4 * 24);
      expect(popLabel.anchor.x).toBe(0.5);
      expect(popLabel.anchor.y).toBe(0);
      expect(popLabel.tint).toBe(RENDERER_COLORS.labelSelected);

      // Empty unlabeled anno_note uses empty lines context and produces zero labelLayer text / warning pill
      const emptyOuter = scene.componentLayer.children[1] as Container;
      const emptyBody = emptyOuter.children[0] as Container;
      const emptyLinesGfx = emptyBody.children[3] as Graphics;
      expect(emptyLinesGfx.context).toBe(assets.annoNoteLinesEmpty);
      expect(emptyLinesGfx.tint).toBe(RENDERER_COLORS.annoNoteLineEmpty);
      expect((scene.labelLayer.children[1] as Container).children).toHaveLength(0);

      // LOD < 0.35 hides unselected label (after unselecting) and micro-badge
      scene.syncState({
        components: [populated, emptyUnlabeled],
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
      // populated was rebuilt after unselecting, so it is now appended at index 1
      const unselectedLabel = (scene.labelLayer.children[1] as Container).children[0] as Text;
      const unselectedBadge = (scene.componentLayer.children[1] as Container).children.find(
        (ch): ch is Text => ch instanceof Text,
      );
      expect(unselectedLabel).toBeDefined();
      expect(unselectedBadge).toBeDefined();
      scene.setCamera({ panX: 0, panY: 0, zoom: 0.3 }, { width: 1000, height: 800 });
      expect(unselectedLabel.visible).toBe(false);
      expect(unselectedBadge?.visible).toBe(false);
      scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 1000, height: 800 });
      expect(unselectedLabel.visible).toBe(true);
      expect(unselectedBadge?.visible).toBe(true);
    } finally {
      scene.destroy();
      destroyRendererAssets(assets);
    }
  });

  it('renders anno_tunnel, io_const_1, dec_2to4/3to8, mux_4to1_8/8to1_1, seq_* live readouts, and io_ascii_input armed/capture HUD with ARCH-005 zero-rebuild updates', () => {
    const stage = new Container();
    const assets = createRendererAssets();
    const scene = new SchematicScene(stage, assets);

    const blankTunnel = makeComp(1, 'anno_tunnel', 0, 0);
    const namedTunnel = makeComp(2, 'anno_tunnel', 4, 0, {
      label: '  BUS_WR  ',
    });
    const const1 = makeComp(3, 'io_const_1', 8, 0);
    const dec2 = makeComp(4, 'dec_2to4', 12, 0);
    const dec3 = makeComp(5, 'dec_3to8', 18, 0);
    const mux4_8 = makeComp(6, 'mux_4to1_8', 24, 0);
    const mux8_1 = makeComp(7, 'mux_8to1_1', 30, 0);
    const reg8 = makeComp(8, 'seq_reg_8', 36, 0);
    const reg4 = makeComp(9, 'seq_reg_4', 42, 0);
    const pc8 = makeComp(10, 'seq_pc_8', 48, 0);
    const rf = makeComp(11, 'seq_regfile_4x8', 54, 0);
    const ring4 = makeComp(12, 'seq_ring_4', 62, 0);
    const asciiKey = makeComp(13, 'io_ascii_input', 68, 0, {
      label: 'KBD',
      params: { pinned: true },
    });

    const components = [
      blankTunnel,
      namedTunnel,
      const1,
      dec2,
      dec3,
      mux4_8,
      mux8_1,
      reg8,
      reg4,
      pc8,
      rf,
      ring4,
      asciiKey,
    ];

    const componentNodes = new Map<PlacedComponent['id'], Readonly<Record<string, NodeId>>>([
      [
        reg8.id,
        {
          q0: asNodeId(1),
          q1: asNodeId(2),
          q2: asNodeId(3),
          q3: asNodeId(4),
          q4: asNodeId(5),
          q5: asNodeId(6),
          q6: asNodeId(7),
          q7: asNodeId(8),
        },
      ],
      [
        reg4.id,
        {
          q0: asNodeId(9),
          q1: asNodeId(10),
          q2: asNodeId(11),
          q3: asNodeId(12),
        },
      ],
      [
        pc8.id,
        {
          q0: asNodeId(13),
          q1: asNodeId(14),
          q2: asNodeId(15),
          q3: asNodeId(16),
          q4: asNodeId(17),
          q5: asNodeId(18),
          q6: asNodeId(19),
          q7: asNodeId(20),
        },
      ],
      [
        rf.id,
        {
          qa0: asNodeId(21),
          qa1: asNodeId(22),
          qa2: asNodeId(23),
          qa3: asNodeId(24),
          qa4: asNodeId(25),
          qa5: asNodeId(26),
          qa6: asNodeId(27),
          qa7: asNodeId(28),
          qb0: asNodeId(29),
          qb1: asNodeId(30),
          qb2: asNodeId(31),
          qb3: asNodeId(32),
          qb4: asNodeId(33),
          qb5: asNodeId(34),
          qb6: asNodeId(35),
          qb7: asNodeId(36),
          ra0: asNodeId(37),
          ra1: asNodeId(38),
          rb0: asNodeId(39),
          rb1: asNodeId(40),
        },
      ],
      [
        ring4.id,
        {
          t0: asNodeId(41),
          t1: asNodeId(42),
          t2: asNodeId(43),
          t3: asNodeId(44),
        },
      ],
      [
        asciiKey.id,
        {
          out0: asNodeId(45),
          out1: asNodeId(46),
          out2: asNodeId(47),
          out3: asNodeId(48),
          out4: asNodeId(49),
          out5: asNodeId(50),
          out6: asNodeId(51),
          out7: asNodeId(52),
        },
      ],
    ]);

    try {
      scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 4000, height: 1200 });
      scene.syncState({
        components,
        wires: [],
        customIcs: createCustomIcRegistry(),
        selectedComponentIds: [],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes,
        wireNodes: new Map(),
        junctionPoints: [],
        gridVisible: true,
        pinnedEnabled: true,
        armedAsciiInputId: null,
      });

      expect(scene.componentLayer.children).toHaveLength(components.length);

      // Blank tunnel has amber warning outline + '! Needs label' pill; named tunnel has symbolStroke + trimmed 'BUS_WR'
      const blankTunnelBody = (scene.componentLayer.children[0] as Container)
        .children[0] as Container;
      const blankTunnelOutline = blankTunnelBody.children[1] as Graphics;
      expect(blankTunnelOutline.tint).toBe(RENDERER_COLORS.warningBright);
      const blankTunnelLabel = (scene.labelLayer.children[0] as Container).children.find(
        (ch): ch is Text => ch instanceof Text && ch.text === '! Needs label',
      );
      expect(blankTunnelLabel?.text).toBe('! Needs label');

      const namedTunnelBody = (scene.componentLayer.children[1] as Container)
        .children[0] as Container;
      const namedTunnelOutline = namedTunnelBody.children[1] as Graphics;
      expect(namedTunnelOutline.tint).toBe(RENDERER_COLORS.symbolStroke);
      const namedTunnelLabel = (scene.labelLayer.children[1] as Container).children.find(
        (ch): ch is Text => ch instanceof Text && ch.text === 'BUS_WR',
      );
      expect(namedTunnelLabel).toBeDefined();

      // io_ascii_input defaults to 65 ('A' / '0x41') in both world & HUD; arming updates in-place without rebuilding container
      const asciiOuterBefore = scene.componentLayer.children[12] as Container;
      const asciiBodyBefore = asciiOuterBefore.children[0] as Container;
      const asciiRing = asciiBodyBefore.children[1] as Graphics;
      const asciiPillBg = asciiBodyBefore.children[4] as Graphics;
      expect(asciiRing.visible).toBe(false);
      expect(asciiPillBg.visible).toBe(false);
      expect(asciiOuterBefore.children.some((ch) => ch instanceof Text && ch.text === 'A')).toBe(
        true,
      );
      expect(asciiOuterBefore.children.some((ch) => ch instanceof Text && ch.text === '0x41')).toBe(
        true,
      );

      scene.syncState({
        components,
        wires: [],
        customIcs: createCustomIcRegistry(),
        selectedComponentIds: [],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes,
        wireNodes: new Map(),
        junctionPoints: [],
        gridVisible: true,
        pinnedEnabled: true,
        armedAsciiInputId: asciiKey.id,
      });

      // Exact same outerContainer reference preserved (zero rebuild on arm!)
      expect(scene.componentLayer.children[12]).toBe(asciiOuterBefore);
      expect(asciiRing.visible).toBe(true);
      expect(asciiPillBg.visible).toBe(true);
      const asciiHudWrapper = scene.pinnedHudLayer.children[1] as Container;
      const asciiHudDisplay = asciiHudWrapper.children[4] as Container;
      expect(asciiHudDisplay.children[1]?.visible).toBe(true); // HUD armed ring

      // Live signal updates drive sequential readouts & io_ascii_input ('SPC' / '0x20') cleanly
      const nodeStates = new Uint8Array(64);
      // reg8 = 0x5A (bits 1,3,4,6) -> nodes 1..8: q1,q3,q4,q6 => 2,4,5,7
      nodeStates[2] = 1;
      nodeStates[4] = 1;
      nodeStates[5] = 1;
      nodeStates[7] = 1;
      // reg4 = 0xB -> nodes 9..12: q0,q1,q3 => 9,10,12
      nodeStates[9] = 1;
      nodeStates[10] = 1;
      nodeStates[12] = 1;
      // pc8 = 0xC3 -> nodes 13..20: q0,q1,q6,q7 => 13,14,19,20
      nodeStates[13] = 1;
      nodeStates[14] = 1;
      nodeStates[19] = 1;
      nodeStates[20] = 1;
      // regfile: ra=2 (ra1=38), qa=0x77, rb=1 (rb0=39), qb=0x11
      nodeStates[38] = 1;
      nodeStates[39] = 1;
      for (const n of [21, 22, 23, 25, 26, 27]) nodeStates[n] = 1; // 0x77
      nodeStates[29] = 1;
      nodeStates[33] = 1; // 0x11
      // ring4: t2=1 -> node 43
      nodeStates[43] = 1;
      // asciiKey: pending byte 0x20 ('SPC')
      const clearSpy = vi.spyOn(Graphics.prototype, 'clear');
      const addChildSpy = vi.spyOn(Container.prototype, 'addChild');
      try {
        scene.updateLiveSignals(
          nodeStates,
          64,
          new Set(),
          () => undefined,
          (id) => (id === asciiKey.id ? 0x20 : undefined),
        );
        expect(clearSpy).not.toHaveBeenCalled();
        expect(addChildSpy).not.toHaveBeenCalled();
      } finally {
        clearSpy.mockRestore();
        addChildSpy.mockRestore();
      }

      const reg8Outer = scene.componentLayer.children[7] as Container;
      expect(reg8Outer.children.some((ch) => ch instanceof Text && ch.text === '0x5A')).toBe(true);
      const reg4Outer = scene.componentLayer.children[8] as Container;
      expect(reg4Outer.children.some((ch) => ch instanceof Text && ch.text === '0xB')).toBe(true);
      const pc8Outer = scene.componentLayer.children[9] as Container;
      expect(pc8Outer.children.some((ch) => ch instanceof Text && ch.text === '0xC3')).toBe(true);
      const rfOuter = scene.componentLayer.children[10] as Container;
      expect(rfOuter.children.some((ch) => ch instanceof Text && ch.text === 'QA[R2]: 0x77')).toBe(
        true,
      );
      expect(rfOuter.children.some((ch) => ch instanceof Text && ch.text === 'QB[R1]: 0x11')).toBe(
        true,
      );
      const ring4Outer = scene.componentLayer.children[11] as Container;
      expect(ring4Outer.children.some((ch) => ch instanceof Text && ch.text === 'T2')).toBe(true);

      expect(asciiOuterBefore.children.some((ch) => ch instanceof Text && ch.text === 'SPC')).toBe(
        true,
      );
      expect(asciiOuterBefore.children.some((ch) => ch instanceof Text && ch.text === '0x20')).toBe(
        true,
      );
      expect(asciiHudDisplay.children.some((ch) => ch instanceof Text && ch.text === 'SPC')).toBe(
        true,
      );
      expect(asciiHudDisplay.children.some((ch) => ch instanceof Text && ch.text === '0x20')).toBe(
        true,
      );
    } finally {
      scene.destroy();
      destroyRendererAssets(assets);
    }
  });
});
