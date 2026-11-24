import { Container, Graphics } from 'pixi.js';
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
    });
    expect(computeGridLod(0.75, true)).toMatchObject({
      showGrid: true,
      showMinorDots: true,
      minorDotAlpha: 0.75,
      showMicroLabels: true,
      showPinDots: true,
      showUnselectedPrimaryLabels: true,
    });
    expect(computeGridLod(0.4, true)).toMatchObject({
      showMinorDots: false,
      showMicroLabels: false,
      showPinDots: false,
      showUnselectedPrimaryLabels: true,
    });
    expect(computeGridLod(0.3, true)).toMatchObject({
      showUnselectedPrimaryLabels: false,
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

    expect(stage.children).toHaveLength(2); // gridLayer + worldContainer
    expect(scene.worldContainer.children).toHaveLength(5); // wire, junction, component, label, overlay

    const customDef: SubcircuitDefinition = {
      id: asSubcircuitId('ic-1'),
      typeId: 'custom_buf' as CustomComponentTypeId,
      name: 'BUF',
      inputs: [{ name: 'in', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 }],
      outputs: [{ name: 'out', direction: 'output', x: asGridX(4), y: asGridY(0), bitWidth: 1 }],
      schematic: { components: [], wires: [] },
      updatedAt: '2026-01-01T00:00:00Z',
    };
    const customIcs = createCustomIcRegistry([customDef]);

    const sw = makeComp(1, 'io_switch', 2, 2, { label: 'SW1', params: { defaultState: 0 } });
    const ledOnScreen = makeComp(2, 'io_led', 6, 2, {
      label: 'LED1',
      params: { color: 'green' },
    });
    const ledOffScreen = makeComp(3, 'io_led', 200, 200, {
      label: 'FAR',
      params: { color: 'red' },
    });
    const portEmpty = makeComp(4, 'port_input', 2, 6, { label: '' });
    const clock = makeComp(5, 'io_clock', 2, 10, { params: { halfPeriodTicks: 5 } });
    const custom = makeComp(6, 'custom_buf' as CustomComponentTypeId, 10, 10, { label: 'U1' });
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

    const swDefaultOn = makeComp(1, 'io_switch', 1, 1, { params: { defaultState: 1 } });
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
      inputs: [{ name: 'a', direction: 'input', x: asGridX(0), y: asGridY(1), bitWidth: 1 }],
      outputs: [{ name: 'y', direction: 'output', x: asGridX(3), y: asGridY(1), bitWidth: 1 }],
      schematic: { components: [], wires: [] },
      updatedAt: '2026-11-23T00:00:00Z',
    };
    const expandedDef: SubcircuitDefinition = {
      ...baseDef,
      inputs: [
        { name: 'a', direction: 'input', x: asGridX(0), y: asGridY(1), bitWidth: 1 },
        { name: 'b', direction: 'input', x: asGridX(0), y: asGridY(2), bitWidth: 1 },
        { name: 'c', direction: 'input', x: asGridX(0), y: asGridY(3), bitWidth: 1 },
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
      inputs: [{ name: 'a', direction: 'input', x: asGridX(0), y: asGridY(1), bitWidth: 1 }],
      outputs: [
        { name: 'y1', direction: 'output', x: asGridX(3), y: asGridY(1), bitWidth: 1 },
        { name: 'y2', direction: 'output', x: asGridX(3), y: asGridY(3), bitWidth: 1 },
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
});
