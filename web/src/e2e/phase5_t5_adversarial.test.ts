import { Container, Graphics, type Text } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ComponentIdAllocator,
  type ComponentParams,
  type ComponentTypeId,
  type CustomIcRegistry,
  type FlattenedNetlist,
  type GridPoint,
  type LedColor,
  type LogicLevel,
  type NetlistComponent,
  type PlacedComponent,
  type ProjectDocument,
  type RotationDeg,
  type SchematicDocument,
  type WireSegment,
  asComponentId,
  asGridX,
  asGridY,
  asNodeId,
  asWireId,
  compileSchematic,
  createCustomIcRegistry,
  createEmptyProject,
  getComponentPinWorldPositions,
} from '../core';
import {
  type InteractionContext,
  RENDERER_COLORS,
  SchematicScene,
  createCanvasInteractionController,
  createRendererAssets,
  destroyRendererAssets,
  getInnerActuatorZones,
} from '../renderer';
import {
  StorageError,
  exportProjectBundle,
  importProjectBundle,
  parseProjectDocument,
  parseSchematicDocument,
} from '../storage';
import type { WorkspaceLogic } from '../ui/state/workspaceLogic';
import {
  ArenaConsumer,
  ArenaProducer,
  INPUT_KIND_BUTTON_SET,
  INPUT_KIND_BYTE_SET,
  INPUT_KIND_SWITCH_SET,
  type InputKind,
  MockSimBackend,
  allocateArena,
  createDefaultSimBackend,
} from '../worker';
import {
  type E2EWorkspaceHarness,
  createE2EWorkspaceHarness,
  readSabNodeLogicLevel,
  runWorkerTicksAndPoll,
} from './harness';

const OUT_PINS = ['out0', 'out1', 'out2', 'out3', 'out4', 'out5', 'out6', 'out7'] as const;
const IN_PINS = ['in0', 'in1', 'in2', 'in3', 'in4', 'in5', 'in6', 'in7'] as const;
const Q_PINS = ['q0', 'q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7'] as const;
const A_PINS = ['a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7'] as const;
const B_PINS = ['b0', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7'] as const;
const SUM_PINS = ['sum0', 'sum1', 'sum2', 'sum3', 'sum4', 'sum5', 'sum6', 'sum7'] as const;
const SEG_PINS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'dp'] as const;
const CLED_PINS = ['b0', 'b1', 'g0', 'g1', 'g2', 'r0', 'r1', 'r2'] as const;

const activeHarnesses: E2EWorkspaceHarness[] = [];
const activeAssets: ReturnType<typeof createRendererAssets>[] = [];
const activeScenes: SchematicScene[] = [];

async function makeHarness(
  options?: Parameters<typeof createE2EWorkspaceHarness>[0],
): Promise<E2EWorkspaceHarness> {
  const h = await createE2EWorkspaceHarness(options);
  activeHarnesses.push(h);
  return h;
}

function makeScene(): {
  readonly stage: Container;
  readonly assets: ReturnType<typeof createRendererAssets>;
  readonly scene: SchematicScene;
} {
  const stage = new Container();
  const assets = createRendererAssets();
  const scene = new SchematicScene(stage, assets);
  activeAssets.push(assets);
  activeScenes.push(scene);
  scene.setCamera({ panX: 0, panY: 0, zoom: 1.0 }, { width: 1600, height: 1000 });
  return { stage, assets, scene };
}

function readPinByte(
  workspace: WorkspaceLogic,
  componentId: PlacedComponent['id'],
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

function readSabByte(
  h: E2EWorkspaceHarness,
  componentId: PlacedComponent['id'],
  pinNames: readonly string[],
): number {
  const nodes = h.workspace.getComponentPinNodes(componentId);
  if (nodes === undefined) return 0;
  let value = 0;
  for (let i = 0; i < pinNames.length; i++) {
    const name = pinNames[i];
    const nodeId = name !== undefined ? nodes[name] : undefined;
    if (nodeId !== undefined && readSabNodeLogicLevel(h, nodeId) === 1) {
      value |= 1 << i;
    }
  }
  return value;
}

function collectDisplayObjects(root: Container): Container[] {
  const out: Container[] = [];
  const visit = (node: Container): void => {
    out.push(node);
    for (const child of node.children) {
      visit(child);
    }
  };
  visit(root);
  return out;
}

function collectTexts(root: Container): Text[] {
  const out: Text[] = [];
  for (const obj of collectDisplayObjects(root)) {
    if ('text' in obj && typeof (obj as { text?: unknown }).text === 'string') {
      out.push(obj as Text);
    }
  }
  return out;
}

function makeInteractionCtx(overrides: Partial<InteractionContext> = {}): InteractionContext {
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
    viewport: { width: 1200, height: 800 },
    ...overrides,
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
    private readonly prefix = 'p5t5',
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
    if (targets.length === 0) return;
    const drvKey = `${driver.comp.id}:${driver.pinName}`;
    if (this.connectedDrivers.has(drvKey)) {
      throw new Error(`Duplicate net driver ${drvKey}`);
    }
    this.connectedDrivers.add(drvKey);

    const busY = asGridY(200 + this.netIndex++ * 2);
    const driverResolved = getComponentPinWorldPositions(driver.comp, this.customIcs).find(
      (p) => p.name === driver.pinName,
    );
    if (!driverResolved) {
      throw new Error(`Missing pin ${driver.pinName} on ${driver.comp.typeId}`);
    }
    const driverDropX = asGridX(
      driverResolved.direction === 'output'
        ? driverResolved.x + 1 + driverResolved.index
        : driverResolved.x - 1 - driverResolved.index,
    );

    const addSeg = (x1: number, y1: number, x2: number, y2: number): void => {
      if (x1 === x2 && y1 === y2) return;
      this.wires.push({
        id: asWireId(`${this.prefix}_w${this.wireSeq++}`),
        x1: asGridX(x1),
        y1: asGridY(y1),
        x2: asGridX(x2),
        y2: asGridY(y2),
        bitWidth: 1,
      });
    };

    const dropXs: number[] = [driverDropX];
    addSeg(driverResolved.x, driverResolved.y, driverDropX, driverResolved.y);
    addSeg(driverDropX, driverResolved.y, driverDropX, busY);

    for (const target of targets) {
      const targetResolved = getComponentPinWorldPositions(target.comp, this.customIcs).find(
        (p) => p.name === target.pinName,
      );
      if (!targetResolved) {
        throw new Error(`Missing pin ${target.pinName} on ${target.comp.typeId}`);
      }
      const targetDropX = asGridX(
        targetResolved.direction === 'input'
          ? targetResolved.x - 1 - targetResolved.index
          : targetResolved.x + 1 + targetResolved.index,
      );
      dropXs.push(targetDropX);
      addSeg(targetResolved.x, targetResolved.y, targetDropX, targetResolved.y);
      addSeg(targetDropX, targetResolved.y, targetDropX, busY);
    }

    const minX = Math.min(...dropXs);
    const maxX = Math.max(...dropXs);
    if (minX !== maxX) {
      addSeg(minX, busY, maxX, busY);
    }
  }

  buildSchematic(): SchematicDocument {
    return {
      components: this.components,
      wires: this.wires,
    };
  }
}

function pins(start: number, count: number) {
  return Array.from({ length: count }, (_, i) => ({
    bitWidth: 1 as const,
    nodes: [asNodeId(start + i)],
  }));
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

afterEach(() => {
  while (activeHarnesses.length > 0) {
    activeHarnesses.pop()?.dispose();
  }
  while (activeScenes.length > 0) {
    activeScenes.pop()?.destroy();
  }
  while (activeAssets.length > 0) {
    const a = activeAssets.pop();
    if (a) destroyRendererAssets(a);
  }
  vi.unstubAllGlobals();
});

describe('Phase 5 Tier 5: Adversarial Hardening & Regression Guards (T5-P5-01 .. T5-P5-11)', () => {
  it('T5-P5-01: stepByteInput & toggleSwitch resolve authoritative values and persist pokes across pre-sync loadNetlist', async () => {
    const h = await makeHarness({ autoStartPolling: false });

    // Case 1: Newly placed io_input_8 (value: 42) stepped immediately before waitForWorkerSync()
    const inp1 = h.workspace.placeComponent(
      'io_input_8',
      { x: 0, y: 0 },
      { params: { value: 42 } },
    );
    expect(inp1).not.toBeNull();
    if (!inp1) return;

    h.workspace.stepByteInput(inp1.id, 1);
    expect(h.workspace.getPendingByteInput(inp1.id)).toBe(43);
    expect(readPinByte(h.workspace, inp1.id, OUT_PINS)).toBe(43);

    await h.workspace.waitForWorkerSync();
    expect(h.workspace.getPendingByteInput(inp1.id)).toBeUndefined();
    expect(readPinByte(h.workspace, inp1.id, OUT_PINS)).toBe(43);
    expect(readSabByte(h, inp1.id, OUT_PINS)).toBe(43);

    // Case 2: Existing io_input_8 (value: 10 -> poked 99 -> synced) updated to value: 42,
    // then immediately stepped before waitForWorkerSync()
    const inp2 = h.workspace.placeComponent(
      'io_input_8',
      { x: 8, y: 0 },
      { params: { value: 10 } },
    );
    expect(inp2).not.toBeNull();
    if (!inp2) return;
    await h.workspace.waitForWorkerSync();

    h.workspace.pokeByteInput(inp2.id, 99);
    await h.workspace.waitForWorkerSync();
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinByte(h.workspace, inp2.id, OUT_PINS)).toBe(99);

    h.workspace.updateComponentProps(inp2.id, { params: { value: 42 } });
    h.workspace.stepByteInput(inp2.id, 1);
    expect(h.workspace.getPendingByteInput(inp2.id)).toBe(43);
    expect(readPinByte(h.workspace, inp2.id, OUT_PINS)).toBe(43);

    await h.workspace.waitForWorkerSync();
    expect(h.workspace.getPendingByteInput(inp2.id)).toBeUndefined();
    expect(readPinByte(h.workspace, inp2.id, OUT_PINS)).toBe(43);
    expect(readSabByte(h, inp2.id, OUT_PINS)).toBe(43);

    // Case 3: Newly placed io_switch (defaultState: 1) toggled immediately before waitForWorkerSync()
    const sw = h.workspace.placeComponent(
      'io_switch',
      { x: 16, y: 0 },
      { params: { defaultState: 1 } },
    );
    expect(sw).not.toBeNull();
    if (!sw) return;

    h.workspace.toggleSwitch(sw.id);
    expect(h.workspace.getPendingSwitchLevel(sw.id)).toBe(0);
    expect(h.workspace.getComponentPinStates(sw.id).out).toBe(0);

    await h.workspace.waitForWorkerSync();
    expect(h.workspace.getPendingSwitchLevel(sw.id)).toBeUndefined();
    expect(h.workspace.getComponentPinStates(sw.id).out).toBe(0);
    const swNodes = h.workspace.getComponentPinNodes(sw.id);
    expect(swNodes?.out).toBeDefined();
    if (swNodes?.out !== undefined) {
      expect(readSabNodeLogicLevel(h, swNodes.out)).toBe(0);
    }
  });

  it('T5-P5-02: pendingByteTargets clears cleanly on undo(), redo(), and deleteComponents()', async () => {
    const h = await makeHarness({ autoStartPolling: false });
    const inp = h.workspace.placeComponent('io_input_8', { x: 0, y: 0 }, { params: { value: 10 } });
    expect(inp).not.toBeNull();
    if (!inp) return;
    await h.workspace.waitForWorkerSync();

    h.workspace.updateComponentProps(inp.id, { params: { value: 42 } });
    await h.workspace.waitForWorkerSync();

    h.workspace.pokeByteInput(inp.id, 99);
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinByte(h.workspace, inp.id, OUT_PINS)).toBe(99);

    // Immediate undo() reverts params.value to 10; pending target must clear and pre/post-sync pin states must be 10
    expect(h.workspace.undo()).toBe(true);
    expect(h.workspace.getPendingByteInput(inp.id)).toBeUndefined();
    expect(readPinByte(h.workspace, inp.id, OUT_PINS)).toBe(10);

    await h.workspace.waitForWorkerSync();
    expect(h.workspace.getPendingByteInput(inp.id)).toBeUndefined();
    expect(readPinByte(h.workspace, inp.id, OUT_PINS)).toBe(10);

    // Poke again then redo() back to 42; pending target must clear and pin states must be 42
    h.workspace.pokeByteInput(inp.id, 88);
    expect(h.workspace.redo()).toBe(true);
    expect(h.workspace.getPendingByteInput(inp.id)).toBeUndefined();
    expect(readPinByte(h.workspace, inp.id, OUT_PINS)).toBe(42);
    await h.workspace.waitForWorkerSync();
    expect(readPinByte(h.workspace, inp.id, OUT_PINS)).toBe(42);

    // Poke 77 then delete component: pending target must not linger for deleted component ID
    h.workspace.pokeByteInput(inp.id, 77);
    expect(h.workspace.getPendingByteInput(inp.id)).toBe(77);
    h.workspace.deleteComponents([inp.id]);
    expect(h.workspace.getPendingByteInput(inp.id)).toBeUndefined();
    await h.workspace.waitForWorkerSync();
    expect(h.workspace.getPendingByteInput(inp.id)).toBeUndefined();
  });

  it('T5-P5-03: updateComponentProps rejects invalid visual & defaultState params without corrupting persistence', async () => {
    const h = await makeHarness({ autoStartPolling: false });
    const scope = h.workspace.placeComponent('io_scope_8', { x: 0, y: 0 });
    const seg = h.workspace.placeComponent('io_7seg', { x: 8, y: 0 });
    const cled = h.workspace.placeComponent('io_color_led', { x: 14, y: 0 });
    const sw = h.workspace.placeComponent('io_switch', { x: 20, y: 0 });
    expect(scope && seg && cled && sw).toBeTruthy();
    if (!scope || !seg || !cled || !sw) return;

    await h.workspace.waitForWorkerSync();
    expect(await h.workspace.saveActiveProject()).toBe(true);

    // Attempt invalid visual & defaultState mutations
    h.workspace.updateComponentProps(scope.id, {
      params: { radix: 'oct' as 'dec', signed: 'yes' as unknown as boolean },
    });
    h.workspace.updateComponentProps(seg.id, {
      params: { color: 'purple' as LedColor, activeLow: 1 as unknown as boolean },
    });
    h.workspace.updateComponentProps(cled.id, {
      params: { color: 'cyan' as LedColor },
    });
    h.workspace.updateComponentProps(sw.id, {
      params: { defaultState: 2 as LogicLevel },
    });
    h.workspace.updateComponentProps(scope.id, {
      params: null as unknown as ComponentParams,
    });

    expect(h.workspace.isDirty).toBe(false);
    const getComp = (id: PlacedComponent['id']) =>
      h.workspace.activeProject.schematic.components.find((c) => c.id === id);

    expect(getComp(scope.id)?.params).toEqual({ radix: 'dec', signed: false });
    expect(getComp(seg.id)?.params).toEqual({ color: 'red', activeLow: false });
    expect(getComp(cled.id)?.params).toEqual({});
    expect(getComp(sw.id)?.params).toEqual({ defaultState: 0 });

    expect(await h.workspace.saveActiveProject()).toBe(true);
    const exportedPayload = await h.workspace.exportProjectBundle();
    expect(exportedPayload).not.toBeNull();
    if (!exportedPayload) return;

    const jsonText = exportProjectBundle(h.workspace.activeProject, () => undefined);
    const imported = importProjectBundle(jsonText);
    expect(imported.schematic.components).toHaveLength(4);
    const rawBundle = JSON.parse(jsonText) as { readonly project?: unknown };
    const parsed = parseProjectDocument(rawBundle.project);
    expect(parsed.schematic.components).toHaveLength(4);
  });

  it('T5-P5-04: Custom IC wrapping io_input_8(0xFF) + seq_counter_8 + arith_adder_8 + visual sinks preserves state across outer edits', async () => {
    const alloc = new ComponentIdAllocator();
    const b = new CollisionFreeBuilder(alloc, undefined, 't5_ic_inner');

    const pClk = b.place('port_input', 'clk', {}, 0);
    const pRst = b.place('port_input', 'rst', {}, 1);
    const inp8 = b.place('io_input_8', 'CONST_FF', { value: 0xff, radix: 'hex' });
    const cnt8 = b.place('seq_counter_8', 'CNT');
    const add8 = b.place('arith_adder_8', 'ADD');
    const swZero = b.place('io_switch', 'ZERO', { defaultState: 0 });
    const scope8 = b.place('io_scope_8', 'SCOPE', { radix: 'hex', signed: false });
    const seg7 = b.place('io_7seg', 'SEG', { color: 'green', activeLow: false });
    const cled = b.place('io_color_led', 'CLED');
    const pS7 = b.place('port_output', 'S7', {}, 0);

    b.connect(b.pin(pClk, 'out'), [b.pin(cnt8, 'clk')]);
    b.connect(b.pin(pRst, 'out'), [b.pin(cnt8, 'rst')]);
    b.connect(b.pin(swZero, 'out'), [b.pin(add8, 'cin')]);

    for (let i = 0; i < 8; i++) {
      b.connect(b.pin(inp8, OUT_PINS[i] ?? 'out0'), [b.pin(add8, A_PINS[i] ?? 'a0')]);
      b.connect(b.pin(cnt8, Q_PINS[i] ?? 'q0'), [b.pin(add8, B_PINS[i] ?? 'b0')]);
      const targets: PinRef[] = [
        b.pin(scope8, IN_PINS[i] ?? 'in0'),
        b.pin(seg7, SEG_PINS[i] ?? 'a'),
        b.pin(cled, CLED_PINS[i] ?? 'b0'),
      ];
      if (i === 7) {
        targets.push(b.pin(pS7, 'in'));
      }
      b.connect(b.pin(add8, SUM_PINS[i] ?? 'sum0'), targets);
    }

    const innerSchematic = b.buildSchematic();
    const h = await makeHarness({
      autoStartPolling: false,
      initialProject: {
        ...createEmptyProject('t5-p5-04', 'Custom IC M4 Composite'),
        schematic: innerSchematic,
      },
    });
    await h.workspace.waitForWorkerSync();

    h.workspace.openPackageIcModal();
    h.workspace.setPackageIcName('P5 Counter Adder');
    expect(h.workspace.confirmPackageIc()).toBe(true);

    const icTypeId = 'custom_p5_counter_adder' as const;
    expect(h.workspace.customIcRegistry.has(icTypeId)).toBe(true);

    // Clear root canvas and instantiate packaged IC with external switches + LED
    h.workspace.deleteComponents(h.workspace.activeProject.schematic.components.map((c) => c.id));
    await h.workspace.waitForWorkerSync();

    const swClk = h.workspace.placeComponent(
      'io_switch',
      { x: 0, y: 0 },
      { params: { defaultState: 0 } },
    );
    const swRst = h.workspace.placeComponent(
      'io_switch',
      { x: 0, y: 4 },
      { params: { defaultState: 0 } },
    );
    const ic = h.workspace.placeComponent(icTypeId, { x: 8, y: 0 });
    const ledS7 = h.workspace.placeComponent('io_led', { x: 20, y: 0 });
    expect(swClk && swRst && ic && ledS7).toBeTruthy();
    if (!swClk || !swRst || !ic || !ledS7) return;

    const reg = h.workspace.customIcRegistry;
    const pinPos = (comp: PlacedComponent, name: string): GridPoint => {
      const found = getComponentPinWorldPositions(comp, reg).find((p) => p.name === name);
      if (!found) throw new Error(`Missing pin ${name}`);
      return { x: found.x, y: found.y };
    };
    const clkStart = pinPos(swClk, 'out');
    const icClk = pinPos(ic, 'clk');
    h.workspace.commitWireRoute([clkStart, { x: icClk.x, y: clkStart.y }, icClk]);

    const rstStart = pinPos(swRst, 'out');
    const icRst = pinPos(ic, 'rst');
    h.workspace.commitWireRoute([
      rstStart,
      { x: asGridX(rstStart.x + 2), y: rstStart.y },
      { x: asGridX(rstStart.x + 2), y: icRst.y },
      icRst,
    ]);

    const icS7 = pinPos(ic, 'S7');
    const ledIn = pinPos(ledS7, 'in');
    h.workspace.commitWireRoute([icS7, { x: ledIn.x, y: icS7.y }, ledIn]);

    expect(h.workspace.compileDiagnostics).toEqual([]);
    await h.workspace.waitForWorkerSync();

    // Initially counter=0, 0xFF + 0 = 0xFF -> S7 = 1
    await runWorkerTicksAndPoll(h, 2);
    expect(h.workspace.getComponentPinStates(ic.id).S7).toBe(1);
    expect(h.workspace.getLedVisualState(ledS7).level).toBe(1);

    // Rising clk edge -> counter=1, 0xFF + 1 = 0x00 -> S7 = 0
    h.workspace.toggleSwitch(swClk.id);
    await runWorkerTicksAndPoll(h, 3);
    expect(h.workspace.getComponentPinStates(ic.id).S7).toBe(0);
    expect(h.workspace.getLedVisualState(ledS7).level).toBe(0);

    // Outer PreserveState edit (place unrelated io_led) preserves internal counter=1 & S7=0
    const extraLed = h.workspace.placeComponent('io_led', { x: 26, y: 6 });
    expect(extraLed).not.toBeNull();
    expect(h.workspace.compileDiagnostics).toEqual([]);
    await h.workspace.waitForWorkerSync();
    await runWorkerTicksAndPoll(h, 2);
    expect(h.workspace.getComponentPinStates(ic.id).S7).toBe(0);
    expect(h.workspace.getLedVisualState(ledS7).level).toBe(0);
  });

  it('T5-P5-05: SPSC 256-slot ring wrap-around across index 100..355 with interleaved kinds and falsy ByteSet(0) coalescing', () => {
    const { sab } = allocateArena({ arenaGeneration: 1, ringCapacity: 256, maxNodes: 64 });
    const producer = new ArenaProducer(sab);
    const consumer = new ArenaConsumer(sab);

    // Advance ring cursor to 100
    for (let i = 0; i < 100; i++) {
      producer.enqueue(asComponentId(i + 1), INPUT_KIND_BUTTON_SET, i & 1);
    }
    const warmup = consumer.drainUpTo();
    expect(warmup).toHaveLength(100);
    expect(warmup[99]?.ringIdx).toBe(99);

    // Enqueue 256 mixed entries wrapping indices 100..355
    const kinds = [INPUT_KIND_BUTTON_SET, INPUT_KIND_SWITCH_SET, INPUT_KIND_BYTE_SET] as const;
    for (let i = 0; i < 256; i++) {
      const kind = kinds[i % 3] ?? INPUT_KIND_BYTE_SET;
      const val = kind === INPUT_KIND_BYTE_SET ? (i * 7) & 0xff : i & 1;
      producer.enqueue(asComponentId(200 + i), kind, val);
    }
    expect(producer.getPendingPokeCount()).toBe(0);

    // Overflow ByteSet(255) followed by falsy ByteSet(0) on ComponentId(999)
    producer.enqueue(asComponentId(999), INPUT_KIND_BYTE_SET, 255);
    producer.enqueue(asComponentId(999), INPUT_KIND_BYTE_SET, 0);
    expect(producer.getPendingPokeCount()).toBe(1);
    expect(producer.getCoalescedOverflowCount()).toBe(2);

    const wrapped = consumer.drainUpTo();
    expect(wrapped).toHaveLength(256);
    for (let i = 0; i < 256; i++) {
      const kind = kinds[i % 3] ?? INPUT_KIND_BYTE_SET;
      const val = kind === INPUT_KIND_BYTE_SET ? (i * 7) & 0xff : i & 1;
      expect(wrapped[i]).toMatchObject({
        componentId: 200 + i,
        kind,
        value: val,
        ringIdx: 100 + i,
      });
    }

    expect(producer.flushPendingPokes()).toBe(1);
    const tail = consumer.drainUpTo();
    expect(tail).toHaveLength(1);
    expect(tail[0]).toMatchObject({
      componentId: 999,
      kind: INPUT_KIND_BYTE_SET,
      value: 0,
      ringIdx: 356,
    });
  });

  it('T5-P5-06: WasmSimBackend vs MockSimBackend cross-type PreserveState ID swaps and invalid applyInputPoke parity', async () => {
    const wasmBackend = await createDefaultSimBackend();
    expect(wasmBackend.backendKind).toBe('wasm-rust');
    const mockBackend = new MockSimBackend();

    try {
      const net1 = makeRawNetlist(
        [
          {
            id: asComponentId(1),
            typeId: 'seq_latch_8',
            inputs: [...pins(0, 8), ...pins(8, 1)],
            outputs: pins(9, 8),
            params: {},
          },
          {
            id: asComponentId(2),
            typeId: 'seq_counter_8',
            inputs: [...pins(17, 1), ...pins(18, 1)],
            outputs: pins(19, 8),
            params: {},
          },
          {
            id: asComponentId(3),
            typeId: 'ff_sr',
            inputs: [...pins(8, 1), ...pins(17, 1), ...pins(18, 1)],
            outputs: pins(27, 2),
            params: {},
          },
          {
            id: asComponentId(10),
            typeId: 'io_input_8',
            inputs: [],
            outputs: pins(0, 8),
            params: { value: 0xaa },
          },
          {
            id: asComponentId(11),
            typeId: 'io_switch',
            inputs: [],
            outputs: pins(8, 1),
            params: { defaultState: 1 },
          },
          {
            id: asComponentId(12),
            typeId: 'io_input_8',
            inputs: [],
            outputs: pins(29, 8),
            params: { value: 0x55 },
          },
          {
            id: asComponentId(13),
            typeId: 'io_switch',
            inputs: [],
            outputs: pins(17, 1),
            params: { defaultState: 0 },
          },
          {
            id: asComponentId(14),
            typeId: 'io_switch',
            inputs: [],
            outputs: pins(18, 1),
            params: { defaultState: 0 },
          },
        ],
        37,
        1,
      );
      const net1Json = JSON.stringify(net1);
      expect(wasmBackend.loadNetlist(net1Json, 'coldReset', [], 64).ok).toBe(true);
      expect(mockBackend.loadNetlist(net1Json, 'coldReset', [], 64).ok).toBe(true);

      // Trigger clk rising edge so latch=0xAA, counter=1, ff_sr q=1
      expect(wasmBackend.applyInputPoke(asComponentId(13), INPUT_KIND_SWITCH_SET, 1)).toBe(true);
      expect(mockBackend.applyInputPoke(asComponentId(13), INPUT_KIND_SWITCH_SET, 1)).toBe(true);
      wasmBackend.stepSingleTick();
      mockBackend.stepSingleTick();

      const wPre = new Uint8Array(37);
      const mPre = new Uint8Array(37);
      wasmBackend.copyNodeStatesTo(wPre);
      mockBackend.copyNodeStatesTo(mPre);
      expect(wPre).toEqual(mPre);
      expect(wPre[27]).toBe(1); // ff_sr q=1
      expect(wPre[19]).toBe(1); // counter=1

      // Invalid applyInputPoke probes must return false identically
      const invalidPokes: readonly [number, number, number][] = [
        [0, INPUT_KIND_BYTE_SET, 1],
        [12, 0, 1],
        [12, 4, 1],
        [12, 255, 1],
        [11, INPUT_KIND_SWITCH_SET, 2],
        [2, INPUT_KIND_BYTE_SET, 1],
      ];
      for (const [id, kind, val] of invalidPokes) {
        const compId = id as PlacedComponent['id'];
        expect(wasmBackend.applyInputPoke(compId, kind as InputKind, val)).toBe(false);
        expect(mockBackend.applyInputPoke(compId, kind as InputKind, val)).toBe(false);
      }

      // Hot-reload (preserveState) swapping component types across IDs 1, 2, 3, 12
      const net2 = makeRawNetlist(
        [
          {
            id: asComponentId(1),
            typeId: 'seq_counter_8',
            inputs: [...pins(17, 1), ...pins(18, 1)],
            outputs: pins(9, 8),
            params: {},
          },
          {
            id: asComponentId(2),
            typeId: 'seq_latch_8',
            inputs: [...pins(0, 8), ...pins(8, 1)],
            outputs: pins(19, 8),
            params: {},
          },
          {
            id: asComponentId(3),
            typeId: 'ff_jk',
            inputs: [...pins(8, 1), ...pins(17, 1), ...pins(18, 1)],
            outputs: pins(27, 2),
            params: {},
          },
          {
            id: asComponentId(10),
            typeId: 'io_input_8',
            inputs: [],
            outputs: pins(0, 8),
            params: { value: 0xaa },
          },
          {
            id: asComponentId(11),
            typeId: 'io_switch',
            inputs: [],
            outputs: pins(8, 1),
            params: { defaultState: 1 },
          },
          {
            id: asComponentId(12),
            typeId: 'io_switch',
            inputs: [],
            outputs: pins(29, 1),
            params: { defaultState: 0 },
          },
          {
            id: asComponentId(13),
            typeId: 'io_switch',
            inputs: [],
            outputs: pins(17, 1),
            params: { defaultState: 0 },
          },
          {
            id: asComponentId(14),
            typeId: 'io_switch',
            inputs: [],
            outputs: pins(18, 1),
            params: { defaultState: 0 },
          },
        ],
        30,
        2,
      );
      const net2Json = JSON.stringify(net2);
      expect(wasmBackend.loadNetlist(net2Json, 'preserveState', [], 64).ok).toBe(true);
      expect(mockBackend.loadNetlist(net2Json, 'preserveState', [], 64).ok).toBe(true);

      const wPost = new Uint8Array(30);
      const mPost = new Uint8Array(30);
      wasmBackend.copyNodeStatesTo(wPost);
      mockBackend.copyNodeStatesTo(mPost);
      expect(wPost).toEqual(mPost);
      // Mismatched IDs 1 (9..16), 2 (19..26), 3 (27..28), and 12 (29) all zero-reset while preserved clk switch 13 (17) stays 1
      expect(Array.from(wPost.slice(9, 17))).toEqual(new Array(8).fill(0));
      expect(wPost[17]).toBe(1);
      expect(wPost[18]).toBe(0);
      expect(Array.from(wPost.slice(19, 30))).toEqual(new Array(11).fill(0));
    } finally {
      wasmBackend.dispose?.();
    }
  });

  it('T5-P5-07: codec.ts rejects missing params, strips unknown param keys, and normalizes -0 across COMP-018..021', async () => {
    for (const typeId of ['io_input_8', 'io_7seg', 'io_color_led', 'io_scope_8'] as const) {
      expect(() =>
        parseSchematicDocument({
          components: [{ id: 1, typeId, x: 0, y: 0, rotation: 0, label: 'X' }],
          wires: [],
        }),
      ).toThrow(StorageError);
    }

    const parsed = parseSchematicDocument({
      components: [
        {
          id: 1,
          typeId: 'io_input_8',
          x: 0,
          y: 0,
          rotation: 0,
          label: 'IN8',
          params: { unknownKey: 123, value: -0, radix: 'hex' },
        },
        {
          id: 2,
          typeId: 'io_scope_8',
          x: 10,
          y: 0,
          rotation: 0,
          label: 'SC',
          params: { extraProp: 'dropme', radix: 'bin', signed: true },
        },
      ],
      wires: [],
    });
    expect(parsed.components[0]?.params).toEqual({ value: 0, radix: 'hex' });
    expect('unknownKey' in (parsed.components[0]?.params ?? {})).toBe(false);
    expect(Object.is(parsed.components[0]?.params.value, -0)).toBe(false);
    expect(parsed.components[1]?.params).toEqual({ radix: 'bin', signed: true });
    expect('extraProp' in (parsed.components[1]?.params ?? {})).toBe(false);

    // Compile + load raw JSON with {"params":{"value":-0}} into WasmSimBackend & MockSimBackend
    const compiled = compileSchematic(
      {
        components: [
          {
            id: asComponentId(1),
            typeId: 'io_input_8',
            x: asGridX(0),
            y: asGridY(0),
            rotation: 0,
            label: '',
            params: { value: -0 },
          },
        ],
        wires: [],
      },
      { netlistGeneration: 1 },
    );
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    const rawNegZeroJson =
      '{"schemaVersion":1,"netlistGeneration":1,"nodeCount":8,"components":[{"id":1,"typeId":"io_input_8","inputs":[],"outputs":[{"bitWidth":1,"nodes":[0]},{"bitWidth":1,"nodes":[1]},{"bitWidth":1,"nodes":[2]},{"bitWidth":1,"nodes":[3]},{"bitWidth":1,"nodes":[4]},{"bitWidth":1,"nodes":[5]},{"bitWidth":1,"nodes":[6]},{"bitWidth":1,"nodes":[7]}],"params":{"value":-0}}]}';
    const wasmBackend = await createDefaultSimBackend();
    const mockBackend = new MockSimBackend();
    try {
      expect(wasmBackend.loadNetlist(rawNegZeroJson, 'coldReset', [], 16).ok).toBe(true);
      expect(mockBackend.loadNetlist(rawNegZeroJson, 'coldReset', [], 16).ok).toBe(true);
      const wNodes = new Uint8Array(8);
      const mNodes = new Uint8Array(8);
      wasmBackend.copyNodeStatesTo(wNodes);
      mockBackend.copyNodeStatesTo(mNodes);
      expect(Array.from(wNodes)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
      expect(Array.from(mNodes)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    } finally {
      wasmBackend.dispose?.();
    }
  });

  it('T5-P5-08: SchematicScene io_scope_8 rotated bit-pips, pre-sync io_input_8 invariance, and interaction.ts pressedActuator cleanup', () => {
    // 1. io_scope_8 rotated bit-pips at 0/90/180/270 with 0x81 (in7=1, in0=1)
    for (const rotation of [0, 90, 180, 270] as const satisfies readonly RotationDeg[]) {
      const { scene, assets } = makeScene();
      const scope: PlacedComponent = {
        id: asComponentId(1),
        typeId: 'io_scope_8',
        x: asGridX(2),
        y: asGridY(2),
        rotation,
        label: 'S',
        params: { radix: 'hex', signed: false },
      };
      const pinNodes: Record<string, ReturnType<typeof asNodeId>> = {};
      const nodeStates = new Uint8Array(8);
      for (let bit = 0; bit < 8; bit++) {
        pinNodes[`in${bit}`] = asNodeId(bit);
        nodeStates[bit] = (0x81 >> bit) & 1;
      }
      scene.syncState({
        components: [scope],
        wires: [],
        customIcs: createCustomIcRegistry(),
        selectedComponentIds: [],
        selectedWireIds: [],
        compileDiagnostics: [],
        componentNodes: new Map([[scope.id, pinNodes]]),
        wireNodes: new Map(),
        junctionPoints: [],
        gridVisible: true,
      });
      scene.updateLiveSignals(nodeStates, 8, new Set(), () => undefined);

      const pipGraphics = collectDisplayObjects(scene.componentLayer).filter(
        (obj): obj is Graphics => obj instanceof Graphics && obj.context === assets.scopeBitPip,
      );
      expect(pipGraphics).toHaveLength(8);
      // In SchematicScene, pipGraphics are added in bit = 0..7 order
      expect(pipGraphics[0]?.tint).toBe(RENDERER_COLORS.signalHigh);
      expect(pipGraphics[7]?.tint).toBe(RENDERER_COLORS.signalHigh);
      for (let bit = 1; bit <= 6; bit++) {
        expect(pipGraphics[bit]?.tint).toBe(RENDERER_COLORS.scopePipOff);
      }
    }

    // 2. Pre-sync io_input_8 (value: 172, radix: 'hex') keeps '0xAC' when activeNodeCount === 0,
    // and updates to '0x00' when activeNodeCount === 8
    const { scene: inpScene } = makeScene();
    const inp8: PlacedComponent = {
      id: asComponentId(2),
      typeId: 'io_input_8',
      x: asGridX(0),
      y: asGridY(0),
      rotation: 0,
      label: 'IN',
      params: { value: 172, radix: 'hex' },
    };
    const inpNodes: Record<string, ReturnType<typeof asNodeId>> = {};
    for (let bit = 0; bit < 8; bit++) {
      inpNodes[`out${bit}`] = asNodeId(bit);
    }
    inpScene.syncState({
      components: [inp8],
      wires: [],
      customIcs: createCustomIcRegistry(),
      selectedComponentIds: [],
      selectedWireIds: [],
      compileDiagnostics: [],
      componentNodes: new Map([[inp8.id, inpNodes]]),
      wireNodes: new Map(),
      junctionPoints: [],
      gridVisible: true,
    });
    inpScene.updateLiveSignals(new Uint8Array(8), 0, new Set(), () => undefined);
    expect(collectTexts(inpScene.labelLayer).map((t) => t.text)).toContain('0xAC');

    inpScene.updateLiveSignals(new Uint8Array(8), 8, new Set(), () => undefined);
    expect(collectTexts(inpScene.labelLayer).map((t) => t.text)).toContain('0x00');

    // 3. interaction.ts clears pressedActuator when toolMode changes or armedComponentTypeId becomes non-null
    const schematic: SchematicDocument = { components: [inp8], wires: [] };
    const zones = getInnerActuatorZones(inp8);
    const incZone = zones.find((z) => z.id === 'input8-inc');
    expect(incZone).toBeDefined();
    if (!incZone) return;
    const clickX = (incZone.zone.bounds.minX + incZone.zone.bounds.maxX) / 2;
    const clickY = (incZone.zone.bounds.minY + incZone.zone.bounds.maxY) / 2;

    const ctrl = createCanvasInteractionController(makeInteractionCtx({ schematic }));
    ctrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: clickX,
      screenY: clickY,
    });
    expect(ctrl.getSnapshot().pressedActuator).toEqual({
      componentId: inp8.id,
      actuatorId: 'input8-inc',
    });

    ctrl.updateContext(makeInteractionCtx({ schematic, toolMode: 'wire' }));
    expect(ctrl.getSnapshot().pressedActuator).toBeNull();

    // Return to select, press again, then arm a component -> pressedActuator clears
    ctrl.handlePointerUp({ pointerId: 1, button: 0, screenX: clickX, screenY: clickY });
    ctrl.updateContext(makeInteractionCtx({ schematic, toolMode: 'select' }));
    ctrl.handlePointerDown({
      pointerId: 2,
      button: 0,
      screenX: clickX,
      screenY: clickY,
    });
    expect(ctrl.getSnapshot().pressedActuator).toEqual({
      componentId: inp8.id,
      actuatorId: 'input8-inc',
    });

    ctrl.updateContext(
      makeInteractionCtx({ schematic, toolMode: 'select', armedComponentTypeId: 'gate_and' }),
    );
    expect(ctrl.getSnapshot().pressedActuator).toBeNull();
  });

  it('T5-P5-09: pre-sync pressButton and releaseButton persist across loadNetlist in worker-sab (paused/running) and degraded-mock', async () => {
    // 1. worker-sab (paused): pressButton persists pre-sync and post-sync
    const hSabPaused = await makeHarness({ autoStartPolling: false });
    expect(hSabPaused.workspace.clientMode).toBe('worker-sab');
    const btn1 = hSabPaused.workspace.placeComponent('io_button', { x: 0, y: 0 });
    expect(btn1).not.toBeNull();
    if (!btn1) return;

    hSabPaused.workspace.pressButton(btn1.id);
    expect(hSabPaused.workspace.isButtonHeld(btn1.id)).toBe(true);
    expect(hSabPaused.workspace.getComponentPinStates(btn1.id).out).toBe(1);

    await hSabPaused.workspace.waitForWorkerSync();
    expect(hSabPaused.workspace.isButtonHeld(btn1.id)).toBe(true);
    expect(hSabPaused.workspace.getComponentPinStates(btn1.id).out).toBe(1);
    const btn1Node = hSabPaused.workspace.getComponentPinNodes(btn1.id)?.out;
    expect(btn1Node).toBeDefined();
    if (btn1Node !== undefined) {
      expect(readSabNodeLogicLevel(hSabPaused, btn1Node)).toBe(1);
    }

    // 2. worker-sab (paused): pressButton -> releaseButton pre-sync settles at 0
    const btn2 = hSabPaused.workspace.placeComponent('io_button', { x: 6, y: 0 });
    expect(btn2).not.toBeNull();
    if (!btn2) return;

    hSabPaused.workspace.pressButton(btn2.id);
    expect(hSabPaused.workspace.isButtonHeld(btn2.id)).toBe(true);
    expect(hSabPaused.workspace.getComponentPinStates(btn2.id).out).toBe(1);
    hSabPaused.workspace.releaseButton(btn2.id);
    expect(hSabPaused.workspace.isButtonHeld(btn2.id)).toBe(false);
    expect(hSabPaused.workspace.getComponentPinStates(btn2.id).out).toBe(0);

    await hSabPaused.workspace.waitForWorkerSync();
    expect(hSabPaused.workspace.isButtonHeld(btn2.id)).toBe(false);
    expect(hSabPaused.workspace.getComponentPinStates(btn2.id).out).toBe(0);
    const btn2Node = hSabPaused.workspace.getComponentPinNodes(btn2.id)?.out;
    expect(btn2Node).toBeDefined();
    if (btn2Node !== undefined) {
      expect(readSabNodeLogicLevel(hSabPaused, btn2Node)).toBe(0);
    }

    // 3. worker-sab (running): pressButton persists pre-sync and post-sync
    const hSabRun = await makeHarness({ autoStartPolling: false });
    await hSabRun.workspace.setRunState(true);
    await hSabRun.workspace.waitForWorkerSync();
    expect(hSabRun.workspace.isRunning).toBe(true);

    const btnRun = hSabRun.workspace.placeComponent('io_button', { x: 0, y: 0 });
    expect(btnRun).not.toBeNull();
    if (!btnRun) return;

    hSabRun.workspace.pressButton(btnRun.id);
    expect(hSabRun.workspace.isButtonHeld(btnRun.id)).toBe(true);
    expect(hSabRun.workspace.getComponentPinStates(btnRun.id).out).toBe(1);

    await hSabRun.workspace.waitForWorkerSync();
    expect(hSabRun.workspace.isRunning).toBe(true);
    expect(hSabRun.workspace.isButtonHeld(btnRun.id)).toBe(true);
    expect(hSabRun.workspace.getComponentPinStates(btnRun.id).out).toBe(1);
    const btnRunNode = hSabRun.workspace.getComponentPinNodes(btnRun.id)?.out;
    expect(btnRunNode).toBeDefined();
    if (btnRunNode !== undefined) {
      expect(readSabNodeLogicLevel(hSabRun, btnRunNode)).toBe(1);
    }

    // 4. degraded-mock: pressButton and pressButton -> releaseButton pre-sync & post-sync
    const hMock = await makeHarness({ crossOriginIsolated: false, autoStartPolling: false });
    expect(hMock.workspace.clientMode).toBe('degraded-mock');
    const btnMock1 = hMock.workspace.placeComponent('io_button', { x: 0, y: 0 });
    expect(btnMock1).not.toBeNull();
    if (!btnMock1) return;

    hMock.workspace.pressButton(btnMock1.id);
    expect(hMock.workspace.isButtonHeld(btnMock1.id)).toBe(true);
    expect(hMock.workspace.getComponentPinStates(btnMock1.id).out).toBe(1);

    await hMock.workspace.waitForWorkerSync();
    expect(hMock.workspace.isButtonHeld(btnMock1.id)).toBe(true);
    expect(hMock.workspace.getComponentPinStates(btnMock1.id).out).toBe(1);

    const btnMock2 = hMock.workspace.placeComponent('io_button', { x: 6, y: 0 });
    expect(btnMock2).not.toBeNull();
    if (!btnMock2) return;

    hMock.workspace.pressButton(btnMock2.id);
    hMock.workspace.releaseButton(btnMock2.id);
    expect(hMock.workspace.isButtonHeld(btnMock2.id)).toBe(false);
    expect(hMock.workspace.getComponentPinStates(btnMock2.id).out).toBe(0);

    await hMock.workspace.waitForWorkerSync();
    expect(hMock.workspace.isButtonHeld(btnMock2.id)).toBe(false);
    expect(hMock.workspace.getComponentPinStates(btnMock2.id).out).toBe(0);
  });

  it('T5-P5-10: degraded-mock maintains pre-sync parity with worker-sab for stepByteInput, toggleSwitch, and SchematicScene readout', async () => {
    const h = await makeHarness({ crossOriginIsolated: false, autoStartPolling: false });
    expect(h.workspace.clientMode).toBe('degraded-mock');

    const inp1 = h.workspace.placeComponent(
      'io_input_8',
      { x: 0, y: 0 },
      { params: { value: 42, radix: 'dec' } },
    );
    const sw = h.workspace.placeComponent(
      'io_switch',
      { x: 12, y: 0 },
      { params: { defaultState: 1 } },
    );
    expect(inp1 && sw).toBeTruthy();
    if (!inp1 || !sw) return;

    h.workspace.stepByteInput(inp1.id, 1);
    h.workspace.toggleSwitch(sw.id);

    expect(h.workspace.getPendingByteInput(inp1.id)).toBe(43);
    expect(readPinByte(h.workspace, inp1.id, OUT_PINS)).toBe(43);
    expect(h.workspace.getPendingSwitchLevel(sw.id)).toBe(0);
    expect(h.workspace.getComponentPinStates(sw.id).out).toBe(0);

    const { scene } = makeScene();
    scene.syncState({
      components: h.workspace.activeProject.schematic.components,
      wires: h.workspace.activeProject.schematic.wires,
      customIcs: h.workspace.customIcRegistry,
      selectedComponentIds: [],
      selectedWireIds: [],
      compileDiagnostics: h.workspace.compileDiagnostics,
      componentNodes: h.workspace.lastValidComponentNodes,
      wireNodes: h.workspace.lastValidWireNodes,
      junctionPoints: h.workspace.lastValidJunctionPoints,
      gridVisible: true,
    });
    scene.updateLiveSignals(
      h.workspace.nodeStates,
      h.workspace.telemetry.activeNodeCount,
      h.workspace.heldButtons,
      h.workspace.getPendingSwitchLevel,
      h.workspace.getPendingByteInput,
    );
    expect(collectTexts(scene.labelLayer).map((t) => t.text)).toContain('43');

    await h.workspace.waitForWorkerSync();
    expect(h.workspace.getPendingByteInput(inp1.id)).toBeUndefined();
    expect(h.workspace.getPendingSwitchLevel(sw.id)).toBeUndefined();
    expect(readPinByte(h.workspace, inp1.id, OUT_PINS)).toBe(43);
    expect(h.workspace.getComponentPinStates(sw.id).out).toBe(0);

    scene.syncState({
      components: h.workspace.activeProject.schematic.components,
      wires: h.workspace.activeProject.schematic.wires,
      customIcs: h.workspace.customIcRegistry,
      selectedComponentIds: [],
      selectedWireIds: [],
      compileDiagnostics: h.workspace.compileDiagnostics,
      componentNodes: h.workspace.lastValidComponentNodes,
      wireNodes: h.workspace.lastValidWireNodes,
      junctionPoints: h.workspace.lastValidJunctionPoints,
      gridVisible: true,
    });
    scene.updateLiveSignals(
      h.workspace.nodeStates,
      h.workspace.telemetry.activeNodeCount,
      h.workspace.heldButtons,
      h.workspace.getPendingSwitchLevel,
      h.workspace.getPendingByteInput,
    );
    expect(collectTexts(scene.labelLayer).map((t) => t.text)).toContain('43');
  });

  it('T5-P5-11: rapid multi-edit 10 -> 42 -> 10 and deleteComponents -> undo invalidate stale syncedComponentEntries at tick > 0', async () => {
    const h = await makeHarness({ autoStartPolling: false });
    const inp = h.workspace.placeComponent('io_input_8', { x: 0, y: 0 }, { params: { value: 10 } });
    expect(inp).not.toBeNull();
    if (!inp) return;
    await h.workspace.waitForWorkerSync();

    // Case A: poke 77, advance tick > 0, then rapidly edit 10 -> 42 -> 10 before waitForWorkerSync()
    h.workspace.pokeByteInput(inp.id, 77);
    await h.workspace.waitForWorkerSync();
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinByte(h.workspace, inp.id, OUT_PINS)).toBe(77);

    h.workspace.updateComponentProps(inp.id, { params: { value: 42 } });
    h.workspace.updateComponentProps(inp.id, { params: { value: 10 } });

    expect(readPinByte(h.workspace, inp.id, OUT_PINS)).toBe(10);
    h.workspace.stepByteInput(inp.id, 1);
    expect(h.workspace.getPendingByteInput(inp.id)).toBe(11);
    expect(readPinByte(h.workspace, inp.id, OUT_PINS)).toBe(11);

    await h.workspace.waitForWorkerSync();
    expect(h.workspace.getPendingByteInput(inp.id)).toBeUndefined();
    expect(readPinByte(h.workspace, inp.id, OUT_PINS)).toBe(11);
    expect(readSabByte(h, inp.id, OUT_PINS)).toBe(11);

    // Case B: poke 99, advance tick > 0, then deleteComponents -> undo before waitForWorkerSync()
    h.workspace.pokeByteInput(inp.id, 99);
    await h.workspace.waitForWorkerSync();
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinByte(h.workspace, inp.id, OUT_PINS)).toBe(99);

    h.workspace.deleteComponents([inp.id]);
    expect(h.workspace.undo()).toBe(true);

    expect(readPinByte(h.workspace, inp.id, OUT_PINS)).toBe(10);
    h.workspace.stepByteInput(inp.id, 1);
    expect(h.workspace.getPendingByteInput(inp.id)).toBe(11);
    expect(readPinByte(h.workspace, inp.id, OUT_PINS)).toBe(11);

    await h.workspace.waitForWorkerSync();
    expect(h.workspace.getPendingByteInput(inp.id)).toBeUndefined();
    expect(readPinByte(h.workspace, inp.id, OUT_PINS)).toBe(11);
    expect(readSabByte(h, inp.id, OUT_PINS)).toBe(11);
  });
});
