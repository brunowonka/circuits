import { Container } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ANNOTATION_CATALOG,
  BUILTIN_CATALOG,
  type ComponentId,
  ComponentIdAllocator,
  type FlattenedNetlist,
  type GridX,
  type GridY,
  type LogicLevel,
  PALETTE_CATEGORY_ORDER,
  PINNABLE_IO_TYPE_IDS,
  PORT_MARKER_CATALOG,
  type PlacedComponent,
  RotateComponentsCommand,
  type RotationDeg,
  TUNNEL_CATALOG,
  asComponentId,
  asGridX,
  asGridY,
  compileSchematic,
  createEmptyProject,
  encodeBase64,
  getAllCatalogDescriptors,
  getComponentDescriptor,
  getComponentPinWorldPositions,
  isAnnotationTypeId,
  isPinnableIoType,
  isTunnelTypeId,
  searchCatalog,
  validateCustomIcForPackaging,
} from '../core';
import {
  type PixiSchematicRenderer,
  type SchematicRendererState,
  type SchematicScene,
  UNIT_PX,
  computePinnedHudLayout,
  createCanvasInteractionController,
  type createRendererAssets,
  destroyRendererAssets,
  hitTestCanvasPoint,
  hitTestPinnedHudPoint,
} from '../renderer';
import { exportProjectBundle, importProjectBundle } from '../storage';
import {
  MockSimBackend,
  type SimBackend,
  WasmSimBackend,
  createDefaultSimBackend,
} from '../worker';
import {
  type E2EWorkspaceHarness,
  assertAllWiresOrthogonal,
  assertComponentPinSignals,
  createE2EWorkspaceHarness,
  runWorkerTicksAndPoll,
} from './harness';
import {
  type DisplayNodeLike,
  buildRendererStateFromWorkspace,
  collectDisplayTexts,
  createSampleRenderer,
  readLedLevel,
  readScopeByte,
  walkDisplayTree,
} from './sampleFixtures';

const activeHarnesses: E2EWorkspaceHarness[] = [];
const activeRenderers: PixiSchematicRenderer[] = [];
const activeScenes: SchematicScene[] = [];
const activeAssets: ReturnType<typeof createRendererAssets>[] = [];
const activeBackends: SimBackend[] = [];

afterEach(() => {
  while (activeRenderers.length > 0) {
    activeRenderers.pop()?.destroy();
  }
  while (activeHarnesses.length > 0) {
    activeHarnesses.pop()?.dispose();
  }
  while (activeScenes.length > 0) {
    activeScenes.pop()?.destroy();
  }
  while (activeAssets.length > 0) {
    const a = activeAssets.pop();
    if (a !== undefined) {
      destroyRendererAssets(a);
    }
  }
  while (activeBackends.length > 0) {
    activeBackends.pop()?.dispose?.();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function makeHarness(
  options: Parameters<typeof createE2EWorkspaceHarness>[0] = {},
): Promise<E2EWorkspaceHarness> {
  const h = await createE2EWorkspaceHarness({
    manualStepping: true,
    autoStartPolling: false,
    ringCapacity: 512,
    initialMaxNodes: 256,
    ...options,
  });
  activeHarnesses.push(h);
  return h;
}

function pt(x: number, y: number): { readonly x: GridX; readonly y: GridY } {
  return { x: asGridX(x), y: asGridY(y) };
}

function getLiveComp(h: E2EWorkspaceHarness, id: ComponentId): PlacedComponent {
  const found = h.workspace.activeProject.schematic.components.find((c) => c.id === id);
  if (found === undefined) {
    throw new Error(`Missing component #${id} in schematic.`);
  }
  return found;
}

function wirePinToPin(
  h: E2EWorkspaceHarness,
  fromComp: PlacedComponent,
  fromPinName: string,
  toComp: PlacedComponent,
  toPinName: string,
  midOffsetX?: number,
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
    return;
  }
  const midX = asGridX(
    midOffsetX !== undefined ? fromPin.x + midOffsetX : Math.trunc((fromPin.x + toPin.x) / 2),
  );
  if (midX === fromPin.x || midX === toPin.x) {
    h.workspace.commitWireRoute([
      { x: fromPin.x, y: fromPin.y },
      { x: toPin.x, y: fromPin.y },
      { x: toPin.x, y: toPin.y },
    ]);
    return;
  }
  h.workspace.commitWireRoute([
    { x: fromPin.x, y: fromPin.y },
    { x: midX, y: fromPin.y },
    { x: midX, y: toPin.y },
    { x: toPin.x, y: toPin.y },
  ]);
}

function wireBitBus(
  h: E2EWorkspaceHarness,
  fromComp: PlacedComponent,
  fromPrefix: string,
  toComp: PlacedComponent,
  toPrefix: string,
  width: number,
  fromStart = 0,
  toStart = 0,
  laneBaseOffsetX = 1,
): void {
  const fromPins = getComponentPinWorldPositions(fromComp, h.workspace.customIcRegistry);
  const toPins = getComponentPinWorldPositions(toComp, h.workspace.customIcRegistry);
  const fromPin0 = fromPins.find((p) => p.name === `${fromPrefix}${fromStart}`);
  const toPin0 = toPins.find((p) => p.name === `${toPrefix}${toStart}`);
  if (fromPin0 === undefined || toPin0 === undefined) {
    throw new Error(`Missing bus start pin ${fromPrefix}${fromStart} or ${toPrefix}${toStart}.`);
  }
  const descending = toPin0.y > fromPin0.y;
  const dirSign = toPin0.x >= fromPin0.x ? 1 : -1;
  const pinCols = new Set<number>();
  for (const comp of h.workspace.activeProject.schematic.components) {
    for (const pin of getComponentPinWorldPositions(comp, h.workspace.customIcRegistry)) {
      pinCols.add(pin.x);
    }
  }
  const laneOffsets: number[] = [];
  let offset = laneBaseOffsetX;
  while (laneOffsets.length < width) {
    const candidateX = fromPin0.x + dirSign * offset;
    if (!pinCols.has(candidateX)) {
      laneOffsets.push(dirSign * offset);
    }
    offset += 1;
  }
  for (let i = 0; i < width; i++) {
    const laneIdx = descending ? width - 1 - i : i;
    wirePinToPin(
      h,
      fromComp,
      `${fromPrefix}${fromStart + i}`,
      toComp,
      `${toPrefix}${toStart + i}`,
      laneOffsets[laneIdx],
    );
  }
}

async function pulseSwitchClock(
  h: E2EWorkspaceHarness,
  clkSwitchId: ComponentId,
  highTicks = 1,
  lowTicks = 1,
): Promise<void> {
  h.workspace.toggleSwitch(clkSwitchId);
  await runWorkerTicksAndPoll(h, highTicks);
  h.workspace.toggleSwitch(clkSwitchId);
  await runWorkerTicksAndPoll(h, lowTicks);
}

function readPinBus(
  h: E2EWorkspaceHarness,
  compId: ComponentId,
  prefix: string,
  width = 8,
): number {
  const states = h.workspace.getComponentPinStates(compId);
  let value = 0;
  for (let i = 0; i < width; i++) {
    if ((states[`${prefix}${i}`] ?? 0) === 1) {
      value |= 1 << i;
    }
  }
  return value;
}

function makeRendererState(h: E2EWorkspaceHarness): SchematicRendererState {
  return {
    ...buildRendererStateFromWorkspace(h.workspace),
    armedAsciiInputId: h.workspace.armedAsciiInputId,
    pinnedEnabled: h.workspace.preferences.pinnedEnabled,
  };
}

function assertBackendParity(
  netlist: FlattenedNetlist,
  steps: (wasm: WasmSimBackend, mock: MockSimBackend) => void,
): void {
  const raw = createDefaultSimBackend();
  expect(raw).toBeInstanceOf(WasmSimBackend);
  const wasm = raw as WasmSimBackend;
  const mock = new MockSimBackend();
  activeBackends.push(wasm, mock);

  const json = JSON.stringify(netlist);
  const maxNodes = Math.max(256, netlist.nodeCount + 32);
  expect(wasm.loadNetlist(json, 'coldReset', [], maxNodes).ok).toBe(true);
  expect(mock.loadNetlist(json, 'coldReset', [], maxNodes).ok).toBe(true);

  steps(wasm, mock);

  const nodeCount = wasm.getNodeCount();
  expect(mock.getNodeCount()).toBe(nodeCount);
  const wNodes = new Uint8Array(nodeCount);
  const mNodes = new Uint8Array(nodeCount);
  wasm.copyNodeStatesTo(wNodes);
  mock.copyNodeStatesTo(mNodes);
  expect(Array.from(wNodes)).toEqual(Array.from(mNodes));
}

function readAsciiVramString(h: E2EWorkspaceHarness, asciiId: ComponentId): string {
  const region = h.workspace.readVramRegion(asciiId);
  if (region === null) {
    throw new Error(`Missing VRAM region for ASCII display #${asciiId}`);
  }
  let out = '';
  for (let i = 0; i < Math.min(25, region.data.length); i++) {
    out += String.fromCharCode(region.data[i] ?? 0x20);
  }
  return out;
}

describe('Phase 12: CPU Components Library Expansion, RAM Timing & Net Tunnels E2E', () => {
  // ---------------------------------------------------------------------------
  // 1. Catalog, Metadata, Pinnable Allowlist & Storage Bundle Codec
  // ---------------------------------------------------------------------------
  it('P12-CAT-01: catalog counts, categories, pinnable allowlist, and ProjectBundleV1 codec enforce COMP-037..047 and REQ-NET-008', () => {
    expect(BUILTIN_CATALOG).toHaveLength(47);
    expect(PORT_MARKER_CATALOG).toHaveLength(2);
    expect(TUNNEL_CATALOG).toHaveLength(1);
    expect(ANNOTATION_CATALOG).toHaveLength(4);
    expect(getAllCatalogDescriptors()).toHaveLength(54);
    expect(PALETTE_CATEGORY_ORDER).toHaveLength(10);

    expect(isTunnelTypeId('anno_tunnel')).toBe(true);
    expect(isAnnotationTypeId('anno_tunnel')).toBe(false);
    expect(isAnnotationTypeId('anno_label')).toBe(true);

    const multiplexers = getAllCatalogDescriptors().filter((d) => d.category === 'Multiplexers');
    expect(multiplexers).toHaveLength(9);
    const subcircuitPorts = getAllCatalogDescriptors().filter(
      (d) => d.category === 'Subcircuit Ports',
    );
    expect(subcircuitPorts.map((d) => d.typeId)).toEqual([
      'port_input',
      'port_output',
      'anno_tunnel',
    ]);
    const decoders = searchCatalog('decoder');
    expect(decoders.map((d) => d.typeId)).toEqual(['dec_2to4', 'dec_3to8']);
    const asciiMatches = searchCatalog('ascii');
    expect(asciiMatches.map((d) => d.typeId)).toEqual(['io_ascii_input', 'io_ascii_display']);

    expect([...PINNABLE_IO_TYPE_IDS]).toHaveLength(10);
    expect(isPinnableIoType('io_ascii_input')).toBe(true);
    expect(isPinnableIoType('io_const_1')).toBe(false);
    expect(isPinnableIoType('anno_tunnel')).toBe(false);

    // Build a project with all 11 new components + anno_tunnel at 0/90/180/270 and round-trip bundle
    const alloc = new ComponentIdAllocator();
    const project = createEmptyProject(
      'p12-roundtrip',
      'CPU Lib Roundtrip',
      '2026-12-04T00:00:00Z',
    );
    const newTypes = [
      'seq_reg_8',
      'seq_reg_4',
      'seq_pc_8',
      'seq_regfile_4x8',
      'seq_ring_4',
      'dec_2to4',
      'dec_3to8',
      'mux_4to1_8',
      'mux_8to1_1',
      'io_ascii_input',
      'io_const_1',
      'anno_tunnel',
    ] as const;

    const components: PlacedComponent[] = newTypes.map((typeId, idx) => ({
      id: alloc.allocate(),
      typeId,
      x: asGridX(idx * 10),
      y: asGridY(2),
      rotation: typeId === 'anno_tunnel' ? 180 : 0,
      label: typeId === 'anno_tunnel' ? 'BUS_A' : `C_${idx}`,
      params: typeId === 'io_ascii_input' ? { value: 66, pinned: true } : {},
    }));

    const bundleJson = exportProjectBundle(
      {
        ...project,
        schematic: { components, wires: [] },
      },
      () => undefined,
      { exportedAt: '2026-12-04T00:00:00Z' },
    );
    const imported = importProjectBundle(bundleJson);
    expect(imported.schematic.components).toHaveLength(12);
    const importedAscii = imported.schematic.components.find((c) => c.typeId === 'io_ascii_input');
    expect(importedAscii?.params).toEqual({ value: 66, pinned: true });
    const importedTunnel = imported.schematic.components.find((c) => c.typeId === 'anno_tunnel');
    expect(importedTunnel?.rotation).toBe(180);

    // Reject pinned on io_const_1 and invalid io_ascii_input values
    const badPinned = JSON.parse(bundleJson) as {
      project: { schematic: { components: Array<Record<string, unknown>> } };
    };
    const constEntry = badPinned.project.schematic.components.find(
      (c) => c.typeId === 'io_const_1',
    );
    if (constEntry !== undefined) {
      constEntry.params = { pinned: true };
    }
    expect(() => importProjectBundle(JSON.stringify(badPinned))).toThrow();

    for (const badValue of [-1, 256, 1.5]) {
      const badAscii = JSON.parse(bundleJson) as {
        project: { schematic: { components: Array<Record<string, unknown>> } };
      };
      const asciiEntry = badAscii.project.schematic.components.find(
        (c) => c.typeId === 'io_ascii_input',
      );
      if (asciiEntry !== undefined) {
        asciiEntry.params = { value: badValue };
      }
      expect(() => importProjectBundle(JSON.stringify(badAscii))).toThrow();
    }
  });

  // ---------------------------------------------------------------------------
  // 2. COMP-037 (seq_reg_8) & COMP-038 (seq_reg_4)
  // ---------------------------------------------------------------------------
  it('P12-REG-01: seq_reg_8 & seq_reg_4 support we hold/load, async rst + release safety, PreserveState, canvas hex readout, and Wasm/Mock parity', async () => {
    const h = await makeHarness();
    const { renderer, stage } = await createSampleRenderer(h.workspace);
    activeRenderers.push(renderer);

    const din = h.workspace.placeComponent('io_input_8', pt(2, 2), {
      label: 'DIN',
      params: { value: 0xa5, radix: 'hex' },
    });
    const weSw = h.workspace.placeComponent('io_switch', pt(2, 14), { label: 'WE' });
    const clkSw = h.workspace.placeComponent('io_switch', pt(2, 17), { label: 'CLK' });
    const rstSw = h.workspace.placeComponent('io_switch', pt(2, 20), { label: 'RST' });
    const reg8 = h.workspace.placeComponent('seq_reg_8', pt(16, 2), { label: 'REG8' });
    const reg4 = h.workspace.placeComponent('seq_reg_4', pt(16, 24), { label: 'REG4' });
    expect(din && weSw && clkSw && rstSw && reg8 && reg4).toBeTruthy();
    if (!din || !weSw || !clkSw || !rstSw || !reg8 || !reg4) return;

    wireBitBus(h, din, 'out', reg8, 'd', 8, 0, 0, 1);
    wirePinToPin(h, weSw, 'out', reg8, 'we', 1);
    wirePinToPin(h, clkSw, 'out', reg8, 'clk', 2);
    wirePinToPin(h, rstSw, 'out', reg8, 'rst', 3);

    wireBitBus(h, din, 'out', reg4, 'd', 4, 0, 0, 4);
    wirePinToPin(h, weSw, 'out', reg4, 'we', 1);
    wirePinToPin(h, clkSw, 'out', reg4, 'clk', 2);
    wirePinToPin(h, rstSw, 'out', reg4, 'rst', 3);
    expect(h.workspace.compileDiagnostics).toEqual([]);

    await runWorkerTicksAndPoll(h, 2);
    expect(readPinBus(h, reg8.id, 'q', 8)).toBe(0x00);
    expect(readPinBus(h, reg4.id, 'q', 4)).toBe(0x0);

    // we = 0: rising clk holds 0
    await pulseSwitchClock(h, clkSw.id);
    expect(readPinBus(h, reg8.id, 'q', 8)).toBe(0x00);
    expect(readPinBus(h, reg4.id, 'q', 4)).toBe(0x0);

    // we = 1, d = 0xA5 (low nibble 0x5): rising clk loads
    h.workspace.toggleSwitch(weSw.id);
    await runWorkerTicksAndPoll(h, 1);
    await pulseSwitchClock(h, clkSw.id);
    expect(readPinBus(h, reg8.id, 'q', 8)).toBe(0xa5);
    expect(readPinBus(h, reg4.id, 'q', 4)).toBe(0x5);

    renderer.syncState(makeRendererState(h));
    let texts = collectDisplayTexts(stage);
    expect(texts).toContain('0xA5');
    expect(texts).toContain('0x5');

    // we = 0 holds 0xA5 / 0x5 even when DIN changes to 0x3C
    h.workspace.toggleSwitch(weSw.id);
    h.workspace.pokeByteInput(din.id, 0x3c);
    await runWorkerTicksAndPoll(h, 1);
    await pulseSwitchClock(h, clkSw.id);
    expect(readPinBus(h, reg8.id, 'q', 8)).toBe(0xa5);
    expect(readPinBus(h, reg4.id, 'q', 4)).toBe(0x5);

    // PreserveState hot-reload (add unrelated LED) preserves live register state
    const extraLed = h.workspace.placeComponent('io_led', pt(34, 2), { label: 'ALIVE' });
    expect(extraLed).toBeTruthy();
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinBus(h, reg8.id, 'q', 8)).toBe(0xa5);
    expect(readPinBus(h, reg4.id, 'q', 4)).toBe(0x5);

    // Async rst = 1 clears in 1 tick without clock edge; release rst while clk = 1 must NOT trigger spurious load
    h.workspace.toggleSwitch(weSw.id); // we = 1
    h.workspace.toggleSwitch(clkSw.id); // clk = 1
    h.workspace.toggleSwitch(rstSw.id); // rst = 1
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinBus(h, reg8.id, 'q', 8)).toBe(0x00);
    expect(readPinBus(h, reg4.id, 'q', 4)).toBe(0x0);

    // Release rst = 0 while clk remains 1 -> prev_clk was tracked as 1, so NO load occurs!
    h.workspace.toggleSwitch(rstSw.id);
    await runWorkerTicksAndPoll(h, 2);
    expect(readPinBus(h, reg8.id, 'q', 8)).toBe(0x00);
    expect(readPinBus(h, reg4.id, 'q', 4)).toBe(0x0);

    // Drop clk = 0 then rise clk = 1 -> loads 0x3C / 0xC cleanly
    h.workspace.toggleSwitch(clkSw.id);
    await runWorkerTicksAndPoll(h, 1);
    await pulseSwitchClock(h, clkSw.id);
    expect(readPinBus(h, reg8.id, 'q', 8)).toBe(0x3c);
    expect(readPinBus(h, reg4.id, 'q', 4)).toBe(0xc);

    renderer.syncState(makeRendererState(h));
    texts = collectDisplayTexts(stage);
    expect(texts).toContain('0x3C');
    expect(texts).toContain('0xC');

    // Differential WasmSimBackend vs MockSimBackend parity
    const netlist = h.workspace.lastValidNetlist;
    expect(netlist).not.toBeNull();
    if (netlist === null) return;
    assertBackendParity(netlist, (wasm, mock) => {
      const pokeBoth = (id: ComponentId, kind: 1 | 2 | 3, val: number) => {
        expect(wasm.applyInputPoke(id, kind, val)).toBe(true);
        expect(mock.applyInputPoke(id, kind, val)).toBe(true);
      };
      const stepBoth = (n: number) => {
        for (let i = 0; i < n; i++) {
          wasm.stepSingleTick();
          mock.stepSingleTick();
        }
      };
      stepBoth(1);
      pokeBoth(din.id, 3, 0x5a);
      pokeBoth(weSw.id, 2, 1);
      stepBoth(1);
      pokeBoth(clkSw.id, 2, 1);
      stepBoth(1);
      pokeBoth(clkSw.id, 2, 0);
      stepBoth(1);
      pokeBoth(rstSw.id, 2, 1);
      pokeBoth(clkSw.id, 2, 1);
      stepBoth(1);
      pokeBoth(rstSw.id, 2, 0);
      stepBoth(1);
    });
  });

  // ---------------------------------------------------------------------------
  // 3. COMP-039 (seq_pc_8): hold, inc, load > inc priority, combinatorial cout chaining, rst
  // ---------------------------------------------------------------------------
  it('P12-PC-01: seq_pc_8 enforces load > inc priority, combinatorial 1-tick cout, 16-bit chaining, async rst, and Wasm/Mock parity', async () => {
    const h = await makeHarness();
    const { renderer, stage } = await createSampleRenderer(h.workspace);
    activeRenderers.push(renderer);

    const din = h.workspace.placeComponent('io_input_8', pt(2, 2), {
      label: 'PC_IN',
      params: { value: 0xfe, radix: 'hex' },
    });
    const loadSw = h.workspace.placeComponent('io_switch', pt(2, 12), { label: 'LOAD' });
    const incSw = h.workspace.placeComponent('io_switch', pt(2, 15), { label: 'INC' });
    const clkSw = h.workspace.placeComponent('io_switch', pt(2, 18), { label: 'CLK' });
    const rstSw = h.workspace.placeComponent('io_switch', pt(2, 21), { label: 'RST' });
    const pcLo = h.workspace.placeComponent('seq_pc_8', pt(12, 2), { label: 'PC_LO' });
    const pcHi = h.workspace.placeComponent('seq_pc_8', pt(24, 2), { label: 'PC_HI' });
    expect(din && loadSw && incSw && clkSw && rstSw && pcLo && pcHi).toBeTruthy();
    if (!din || !loadSw || !incSw || !clkSw || !rstSw || !pcLo || !pcHi) return;

    wireBitBus(h, din, 'out', pcLo, 'd', 8, 0, 0, 1);
    wirePinToPin(h, loadSw, 'out', pcLo, 'load', 2);
    wirePinToPin(h, incSw, 'out', pcLo, 'inc', 3);
    wirePinToPin(h, clkSw, 'out', pcLo, 'clk', 4);
    wirePinToPin(h, rstSw, 'out', pcLo, 'rst', 5);

    // Chain pcLo.cout -> pcHi.inc with shared clk and rst
    wirePinToPin(h, pcLo, 'cout', pcHi, 'inc', 2);
    wirePinToPin(h, clkSw, 'out', pcHi, 'clk', 4);
    wirePinToPin(h, rstSw, 'out', pcHi, 'rst', 5);

    await runWorkerTicksAndPoll(h, 2);
    expect(readPinBus(h, pcLo.id, 'q', 8)).toBe(0x00);
    expect(readPinBus(h, pcHi.id, 'q', 8)).toBe(0x00);

    // Priority load > inc: both load = 1 and inc = 1 -> loads 0xFE
    h.workspace.toggleSwitch(loadSw.id);
    h.workspace.toggleSwitch(incSw.id);
    await runWorkerTicksAndPoll(h, 1);
    await pulseSwitchClock(h, clkSw.id);
    expect(readPinBus(h, pcLo.id, 'q', 8)).toBe(0xfe);
    assertComponentPinSignals(h.workspace, pcLo.id, { cout: 0 });

    // Release load = 0, keep inc = 1: rising clk increments 0xFE -> 0xFF and cout settles to 1!
    h.workspace.toggleSwitch(loadSw.id);
    await runWorkerTicksAndPoll(h, 1);
    await pulseSwitchClock(h, clkSw.id);
    expect(readPinBus(h, pcLo.id, 'q', 8)).toBe(0xff);
    assertComponentPinSignals(h.workspace, pcLo.id, { cout: 1 });

    // Combinatorial cout: dropping inc = 0 clears cout in 1 tick WITHOUT clock edge; raising inc = 1 restores cout in 1 tick
    h.workspace.toggleSwitch(incSw.id);
    await runWorkerTicksAndPoll(h, 1);
    assertComponentPinSignals(h.workspace, pcLo.id, { cout: 0 });
    h.workspace.toggleSwitch(incSw.id);
    await runWorkerTicksAndPoll(h, 1);
    assertComponentPinSignals(h.workspace, pcLo.id, { cout: 1 });

    // Next rising clk wraps pcLo 0xFF -> 0x00 (cout -> 0) and increments pcHi 0x00 -> 0x01
    await pulseSwitchClock(h, clkSw.id);
    expect(readPinBus(h, pcLo.id, 'q', 8)).toBe(0x00);
    expect(readPinBus(h, pcHi.id, 'q', 8)).toBe(0x01);
    assertComponentPinSignals(h.workspace, pcLo.id, { cout: 0 });

    renderer.syncState(makeRendererState(h));
    expect(collectDisplayTexts(stage)).toContain('0x01');

    // Async rst clears both PCs immediately
    h.workspace.toggleSwitch(rstSw.id);
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinBus(h, pcLo.id, 'q', 8)).toBe(0x00);
    expect(readPinBus(h, pcHi.id, 'q', 8)).toBe(0x00);

    const netlist = h.workspace.lastValidNetlist;
    expect(netlist).not.toBeNull();
    if (netlist !== null) {
      assertBackendParity(netlist, (wasm, mock) => {
        const stepBoth = (n: number) => {
          for (let i = 0; i < n; i++) {
            wasm.stepSingleTick();
            mock.stepSingleTick();
          }
        };
        wasm.applyInputPoke(din.id, 3, 0xff);
        mock.applyInputPoke(din.id, 3, 0xff);
        wasm.applyInputPoke(loadSw.id, 2, 1);
        mock.applyInputPoke(loadSw.id, 2, 1);
        stepBoth(1);
        wasm.applyInputPoke(clkSw.id, 2, 1);
        mock.applyInputPoke(clkSw.id, 2, 1);
        stepBoth(1);
        wasm.applyInputPoke(clkSw.id, 2, 0);
        mock.applyInputPoke(clkSw.id, 2, 0);
        wasm.applyInputPoke(loadSw.id, 2, 0);
        mock.applyInputPoke(loadSw.id, 2, 0);
        wasm.applyInputPoke(incSw.id, 2, 1);
        mock.applyInputPoke(incSw.id, 2, 1);
        stepBoth(2);
        wasm.applyInputPoke(clkSw.id, 2, 1);
        mock.applyInputPoke(clkSw.id, 2, 1);
        stepBoth(2);
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 4. COMP-040 (seq_regfile_4x8): 4-reg writes, dual-port combinatorial reads, write-through, rst, PreserveState
  // ---------------------------------------------------------------------------
  it('P12-RF-01: seq_regfile_4x8 writes all 4 registers, reads dual ports combinatorially with write-through, preserves state, and matches Wasm/Mock parity', async () => {
    const h = await makeHarness();
    const { renderer, stage } = await createSampleRenderer(h.workspace);
    activeRenderers.push(renderer);

    const din = h.workspace.placeComponent('io_input_8', pt(2, 2), {
      label: 'RF_DIN',
      params: { value: 0x11 },
    });
    const wa0 = h.workspace.placeComponent('io_switch', pt(2, 12), { label: 'WA0' });
    const wa1 = h.workspace.placeComponent('io_switch', pt(2, 15), { label: 'WA1' });
    const weSw = h.workspace.placeComponent('io_switch', pt(2, 18), { label: 'WE' });
    const ra0 = h.workspace.placeComponent('io_switch', pt(2, 21), { label: 'RA0' });
    const ra1 = h.workspace.placeComponent('io_switch', pt(2, 24), { label: 'RA1' });
    const rb0 = h.workspace.placeComponent('io_switch', pt(2, 27), { label: 'RB0' });
    const rb1 = h.workspace.placeComponent('io_switch', pt(2, 30), { label: 'RB1' });
    const clkSw = h.workspace.placeComponent('io_switch', pt(2, 33), { label: 'CLK' });
    const rstSw = h.workspace.placeComponent('io_switch', pt(2, 36), { label: 'RST' });
    const rf = h.workspace.placeComponent('seq_regfile_4x8', pt(16, 2), { label: 'RF' });
    expect(
      din && wa0 && wa1 && weSw && ra0 && ra1 && rb0 && rb1 && clkSw && rstSw && rf,
    ).toBeTruthy();
    if (!din || !wa0 || !wa1 || !weSw || !ra0 || !ra1 || !rb0 || !rb1 || !clkSw || !rstSw || !rf) {
      return;
    }

    wireBitBus(h, din, 'out', rf, 'din', 8, 0, 0, 1);
    wirePinToPin(h, wa0, 'out', rf, 'wa0', 2);
    wirePinToPin(h, wa1, 'out', rf, 'wa1', 3);
    wirePinToPin(h, weSw, 'out', rf, 'we', 4);
    wirePinToPin(h, ra0, 'out', rf, 'ra0', 5);
    wirePinToPin(h, ra1, 'out', rf, 'ra1', 6);
    wirePinToPin(h, rb0, 'out', rf, 'rb0', 7);
    wirePinToPin(h, rb1, 'out', rf, 'rb1', 8);
    wirePinToPin(h, clkSw, 'out', rf, 'clk', 9);
    wirePinToPin(h, rstSw, 'out', rf, 'rst', 10);

    const setAddrBits = (s0: ComponentId, s1: ComponentId, addr: number) => {
      const cur0 = h.workspace.getComponentPinStates(s0).out ?? 0;
      const cur1 = h.workspace.getComponentPinStates(s1).out ?? 0;
      if (cur0 !== (addr & 1)) h.workspace.toggleSwitch(s0);
      if (cur1 !== ((addr >> 1) & 1)) h.workspace.toggleSwitch(s1);
    };

    await runWorkerTicksAndPoll(h, 2);
    h.workspace.toggleSwitch(weSw.id); // we = 1
    await runWorkerTicksAndPoll(h, 1);

    // Write R0=0x11, R1=0x22, R2=0x33, R3=0x44
    const values = [0x11, 0x22, 0x33, 0x44];
    for (let addr = 0; addr < 4; addr++) {
      h.workspace.pokeByteInput(din.id, values[addr] ?? 0);
      setAddrBits(wa0.id, wa1.id, addr);
      await runWorkerTicksAndPoll(h, 1);
      await pulseSwitchClock(h, clkSw.id);
    }

    // Combinatorial dual-port read without clock edge: ra=0, rb=3 -> qa=0x11, qb=0x44
    h.workspace.toggleSwitch(weSw.id); // we = 0
    setAddrBits(ra0.id, ra1.id, 0);
    setAddrBits(rb0.id, rb1.id, 3);
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinBus(h, rf.id, 'qa', 8)).toBe(0x11);
    expect(readPinBus(h, rf.id, 'qb', 8)).toBe(0x44);

    // Switch ra=2, rb=1 -> qa=0x33, qb=0x22 in 1 tick
    setAddrBits(ra0.id, ra1.id, 2);
    setAddrBits(rb0.id, rb1.id, 1);
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinBus(h, rf.id, 'qa', 8)).toBe(0x33);
    expect(readPinBus(h, rf.id, 'qb', 8)).toBe(0x22);

    renderer.syncState(makeRendererState(h));
    const rfTexts = collectDisplayTexts(stage);
    expect(rfTexts).toContain('QA[R2]: 0x33');
    expect(rfTexts).toContain('QB[R1]: 0x22');

    // Write-through: ra=2, rb=2, wa=2, we=1, din=0x7E -> qa and qb become 0x7E on rising clk
    setAddrBits(ra0.id, ra1.id, 2);
    setAddrBits(rb0.id, rb1.id, 2);
    setAddrBits(wa0.id, wa1.id, 2);
    h.workspace.toggleSwitch(weSw.id);
    h.workspace.pokeByteInput(din.id, 0x7e);
    await runWorkerTicksAndPoll(h, 1);
    await pulseSwitchClock(h, clkSw.id);
    expect(readPinBus(h, rf.id, 'qa', 8)).toBe(0x7e);
    expect(readPinBus(h, rf.id, 'qb', 8)).toBe(0x7e);

    // PreserveState hot-reload keeps all 4 registers
    h.workspace.placeComponent('io_led', pt(30, 2), { label: 'KEEP_STATE' });
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinBus(h, rf.id, 'qa', 8)).toBe(0x7e);
    setAddrBits(ra0.id, ra1.id, 3);
    setAddrBits(rb0.id, rb1.id, 0);
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinBus(h, rf.id, 'qa', 8)).toBe(0x44);
    expect(readPinBus(h, rf.id, 'qb', 8)).toBe(0x11);

    // Async rst clears all 4 registers in 1 tick
    h.workspace.toggleSwitch(rstSw.id);
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinBus(h, rf.id, 'qa', 8)).toBe(0x00);
    expect(readPinBus(h, rf.id, 'qb', 8)).toBe(0x00);

    const netlist = h.workspace.lastValidNetlist;
    expect(netlist).not.toBeNull();
    if (netlist !== null) {
      assertBackendParity(netlist, (wasm, mock) => {
        const stepBoth = (n: number) => {
          for (let i = 0; i < n; i++) {
            wasm.stepSingleTick();
            mock.stepSingleTick();
          }
        };
        wasm.applyInputPoke(weSw.id, 2, 1);
        mock.applyInputPoke(weSw.id, 2, 1);
        wasm.applyInputPoke(wa0.id, 2, 1);
        mock.applyInputPoke(wa0.id, 2, 1);
        wasm.applyInputPoke(ra0.id, 2, 1);
        mock.applyInputPoke(ra0.id, 2, 1);
        wasm.applyInputPoke(din.id, 3, 0xab);
        mock.applyInputPoke(din.id, 3, 0xab);
        stepBoth(1);
        wasm.applyInputPoke(clkSw.id, 2, 1);
        mock.applyInputPoke(clkSw.id, 2, 1);
        stepBoth(2);
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 5. COMP-041 (seq_ring_4)
  // ---------------------------------------------------------------------------
  it('P12-RING-01: seq_ring_4 settles t0=1 at Tick(0->1), cycles t0->t1->t2->t3->t0, freezes on halt=1, resets on rst=1, and matches parity', async () => {
    const h = await makeHarness();
    const { renderer, stage } = await createSampleRenderer(h.workspace);
    activeRenderers.push(renderer);

    const clkSw = h.workspace.placeComponent('io_switch', pt(2, 2), { label: 'CLK' });
    const haltSw = h.workspace.placeComponent('io_switch', pt(2, 5), { label: 'HALT' });
    const rstSw = h.workspace.placeComponent('io_switch', pt(2, 8), { label: 'RST' });
    const ring = h.workspace.placeComponent('seq_ring_4', pt(10, 2), { label: 'RING' });
    expect(clkSw && haltSw && rstSw && ring).toBeTruthy();
    if (!clkSw || !haltSw || !rstSw || !ring) return;

    wirePinToPin(h, clkSw, 'out', ring, 'clk', 2);
    wirePinToPin(h, haltSw, 'out', ring, 'halt', 3);
    wirePinToPin(h, rstSw, 'out', ring, 'rst', 4);

    // Tick(0 -> 1) settles t0 = 1
    await runWorkerTicksAndPoll(h, 1);
    assertComponentPinSignals(h.workspace, ring.id, { t0: 1, t1: 0, t2: 0, t3: 0 });
    renderer.syncState(makeRendererState(h));
    expect(collectDisplayTexts(stage)).toContain('T0');

    await pulseSwitchClock(h, clkSw.id);
    assertComponentPinSignals(h.workspace, ring.id, { t0: 0, t1: 1, t2: 0, t3: 0 });
    renderer.syncState(makeRendererState(h));
    expect(collectDisplayTexts(stage)).toContain('T1');

    // halt = 1 freezes at t1 across rising clk
    h.workspace.toggleSwitch(haltSw.id);
    await runWorkerTicksAndPoll(h, 1);
    await pulseSwitchClock(h, clkSw.id);
    assertComponentPinSignals(h.workspace, ring.id, { t0: 0, t1: 1, t2: 0, t3: 0 });

    // halt = 0 resumes t1 -> t2 -> t3 -> t0
    h.workspace.toggleSwitch(haltSw.id);
    await runWorkerTicksAndPoll(h, 1);
    await pulseSwitchClock(h, clkSw.id);
    assertComponentPinSignals(h.workspace, ring.id, { t0: 0, t1: 0, t2: 1, t3: 0 });
    await pulseSwitchClock(h, clkSw.id);
    assertComponentPinSignals(h.workspace, ring.id, { t0: 0, t1: 0, t2: 0, t3: 1 });
    await pulseSwitchClock(h, clkSw.id);
    assertComponentPinSignals(h.workspace, ring.id, { t0: 1, t1: 0, t2: 0, t3: 0 });

    // Advance to t2 then async rst = 1 resets to t0 = 1 in 1 tick
    await pulseSwitchClock(h, clkSw.id);
    await pulseSwitchClock(h, clkSw.id);
    assertComponentPinSignals(h.workspace, ring.id, { t0: 0, t1: 0, t2: 1, t3: 0 });
    h.workspace.toggleSwitch(rstSw.id);
    await runWorkerTicksAndPoll(h, 1);
    assertComponentPinSignals(h.workspace, ring.id, { t0: 1, t1: 0, t2: 0, t3: 0 });

    const netlist = h.workspace.lastValidNetlist;
    expect(netlist).not.toBeNull();
    if (netlist !== null) {
      assertBackendParity(netlist, (wasm, mock) => {
        for (let i = 0; i < 4; i++) {
          wasm.stepSingleTick();
          mock.stepSingleTick();
          wasm.applyInputPoke(clkSw.id, 2, i % 2 === 0 ? 1 : 0);
          mock.applyInputPoke(clkSw.id, 2, i % 2 === 0 ? 1 : 0);
        }
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 6. COMP-042 (dec_2to4), COMP-043 (dec_3to8), COMP-044 (mux_4to1_8), COMP-045 (mux_8to1_1)
  // ---------------------------------------------------------------------------
  it('P12-COMB-01: dec_2to4, dec_3to8, mux_4to1_8, and mux_8to1_1 evaluate combinatorially in 1 tick with Wasm/Mock parity', async () => {
    const h = await makeHarness();

    // Decoders sharing sel0..2 and en
    const sel0 = h.workspace.placeComponent('io_switch', pt(2, 2), { label: 'S0' });
    const sel1 = h.workspace.placeComponent('io_switch', pt(2, 5), { label: 'S1' });
    const sel2 = h.workspace.placeComponent('io_switch', pt(2, 8), { label: 'S2' });
    const enSw = h.workspace.placeComponent('io_switch', pt(2, 11), {
      label: 'EN',
      params: { defaultState: 1 },
    });
    // Place dec2, dec3, mux4, mux8 with non-crossing tunnel distribution
    const dec2 = h.workspace.placeComponent('dec_2to4', pt(16, 2), { label: 'D24' });
    const dec3 = h.workspace.placeComponent('dec_3to8', pt(16, 16), { label: 'D38' });

    // 4:1 8-bit MUX (chA..chD aligned 1:1 with mux4 a/b/c/d rows for straight horizontal buses)
    const chA = h.workspace.placeComponent('io_input_8', pt(2, 30), {
      label: 'A',
      params: { value: 0x12 },
    });
    const chB = h.workspace.placeComponent('io_input_8', pt(2, 39), {
      label: 'B',
      params: { value: 0x34 },
    });
    const chC = h.workspace.placeComponent('io_input_8', pt(2, 48), {
      label: 'C',
      params: { value: 0x56 },
    });
    const chD = h.workspace.placeComponent('io_input_8', pt(2, 57), {
      label: 'D',
      params: { value: 0x78 },
    });
    const mux4 = h.workspace.placeComponent('mux_4to1_8', pt(22, 30), { label: 'M4' });

    // 8:1 1-bit MUX with constant pattern 0b1010_0110 (in1=1,in2=1,in5=1,in7=1)
    const vcc = h.workspace.placeComponent('io_const_1', pt(2, 76), { label: 'VCC' });
    const mux8 = h.workspace.placeComponent('mux_8to1_1', pt(22, 76), { label: 'M8' });

    expect(
      sel0 &&
        sel1 &&
        sel2 &&
        enSw &&
        dec2 &&
        dec3 &&
        chA &&
        chB &&
        chC &&
        chD &&
        mux4 &&
        vcc &&
        mux8,
    ).toBeTruthy();
    if (
      !sel0 ||
      !sel1 ||
      !sel2 ||
      !enSw ||
      !dec2 ||
      !dec3 ||
      !chA ||
      !chB ||
      !chC ||
      !chD ||
      !mux4 ||
      !vcc ||
      !mux8
    ) {
      return;
    }

    // TX tunnels right beside sel0, sel1, sel2, enSw at x=8
    const s0Tx = h.workspace.placeComponent('anno_tunnel', pt(8, 2), { label: 'SEL0' });
    const s1Tx = h.workspace.placeComponent('anno_tunnel', pt(8, 5), { label: 'SEL1' });
    const s2Tx = h.workspace.placeComponent('anno_tunnel', pt(8, 8), { label: 'SEL2' });
    const enTx = h.workspace.placeComponent('anno_tunnel', pt(8, 11), { label: 'EN' });
    if (!s0Tx || !s1Tx || !s2Tx || !enTx) throw new Error('tx tunnel alloc failed');
    wirePinToPin(h, sel0, 'out', s0Tx, 'io', 1);
    wirePinToPin(h, sel1, 'out', s1Tx, 'io', 2);
    wirePinToPin(h, sel2, 'out', s2Tx, 'io', 3);
    wirePinToPin(h, enSw, 'out', enTx, 'io', 1);

    const addRx = (
      dst: PlacedComponent,
      dstPin: string,
      label: string,
      x: number,
      y: number,
      mid: number,
    ) => {
      const rx = h.workspace.placeComponent('anno_tunnel', pt(x, y), { label });
      if (!rx) throw new Error('rx tunnel alloc failed');
      wirePinToPin(h, rx, 'io', dst, dstPin, mid);
    };

    addRx(dec2, 'sel0', 'SEL0', 11, 2, 1);
    addRx(dec2, 'sel1', 'SEL1', 11, 5, 2);
    addRx(dec2, 'en', 'EN', 11, 8, 1);

    addRx(dec3, 'sel0', 'SEL0', 11, 16, 1);
    addRx(dec3, 'sel1', 'SEL1', 11, 19, 2);
    addRx(dec3, 'sel2', 'SEL2', 11, 22, 3);
    addRx(dec3, 'en', 'EN', 11, 25, 1);

    wireBitBus(h, chA, 'out', mux4, 'a', 8, 0, 0, 1);
    wireBitBus(h, chB, 'out', mux4, 'b', 8, 0, 0, 2);
    wireBitBus(h, chC, 'out', mux4, 'c', 8, 0, 0, 3);
    wireBitBus(h, chD, 'out', mux4, 'd', 8, 0, 0, 4);
    addRx(mux4, 'sel0', 'SEL0', 14, 66, 2);
    addRx(mux4, 'sel1', 'SEL1', 10, 69, 4);

    for (const bitIdx of [1, 2, 5, 7]) {
      wirePinToPin(h, vcc, 'out', mux8, `in${bitIdx}`, 1);
    }
    addRx(mux8, 'sel0', 'SEL0', 14, 85, 2);
    addRx(mux8, 'sel1', 'SEL1', 14, 88, 3);
    addRx(mux8, 'sel2', 'SEL2', 14, 91, 4);
    expect(h.workspace.compileDiagnostics).toEqual([]);

    const setSel = (v: number) => {
      const s0 = h.workspace.getComponentPinStates(sel0.id).out ?? 0;
      const s1 = h.workspace.getComponentPinStates(sel1.id).out ?? 0;
      const s2 = h.workspace.getComponentPinStates(sel2.id).out ?? 0;
      if (s0 !== (v & 1)) h.workspace.toggleSwitch(sel0.id);
      if (s1 !== ((v >> 1) & 1)) h.workspace.toggleSwitch(sel1.id);
      if (s2 !== ((v >> 2) & 1)) h.workspace.toggleSwitch(sel2.id);
    };

    const expectedMux4 = [0x12, 0x34, 0x56, 0x78];
    const expectedMux8: readonly LogicLevel[] = [0, 1, 1, 0, 0, 1, 0, 1];

    // Step through all 8 selector states (2 ticks: 1t for io_const_1 settle on first iter, 1t for combinational eval)
    for (let s = 0; s < 8; s++) {
      setSel(s);
      await runWorkerTicksAndPoll(h, 2);
      expect(readPinBus(h, dec2.id, 'y', 4)).toBe(1 << (s & 3));
      expect(readPinBus(h, dec3.id, 'y', 8)).toBe(1 << s);
      expect(readPinBus(h, mux4.id, 'out', 8)).toBe(expectedMux4[s & 3]);
      assertComponentPinSignals(h.workspace, mux8.id, { out: expectedMux8[s] ?? 0 });
    }

    // Disable decoders (en = 0) -> all decoder outputs drop to 0 in 1 tick
    h.workspace.toggleSwitch(enSw.id);
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinBus(h, dec2.id, 'y', 4)).toBe(0);
    expect(readPinBus(h, dec3.id, 'y', 8)).toBe(0);

    const netlist = h.workspace.lastValidNetlist;
    expect(netlist).not.toBeNull();
    if (netlist !== null) {
      assertBackendParity(netlist, (wasm, mock) => {
        for (let s = 0; s < 8; s++) {
          wasm.applyInputPoke(sel0.id, 2, s & 1);
          mock.applyInputPoke(sel0.id, 2, s & 1);
          wasm.applyInputPoke(sel1.id, 2, (s >> 1) & 1);
          mock.applyInputPoke(sel1.id, 2, (s >> 1) & 1);
          wasm.applyInputPoke(sel2.id, 2, (s >> 2) & 1);
          mock.applyInputPoke(sel2.id, 2, (s >> 2) & 1);
          wasm.stepSingleTick();
          mock.stepSingleTick();
          wasm.stepSingleTick();
          mock.stepSingleTick();
        }
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 7. COMP-046 (io_ascii_input) & COMP-047 (io_const_1)
  // ---------------------------------------------------------------------------
  it('P12-IO-01: io_ascii_input handles default 65, world/HUD capture arming, keydown mapping, Delete swallow, Esc disarm, Reset preservation, and io_const_1 stays 1', async () => {
    const h = await makeHarness();
    const keyIn = h.workspace.placeComponent('io_ascii_input', pt(4, 4), {
      label: 'KEY',
      params: { value: 65, pinned: true },
    });
    const scope = h.workspace.placeComponent('io_scope_8', pt(14, 4), { label: 'OBS' });
    const vcc = h.workspace.placeComponent('io_const_1', pt(4, 18), { label: 'VCC' });
    const led = h.workspace.placeComponent('io_led', pt(10, 18), { label: 'VCC_LED' });
    expect(keyIn && scope && vcc && led).toBeTruthy();
    if (!keyIn || !scope || !vcc || !led) return;

    wireBitBus(h, keyIn, 'out', scope, 'in', 8, 0, 0, 1);
    wirePinToPin(h, vcc, 'out', led, 'in', 1);

    // Attempting to pin io_const_1 is ignored
    h.workspace.updateComponentProps(vcc.id, { params: { pinned: true } });
    expect(getLiveComp(h, vcc.id).params.pinned).toBeUndefined();

    // Tick(0->1) settles io_ascii_input = 65 ('A') and io_const_1 = 1
    await runWorkerTicksAndPoll(h, 2);
    expect(readPinBus(h, keyIn.id, 'out', 8)).toBe(65);
    expect(readScopeByte(h.workspace, scope.id)).toBe(65);
    expect(readLedLevel(h.workspace, led.id)).toBe(1);

    // Verify world & HUD hit-testing and interaction controller emit toggle-ascii-capture without dragging
    const viewport = { width: 1200, height: 800 };
    const camera = { panX: 0, panY: 0, zoom: 1 };
    const makeCtx = () => ({
      schematic: h.workspace.activeProject.schematic,
      customIcs: h.workspace.customIcRegistry,
      toolMode: h.workspace.effectiveToolMode,
      armedComponentTypeId: h.workspace.armedComponentTypeId,
      ghostRotation: h.workspace.ghostRotation,
      selectedComponentIds: h.workspace.selectedComponentIds,
      selectedWireIds: h.workspace.selectedWireIds,
      snapToGrid: h.workspace.preferences.snapToGrid,
      readOnly: h.workspace.activePeekIc !== null,
      camera,
      viewport,
      pinnedEnabled: h.workspace.preferences.pinnedEnabled,
      hudTopInset: 16,
    });

    const worldKeyCenterX = keyIn.x * UNIT_PX + 52;
    const worldKeyCenterY = keyIn.y * UNIT_PX + 95;
    const worldHit = hitTestCanvasPoint(
      worldKeyCenterX,
      worldKeyCenterY,
      h.workspace.activeProject.schematic,
      1,
      h.workspace.customIcRegistry,
      { selectedComponentIds: h.workspace.selectedComponentIds },
    );
    expect(worldHit).toMatchObject({
      kind: 'inner-actuator',
      actuatorId: 'ascii-capture',
      component: keyIn,
    });

    const hudLayout = computePinnedHudLayout(
      h.workspace.activeProject.schematic.components,
      viewport,
      true,
      16,
    );
    expect(hudLayout.cards).toHaveLength(1);
    const keyHudCard = hudLayout.cards[0];
    expect(keyHudCard).toBeDefined();
    if (keyHudCard === undefined) return;
    const hudHit = hitTestPinnedHudPoint(
      keyHudCard.cardCenterX,
      keyHudCard.cardCenterY,
      h.workspace.activeProject.schematic,
      viewport,
      true,
    );
    expect(hudHit).toMatchObject({
      kind: 'inner-actuator',
      actuatorId: 'ascii-capture',
      component: keyIn,
    });

    const ctrl = createCanvasInteractionController(makeCtx());
    const downEffs = ctrl.handlePointerDown({
      pointerId: 1,
      button: 0,
      screenX: keyHudCard.cardCenterX,
      screenY: keyHudCard.cardCenterY,
      detail: 1,
    });
    const upEffs = ctrl.handlePointerUp({
      pointerId: 1,
      button: 0,
      screenX: keyHudCard.cardCenterX,
      screenY: keyHudCard.cardCenterY,
      detail: 1,
    });
    expect(downEffs).toContainEqual({ type: 'toggle-ascii-capture', componentId: keyIn.id });
    expect(upEffs).toEqual([]);

    // Arm ASCII input & check Renderer armed pill/readout
    h.workspace.selectComponent(keyIn.id);
    h.workspace.toggleArmAsciiInput(keyIn.id);
    expect(h.workspace.armedAsciiInputId).toBe(keyIn.id);

    const { renderer, stage } = await createSampleRenderer(h.workspace);
    activeRenderers.push(renderer);
    renderer.syncState(makeRendererState(h));
    const armedTexts = collectDisplayTexts(stage);
    expect(armedTexts).toContain('0x41');
    expect(armedTexts).toContain('A');
    expect(armedTexts).toContain('ARMED');

    // Type printable char 'Z' (0x5A)
    const resZ = h.dispatchKeydown({ key: 'Z', targetTagName: 'BODY' });
    expect(resZ).toMatchObject({ handled: true, preventDefault: true });
    await runWorkerTicksAndPoll(h, 2);
    expect(readPinBus(h, keyIn.id, 'out', 8)).toBe(0x5a);
    expect(readScopeByte(h.workspace, scope.id)).toBe(0x5a);

    // Enter -> 0x0A even when focus is on a BUTTON
    const resEnter = h.dispatchKeydown({ key: 'Enter', targetTagName: 'BUTTON' });
    expect(resEnter).toMatchObject({ handled: true, preventDefault: true });
    await runWorkerTicksAndPoll(h, 2);
    expect(readPinBus(h, keyIn.id, 'out', 8)).toBe(0x0a);

    // Backspace -> 0x08
    const resBs = h.dispatchKeydown({ key: 'Backspace', targetTagName: 'BODY' });
    expect(resBs).toMatchObject({ handled: true, preventDefault: true });
    await runWorkerTicksAndPoll(h, 2);
    expect(readPinBus(h, keyIn.id, 'out', 8)).toBe(0x08);

    // Delete is swallowed and does NOT delete the selected component
    const resDel = h.dispatchKeydown({ key: 'Delete', targetTagName: 'BODY' });
    expect(resDel).toMatchObject({ handled: true, preventDefault: true });
    expect(h.workspace.activeProject.schematic.components.some((c) => c.id === keyIn.id)).toBe(
      true,
    );

    // Ctrl+D passes through to DuplicateComponentsCommand instead of typing 'd'
    const countBefore = h.workspace.activeProject.schematic.components.length;
    const resDup = h.dispatchKeydown({ key: 'd', ctrlKey: true, targetTagName: 'BODY' });
    expect(resDup.handled).toBe(true);
    expect(h.workspace.activeProject.schematic.components.length).toBeGreaterThan(countBefore);
    h.workspace.undo(); // remove duplicate, also test re-arming if needed
    h.workspace.selectComponent(keyIn.id);
    h.workspace.armAsciiInput(keyIn.id);

    // Escape disarms without clearing selection
    const resEsc = h.dispatchKeydown({ key: 'Escape', targetTagName: 'BODY' });
    expect(resEsc).toMatchObject({ handled: true, preventDefault: true });
    expect(h.workspace.armedAsciiInputId).toBeNull();
    expect(h.workspace.selectedComponentIds).toEqual([keyIn.id]);

    // Reset restores configured value (65) while keeping armedAsciiInputId armed!
    h.workspace.armAsciiInput(keyIn.id);
    expect(h.dispatchKeydown({ key: '!', targetTagName: 'BODY' }).handled).toBe(true);
    await runWorkerTicksAndPoll(h, 2);
    expect(readPinBus(h, keyIn.id, 'out', 8)).toBe(0x21);

    await h.workspace.reset();
    await runWorkerTicksAndPoll(h, 2);
    expect(h.workspace.armedAsciiInputId).toBe(keyIn.id);
    expect(readPinBus(h, keyIn.id, 'out', 8)).toBe(65);
    expect(readLedLevel(h.workspace, led.id)).toBe(1);

    // Auto-disarm on window blur & modal open
    h.dispatchWindowBlur();
    expect(h.workspace.armedAsciiInputId).toBeNull();
    h.workspace.armAsciiInput(keyIn.id);
    expect(h.workspace.armedAsciiInputId).toBe(keyIn.id);
    h.workspace.openPackageIcModal();
    expect(h.workspace.armedAsciiInputId).toBeNull();
    h.workspace.closeModal();

    // Omitted params.value defaults to 65 in both WasmSimBackend and MockSimBackend
    const rawNet: FlattenedNetlist = {
      schemaVersion: 1,
      netlistGeneration: 1,
      nodeCount: 8,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_ascii_input',
          inputs: [],
          outputs: Array.from({ length: 8 }, (_, i) => ({ bitWidth: 1, nodes: [i as never] })),
          params: {},
        },
      ],
    };
    assertBackendParity(rawNet, (wasm, mock) => {
      wasm.stepSingleTick();
      mock.stepSingleTick();
      const nodes = new Uint8Array(8);
      wasm.copyNodeStatesTo(nodes);
      let byte = 0;
      for (let i = 0; i < 8; i++) byte |= ((nodes[i] ?? 0) & 1) << i;
      expect(byte).toBe(65);
    });
  });

  // ---------------------------------------------------------------------------
  // 8. COMP-035 (mem_rw_64k): Combinatorial Read, Write-Through & WriteMemory Sync
  // ---------------------------------------------------------------------------
  it('P12-MEM-01: mem_rw_64k performs 1-tick combinatorial reads, rising-edge write-through, and WriteMemory dout sync', async () => {
    const h = await makeHarness();

    const addrIn = h.workspace.placeComponent('io_input_8', pt(2, 2), {
      label: 'ADDR',
      params: { value: 0x00 },
    });
    const din = h.workspace.placeComponent('io_input_8', pt(2, 19), {
      label: 'DIN',
      params: { value: 0x99 },
    });
    const rwSw = h.workspace.placeComponent('io_switch', pt(2, 29), { label: 'RW' });
    const clkSw = h.workspace.placeComponent('io_switch', pt(2, 32), { label: 'CLK' });
    const mem = h.workspace.placeComponent('mem_rw_64k', pt(16, 2), {
      label: 'MEM',
      params: {
        readOnly: false,
        initialChunks: [{ offset: 0, dataB64: encodeBase64(new Uint8Array([0x41, 0x42, 0x43])) }],
      },
    });
    expect(addrIn && din && rwSw && clkSw && mem).toBeTruthy();
    if (!addrIn || !din || !rwSw || !clkSw || !mem) return;

    wireBitBus(h, addrIn, 'out', mem, 'a', 8, 0, 0, 1);
    wireBitBus(h, din, 'out', mem, 'din', 8, 0, 0, 2);
    wirePinToPin(h, rwSw, 'out', mem, 'rw', 3);
    wirePinToPin(h, clkSw, 'out', mem, 'clk', 4);

    // Tick(0 -> 1): combinatorial read settles dout = mem[0x00] = 0x41 without clk!
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinBus(h, mem.id, 'dout', 8)).toBe(0x41);

    // Change addr -> 0x01 and 0x02 with NO clock edge: dout updates in 1 tick each
    h.workspace.pokeByteInput(addrIn.id, 0x01);
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinBus(h, mem.id, 'dout', 8)).toBe(0x42);

    h.workspace.pokeByteInput(addrIn.id, 0x02);
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinBus(h, mem.id, 'dout', 8)).toBe(0x43);

    // Rising clk with rw = 1 writes 0x99 to addr 0x05 AND write-through drives dout = 0x99
    h.workspace.pokeByteInput(addrIn.id, 0x05);
    h.workspace.toggleSwitch(rwSw.id);
    await runWorkerTicksAndPoll(h, 1);
    await pulseSwitchClock(h, clkSw.id);
    expect(readPinBus(h, mem.id, 'dout', 8)).toBe(0x99);

    // WriteMemory RPC mutates mem[0x05] -> 0x5A and syncs dout on the very next single tick
    await h.workspace.writeMemory(mem.id, 5, new Uint8Array([0x5a]));
    const readBack = await h.workspace.readMemory(mem.id, 5, 1);
    expect(Array.from(readBack.data)).toEqual([0x5a]);
    await runWorkerTicksAndPoll(h, 1);
    expect(readPinBus(h, mem.id, 'dout', 8)).toBe(0x5a);
  });

  // ---------------------------------------------------------------------------
  // 9. REQ-NET-008 (anno_tunnel): Label Aliasing, Blank/Case/Subcircuit Isolation, Contention, Rotation, Rubber-Banding
  // ---------------------------------------------------------------------------
  it('P12-TUN-01: anno_tunnel supports trimmed case-sensitive aliasing, blank/IC scope isolation, multi-driver contention, 0/90/180/270 rotation, and rubber-banding', async () => {
    const h = await makeHarness();

    // Build Custom IC with internal anno_tunnel('BUS') driven by io_const_1, and port_output('OUT') driven by internal wire
    const icConst = h.workspace.placeComponent('io_const_1', pt(2, 2), { label: 'IC_VCC' });
    const icTun = h.workspace.placeComponent('anno_tunnel', pt(6, 2), { label: 'BUS' });
    const icPortOut = h.workspace.placeComponent('port_output', pt(10, 6), { label: 'OUT' });
    const icSw = h.workspace.placeComponent('io_const_1', pt(4, 6), { label: 'IC_DRV' });
    expect(icConst && icTun && icPortOut && icSw).toBeTruthy();
    if (!icConst || !icTun || !icPortOut || !icSw) return;
    wirePinToPin(h, icConst, 'out', icTun, 'io', 1);
    wirePinToPin(h, icSw, 'out', icPortOut, 'in', 1);

    // Packaging validation allows internal anno_tunnel and does NOT expose it as external IC pin
    const pkgCheck = validateCustomIcForPackaging(
      h.workspace.activeProject.schematic,
      'custom_tunnel_box',
      h.workspace.customIcRegistry,
    );
    expect(pkgCheck.ok).toBe(true);
    expect(pkgCheck.inputs).toHaveLength(0);
    expect(pkgCheck.outputs.map((p) => p.name)).toEqual(['OUT']);

    h.workspace.openPackageIcModal();
    h.workspace.setPackageIcName('Tunnel Box');
    expect(h.workspace.confirmPackageIc()).toBe(true);
    const customDef = h.workspace.activeProject.customIcs[0];
    expect(customDef).toBeDefined();
    if (customDef === undefined) return;

    // Clear top-level schematic and build top-level tunnel verification circuit
    h.workspace.selectComponents(
      h.workspace.activeProject.schematic.components.map((c) => c.id),
      h.workspace.activeProject.schematic.wires.map((w) => w.id),
    );
    h.workspace.deleteSelected();

    const icInst = h.workspace.placeComponent(customDef.typeId, pt(2, 2), { label: 'U_BOX' });
    const topBusTun = h.workspace.placeComponent('anno_tunnel', pt(10, 2), { label: 'BUS' });
    const topBusLed = h.workspace.placeComponent('io_led', pt(14, 2), { label: 'BUS_LED' });

    const drvConst = h.workspace.placeComponent('io_const_1', pt(2, 8), { label: 'DRV' });
    const txTun = h.workspace.placeComponent('anno_tunnel', pt(6, 8), { label: ' D0 ' });
    const rxTunMatch = h.workspace.placeComponent('anno_tunnel', pt(14, 8), { label: 'D0' });
    const ledMatch = h.workspace.placeComponent('io_led', pt(18, 8), { label: 'D0_LED' });
    const rxTunCase = h.workspace.placeComponent('anno_tunnel', pt(14, 12), { label: 'd0' });
    const ledCase = h.workspace.placeComponent('io_led', pt(18, 12), { label: 'd0_LED' });

    const blankDrv = h.workspace.placeComponent('io_const_1', pt(2, 16), { label: 'BL_DRV' });
    const blankTx = h.workspace.placeComponent('anno_tunnel', pt(6, 16), { label: '   ' });
    const blankRx = h.workspace.placeComponent('anno_tunnel', pt(14, 16), { label: '' });
    const blankLed = h.workspace.placeComponent('io_led', pt(18, 16), { label: 'BL_LED' });

    expect(
      icInst &&
        topBusTun &&
        topBusLed &&
        drvConst &&
        txTun &&
        rxTunMatch &&
        ledMatch &&
        rxTunCase &&
        ledCase &&
        blankDrv &&
        blankTx &&
        blankRx &&
        blankLed,
    ).toBeTruthy();
    if (
      !icInst ||
      !topBusTun ||
      !topBusLed ||
      !drvConst ||
      !txTun ||
      !rxTunMatch ||
      !ledMatch ||
      !rxTunCase ||
      !ledCase ||
      !blankDrv ||
      !blankTx ||
      !blankRx ||
      !blankLed
    ) {
      return;
    }

    // Rotate rxTunMatch 180 deg so its io pin faces East (2,1) right next to ledMatch? Keep 0 deg and wire cleanly:
    wirePinToPin(h, topBusTun, 'io', topBusLed, 'in', 1);
    wirePinToPin(h, drvConst, 'out', txTun, 'io', 1);
    wirePinToPin(h, rxTunMatch, 'io', ledMatch, 'in', 1);
    wirePinToPin(h, rxTunCase, 'io', ledCase, 'in', 1);
    wirePinToPin(h, blankDrv, 'out', blankTx, 'io', 1);
    wirePinToPin(h, blankRx, 'io', blankLed, 'in', 1);

    await runWorkerTicksAndPoll(h, 2);

    // Trimmed case-sensitive match (' D0 ' <-> 'D0') drives ledMatch = 1
    expect(readLedLevel(h.workspace, ledMatch.id)).toBe(1);
    // Case mismatch ('d0') stays isolated at 0
    expect(readLedLevel(h.workspace, ledCase.id)).toBe(0);
    // Blank/whitespace tunnels ('   ' vs '') stay isolated at 0
    expect(readLedLevel(h.workspace, blankLed.id)).toBe(0);
    // Custom IC internal 'BUS' does NOT leak out to top-level 'BUS'
    expect(readLedLevel(h.workspace, topBusLed.id)).toBe(0);

    // Stripped completely from FlattenedNetlist
    const compiled = compileSchematic(h.workspace.activeProject.schematic, {
      netlistGeneration: 1,
      customIcs: h.workspace.customIcRegistry,
    });
    expect(compiled.ok).toBe(true);
    if (compiled.ok) {
      expect(compiled.netlist.components.some((c) => (c.typeId as string) === 'anno_tunnel')).toBe(
        false,
      );
    }

    // Renderer shows trimmed label 'D0' and blank warning pill '! Needs label'
    const { renderer, stage } = await createSampleRenderer(h.workspace);
    activeRenderers.push(renderer);
    renderer.syncState(makeRendererState(h));
    const texts = collectDisplayTexts(stage);
    expect(texts).toContain('D0');
    expect(texts).toContain('! Needs label');

    // Rotation 0 -> 90 -> 180 -> 270 -> 0 updates io pin world coordinates
    const rotTarget = getLiveComp(h, rxTunCase.id);
    const expectedOffsets: ReadonlyArray<{
      readonly rot: RotationDeg;
      readonly dx: number;
      readonly dy: number;
    }> = [
      { rot: 90, dx: 1, dy: 0 },
      { rot: 180, dx: 2, dy: 1 },
      { rot: 270, dx: 1, dy: 2 },
      { rot: 0, dx: 0, dy: 1 },
    ];
    for (const exp of expectedOffsets) {
      h.workspace.selectComponent(rotTarget.id);
      h.workspace.rotateSelectedOrGhost(90);
      const updated = getLiveComp(h, rotTarget.id);
      expect(updated.rotation).toBe(exp.rot);
      const pin = getComponentPinWorldPositions(updated)[0];
      expect(pin).toMatchObject({
        name: 'io',
        x: updated.x + exp.dx,
        y: updated.y + exp.dy,
      });
    }

    // Rubber-banding on MoveWithRubberBand keeps connected wire orthogonal
    h.workspace.moveComponentsWithRubberBand([rxTunMatch.id], 0, 1);
    assertAllWiresOrthogonal(h.workspace.activeProject.schematic.wires);
    await runWorkerTicksAndPoll(h, 2);
    expect(readLedLevel(h.workspace, ledMatch.id)).toBe(1);

    // Multi-driver contention across matching tunnels triggers MULTI_DRIVER_CONTENTION
    const drv2 = h.workspace.placeComponent('io_const_1', pt(2, 22), { label: 'DRV2' });
    const clashTun = h.workspace.placeComponent('anno_tunnel', pt(6, 22), { label: 'D0' });
    expect(drv2 && clashTun).toBeTruthy();
    if (!drv2 || !clashTun) return;
    wirePinToPin(h, drv2, 'out', clashTun, 'io', 1);
    const contention = compileSchematic(h.workspace.activeProject.schematic, {
      netlistGeneration: 2,
      customIcs: h.workspace.customIcRegistry,
    });
    expect(contention.ok).toBe(false);
    if (!contention.ok) {
      expect(contention.diagnostics.some((d) => d.code === 'MULTI_DRIVER_CONTENTION')).toBe(true);
    }

    // Also test direct RotateComponentsCommand works for anno_tunnel
    const cmdHist = h.workspace.activeProject.schematic.components.find(
      (c) => c.id === clashTun.id,
    );
    expect(cmdHist).toBeDefined();
    if (cmdHist !== undefined) {
      const rotCmd = new RotateComponentsCommand([cmdHist.id], 90);
      const next = rotCmd.execute(h.workspace.activeProject);
      expect(next.schematic.components.find((c) => c.id === cmdHist.id)?.rotation).toBe(90);
    }
  });

  // ---------------------------------------------------------------------------
  // 10. Full Mini-CPU Sampler Integration Test
  // ---------------------------------------------------------------------------
  it('P12-CPU-01: full 8-bit Mini-CPU sampler runs multi-instruction ROM program reading io_ascii_input, executing ALU ops, and printing to io_ascii_display', async () => {
    const h = await makeHarness({ initialMaxNodes: 512, ringCapacity: 512 });

    // Program in ROM (mem_rw_64k, readOnly: true):
    //   [7:6] Opcode class: 00 = LOAD (IR[2]=0 -> KEY, IR[2]=1 -> CONST 0x03), 01 = ALU (IR[5:4] op), 10 = OUT_DISP, 11 = HALT
    //   [3:2] ra (source A), [1:0] wa (dest register), rb fixed = R1
    // Program:
    //   0x00: LOAD R0 <- io_ascii_input ('C' = 0x43)
    //   0x05: LOAD R1 <- CONST_3 (0x03)
    //   0x42: ALU ADD R2 <- R0 + R1 (0x46 = 'F')
    //   0x88: OUT R2 ('F')
    //   0x4B: ALU ADD R3 <- R2 + R1 (0x49 = 'I')
    //   0x8C: OUT R3 ('I')
    //   0xC0: HALT
    const program = new Uint8Array([0x00, 0x05, 0x42, 0x88, 0x4b, 0x8c, 0xc0]);

    const clk = h.workspace.placeComponent('io_clock', pt(4, 4), {
      label: 'SYS_CLK',
      params: { halfPeriodTicks: 10 },
    });
    const vcc = h.workspace.placeComponent('io_const_1', pt(4, 10), { label: 'VCC' });
    const keyIn = h.workspace.placeComponent('io_ascii_input', pt(4, 54), {
      label: 'ASCII_IN',
      params: { value: 0x43 }, // 'C'
    });

    const ring = h.workspace.placeComponent('seq_ring_4', pt(24, 4), { label: 'PHASE' });
    const pc = h.workspace.placeComponent('seq_pc_8', pt(52, 4), { label: 'PC' });
    const rom = h.workspace.placeComponent('mem_rw_64k', pt(68, 4), {
      label: 'PROG_ROM',
      params: {
        readOnly: true,
        initialChunks: [{ offset: 0, dataB64: encodeBase64(program) }],
      },
    });
    const ir = h.workspace.placeComponent('seq_reg_8', pt(86, 13), { label: 'IR' });
    const dec = h.workspace.placeComponent('dec_2to4', pt(104, 18), { label: 'IDEC' });
    const rfWeOr = h.workspace.placeComponent('gate_or', pt(116, 18), { label: 'RF_WE' });
    const muxSel1And = h.workspace.placeComponent('gate_and', pt(118, 28), { label: 'LOAD_CONST' });

    const wbMux = h.workspace.placeComponent('mux_4to1_8', pt(22, 54), { label: 'WB_MUX' });
    const rf = h.workspace.placeComponent('seq_regfile_4x8', pt(44, 68), { label: 'REGFILE' });
    const alu = h.workspace.placeComponent('arith_alu_8', pt(66, 68), { label: 'ALU' });
    const flags = h.workspace.placeComponent('seq_reg_4', pt(84, 81), { label: 'FLAGS' });

    const outReg = h.workspace.placeComponent('seq_reg_8', pt(66, 96), { label: 'OUT_REG' });
    const dispEnFf = h.workspace.placeComponent('ff_d', pt(80, 112), { label: 'DISP_EN_FF' });
    const dispClkAnd = h.workspace.placeComponent('gate_and', pt(88, 112), { label: 'DISP_CLK' });
    const asciiDisp = h.workspace.placeComponent('io_ascii_display', pt(98, 96), {
      label: 'TTY_OUT',
    });

    const haltReg = h.workspace.placeComponent('seq_reg_4', pt(24, 112), { label: 'HALT_LATCH' });
    const haltNot = h.workspace.placeComponent('gate_not', pt(32, 118), { label: 'NOT_HALT' });
    const pcIncAnd = h.workspace.placeComponent('gate_and', pt(46, 13), { label: 'PC_INC_EN' });

    expect(
      clk &&
        vcc &&
        keyIn &&
        ring &&
        pc &&
        rom &&
        ir &&
        dec &&
        rfWeOr &&
        muxSel1And &&
        wbMux &&
        rf &&
        alu &&
        flags &&
        outReg &&
        dispEnFf &&
        dispClkAnd &&
        asciiDisp &&
        haltReg &&
        haltNot &&
        pcIncAnd,
    ).toBeTruthy();
    if (
      !clk ||
      !vcc ||
      !keyIn ||
      !ring ||
      !pc ||
      !rom ||
      !ir ||
      !dec ||
      !rfWeOr ||
      !muxSel1And ||
      !wbMux ||
      !rf ||
      !alu ||
      !flags ||
      !outReg ||
      !dispEnFf ||
      !dispClkAnd ||
      !asciiDisp ||
      !haltReg ||
      !haltNot ||
      !pcIncAnd
    ) {
      return;
    }

    const placeTx = (
      fromComp: PlacedComponent,
      fromPin: string,
      txX: number,
      txY: number,
      netName: string,
      midOffsetX = 1,
    ): void => {
      const tx = h.workspace.placeComponent('anno_tunnel', pt(txX, txY), { label: netName });
      if (!tx) throw new Error(`Failed placing TX tunnel ${netName}`);
      wirePinToPin(h, fromComp, fromPin, tx, 'io', midOffsetX);
    };

    const placeRx = (
      toComp: PlacedComponent,
      toPin: string,
      rxX: number,
      rxY: number,
      netName: string,
      midOffsetX = 1,
    ): void => {
      const rx = h.workspace.placeComponent('anno_tunnel', pt(rxX, rxY), { label: netName });
      if (!rx) throw new Error(`Failed placing RX tunnel ${netName}`);
      wirePinToPin(h, rx, 'io', toComp, toPin, midOffsetX);
    };

    // Clock & VCC sources
    placeTx(clk, 'out', 9, 4, 'CLK');
    placeTx(vcc, 'out', 9, 10, 'VCC');

    // Phase ring (24, 4)
    placeRx(ring, 'clk', 18, 4, 'CLK');
    placeRx(ring, 'halt', 18, 7, 'HALT');
    placeTx(ring, 't0', 32, 4, 'T0', 1);
    placeTx(ring, 't1', 36, 7, 'T1', 2);
    placeTx(ring, 't2', 40, 10, 'T2', 3);

    // PC (52, 4) -> ROM (68, 4) -> IR (86, 13) -> IDEC (104, 18)
    placeRx(pcIncAnd, 'a', 40, 12, 'T2');
    placeRx(pcIncAnd, 'b', 40, 15, 'NOT_HALT');
    wirePinToPin(h, pcIncAnd, 'out', pc, 'inc', 1);
    placeRx(pc, 'clk', 46, 17, 'CLK');
    wireBitBus(h, pc, 'q', rom, 'a', 8, 0, 0, 1);
    wireBitBus(h, rom, 'dout', ir, 'd', 8, 0, 0, 1);

    placeRx(ir, 'we', 80, 22, 'T0');
    placeRx(ir, 'clk', 80, 25, 'CLK');
    wirePinToPin(h, ir, 'q6', dec, 'sel0', 1);
    wirePinToPin(h, ir, 'q7', dec, 'sel1', 2);
    placeRx(dec, 'en', 98, 25, 'T1');

    // Export IR[0..5] below IR in empty space (x=98, y=28..43)
    placeTx(ir, 'q0', 98, 28, 'WA0', 1);
    placeTx(ir, 'q1', 98, 31, 'WA1', 2);
    placeTx(ir, 'q2', 98, 34, 'RA0', 3);
    placeTx(ir, 'q3', 98, 37, 'RA1', 4);
    placeTx(ir, 'q4', 98, 40, 'ALU_OP0', 5);
    placeTx(ir, 'q5', 98, 43, 'ALU_OP1', 6);

    // Control decode (dec at 104, 18)
    wirePinToPin(h, dec, 'y0', rfWeOr, 'a', 1);
    wirePinToPin(h, dec, 'y1', rfWeOr, 'b', 2);
    placeTx(rfWeOr, 'out', 124, 18, 'RF_WE', 1);
    placeTx(dec, 'y1', 120, 22, 'OP_ALU', 5);

    wirePinToPin(h, dec, 'y0', muxSel1And, 'a', 4);
    placeRx(muxSel1And, 'b', 113, 30, 'RA0', 1);
    placeTx(muxSel1And, 'out', 124, 28, 'SEL_CONST', 1);

    placeTx(dec, 'y2', 116, 36, 'OP_OUT', 2);
    placeTx(dec, 'y3', 116, 39, 'OP_HALT', 1);

    // Datapath: keyIn (4,54) -> wbMux.a (22,54) -> rf.din (44,68) -> alu (66,68) -> flags (84,81)
    wireBitBus(h, keyIn, 'out', wbMux, 'a', 8, 0, 0, 1);
    placeRx(wbMux, 'c0', 14, 93, 'VCC', 4);
    placeRx(wbMux, 'c1', 14, 96, 'VCC', 5);
    placeRx(wbMux, 'sel0', 14, 99, 'OP_ALU', 6);
    placeRx(wbMux, 'sel1', 14, 102, 'SEL_CONST', 7);

    // ALU out -> wbMux.b via ALU0..ALU7 tunnels (tx at x=84 so midX=73..80 stays strictly left of tx.io)
    for (let bit = 0; bit < 8; bit++) {
      placeTx(alu, `out${bit}`, 84, 52 + bit * 3, `ALU_${bit}`, bit + 1);
      placeRx(wbMux, `b${bit}`, 6, 64 + bit * 3, `ALU_${bit}`, 4 + bit);
    }

    wireBitBus(h, wbMux, 'out', rf, 'din', 8, 0, 0, 1);

    // Register file control inputs via rx tunnels (x=36)
    placeRx(rf, 'wa0', 36, 77, 'WA0', 1);
    placeRx(rf, 'wa1', 36, 80, 'WA1', 2);
    placeRx(rf, 'we', 36, 83, 'RF_WE', 3);
    placeRx(rf, 'ra0', 36, 86, 'RA0', 4);
    placeRx(rf, 'ra1', 36, 89, 'RA1', 5);
    placeRx(rf, 'rb0', 36, 92, 'VCC', 6);
    placeRx(rf, 'clk', 36, 95, 'CLK', 7);

    // RF -> ALU & OUT_REG (route RF.qa -> OUT_REG via QA_0..QA_7 tunnels so zero crossing with alu.op rx)
    wireBitBus(h, rf, 'qa', alu, 'a', 8, 0, 0, 1);
    wireBitBus(h, rf, 'qb', alu, 'b', 8, 0, 0, 2);
    placeRx(alu, 'op0', 61, 87, 'ALU_OP0', 1);
    placeRx(alu, 'op1', 61, 90, 'ALU_OP1', 2);

    // ALU flags -> FLAGS (84, 81)
    wirePinToPin(h, alu, 'zero', flags, 'd0', 1);
    wirePinToPin(h, alu, 'carry', flags, 'd1', 2);
    wirePinToPin(h, alu, 'neg', flags, 'd2', 3);
    wirePinToPin(h, alu, 'ovf', flags, 'd3', 4);
    placeRx(flags, 'we', 78, 87, 'OP_ALU', 1);
    placeRx(flags, 'clk', 78, 90, 'CLK', 2);

    // RF.qa -> OUT_REG (66, 96) via QA_0..QA_7 tunnels
    for (let bit = 0; bit < 8; bit++) {
      placeTx(rf, `qa${bit}`, 62, 40 + bit * 3, `QA_${bit}`, 1 + bit);
      placeRx(outReg, `d${bit}`, 44, 96 + bit * 3, `QA_${bit}`, 9 + bit);
    }
    placeRx(outReg, 'we', 61, 105, 'OP_OUT', 1);
    placeRx(outReg, 'clk', 61, 108, 'CLK', 2);

    // OUT_REG + gated display clock -> asciiDisp (98, 96)
    wireBitBus(h, outReg, 'q', asciiDisp, 'd', 8, 0, 0, 1);
    placeRx(dispEnFf, 'd', 72, 111, 'OP_OUT', 1);
    placeRx(dispEnFf, 'clk', 72, 114, 'CLK', 2);
    placeRx(dispClkAnd, 'a', 82, 108, 'T2', 1);
    wirePinToPin(h, dispEnFf, 'q', dispClkAnd, 'b', 1);
    wirePinToPin(h, dispClkAnd, 'out', asciiDisp, 'clk', 1);

    // HALT latch (24, 112)
    placeRx(haltReg, 'd0', 18, 112, 'VCC', 1);
    placeRx(haltReg, 'we', 18, 117, 'OP_HALT', 2);
    placeRx(haltReg, 'clk', 18, 120, 'CLK', 3);
    placeTx(haltReg, 'q0', 32, 112, 'HALT', 1);
    wirePinToPin(h, haltReg, 'q0', haltNot, 'in', 1);
    placeTx(haltNot, 'out', 38, 118, 'NOT_HALT', 1);

    expect(h.workspace.compileDiagnostics).toEqual([]);
    expect(h.workspace.lastValidNetlist).not.toBeNull();

    // Run 560 ticks (7 instructions * 80 ticks/instr)
    await runWorkerTicksAndPoll(h, 560);
    expect(readAsciiVramString(h, asciiDisp.id)).toBe(`${' '.repeat(23)}FI`);
    expect(readPinBus(h, pc.id, 'q', 8)).toBe(6);
    expect(readPinBus(h, haltReg.id, 'q', 4) & 1).toBe(1);

    // Reset, arm io_ascii_input, type 'A' (0x41), run 560 ticks -> 'A'+3='D', 'D'+3='G' -> "DG"
    await h.workspace.reset();
    h.workspace.selectComponent(keyIn.id);
    h.workspace.armAsciiInput(keyIn.id);
    expect(h.dispatchKeydown({ key: 'A', targetTagName: 'BODY' }).handled).toBe(true);
    await runWorkerTicksAndPoll(h, 560);
    expect(readAsciiVramString(h, asciiDisp.id)).toBe(`${' '.repeat(23)}DG`);

    // Verify Renderer displays TTY text + CPU state readouts cleanly (viewport large enough for whole CPU)
    const { renderer, stage } = await createSampleRenderer(h.workspace, undefined, 4000, 3500);
    activeRenderers.push(renderer);
    renderer.syncState(makeRendererState(h));
    const cpuTexts = collectDisplayTexts(stage);
    expect(cpuTexts).toContain(`${' '.repeat(23)}DG`);
    expect(cpuTexts).toContain('0x06'); // PC frozen at 0x06 (HALT)
  });
});
