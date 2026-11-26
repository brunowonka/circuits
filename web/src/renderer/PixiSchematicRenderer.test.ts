import { Container, Text } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';
import {
  type ComponentId,
  type NodeId,
  type PlacedComponent,
  type WireId,
  type WireSegment,
  asComponentId,
  asGridX,
  asGridY,
  asNodeId,
  asWireId,
  createCustomIcRegistry,
} from '../core';
import {
  type PixiApplicationLike,
  PixiSchematicRenderer,
  type SchematicRendererCallbacks,
  type SchematicRendererState,
} from './PixiSchematicRenderer';
import { EMPTY_FIT_CAMERA } from './camera';
import { RENDERER_COLORS } from './theme';

function createCallbacks(): SchematicRendererCallbacks {
  return {
    onZoomPercentChange: vi.fn(),
    onCursorGridPos: vi.fn(),
    onSelect: vi.fn(),
    onClearSelection: vi.fn(),
    onPlaceArmedComponent: vi.fn(),
    onCancelArmedPlacement: vi.fn(),
    onMoveComponentsRubberBand: vi.fn(),
    onCommitWireRoute: vi.fn(),
    onPressButton: vi.fn(),
    onReleaseButton: vi.fn(),
    onReleaseAllButtons: vi.fn(),
    onToggleSwitch: vi.fn(),
  };
}

function createFakeApp(initPromise?: Promise<void>): {
  readonly app: PixiApplicationLike;
  readonly initSpy: ReturnType<typeof vi.fn>;
  readonly renderSpy: ReturnType<typeof vi.fn>;
  readonly resizeSpy: ReturnType<typeof vi.fn>;
  readonly destroySpy: ReturnType<typeof vi.fn>;
} {
  const stage = new Container();
  const canvas = {
    style: {} as CSSStyleDeclaration,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width: 800,
      height: 600,
      right: 800,
      bottom: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
  } as unknown as HTMLCanvasElement;

  const initSpy = vi.fn(async () => {
    if (initPromise !== undefined) {
      await initPromise;
    }
  });
  const renderSpy = vi.fn();
  const resizeSpy = vi.fn();
  const destroySpy = vi.fn();

  const app: PixiApplicationLike = {
    stage,
    canvas,
    renderer: {
      resize: resizeSpy,
    },
    init: initSpy,
    render: renderSpy,
    destroy: destroySpy,
  };
  return { app, initSpy, renderSpy, resizeSpy, destroySpy };
}

function createFakeHostElement(width = 1000, height = 700): HTMLElement {
  return {
    clientWidth: width,
    clientHeight: height,
    appendChild: vi.fn(),
  } as unknown as HTMLElement;
}

function makeState(overrides: Partial<SchematicRendererState> = {}): SchematicRendererState {
  return {
    components: [],
    wires: [],
    customIcs: createCustomIcRegistry(),
    selectedComponentIds: [],
    selectedWireIds: [],
    compileDiagnostics: [],
    componentNodes: new Map(),
    wireNodes: new Map(),
    junctionPoints: [],
    nodeStates: new Uint8Array(16),
    activeNodeCount: 0,
    heldButtons: new Set<ComponentId>(),
    getPendingSwitchLevel: () => undefined,
    toolMode: 'select',
    armedTypeId: null,
    ghostRotation: 0,
    gridVisible: true,
    snapToGrid: true,
    zoomPercent: 100,
    readOnly: false,
    ...overrides,
  };
}

describe('PixiSchematicRenderer.ts', () => {
  it('initializes with autoStart:false and sharedTicker:false, renders on sync/update/fit/resize, and destroys cleanly', async () => {
    const callbacks = createCallbacks();
    const { app, initSpy, renderSpy, resizeSpy, destroySpy } = createFakeApp();
    const renderer = new PixiSchematicRenderer(callbacks, {
      createApplication: () => app,
    });

    expect(renderer.getLifecycle()).toBe('idle');
    await renderer.init(createFakeHostElement(1000, 700));
    expect(renderer.getLifecycle()).toBe('ready');
    expect(initSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        autoStart: false,
        sharedTicker: false,
        preference: 'webgl',
        width: 1000,
        height: 700,
      }),
    );
    expect(renderSpy).toHaveBeenCalled();

    const comp: PlacedComponent = {
      id: asComponentId(1),
      typeId: 'io_led',
      x: asGridX(4),
      y: asGridY(4),
      rotation: 0,
      label: 'L1',
      params: { color: 'red' },
    };
    renderer.syncState(makeState({ components: [comp] }));

    const fitCam = renderer.fitToView();
    expect(fitCam.zoom).toBeGreaterThanOrEqual(0.25);
    expect(fitCam.zoom).toBeLessThanOrEqual(1.5);

    renderer.setZoomPercent(200);
    expect(renderer.getCamera().zoom).toBe(2);

    const grid = renderer.screenToGrid(500, 350);
    expect(grid).not.toBeNull();

    renderer.resize(1200, 800);
    expect(resizeSpy).toHaveBeenCalledWith(1200, 800);

    renderer.updateLiveSignals({
      nodeStates: new Uint8Array([1]),
      activeNodeCount: 1,
      heldButtons: new Set(),
      getPendingSwitchLevel: () => undefined,
    });

    renderer.destroy();
    expect(renderer.getLifecycle()).toBe('destroyed');
    expect(callbacks.onReleaseAllButtons).toHaveBeenCalledTimes(1);
    expect(destroySpy).toHaveBeenCalledWith({ removeView: true }, { children: true });
    expect(renderer.screenToGrid(0, 0)).toBeNull();

    // Idempotent second destroy
    renderer.destroy();
    expect(destroySpy).toHaveBeenCalledTimes(1);
  });

  it('safely tears down Application if destroy() is called before async init() resolves', async () => {
    let resolveInit!: () => void;
    const deferred = new Promise<void>((resolve) => {
      resolveInit = resolve;
    });
    const callbacks = createCallbacks();
    const { app, destroySpy } = createFakeApp(deferred);
    const renderer = new PixiSchematicRenderer(callbacks, {
      createApplication: () => app,
    });

    const host = createFakeHostElement();
    const initPromise = renderer.init(host);
    expect(renderer.getLifecycle()).toBe('initializing');

    renderer.destroy();
    expect(renderer.getLifecycle()).toBe('destroyed');

    resolveInit();
    await initPromise;

    expect(destroySpy).toHaveBeenCalledWith({ removeView: true }, { children: true });
    expect(host.appendChild as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
  });

  it('returns EMPTY_FIT_CAMERA on empty schematic fitToView()', async () => {
    const callbacks = createCallbacks();
    const { app } = createFakeApp();
    const renderer = new PixiSchematicRenderer(callbacks, {
      createApplication: () => app,
    });
    await renderer.init(createFakeHostElement(800, 600));
    renderer.syncState(makeState());

    expect(renderer.fitToView()).toEqual(EMPTY_FIT_CAMERA);
    renderer.destroy();
  });

  it('refreshes live signals for newly revealed off-screen wires on resize()', async () => {
    const callbacks = createCallbacks();
    const { app } = createFakeApp();
    const renderer = new PixiSchematicRenderer(callbacks, {
      createApplication: () => app,
    });

    await renderer.init(createFakeHostElement(400, 300));
    renderer.setZoomPercent(100);

    // Off-screen wire at x=25..27 (600..648px) is outside initial 400x300 viewport (panX=48 => maxX=352+48)
    const farWire: WireSegment = {
      id: asWireId('w_far'),
      x1: asGridX(25),
      y1: asGridY(5),
      x2: asGridX(27),
      y2: asGridY(5),
      bitWidth: 1,
    };
    const nodeStates = new Uint8Array([0]);
    renderer.syncState(
      makeState({
        wires: [farWire],
        wireNodes: new Map<WireId, NodeId>([[farWire.id, asNodeId(0)]]),
        nodeStates,
        activeNodeCount: 1,
      }),
    );

    const worldContainer = app.stage.children[1] as Container;
    const wireLayer = worldContainer.children[1] as Container;
    const farWireCore = wireLayer.children[0]?.children[1];
    expect(farWireCore?.tint).toBe(RENDERER_COLORS.signalLow);

    // Signal goes high while wire is off-screen/culled
    nodeStates[0] = 1;
    renderer.updateLiveSignals({
      nodeStates,
      activeNodeCount: 1,
      heldButtons: new Set(),
      getPendingSwitchLevel: () => undefined,
    });
    expect(farWireCore?.tint).toBe(RENDERER_COLORS.signalLow);

    // Expanding viewport reveals the wire and updates its live tint immediately
    renderer.resize(1200, 300);
    expect(farWireCore?.tint).toBe(RENDERER_COLORS.signalHigh);

    renderer.destroy();
  });

  it('transitions lifecycle to destroyed and cleans up app if app.init() rejects', async () => {
    const callbacks = createCallbacks();
    const { app, destroySpy } = createFakeApp();
    app.init = vi.fn(async () => {
      throw new Error('WebGL init failed');
    });
    const renderer = new PixiSchematicRenderer(callbacks, {
      createApplication: () => app,
    });

    await expect(renderer.init(createFakeHostElement())).rejects.toThrow('WebGL init failed');
    expect(renderer.getLifecycle()).toBe('destroyed');
    expect(destroySpy).toHaveBeenCalledWith({ removeView: true }, { children: true });
  });

  it('uses latest updateLiveSignals snapshot across camera updates and resizes if viewport changed mid-init', async () => {
    let resolveInit!: () => void;
    const deferred = new Promise<void>((resolve) => {
      resolveInit = resolve;
    });
    const callbacks = createCallbacks();
    const { app, resizeSpy } = createFakeApp(deferred);
    const renderer = new PixiSchematicRenderer(callbacks, {
      createApplication: () => app,
    });

    const initPromise = renderer.init(createFakeHostElement(800, 600));
    renderer.resize(1280, 720);
    resolveInit();
    await initPromise;
    expect(resizeSpy).toHaveBeenCalledWith(1280, 720);

    const wire: WireSegment = {
      id: asWireId('w_live'),
      x1: asGridX(1),
      y1: asGridY(1),
      x2: asGridX(3),
      y2: asGridY(1),
      bitWidth: 1,
    };
    const oldStates = new Uint8Array([0]);
    renderer.syncState(
      makeState({
        wires: [wire],
        wireNodes: new Map<WireId, NodeId>([[wire.id, asNodeId(0)]]),
        nodeStates: oldStates,
        activeNodeCount: 1,
      }),
    );

    // Reallocated Uint8Array passed via updateLiveSignals must be preserved on later zoom/resize
    const reallocatedStates = new Uint8Array([1, 0]);
    renderer.updateLiveSignals({
      nodeStates: reallocatedStates,
      activeNodeCount: 1,
      heldButtons: new Set(),
      getPendingSwitchLevel: () => undefined,
    });
    renderer.setZoomPercent(150);

    const worldContainer = app.stage.children[1] as Container;
    const wireLayer = worldContainer.children[1] as Container;
    const wireCore = wireLayer.children[0]?.children[1];
    expect(wireCore?.tint).toBe(RENDERER_COLORS.signalHigh);

    renderer.destroy();
  });

  it('preserves updateLiveSignals called while async init() is pending after init() resolves', async () => {
    let resolveInit!: () => void;
    const deferred = new Promise<void>((resolve) => {
      resolveInit = resolve;
    });
    const callbacks = createCallbacks();
    const { app } = createFakeApp(deferred);
    const renderer = new PixiSchematicRenderer(callbacks, {
      createApplication: () => app,
    });

    const wire: WireSegment = {
      id: asWireId('w_init_race'),
      x1: asGridX(1),
      y1: asGridY(1),
      x2: asGridX(3),
      y2: asGridY(1),
      bitWidth: 1,
    };

    const initPromise = renderer.init(createFakeHostElement(800, 600));
    expect(renderer.getLifecycle()).toBe('initializing');

    renderer.syncState(
      makeState({
        wires: [wire],
        wireNodes: new Map<WireId, NodeId>([[wire.id, asNodeId(0)]]),
        nodeStates: new Uint8Array([0]),
        activeNodeCount: 1,
      }),
    );

    renderer.updateLiveSignals({
      nodeStates: new Uint8Array([1]),
      activeNodeCount: 1,
      heldButtons: new Set(),
      getPendingSwitchLevel: () => undefined,
    });

    resolveInit();
    await initPromise;

    const worldContainer = app.stage.children[1] as Container;
    const wireLayer = worldContainer.children[1] as Container;
    const wireCore = wireLayer.children[0]?.children[1];
    expect(wireCore?.tint).toBe(RENDERER_COLORS.signalHigh);

    renderer.destroy();
  });

  it('shares pending initPromise, ignores NaN resize, clears overlay on zero-effect window.pointerup, and guards post-destroy camera calls', async () => {
    const winListeners = new Map<string, Set<(ev: unknown) => void>>();
    const canvasListeners = new Map<string, Set<(ev: unknown) => void>>();
    vi.stubGlobal('window', {
      addEventListener: (t: string, cb: (ev: unknown) => void) => {
        let set = winListeners.get(t);
        if (!set) {
          set = new Set();
          winListeners.set(t, set);
        }
        set.add(cb);
      },
      removeEventListener: (t: string, cb: (ev: unknown) => void) => {
        winListeners.get(t)?.delete(cb);
      },
    });

    try {
      let resolveInit!: () => void;
      const deferred = new Promise<void>((resolve) => {
        resolveInit = resolve;
      });
      const callbacks = createCallbacks();
      const { app, initSpy, resizeSpy } = createFakeApp(deferred);
      const canvas = app.canvas as unknown as {
        addEventListener: (t: string, cb: (ev: unknown) => void) => void;
        removeEventListener: (t: string, cb: (ev: unknown) => void) => void;
      };
      canvas.addEventListener = (t: string, cb: (ev: unknown) => void) => {
        let set = canvasListeners.get(t);
        if (!set) {
          set = new Set();
          canvasListeners.set(t, set);
        }
        set.add(cb);
      };
      canvas.removeEventListener = (t: string, cb: (ev: unknown) => void) => {
        canvasListeners.get(t)?.delete(cb);
      };

      const renderer = new PixiSchematicRenderer(callbacks, {
        createApplication: () => app,
      });
      const host = createFakeHostElement(800, 600);

      // Concurrent init() calls share pending promise
      const p1 = renderer.init(host);
      const p2 = renderer.init(host);
      expect(p1).toBe(p2);
      expect(initSpy).toHaveBeenCalledTimes(1);
      resolveInit();
      await Promise.all([p1, p2]);

      renderer.syncState(
        makeState({
          components: [
            {
              id: asComponentId(1),
              typeId: 'io_led',
              x: asGridX(2),
              y: asGridY(2),
              rotation: 0,
              label: 'L1',
              params: { color: 'red' },
            },
          ],
        }),
      );

      // Non-finite resize is ignored
      renderer.resize(Number.NaN, 500);
      renderer.resize(500, Number.POSITIVE_INFINITY);
      expect(renderer.getViewport()).toEqual({ width: 800, height: 600 });
      expect(resizeSpy).not.toHaveBeenCalled();

      // Marquee released on window.pointerup with empty selection (effects=[]) clears overlay
      for (const cb of canvasListeners.get('pointerdown') ?? []) {
        cb({ pointerId: 1, button: 0, clientX: 200, clientY: 200, detail: 1 });
      }
      for (const cb of canvasListeners.get('pointermove') ?? []) {
        cb({ pointerId: 1, button: 0, clientX: 320, clientY: 320, detail: 1 });
      }
      const overlayLayer = app.stage.children[1]?.children[5] as Container;
      const interactiveOverlayGfx = overlayLayer.children[3];
      expect(interactiveOverlayGfx?.getBounds().width).toBeGreaterThan(50);

      for (const cb of winListeners.get('pointerup') ?? []) {
        cb({ pointerId: 1, button: 0, clientX: 900, clientY: 900, detail: 1 });
      }
      expect(interactiveOverlayGfx?.getBounds().width).toBe(0);

      // Post-destroy fitToView() and setZoomPercent() are no-ops
      renderer.setZoomPercent(200);
      (callbacks.onZoomPercentChange as ReturnType<typeof vi.fn>).mockClear();
      const destroyedCam = renderer.getCamera();
      renderer.destroy();
      expect(renderer.fitToView()).toEqual(destroyedCam);
      expect(renderer.setZoomPercent(50)).toEqual(destroyedCam);
      expect(callbacks.onZoomPercentChange).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('dispatches onStepByteInput for io_input_8 inc/dec clicks and forwards getPendingByteInput', async () => {
    const canvasListeners = new Map<string, Set<(ev: unknown) => void>>();
    const onStepByteInput = vi.fn();
    let pendingByte: number | undefined = 12;
    const callbacks: SchematicRendererCallbacks = {
      ...createCallbacks(),
      onStepByteInput,
    };
    const { app } = createFakeApp();
    const canvas = app.canvas as unknown as {
      addEventListener: (t: string, cb: (ev: unknown) => void) => void;
      removeEventListener: (t: string, cb: (ev: unknown) => void) => void;
    };
    canvas.addEventListener = (t: string, cb: (ev: unknown) => void) => {
      let set = canvasListeners.get(t);
      if (!set) {
        set = new Set();
        canvasListeners.set(t, set);
      }
      set.add(cb);
    };
    canvas.removeEventListener = (t: string, cb: (ev: unknown) => void) => {
      canvasListeners.get(t)?.delete(cb);
    };

    const renderer = new PixiSchematicRenderer(callbacks, {
      createApplication: () => app,
    });
    await renderer.init(createFakeHostElement(800, 600));

    const input8: PlacedComponent = {
      id: asComponentId(42),
      typeId: 'io_input_8',
      x: asGridX(0),
      y: asGridY(0),
      rotation: 0,
      label: 'BYTE',
      params: { value: 10, radix: 'dec' },
    };

    renderer.syncState(
      makeState({
        components: [input8],
        getPendingByteInput: (id) => (id === input8.id ? pendingByte : undefined),
      }),
    );

    const worldContainer = app.stage.children[1] as Container;
    const labelLayer = worldContainer.children[4] as Container;
    const input8Labels = labelLayer.children[0] as Container;
    const readoutText = input8Labels.children.find(
      (ch): ch is Text => ch instanceof Text && ch.text === '12',
    );
    expect(readoutText).toBeDefined();

    // Update live signals with new pending byte
    pendingByte = 99;
    renderer.updateLiveSignals({
      nodeStates: new Uint8Array(16),
      activeNodeCount: 0,
      heldButtons: new Set(),
      getPendingSwitchLevel: () => undefined,
      getPendingByteInput: (id) => (id === input8.id ? pendingByte : undefined),
    });
    expect(readoutText?.text).toBe('99');

    // Convert world (52, 43) [inc] and (52, 173) [dec] to current screen coords
    const cam = renderer.getCamera();
    const incScreenX = cam.panX + 52 * cam.zoom;
    const incScreenY = cam.panY + 43 * cam.zoom;
    const decScreenX = cam.panX + 52 * cam.zoom;
    const decScreenY = cam.panY + 173 * cam.zoom;

    for (const cb of canvasListeners.get('pointerdown') ?? []) {
      cb({
        pointerId: 1,
        button: 0,
        clientX: incScreenX,
        clientY: incScreenY,
        detail: 1,
      });
      cb({
        pointerId: 1,
        button: 0,
        clientX: decScreenX,
        clientY: decScreenY,
        detail: 1,
      });
    }
    expect(onStepByteInput).toHaveBeenNthCalledWith(1, input8.id, 1);
    expect(onStepByteInput).toHaveBeenNthCalledWith(2, input8.id, -1);

    renderer.destroy();
  });

  it('updates resize cursor on corner handle hover and dispatches onResizeAnnotationBox on drag commit', async () => {
    const canvasListeners = new Map<string, Set<(ev: unknown) => void>>();
    const onResizeAnnotationBox = vi.fn();
    const callbacks: SchematicRendererCallbacks = {
      ...createCallbacks(),
      onResizeAnnotationBox,
    };
    const { app } = createFakeApp();
    const canvas = app.canvas as unknown as {
      addEventListener: (t: string, cb: (ev: unknown) => void) => void;
      removeEventListener: (t: string, cb: (ev: unknown) => void) => void;
      style: Record<string, string>;
    };
    canvas.addEventListener = (t: string, cb: (ev: unknown) => void) => {
      let set = canvasListeners.get(t);
      if (!set) {
        set = new Set();
        canvasListeners.set(t, set);
      }
      set.add(cb);
    };
    canvas.removeEventListener = (t: string, cb: (ev: unknown) => void) => {
      canvasListeners.get(t)?.delete(cb);
    };

    const renderer = new PixiSchematicRenderer(callbacks, {
      createApplication: () => app,
    });
    await renderer.init(createFakeHostElement(800, 600));

    const box: PlacedComponent = {
      id: asComponentId(77),
      typeId: 'anno_box',
      x: asGridX(2),
      y: asGridY(2),
      rotation: 0,
      label: 'Stage',
      params: { width: 8, height: 6, lineStyle: 'dashed' },
    };

    renderer.syncState(
      makeState({
        components: [box],
        selectedComponentIds: [box.id],
      }),
    );

    // SE corner handle world = ((2+8)*24 + 6, (2+6)*24 + 6) = (246, 198)
    const cam = renderer.getCamera();
    const seScreenX = cam.panX + 246 * cam.zoom;
    const seScreenY = cam.panY + 198 * cam.zoom;

    for (const cb of canvasListeners.get('pointermove') ?? []) {
      cb({ pointerId: 1, button: 0, clientX: seScreenX, clientY: seScreenY, detail: 1 });
    }
    expect(canvas.style.cursor).toBe('nwse-resize');

    for (const cb of canvasListeners.get('pointerdown') ?? []) {
      cb({ pointerId: 1, button: 0, clientX: seScreenX, clientY: seScreenY, detail: 1 });
    }
    const dragEndX = seScreenX + 2 * 24 * cam.zoom;
    const dragEndY = seScreenY + 1 * 24 * cam.zoom;
    for (const cb of canvasListeners.get('pointermove') ?? []) {
      cb({ pointerId: 1, button: 0, clientX: dragEndX, clientY: dragEndY, detail: 1 });
    }
    for (const cb of canvasListeners.get('pointerup') ?? []) {
      cb({ pointerId: 1, button: 0, clientX: dragEndX, clientY: dragEndY, detail: 1 });
    }

    expect(onResizeAnnotationBox).toHaveBeenCalledTimes(1);
    expect(onResizeAnnotationBox).toHaveBeenCalledWith(box.id, asGridX(2), asGridY(2), 10, 7);

    renderer.destroy();
  });
});
