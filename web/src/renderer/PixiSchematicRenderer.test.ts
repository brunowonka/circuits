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
import { EMPTY_FIT_CAMERA, MIN_CAMERA_ZOOM } from './camera';
import { computePinnedHudLayout } from './hitTest';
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
    expect(fitCam.zoom).toBeGreaterThanOrEqual(MIN_CAMERA_ZOOM);
    expect(fitCam.zoom).toBeLessThanOrEqual(1.5);

    renderer.setZoomPercent(1);
    expect(renderer.getCamera().zoom).toBe(0.01);

    renderer.syncState(makeState({ components: [comp], zoomPercent: 5 }));
    expect(renderer.getCamera().zoom).toBe(0.05);

    renderer.syncState(makeState({ components: [comp], zoomPercent: 0 }));
    expect(renderer.getCamera().zoom).toBe(0.01);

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

  it('dispatches onOpenMemoryDetail once per mem_rw_64k double-click, dedupes pointerup+dblclick, gates readOnly/wire, and forwards readVramRegion', async () => {
    const canvasListeners = new Map<string, Set<(ev: unknown) => void>>();
    const onOpenMemoryDetail = vi.fn();
    const callbacks: SchematicRendererCallbacks = {
      ...createCallbacks(),
      onOpenMemoryDetail,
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
    await renderer.init(createFakeHostElement(1000, 800));

    const mem: PlacedComponent = {
      id: asComponentId(101),
      typeId: 'mem_rw_64k',
      x: asGridX(0),
      y: asGridY(0),
      rotation: 0,
      label: 'MEM',
      params: { readOnly: false },
    };
    const ascii: PlacedComponent = {
      id: asComponentId(102),
      typeId: 'io_ascii_display',
      x: asGridX(12),
      y: asGridY(0),
      rotation: 0,
      label: 'TTY',
      params: {},
    };

    const vramBytes = new Uint8Array(25).fill(0x20);
    vramBytes[0] = 0x4f; // 'O'
    vramBytes[1] = 0x4b; // 'K'
    let gen = 1;
    const readVramRegion = vi.fn((id: ComponentId, out?: Uint8Array) => {
      if (id !== ascii.id) return null;
      if (out) {
        out.set(vramBytes);
        return { dirtyGeneration: gen, data: out };
      }
      return { dirtyGeneration: gen, data: vramBytes };
    });

    renderer.syncState(
      makeState({
        components: [mem, ascii],
        selectedComponentIds: [mem.id],
        readVramRegion,
      }),
    );

    const worldContainer = app.stage.children[1] as Container;
    const componentLayer = worldContainer.children[3] as Container;
    const asciiOuter = componentLayer.children[1] as Container;
    const asciiText = asciiOuter.children.find(
      (ch): ch is Text => ch instanceof Text && ch.text.startsWith('OK'),
    );
    expect(asciiText).toBeDefined();

    // updateLiveSignals forwards readVramRegion as well
    gen = 2;
    vramBytes[2] = 0x21; // '!'
    renderer.updateLiveSignals({
      nodeStates: new Uint8Array(16),
      activeNodeCount: 0,
      heldButtons: new Set(),
      getPendingSwitchLevel: () => undefined,
      readVramRegion,
    });
    expect(asciiText?.text.startsWith('OK!')).toBe(true);

    // Body center of mem_rw_64k at world (96, 120)
    const cam = renderer.getCamera();
    const sx = cam.panX + 96 * cam.zoom;
    const sy = cam.panY + 120 * cam.zoom;

    // 1. pointerdown + pointerup(detail: 2) followed by dblclick -> deduplicated to 1 call
    for (const cb of canvasListeners.get('pointerdown') ?? []) {
      cb({ pointerId: 1, button: 0, clientX: sx, clientY: sy, detail: 2 });
    }
    for (const cb of canvasListeners.get('pointerup') ?? []) {
      cb({ pointerId: 1, button: 0, clientX: sx, clientY: sy, detail: 2 });
    }
    for (const cb of canvasListeners.get('dblclick') ?? []) {
      cb({ button: 0, clientX: sx, clientY: sy, detail: 2 });
    }
    expect(onOpenMemoryDetail).toHaveBeenCalledTimes(1);
    expect(onOpenMemoryDetail).toHaveBeenCalledWith(mem.id);

    // 2. Native browser path (pointerup detail: 0 -> dblclick detail: 2) -> fires once
    onOpenMemoryDetail.mockClear();
    for (const cb of canvasListeners.get('pointerdown') ?? []) {
      cb({ pointerId: 2, button: 0, clientX: sx, clientY: sy, detail: 0 });
    }
    for (const cb of canvasListeners.get('pointerup') ?? []) {
      cb({ pointerId: 2, button: 0, clientX: sx, clientY: sy, detail: 0 });
    }
    for (const cb of canvasListeners.get('dblclick') ?? []) {
      cb({ button: 0, clientX: sx, clientY: sy, detail: 2 });
    }
    expect(onOpenMemoryDetail).toHaveBeenCalledTimes(1);
    expect(onOpenMemoryDetail).toHaveBeenCalledWith(mem.id);

    // 3. Blocked in readOnly (Custom IC Peek) and wire mode
    onOpenMemoryDetail.mockClear();
    renderer.syncState(
      makeState({
        components: [mem, ascii],
        readOnly: true,
      }),
    );
    for (const cb of canvasListeners.get('dblclick') ?? []) {
      cb({ button: 0, clientX: sx, clientY: sy, detail: 2 });
    }
    expect(onOpenMemoryDetail).not.toHaveBeenCalled();

    renderer.syncState(
      makeState({
        components: [mem, ascii],
        readOnly: false,
        toolMode: 'wire',
      }),
    );
    for (const cb of canvasListeners.get('dblclick') ?? []) {
      cb({ button: 0, clientX: sx, clientY: sy, detail: 2 });
    }
    expect(onOpenMemoryDetail).not.toHaveBeenCalled();

    // 4. Destroy removes dblclick listener cleanly
    expect(canvasListeners.get('dblclick')?.size ?? 0).toBeGreaterThan(0);
    renderer.destroy();
    expect(canvasListeners.get('dblclick')?.size ?? 0).toBe(0);
  });

  it('suppresses onOpenMemoryDetail on drag>4px + dblclick (DEFECT-M4-01) and other invalid gestures, then opens on subsequent clean double-click', async () => {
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
      const onOpenMemoryDetail = vi.fn();
      const callbacks: SchematicRendererCallbacks = {
        ...createCallbacks(),
        onOpenMemoryDetail,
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
      await renderer.init(createFakeHostElement(1000, 800));

      const mem: PlacedComponent = {
        id: asComponentId(201),
        typeId: 'mem_rw_64k',
        x: asGridX(0),
        y: asGridY(0),
        rotation: 0,
        label: 'MEM',
        params: { readOnly: false },
      };

      renderer.syncState(
        makeState({
          components: [mem],
        }),
      );

      const cam = renderer.getCamera();
      const sx = cam.panX + 96 * cam.zoom;
      const sy = cam.panY + 120 * cam.zoom;

      // 1. Exact DEFECT-M4-01 reproduction:
      // pointerdown(1) -> pointerup(1) -> pointerdown(2) -> pointermove(+6px, 0) -> pointerup(2) -> dblclick(2)
      for (const cb of canvasListeners.get('pointerdown') ?? []) {
        cb({ pointerId: 1, button: 0, clientX: sx, clientY: sy, detail: 1 });
      }
      for (const cb of canvasListeners.get('pointerup') ?? []) {
        cb({ pointerId: 1, button: 0, clientX: sx, clientY: sy, detail: 1 });
      }
      for (const cb of canvasListeners.get('pointerdown') ?? []) {
        cb({ pointerId: 1, button: 0, clientX: sx, clientY: sy, detail: 2 });
      }
      for (const cb of canvasListeners.get('pointermove') ?? []) {
        cb({ pointerId: 1, button: 0, clientX: sx + 6, clientY: sy, detail: 2 });
      }
      for (const cb of canvasListeners.get('pointerup') ?? []) {
        cb({ pointerId: 1, button: 0, clientX: sx + 6, clientY: sy, detail: 2 });
      }
      for (const cb of canvasListeners.get('dblclick') ?? []) {
        cb({ button: 0, clientX: sx + 6, clientY: sy, detail: 2 });
      }
      expect(onOpenMemoryDetail).toHaveBeenCalledTimes(0);

      // 2. Subsequent clean double-click opens once
      for (const cb of canvasListeners.get('pointerdown') ?? []) {
        cb({ pointerId: 2, button: 0, clientX: sx, clientY: sy, detail: 0 });
      }
      for (const cb of canvasListeners.get('pointerup') ?? []) {
        cb({ pointerId: 2, button: 0, clientX: sx, clientY: sy, detail: 0 });
      }
      for (const cb of canvasListeners.get('dblclick') ?? []) {
        cb({ button: 0, clientX: sx, clientY: sy, detail: 2 });
      }
      expect(onOpenMemoryDetail).toHaveBeenCalledTimes(1);
      expect(onOpenMemoryDetail).toHaveBeenCalledWith(mem.id);

      // 3. Outside release (window.pointerup) + dblclick -> 0 calls
      onOpenMemoryDetail.mockClear();
      for (const cb of canvasListeners.get('pointerdown') ?? []) {
        cb({ pointerId: 3, button: 0, clientX: sx, clientY: sy, detail: 2 });
      }
      for (const cb of winListeners.get('pointerup') ?? []) {
        cb({ pointerId: 3, button: 0, clientX: sx, clientY: sy, detail: 2 });
      }
      for (const cb of canvasListeners.get('dblclick') ?? []) {
        cb({ button: 0, clientX: sx, clientY: sy, detail: 2 });
      }
      expect(onOpenMemoryDetail).toHaveBeenCalledTimes(0);

      // 4. Additive deselect (Shift+click on already-selected mem_rw_64k) + dblclick -> 0 calls
      renderer.syncState(
        makeState({
          components: [mem],
          selectedComponentIds: [mem.id],
        }),
      );
      for (const cb of canvasListeners.get('pointerdown') ?? []) {
        cb({ pointerId: 4, button: 0, clientX: sx, clientY: sy, shiftKey: true, detail: 2 });
      }
      for (const cb of canvasListeners.get('pointerup') ?? []) {
        cb({ pointerId: 4, button: 0, clientX: sx, clientY: sy, shiftKey: true, detail: 2 });
      }
      for (const cb of canvasListeners.get('dblclick') ?? []) {
        cb({ button: 0, clientX: sx, clientY: sy, detail: 2 });
      }
      expect(onOpenMemoryDetail).toHaveBeenCalledTimes(0);

      // 5. Modifier keys, pin double-click, pan mode, and armed placement -> 0 calls
      for (const mod of [{ shiftKey: true }, { ctrlKey: true }, { metaKey: true }]) {
        for (const cb of canvasListeners.get('dblclick') ?? []) {
          cb({ button: 0, clientX: sx, clientY: sy, detail: 2, ...mod });
        }
      }
      const pinX = cam.panX + 0 * cam.zoom;
      const pinY = cam.panY + 24 * cam.zoom;
      for (const cb of canvasListeners.get('dblclick') ?? []) {
        cb({ button: 0, clientX: pinX, clientY: pinY, detail: 2 });
      }
      renderer.syncState(makeState({ components: [mem], toolMode: 'pan' }));
      for (const cb of canvasListeners.get('dblclick') ?? []) {
        cb({ button: 0, clientX: sx, clientY: sy, detail: 2 });
      }
      renderer.syncState(
        makeState({ components: [mem], toolMode: 'select', armedTypeId: 'gate_not' }),
      );
      for (const cb of canvasListeners.get('dblclick') ?? []) {
        cb({ button: 0, clientX: sx, clientY: sy, detail: 2 });
      }
      expect(onOpenMemoryDetail).toHaveBeenCalledTimes(0);

      renderer.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('suppresses onOpenMemoryDetail on wire/armed/button swallowed releases (DEFECT-M4-02) and simultaneous pan + left-release (DEFECT-M4-03), then recovers', async () => {
    const canvasListeners = new Map<string, Set<(ev: unknown) => void>>();
    const onOpenMemoryDetail = vi.fn();
    let placedMem: PlacedComponent | null = null;
    let rendererRef: PixiSchematicRenderer | null = null;

    const mem: PlacedComponent = {
      id: asComponentId(301),
      typeId: 'mem_rw_64k',
      x: asGridX(2),
      y: asGridY(2),
      rotation: 0,
      label: 'MEM',
      params: { readOnly: false },
    };
    const wire: WireSegment = {
      id: asWireId('w_adj'),
      x1: asGridX(2),
      y1: asGridY(0),
      x2: asGridX(2),
      y2: asGridY(2),
      bitWidth: 1,
    };
    const btn: PlacedComponent = {
      id: asComponentId(302),
      typeId: 'io_button',
      x: asGridX(2),
      y: asGridY(0),
      rotation: 0,
      label: 'BTN',
      params: {},
    };

    const callbacks: SchematicRendererCallbacks = {
      ...createCallbacks(),
      onOpenMemoryDetail,
      onPlaceArmedComponent: (typeId, x, y, rotation) => {
        if (typeId === 'mem_rw_64k' && rendererRef !== null) {
          placedMem = {
            id: asComponentId(303),
            typeId,
            x,
            y,
            rotation,
            label: 'PLACED_MEM',
            params: { readOnly: false },
          };
          rendererRef.syncState(
            makeState({
              components: [placedMem],
              armedTypeId: null,
            }),
          );
        }
      },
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
    rendererRef = renderer;
    await renderer.init(createFakeHostElement(1000, 800));

    const emitCanvas = (type: string, ev: unknown) => {
      for (const cb of canvasListeners.get(type) ?? []) {
        cb(ev);
      }
    };

    // 1. Wire-adjacent swallowedPointerId (DEFECT-M4-02)
    renderer.syncState(
      makeState({
        components: [mem],
        wires: [wire],
      }),
    );
    const cam = renderer.getCamera();
    const toClient = (wx: number, wy: number) => ({
      x: cam.panX + wx * cam.zoom,
      y: cam.panY + wy * cam.zoom,
    });

    const wirePt = toClient(52, 45);
    const bodyNearWirePt = toClient(52, 49);
    emitCanvas('pointerdown', {
      pointerId: 60,
      button: 0,
      clientX: wirePt.x,
      clientY: wirePt.y,
      detail: 2,
    });
    emitCanvas('pointermove', {
      pointerId: 60,
      button: 0,
      clientX: bodyNearWirePt.x,
      clientY: bodyNearWirePt.y,
      detail: 2,
    });
    emitCanvas('pointerup', {
      pointerId: 60,
      button: 0,
      clientX: bodyNearWirePt.x,
      clientY: bodyNearWirePt.y,
      detail: 2,
    });
    emitCanvas('dblclick', {
      button: 0,
      clientX: bodyNearWirePt.x,
      clientY: bodyNearWirePt.y,
      detail: 2,
    });
    expect(callbacks.onSelect).toHaveBeenCalledWith([], [wire.id]);
    expect(onOpenMemoryDetail).toHaveBeenCalledTimes(0);

    // 2. Pressing button adjacent to mem_rw_64k (DEFECT-M4-02)
    renderer.syncState(
      makeState({
        components: [mem, btn],
      }),
    );
    const btnPt = toClient(70, 36);
    const memTopPt = toClient(70, 52);
    emitCanvas('pointerdown', {
      pointerId: 61,
      button: 0,
      clientX: btnPt.x,
      clientY: btnPt.y,
      detail: 2,
    });
    emitCanvas('pointermove', {
      pointerId: 61,
      button: 0,
      clientX: memTopPt.x,
      clientY: memTopPt.y,
      detail: 2,
    });
    emitCanvas('pointerup', {
      pointerId: 61,
      button: 0,
      clientX: memTopPt.x,
      clientY: memTopPt.y,
      detail: 2,
    });
    emitCanvas('dblclick', {
      button: 0,
      clientX: memTopPt.x,
      clientY: memTopPt.y,
      detail: 2,
    });
    expect(callbacks.onPressButton).toHaveBeenCalledWith(btn.id);
    expect(callbacks.onReleaseButton).toHaveBeenCalledWith(btn.id);
    expect(onOpenMemoryDetail).toHaveBeenCalledTimes(0);

    // 3. Simultaneous middle-mouse pan + left-release detail: 2 (DEFECT-M4-03)
    const memCenterPt = toClient(132, 120);
    emitCanvas('pointerdown', {
      pointerId: 70,
      button: 0,
      clientX: memCenterPt.x,
      clientY: memCenterPt.y,
      detail: 2,
    });
    emitCanvas('pointerdown', {
      pointerId: 71,
      button: 1,
      clientX: memCenterPt.x,
      clientY: memCenterPt.y,
    });
    emitCanvas('pointerup', {
      pointerId: 70,
      button: 0,
      clientX: memCenterPt.x,
      clientY: memCenterPt.y,
      detail: 2,
    });
    emitCanvas('dblclick', {
      button: 0,
      clientX: memCenterPt.x,
      clientY: memCenterPt.y,
      detail: 2,
    });
    emitCanvas('pointerup', {
      pointerId: 71,
      button: 1,
      clientX: memCenterPt.x,
      clientY: memCenterPt.y,
    });
    emitCanvas('dblclick', {
      button: 0,
      clientX: memCenterPt.x,
      clientY: memCenterPt.y,
      detail: 2,
    });
    expect(onOpenMemoryDetail).toHaveBeenCalledTimes(0);

    // Recovery on mem: native then synthetic double-click each fire once
    emitCanvas('pointerdown', {
      pointerId: 72,
      button: 0,
      clientX: memCenterPt.x,
      clientY: memCenterPt.y,
      detail: 0,
    });
    emitCanvas('pointerup', {
      pointerId: 72,
      button: 0,
      clientX: memCenterPt.x,
      clientY: memCenterPt.y,
      detail: 0,
    });
    emitCanvas('dblclick', {
      button: 0,
      clientX: memCenterPt.x,
      clientY: memCenterPt.y,
      detail: 2,
    });
    expect(onOpenMemoryDetail).toHaveBeenCalledTimes(1);
    expect(onOpenMemoryDetail).toHaveBeenLastCalledWith(mem.id);

    emitCanvas('pointerdown', {
      pointerId: 73,
      button: 0,
      clientX: memCenterPt.x,
      clientY: memCenterPt.y,
      detail: 2,
    });
    emitCanvas('pointerup', {
      pointerId: 73,
      button: 0,
      clientX: memCenterPt.x,
      clientY: memCenterPt.y,
      detail: 2,
    });
    emitCanvas('dblclick', {
      button: 0,
      clientX: memCenterPt.x,
      clientY: memCenterPt.y,
      detail: 2,
    });
    expect(onOpenMemoryDetail).toHaveBeenCalledTimes(2);
    expect(onOpenMemoryDetail).toHaveBeenLastCalledWith(mem.id);

    // 4. Armed-placement disarm-on-place swallowedPointerId (DEFECT-M4-02) + recovery
    onOpenMemoryDetail.mockClear();
    renderer.syncState(
      makeState({
        components: [],
        armedTypeId: 'mem_rw_64k',
      }),
    );
    const placePt = toClient(132, 408);
    emitCanvas('pointermove', {
      pointerId: 80,
      button: 0,
      clientX: placePt.x,
      clientY: placePt.y,
    });
    emitCanvas('pointerdown', {
      pointerId: 80,
      button: 0,
      clientX: placePt.x,
      clientY: placePt.y,
      detail: 2,
    });
    expect(placedMem).not.toBeNull();
    emitCanvas('pointerup', {
      pointerId: 80,
      button: 0,
      clientX: placePt.x,
      clientY: placePt.y,
      detail: 2,
    });
    emitCanvas('dblclick', {
      button: 0,
      clientX: placePt.x,
      clientY: placePt.y,
      detail: 2,
    });
    expect(onOpenMemoryDetail).toHaveBeenCalledTimes(0);

    // Recovery after armed placement: native and synthetic double-clicks each fire once
    emitCanvas('pointerdown', {
      pointerId: 81,
      button: 0,
      clientX: placePt.x,
      clientY: placePt.y,
      detail: 0,
    });
    emitCanvas('pointerup', {
      pointerId: 81,
      button: 0,
      clientX: placePt.x,
      clientY: placePt.y,
      detail: 0,
    });
    emitCanvas('dblclick', {
      button: 0,
      clientX: placePt.x,
      clientY: placePt.y,
      detail: 2,
    });
    expect(onOpenMemoryDetail).toHaveBeenCalledTimes(1);
    expect(onOpenMemoryDetail).toHaveBeenLastCalledWith(asComponentId(303));

    emitCanvas('pointerdown', {
      pointerId: 82,
      button: 0,
      clientX: placePt.x,
      clientY: placePt.y,
      detail: 2,
    });
    emitCanvas('pointerup', {
      pointerId: 82,
      button: 0,
      clientX: placePt.x,
      clientY: placePt.y,
      detail: 2,
    });
    emitCanvas('dblclick', {
      button: 0,
      clientX: placePt.x,
      clientY: placePt.y,
      detail: 2,
    });
    expect(onOpenMemoryDetail).toHaveBeenCalledTimes(2);
    expect(onOpenMemoryDetail).toHaveBeenLastCalledWith(asComponentId(303));

    renderer.destroy();
  });

  it('suppresses onOpenMemoryDetail on cross-target <=4px drift (DEFECT-M4-04), mid-press completed pan (DEFECT-M4-05), and mid-press deleted button (DEFECT-M4-06), then recovers', async () => {
    const canvasListeners = new Map<string, Set<(ev: unknown) => void>>();
    const onOpenMemoryDetail = vi.fn();

    const mem: PlacedComponent = {
      id: asComponentId(401),
      typeId: 'mem_rw_64k',
      x: asGridX(2),
      y: asGridY(2),
      rotation: 0,
      label: 'MEM',
      params: { readOnly: false },
    };
    const gate: PlacedComponent = {
      id: asComponentId(402),
      typeId: 'gate_not',
      x: asGridX(0),
      y: asGridY(2),
      rotation: 0,
      label: 'NOT',
      params: {},
    };
    const btn: PlacedComponent = {
      id: asComponentId(403),
      typeId: 'io_button',
      x: asGridX(2),
      y: asGridY(0),
      rotation: 0,
      label: 'BTN',
      params: {},
    };

    const callbacks: SchematicRendererCallbacks = {
      ...createCallbacks(),
      onOpenMemoryDetail,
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
    await renderer.init(createFakeHostElement(1000, 800));

    const emitCanvas = (type: string, ev: unknown) => {
      for (const cb of canvasListeners.get(type) ?? []) {
        cb(ev);
      }
    };

    renderer.syncState(
      makeState({
        components: [mem, gate, btn],
      }),
    );

    const cam = renderer.getCamera();
    const toClient = (wx: number, wy: number) => ({
      x: cam.panX + wx * cam.zoom,
      y: cam.panY + wy * cam.zoom,
    });

    // 1. DEFECT-M4-04: gate_not -> +3px drift onto mem_rw_64k (synthetic detail: 2 and native detail: 0 -> dblclick(2))
    const gatePt = toClient(47, 55);
    const memEdgePt = toClient(50, 55);
    emitCanvas('pointerdown', {
      pointerId: 10,
      button: 0,
      clientX: gatePt.x,
      clientY: gatePt.y,
      detail: 2,
    });
    emitCanvas('pointermove', {
      pointerId: 10,
      button: 0,
      clientX: memEdgePt.x,
      clientY: memEdgePt.y,
      detail: 2,
    });
    emitCanvas('pointerup', {
      pointerId: 10,
      button: 0,
      clientX: memEdgePt.x,
      clientY: memEdgePt.y,
      detail: 2,
    });
    emitCanvas('dblclick', {
      button: 0,
      clientX: memEdgePt.x,
      clientY: memEdgePt.y,
      detail: 2,
    });

    emitCanvas('pointerdown', {
      pointerId: 11,
      button: 0,
      clientX: gatePt.x,
      clientY: gatePt.y,
      detail: 0,
    });
    emitCanvas('pointermove', {
      pointerId: 11,
      button: 0,
      clientX: memEdgePt.x,
      clientY: memEdgePt.y,
      detail: 0,
    });
    emitCanvas('pointerup', {
      pointerId: 11,
      button: 0,
      clientX: memEdgePt.x,
      clientY: memEdgePt.y,
      detail: 0,
    });
    emitCanvas('dblclick', {
      button: 0,
      clientX: memEdgePt.x,
      clientY: memEdgePt.y,
      detail: 2,
    });

    // 2. DEFECT-M4-04: mem_rw_64k pin a0 -> +3px drift inward onto mem_rw_64k body
    const pinPt = toClient(57, 72);
    const bodyNearPinPt = toClient(60, 72);
    emitCanvas('pointerdown', {
      pointerId: 12,
      button: 0,
      clientX: pinPt.x,
      clientY: pinPt.y,
      detail: 2,
    });
    emitCanvas('pointermove', {
      pointerId: 12,
      button: 0,
      clientX: bodyNearPinPt.x,
      clientY: bodyNearPinPt.y,
      detail: 2,
    });
    emitCanvas('pointerup', {
      pointerId: 12,
      button: 0,
      clientX: bodyNearPinPt.x,
      clientY: bodyNearPinPt.y,
      detail: 2,
    });
    emitCanvas('dblclick', {
      button: 0,
      clientX: bodyNearPinPt.x,
      clientY: bodyNearPinPt.y,
      detail: 2,
    });

    emitCanvas('pointerdown', {
      pointerId: 13,
      button: 0,
      clientX: pinPt.x,
      clientY: pinPt.y,
      detail: 0,
    });
    emitCanvas('pointermove', {
      pointerId: 13,
      button: 0,
      clientX: bodyNearPinPt.x,
      clientY: bodyNearPinPt.y,
      detail: 0,
    });
    emitCanvas('pointerup', {
      pointerId: 13,
      button: 0,
      clientX: bodyNearPinPt.x,
      clientY: bodyNearPinPt.y,
      detail: 0,
    });
    emitCanvas('dblclick', {
      button: 0,
      clientX: bodyNearPinPt.x,
      clientY: bodyNearPinPt.y,
      detail: 2,
    });

    // 3. DEFECT-M4-05: middle-mouse pan started & finished before left-release detail: 2
    const memBodyPt = toClient(132, 120);
    emitCanvas('pointerdown', {
      pointerId: 1,
      button: 0,
      clientX: memBodyPt.x,
      clientY: memBodyPt.y,
      detail: 2,
    });
    emitCanvas('pointerdown', {
      pointerId: 2,
      button: 1,
      clientX: memBodyPt.x,
      clientY: memBodyPt.y,
    });
    emitCanvas('pointermove', {
      pointerId: 2,
      button: 1,
      clientX: memBodyPt.x + 20,
      clientY: memBodyPt.y + 20,
    });
    emitCanvas('pointerup', {
      pointerId: 2,
      button: 1,
      clientX: memBodyPt.x + 20,
      clientY: memBodyPt.y + 20,
    });
    emitCanvas('pointerup', {
      pointerId: 1,
      button: 0,
      clientX: memBodyPt.x,
      clientY: memBodyPt.y,
      detail: 2,
    });
    emitCanvas('dblclick', {
      button: 0,
      clientX: memBodyPt.x + 20,
      clientY: memBodyPt.y + 20,
      detail: 2,
    });

    // 4. DEFECT-M4-06: pressingButton cleared mid-press by syncState/updateContext
    const postPanCam = renderer.getCamera();
    const toPostPanClient = (wx: number, wy: number) => ({
      x: postPanCam.panX + wx * postPanCam.zoom,
      y: postPanCam.panY + wy * postPanCam.zoom,
    });
    const btnPt = toPostPanClient(70, 36);
    const memTopPt = toPostPanClient(70, 60);
    emitCanvas('pointerdown', {
      pointerId: 40,
      button: 0,
      clientX: btnPt.x,
      clientY: btnPt.y,
      detail: 2,
    });
    renderer.syncState(
      makeState({
        components: [mem, gate],
      }),
    );
    emitCanvas('pointerup', {
      pointerId: 40,
      button: 0,
      clientX: memTopPt.x,
      clientY: memTopPt.y,
      detail: 2,
    });
    emitCanvas('dblclick', {
      button: 0,
      clientX: memTopPt.x,
      clientY: memTopPt.y,
      detail: 2,
    });

    expect(onOpenMemoryDetail).toHaveBeenCalledTimes(0);

    // Clean recovery: native (detail: 0 -> dblclick(2)) and synthetic (detail: 2) each open once
    const recoveryPt = toPostPanClient(132, 120);
    emitCanvas('pointerdown', {
      pointerId: 41,
      button: 0,
      clientX: recoveryPt.x,
      clientY: recoveryPt.y,
      detail: 0,
    });
    emitCanvas('pointerup', {
      pointerId: 41,
      button: 0,
      clientX: recoveryPt.x,
      clientY: recoveryPt.y,
      detail: 0,
    });
    emitCanvas('dblclick', {
      button: 0,
      clientX: recoveryPt.x,
      clientY: recoveryPt.y,
      detail: 2,
    });
    expect(onOpenMemoryDetail).toHaveBeenCalledTimes(1);
    expect(onOpenMemoryDetail).toHaveBeenLastCalledWith(mem.id);

    emitCanvas('pointerdown', {
      pointerId: 42,
      button: 0,
      clientX: recoveryPt.x,
      clientY: recoveryPt.y,
      detail: 2,
    });
    emitCanvas('pointerup', {
      pointerId: 42,
      button: 0,
      clientX: recoveryPt.x,
      clientY: recoveryPt.y,
      detail: 2,
    });
    emitCanvas('dblclick', {
      button: 0,
      clientX: recoveryPt.x,
      clientY: recoveryPt.y,
      detail: 2,
    });
    expect(onOpenMemoryDetail).toHaveBeenCalledTimes(2);
    expect(onOpenMemoryDetail).toHaveBeenLastCalledWith(mem.id);

    renderer.destroy();
  });

  it('forwards pinnedEnabled and hudTopInset to pinnedHudLayer and interaction controller, supporting HUD switch poke, select, and double-click pan', async () => {
    const canvasListeners = new Map<string, Set<(ev: unknown) => void>>();
    const callbacks = createCallbacks();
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
    await renderer.init(createFakeHostElement(1000, 800));

    const sw: PlacedComponent = {
      id: asComponentId(501),
      typeId: 'io_switch',
      x: asGridX(2),
      y: asGridY(2),
      rotation: 90,
      label: 'SW_HUD',
      params: { defaultState: 0, pinned: true },
    };
    const led: PlacedComponent = {
      id: asComponentId(502),
      typeId: 'io_led',
      x: asGridX(100),
      y: asGridY(2),
      rotation: 0,
      label: 'FAR_LED',
      params: { color: 'green', pinned: true },
    };

    renderer.syncState(
      makeState({
        components: [sw, led],
        pinnedEnabled: true,
        hudTopInset: 60,
      }),
    );

    expect(app.stage.children).toHaveLength(3);
    const pinnedHudLayer = app.stage.children[2] as Container;
    expect(pinnedHudLayer.visible).toBe(true);
    expect(pinnedHudLayer.children).toHaveLength(3); // trayGfx + 2 cards

    const layout = computePinnedHudLayout([sw, led], { width: 1000, height: 800 }, true, 60);
    const swCard = layout.cards[0];
    const ledCard = layout.cards[1];
    expect(swCard && ledCard).toBeDefined();
    if (!swCard || !ledCard) return;
    expect(swCard.screenRect.minY).toBe(60);

    const emitCanvas = (type: string, ev: unknown) => {
      for (const cb of canvasListeners.get(type) ?? []) {
        cb(ev);
      }
    };

    // Click HUD switch rocker -> invokes onToggleSwitch
    emitCanvas('pointerdown', {
      pointerId: 1,
      button: 0,
      clientX: swCard.cardCenterX + 8,
      clientY: swCard.cardCenterY,
      detail: 1,
    });
    emitCanvas('pointerup', {
      pointerId: 1,
      button: 0,
      clientX: swCard.cardCenterX + 8,
      clientY: swCard.cardCenterY,
      detail: 1,
    });
    expect(callbacks.onToggleSwitch).toHaveBeenCalledWith(sw.id);

    // Double-click HUD LED card -> selects LED and pans camera onto world center (101*24, 3*24)
    emitCanvas('pointerdown', {
      pointerId: 2,
      button: 0,
      clientX: ledCard.cardCenterX,
      clientY: ledCard.cardCenterY,
      detail: 2,
    });
    emitCanvas('pointerup', {
      pointerId: 2,
      button: 0,
      clientX: ledCard.cardCenterX,
      clientY: ledCard.cardCenterY,
      detail: 2,
    });
    emitCanvas('dblclick', {
      button: 0,
      clientX: ledCard.cardCenterX,
      clientY: ledCard.cardCenterY,
      detail: 2,
    });
    expect(callbacks.onSelect).toHaveBeenCalledWith([led.id], []);
    const camAfterPan = renderer.getCamera();
    expect(camAfterPan.panX).toBeCloseTo(500 - 101 * 24 * camAfterPan.zoom, 4);
    expect(camAfterPan.panY).toBeCloseTo(400 - 3 * 24 * camAfterPan.zoom, 4);

    // Turning pinnedEnabled: false hides pinnedHudLayer and disables HUD clicks
    (callbacks.onToggleSwitch as ReturnType<typeof vi.fn>).mockClear();
    renderer.syncState(
      makeState({
        components: [sw, led],
        pinnedEnabled: false,
        hudTopInset: 60,
      }),
    );
    expect(pinnedHudLayer.visible).toBe(false);
    emitCanvas('pointerdown', {
      pointerId: 3,
      button: 0,
      clientX: swCard.cardCenterX + 8,
      clientY: swCard.cardCenterY,
      detail: 1,
    });
    expect(callbacks.onToggleSwitch).not.toHaveBeenCalled();

    renderer.destroy();
  });

  it('wires anno_inline_note resize and deduplicated onOpenNoteEditor in both editable and readOnly Peek modes while keeping onOpenMemoryDetail blocked in readOnly', async () => {
    const canvasListeners = new Map<string, Set<(ev: unknown) => void>>();
    const onResizeAnnotationBox = vi.fn();
    const onOpenNoteEditor = vi.fn();
    const onOpenMemoryDetail = vi.fn();
    const callbacks: SchematicRendererCallbacks = {
      ...createCallbacks(),
      onResizeAnnotationBox,
      onOpenNoteEditor,
      onOpenMemoryDetail,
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
    await renderer.init(createFakeHostElement(1000, 800));

    const inlineNote: PlacedComponent = {
      id: asComponentId(701),
      typeId: 'anno_inline_note',
      x: asGridX(10),
      y: asGridY(10),
      rotation: 0,
      label: 'Inline',
      params: { width: 10, height: 6, lineStyle: 'dashed', fontSize: 'sm', text: 'Line 1' },
    }; // [240..480, 240..384], SE handle (486, 390)
    const noteCard: PlacedComponent = {
      id: asComponentId(702),
      typeId: 'anno_note',
      x: asGridX(2),
      y: asGridY(2),
      rotation: 0,
      label: 'Card',
      params: { text: 'Note body' },
    }; // [48..96, 48..96], center (72, 72)
    const mem: PlacedComponent = {
      id: asComponentId(703),
      typeId: 'mem_rw_64k',
      x: asGridX(24),
      y: asGridY(2),
      rotation: 0,
      label: 'RAM0',
      params: { readOnly: false },
    }; // body center (672, 168)

    const emitCanvas = (type: string, ev: unknown) => {
      for (const cb of canvasListeners.get(type) ?? []) {
        cb(ev);
      }
    };

    // 1. 4-corner resize on anno_inline_note fires onResizeAnnotationBox
    renderer.syncState(
      makeState({
        components: [inlineNote, noteCard, mem],
        selectedComponentIds: [inlineNote.id],
      }),
    );
    const cam = renderer.getCamera();
    const toClient = (wx: number, wy: number) => ({
      x: cam.panX + wx * cam.zoom,
      y: cam.panY + wy * cam.zoom,
    });
    const sePt = toClient(486, 390);
    const seEndPt = toClient(486 + 24, 390 + 24);
    emitCanvas('pointerdown', {
      pointerId: 1,
      button: 0,
      clientX: sePt.x,
      clientY: sePt.y,
      detail: 1,
    });
    emitCanvas('pointermove', { pointerId: 1, button: 0, clientX: seEndPt.x, clientY: seEndPt.y });
    emitCanvas('pointerup', {
      pointerId: 1,
      button: 0,
      clientX: seEndPt.x,
      clientY: seEndPt.y,
      detail: 1,
    });
    expect(onResizeAnnotationBox).toHaveBeenCalledWith(inlineNote.id, 10, 10, 11, 7);

    // 2. Editable mode: pointerup(detail: 2) + dblclick(detail: 2) deduplicates to 1 onOpenNoteEditor call
    const cardPt = toClient(72, 72);
    emitCanvas('pointerdown', {
      pointerId: 2,
      button: 0,
      clientX: cardPt.x,
      clientY: cardPt.y,
      detail: 2,
    });
    emitCanvas('pointerup', {
      pointerId: 2,
      button: 0,
      clientX: cardPt.x,
      clientY: cardPt.y,
      detail: 2,
    });
    emitCanvas('dblclick', { button: 0, clientX: cardPt.x, clientY: cardPt.y, detail: 2 });
    expect(onOpenNoteEditor).toHaveBeenCalledTimes(1);
    expect(onOpenNoteEditor).toHaveBeenCalledWith(noteCard.id);

    // 3. Native path on inlineNote body text (256, 278)
    onOpenNoteEditor.mockClear();
    const inlineBodyPt = toClient(256, 278);
    emitCanvas('pointerdown', {
      pointerId: 3,
      button: 0,
      clientX: inlineBodyPt.x,
      clientY: inlineBodyPt.y,
      detail: 0,
    });
    emitCanvas('pointerup', {
      pointerId: 3,
      button: 0,
      clientX: inlineBodyPt.x,
      clientY: inlineBodyPt.y,
      detail: 0,
    });
    emitCanvas('dblclick', {
      button: 0,
      clientX: inlineBodyPt.x,
      clientY: inlineBodyPt.y,
      detail: 2,
    });
    expect(onOpenNoteEditor).toHaveBeenCalledTimes(1);
    expect(onOpenNoteEditor).toHaveBeenCalledWith(inlineNote.id);

    // 4. Custom IC Peek (readOnly: true): note double-click works (<= 4px jitter + deduplicated), > 4px pan blocked, mem_rw_64k blocked
    renderer.syncState(
      makeState({
        components: [inlineNote, noteCard, mem],
        readOnly: true,
      }),
    );

    onOpenNoteEditor.mockClear();
    emitCanvas('pointerdown', {
      pointerId: 4,
      button: 0,
      clientX: cardPt.x,
      clientY: cardPt.y,
      detail: 2,
    });
    emitCanvas('pointermove', {
      pointerId: 4,
      button: 0,
      clientX: cardPt.x + 2,
      clientY: cardPt.y + 2,
    });
    emitCanvas('pointerup', {
      pointerId: 4,
      button: 0,
      clientX: cardPt.x + 2,
      clientY: cardPt.y + 2,
      detail: 2,
    });
    emitCanvas('dblclick', { button: 0, clientX: cardPt.x + 2, clientY: cardPt.y + 2, detail: 2 });
    expect(onOpenNoteEditor).toHaveBeenCalledTimes(1);
    expect(onOpenNoteEditor).toHaveBeenCalledWith(noteCard.id);

    // > 4px pan drag in readOnly suppresses onOpenNoteEditor
    onOpenNoteEditor.mockClear();
    emitCanvas('pointerdown', {
      pointerId: 5,
      button: 0,
      clientX: cardPt.x,
      clientY: cardPt.y,
      detail: 1,
    });
    emitCanvas('pointermove', {
      pointerId: 5,
      button: 0,
      clientX: cardPt.x + 10,
      clientY: cardPt.y,
    });
    emitCanvas('pointerup', {
      pointerId: 5,
      button: 0,
      clientX: cardPt.x + 10,
      clientY: cardPt.y,
      detail: 1,
    });
    emitCanvas('dblclick', { button: 0, clientX: cardPt.x + 10, clientY: cardPt.y, detail: 2 });
    expect(onOpenNoteEditor).not.toHaveBeenCalled();

    // mem_rw_64k stays blocked in readOnly: true
    const memPt = toClient(672, 168);
    emitCanvas('pointerdown', {
      pointerId: 6,
      button: 0,
      clientX: memPt.x,
      clientY: memPt.y,
      detail: 2,
    });
    emitCanvas('pointerup', {
      pointerId: 6,
      button: 0,
      clientX: memPt.x,
      clientY: memPt.y,
      detail: 2,
    });
    emitCanvas('dblclick', { button: 0, clientX: memPt.x, clientY: memPt.y, detail: 2 });
    expect(onOpenMemoryDetail).not.toHaveBeenCalled();

    renderer.destroy();
  });
});
