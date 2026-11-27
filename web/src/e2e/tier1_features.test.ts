import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AddWiresCommand,
  BUILTIN_CATALOG,
  CommandHistory,
  ComponentIdAllocator,
  DeleteComponentsCommand,
  LED_COLOR_TOKENS,
  MAX_SAFE_COMPONENT_ID,
  MoveComponentsCommand,
  PORT_MARKER_CATALOG,
  PlaceComponentCommand,
  RotateComponentsCommand,
  UpdateComponentPropsCommand,
  asComponentId,
  asGridX,
  asGridY,
  asNodeId,
  asSubcircuitId,
  asWireId,
  buildCustomIcDescriptor,
  compileSchematic,
  createCustomIcRegistry,
  createDuplicateComponentsCommand,
  createEmptyProject,
  createEmptySchematic,
  createPlaceComponentCommand,
  detectCustomIcCycle,
  getAllCatalogDescriptors,
  getComponentDescriptor,
  getComponentPinWorldPositions,
} from '../core';
import {
  LocalStorageProjectStore,
  QuotaExceededStorageError,
  createProjectStorageService,
  loadPreferences,
  savePreferences,
} from '../storage';
import { createWorkspaceStore } from '../ui/state/workspace.svelte';
import { formatFrequencyMilliHz } from '../ui/state/workspaceLogic';
import {
  ARENA_LAYOUT_VERSION,
  ARENA_MAGIC,
  DEFAULT_INITIAL_MAX_NODES,
  DEFAULT_RING_CAPACITY,
  HEADER_OFFSET,
  RING_CONSUMER_OFFSET,
  RING_PRODUCER_OFFSET,
  RING_SLOTS_OFFSET,
  SIM_STATUS_PAUSED,
  SIM_STATUS_RUNNING,
  SimulationClient,
  TELEMETRY_OFFSET,
  U16_LAYOUT_VERSION,
  U32_MAGIC,
  allocateArena,
  validateArenaHeader,
} from '../worker';
import {
  buildClockedBlinkerCircuit,
  buildGateSmokeCircuit,
  buildHalfAdderSubcircuit,
  buildNandSrLatchCircuit,
  buildNestedSubcircuitChain,
  buildOversizedProject,
  makeGridCoords,
} from './circuits';
import { type E2EWorkspaceHarness, createE2EWorkspaceHarness, e2eTestSources } from './harness';
import {
  InMemoryWorkerTransport,
  MemoryIDBFactory,
  MemoryStorage,
  MockRafScheduler,
} from './mocks';

import biomeJsonRaw from '../../biome.json?raw';
import packageJsonRaw from '../../package.json?raw';
import tsconfigJsonRaw from '../../tsconfig.json?raw';
import viteConfigRaw from '../../vite.config.ts?raw';
import mainTsRaw from '../main.ts?raw';
import pixiSchematicRendererRaw from '../renderer/PixiSchematicRenderer.ts?raw';
import appSvelteRaw from '../ui/App.svelte?raw';
import pixiCanvasSvelteRaw from '../ui/components/PixiCanvas.svelte?raw';
import schematicViewportSvelteRaw from '../ui/components/SchematicViewport.svelte?raw';

const uiSvelteSources = import.meta.glob('../ui/**/*.svelte', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const coreSources = import.meta.glob('../core/**/*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const e2eSources = import.meta.glob('./*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const activeHarnesses: E2EWorkspaceHarness[] = [];
const activeClients: SimulationClient[] = [];

async function makeHarness(
  options?: Parameters<typeof createE2EWorkspaceHarness>[0],
): Promise<E2EWorkspaceHarness> {
  const h = await createE2EWorkspaceHarness(options);
  activeHarnesses.push(h);
  return h;
}

afterEach(() => {
  while (activeHarnesses.length > 0) {
    activeHarnesses.pop()?.dispose();
  }
  while (activeClients.length > 0) {
    activeClients.pop()?.dispose();
  }
  vi.unstubAllGlobals();
});

describe('Tier 1: Feature Happy-Path Tests (F1..F17)', () => {
  // ---------------------------------------------------------------------------
  // F1: Frontend Dependencies & Branded IDs
  // ---------------------------------------------------------------------------
  describe('F1: Branded IDs & ComponentIdAllocator', () => {
    it('T1-F1-01: asNodeId accepts 0 and 0xFFFF_FFFF preserving numeric equality', () => {
      const zero = asNodeId(0);
      const maxU32 = asNodeId(0xffff_ffff);
      expect(zero).toBe(0);
      expect(maxU32).toBe(0xffff_ffff);
    });

    it('T1-F1-02: asComponentId accepts 1, 2^32 + 1, and MAX_SAFE_COMPONENT_ID cleanly', () => {
      const one = asComponentId(1);
      const mid = asComponentId(2 ** 32 + 1);
      const max = asComponentId(MAX_SAFE_COMPONENT_ID);
      expect(one).toBe(1);
      expect(mid).toBe(4_294_967_297);
      expect(max).toBe(Number.MAX_SAFE_INTEGER);
    });

    it('T1-F1-03: asWireId, asSubcircuitId, asGridX, and asGridY construct branded values', () => {
      const wId = asWireId('wire-1');
      const sId = asSubcircuitId('ic-1');
      const gx = asGridX(-4);
      const gy = asGridY(12);
      expect(wId).toBe('wire-1');
      expect(sId).toBe('ic-1');
      expect(gx).toBe(-4);
      expect(gy).toBe(12);
    });

    it('T1-F1-04: ComponentIdAllocator.allocate produces strictly monotonic IDs starting at 1', () => {
      const alloc = new ComponentIdAllocator();
      const ids = [alloc.allocate(), alloc.allocate(), alloc.allocate(), alloc.allocate()];
      expect(ids).toEqual([1, 2, 3, 4]);
      expect(new Set(ids).size).toBe(4);
    });

    it('T1-F1-05: ComponentIdAllocator.advancePast sets peekNextRaw to persistedId + 1', () => {
      const alloc = new ComponentIdAllocator();
      alloc.advancePast(asComponentId(42));
      expect(alloc.peekNextRaw()).toBe(43);
      expect(alloc.allocate()).toBe(43);
      expect(alloc.peekNextRaw()).toBe(44);
    });
  });

  // ---------------------------------------------------------------------------
  // F2: Component Catalog
  // ---------------------------------------------------------------------------
  describe('F2: Component Catalog (COMP-001..010, Ports, Custom ICs)', () => {
    it('T1-F2-01: catalog exposes all 6 combinational gates with bitWidth 1 and canonical pins', () => {
      const notDesc = getComponentDescriptor('gate_not');
      expect(notDesc).toBeDefined();
      expect(notDesc?.gridWidth).toBe(2);
      expect(notDesc?.gridHeight).toBe(2);
      expect(notDesc?.inputs.map((p) => [p.name, p.bitWidth])).toEqual([['in', 1]]);
      expect(notDesc?.outputs.map((p) => [p.name, p.bitWidth])).toEqual([['out', 1]]);

      for (const id of ['gate_and', 'gate_nand', 'gate_or', 'gate_nor', 'gate_xor'] as const) {
        const desc = getComponentDescriptor(id);
        expect(desc).toBeDefined();
        expect(desc?.category).toBe('Logic Gates');
        expect(desc?.gridWidth).toBe(3);
        expect(desc?.gridHeight).toBe(2);
        expect(desc?.inputs.map((p) => [p.name, p.bitWidth, p.localX, p.localY])).toEqual([
          ['a', 1, 0, 0],
          ['b', 1, 0, 2],
        ]);
        expect(desc?.outputs.map((p) => [p.name, p.bitWidth, p.localX, p.localY])).toEqual([
          ['out', 1, 3, 1],
        ]);
      }
    });

    it('T1-F2-02: catalog exposes io_button, io_switch, and io_clock with normative defaults', () => {
      const btn = getComponentDescriptor('io_button');
      const sw = getComponentDescriptor('io_switch');
      const clk = getComponentDescriptor('io_clock');
      expect(btn?.inputs).toHaveLength(0);
      expect(btn?.outputs.map((p) => p.name)).toEqual(['out']);
      expect(btn?.gridWidth).toBe(2);
      expect(btn?.gridHeight).toBe(2);
      expect(btn?.hasInnerActuator).toBe(true);

      expect(sw?.defaultParams).toEqual({ defaultState: 0 });
      expect(sw?.hasInnerActuator).toBe(true);

      expect(clk?.defaultParams).toEqual({ halfPeriodTicks: 10 });
      expect(clk?.hasInnerActuator).toBe(false);
    });

    it('T1-F2-03: catalog exposes io_led and all 4 COMP-010 LED color hex token pairs', () => {
      const led = getComponentDescriptor('io_led');
      expect(led?.inputs.map((p) => p.name)).toEqual(['in']);
      expect(led?.outputs).toHaveLength(0);
      expect(led?.gridWidth).toBe(2);
      expect(led?.gridHeight).toBe(2);
      expect(led?.defaultParams).toEqual({ color: 'red' });

      expect(LED_COLOR_TOKENS).toEqual({
        red: { lit: '#FF2E4C', unlit: '#3D1018' },
        green: { lit: '#22FF66', unlit: '#0E3B1D' },
        yellow: { lit: '#FFD426', unlit: '#3D330D' },
        blue: { lit: '#2EA8FF', unlit: '#0E2A40' },
      });
    });

    it('T1-F2-04: catalog exposes port_input and port_output under Subcircuit Ports', () => {
      const pIn = PORT_MARKER_CATALOG.find((d) => d.typeId === 'port_input');
      const pOut = PORT_MARKER_CATALOG.find((d) => d.typeId === 'port_output');
      expect(pIn?.category).toBe('Subcircuit Ports');
      expect(pIn?.outputs[0]?.bitWidth).toBe(1);
      expect(pIn?.isPortMarker).toBe(true);
      expect(pOut?.category).toBe('Subcircuit Ports');
      expect(pOut?.inputs[0]?.bitWidth).toBe(1);
      expect(pOut?.isPortMarker).toBe(true);
    });

    it('T1-F2-05: buildCustomIcDescriptor creates 4xN custom descriptor with West inputs and East outputs', () => {
      const alloc = new ComponentIdAllocator();
      const { definition } = buildHalfAdderSubcircuit(alloc);
      const desc = buildCustomIcDescriptor(definition);
      expect(desc.typeId).toBe('custom_half_adder');
      expect(desc.category).toBe('Custom ICs');
      expect(desc.gridWidth).toBe(4);
      expect(desc.gridHeight).toBe(3); // max(2, max(2, 2) + 1)
      expect(desc.inputs.map((p) => [p.name, p.localX, p.localY])).toEqual([
        ['a', 0, 1],
        ['b', 0, 2],
      ]);
      expect(desc.outputs.map((p) => [p.name, p.localX, p.localY])).toEqual([
        ['sum', 4, 1],
        ['cout', 4, 2],
      ]);
    });
  });

  // ---------------------------------------------------------------------------
  // F3: Schematic Model & Undo/Redo
  // ---------------------------------------------------------------------------
  describe('F3: Schematic Model & CommandHistory Undo/Redo', () => {
    it('T1-F3-01: PlaceComponentCommand adds PlacedComponent and marks undo available', () => {
      const alloc = new ComponentIdAllocator();
      const history = new CommandHistory();
      const project = createEmptyProject('p1', 'Test');
      const cmd = createPlaceComponentCommand(alloc, {
        typeId: 'gate_not',
        ...makeGridCoords(4, 6),
      });
      expect(cmd.name).toBe('PlaceComponent');

      const next = history.execute(cmd, project);
      expect(history.canUndo).toBe(true);
      expect(next.schematic.components).toHaveLength(1);
      expect(next.schematic.components[0]).toMatchObject({
        id: 1,
        typeId: 'gate_not',
        x: 4,
        y: 6,
        rotation: 0,
        label: '',
        params: {},
      });
    });

    it('T1-F3-02: MoveComponentsCommand and RotateComponentsCommand invert accurately on undo/redo', () => {
      const alloc = new ComponentIdAllocator();
      const history = new CommandHistory();
      let project = createEmptyProject('p1', 'Test');
      const id = alloc.allocate();
      project = history.execute(
        new PlaceComponentCommand({
          id,
          typeId: 'gate_and',
          ...makeGridCoords(2, 2),
          rotation: 0,
          label: 'U1',
          params: {},
        }),
        project,
      );

      project = history.execute(new MoveComponentsCommand([id], 4, -2), project);
      expect(project.schematic.components[0]?.x).toBe(6);
      expect(project.schematic.components[0]?.y).toBe(0);

      for (const expectedRot of [90, 180, 270, 0] as const) {
        project = history.execute(new RotateComponentsCommand([id], 90), project);
        expect(project.schematic.components[0]?.rotation).toBe(expectedRot);
      }

      // Undo back to 270 -> 180 -> 90 -> 0 -> pre-move (2, 2)
      for (const expectedRot of [270, 180, 90, 0] as const) {
        const undone = history.undo(project);
        expect(undone).not.toBeNull();
        if (undone !== null) project = undone;
        expect(project.schematic.components[0]?.rotation).toBe(expectedRot);
      }
      const undoneMove = history.undo(project);
      expect(undoneMove?.schematic.components[0]?.x).toBe(2);
      expect(undoneMove?.schematic.components[0]?.y).toBe(2);
      if (undoneMove !== null) project = undoneMove;

      const redoneMove = history.redo(project);
      expect(redoneMove?.schematic.components[0]?.x).toBe(6);
      expect(redoneMove?.schematic.components[0]?.y).toBe(0);
    });

    it('T1-F3-03: DuplicateComponentsCommand allocates fresh ComponentIds preserving metadata', () => {
      const alloc = new ComponentIdAllocator();
      const history = new CommandHistory();
      let project = createEmptyProject('p1', 'DupTest');
      const id = alloc.allocate();
      project = history.execute(
        new PlaceComponentCommand({
          id,
          typeId: 'io_clock',
          ...makeGridCoords(2, 4),
          rotation: 90,
          label: 'CLK0',
          params: { halfPeriodTicks: 25 },
        }),
        project,
      );

      let wireSeq = 1;
      const dupCmd = createDuplicateComponentsCommand(project.schematic, [id], alloc, () =>
        asWireId(`dup_w${wireSeq++}`),
      );
      expect(dupCmd.name).toBe('DuplicateComponents');
      project = history.execute(dupCmd, project);
      expect(project.schematic.components).toHaveLength(2);
      const copy = project.schematic.components[1];
      expect(copy?.id).not.toBe(id);
      expect(copy?.typeId).toBe('io_clock');
      expect(copy?.rotation).toBe(90);
      expect(copy?.label).toBe('CLK0');
      expect(copy?.params).toEqual({ halfPeriodTicks: 25 });
      expect(copy?.x).toBe(4);
      expect(copy?.y).toBe(6);
    });

    it('T1-F3-04: DeleteComponentsCommand removes components/wires and undo restores exact ComponentId', () => {
      const alloc = new ComponentIdAllocator();
      const history = new CommandHistory();
      let project = createEmptyProject('p1', 'DelTest');
      const swId = alloc.allocate();
      const ledId = alloc.allocate();
      project = history.execute(
        new PlaceComponentCommand({
          id: swId,
          typeId: 'io_switch',
          ...makeGridCoords(0, 0),
          rotation: 0,
          label: 'SW',
          params: { defaultState: 1 },
        }),
        project,
      );
      project = history.execute(
        new PlaceComponentCommand({
          id: ledId,
          typeId: 'io_led',
          ...makeGridCoords(4, 0),
          rotation: 0,
          label: 'LED',
          params: { color: 'blue' },
        }),
        project,
      );
      project = history.execute(
        new AddWiresCommand([
          {
            id: asWireId('w1'),
            x1: asGridX(2),
            y1: asGridY(1),
            x2: asGridX(4),
            y2: asGridY(1),
            bitWidth: 1,
          },
        ]),
        project,
      );

      project = history.execute(new DeleteComponentsCommand([ledId], [asWireId('w1')]), project);
      expect(project.schematic.components).toHaveLength(1);
      expect(project.schematic.wires).toHaveLength(0);

      const restored = history.undo(project);
      expect(restored).not.toBeNull();
      expect(restored?.schematic.components).toHaveLength(2);
      expect(restored?.schematic.components[1]?.id).toBe(ledId);
      expect(restored?.schematic.wires).toHaveLength(1);

      if (restored !== null) {
        const redone = history.redo(restored);
        expect(redone?.schematic.components).toHaveLength(1);
        expect(redone?.schematic.wires).toHaveLength(0);
      }
    });

    it('T1-F3-05: UpdateComponentPropsCommand updates label and params with full undo/redo', () => {
      const alloc = new ComponentIdAllocator();
      const history = new CommandHistory(10);
      let project = createEmptyProject('p1', 'PropsTest');
      const clkId = alloc.allocate();
      project = history.execute(
        new PlaceComponentCommand({
          id: clkId,
          typeId: 'io_clock',
          ...makeGridCoords(0, 0),
          rotation: 0,
          label: 'OLD',
          params: { halfPeriodTicks: 10 },
        }),
        project,
      );

      project = history.execute(
        new UpdateComponentPropsCommand(clkId, {
          label: 'SYS_CLK',
          params: { halfPeriodTicks: 4 },
        }),
        project,
      );
      expect(project.schematic.components[0]?.label).toBe('SYS_CLK');
      expect(project.schematic.components[0]?.params).toEqual({ halfPeriodTicks: 4 });

      const undone = history.undo(project);
      expect(undone?.schematic.components[0]?.label).toBe('OLD');
      expect(undone?.schematic.components[0]?.params).toEqual({ halfPeriodTicks: 10 });
      if (undone !== null) {
        const redone = history.redo(undone);
        expect(redone?.schematic.components[0]?.label).toBe('SYS_CLK');
        expect(redone?.schematic.components[0]?.params).toEqual({ halfPeriodTicks: 4 });
      }
    });
  });

  // ---------------------------------------------------------------------------
  // F4: Netlist Schema, Compiler & IC Validation
  // ---------------------------------------------------------------------------
  describe('F4: Netlist Compiler & Subcircuit Flattening', () => {
    it('T1-F4-01: compiling empty SchematicDocument returns valid empty FlattenedNetlist', () => {
      const empty = createEmptySchematic();
      const result = compileSchematic(empty, { netlistGeneration: 1 });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.netlist).toEqual({
          schemaVersion: 1,
          netlistGeneration: 1,
          nodeCount: 0,
          components: [],
        });
        expect('customSubcircuits' in result.netlist).toBe(false);
        expect(result.primitiveCount).toBe(0);
      }
    });

    it('T1-F4-02: compiler assigns contiguous NodeIds 0..nodeCount-1 and strips UI metadata', () => {
      const alloc = new ComponentIdAllocator();
      const { schematic } = buildGateSmokeCircuit(alloc);
      const result = compileSchematic(schematic, { netlistGeneration: 2 });
      expect(result.ok).toBe(true);
      if (result.ok) {
        const usedNodes = new Set<number>();
        for (const comp of result.netlist.components) {
          expect('x' in comp).toBe(false);
          expect('y' in comp).toBe(false);
          expect('rotation' in comp).toBe(false);
          expect('label' in comp).toBe(false);
          if (comp.typeId === 'io_led') {
            expect('color' in comp.params).toBe(false);
          }
          for (const pin of [...Object.values(comp.inputs), ...Object.values(comp.outputs)]) {
            expect(pin.bitWidth).toBe(1);
            for (const n of pin.nodes) {
              usedNodes.add(n);
              expect(n).toBeGreaterThanOrEqual(0);
              expect(n).toBeLessThan(result.netlist.nodeCount);
            }
          }
        }
        expect(usedNodes.size).toBe(result.netlist.nodeCount);
      }
    });

    it('T1-F4-03: port markers are stripped from netlist and sorted Y asc then X asc', () => {
      const alloc = new ComponentIdAllocator();
      const { schematic } = buildHalfAdderSubcircuit(alloc);
      const result = compileSchematic(schematic, { netlistGeneration: 1 });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.netlist.components).toHaveLength(2); // only XOR and AND
        expect(result.ports.map((p) => [p.direction, p.name, p.y])).toEqual([
          ['input', 'a', 2],
          ['output', 'sum', 2],
          ['input', 'b', 6],
          ['output', 'cout', 8],
        ]);
      }
    });

    it('T1-F4-04: subcircuit flattening expands custom ICs with path-interned ComponentIds', () => {
      const alloc = new ComponentIdAllocator();
      const { project, customIcs } = buildNestedSubcircuitChain(alloc);
      const registry = createCustomIcRegistry(customIcs.values());
      const internedPaths = new Map<string, ReturnType<typeof asComponentId>>();

      const first = compileSchematic(project.schematic, {
        netlistGeneration: 1,
        customIcs: registry,
        allocator: alloc,
        internedPaths,
      });
      const second = compileSchematic(project.schematic, {
        netlistGeneration: 2,
        customIcs: registry,
        allocator: alloc,
        internedPaths,
      });

      expect(first.ok).toBe(true);
      expect(second.ok).toBe(true);
      if (first.ok && second.ok) {
        expect(first.netlist.components.map((c) => c.id)).toEqual(
          second.netlist.components.map((c) => c.id),
        );
        expect(internedPaths.size).toBeGreaterThanOrEqual(2);
      }
    });

    it('T1-F4-05: acyclic multi-level IC hierarchy passes cycle check and sums leaf primitives', () => {
      const alloc = new ComponentIdAllocator();
      const { project, customIcs } = buildNestedSubcircuitChain(alloc);
      const registry = createCustomIcRegistry(customIcs.values());
      expect(detectCustomIcCycle(registry, project.schematic)).toBeNull();

      const res = compileSchematic(project.schematic, {
        netlistGeneration: 1,
        customIcs: registry,
        allocator: alloc,
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        // Root has io_switch + custom_ic_outer (2x custom_ic_inner => 2x gate_not) + io_led = 4
        expect(res.primitiveCount).toBe(4);
        expect(res.netlist.components).toHaveLength(4);
      }
    });
  });

  // ---------------------------------------------------------------------------
  // F5: Worker, SAB Arena & Mock Engine
  // ---------------------------------------------------------------------------
  describe('F5: Worker, SAB Arena & MockSimEngine', () => {
    it('T1-F5-01: allocateArena initializes 64-byte-aligned sections with MAGIC and VERSION 1', () => {
      const { sab, layout } = allocateArena({
        arenaGeneration: 1,
        maxNodes: 64,
        ringCapacity: 64,
      });
      expect(HEADER_OFFSET % 64).toBe(0);
      expect(TELEMETRY_OFFSET % 64).toBe(0);
      expect(RING_PRODUCER_OFFSET % 64).toBe(0);
      expect(RING_CONSUMER_OFFSET % 64).toBe(0);
      expect(RING_SLOTS_OFFSET % 64).toBe(0);
      expect(layout.ringSlotsOffset % 64).toBe(0);
      expect(layout.nodeStatesOffset % 64).toBe(0);
      expect(layout.vramDirOffset % 64).toBe(0);
      expect(layout.vramPoolOffset % 64).toBe(0);

      const u32 = new Uint32Array(sab);
      const u16 = new Uint16Array(sab);
      expect(u32[U32_MAGIC]).toBe(ARENA_MAGIC);
      expect(u16[U16_LAYOUT_VERSION]).toBe(ARENA_LAYOUT_VERSION);
      const validated = validateArenaHeader(sab);
      expect(validated.maxNodes).toBe(64);
      expect(validated.ringCapacity).toBe(64);
    });

    it('T1-F5-02: SimulationClient.init with crossOriginIsolated connects WorkerReady and loads netlist', async () => {
      vi.stubGlobal('crossOriginIsolated', true);
      vi.stubGlobal('isSecureContext', true);
      const transport = new InMemoryWorkerTransport();
      const client = new SimulationClient({
        workerFactory: () => transport,
        initialMaxNodes: 64,
        ringCapacity: 64,
      });
      activeClients.push(client);

      await client.init();
      expect(client.mode).toBe('worker-sab');

      const alloc = new ComponentIdAllocator();
      const { schematic } = buildGateSmokeCircuit(alloc);
      const compiled = compileSchematic(schematic, { netlistGeneration: 1 });
      expect(compiled.ok).toBe(true);
      if (compiled.ok) {
        await client.loadNetlist(compiled.netlist, 'coldReset');
        const tel = client.readTelemetry();
        expect(tel.appliedNetlistGen).toBe(1);
        expect(tel.activeNodeCount).toBe(compiled.netlist.nodeCount);
      }
    });

    it('T1-F5-03: all 6 primitive gates satisfy exact truth tables with 1-tick propagation', async () => {
      vi.stubGlobal('crossOriginIsolated', true);
      vi.stubGlobal('isSecureContext', true);
      const transport = new InMemoryWorkerTransport();
      const client = new SimulationClient({
        workerFactory: () => transport,
        initialMaxNodes: 64,
        ringCapacity: 64,
      });
      activeClients.push(client);
      await client.init();

      const alloc = new ComponentIdAllocator();
      const { schematic } = buildGateSmokeCircuit(alloc);
      const compiled = compileSchematic(schematic, { netlistGeneration: 1 });
      expect(compiled.ok).toBe(true);
      if (!compiled.ok) return;

      await client.loadNetlist(compiled.netlist, 'coldReset');

      const swA = schematic.components.find((c) => c.label === 'A');
      const swB = schematic.components.find((c) => c.label === 'B');
      const notA = schematic.components.find((c) => c.label === 'NOT_A');
      const andG = schematic.components.find((c) => c.label === 'AND_AB');
      const nandG = schematic.components.find((c) => c.label === 'NAND_AB');
      const orG = schematic.components.find((c) => c.label === 'OR_AB');
      const norG = schematic.components.find((c) => c.label === 'NOR_AB');
      const xorG = schematic.components.find((c) => c.label === 'XOR_AB');
      expect(swA && swB && notA && andG && nandG && orG && norG && xorG).toBeTruthy();
      if (!swA || !swB || !notA || !andG || !nandG || !orG || !norG || !xorG) return;

      const outNode = (id: typeof swA.id) => {
        const node = compiled.componentNodes.get(id)?.out;
        expect(node).toBeDefined();
        return node as NonNullable<typeof node>;
      };

      const truthTable: readonly [0 | 1, 0 | 1][] = [
        [0, 0],
        [0, 1],
        [1, 0],
        [1, 1],
      ];

      for (const [a, b] of truthTable) {
        client.pokeInput(swA.id, 'switch', a);
        client.pokeInput(swB.id, 'switch', b);
        await client.stepTick();
        expect(client.readNodeState(outNode(notA.id))).toBe(a === 0 ? 1 : 0);
        expect(client.readNodeState(outNode(andG.id))).toBe(a & b);
        expect(client.readNodeState(outNode(nandG.id))).toBe((a & b) ^ 1);
        expect(client.readNodeState(outNode(orG.id))).toBe(a | b);
        expect(client.readNodeState(outNode(norG.id))).toBe((a | b) ^ 1);
        expect(client.readNodeState(outNode(xorG.id))).toBe(a ^ b);
      }
    });

    it('T1-F5-04: button and switch pokes update out at 0-delay while paused; gates propagate on stepTick', async () => {
      const h = await makeHarness();
      const btn = h.workspace.placeComponent('io_button', { x: 0, y: 0 });
      const sw = h.workspace.placeComponent('io_switch', { x: 0, y: 4 });
      const andG = h.workspace.placeComponent('gate_and', { x: 6, y: 1 });
      expect(btn && sw && andG).toBeTruthy();
      if (!btn || !sw || !andG) return;

      const btnOut = getComponentPinWorldPositions(btn)[0];
      const swOut = getComponentPinWorldPositions(sw)[0];
      const andPins = getComponentPinWorldPositions(andG);
      const andA = andPins.find((p) => p.name === 'a');
      const andB = andPins.find((p) => p.name === 'b');
      if (!btnOut || !swOut || !andA || !andB) return;

      h.workspace.addWires([
        { id: asWireId('w1'), x1: btnOut.x, y1: btnOut.y, x2: andA.x, y2: andA.y, bitWidth: 1 },
        { id: asWireId('w2'), x1: swOut.x, y1: swOut.y, x2: asGridX(4), y2: swOut.y, bitWidth: 1 },
        {
          id: asWireId('w3'),
          x1: asGridX(4),
          y1: swOut.y,
          x2: asGridX(4),
          y2: andB.y,
          bitWidth: 1,
        },
        { id: asWireId('w4'), x1: asGridX(4), y1: andB.y, x2: andB.x, y2: andB.y, bitWidth: 1 },
      ]);
      await h.workspace.waitForWorkerSync();

      h.workspace.pressButton(btn.id);
      h.workspace.toggleSwitch(sw.id);
      h.simClient.flushPendingPokes();
      // Pause command drains SPSC ring without advancing ticks
      await h.workspace.setRunState(false);

      expect(h.workspace.telemetry.tick).toBe(0n);
      expect(h.workspace.getComponentPinStates(btn.id).out).toBe(1);
      expect(h.workspace.getComponentPinStates(sw.id).out).toBe(1);
      expect(h.workspace.getComponentPinStates(andG.id).out).toBe(0);

      await h.workspace.stepTick();
      expect(h.workspace.telemetry.tick).toBe(1n);
      expect(h.workspace.getComponentPinStates(andG.id).out).toBe(1);
    });

    it('T1-F5-05: io_clock toggles every halfPeriodTicks, supports stepClockEdge, Run/Pause, setTargetHz, and Reset', async () => {
      const h = await makeHarness({ manualStepping: true });
      const clk = h.workspace.placeComponent(
        'io_clock',
        { x: 0, y: 0 },
        { params: { halfPeriodTicks: 5 } },
      );
      expect(clk).not.toBeNull();
      if (!clk) return;
      await h.workspace.waitForWorkerSync();

      expect(h.workspace.getComponentPinStates(clk.id).out).toBe(0);
      await h.workspace.stepClockEdge();
      expect(h.workspace.telemetry.tick).toBe(5n);
      expect(h.workspace.getComponentPinStates(clk.id).out).toBe(1);

      await h.workspace.setTargetHz(100);
      expect(h.workspace.telemetry.targetMilliHz).toBe(100_000n);

      await h.workspace.setRunState(true);
      expect(h.workspace.simStatus).toBe(SIM_STATUS_RUNNING);
      h.workerTransport.stepScheduledSlice(100);
      await h.workspace.setRunState(false);
      expect(h.workspace.simStatus).toBe(SIM_STATUS_PAUSED);

      await h.workspace.reset();
      expect(h.workspace.telemetry.tick).toBe(0n);
      expect(h.workspace.getComponentPinStates(clk.id).out).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------
  // F6: Dual Persistence & Preferences
  // ---------------------------------------------------------------------------
  describe('F6: Dual Persistence & UIPreferences', () => {
    it('T1-F6-01: ProjectStorageService saves and loads ProjectRecord identically via IndexedDB', async () => {
      const storage = new MemoryStorage();
      const idb = new MemoryIDBFactory();
      const svc = createProjectStorageService({ localStorage: storage, idbFactory: idb });
      const project = createEmptyProject('idb-proj-1', 'IDB Circuit');
      const res = await svc.saveProject(project, 'indexeddb');
      expect(res.ok).toBe(true);

      const loaded = await svc.loadProject('idb-proj-1', 'indexeddb');
      expect(loaded?.id).toBe('idb-proj-1');
      expect(loaded?.title).toBe('IDB Circuit');
      expect(loaded?.backend).toBe('indexeddb');
      svc.close();
    });

    it('T1-F6-02: ProjectStorageService saves and loads ProjectRecord identically via localStorage', async () => {
      const storage = new MemoryStorage();
      const idb = new MemoryIDBFactory();
      const svc = createProjectStorageService({ localStorage: storage, idbFactory: idb });
      const project = createEmptyProject('ls-proj-1', 'LS Circuit');
      const res = await svc.saveProject(project, 'localstorage');
      expect(res.ok).toBe(true);

      const loaded = await svc.loadProject('ls-proj-1', 'localstorage');
      expect(loaded?.id).toBe('ls-proj-1');
      expect(loaded?.title).toBe('LS Circuit');
      expect(loaded?.backend).toBe('localstorage');
      svc.close();
    });

    it('T1-F6-03: listProjects merges summaries across both IndexedDB and localStorage', async () => {
      const storage = new MemoryStorage();
      const idb = new MemoryIDBFactory();
      const svc = createProjectStorageService({ localStorage: storage, idbFactory: idb });
      await svc.saveProject(createEmptyProject('p-idb', 'Alpha'), 'indexeddb');
      await svc.saveProject(createEmptyProject('p-ls', 'Beta'), 'localstorage');

      const list = await svc.listProjects();
      expect(list.map((s) => `${s.id}:${s.backend}`).sort()).toEqual([
        'p-idb:indexeddb',
        'p-ls:localstorage',
      ]);
      svc.close();
    });

    it('T1-F6-04: renameProject, duplicateProject, and deleteProject target only the chosen backend', async () => {
      const storage = new MemoryStorage();
      const idb = new MemoryIDBFactory();
      const svc = createProjectStorageService({ localStorage: storage, idbFactory: idb });
      await svc.saveProject(createEmptyProject('p1', 'Original'), 'indexeddb');
      await svc.saveProject(createEmptyProject('p2', 'KeepMe'), 'localstorage');

      const renamed = await svc.renameProject('p1', 'indexeddb', 'Renamed');
      expect(renamed.title).toBe('Renamed');

      const dup = await svc.duplicateProject('p1', 'indexeddb');
      expect(dup.id).not.toBe('p1');
      expect(dup.title).toBe('Renamed (Copy)');

      await svc.deleteProject('p1', 'indexeddb');
      expect(await svc.loadProject('p1', 'indexeddb')).toBeNull();
      expect(await svc.loadProject(dup.id, 'indexeddb')).not.toBeNull();
      expect(await svc.loadProject('p2', 'localstorage')).not.toBeNull();
      svc.close();
    });

    it('T1-F6-05: savePreferences and loadPreferences persist and restore UIPreferences', () => {
      const storage = new MemoryStorage();
      const customPrefs = {
        gridVisible: false,
        snapToGrid: false,
        defaultBackend: 'localstorage' as const,
        paletteCollapsed: true,
        zoomPercent: 175,
      };
      savePreferences(customPrefs, storage);
      const loaded = loadPreferences(storage);
      expect(loaded).toEqual(customPrefs);
    });
  });

  // ---------------------------------------------------------------------------
  // F7: Atomic QuotaExceededError Rollback
  // ---------------------------------------------------------------------------
  describe('F7: Atomic QuotaExceededError Rollback', () => {
    it('T1-F7-01: saving small project within localStorage quota succeeds with byte metrics', async () => {
      const storage = new MemoryStorage({ maxBytes: 32_768 });
      const svc = createProjectStorageService({
        localStorage: storage,
        idbFactory: new MemoryIDBFactory(),
        localStorageLimitBytes: 32_768,
      });
      const res = await svc.saveProject(createEmptyProject('small-1', 'Small'), 'localstorage');
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.payloadBytes).toBeGreaterThan(0);
        expect(res.estimatedUsedBytes).toBeGreaterThan(0);
      }
      svc.close();
    });

    it('T1-F7-02: LocalStorageProjectStore rolls back atomically on QuotaExceededError', () => {
      const storage = new MemoryStorage({ maxBytes: 4_096 });
      const store = new LocalStorageProjectStore({ storage, estimatedLimitBytes: 4_096 });
      store.put(createEmptyProject('safe-1', 'Safe'));
      const beforeSnapshot = storage.snapshot();

      const alloc = new ComponentIdAllocator();
      const oversized = buildOversizedProject(alloc, 8_192);
      expect(() => store.put(oversized)).toThrow(QuotaExceededStorageError);
      expect(storage.snapshot()).toEqual(beforeSnapshot);
      expect(store.get('safe-1')?.title).toBe('Safe');
    });

    it('T1-F7-03: ProjectStorageService.saveProject returns typed QuotaExceededStorageError on overflow', async () => {
      const storage = new MemoryStorage({ maxBytes: 4_096 });
      const svc = createProjectStorageService({
        localStorage: storage,
        idbFactory: new MemoryIDBFactory(),
        localStorageLimitBytes: 4_096,
      });
      const alloc = new ComponentIdAllocator();
      const oversized = buildOversizedProject(alloc, 8_192);
      const res = await svc.saveProject(oversized, 'localstorage');
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toBeInstanceOf(QuotaExceededStorageError);
        expect(res.error.backend).toBe('localstorage');
        expect(res.error.payloadBytes).toBeGreaterThan(4_096);
        expect(res.error.rollbackConfirmed).toBe(true);
      }
      svc.close();
    });

    it('T1-F7-04: importing oversized bundle into localStorage throws QuotaExceededStorageError without corrupting index', async () => {
      const storage = new MemoryStorage({ maxBytes: 4_096 });
      const svc = createProjectStorageService({
        localStorage: storage,
        idbFactory: new MemoryIDBFactory(),
        localStorageLimitBytes: 4_096,
      });
      await svc.saveProject(createEmptyProject('base', 'Base'), 'localstorage');
      const preSnap = storage.snapshot();

      const alloc = new ComponentIdAllocator();
      const big = buildOversizedProject(alloc, 8_192);
      const json = svc.exportBundle(big, () => undefined);
      await expect(svc.importBundleToBackend(json, 'localstorage')).rejects.toThrow(
        QuotaExceededStorageError,
      );
      expect(storage.snapshot()).toEqual(preSnap);
      svc.close();
    });

    it('T1-F7-05: after QuotaExceededStorageError, switching save target to indexeddb succeeds preserving edits', async () => {
      const h = await makeHarness({
        localStorageQuotaBytes: 4_096,
        defaultBackend: 'localstorage',
      });
      const alloc = new ComponentIdAllocator();
      const big = buildOversizedProject(alloc, 8_192);
      for (const comp of big.schematic.components) {
        h.workspace.placeComponent(comp.typeId, { x: comp.x, y: comp.y }, { label: comp.label });
      }
      const savedLs = await h.workspace.saveActiveProject('localstorage');
      expect(savedLs).toBe(false);
      expect(h.workspace.activeModal).toBe('quota-exceeded');

      const switched = await h.workspace.switchAndSaveToIndexedDb();
      expect(switched).toBe(true);
      expect(h.workspace.activeModal).toBe('none');
      expect(h.workspace.activeBackend).toBe('indexeddb');
      expect(h.workspace.isDirty).toBe(false);
      expect(h.workspace.activeProject.schematic.components).toHaveLength(
        big.schematic.components.length,
      );
    });
  });

  // ---------------------------------------------------------------------------
  // F8: Portable .json Bundle Export/Import
  // ---------------------------------------------------------------------------
  describe('F8: Portable .json Bundle Export/Import', () => {
    it('T1-F8-01: exportBundle produces ProjectBundleV1 JSON with root schematic and referenced customIcs', () => {
      const svc = createProjectStorageService({
        localStorage: new MemoryStorage(),
        idbFactory: new MemoryIDBFactory(),
      });
      const alloc = new ComponentIdAllocator();
      const { definition } = buildHalfAdderSubcircuit(alloc);
      const reg = createCustomIcRegistry([definition]);
      const base = createEmptyProject('ha-top', 'Half Adder Host');
      const project = {
        ...base,
        schematic: {
          components: [
            {
              id: alloc.allocate(),
              typeId: definition.typeId,
              ...makeGridCoords(4, 4),
              rotation: 0 as const,
              label: 'HA1',
              params: {},
            },
          ],
          wires: [],
        },
        customIcs: [definition],
      };

      const jsonText = svc.exportBundle(project, (typeId) =>
        reg.get(typeId as typeof definition.typeId),
      );
      const parsed = JSON.parse(jsonText) as {
        format: string;
        schemaVersion: number;
        customIcs: unknown[];
      };
      expect(parsed.format).toBe('circuits-project-bundle');
      expect(parsed.schemaVersion).toBe(1);
      expect(parsed.customIcs).toHaveLength(1);
      svc.close();
    });

    it('T1-F8-02: exportBundle embeds complete transitive closure for nested custom ICs', () => {
      const svc = createProjectStorageService({
        localStorage: new MemoryStorage(),
        idbFactory: new MemoryIDBFactory(),
      });
      const alloc = new ComponentIdAllocator();
      const { project, customIcs } = buildNestedSubcircuitChain(alloc);
      const jsonText = svc.exportBundle(project, (typeId) => customIcs.get(typeId));
      const parsed = JSON.parse(jsonText) as { customIcs: { typeId: string }[] };
      expect(parsed.customIcs.map((ic) => ic.typeId).sort()).toEqual([
        'custom_ic_inner',
        'custom_ic_outer',
      ]);
      svc.close();
    });

    it('T1-F8-03: importBundle restores root schematic and customIcs so project compiles identically', () => {
      const svc = createProjectStorageService({
        localStorage: new MemoryStorage(),
        idbFactory: new MemoryIDBFactory(),
      });
      const alloc = new ComponentIdAllocator();
      const { project, customIcs } = buildNestedSubcircuitChain(alloc);
      const json = svc.exportBundle(project, (id) => customIcs.get(id));
      const imported = svc.importBundle(json);

      const compiled = compileSchematic(imported.schematic, {
        netlistGeneration: 1,
        customIcs: createCustomIcRegistry(imported.customIcs),
      });
      expect(compiled.ok).toBe(true);
      if (compiled.ok) {
        expect(compiled.primitiveCount).toBe(4);
      }
      svc.close();
    });

    it('T1-F8-04: importBundle generates conflict-safe ID and title when colliding with existing projects', () => {
      const svc = createProjectStorageService({
        localStorage: new MemoryStorage(),
        idbFactory: new MemoryIDBFactory(),
      });
      const project = createEmptyProject('proj-dup', 'Counter');
      const json = svc.exportBundle(project, () => undefined);
      const imported = svc.importBundle(json, {
        existingProjectIds: new Set(['proj-dup']),
        existingProjectTitles: new Set(['Counter']),
      });
      expect(imported.id).not.toBe('proj-dup');
      expect(imported.title).toBe('Counter (Imported)');
      svc.close();
    });

    it('T1-F8-05: importBundle handles projects with zero custom ICs cleanly', () => {
      const svc = createProjectStorageService({
        localStorage: new MemoryStorage(),
        idbFactory: new MemoryIDBFactory(),
      });
      const project = createEmptyProject('plain', 'Plain');
      const json = svc.exportBundle(project, () => undefined);
      const imported = svc.importBundle(json);
      expect(imported.customIcs).toEqual([]);
      expect(imported.title).toBe('Plain');
      svc.close();
    });
  });

  // ---------------------------------------------------------------------------
  // F9: Svelte 5 Reactive Model & Reaction Loop
  // ---------------------------------------------------------------------------
  describe('F9: Svelte 5 Reactive Store & WorkspaceLogic Loop', () => {
    it('T1-F9-01: workspaceLogic and workspaceStore initialize, compile Gen 1, and increment revision in node', async () => {
      vi.stubGlobal('crossOriginIsolated', true);
      vi.stubGlobal('isSecureContext', true);
      const transport = new InMemoryWorkerTransport();
      const raf = new MockRafScheduler();
      const simClient = new SimulationClient({
        workerFactory: () => transport,
        initialMaxNodes: 64,
        ringCapacity: 64,
      });
      const store = createWorkspaceStore({
        simClient,
        storageService: createProjectStorageService({
          localStorage: new MemoryStorage(),
          idbFactory: new MemoryIDBFactory(),
        }),
        rafScheduler: raf,
        autoStartPolling: false,
      });
      try {
        await store.init();
        expect(store.netlistGeneration).toBe(1);
        const revBefore = store.revision;
        store.placeComponent('gate_not', { x: 2, y: 2 });
        await store.waitForWorkerSync();
        expect(store.revision).toBeGreaterThan(revBefore);
        expect(store.project.schematic.components).toHaveLength(1);
      } finally {
        store.dispose();
        raf.clear();
        transport.terminate();
      }
    });

    it('T1-F9-02: schematic edit recompiles and uploads LoadNetlist(preserveState) incrementing netlistGeneration', async () => {
      const h = await makeHarness();
      expect(h.workspace.netlistGeneration).toBe(1);
      expect(h.workspace.telemetry.appliedNetlistGen).toBe(1);

      h.workspace.placeComponent('io_switch', { x: 2, y: 2 });
      await h.workspace.waitForWorkerSync();
      expect(h.workspace.netlistGeneration).toBe(2);
      expect(h.workspace.telemetry.appliedNetlistGen).toBe(2);
    });

    it('T1-F9-03: tickFrame polls SAB telemetry and node states into workspace state', async () => {
      const h = await makeHarness();
      const sw = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 0 },
        { params: { defaultState: 1 } },
      );
      expect(sw).not.toBeNull();
      if (!sw) return;
      await h.workspace.waitForWorkerSync();

      await h.simClient.stepTick();
      h.tickFrame(16);
      expect(h.workspace.telemetry.tick).toBe(1n);
      expect(h.workspace.getComponentPinStates(sw.id).out).toBe(1);
    });

    it('T1-F9-04: live edit while Running preserves existing io_switch output and latch state', async () => {
      const alloc = new ComponentIdAllocator();
      const latch = buildNandSrLatchCircuit(alloc);
      const project = {
        ...createEmptyProject('latch-live', 'Latch Live'),
        schematic: latch.schematic,
      };
      const h = await makeHarness({ initialProject: project, manualStepping: true });
      const swS = h.workspace.activeProject.schematic.components.find((c) => c.label === '~S');
      const ledQ = h.workspace.activeProject.schematic.components.find((c) => c.label === 'Q');
      const ledNQ = h.workspace.activeProject.schematic.components.find((c) => c.label === '~Q');
      const auxSw = h.workspace.placeComponent(
        'io_switch',
        { x: 20, y: 12 },
        { label: 'AUX_SW', params: { defaultState: 0 } },
      );
      expect(swS && ledQ && ledNQ && auxSw).toBeTruthy();
      if (!swS || !ledQ || !ledNQ || !auxSw) return;

      await h.workspace.waitForWorkerSync();
      h.workspace.toggleSwitch(auxSw.id); // non-default output 1
      h.workspace.toggleSwitch(swS.id); // ~S = 0, ~R = 1 => Q = 1, ~Q = 0
      await h.workspace.stepTick();
      await h.workspace.stepTick();
      h.workspace.toggleSwitch(swS.id); // ~S = 1, ~R = 1 => hold Q = 1, ~Q = 0

      await h.workspace.setRunState(true);
      h.workerTransport.stepScheduledSlice(20);
      h.tickFrame(20);
      expect(h.workspace.getComponentPinStates(auxSw.id).out).toBe(1);
      expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
      expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);

      // Live edit while running
      h.workspace.placeComponent('io_led', { x: 20, y: 0 }, { label: 'EXTRA' });
      await h.workspace.waitForWorkerSync();
      h.tickFrame(36);
      expect(h.workspace.isRunning).toBe(true);
      expect(h.workspace.telemetry.appliedNetlistGen).toBe(h.workspace.netlistGeneration);
      expect(h.workspace.getComponentPinStates(auxSw.id).out).toBe(1);
      expect(h.workspace.getLedVisualState(ledQ).level).toBe(1);
      expect(h.workspace.getLedVisualState(ledNQ).level).toBe(0);
    });

    it('T1-F9-05: workspace.dispose cancels pending rAF frames and disposes SimulationClient', async () => {
      const h = await makeHarness({ autoStartPolling: true });
      expect(h.raf.pendingCount()).toBe(1);
      h.workspace.dispose();
      expect(h.raf.pendingCount()).toBe(0);
      expect(h.simClient.mode).toBe('uninitialized');
    });
  });

  // ---------------------------------------------------------------------------
  // F10: Top Transport & Telemetry Bar
  // ---------------------------------------------------------------------------
  describe('F10: TopBar Transport, Dirty State & Telemetry', () => {
    it('T1-F10-01: isDirty transitions false -> true on mutation -> false on saveActiveProject', async () => {
      const h = await makeHarness();
      expect(h.workspace.isDirty).toBe(false);
      h.workspace.placeComponent('gate_not', { x: 2, y: 2 });
      expect(h.workspace.isDirty).toBe(true);
      const ok = await h.workspace.saveActiveProject();
      expect(ok).toBe(true);
      expect(h.workspace.isDirty).toBe(false);
    });

    it('T1-F10-02: canUndo and canRedo track command push, undo, and redo', async () => {
      const h = await makeHarness();
      expect(h.workspace.canUndo).toBe(false);
      expect(h.workspace.canRedo).toBe(false);

      h.workspace.placeComponent('gate_and', { x: 2, y: 2 });
      expect(h.workspace.canUndo).toBe(true);
      expect(h.workspace.canRedo).toBe(false);

      h.workspace.undo();
      expect(h.workspace.canUndo).toBe(false);
      expect(h.workspace.canRedo).toBe(true);

      h.workspace.redo();
      expect(h.workspace.canUndo).toBe(true);
      expect(h.workspace.canRedo).toBe(false);
    });

    it('T1-F10-03: toggleRunPause switches SIM_STATUS between Running (2) and Paused (1)', async () => {
      const h = await makeHarness();
      expect(h.workspace.simStatus).toBe(SIM_STATUS_PAUSED);
      await h.workspace.toggleRunPause();
      expect(h.workspace.simStatus).toBe(SIM_STATUS_RUNNING);
      expect(h.workspace.isRunning).toBe(true);

      await h.workspace.toggleRunPause();
      expect(h.workspace.simStatus).toBe(SIM_STATUS_PAUSED);
      expect(h.workspace.isRunning).toBe(false);
    });

    it('T1-F10-04: stepTick, stepClockEdge, and reset execute worker commands cleanly', async () => {
      const h = await makeHarness();
      h.workspace.placeComponent('io_clock', { x: 0, y: 0 }, { params: { halfPeriodTicks: 6 } });
      await h.workspace.waitForWorkerSync();

      await h.workspace.stepTick();
      expect(h.workspace.telemetry.tick).toBe(1n);

      await h.workspace.stepClockEdge();
      expect(h.workspace.telemetry.tick).toBe(6n);

      await h.workspace.reset();
      expect(h.workspace.telemetry.tick).toBe(0n);
      expect(h.workspace.telemetry.achievedMilliHz).toBe(0n);
    });

    it('T1-F10-05: setTargetHz updates targetMilliHz across 1 Hz and 1 MHz and formats units', async () => {
      const h = await makeHarness();
      await h.workspace.setTargetHz(1);
      expect(h.workspace.telemetry.targetMilliHz).toBe(1_000n);
      expect(formatFrequencyMilliHz(h.workspace.telemetry.targetMilliHz)).toBe('1 Hz');

      await h.workspace.setTargetHz(5_000);
      expect(h.workspace.telemetry.targetMilliHz).toBe(5_000_000n);
      expect(formatFrequencyMilliHz(h.workspace.telemetry.targetMilliHz)).toBe('5.00 kHz');

      await h.workspace.setTargetHz(1_000_000);
      expect(h.workspace.telemetry.targetMilliHz).toBe(1_000_000_000n);
      expect(formatFrequencyMilliHz(h.workspace.telemetry.targetMilliHz)).toBe('1.00 MHz');
    });
  });

  // ---------------------------------------------------------------------------
  // F11: Searchable Parts Palette
  // ---------------------------------------------------------------------------
  describe('F11: Searchable Parts Palette', () => {
    it('T1-F11-01: default palette contains all 36 built-in COMP-* parts, 2 port markers, and 2 annotations', async () => {
      const h = await makeHarness();
      const all = getAllCatalogDescriptors(h.workspace.customIcRegistry);
      expect(h.workspace.filteredCatalog).toHaveLength(40);
      expect(all).toHaveLength(40);
      expect(BUILTIN_CATALOG).toHaveLength(36);
      expect(PORT_MARKER_CATALOG).toHaveLength(2);
    });

    it('T1-F11-02: case-insensitive search filters by name, category, and canonical typeId', async () => {
      const h = await makeHarness();
      h.workspace.setPaletteSearchQuery('Push Button');
      expect(h.workspace.filteredCatalog.map((d) => d.typeId)).toEqual(['io_button']);

      h.workspace.setPaletteSearchQuery('logic');
      expect(h.workspace.filteredCatalog).toHaveLength(11);

      h.workspace.setPaletteSearchQuery('GATE_NAND');
      expect(h.workspace.filteredCatalog.map((d) => d.typeId)).toEqual(['gate_nand']);
    });

    it('T1-F11-03: pressing Escape clears non-empty paletteSearchQuery and restores all parts', async () => {
      const h = await makeHarness();
      h.workspace.setPaletteSearchQuery('nand');
      expect(h.workspace.filteredCatalog).toHaveLength(1);

      h.dispatchKeydown({ key: 'Escape', targetTagName: 'INPUT' });
      expect(h.workspace.paletteSearchQuery).toBe('');
      expect(h.workspace.filteredCatalog).toHaveLength(40);
    });

    it('T1-F11-04: toggleArmPlacement arms and disarms armedComponentTypeId cleanly', async () => {
      const h = await makeHarness();
      h.workspace.toggleArmPlacement('gate_xor');
      expect(h.workspace.armedComponentTypeId).toBe('gate_xor');

      h.workspace.toggleArmPlacement('gate_xor');
      expect(h.workspace.armedComponentTypeId).toBeNull();

      h.workspace.armPlacement('io_led');
      expect(h.workspace.armedComponentTypeId).toBe('io_led');
      h.dispatchKeydown({ key: 'Escape', targetTagName: 'BODY' });
      expect(h.workspace.armedComponentTypeId).toBeNull();
    });

    it('T1-F11-05: packaging a custom IC adds custom_* to filteredCatalog under Custom ICs', async () => {
      const alloc = new ComponentIdAllocator();
      const { schematic } = buildHalfAdderSubcircuit(alloc);
      const base = createEmptyProject('pkg', 'Package Host');
      const h = await makeHarness({
        initialProject: { ...base, schematic },
      });

      h.workspace.openPackageIcModal();
      h.workspace.setPackageIcName('Half Adder');
      expect(h.workspace.confirmPackageIc()).toBe(true);

      h.workspace.setPaletteSearchQuery('Custom ICs');
      expect(h.workspace.filteredCatalog.map((d) => d.typeId)).toEqual(['custom_half_adder']);
      const placed = h.workspace.placeComponent('custom_half_adder', { x: 20, y: 20 });
      expect(placed?.typeId).toBe('custom_half_adder');
    });
  });

  // ---------------------------------------------------------------------------
  // F12: Central Viewport & CanvasPlaceholderList
  // ---------------------------------------------------------------------------
  describe('F12: Central Viewport & CanvasPlaceholderList Controller', () => {
    it('T1-F12-01: placing an armed component appends it with ComponentId, grid coords, and ghostRotation', async () => {
      const h = await makeHarness();
      h.workspace.armPlacement('gate_or');
      h.workspace.setGhostRotation(90);
      const placed = h.workspace.placeComponent(h.workspace.armedComponentTypeId ?? 'gate_or');
      expect(placed).not.toBeNull();
      expect(placed?.id).toBe(1);
      expect(placed?.rotation).toBe(90);
      expect(h.workspace.activeProject.schematic.components).toHaveLength(1);
    });

    it('T1-F12-02: ToolMode switches select (V), wire (W), pan (Space), and cycles rotation (R)', async () => {
      const h = await makeHarness();
      expect(h.workspace.effectiveToolMode).toBe('select');
      h.dispatchKeydown({ key: 'w', targetTagName: 'BODY' });
      expect(h.workspace.toolMode).toBe('wire');
      h.dispatchKeydown({ key: 'v', targetTagName: 'BODY' });
      expect(h.workspace.toolMode).toBe('select');

      h.dispatchKeydown({ key: ' ', code: 'Space', targetTagName: 'BODY' });
      expect(h.workspace.isSpacePanning).toBe(true);
      expect(h.workspace.effectiveToolMode).toBe('pan');
      h.workspace.handleKeyUp({ key: ' ', code: 'Space', targetTagName: 'BODY' });
      expect(h.workspace.effectiveToolMode).toBe('select');

      h.dispatchKeydown({ key: 'r', targetTagName: 'BODY' });
      expect(h.workspace.ghostRotation).toBe(90);
    });

    it('T1-F12-03: ViewportHud actions toggle grid, snap, zoom, Fit/resetZoom, and persist preferences', async () => {
      const h = await makeHarness();
      h.workspace.toggleGridVisible();
      h.workspace.toggleSnapToGrid();
      h.workspace.setZoomPercent(200);
      expect(h.workspace.preferences.gridVisible).toBe(false);
      expect(h.workspace.preferences.snapToGrid).toBe(false);
      expect(h.workspace.preferences.zoomPercent).toBe(200);

      h.workspace.resetZoom();
      expect(h.workspace.preferences.zoomPercent).toBe(100);
      expect(loadPreferences(h.storage).gridVisible).toBe(false);
    });

    it('T1-F12-04: live io_button press/release and io_switch toggle update 0/1 pin states', async () => {
      const h = await makeHarness();
      const btn = h.workspace.placeComponent('io_button', { x: 0, y: 0 });
      const sw = h.workspace.placeComponent('io_switch', { x: 0, y: 4 });
      expect(btn && sw).toBeTruthy();
      if (!btn || !sw) return;
      await h.workspace.waitForWorkerSync();

      h.workspace.pressButton(btn.id);
      expect(h.workspace.heldButtons.has(btn.id)).toBe(true);
      h.workspace.toggleSwitch(sw.id);
      await h.workspace.setRunState(false); // drain SPSC ring
      expect(h.workspace.getComponentPinStates(btn.id).out).toBe(1);
      expect(h.workspace.getComponentPinStates(sw.id).out).toBe(1);

      h.workspace.releaseButton(btn.id);
      await h.workspace.setRunState(false);
      expect(h.workspace.heldButtons.has(btn.id)).toBe(false);
      expect(h.workspace.getComponentPinStates(btn.id).out).toBe(0);
    });

    it('T1-F12-05: live io_led and io_clock reflect SAB node_states and COMP-010 hex tokens', async () => {
      const h = await makeHarness();
      const sw = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 0 },
        { params: { defaultState: 0 } },
      );
      const led = h.workspace.placeComponent(
        'io_led',
        { x: 4, y: 0 },
        { params: { color: 'red' } },
      );
      const clk = h.workspace.placeComponent(
        'io_clock',
        { x: 0, y: 4 },
        { params: { halfPeriodTicks: 2 } },
      );
      expect(sw && led && clk).toBeTruthy();
      if (!sw || !led || !clk) return;
      const swOut = getComponentPinWorldPositions(sw)[0];
      const ledIn = getComponentPinWorldPositions(led)[0];
      if (!swOut || !ledIn) return;
      h.workspace.addWires([
        { id: asWireId('w-led'), x1: swOut.x, y1: swOut.y, x2: ledIn.x, y2: ledIn.y, bitWidth: 1 },
      ]);
      await h.workspace.waitForWorkerSync();

      expect(h.workspace.getLedVisualState(led)).toEqual({
        level: 0,
        color: 'red',
        hex: '#3D1018',
      });

      h.workspace.toggleSwitch(sw.id);
      await h.workspace.stepClockEdge();
      expect(h.workspace.getLedVisualState(led)).toEqual({
        level: 1,
        color: 'red',
        hex: '#FF2E4C',
      });
      expect(h.workspace.getComponentPinStates(clk.id).out).toBe(1);
    });
  });

  // ---------------------------------------------------------------------------
  // F13: Contextual 3-Mode Property Inspector
  // ---------------------------------------------------------------------------
  describe('F13: Contextual 3-Mode Property Inspector', () => {
    it('T1-F13-01: Mode A1 (empty) exposes project title, counts, ports, and storage backend pref', async () => {
      const alloc = new ComponentIdAllocator();
      const { schematic } = buildHalfAdderSubcircuit(alloc);
      const h = await makeHarness({
        initialProject: { ...createEmptyProject('a1', 'AdderSpec'), schematic },
      });
      h.workspace.clearSelection();
      expect(h.workspace.inspectorMode).toBe('empty');
      expect(h.workspace.lastValidPrimitiveCount).toBe(2);
      expect(h.workspace.lastValidNetlist?.nodeCount).toBeGreaterThan(0);
      expect(h.workspace.extractedPorts.inputs.map((p) => p.name)).toEqual(['a', 'b']);

      h.workspace.renameProject('AdderV2');
      h.workspace.setPreferredBackend('localstorage');
      expect(h.workspace.activeProject.title).toBe('AdderV2');
      expect(h.workspace.preferences.defaultBackend).toBe('localstorage');
    });

    it('T1-F13-02: Mode A2 (single) exposes identity, label edit, rotation, live pins, duplicate, delete', async () => {
      const h = await makeHarness();
      const g = h.workspace.placeComponent('gate_not', { x: 2, y: 2 });
      expect(g).not.toBeNull();
      if (!g) return;
      await h.workspace.waitForWorkerSync();

      expect(h.workspace.inspectorMode).toBe('single');
      expect(h.workspace.selectedComponents[0]?.id).toBe(g.id);
      h.workspace.updateComponentProps(g.id, { label: 'INV_MAIN', rotation: 180 });
      expect(h.workspace.selectedComponents[0]?.label).toBe('INV_MAIN');
      expect(h.workspace.selectedComponents[0]?.rotation).toBe(180);
      expect(h.workspace.getComponentPinStates(g.id)).toHaveProperty('out');

      const dups = h.workspace.duplicateSelected();
      expect(dups).toHaveLength(1);
      h.workspace.deleteSelected();
      expect(h.workspace.activeProject.schematic.components).toHaveLength(1);
    });

    it('T1-F13-03: Mode A2 edits defaultState on io_switch and halfPeriodTicks on io_clock', async () => {
      const h = await makeHarness();
      const sw = h.workspace.placeComponent('io_switch', { x: 0, y: 0 });
      const clk = h.workspace.placeComponent('io_clock', { x: 4, y: 0 });
      expect(sw && clk).toBeTruthy();
      if (!sw || !clk) return;

      h.workspace.updateComponentProps(sw.id, { params: { defaultState: 1 } });
      expect(h.workspace.activeProject.schematic.components[0]?.params.defaultState).toBe(1);

      for (const preset of [1, 10, 100]) {
        h.workspace.updateComponentProps(clk.id, { params: { halfPeriodTicks: preset } });
        expect(h.workspace.activeProject.schematic.components[1]?.params.halfPeriodTicks).toBe(
          preset,
        );
      }
    });

    it('T1-F13-04: Mode A2 edits io_led color, port_* label, and exposes custom_* metadata', async () => {
      const alloc = new ComponentIdAllocator();
      const { definition } = buildHalfAdderSubcircuit(alloc);
      const base = createEmptyProject('a2-types', 'A2 Types');
      const h = await makeHarness({
        initialProject: { ...base, customIcs: [definition] },
      });

      const led = h.workspace.placeComponent('io_led', { x: 0, y: 0 });
      const portIn = h.workspace.placeComponent('port_input', { x: 4, y: 0 });
      const custom = h.workspace.placeComponent('custom_half_adder', { x: 8, y: 0 });
      expect(led && portIn && custom).toBeTruthy();
      if (!led || !portIn || !custom) return;

      h.workspace.updateComponentProps(led.id, { params: { color: 'blue' } });
      h.workspace.updateComponentProps(portIn.id, { label: 'din' });
      await h.workspace.waitForWorkerSync();

      expect(
        h.workspace.getLedVisualState(h.workspace.activeProject.schematic.components[0] ?? led)
          .color,
      ).toBe('blue');
      expect(h.workspace.activeProject.schematic.components[1]?.label).toBe('din');
      expect(h.workspace.lastValidPrimitiveCount).toBe(3); // 1 LED + 2 gates inside half adder
    });

    it('T1-F13-05: Mode A3 (multi) summarizes selection and runs batch rotate, duplicate, and delete', async () => {
      const h = await makeHarness();
      const a = h.workspace.placeComponent('gate_not', { x: 0, y: 0 });
      const b = h.workspace.placeComponent('gate_and', { x: 4, y: 0 });
      expect(a && b).toBeTruthy();
      if (!a || !b) return;

      h.workspace.selectComponents([a.id, b.id]);
      expect(h.workspace.inspectorMode).toBe('multi');
      expect(h.workspace.selectedComponents).toHaveLength(2);

      h.workspace.rotateSelectedOrGhost(90);
      expect(h.workspace.selectedComponents.map((c) => c.rotation)).toEqual([90, 90]);

      const dups = h.workspace.duplicateSelected();
      expect(dups).toHaveLength(2);
      expect(h.workspace.activeProject.schematic.components).toHaveLength(4);

      h.workspace.deleteSelected();
      expect(h.workspace.activeProject.schematic.components).toHaveLength(2);
    });
  });

  // ---------------------------------------------------------------------------
  // F14: Status Strip & Global Shortcuts
  // ---------------------------------------------------------------------------
  describe('F14: Diagnostics Status Strip & Global Shortcuts', () => {
    it('T1-F14-01: StatusStrip controller exposes nets, primitives, netlist gen, storage, and SAB isolated', async () => {
      const h = await makeHarness();
      h.workspace.placeComponent('io_switch', { x: 0, y: 0 });
      await h.workspace.waitForWorkerSync();

      expect(h.workspace.lastValidNetlist?.nodeCount).toBe(1);
      expect(h.workspace.lastValidPrimitiveCount).toBe(1);
      expect(h.workspace.netlistGeneration).toBe(2);
      expect(h.workspace.hasCompileErrors).toBe(false);
      expect(h.workspace.activeBackend).toBe('indexeddb');
      expect(h.workspace.isDirty).toBe(true);
      expect(h.workspace.isSabIsolated).toBe(true);
    });

    it('T1-F14-02: V/W switch tool mode and R/Shift+R rotate selected components +90/-90', async () => {
      const h = await makeHarness();
      const comp = h.workspace.placeComponent('gate_and', { x: 2, y: 2 });
      expect(comp).not.toBeNull();
      if (!comp) return;

      h.dispatchKeydown({ key: 'w', targetTagName: 'BODY' });
      expect(h.workspace.toolMode).toBe('wire');
      h.dispatchKeydown({ key: 'v', targetTagName: 'BODY' });
      expect(h.workspace.toolMode).toBe('select');

      h.dispatchKeydown({ key: 'r', targetTagName: 'BODY' });
      expect(h.workspace.selectedComponents[0]?.rotation).toBe(90);
      h.dispatchKeydown({ key: 'R', shiftKey: true, targetTagName: 'BODY' });
      expect(h.workspace.selectedComponents[0]?.rotation).toBe(0);
    });

    it('T1-F14-03: Delete/Backspace delete selection and Cmd/Ctrl+D duplicates selection', async () => {
      const h = await makeHarness();
      h.workspace.placeComponent('io_led', { x: 2, y: 2 });
      h.dispatchKeydown({ key: 'd', ctrlKey: true, targetTagName: 'BODY' });
      expect(h.workspace.activeProject.schematic.components).toHaveLength(2);

      h.dispatchKeydown({ key: 'Delete', targetTagName: 'BODY' });
      expect(h.workspace.activeProject.schematic.components).toHaveLength(1);

      h.workspace.selectComponent(
        h.workspace.activeProject.schematic.components[0]?.id ?? asComponentId(1),
      );
      h.dispatchKeydown({ key: 'Backspace', targetTagName: 'BODY' });
      expect(h.workspace.activeProject.schematic.components).toHaveLength(0);
    });

    it('T1-F14-04: Cmd/Ctrl+Z, Cmd/Ctrl+Shift+Z, and Cmd/Ctrl+S invoke Undo, Redo, and Save', async () => {
      const h = await makeHarness();
      h.workspace.placeComponent('gate_or', { x: 2, y: 2 });
      expect(h.workspace.activeProject.schematic.components).toHaveLength(1);

      h.dispatchKeydown({ key: 'z', ctrlKey: true, targetTagName: 'BODY' });
      expect(h.workspace.activeProject.schematic.components).toHaveLength(0);

      h.dispatchKeydown({ key: 'Z', ctrlKey: true, shiftKey: true, targetTagName: 'BODY' });
      expect(h.workspace.activeProject.schematic.components).toHaveLength(1);

      h.dispatchKeydown({ key: 's', metaKey: true, targetTagName: 'BODY' });
      await vi.waitFor(() => {
        expect(h.workspace.isDirty).toBe(false);
      });
    });

    it('T1-F14-05: Escape cancels armed placement or closes any open modal', async () => {
      const h = await makeHarness();
      h.workspace.armPlacement('gate_nor');
      h.dispatchKeydown({ key: 'Escape', targetTagName: 'BODY' });
      expect(h.workspace.armedComponentTypeId).toBeNull();

      await h.workspace.openProjectManagerModal();
      expect(h.workspace.activeModal).toBe('project-manager');
      h.dispatchKeydown({ key: 'Escape', targetTagName: 'BODY' });
      expect(h.workspace.activeModal).toBe('none');

      h.workspace.openPackageIcModal();
      expect(h.workspace.activeModal).toBe('package-ic');
      h.dispatchKeydown({ key: 'Escape', targetTagName: 'BODY' });
      expect(h.workspace.activeModal).toBe('none');
    });
  });

  // ---------------------------------------------------------------------------
  // F15: 3 Wireframed Modals
  // ---------------------------------------------------------------------------
  describe('F15: Wireframed Modals (03A, 03B, 03C)', () => {
    it('T1-F15-01: Modal 03A opens, lists projects across backends, switches backend, and creates blank project', async () => {
      const h = await makeHarness();
      await h.workspace.saveActiveProject('indexeddb');
      await h.workspace.openProjectManagerModal();
      expect(h.workspace.activeModal).toBe('project-manager');
      expect(h.workspace.projectsList).toHaveLength(1);

      h.workspace.setPreferredBackend('localstorage');
      expect(h.workspace.preferences.defaultBackend).toBe('localstorage');

      await h.workspace.requestNewBlankProject();
      expect(h.workspace.activeModal).toBe('none');
      expect(h.workspace.activeProject.schematic.components).toHaveLength(0);
    });

    it('T1-F15-02: Modal 03A row actions execute Open, Rename, Duplicate, Export, Import, and Delete', async () => {
      const h = await makeHarness();
      h.workspace.renameProject('Alpha');
      await h.workspace.saveActiveProject('indexeddb');
      const alphaId = h.workspace.activeProject.id;

      await h.workspace.openProjectManagerModal();
      expect(await h.workspace.renameStoredProject(alphaId, 'indexeddb', 'AlphaV2')).toBe(true);
      expect(await h.workspace.duplicateStoredProject(alphaId, 'indexeddb')).toBe(true);
      expect(h.workspace.projectsList).toHaveLength(2);

      const exported = await h.workspace.exportProjectBundle(alphaId, 'indexeddb');
      expect(exported?.filename).toBe('alphav2.circuits.json');
      expect(exported?.jsonText).toBeTruthy();

      const copy = h.workspace.projectsList.find((p) => p.id !== alphaId);
      expect(copy).toBeDefined();
      if (copy) {
        h.workspace.requestDeleteProject(copy);
        await h.workspace.confirmDeleteProject();
        expect(h.workspace.projectsList).toHaveLength(1);
      }

      if (exported) {
        await h.workspace.requestImportBundle(exported.jsonText, 'indexeddb');
        expect(h.workspace.activeModal).toBe('none');
      }
      await h.workspace.requestOpenProject(alphaId, 'indexeddb');
      expect(h.workspace.activeProject.title).toBe('AlphaV2');
    });

    it('T1-F15-03: Modal 03B previews Y-then-X ports, generates custom_<snake_case>, and saves IC', async () => {
      const alloc = new ComponentIdAllocator();
      const { schematic } = buildHalfAdderSubcircuit(alloc);
      const h = await makeHarness({
        initialProject: { ...createEmptyProject('ic-maker', 'IC Maker'), schematic },
      });

      h.workspace.openPackageIcModal();
      h.workspace.setPackageIcName('Half Adder');
      expect(h.workspace.packageValidation.derivedTypeId).toBe('custom_half_adder');
      expect(h.workspace.packageValidation.inputs.map((p) => p.name)).toEqual(['a', 'b']);
      expect(h.workspace.packageValidation.outputs.map((p) => p.name)).toEqual(['sum', 'cout']);
      expect(h.workspace.confirmPackageIc()).toBe(true);
      expect(h.workspace.activeModal).toBe('none');
      expect(h.workspace.customIcRegistry.has('custom_half_adder')).toBe(true);
    });

    it('T1-F15-04: Modal 03C opens on QuotaExceededStorageError and executes Switch & Save to IndexedDB', async () => {
      const h = await makeHarness({
        localStorageQuotaBytes: 4_096,
        defaultBackend: 'localstorage',
      });
      const alloc = new ComponentIdAllocator();
      const big = buildOversizedProject(alloc, 8_192);
      for (const c of big.schematic.components) {
        h.workspace.placeComponent(c.typeId, { x: c.x, y: c.y }, { label: c.label });
      }
      expect(await h.workspace.saveActiveProject()).toBe(false);
      expect(h.workspace.activeModal).toBe('quota-exceeded');
      expect(h.workspace.quotaError?.rollbackConfirmed).toBe(true);

      expect(await h.workspace.switchAndSaveToIndexedDb()).toBe(true);
      expect(h.workspace.activeModal).toBe('none');
      expect(h.workspace.activeBackend).toBe('indexeddb');
    });

    it('T1-F15-05: Modal 03C Export Self-Contained .json and Dismiss preserve unsaved edits', async () => {
      const h = await makeHarness({
        localStorageQuotaBytes: 4_096,
        defaultBackend: 'localstorage',
      });
      const alloc = new ComponentIdAllocator();
      const big = buildOversizedProject(alloc, 8_192);
      for (const c of big.schematic.components) {
        h.workspace.placeComponent(c.typeId, { x: c.x, y: c.y }, { label: c.label });
      }
      await h.workspace.saveActiveProject();
      expect(h.workspace.activeModal).toBe('quota-exceeded');

      const fallback = h.workspace.exportQuotaFallbackBundle();
      expect(fallback.jsonText).toContain('circuits-project-bundle');
      expect(h.downloadedBundles).toHaveLength(1);

      h.workspace.closeModal();
      expect(h.workspace.activeModal).toBe('none');
      expect(h.workspace.isDirty).toBe(true);
      expect(h.workspace.activeProject.schematic.components).toHaveLength(
        big.schematic.components.length,
      );
    });
  });

  // ---------------------------------------------------------------------------
  // F16: Opaque-Box E2E Suite Self-Verification
  // ---------------------------------------------------------------------------
  describe('F16: Opaque-Box E2E Infrastructure Verification', () => {
    it('T1-F16-01: mocks.ts adapters satisfy StorageLike, IDBFactory, WorkerLike, and RafScheduler contracts', async () => {
      const mem = new MemoryStorage({ maxBytes: 1024 });
      mem.setItem('k', 'v');
      expect(mem.getItem('k')).toBe('v');
      expect(mem.usedBytes()).toBe(2);

      const idb = new MemoryIDBFactory();
      expect(typeof idb.open).toBe('function');

      const transport = new InMemoryWorkerTransport();
      expect(transport.terminated).toBe(false);
      transport.terminate();
      expect(transport.terminated).toBe(true);

      const raf = new MockRafScheduler();
      let ran = 0;
      raf.requestFrame(() => {
        ran += 1;
      });
      expect(raf.flushNextFrame(16)).toBe(1);
      expect(ran).toBe(1);
    });

    it('T1-F16-02: harness initializes SAB+workspaceLogic cleanly and Svelte templates wire required DOM events', async () => {
      const h = await makeHarness();
      expect(h.simClient.mode).toBe('worker-sab');
      h.dispose();
      expect(h.simClient.mode).toBe('uninitialized');

      expect(appSvelteRaw).toContain('onkeydown={handleGlobalKeyDown}');
      expect(appSvelteRaw).toContain('onblur={() => workspace.handleWindowBlur()}');
      expect(schematicViewportSvelteRaw).toContain('<PixiCanvas {workspace} />');
      expect(pixiCanvasSvelteRaw).toContain('new PixiSchematicRenderer(');
      expect(pixiSchematicRendererRaw).toContain(
        "canvas.addEventListener('pointerdown', onPointerDown)",
      );
      expect(pixiSchematicRendererRaw).toContain(
        "canvas.addEventListener('pointerup', onPointerUp)",
      );
      expect(pixiSchematicRendererRaw).toContain(
        "canvas.addEventListener('pointercancel', onPointerCancel)",
      );
      expect(pixiSchematicRendererRaw).toContain(
        "globalThis.window.addEventListener('pointerup', onWindowPointerUp)",
      );
      expect(pixiSchematicRendererRaw).toContain(
        "globalThis.window.addEventListener('blur', onWindowBlur)",
      );
    });

    it('T1-F16-03: web/src/e2e sources contain zero node:* imports, zero Node env/buffer globals, and zero explicit any', () => {
      const allE2eSources = { ...e2eSources, ...e2eTestSources };
      const requiredE2eSources = [
        './circuits.ts',
        './harness.ts',
        './mocks.ts',
        './phase4_sim_t1_features.test.ts',
        './phase4_sim_t2_boundaries.test.ts',
        './phase4_sim_t3_combinations.test.ts',
        './phase4_sim_t4_workloads.test.ts',
        './tier1_features.test.ts',
        './tier1_phase3_features.test.ts',
        './tier2_boundaries.test.ts',
        './tier2_phase3_boundaries.test.ts',
        './tier3_pairwise.test.ts',
        './tier3_phase3_pairwise.test.ts',
        './tier4_phase3_scenarios.test.ts',
        './tier4_scenarios.test.ts',
        './tier5_adversarial.test.ts',
      ] as const;
      const allowedE2eSources = new Set<string>([
        ...requiredE2eSources,
        './phase4_sim_t5_adversarial.test.ts',
        './phase5_t1_features.test.ts',
        './phase5_t2_boundaries.test.ts',
        './phase5_t3_combinations.test.ts',
        './phase5_t4_workloads.test.ts',
        './phase5_t5_adversarial.test.ts',
        './phase6_t1_features.test.ts',
        './phase6_t2_boundaries.test.ts',
        './phase6_t3_pairwise.test.ts',
        './phase6_t4_scenarios.test.ts',
        './phase6_t5_adversarial.test.ts',
        './sampleFixtures.ts',
        './phase7_t1_features.test.ts',
        './phase7_t2_boundaries.test.ts',
        './phase7_t3_pairwise.test.ts',
        './phase7_t4_scenarios.test.ts',
        './phase7_t5_adversarial.test.ts',
        './phase8_t1_features.test.ts',
        './phase8_t2_boundaries.test.ts',
        './phase8_t3_pairwise.test.ts',
        './phase8_t4_scenarios.test.ts',
        './phase8_t5_adversarial.test.ts',
        './phase9_samples.test.ts',
      ]);
      const actualE2eSources = Object.keys(allE2eSources).sort();
      for (const file of actualE2eSources) {
        expect(allowedE2eSources.has(file), `Unexpected e2e file ${file}`).toBe(true);
      }
      for (const required of requiredE2eSources) {
        expect(allE2eSources, `Missing required e2e file ${required}`).toHaveProperty(required);
      }
      const nodeEnvRegex = new RegExp('\\bprocess' + '\\.env\\b');
      const nodeBufferRegex = new RegExp('\\bBuf' + 'fer\\b');
      for (const [path, src] of Object.entries(allE2eSources)) {
        expect(src, `${path} must not import node:*`).not.toMatch(/from\s+['"]node:/);
        expect(src, `${path} must not use Node env global`).not.toMatch(nodeEnvRegex);
        expect(src, `${path} must not use Node binary global`).not.toMatch(nodeBufferRegex);
        expect(src, `${path} must not use explicit any`).not.toMatch(/:\s*any\b|\bas\s+any\b/);
      }
    });

    it('T1-F16-04: web/src/e2e imports only public barrels and never enters core/', () => {
      const allE2eSources = { ...e2eSources, ...e2eTestSources };
      const fileCount = Object.keys(allE2eSources).length;
      expect(fileCount).toBeGreaterThanOrEqual(16);
      expect(fileCount).toBeLessThanOrEqual(39);
      for (const [path, src] of Object.entries(allE2eSources)) {
        const importLines = src.match(/from\s+['"]\.\.\/[^'"]+['"]/g) ?? [];
        for (const imp of importLines) {
          if (imp.includes('?raw')) continue;
          expect(imp, `${path} invalid import ${imp}`).toMatch(
            /from\s+['"]\.\.\/(core|renderer|worker|storage|ui\/state\/(workspaceLogic|workspace\.svelte))['"]/,
          );
        }
      }
    });

    it('T1-F16-05: repeated harness creation and disposal keeps SAB allocations compact for 256MB cap', async () => {
      for (let i = 0; i < 6; i++) {
        const h = await createE2EWorkspaceHarness({
          initialMaxNodes: 64,
          ringCapacity: 64,
          autoStartPolling: false,
        });
        h.workspace.placeComponent('gate_not', { x: 0, y: 0 });
        await h.workspace.waitForWorkerSync();
        expect(h.simClient.readTelemetry().appliedNetlistGen).toBe(2);
        h.dispose();
      }
      expect(DEFAULT_INITIAL_MAX_NODES).toBe(4096);
      expect(DEFAULT_RING_CAPACITY).toBe(256);
    });
  });

  // ---------------------------------------------------------------------------
  // F17: Cross-Role Audit, Docs & Build/Static Verification
  // ---------------------------------------------------------------------------
  describe('F17: Build, Lint, Boundary & Token Contracts', () => {
    it('T1-F17-01: web/package.json defines lint, typecheck, test, build, and check scripts cleanly', () => {
      const pkg = JSON.parse(packageJsonRaw) as { scripts: Record<string, string> };
      expect(pkg.scripts.lint).toContain('biome check');
      expect(pkg.scripts.typecheck).toContain('svelte-check');
      expect(pkg.scripts.typecheck).toContain('tsc --noEmit');
      expect(pkg.scripts.test).toContain('vitest run');
      expect(pkg.scripts.build).toContain('vite build');
      expect(pkg.scripts.check).toBeTruthy();
    });

    it('T1-F17-02: main.ts loads tokens.css, all Svelte UI components compile cleanly without external script URLs, and LED tokens match COMP-010', () => {
      expect(mainTsRaw).toContain("import './ui/styles/tokens.css'");
      expect(mainTsRaw).toContain("import App from './ui/App.svelte'");
      expect(Object.keys(uiSvelteSources).length).toBeGreaterThanOrEqual(10);
      for (const [path, src] of Object.entries(uiSvelteSources)) {
        expect(src, `External URL script found in ${path}`).not.toMatch(
          /<script[^>]+src=['"]https?:/i,
        );
      }
      expect(LED_COLOR_TOKENS).toEqual({
        red: { lit: '#FF2E4C', unlit: '#3D1018' },
        green: { lit: '#22FF66', unlit: '#0E3B1D' },
        yellow: { lit: '#FFD426', unlit: '#3D330D' },
        blue: { lit: '#2EA8FF', unlit: '#0E2A40' },
      });
    });

    it('T1-F17-03: web/src/core/**/*.ts passes ARCH-004 boundary check (zero UI/Worker/DOM imports)', () => {
      const forbidden =
        /svelte|pixi\.js|\.\.\/renderer|\.\.\/ui|\.\.\/worker|\bwindow\.|\bdocument\./;
      const files = Object.entries(coreSources).filter(([p]) => !p.endsWith('.test.ts'));
      expect(files.length).toBeGreaterThanOrEqual(6);
      for (const [path, src] of files) {
        expect(src, `Boundary violation in ${path}`).not.toMatch(forbidden);
      }
    });

    it('T1-F17-04: tsconfig.json and biome.json retain all required strict compiler and lint rules', () => {
      const ts = JSON.parse(tsconfigJsonRaw) as { compilerOptions: Record<string, unknown> };
      expect(ts.compilerOptions.strict).toBe(true);
      expect(ts.compilerOptions.noUncheckedIndexedAccess).toBe(true);
      expect(ts.compilerOptions.exactOptionalPropertyTypes).toBe(true);
      expect(ts.compilerOptions.noImplicitOverride).toBe(true);
      expect(ts.compilerOptions.verbatimModuleSyntax).toBe(true);

      const biome = JSON.parse(biomeJsonRaw) as {
        formatter: { indentWidth: number; lineWidth: number };
        linter: { rules: { recommended: boolean } };
      };
      expect(biome.formatter.indentWidth).toBe(2);
      expect(biome.formatter.lineWidth).toBe(100);
      expect(biome.linter.rules.recommended).toBe(true);
    });

    it('T1-F17-05: vite.config.ts configures Svelte, ES worker bundle, node Vitest, and COOP/COEP headers', () => {
      expect(viteConfigRaw).toContain('svelte()');
      expect(viteConfigRaw).toContain("format: 'es'");
      expect(viteConfigRaw).toContain("environment: 'node'");
      expect(viteConfigRaw).toContain("'Cross-Origin-Opener-Policy': 'same-origin'");
      expect(viteConfigRaw).toContain("'Cross-Origin-Embedder-Policy': 'require-corp'");
    });
  });
});
