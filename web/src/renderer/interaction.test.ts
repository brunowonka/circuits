import { describe, expect, it } from 'vitest';
import {
  type PlacedComponent,
  type SchematicDocument,
  type WireSegment,
  asComponentId,
  asGridX,
  asGridY,
  asWireId,
} from '../core';
import { computePinnedHudLayout } from './hitTest';
import { type InteractionContext, createCanvasInteractionController } from './interaction';
import { UNIT_PX } from './theme';

function makeComp(
  id: number,
  typeId: PlacedComponent['typeId'],
  x: number,
  y: number,
  rotation: PlacedComponent['rotation'] = 0,
): PlacedComponent {
  return {
    id: asComponentId(id),
    typeId,
    x: asGridX(x),
    y: asGridY(y),
    rotation,
    label: '',
    params: {},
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

function makeCtx(overrides: Partial<InteractionContext> = {}): InteractionContext {
  return {
    schematic: { components: [], wires: [] },
    toolMode: 'select',
    armedComponentTypeId: null,
    ghostRotation: 0,
    selectedComponentIds: [],
    selectedWireIds: [],
    snapToGrid: true,
    readOnly: false,
    camera: { panX: 0, panY: 0, zoom: 1.0 },
    viewport: { width: 800, height: 600 },
    ...overrides,
  };
}

describe('interaction.ts', () => {
  it('handles io_button press and guarantees single release across pointerup, pointerupoutside, pointercancel, blur, and dispose', () => {
    const btn = makeComp(1, 'io_button', 1, 1); // world [24..72, 24..72], actuator center (46, 48)
    const schematic: SchematicDocument = { components: [btn], wires: [] };

    // 1. pointerup
    const ctrl1 = createCanvasInteractionController(makeCtx({ schematic }));
    expect(
      ctrl1.handlePointerDown({
        pointerId: 1,
        button: 0,
        screenX: 46,
        screenY: 48,
      }),
    ).toEqual([{ type: 'press-button', componentId: btn.id }]);
    expect(ctrl1.getSnapshot().mode).toBe('pressing-button');
    expect(
      ctrl1.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: 200,
        screenY: 200,
      }),
    ).toEqual([{ type: 'release-button', componentId: btn.id }]);
    expect(ctrl1.getSnapshot().mode).toBe('idle');

    // 2. pointerupoutside
    const ctrl2 = createCanvasInteractionController(makeCtx({ schematic }));
    ctrl2.handlePointerDown({
      pointerId: 2,
      button: 0,
      screenX: 46,
      screenY: 48,
    });
    expect(
      ctrl2.handlePointerUp({ pointerId: 2, button: 0, screenX: 900, screenY: 900 }, true),
    ).toEqual([{ type: 'release-button', componentId: btn.id }]);

    // 3. pointercancel
    const ctrl3 = createCanvasInteractionController(makeCtx({ schematic }));
    ctrl3.handlePointerDown({
      pointerId: 3,
      button: 0,
      screenX: 46,
      screenY: 48,
    });
    expect(
      ctrl3.handlePointerCancel({
        pointerId: 3,
        button: 0,
        screenX: 46,
        screenY: 48,
      }),
    ).toEqual([{ type: 'release-button', componentId: btn.id }]);

    // 4. handleWindowBlur
    const ctrl4 = createCanvasInteractionController(makeCtx({ schematic }));
    ctrl4.handlePointerDown({
      pointerId: 4,
      button: 0,
      screenX: 46,
      screenY: 48,
    });
    expect(ctrl4.handleWindowBlur()).toEqual([{ type: 'release-button', componentId: btn.id }]);
    expect(ctrl4.handleWindowBlur()).toEqual([]);

    // 5. dispose
    const ctrl5 = createCanvasInteractionController(makeCtx({ schematic }));
    ctrl5.handlePointerDown({
      pointerId: 5,
      button: 0,
      screenX: 46,
      screenY: 48,
    });
    expect(ctrl5.dispose()).toEqual([{ type: 'release-button', componentId: btn.id }]);
  });

  it('toggles io_switch on inner rocker click without initiating drag or marquee on pointer jitter', () => {
    const sw = makeComp(1, 'io_switch', 1, 1); // rocker centered at (46, 48)
    const ctrl = createCanvasInteractionController(
      makeCtx({ schematic: { components: [sw], wires: [] } }),
    );
    expect(
      ctrl.handlePointerDown({
        pointerId: 1,
        button: 0,
        screenX: 46,
        screenY: 48,
      }),
    ).toEqual([{ type: 'toggle-switch', componentId: sw.id }]);
    expect(
      ctrl.handlePointerMove({
        pointerId: 1,
        button: 0,
        screenX: 60,
        screenY: 60,
      }),
    ).toEqual([]);
    expect(ctrl.getSnapshot().marqueeRect).toBeNull();
    expect(ctrl.getSnapshot().dragPreview).toBeNull();
    expect(
      ctrl.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: 60,
        screenY: 60,
      }),
    ).toEqual([]);
  });

  it('handles component drag with 4px threshold, Snap 1u vs Snap OFF preview, rubber-band preview, and integer commit', () => {
    const sw = makeComp(1, 'io_switch', 1, 1); // [24..72, 24..72], out (3,2) -> (72,48)
    const led = makeComp(2, 'io_led', 6, 1); // in (6,2) -> (144,48)
    const wire = makeWire('w1', 3, 2, 6, 2);
    const schematic: SchematicDocument = {
      components: [sw, led],
      wires: [wire],
    };

    // Outer frame corner (27, 27) hits component body, not inner rocker
    const ctrl = createCanvasInteractionController(
      makeCtx({ schematic, snapToGrid: false, selectedComponentIds: [sw.id] }),
    );
    ctrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 27,
      screenY: 27,
    });

    // <= 4px jitter does not trigger drag preview
    ctrl.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: 30,
      screenY: 27,
    });
    expect(ctrl.getSnapshot().dragPreview).toBeNull();

    // > 4px drag with Snap: OFF moves smoothly with landing outline and rubber-band plan
    ctrl.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: 27 + 30,
      screenY: 27 + 20,
    });
    const snap = ctrl.getSnapshot();
    expect(snap.mode).toBe('dragging-components');
    expect(snap.dragPreview?.visualOffsetX).toBe(30);
    expect(snap.dragPreview?.visualOffsetY).toBe(20);
    expect(snap.dragPreview?.landingGridDx).toBe(1);
    expect(snap.dragPreview?.landingGridDy).toBe(1);
    expect(snap.dragPreview?.showLandingOutline).toBe(true);
    expect(snap.dragPreview?.rubberBandPlan).not.toBeNull();

    // Release commits exact integer dx, dy
    expect(
      ctrl.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: 27 + 30,
        screenY: 27 + 20,
      }),
    ).toEqual([
      {
        type: 'move-components-rubberband',
        componentIds: [sw.id],
        dx: 1,
        dy: 1,
      },
    ]);

    // Snap: 1u quantizes visualOffset to 24px steps and hides landing outline
    const ctrlSnap = createCanvasInteractionController(
      makeCtx({ schematic, snapToGrid: true, selectedComponentIds: [sw.id] }),
    );
    ctrlSnap.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 27,
      screenY: 27,
    });
    ctrlSnap.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: 27 + 30,
      screenY: 27 + 20,
    });
    expect(ctrlSnap.getSnapshot().dragPreview?.visualOffsetX).toBe(UNIT_PX);
    expect(ctrlSnap.getSnapshot().dragPreview?.showLandingOutline).toBe(false);

    // Esc aborts drag without committing
    ctrlSnap.handleKeyDown({ key: 'Escape' });
    expect(ctrlSnap.getSnapshot().mode).toBe('idle');
  });

  it('supports marquee selection (> 4px), empty click clear-selection, and Shift additive union', () => {
    const c1 = makeComp(1, 'gate_not', 2, 2); // [48..96, 48..96]
    const c2 = makeComp(2, 'io_led', 10, 2); // [240..288, 48..96]
    const w1 = makeWire('w1', 4, 3, 6, 3); // [96..144, 72]
    const schematic: SchematicDocument = { components: [c1, c2], wires: [w1] };

    const ctrl = createCanvasInteractionController(
      makeCtx({ schematic, selectedComponentIds: [c2.id] }),
    );
    // <= 4px click on empty space clears selection
    ctrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 10,
      screenY: 10,
    });
    expect(
      ctrl.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: 12,
        screenY: 12,
      }),
    ).toEqual([{ type: 'clear-selection' }]);

    // Shift+marquee unions c1 + w1 with existing c2
    ctrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 40,
      screenY: 40,
      shiftKey: true,
    });
    ctrl.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: 120,
      screenY: 100,
      shiftKey: true,
    });
    expect(ctrl.getSnapshot().mode).toBe('marquee');
    expect(ctrl.getSnapshot().marqueeRect).not.toBeNull();
    expect(
      ctrl.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: 120,
        screenY: 100,
        shiftKey: true,
      }),
    ).toEqual([
      {
        type: 'select',
        componentIds: [c2.id, c1.id],
        wireIds: [w1.id],
      },
    ]);
  });

  it('supports Wire (W) click-click, drag-release, waypoints, T-junction wire snap, double-click open-grid commit, Esc/right-click cancel, and middle-pan preservation', () => {
    const src = makeComp(1, 'io_switch', 0, 0); // out (2, 1) -> (48, 24)
    const dst = makeComp(2, 'io_led', 6, 4); // in (6, 5) -> (144, 120)
    const existingWire = makeWire('w_bus', 4, 6, 8, 6); // y=144, x=96..192
    const schematic: SchematicDocument = {
      components: [src, dst],
      wires: [existingWire],
    };

    // 1. Click-click with waypoint + middle-pan preservation + orientation toggle
    const ctrl = createCanvasInteractionController(makeCtx({ schematic, toolMode: 'wire' }));
    ctrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 48,
      screenY: 24,
    });
    ctrl.handlePointerUp({ pointerId: 1, button: 0, screenX: 48, screenY: 24 });
    expect(ctrl.getSnapshot().mode).toBe('wiring');

    // Add waypoint at grid (4, 1)
    ctrl.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: 96,
      screenY: 24,
    });
    ctrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 96,
      screenY: 24,
    });
    ctrl.handlePointerUp({ pointerId: 1, button: 0, screenX: 96, screenY: 24 });
    expect(ctrl.getSnapshot().wiringPreview?.waypoints).toEqual([{ x: 4, y: 1 }]);

    // Middle-pan mid-route preserves waypoints!
    ctrl.handlePointerDown({
      pointerId: 2,
      button: 1,
      screenX: 100,
      screenY: 100,
    });
    ctrl.handlePointerMove({
      pointerId: 2,
      button: 1,
      screenX: 120,
      screenY: 110,
    });
    expect(ctrl.getSnapshot().mode).toBe('panning');
    ctrl.handlePointerUp({
      pointerId: 2,
      button: 1,
      screenX: 120,
      screenY: 110,
    });
    expect(ctrl.getSnapshot().mode).toBe('wiring');
    expect(ctrl.getSnapshot().wiringPreview?.waypoints).toEqual([{ x: 4, y: 1 }]);

    // Reset camera pan for predictable coords
    ctrl.updateContext(
      makeCtx({
        schematic,
        toolMode: 'wire',
        camera: { panX: 0, panY: 0, zoom: 1 },
      }),
    );
    ctrl.toggleWiringOrientation();
    expect(ctrl.getSnapshot().wiringPreview?.orientation).toBe('vertical-first');

    // Space does NOT toggle orientation (Space is Pan in WorkspaceLogic)
    ctrl.handleKeyDown({ key: ' ', code: 'Space' });
    expect(ctrl.getSnapshot().wiringPreview?.orientation).toBe('vertical-first');

    // Click dst pin (144, 120) -> commits route
    ctrl.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: 144,
      screenY: 120,
    });
    ctrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 144,
      screenY: 120,
    });
    const commitEff = ctrl.handlePointerUp({
      pointerId: 1,
      button: 0,
      screenX: 144,
      screenY: 120,
    });
    expect(commitEff).toHaveLength(1);
    expect(commitEff[0]?.type).toBe('commit-wire-route');
    expect(ctrl.getSnapshot().mode).toBe('idle');

    // 2. Drag-and-release onto existing wire T-junction commits directly
    ctrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 48,
      screenY: 24,
    });
    ctrl.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: 120,
      screenY: 144,
    });
    const dragWireCommit = ctrl.handlePointerUp({
      pointerId: 1,
      button: 0,
      screenX: 120,
      screenY: 144,
    });
    expect(dragWireCommit[0]?.type).toBe('commit-wire-route');

    // 3. Double-click on empty grid commits open-ended route
    ctrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 48,
      screenY: 24,
    });
    ctrl.handlePointerUp({ pointerId: 1, button: 0, screenX: 48, screenY: 24 });
    ctrl.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: 240,
      screenY: 24,
    });
    ctrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 240,
      screenY: 24,
      detail: 1,
    });
    ctrl.handlePointerUp({
      pointerId: 1,
      button: 0,
      screenX: 240,
      screenY: 24,
      detail: 1,
    });
    ctrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 240,
      screenY: 24,
      detail: 2,
    });
    const dblCommit = ctrl.handlePointerUp({
      pointerId: 1,
      button: 0,
      screenX: 240,
      screenY: 24,
      detail: 2,
    });
    expect(dblCommit).toEqual([
      {
        type: 'commit-wire-route',
        points: [
          { x: 2, y: 1 },
          { x: 10, y: 1 },
        ],
      },
    ]);

    // 4. Right-click and Esc cancel active wiring
    ctrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 48,
      screenY: 24,
    });
    ctrl.handlePointerUp({ pointerId: 1, button: 0, screenX: 48, screenY: 24 });
    ctrl.handlePointerDown({
      pointerId: 1,
      button: 2,
      screenX: 48,
      screenY: 24,
    });
    expect(ctrl.getSnapshot().mode).toBe('idle');
  });

  it('handles ghost placement preview (Snap 1u vs OFF), commit, cancel, wheel zoom, and readOnly Mode A2', () => {
    const ctrl = createCanvasInteractionController(
      makeCtx({
        armedComponentTypeId: 'gate_and',
        ghostRotation: 90,
        snapToGrid: false,
      }),
    );
    ctrl.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: 120,
      screenY: 120,
    });
    const snap = ctrl.getSnapshot();
    expect(snap.mode).toBe('placing-ghost');
    expect(snap.ghostPreview?.showLandingOutline).toBe(true);
    expect(snap.ghostPreview?.rotation).toBe(90);

    expect(snap.ghostPreview).not.toBeNull();
    if (snap.ghostPreview === null) return;

    expect(
      ctrl.handlePointerDown({
        pointerId: 1,
        button: 0,
        screenX: 120,
        screenY: 120,
      }),
    ).toEqual([
      {
        type: 'place-component',
        typeId: 'gate_and',
        x: snap.ghostPreview.landingGridX,
        y: snap.ghostPreview.landingGridY,
        rotation: 90,
      },
    ]);
    ctrl.handlePointerUp({
      pointerId: 1,
      button: 0,
      screenX: 120,
      screenY: 120,
    });

    // Right-click or Esc cancels armed placement
    expect(
      ctrl.handlePointerDown({
        pointerId: 1,
        button: 2,
        screenX: 120,
        screenY: 120,
      }),
    ).toEqual([{ type: 'cancel-armed-placement' }]);

    // Wheel zoom anchors cursor
    const wheelEff = ctrl.handleWheel({
      screenX: 400,
      screenY: 300,
      deltaY: -100,
    });
    expect(wheelEff[0]?.type).toBe('zoom-percent-changed');

    // Read-only Mode A2 blocks component edits/clicks while allowing left-drag pan + wheel zoom
    const btn = makeComp(1, 'io_button', 1, 1);
    const ro = createCanvasInteractionController(
      makeCtx({ schematic: { components: [btn], wires: [] }, readOnly: true }),
    );
    expect(
      ro.handlePointerDown({
        pointerId: 1,
        button: 0,
        screenX: 46,
        screenY: 48,
      }),
    ).toEqual([]);
    expect(ro.getSnapshot().mode).toBe('panning');
    const panEff = ro.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: 66,
      screenY: 68,
    });
    expect(panEff).toEqual([{ type: 'camera-changed', camera: { panX: 20, panY: 20, zoom: 1.0 } }]);
    expect(ro.handleWheel({ screenX: 100, screenY: 100, deltaY: -100 })[0]?.type).toBe(
      'zoom-percent-changed',
    );
  });

  it('restores suspended wiring cleanly on window blur and cancels suspended wiring on right-click', () => {
    const ctrl = createCanvasInteractionController(makeCtx({ toolMode: 'wire' }));

    // Start multi-waypoint wire at (2, 1) with waypoint (4, 1)
    ctrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 48,
      screenY: 24,
    });
    ctrl.handlePointerUp({ pointerId: 1, button: 0, screenX: 48, screenY: 24 });
    ctrl.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: 96,
      screenY: 24,
    });
    ctrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 96,
      screenY: 24,
    });
    ctrl.handlePointerUp({ pointerId: 1, button: 0, screenX: 96, screenY: 24 });
    expect(ctrl.getSnapshot().wiringPreview?.waypoints).toEqual([{ x: 4, y: 1 }]);

    // Middle-pan suspends wiring, then window blur occurs
    ctrl.handlePointerDown({
      pointerId: 2,
      button: 1,
      screenX: 100,
      screenY: 100,
    });
    expect(ctrl.getSnapshot().mode).toBe('panning');
    ctrl.handleWindowBlur();

    // Suspended wiring is restored immediately with waypoints intact and no zombie state
    expect(ctrl.getSnapshot().mode).toBe('wiring');
    expect(ctrl.getSnapshot().wiringPreview?.start).toEqual({ x: 2, y: 1 });
    expect(ctrl.getSnapshot().wiringPreview?.waypoints).toEqual([{ x: 4, y: 1 }]);

    // Cancel active wiring, start new wire at (0, 0), middle-pan + release must not resurrect (2, 1)
    ctrl.handleKeyDown({ key: 'Escape' });
    expect(ctrl.getSnapshot().mode).toBe('idle');
    ctrl.handlePointerDown({ pointerId: 1, button: 0, screenX: 0, screenY: 0 });
    ctrl.handlePointerUp({ pointerId: 1, button: 0, screenX: 0, screenY: 0 });
    ctrl.handlePointerDown({
      pointerId: 2,
      button: 1,
      screenX: 100,
      screenY: 100,
    });
    ctrl.handlePointerUp({
      pointerId: 2,
      button: 1,
      screenX: 100,
      screenY: 100,
    });
    expect(ctrl.getSnapshot().wiringPreview?.start).toEqual({ x: 0, y: 0 });

    // Right-click during middle-pan cancels suspended wiring so middle-release returns to idle
    ctrl.handlePointerDown({
      pointerId: 2,
      button: 1,
      screenX: 100,
      screenY: 100,
    });
    ctrl.handlePointerDown({
      pointerId: 3,
      button: 2,
      screenX: 100,
      screenY: 100,
    });
    ctrl.handlePointerUp({
      pointerId: 2,
      button: 1,
      screenX: 100,
      screenY: 100,
    });
    expect(ctrl.getSnapshot().mode).toBe('idle');
  });

  it('emits camera-changed on handleWheel when zoom clamps within same rounded percent (0.014 -> 0.01) and allows scrolling below 0.25', () => {
    const ctrlSub25 = createCanvasInteractionController(
      makeCtx({ camera: { panX: 10, panY: 20, zoom: 0.25 } }),
    );
    const sub25Effs = ctrlSub25.handleWheel({
      screenX: 400,
      screenY: 300,
      deltaY: 120,
    });
    expect(sub25Effs).toHaveLength(1);
    expect(sub25Effs[0]?.type).toBe('zoom-percent-changed');
    if (sub25Effs[0]?.type === 'zoom-percent-changed') {
      expect(sub25Effs[0].zoomPercent).toBe(21);
      expect(sub25Effs[0].camera.zoom).toBeCloseTo(0.21, 9);
    }

    const ctrl = createCanvasInteractionController(
      makeCtx({ camera: { panX: 10, panY: 20, zoom: 0.014 } }),
    );
    const effs = ctrl.handleWheel({ screenX: 400, screenY: 300, deltaY: 120 });
    expect(effs).toHaveLength(1);
    expect(effs[0]?.type).toBe('camera-changed');
    if (effs[0]?.type === 'camera-changed') {
      expect(effs[0].camera.zoom).toBe(0.01);
    }

    // Already clamped at 0.01 -> further scroll down emits no effects
    expect(ctrl.handleWheel({ screenX: 400, screenY: 300, deltaY: 120 })).toEqual([]);
  });

  it('ignores left-click while middle-mouse pan is active so suspended wiring stays intact', () => {
    const ctrl = createCanvasInteractionController(makeCtx({ toolMode: 'wire' }));
    ctrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 48,
      screenY: 24,
    });
    ctrl.handlePointerUp({ pointerId: 1, button: 0, screenX: 48, screenY: 24 });
    expect(ctrl.getSnapshot().mode).toBe('wiring');

    // Start middle-mouse pan (suspends wiring)
    ctrl.handlePointerDown({
      pointerId: 2,
      button: 1,
      screenX: 100,
      screenY: 100,
    });
    expect(ctrl.getSnapshot().mode).toBe('panning');

    // Left-click during active middle-pan must not clobber panState or suspendedWiringState
    expect(
      ctrl.handlePointerDown({
        pointerId: 3,
        button: 0,
        screenX: 140,
        screenY: 140,
      }),
    ).toEqual([]);
    expect(ctrl.getSnapshot().mode).toBe('panning');

    // Releasing middle-mouse restores suspended wiring cleanly
    ctrl.handlePointerUp({
      pointerId: 2,
      button: 1,
      screenX: 120,
      screenY: 120,
    });
    expect(ctrl.getSnapshot().mode).toBe('wiring');
    expect(ctrl.getSnapshot().wiringPreview?.start).toEqual({ x: 2, y: 1 });
  });

  it('ignores non-matching button pointerup on shared pointerId while pan is active', () => {
    const ctrl = createCanvasInteractionController(makeCtx());

    // Start middle-mouse pan on pointerId 1
    ctrl.handlePointerDown({
      pointerId: 1,
      button: 1,
      screenX: 100,
      screenY: 100,
    });
    expect(ctrl.getSnapshot().mode).toBe('panning');

    // Left-click down + up on the same pointerId 1 must not end the active middle-mouse pan
    expect(
      ctrl.handlePointerDown({
        pointerId: 1,
        button: 0,
        screenX: 110,
        screenY: 110,
      }),
    ).toEqual([]);
    expect(
      ctrl.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: 110,
        screenY: 110,
      }),
    ).toEqual([]);
    expect(ctrl.getSnapshot().mode).toBe('panning');

    // Releasing middle-mouse button ends pan cleanly
    ctrl.handlePointerUp({
      pointerId: 1,
      button: 1,
      screenX: 120,
      screenY: 120,
    });
    expect(ctrl.getSnapshot().mode).toBe('idle');
  });

  it('cleans up active left-button press, drag, marquee, and suspended wiring when BUTTON_MIDDLE is chorded on shared pointerId and BUTTON_LEFT releases first', () => {
    const btn = makeComp(1, 'io_button', 1, 1);
    const gate = makeComp(2, 'gate_not', 8, 1);
    const ctx = makeCtx({ schematic: { components: [btn, gate], wires: [] } });

    // 1. io_button press + middle-pan -> left up first -> middle up
    const ctrlBtn = createCanvasInteractionController(ctx);
    expect(
      ctrlBtn.handlePointerDown({
        pointerId: 1,
        button: 0,
        screenX: 46,
        screenY: 48,
      }),
    ).toEqual([{ type: 'press-button', componentId: btn.id }]);
    ctrlBtn.handlePointerDown({
      pointerId: 1,
      button: 1,
      screenX: 46,
      screenY: 48,
    });
    expect(
      ctrlBtn.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: 46,
        screenY: 48,
      }),
    ).toEqual([{ type: 'release-button', componentId: btn.id }]);
    expect(ctrlBtn.getSnapshot().mode).toBe('panning');
    ctrlBtn.handlePointerUp({
      pointerId: 1,
      button: 1,
      screenX: 60,
      screenY: 60,
    });
    expect(ctrlBtn.getSnapshot().mode).toBe('idle');

    // 2. Component drag + middle-pan -> left up first -> middle up
    const ctrlDrag = createCanvasInteractionController(ctx);
    ctrlDrag.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 8 * UNIT_PX + 24,
      screenY: UNIT_PX + 24,
    });
    ctrlDrag.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: 8 * UNIT_PX + 72,
      screenY: UNIT_PX + 24,
    });
    ctrlDrag.handlePointerDown({
      pointerId: 1,
      button: 1,
      screenX: 8 * UNIT_PX + 72,
      screenY: UNIT_PX + 24,
    });
    expect(
      ctrlDrag.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: 8 * UNIT_PX + 72,
        screenY: UNIT_PX + 24,
      }),
    ).toEqual([
      {
        type: 'move-components-rubberband',
        componentIds: [gate.id],
        dx: 2,
        dy: 0,
      },
    ]);
    expect(ctrlDrag.getSnapshot().dragPreview).toBeNull();
    ctrlDrag.handlePointerUp({
      pointerId: 1,
      button: 1,
      screenX: 8 * UNIT_PX + 80,
      screenY: UNIT_PX + 32,
    });
    expect(ctrlDrag.getSnapshot().mode).toBe('idle');

    // 3. Suspended wiring guarded while panState is active even on left-up
    const ctrlWire = createCanvasInteractionController(makeCtx({ toolMode: 'wire' }));
    ctrlWire.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 48,
      screenY: 48,
    });
    ctrlWire.handlePointerDown({
      pointerId: 1,
      button: 1,
      screenX: 48,
      screenY: 48,
    });
    expect(
      ctrlWire.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: 96,
        screenY: 48,
      }),
    ).toEqual([]);
    expect(ctrlWire.getSnapshot().mode).toBe('panning');
    ctrlWire.handlePointerUp({
      pointerId: 1,
      button: 1,
      screenX: 96,
      screenY: 48,
    });
    expect(ctrlWire.getSnapshot().mode).toBe('wiring');
    expect(ctrlWire.getSnapshot().wiringPreview?.waypoints).toEqual([]);
  });

  it('emits step-byte-input on io_input_8 inc/dec zones, tracks pressedActuator, swallows drag, and allows drag from center well', () => {
    const input8 = makeComp(1, 'io_input_8', 0, 0); // 120x216 at (0,0); inc=(52,43), well=(52,118), dec=(52,173)
    const ctrl = createCanvasInteractionController(
      makeCtx({ schematic: { components: [input8], wires: [] } }),
    );

    // Hover over inc zone reports actuatorId 'input8-inc'
    ctrl.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: 52,
      screenY: 43,
    });
    expect(ctrl.getSnapshot().hover).toEqual({
      kind: 'inner-actuator',
      componentId: input8.id,
      actuatorId: 'input8-inc',
    });
    expect(ctrl.getSnapshot().cursor).toBe('pointer');

    // Click inc zone emits +1, sets pressedActuator, does not select or drag
    expect(
      ctrl.handlePointerDown({
        pointerId: 1,
        button: 0,
        screenX: 52,
        screenY: 43,
      }),
    ).toEqual([{ type: 'step-byte-input', componentId: input8.id, delta: 1 }]);
    expect(ctrl.getSnapshot().pressedActuator).toEqual({
      componentId: input8.id,
      actuatorId: 'input8-inc',
    });
    expect(
      ctrl.handlePointerMove({
        pointerId: 1,
        button: 0,
        screenX: 120,
        screenY: 43,
      }),
    ).toEqual([]);
    expect(ctrl.getSnapshot().dragPreview).toBeNull();
    expect(
      ctrl.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: 52,
        screenY: 43,
      }),
    ).toEqual([]);
    expect(ctrl.getSnapshot().pressedActuator).toBeNull();

    // Click dec zone emits -1 and clears pressedActuator on pointercancel
    expect(
      ctrl.handlePointerDown({
        pointerId: 2,
        button: 0,
        screenX: 52,
        screenY: 173,
      }),
    ).toEqual([{ type: 'step-byte-input', componentId: input8.id, delta: -1 }]);
    expect(ctrl.getSnapshot().pressedActuator).toEqual({
      componentId: input8.id,
      actuatorId: 'input8-dec',
    });
    expect(
      ctrl.handlePointerCancel({
        pointerId: 2,
        button: 0,
        screenX: 52,
        screenY: 173,
      }),
    ).toEqual([]);
    expect(ctrl.getSnapshot().pressedActuator).toBeNull();

    // Clicking center readout well selects & starts drag instead of stepping
    expect(
      ctrl.handlePointerDown({
        pointerId: 3,
        button: 0,
        screenX: 52,
        screenY: 118,
      }),
    ).toEqual([{ type: 'select', componentIds: [input8.id], wireIds: [] }]);
    ctrl.handlePointerMove({
      pointerId: 3,
      button: 0,
      screenX: 76,
      screenY: 118,
    });
    expect(ctrl.getSnapshot().dragPreview).not.toBeNull();
    expect(
      ctrl.handlePointerUp({
        pointerId: 3,
        button: 0,
        screenX: 76,
        screenY: 118,
      }),
    ).toEqual([
      {
        type: 'move-components-rubberband',
        componentIds: [input8.id],
        dx: 1,
        dy: 0,
      },
    ]);
  });

  it('supports 4-corner anno_box resize with 1u snapping, [2..100] clamping, stationary opposite corner, cursors, and cancel guards', () => {
    const box: PlacedComponent = {
      id: asComponentId(10),
      typeId: 'anno_box',
      x: asGridX(10),
      y: asGridY(10),
      rotation: 0,
      label: 'Stage',
      params: { width: 8, height: 6, lineStyle: 'dashed' },
    };
    const schematic: SchematicDocument = { components: [box], wires: [] };
    const ctrl = createCanvasInteractionController(
      makeCtx({ schematic, selectedComponentIds: [box.id] }),
    );

    // Corner handle world coords (outset = 6px):
    // NW=(234, 234), NE=(438, 234), SW=(234, 390), SE=(438, 390)
    ctrl.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: 234,
      screenY: 234,
    });
    expect(ctrl.getSnapshot().hover).toEqual({
      kind: 'resize-handle',
      componentId: box.id,
      corner: 'nw',
    });
    expect(ctrl.getSnapshot().cursor).toBe('nwse-resize');

    ctrl.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: 438,
      screenY: 234,
    });
    expect(ctrl.getSnapshot().cursor).toBe('nesw-resize');

    // Drag NW handle up-left by 2u (-48px) and test clamping to min 2u without drifting anchor (18, 16)
    ctrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 234,
      screenY: 234,
    });
    expect(ctrl.getSnapshot().mode).toBe('resizing-annotation');
    expect(ctrl.getSnapshot().cursor).toBe('nwse-resize');

    ctrl.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: 234 - 2 * UNIT_PX,
      screenY: 234 - 1 * UNIT_PX,
    });
    expect(ctrl.getSnapshot().resizePreview).toEqual({
      componentId: box.id,
      corner: 'nw',
      x: 8,
      y: 9,
      width: 10,
      height: 7,
    });

    // Drag NW far past SE anchor (+20u) -> clamps to width=2, height=2, anchor (18,16) stays at (16+2, 14+2)
    ctrl.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: 234 + 20 * UNIT_PX,
      screenY: 234 + 20 * UNIT_PX,
    });
    expect(ctrl.getSnapshot().resizePreview).toEqual({
      componentId: box.id,
      corner: 'nw',
      x: 16,
      y: 14,
      width: 2,
      height: 2,
    });

    expect(
      ctrl.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: 234 + 20 * UNIT_PX,
        screenY: 234 + 20 * UNIT_PX,
      }),
    ).toEqual([
      {
        type: 'resize-annotation-box',
        componentId: box.id,
        x: asGridX(16),
        y: asGridY(14),
        width: 2,
        height: 2,
      },
    ]);
    expect(ctrl.getSnapshot().mode).toBe('idle');
    expect(ctrl.getSnapshot().resizePreview).toBeNull();

    // SE drag clamps max to 100u and no-op release emits nothing
    ctrl.handlePointerDown({
      pointerId: 2,
      button: 0,
      screenX: 438,
      screenY: 390,
    });
    ctrl.handlePointerMove({
      pointerId: 2,
      button: 0,
      screenX: 438 + 200 * UNIT_PX,
      screenY: 390 + 200 * UNIT_PX,
    });
    expect(ctrl.getSnapshot().resizePreview).toEqual({
      componentId: box.id,
      corner: 'se',
      x: 10,
      y: 10,
      width: 100,
      height: 100,
    });
    // Cancel with Escape -> no effect emitted
    ctrl.handleKeyDown({ key: 'Escape' });
    expect(ctrl.getSnapshot().mode).toBe('idle');
    expect(
      ctrl.handlePointerUp({
        pointerId: 2,
        button: 0,
        screenX: 438,
        screenY: 390,
      }),
    ).toEqual([]);

    // Right-click, pointercancel, and handleWindowBlur abort resize cleanly
    ctrl.handlePointerDown({
      pointerId: 3,
      button: 0,
      screenX: 438,
      screenY: 234,
    });
    ctrl.handlePointerMove({
      pointerId: 3,
      button: 0,
      screenX: 486,
      screenY: 210,
    });
    expect(ctrl.getSnapshot().mode).toBe('resizing-annotation');
    ctrl.handlePointerDown({
      pointerId: 4,
      button: 2,
      screenX: 486,
      screenY: 210,
    });
    expect(ctrl.getSnapshot().mode).toBe('idle');

    ctrl.handlePointerDown({
      pointerId: 5,
      button: 0,
      screenX: 234,
      screenY: 390,
    });
    ctrl.handlePointerMove({
      pointerId: 5,
      button: 0,
      screenX: 210,
      screenY: 414,
    });
    expect(ctrl.getSnapshot().mode).toBe('resizing-annotation');
    ctrl.handlePointerCancel({
      pointerId: 5,
      button: 0,
      screenX: 210,
      screenY: 414,
    });
    expect(ctrl.getSnapshot().mode).toBe('idle');

    ctrl.handlePointerDown({
      pointerId: 6,
      button: 0,
      screenX: 234,
      screenY: 390,
    });
    ctrl.handlePointerMove({
      pointerId: 6,
      button: 0,
      screenX: 210,
      screenY: 414,
    });
    ctrl.handleWindowBlur();
    expect(ctrl.getSnapshot().mode).toBe('idle');
  });

  it('locks armed annotation ghost preview to upright 0° and allows hollow-interior marquee + border drag', () => {
    const box: PlacedComponent = {
      id: asComponentId(1),
      typeId: 'anno_box',
      x: asGridX(2),
      y: asGridY(2),
      rotation: 0,
      label: 'Stage',
      params: { width: 10, height: 8, lineStyle: 'dashed' },
    }; // [48..288, 48..240]
    const gate = makeComp(2, 'gate_not', 5, 4); // [120..168, 96..144]
    const label: PlacedComponent = {
      id: asComponentId(3),
      typeId: 'anno_label',
      x: asGridX(5),
      y: asGridY(7),
      rotation: 0,
      label: 'Clock Path',
      params: { fontSize: 'md' },
    };

    // Armed anno_box ignores ghostRotation=90 and stays 0°
    const ghostCtrl = createCanvasInteractionController(
      makeCtx({ armedComponentTypeId: 'anno_box', ghostRotation: 90 }),
    );
    ghostCtrl.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: 200,
      screenY: 200,
    });
    expect(ghostCtrl.getSnapshot().ghostPreview?.rotation).toBe(0);
    const placeEffects = ghostCtrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 200,
      screenY: 200,
    });
    expect(placeEffects[0]).toMatchObject({
      type: 'place-component',
      typeId: 'anno_box',
      rotation: 0,
    });

    // Marquee inside hollow interior selects gate + label, skips anno_box
    const ctrl = createCanvasInteractionController(
      makeCtx({ schematic: { components: [box, gate, label], wires: [] } }),
    );
    ctrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 110,
      screenY: 90,
    });
    ctrl.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: 220,
      screenY: 200,
    });
    expect(
      ctrl.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: 220,
        screenY: 200,
      }),
    ).toEqual([{ type: 'select', componentIds: [gate.id, label.id], wireIds: [] }]);

    // Dragging anno_box by its border moves it
    ctrl.handlePointerDown({
      pointerId: 2,
      button: 0,
      screenX: 160,
      screenY: 48,
    });
    ctrl.handlePointerMove({
      pointerId: 2,
      button: 0,
      screenX: 160 + 48,
      screenY: 48 + 24,
    });
    expect(
      ctrl.handlePointerUp({
        pointerId: 2,
        button: 0,
        screenX: 160 + 48,
        screenY: 48 + 24,
      }),
    ).toEqual([
      {
        type: 'move-components-rubberband',
        componentIds: [box.id],
        dx: 2,
        dy: 1,
      },
    ]);
  });

  it('emits open-memory-detail on double-click of mem_rw_64k body in Select mode and gates readOnly, tool modes, pins, and drags', () => {
    const ram = makeComp(1, 'mem_rw_64k', 0, 0); // 7x30u -> 168x720px; body center ~(96, 120)
    const rom: PlacedComponent = {
      ...makeComp(2, 'mem_rw_64k', 12, 0),
      params: { readOnly: true },
    };
    const alu = makeComp(3, 'arith_alu_8', 24, 0);
    const schematic: SchematicDocument = {
      components: [ram, rom, alu],
      wires: [],
    };

    const ctrl = createCanvasInteractionController(makeCtx({ schematic }));

    // 1. Single-click selects RAM without opening modal
    expect(
      ctrl.handlePointerDown({
        pointerId: 1,
        button: 0,
        screenX: 96,
        screenY: 120,
        detail: 1,
      }),
    ).toEqual([{ type: 'select', componentIds: [ram.id], wireIds: [] }]);
    expect(
      ctrl.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: 96,
        screenY: 120,
        detail: 1,
      }),
    ).toEqual([]);

    // 2. Second click with detail: 2 emits open-memory-detail
    const selectReadyCtrl = createCanvasInteractionController(
      makeCtx({ schematic, selectedComponentIds: [ram.id] }),
    );
    expect(
      selectReadyCtrl.handlePointerDown({
        pointerId: 1,
        button: 0,
        screenX: 96,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([]);
    expect(
      selectReadyCtrl.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: 96,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([{ type: 'open-memory-detail', componentId: ram.id }]);

    // 3. handleDoubleClick opens ROM (params.readOnly === true must NOT block modal)
    const romWorldX = 12 * UNIT_PX + 96;
    const romWorldY = 120;
    expect(
      ctrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: romWorldX,
        screenY: romWorldY,
        detail: 2,
      }),
    ).toEqual([{ type: 'open-memory-detail', componentId: rom.id }]);

    // 4. Drag past threshold suppresses open-memory-detail even if detail >= 2
    selectReadyCtrl.handlePointerDown({
      pointerId: 2,
      button: 0,
      screenX: 96,
      screenY: 120,
      detail: 2,
    });
    selectReadyCtrl.handlePointerMove({
      pointerId: 2,
      button: 0,
      screenX: 120,
      screenY: 120,
    });
    expect(
      selectReadyCtrl.handlePointerUp({
        pointerId: 2,
        button: 0,
        screenX: 120,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([
      {
        type: 'move-components-rubberband',
        componentIds: [ram.id],
        dx: 1,
        dy: 0,
      },
    ]);

    // 5. Suppressed when outside === true, clicking a pin, modifier keys, non-memory part, readOnly (Peek), wire, pan, or armed placement
    expect(
      selectReadyCtrl.handlePointerUp(
        { pointerId: 3, button: 0, screenX: 96, screenY: 120, detail: 2 },
        true,
      ),
    ).toEqual([]);
    // Pin a0 at (0, 24)
    expect(
      ctrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 0,
        screenY: 24,
        detail: 2,
      }),
    ).toEqual([]);
    expect(
      ctrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 96,
        screenY: 120,
        shiftKey: true,
        detail: 2,
      }),
    ).toEqual([]);
    // ALU at x=24 -> 576 + 80 = 656
    expect(
      ctrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 656,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([]);

    for (const blockedCtx of [
      makeCtx({ schematic, readOnly: true }),
      makeCtx({ schematic, toolMode: 'wire' }),
      makeCtx({ schematic, toolMode: 'pan' }),
      makeCtx({ schematic, armedComponentTypeId: 'gate_not' }),
    ]) {
      const blocked = createCanvasInteractionController(blockedCtx);
      expect(
        blocked.handleDoubleClick({
          pointerId: 0,
          button: 0,
          screenX: 96,
          screenY: 120,
          detail: 2,
        }),
      ).toEqual([]);
    }
  });

  it('suppresses handleDoubleClick after a >4px drag, outside release, additive deselect, or cancelled gesture (DEFECT-M4-01), then allows subsequent clean double-click', () => {
    const ram = makeComp(1, 'mem_rw_64k', 0, 0);
    const box: PlacedComponent = {
      id: asComponentId(2),
      typeId: 'anno_box',
      x: asGridX(10),
      y: asGridY(0),
      rotation: 0,
      label: 'Box',
      params: { width: 4, height: 4, lineStyle: 'dashed' },
    };
    const schematic: SchematicDocument = { components: [ram, box], wires: [] };

    // 1. Exact DEFECT-M4-01 sequence: click -> quick press + 6px drag -> pointerup(detail: 2) -> handleDoubleClick(detail: 2)
    const ctrl = createCanvasInteractionController(makeCtx({ schematic }));
    ctrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 96,
      screenY: 120,
      detail: 1,
    });
    ctrl.handlePointerUp({
      pointerId: 1,
      button: 0,
      screenX: 96,
      screenY: 120,
      detail: 1,
    });
    ctrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 96,
      screenY: 120,
      detail: 2,
    });
    ctrl.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: 102,
      screenY: 120,
    });
    expect(
      ctrl.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: 102,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([]);
    expect(
      ctrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 102,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([]);

    // Subsequent clean native double-click opens once
    ctrl.handlePointerDown({
      pointerId: 2,
      button: 0,
      screenX: 102,
      screenY: 120,
      detail: 0,
    });
    expect(
      ctrl.handlePointerUp({
        pointerId: 2,
        button: 0,
        screenX: 102,
        screenY: 120,
        detail: 0,
      }),
    ).toEqual([]);
    expect(
      ctrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 102,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([{ type: 'open-memory-detail', componentId: ram.id }]);

    // 2. Outside pointerup suppresses subsequent handleDoubleClick
    ctrl.handlePointerDown({
      pointerId: 3,
      button: 0,
      screenX: 96,
      screenY: 120,
      detail: 2,
    });
    expect(
      ctrl.handlePointerUp({ pointerId: 3, button: 0, screenX: 96, screenY: 120, detail: 2 }, true),
    ).toEqual([]);
    expect(
      ctrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 96,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([]);

    // 3. Additive deselect (Shift-click on selected RAM) suppresses subsequent handleDoubleClick even without shiftKey on dblclick
    const selectedCtrl = createCanvasInteractionController(
      makeCtx({ schematic, selectedComponentIds: [ram.id] }),
    );
    selectedCtrl.handlePointerDown({
      pointerId: 4,
      button: 0,
      screenX: 96,
      screenY: 120,
      shiftKey: true,
      detail: 2,
    });
    expect(
      selectedCtrl.handlePointerUp({
        pointerId: 4,
        button: 0,
        screenX: 96,
        screenY: 120,
        shiftKey: true,
        detail: 2,
      }),
    ).toEqual([{ type: 'select', componentIds: [], wireIds: [] }]);
    expect(
      selectedCtrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 96,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([]);

    // 4. pointercancel and window blur suppress subsequent handleDoubleClick
    ctrl.handlePointerDown({
      pointerId: 5,
      button: 0,
      screenX: 96,
      screenY: 120,
      detail: 2,
    });
    ctrl.handlePointerCancel({
      pointerId: 5,
      button: 0,
      screenX: 96,
      screenY: 120,
    });
    expect(
      ctrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 96,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([]);

    ctrl.handlePointerDown({
      pointerId: 6,
      button: 0,
      screenX: 96,
      screenY: 120,
      detail: 2,
    });
    ctrl.handleWindowBlur();
    expect(
      ctrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 96,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([]);

    // 5. Marquee, pan, and resize completions suppress subsequent handleDoubleClick
    ctrl.handlePointerDown({
      pointerId: 7,
      button: 0,
      screenX: 500,
      screenY: 500,
      detail: 2,
    });
    ctrl.handlePointerUp({
      pointerId: 7,
      button: 0,
      screenX: 500,
      screenY: 500,
      detail: 2,
    });
    expect(
      ctrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 96,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([]);

    ctrl.handlePointerDown({
      pointerId: 8,
      button: 1,
      screenX: 96,
      screenY: 120,
    });
    ctrl.handlePointerUp({
      pointerId: 8,
      button: 1,
      screenX: 96,
      screenY: 120,
    });
    expect(
      ctrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 96,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([]);

    const resizeCtrl = createCanvasInteractionController(
      makeCtx({ schematic, selectedComponentIds: [box.id] }),
    );
    // SE handle of box at x=10..14, y=0..4 -> (14*24+6, 4*24+6) = (342, 102)
    resizeCtrl.handlePointerDown({
      pointerId: 9,
      button: 0,
      screenX: 342,
      screenY: 102,
    });
    resizeCtrl.handlePointerUp({
      pointerId: 9,
      button: 0,
      screenX: 342,
      screenY: 102,
    });
    expect(
      resizeCtrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 96,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([]);

    // 6. Clean double-click right after recovery still works
    expect(
      ctrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 96,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([{ type: 'open-memory-detail', componentId: ram.id }]);
  });

  it('suppresses open-memory-detail on wire/armed/button swallowed pointerup (DEFECT-M4-02) and simultaneous pan + left-release (DEFECT-M4-03), then recovers', () => {
    const ram = makeComp(1, 'mem_rw_64k', 2, 2); // world [48..216, 48..768]
    const wire = makeWire('w1', 2, 0, 2, 2); // vertical (48, 0)..(48, 48)
    const btn = makeComp(2, 'io_button', 2, 0); // [48..96, 0..48], actuator center (70, 24)

    // 1. DEFECT-M4-02: Wire-adjacent swallowedPointerId -> +4px onto mem_rw_64k body -> dblclick
    const wireCtrl = createCanvasInteractionController(
      makeCtx({ schematic: { components: [ram], wires: [wire] } }),
    );
    expect(
      wireCtrl.handlePointerDown({
        pointerId: 60,
        button: 0,
        screenX: 52,
        screenY: 45,
        detail: 2,
      }),
    ).toEqual([{ type: 'select', componentIds: [], wireIds: [wire.id] }]);
    wireCtrl.handlePointerMove({
      pointerId: 60,
      button: 0,
      screenX: 52,
      screenY: 49,
    });
    expect(
      wireCtrl.handlePointerUp({
        pointerId: 60,
        button: 0,
        screenX: 52,
        screenY: 49,
        detail: 2,
      }),
    ).toEqual([]);
    expect(
      wireCtrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 52,
        screenY: 49,
        detail: 2,
      }),
    ).toEqual([]);

    // Recovery (native & synthetic)
    wireCtrl.handlePointerDown({
      pointerId: 61,
      button: 0,
      screenX: 96,
      screenY: 120,
      detail: 0,
    });
    expect(
      wireCtrl.handlePointerUp({
        pointerId: 61,
        button: 0,
        screenX: 96,
        screenY: 120,
        detail: 0,
      }),
    ).toEqual([]);
    expect(
      wireCtrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 96,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([{ type: 'open-memory-detail', componentId: ram.id }]);
    wireCtrl.handlePointerDown({
      pointerId: 62,
      button: 0,
      screenX: 96,
      screenY: 120,
      detail: 2,
    });
    expect(
      wireCtrl.handlePointerUp({
        pointerId: 62,
        button: 0,
        screenX: 96,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([{ type: 'open-memory-detail', componentId: ram.id }]);

    // 2. DEFECT-M4-02: Armed-placement disarm-on-place swallowedPointerId -> pointerup -> dblclick
    const armedCtrl = createCanvasInteractionController(
      makeCtx({
        schematic: { components: [], wires: [] },
        armedComponentTypeId: 'mem_rw_64k',
      }),
    );
    armedCtrl.handlePointerMove({
      pointerId: 63,
      button: 0,
      screenX: 132,
      screenY: 408,
    });
    expect(
      armedCtrl.handlePointerDown({
        pointerId: 63,
        button: 0,
        screenX: 132,
        screenY: 408,
        detail: 2,
      }),
    ).toEqual([
      {
        type: 'place-component',
        typeId: 'mem_rw_64k',
        x: asGridX(2),
        y: asGridY(2),
        rotation: 0,
      },
    ]);
    armedCtrl.updateContext(
      makeCtx({
        schematic: { components: [ram], wires: [] },
        armedComponentTypeId: null,
      }),
    );
    expect(
      armedCtrl.handlePointerUp({
        pointerId: 63,
        button: 0,
        screenX: 132,
        screenY: 408,
        detail: 2,
      }),
    ).toEqual([]);
    expect(
      armedCtrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 132,
        screenY: 408,
        detail: 2,
      }),
    ).toEqual([]);

    // Recovery (native & synthetic)
    armedCtrl.handlePointerDown({
      pointerId: 64,
      button: 0,
      screenX: 132,
      screenY: 408,
      detail: 0,
    });
    expect(
      armedCtrl.handlePointerUp({
        pointerId: 64,
        button: 0,
        screenX: 132,
        screenY: 408,
        detail: 0,
      }),
    ).toEqual([]);
    expect(
      armedCtrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 132,
        screenY: 408,
        detail: 2,
      }),
    ).toEqual([{ type: 'open-memory-detail', componentId: ram.id }]);

    // 3. DEFECT-M4-02: pressingButton adjacent to mem_rw_64k -> pointerup on body -> dblclick
    const btnCtrl = createCanvasInteractionController(
      makeCtx({ schematic: { components: [ram, btn], wires: [] } }),
    );
    expect(
      btnCtrl.handlePointerDown({
        pointerId: 65,
        button: 0,
        screenX: 70,
        screenY: 36,
        detail: 2,
      }),
    ).toEqual([{ type: 'press-button', componentId: btn.id }]);
    btnCtrl.handlePointerMove({
      pointerId: 65,
      button: 0,
      screenX: 70,
      screenY: 52,
    });
    expect(
      btnCtrl.handlePointerUp({
        pointerId: 65,
        button: 0,
        screenX: 70,
        screenY: 52,
        detail: 2,
      }),
    ).toEqual([{ type: 'release-button', componentId: btn.id }]);
    expect(
      btnCtrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 70,
        screenY: 52,
        detail: 2,
      }),
    ).toEqual([]);

    // Recovery (synthetic)
    btnCtrl.handlePointerDown({
      pointerId: 66,
      button: 0,
      screenX: 70,
      screenY: 52,
      detail: 2,
    });
    expect(
      btnCtrl.handlePointerUp({
        pointerId: 66,
        button: 0,
        screenX: 70,
        screenY: 52,
        detail: 2,
      }),
    ).toEqual([{ type: 'open-memory-detail', componentId: ram.id }]);

    // 4. DEFECT-M4-03: Simultaneous middle-mouse pan + left-release detail: 2 -> dblclick
    const panCtrl = createCanvasInteractionController(
      makeCtx({ schematic: { components: [ram], wires: [] } }),
    );
    panCtrl.handlePointerDown({
      pointerId: 70,
      button: 0,
      screenX: 132,
      screenY: 120,
      detail: 2,
    });
    panCtrl.handlePointerDown({
      pointerId: 71,
      button: 1,
      screenX: 132,
      screenY: 120,
    });
    expect(
      panCtrl.handlePointerUp({
        pointerId: 70,
        button: 0,
        screenX: 132,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([]);
    expect(
      panCtrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 132,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([]);
    expect(
      panCtrl.handlePointerUp({
        pointerId: 71,
        button: 1,
        screenX: 132,
        screenY: 120,
      }),
    ).toEqual([]);
    expect(
      panCtrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 132,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([]);

    // Recovery (native & synthetic)
    panCtrl.handlePointerDown({
      pointerId: 72,
      button: 0,
      screenX: 132,
      screenY: 120,
      detail: 0,
    });
    expect(
      panCtrl.handlePointerUp({
        pointerId: 72,
        button: 0,
        screenX: 132,
        screenY: 120,
        detail: 0,
      }),
    ).toEqual([]);
    expect(
      panCtrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 132,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([{ type: 'open-memory-detail', componentId: ram.id }]);
    panCtrl.handlePointerDown({
      pointerId: 73,
      button: 0,
      screenX: 132,
      screenY: 120,
      detail: 2,
    });
    expect(
      panCtrl.handlePointerUp({
        pointerId: 73,
        button: 0,
        screenX: 132,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([{ type: 'open-memory-detail', componentId: ram.id }]);
  });

  it('suppresses open-memory-detail on cross-target <=4px drift (DEFECT-M4-04), mid-press completed pan (DEFECT-M4-05), and mid-press deleted button (DEFECT-M4-06), then recovers', () => {
    const ram = makeComp(1, 'mem_rw_64k', 2, 2); // world [48..216, 48..768], pin a0 at (48, 72)
    const gate = makeComp(2, 'gate_not', 0, 2); // world [0..48, 48..96]
    const btn = makeComp(3, 'io_button', 2, 0); // world [48..96, 0..48], actuator center (70, 24)

    // 1. DEFECT-M4-04a: gate_not -> +3px drift onto mem_rw_64k (synthetic detail: 2 AND native detail: 0 -> dblclick(2))
    const gateDriftCtrl = createCanvasInteractionController(
      makeCtx({ schematic: { components: [ram, gate], wires: [] } }),
    );
    expect(
      gateDriftCtrl.handlePointerDown({
        pointerId: 10,
        button: 0,
        screenX: 47,
        screenY: 55,
        detail: 2,
      }),
    ).toEqual([{ type: 'select', componentIds: [gate.id], wireIds: [] }]);
    gateDriftCtrl.handlePointerMove({
      pointerId: 10,
      button: 0,
      screenX: 50,
      screenY: 55,
    });
    expect(
      gateDriftCtrl.handlePointerUp({
        pointerId: 10,
        button: 0,
        screenX: 50,
        screenY: 55,
        detail: 2,
      }),
    ).toEqual([]);
    expect(
      gateDriftCtrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 50,
        screenY: 55,
        detail: 2,
      }),
    ).toEqual([]);

    // Native browser sequence on gate_not -> +3px drift onto mem_rw_64k
    gateDriftCtrl.handlePointerDown({
      pointerId: 11,
      button: 0,
      screenX: 47,
      screenY: 55,
      detail: 0,
    });
    gateDriftCtrl.handlePointerMove({
      pointerId: 11,
      button: 0,
      screenX: 50,
      screenY: 55,
    });
    expect(
      gateDriftCtrl.handlePointerUp({
        pointerId: 11,
        button: 0,
        screenX: 50,
        screenY: 55,
        detail: 0,
      }),
    ).toEqual([]);
    expect(
      gateDriftCtrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 50,
        screenY: 55,
        detail: 2,
      }),
    ).toEqual([]);

    // Recovery (native & synthetic) on mem_rw_64k
    gateDriftCtrl.handlePointerDown({
      pointerId: 12,
      button: 0,
      screenX: 132,
      screenY: 120,
      detail: 0,
    });
    expect(
      gateDriftCtrl.handlePointerUp({
        pointerId: 12,
        button: 0,
        screenX: 132,
        screenY: 120,
        detail: 0,
      }),
    ).toEqual([]);
    expect(
      gateDriftCtrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 132,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([{ type: 'open-memory-detail', componentId: ram.id }]);
    gateDriftCtrl.handlePointerDown({
      pointerId: 13,
      button: 0,
      screenX: 132,
      screenY: 120,
      detail: 2,
    });
    expect(
      gateDriftCtrl.handlePointerUp({
        pointerId: 13,
        button: 0,
        screenX: 132,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([{ type: 'open-memory-detail', componentId: ram.id }]);

    // 2. DEFECT-M4-04b: mem_rw_64k pin a0 (57, 72) -> +3px drift inward to (60, 72) onto body
    const pinDriftCtrl = createCanvasInteractionController(
      makeCtx({ schematic: { components: [ram], wires: [] } }),
    );
    pinDriftCtrl.handlePointerDown({
      pointerId: 20,
      button: 0,
      screenX: 57,
      screenY: 72,
      detail: 2,
    });
    pinDriftCtrl.handlePointerMove({
      pointerId: 20,
      button: 0,
      screenX: 60,
      screenY: 72,
    });
    expect(
      pinDriftCtrl.handlePointerUp({
        pointerId: 20,
        button: 0,
        screenX: 60,
        screenY: 72,
        detail: 2,
      }),
    ).toEqual([]);
    expect(
      pinDriftCtrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 60,
        screenY: 72,
        detail: 2,
      }),
    ).toEqual([]);

    pinDriftCtrl.handlePointerDown({
      pointerId: 21,
      button: 0,
      screenX: 57,
      screenY: 72,
      detail: 0,
    });
    pinDriftCtrl.handlePointerMove({
      pointerId: 21,
      button: 0,
      screenX: 60,
      screenY: 72,
    });
    expect(
      pinDriftCtrl.handlePointerUp({
        pointerId: 21,
        button: 0,
        screenX: 60,
        screenY: 72,
        detail: 0,
      }),
    ).toEqual([]);
    expect(
      pinDriftCtrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 60,
        screenY: 72,
        detail: 2,
      }),
    ).toEqual([]);

    // Recovery (native & synthetic)
    pinDriftCtrl.handlePointerDown({
      pointerId: 22,
      button: 0,
      screenX: 132,
      screenY: 120,
      detail: 0,
    });
    expect(
      pinDriftCtrl.handlePointerUp({
        pointerId: 22,
        button: 0,
        screenX: 132,
        screenY: 120,
        detail: 0,
      }),
    ).toEqual([]);
    expect(
      pinDriftCtrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 132,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([{ type: 'open-memory-detail', componentId: ram.id }]);
    pinDriftCtrl.handlePointerDown({
      pointerId: 23,
      button: 0,
      screenX: 132,
      screenY: 120,
      detail: 2,
    });
    expect(
      pinDriftCtrl.handlePointerUp({
        pointerId: 23,
        button: 0,
        screenX: 132,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([{ type: 'open-memory-detail', componentId: ram.id }]);

    // 3. DEFECT-M4-05: middle-mouse pan started & finished before left-release detail: 2
    const midPanCtrl = createCanvasInteractionController(
      makeCtx({ schematic: { components: [ram], wires: [] } }),
    );
    midPanCtrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 132,
      screenY: 120,
      detail: 2,
    });
    midPanCtrl.handlePointerDown({
      pointerId: 2,
      button: 1,
      screenX: 132,
      screenY: 120,
    });
    midPanCtrl.handlePointerMove({
      pointerId: 2,
      button: 1,
      screenX: 152,
      screenY: 140,
    });
    expect(
      midPanCtrl.handlePointerUp({
        pointerId: 2,
        button: 1,
        screenX: 152,
        screenY: 140,
      }),
    ).toEqual([]);
    expect(
      midPanCtrl.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: 132,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([]);
    expect(
      midPanCtrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 152,
        screenY: 140,
        detail: 2,
      }),
    ).toEqual([]);

    // Recovery after pan (+20, +20 offset -> ram body at (152, 140))
    midPanCtrl.handlePointerDown({
      pointerId: 3,
      button: 0,
      screenX: 152,
      screenY: 140,
      detail: 0,
    });
    expect(
      midPanCtrl.handlePointerUp({
        pointerId: 3,
        button: 0,
        screenX: 152,
        screenY: 140,
        detail: 0,
      }),
    ).toEqual([]);
    expect(
      midPanCtrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 152,
        screenY: 140,
        detail: 2,
      }),
    ).toEqual([{ type: 'open-memory-detail', componentId: ram.id }]);
    midPanCtrl.handlePointerDown({
      pointerId: 4,
      button: 0,
      screenX: 152,
      screenY: 140,
      detail: 2,
    });
    expect(
      midPanCtrl.handlePointerUp({
        pointerId: 4,
        button: 0,
        screenX: 152,
        screenY: 140,
        detail: 2,
      }),
    ).toEqual([{ type: 'open-memory-detail', componentId: ram.id }]);

    // 4. DEFECT-M4-06: pressingButton cleared mid-press by updateContext -> pointerup -> dblclick
    const orphanBtnCtrl = createCanvasInteractionController(
      makeCtx({ schematic: { components: [ram, btn], wires: [] } }),
    );
    expect(
      orphanBtnCtrl.handlePointerDown({
        pointerId: 40,
        button: 0,
        screenX: 70,
        screenY: 36,
        detail: 2,
      }),
    ).toEqual([{ type: 'press-button', componentId: btn.id }]);
    expect(
      orphanBtnCtrl.updateContext(makeCtx({ schematic: { components: [ram], wires: [] } })),
    ).toEqual([{ type: 'release-button', componentId: btn.id }]);
    expect(
      orphanBtnCtrl.handlePointerUp({
        pointerId: 40,
        button: 0,
        screenX: 70,
        screenY: 60,
        detail: 2,
      }),
    ).toEqual([]);
    expect(
      orphanBtnCtrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 70,
        screenY: 60,
        detail: 2,
      }),
    ).toEqual([]);

    // Same-pointerId recovery even if pointerup is skipped after updateContext clears pressingButton
    orphanBtnCtrl.updateContext(makeCtx({ schematic: { components: [ram, btn], wires: [] } }));
    expect(
      orphanBtnCtrl.handlePointerDown({
        pointerId: 40,
        button: 0,
        screenX: 70,
        screenY: 36,
        detail: 2,
      }),
    ).toEqual([{ type: 'press-button', componentId: btn.id }]);
    expect(
      orphanBtnCtrl.updateContext(makeCtx({ schematic: { components: [ram], wires: [] } })),
    ).toEqual([{ type: 'release-button', componentId: btn.id }]);
    expect(
      orphanBtnCtrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 70,
        screenY: 60,
        detail: 2,
      }),
    ).toEqual([]);

    // Recovery (native & synthetic) reusing same pointerId 40
    orphanBtnCtrl.handlePointerDown({
      pointerId: 40,
      button: 0,
      screenX: 132,
      screenY: 120,
      detail: 0,
    });
    expect(
      orphanBtnCtrl.handlePointerUp({
        pointerId: 40,
        button: 0,
        screenX: 132,
        screenY: 120,
        detail: 0,
      }),
    ).toEqual([]);
    expect(
      orphanBtnCtrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 132,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([{ type: 'open-memory-detail', componentId: ram.id }]);
    orphanBtnCtrl.handlePointerDown({
      pointerId: 40,
      button: 0,
      screenX: 132,
      screenY: 120,
      detail: 2,
    });
    expect(
      orphanBtnCtrl.handlePointerUp({
        pointerId: 40,
        button: 0,
        screenX: 132,
        screenY: 120,
        detail: 2,
      }),
    ).toEqual([{ type: 'open-memory-detail', componentId: ram.id }]);
  });

  it('supports corner HUD actuators, select-without-drag, double-click pan, wire/placement blocking, and safe button release on mid-press pinnedEnabled toggle', () => {
    const btn: PlacedComponent = {
      ...makeComp(1, 'io_button', 10, 10),
      params: { pinned: true },
    };
    const sw: PlacedComponent = {
      ...makeComp(2, 'io_switch', 20, 10),
      params: { pinned: true },
    };
    const in8: PlacedComponent = {
      ...makeComp(3, 'io_input_8', 30, 10, 90),
      params: { pinned: true },
    };
    const led: PlacedComponent = {
      ...makeComp(4, 'io_led', 50, 10),
      params: { pinned: true },
    };
    const schematic: SchematicDocument = {
      components: [btn, sw, in8, led],
      wires: [],
    };

    const viewport = { width: 1200, height: 800 };
    const cam = { panX: 0, panY: 0, zoom: 0.25 };
    const layout = computePinnedHudLayout(schematic.components, viewport, true);
    const btnCard = layout.cards[0];
    const swCard = layout.cards[1];
    const in8Card = layout.cards[2];
    const ledCard = layout.cards[3];
    expect(btnCard && swCard && in8Card && ledCard).toBeDefined();
    if (!btnCard || !swCard || !in8Card || !ledCard) return;

    const ctrl = createCanvasInteractionController(
      makeCtx({ schematic, camera: cam, viewport, pinnedEnabled: true }),
    );

    // 1. HUD io_switch click toggles live
    ctrl.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: swCard.cardCenterX + 10,
      screenY: swCard.cardCenterY,
    });
    expect(ctrl.getSnapshot().cursor).toBe('pointer');
    expect(
      ctrl.handlePointerDown({
        pointerId: 1,
        button: 0,
        screenX: swCard.cardCenterX + 10,
        screenY: swCard.cardCenterY,
      }),
    ).toEqual([{ type: 'toggle-switch', componentId: sw.id }]);
    expect(
      ctrl.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: swCard.cardCenterX + 10,
        screenY: swCard.cardCenterY,
      }),
    ).toEqual([]);

    // 2. Rotated HUD io_input_8 (90°) has upright ▲/▼ zones in screen-space HUD
    expect(
      ctrl.handlePointerDown({
        pointerId: 2,
        button: 0,
        screenX: in8Card.cardCenterX,
        screenY: in8Card.cardCenterY - 65,
      }),
    ).toEqual([{ type: 'step-byte-input', componentId: in8.id, delta: 1 }]);
    expect(
      ctrl.handlePointerUp({
        pointerId: 2,
        button: 0,
        screenX: in8Card.cardCenterX,
        screenY: in8Card.cardCenterY - 65,
      }),
    ).toEqual([]);
    expect(
      ctrl.handlePointerDown({
        pointerId: 3,
        button: 0,
        screenX: in8Card.cardCenterX,
        screenY: in8Card.cardCenterY + 65,
      }),
    ).toEqual([{ type: 'step-byte-input', componentId: in8.id, delta: -1 }]);
    expect(
      ctrl.handlePointerUp({
        pointerId: 3,
        button: 0,
        screenX: in8Card.cardCenterX,
        screenY: in8Card.cardCenterY + 65,
      }),
    ).toEqual([]);

    // 3. HUD card body single-click selects (and Shift+click multi-selects) without dragging or marquee
    expect(
      ctrl.handlePointerDown({
        pointerId: 4,
        button: 0,
        screenX: ledCard.cardCenterX,
        screenY: ledCard.cardCenterY,
        detail: 1,
      }),
    ).toEqual([{ type: 'select', componentIds: [led.id], wireIds: [] }]);
    ctrl.handlePointerMove({
      pointerId: 4,
      button: 0,
      screenX: ledCard.cardCenterX + 30,
      screenY: ledCard.cardCenterY + 30,
    });
    expect(ctrl.getSnapshot().mode).toBe('idle');
    expect(ctrl.getSnapshot().marqueeRect).toBeNull();
    expect(ctrl.getSnapshot().dragPreview).toBeNull();
    expect(
      ctrl.handlePointerUp({
        pointerId: 4,
        button: 0,
        screenX: ledCard.cardCenterX,
        screenY: ledCard.cardCenterY,
        detail: 1,
      }),
    ).toEqual([]);

    // Shift+click on sw card outer edge toggles multi-select cleanly
    ctrl.updateContext(
      makeCtx({
        schematic,
        camera: cam,
        viewport,
        pinnedEnabled: true,
        selectedComponentIds: [led.id],
      }),
    );
    expect(
      ctrl.handlePointerDown({
        pointerId: 40,
        button: 0,
        screenX: swCard.screenRect.minX + 2,
        screenY: swCard.screenRect.minY + 2,
        shiftKey: true,
      }),
    ).toEqual([{ type: 'select', componentIds: [led.id, sw.id], wireIds: [] }]);
    ctrl.handlePointerUp({
      pointerId: 40,
      button: 0,
      screenX: swCard.screenRect.minX + 2,
      screenY: swCard.screenRect.minY + 2,
      shiftKey: true,
    });

    // 4. Double-click on HUD card body pans camera to center component world bounds
    ctrl.updateContext(
      makeCtx({
        schematic,
        camera: cam,
        viewport,
        pinnedEnabled: true,
        selectedComponentIds: [led.id],
      }),
    );
    ctrl.handlePointerDown({
      pointerId: 41,
      button: 0,
      screenX: ledCard.cardCenterX,
      screenY: ledCard.cardCenterY,
      detail: 1,
    });
    ctrl.handlePointerUp({
      pointerId: 41,
      button: 0,
      screenX: ledCard.cardCenterX,
      screenY: ledCard.cardCenterY,
      detail: 1,
    });
    const dblEffects = ctrl.handleDoubleClick({
      pointerId: 0,
      button: 0,
      screenX: ledCard.cardCenterX,
      screenY: ledCard.cardCenterY,
      detail: 2,
    });
    // led at (50, 10) -> 2x2u -> world center (51*24, 11*24) = (1224, 264)
    expect(dblEffects).toEqual([
      {
        type: 'camera-changed',
        camera: {
          panX: viewport.width / 2 - 1224 * cam.zoom,
          panY: viewport.height / 2 - 264 * cam.zoom,
          zoom: cam.zoom,
        },
      },
    ]);

    // 5. Block wire start & armed placement behind HUD cards, while allowing HUD actuator poke in wire mode
    ctrl.updateContext(
      makeCtx({
        schematic,
        camera: cam,
        viewport,
        pinnedEnabled: true,
        toolMode: 'wire',
      }),
    );
    expect(
      ctrl.handlePointerDown({
        pointerId: 50,
        button: 0,
        screenX: ledCard.cardCenterX,
        screenY: ledCard.cardCenterY,
      }),
    ).toEqual([]);
    expect(ctrl.getSnapshot().mode).toBe('idle');
    expect(ctrl.getSnapshot().wiringPreview).toBeNull();
    ctrl.handlePointerUp({
      pointerId: 50,
      button: 0,
      screenX: ledCard.cardCenterX,
      screenY: ledCard.cardCenterY,
    });
    expect(
      ctrl.handlePointerDown({
        pointerId: 51,
        button: 0,
        screenX: swCard.cardCenterX + 10,
        screenY: swCard.cardCenterY,
      }),
    ).toEqual([{ type: 'toggle-switch', componentId: sw.id }]);
    ctrl.handlePointerUp({
      pointerId: 51,
      button: 0,
      screenX: swCard.cardCenterX + 10,
      screenY: swCard.cardCenterY,
    });

    ctrl.updateContext(
      makeCtx({
        schematic,
        camera: cam,
        viewport,
        pinnedEnabled: true,
        toolMode: 'select',
        armedComponentTypeId: 'gate_not',
      }),
    );
    ctrl.handlePointerMove({
      pointerId: 52,
      button: 0,
      screenX: ledCard.cardCenterX,
      screenY: ledCard.cardCenterY,
    });
    expect(ctrl.getSnapshot().ghostPreview).toBeNull();
    expect(
      ctrl.handlePointerDown({
        pointerId: 52,
        button: 0,
        screenX: ledCard.cardCenterX,
        screenY: ledCard.cardCenterY,
      }),
    ).toEqual([]);
    ctrl.handlePointerUp({
      pointerId: 52,
      button: 0,
      screenX: ledCard.cardCenterX,
      screenY: ledCard.cardCenterY,
    });

    // 6. Mid-press release safety on HUD io_button across pinnedEnabled: false, pointerupoutside, pointercancel, and window.blur
    ctrl.updateContext(makeCtx({ schematic, camera: cam, viewport, pinnedEnabled: true }));
    expect(
      ctrl.handlePointerDown({
        pointerId: 60,
        button: 0,
        screenX: btnCard.cardCenterX,
        screenY: btnCard.cardCenterY,
      }),
    ).toEqual([{ type: 'press-button', componentId: btn.id }]);
    // Toggling global Pinned OFF mid-press immediately releases the button safely!
    expect(
      ctrl.updateContext(makeCtx({ schematic, camera: cam, viewport, pinnedEnabled: false })),
    ).toEqual([{ type: 'release-button', componentId: btn.id }]);
    expect(
      ctrl.handlePointerUp({ pointerId: 60, button: 0, screenX: 0, screenY: 0 }, true),
    ).toEqual([]);

    ctrl.updateContext(makeCtx({ schematic, camera: cam, viewport, pinnedEnabled: true }));
    expect(
      ctrl.handlePointerDown({
        pointerId: 61,
        button: 0,
        screenX: btnCard.cardCenterX,
        screenY: btnCard.cardCenterY,
      }),
    ).toEqual([{ type: 'press-button', componentId: btn.id }]);
    expect(
      ctrl.handlePointerCancel({
        pointerId: 61,
        button: 0,
        screenX: 0,
        screenY: 0,
      }),
    ).toEqual([{ type: 'release-button', componentId: btn.id }]);

    expect(
      ctrl.handlePointerDown({
        pointerId: 62,
        button: 0,
        screenX: btnCard.cardCenterX,
        screenY: btnCard.cardCenterY,
      }),
    ).toEqual([{ type: 'press-button', componentId: btn.id }]);
    expect(ctrl.handleWindowBlur()).toEqual([{ type: 'release-button', componentId: btn.id }]);
  });

  it('supports 4-corner resize, 0-deg armed ghost, hollow marquee, and double-click open-note-editor (editable + readOnly Peek) for anno_note & anno_inline_note', () => {
    const inlineNote: PlacedComponent = {
      id: asComponentId(601),
      typeId: 'anno_inline_note',
      x: asGridX(10),
      y: asGridY(10),
      rotation: 0,
      label: 'Notes',
      params: {
        width: 10,
        height: 6,
        lineStyle: 'dashed',
        fontSize: 'sm',
        text: 'Line 1\nLine 2',
      },
    }; // [240..480, 240..384], NW handle (234, 234), SE handle (486, 390)
    const noteCard: PlacedComponent = {
      id: asComponentId(602),
      typeId: 'anno_note',
      x: asGridX(2),
      y: asGridY(2),
      rotation: 0,
      label: 'Card',
      params: { text: 'Hello' },
    }; // [48..96, 48..96], center (72, 72)
    const wireBehindCard = makeWire('w_note', 1, 3, 5, 3); // y=72 passes behind noteCard
    const ram = makeComp(603, 'mem_rw_64k', 24, 2); // [576..744, 48..768], body center (672, 168)
    const enclosedGate = makeComp(604, 'gate_not', 14, 13); // inside lower hollow interior of inlineNote
    const schematic: SchematicDocument = {
      components: [inlineNote, noteCard, ram, enclosedGate],
      wires: [wireBehindCard],
    };

    // 1. Armed ghost preview locks both note types to 0 deg
    for (const typeId of ['anno_note', 'anno_inline_note'] as const) {
      const ghostCtrl = createCanvasInteractionController(
        makeCtx({ armedComponentTypeId: typeId, ghostRotation: 90 }),
      );
      ghostCtrl.handlePointerMove({
        pointerId: 1,
        button: 0,
        screenX: 200,
        screenY: 200,
      });
      expect(ghostCtrl.getSnapshot().ghostPreview?.rotation).toBe(0);
    }

    // 2. 4-corner resize on anno_inline_note with [2..100] clamping & updateContext retention
    const resizeCtrl = createCanvasInteractionController(
      makeCtx({ schematic, selectedComponentIds: [inlineNote.id] }),
    );
    resizeCtrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: 486,
      screenY: 390,
    });
    expect(resizeCtrl.getSnapshot().mode).toBe('resizing-annotation');
    resizeCtrl.updateContext(makeCtx({ schematic, selectedComponentIds: [inlineNote.id] }));
    expect(resizeCtrl.getSnapshot().mode).toBe('resizing-annotation');
    resizeCtrl.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: 486 + 2 * UNIT_PX,
      screenY: 390 + 1 * UNIT_PX,
    });
    expect(
      resizeCtrl.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: 486 + 2 * UNIT_PX,
        screenY: 390 + 1 * UNIT_PX,
      }),
    ).toEqual([
      {
        type: 'resize-annotation-box',
        componentId: inlineNote.id,
        x: asGridX(10),
        y: asGridY(10),
        width: 12,
        height: 7,
      },
    ]);

    // 3. Hollow-interior marquee starting in unoccupied interior (440, 370) sweeping across body text skips inlineNote, selects enclosedGate
    const ctrl = createCanvasInteractionController(makeCtx({ schematic }));
    ctrl.handlePointerDown({
      pointerId: 2,
      button: 0,
      screenX: 440,
      screenY: 370,
    });
    ctrl.handlePointerMove({
      pointerId: 2,
      button: 0,
      screenX: 250,
      screenY: 272,
    });
    expect(
      ctrl.handlePointerUp({
        pointerId: 2,
        button: 0,
        screenX: 250,
        screenY: 272,
      }),
    ).toEqual([{ type: 'select', componentIds: [enclosedGate.id], wireIds: [] }]);

    // 4. Editable double-click emits open-note-editor on anno_note (even over wire) and anno_inline_note (header, body, border)
    ctrl.handlePointerDown({
      pointerId: 3,
      button: 0,
      screenX: 72,
      screenY: 72,
      detail: 1,
    });
    ctrl.handlePointerUp({
      pointerId: 3,
      button: 0,
      screenX: 72,
      screenY: 72,
      detail: 1,
    });
    expect(
      ctrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 72,
        screenY: 72,
        detail: 2,
      }),
    ).toEqual([{ type: 'open-note-editor', componentId: noteCard.id }]);

    // Synthetic detail: 2 on inlineNote body text (256, 278)
    expect(
      ctrl.handlePointerDown({
        pointerId: 4,
        button: 0,
        screenX: 256,
        screenY: 278,
        detail: 2,
      }),
    ).toEqual([{ type: 'select', componentIds: [inlineNote.id], wireIds: [] }]);
    expect(
      ctrl.handlePointerUp({
        pointerId: 4,
        button: 0,
        screenX: 256,
        screenY: 278,
        detail: 2,
      }),
    ).toEqual([{ type: 'open-note-editor', componentId: inlineNote.id }]);

    // Unoccupied hollow interior of inlineNote (460, 368) does NOT open note editor
    ctrl.handlePointerDown({
      pointerId: 5,
      button: 0,
      screenX: 460,
      screenY: 368,
      detail: 2,
    });
    ctrl.handlePointerUp({
      pointerId: 5,
      button: 0,
      screenX: 460,
      screenY: 368,
      detail: 2,
    });
    expect(
      ctrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 460,
        screenY: 368,
        detail: 2,
      }),
    ).toEqual([]);

    // Drag > 4px on noteCard suppresses double-click
    ctrl.handlePointerDown({
      pointerId: 6,
      button: 0,
      screenX: 72,
      screenY: 72,
      detail: 1,
    });
    ctrl.handlePointerMove({
      pointerId: 6,
      button: 0,
      screenX: 82,
      screenY: 72,
    });
    ctrl.handlePointerUp({
      pointerId: 6,
      button: 0,
      screenX: 82,
      screenY: 72,
      detail: 1,
    });
    expect(
      ctrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 82,
        screenY: 72,
        detail: 2,
      }),
    ).toEqual([]);

    // 5. Custom IC Peek (readOnly: true): allows open-note-editor (synthetic & native, <= 4px jitter), blocks > 4px pan, middle-mouse, toolMode: 'pan', and mem_rw_64k
    ctrl.updateContext(makeCtx({ schematic, readOnly: true }));

    // Native detail: 0 -> dblclick(detail: 2) with <= 3px jitter on noteCard
    ctrl.handlePointerDown({
      pointerId: 10,
      button: 0,
      screenX: 72,
      screenY: 72,
      detail: 0,
    });
    ctrl.handlePointerMove({
      pointerId: 10,
      button: 0,
      screenX: 74,
      screenY: 73,
    });
    expect(
      ctrl.handlePointerUp({
        pointerId: 10,
        button: 0,
        screenX: 74,
        screenY: 73,
        detail: 0,
      }),
    ).toEqual([]);
    expect(
      ctrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 74,
        screenY: 73,
        detail: 2,
      }),
    ).toEqual([{ type: 'open-note-editor', componentId: noteCard.id }]);

    // Synthetic detail: 2 on inlineNote in readOnly mode
    ctrl.handlePointerDown({
      pointerId: 11,
      button: 0,
      screenX: 256,
      screenY: 278,
      detail: 2,
    });
    expect(
      ctrl.handlePointerUp({
        pointerId: 11,
        button: 0,
        screenX: 256,
        screenY: 278,
        detail: 2,
      }),
    ).toEqual([{ type: 'open-note-editor', componentId: inlineNote.id }]);

    // > 4px pan starting on noteCard in readOnly suppresses open-note-editor
    ctrl.handlePointerDown({
      pointerId: 12,
      button: 0,
      screenX: 72,
      screenY: 72,
      detail: 1,
    });
    ctrl.handlePointerMove({
      pointerId: 12,
      button: 0,
      screenX: 80,
      screenY: 72,
    });
    expect(
      ctrl.handlePointerUp({
        pointerId: 12,
        button: 0,
        screenX: 80,
        screenY: 72,
        detail: 2,
      }),
    ).toEqual([]);
    expect(
      ctrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 80,
        screenY: 72,
        detail: 2,
      }),
    ).toEqual([]);

    // Middle-mouse click on noteCard suppresses open-note-editor
    ctrl.handlePointerDown({
      pointerId: 13,
      button: 1,
      screenX: 72,
      screenY: 72,
      detail: 2,
    });
    expect(
      ctrl.handlePointerUp({
        pointerId: 13,
        button: 1,
        screenX: 72,
        screenY: 72,
        detail: 2,
      }),
    ).toEqual([]);
    expect(
      ctrl.handleDoubleClick({
        pointerId: 0,
        button: 1,
        screenX: 72,
        screenY: 72,
        detail: 2,
      }),
    ).toEqual([]);

    // mem_rw_64k stays strictly blocked in readOnly: true
    ctrl.handlePointerDown({
      pointerId: 14,
      button: 0,
      screenX: 672,
      screenY: 168,
      detail: 2,
    });
    expect(
      ctrl.handlePointerUp({
        pointerId: 14,
        button: 0,
        screenX: 672,
        screenY: 168,
        detail: 2,
      }),
    ).toEqual([]);
    expect(
      ctrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 672,
        screenY: 168,
        detail: 2,
      }),
    ).toEqual([]);

    // toolMode: 'pan' in readOnly suppresses open-note-editor
    ctrl.updateContext(makeCtx({ schematic, readOnly: true, toolMode: 'pan' }));
    ctrl.handlePointerDown({
      pointerId: 15,
      button: 0,
      screenX: 72,
      screenY: 72,
      detail: 2,
    });
    expect(
      ctrl.handlePointerUp({
        pointerId: 15,
        button: 0,
        screenX: 72,
        screenY: 72,
        detail: 2,
      }),
    ).toEqual([]);
    expect(
      ctrl.handleDoubleClick({
        pointerId: 0,
        button: 0,
        screenX: 72,
        screenY: 72,
        detail: 2,
      }),
    ).toEqual([]);
  });

  it('emits toggle-ascii-capture on world and HUD keycap clicks in select and idle wire tools without starting drags or wires', () => {
    const asciiKey: PlacedComponent = {
      ...makeComp(1, 'io_ascii_input', 0, 0),
      params: { value: 65, pinned: true },
    }; // world body [0..120, 0..216], keycap center ~(52, 95), outer border ~(8, 16)
    const schematic: SchematicDocument = { components: [asciiKey], wires: [] };

    // 1. Select mode: clicking keycap (52, 95) emits toggle-ascii-capture and never drags
    const selectCtrl = createCanvasInteractionController(
      makeCtx({ schematic, camera: { panX: 0, panY: 0, zoom: 1 } }),
    );
    expect(
      selectCtrl.handlePointerDown({
        pointerId: 1,
        button: 0,
        screenX: 52,
        screenY: 95,
      }),
    ).toEqual([{ type: 'toggle-ascii-capture', componentId: asciiKey.id }]);
    selectCtrl.handlePointerMove({
      pointerId: 1,
      button: 0,
      screenX: 80,
      screenY: 95,
    });
    expect(selectCtrl.getSnapshot().mode).toBe('idle');
    expect(
      selectCtrl.handlePointerUp({
        pointerId: 1,
        button: 0,
        screenX: 80,
        screenY: 95,
      }),
    ).toEqual([]);

    // Clicking outer border (8, 16) selects & drags normally
    expect(
      selectCtrl.handlePointerDown({
        pointerId: 2,
        button: 0,
        screenX: 8,
        screenY: 16,
      }),
    ).toEqual([{ type: 'select', componentIds: [asciiKey.id], wireIds: [] }]);

    // 2. Idle Wire tool: clicking world keycap emits toggle-ascii-capture without starting wire
    const wireCtrl = createCanvasInteractionController(
      makeCtx({
        schematic,
        toolMode: 'wire',
        camera: { panX: 0, panY: 0, zoom: 1 },
      }),
    );
    wireCtrl.handlePointerMove({
      pointerId: 3,
      button: 0,
      screenX: 52,
      screenY: 95,
    });
    expect(wireCtrl.getSnapshot().hover.kind).toBe('inner-actuator');
    expect(wireCtrl.getSnapshot().cursor).toBe('pointer');
    expect(
      wireCtrl.handlePointerDown({
        pointerId: 3,
        button: 0,
        screenX: 52,
        screenY: 95,
      }),
    ).toEqual([{ type: 'toggle-ascii-capture', componentId: asciiKey.id }]);
    expect(wireCtrl.getSnapshot().mode).toBe('idle');

    // Clicking East pin out0 (120, 24) still starts wiring normally
    expect(
      wireCtrl.handlePointerDown({
        pointerId: 4,
        button: 0,
        screenX: 120,
        screenY: 24,
      }),
    ).toEqual([]);
    expect(wireCtrl.getSnapshot().mode).toBe('wiring');
    wireCtrl.handleKeyDown({ key: 'Escape' });
    expect(wireCtrl.getSnapshot().mode).toBe('idle');

    // 3. Pinned HUD card keycap click emits toggle-ascii-capture in both Select & idle Wire tools
    const layout = computePinnedHudLayout([asciiKey], { width: 800, height: 600 }, true);
    const hudCard = layout.cards[0];
    expect(hudCard).toBeDefined();
    if (hudCard !== undefined) {
      expect(
        wireCtrl.handlePointerDown({
          pointerId: 5,
          button: 0,
          screenX: hudCard.cardCenterX,
          screenY: hudCard.cardCenterY - 12,
        }),
      ).toEqual([{ type: 'toggle-ascii-capture', componentId: asciiKey.id }]);
    }
  });
});
