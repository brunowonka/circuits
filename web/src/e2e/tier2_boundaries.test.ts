import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CommandHistory,
  ComponentIdAllocator,
  DeleteComponentsCommand,
  LED_COLOR_TOKENS,
  MAX_SAFE_COMPONENT_ID,
  MoveComponentsCommand,
  PlaceComponentCommand,
  RotateComponentsCommand,
  type SubcircuitDefinition,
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
  createEmptyProject,
  createEmptySchematic,
  extractSortedPorts,
  getComponentDescriptor,
  getComponentPinWorldPositions,
  validateCustomIcForPackaging,
} from '../core';
import {
  DEFAULT_UI_PREFERENCES,
  LOCAL_STORAGE_INDEX_KEY,
  LocalStorageProjectStore,
  QuotaExceededStorageError,
  StorageError,
  UI_PREFERENCES_STORAGE_KEY,
  createProjectStorageService,
  loadPreferences,
} from '../storage';
import {
  ARENA_MAGIC,
  ArenaConsumer,
  ArenaProducer,
  ArenaReader,
  INPUT_KIND_BUTTON_SET,
  INPUT_KIND_SWITCH_SET,
  type MainToWorkerMessage,
  MockSimEngine,
  SIM_STATUS_PAUSED,
  SIM_STATUS_RUNNING,
  SimulationBridgeError,
  SimulationClient,
  U32_WRITE_IDX,
  type WorkerMessagePort,
  type WorkerToMainMessage,
  allocateArena,
  assertCrossOriginIsolated,
  createWorkerRuntime,
} from '../worker';
import {
  buildClockedBlinkerCircuit,
  buildMultiDriverContentionCircuit,
  buildOversizedProject,
  buildRingOscillatorCircuit,
  makeGridCoords,
} from './circuits';
import { type E2EWorkspaceHarness, createE2EWorkspaceHarness } from './harness';
import {
  InMemoryWorkerTransport,
  MemoryIDBFactory,
  MemoryStorage,
  MockRafScheduler,
} from './mocks';

import tsconfigJsonRaw from '../../tsconfig.json?raw';
import viteConfigRaw from '../../vite.config.ts?raw';

const coreSources = import.meta.glob('../core/**/*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const prodSources = import.meta.glob(
  [
    '../core/**/*.ts',
    '../worker/**/*.ts',
    '../storage/**/*.ts',
    '../ui/**/*.ts',
    '../ui/**/*.svelte',
  ],
  {
    query: '?raw',
    import: 'default',
    eager: true,
  },
) as Record<string, string>;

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

describe('Tier 2: Boundary & Error-Path Tests (F1..F17)', () => {
  // ---------------------------------------------------------------------------
  // F1: Branded ID Boundaries
  // ---------------------------------------------------------------------------
  describe('F1: Branded ID Boundaries', () => {
    it('T2-F1-01: asComponentId rejects 0, negative, float, NaN, and Infinity with RangeError', () => {
      for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(() => asComponentId(bad)).toThrow(RangeError);
      }
    });

    it('T2-F1-02: asComponentId(MAX_SAFE_COMPONENT_ID + 1) throws RangeError synchronously', () => {
      expect(() => asComponentId(MAX_SAFE_COMPONENT_ID + 1)).toThrow(RangeError);
    });

    it('T2-F1-03: asNodeId rejects -1, 1.5, NaN, and 2^32 with RangeError synchronously', () => {
      for (const bad of [-1, 1.5, Number.NaN, 0x1_0000_0000]) {
        expect(() => asNodeId(bad)).toThrow(RangeError);
      }
    });

    it('T2-F1-04: ComponentIdAllocator.advancePast(MAX_SAFE_COMPONENT_ID) exhausts next allocate() with RangeError', () => {
      const alloc = new ComponentIdAllocator();
      alloc.advancePast(asComponentId(MAX_SAFE_COMPONENT_ID));
      expect(alloc.peekNextRaw()).toBe(MAX_SAFE_COMPONENT_ID + 1);
      expect(() => alloc.allocate()).toThrow(RangeError);
    });

    it('T2-F1-05: ComponentIdAllocator.advancePast(5) when peekNextRaw is 10 does not regress backwards', () => {
      const alloc = new ComponentIdAllocator();
      for (let i = 0; i < 9; i++) {
        alloc.allocate();
      }
      expect(alloc.peekNextRaw()).toBe(10);
      alloc.advancePast(asComponentId(5));
      expect(alloc.peekNextRaw()).toBe(10);
    });
  });

  // ---------------------------------------------------------------------------
  // F2: Component Catalog & Param Boundaries
  // ---------------------------------------------------------------------------
  describe('F2: Catalog & Param Boundaries', () => {
    it('T2-F2-01: unknown component typeIds return undefined without throwing', () => {
      expect(getComponentDescriptor('gate_bogus' as 'gate_not')).toBeUndefined();
      expect(getComponentDescriptor('custom_nonexistent')).toBeUndefined();
    });

    it('T2-F2-02: io_clock with halfPeriodTicks 0, -5, 1.5, or NaN is rejected with INVALID_COMPONENT_PARAM', () => {
      const alloc = new ComponentIdAllocator();
      const id = alloc.allocate();
      for (const badTicks of [0, -5, 1.5, Number.NaN]) {
        const res = compileSchematic(
          {
            components: [
              {
                id,
                typeId: 'io_clock',
                ...makeGridCoords(0, 0),
                rotation: 0,
                label: 'BAD_CLK',
                params: { halfPeriodTicks: badTicks },
              },
            ],
            wires: [],
          },
          { netlistGeneration: 1 },
        );
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.diagnostics.some((d) => d.code === 'INVALID_COMPONENT_PARAM')).toBe(true);
        }
      }
    });

    it('T2-F2-03: io_switch invalid defaultState is rejected and LED_COLOR_TOKENS guards invalid color keys', () => {
      const alloc = new ComponentIdAllocator();
      const res = compileSchematic(
        {
          components: [
            {
              id: alloc.allocate(),
              typeId: 'io_switch',
              ...makeGridCoords(0, 0),
              rotation: 0,
              label: 'BAD_SW',
              params: { defaultState: 2 as 0 },
            },
          ],
          wires: [],
        },
        { netlistGeneration: 1 },
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.diagnostics[0]?.code).toBe('INVALID_COMPONENT_PARAM');
      }
      expect((LED_COLOR_TOKENS as Record<string, unknown>).purple).toBeUndefined();
    });

    it('T2-F2-04: buildCustomIcDescriptor scales footprint down to 4x2 and up to 4x9 for 8 inputs', () => {
      const minIc: SubcircuitDefinition = {
        id: asSubcircuitId('min'),
        typeId: 'custom_min',
        name: 'Min',
        inputs: [],
        outputs: [{ name: 'q', direction: 'output', ...makeGridCoords(4, 0), bitWidth: 1 }],
        schematic: createEmptySchematic(),
        updatedAt: '2026-01-01T00:00:00.000Z',
      };
      const minDesc = buildCustomIcDescriptor(minIc);
      expect(minDesc.gridWidth).toBe(4);
      expect(minDesc.gridHeight).toBe(2);

      const eightInputs = Array.from({ length: 8 }, (_, idx) => ({
        name: `in${idx}`,
        direction: 'input' as const,
        ...makeGridCoords(0, idx * 2),
        bitWidth: 1 as const,
      }));
      const wideIc: SubcircuitDefinition = {
        ...minIc,
        id: asSubcircuitId('wide'),
        typeId: 'custom_wide',
        name: 'Wide',
        inputs: eightInputs,
      };
      const wideDesc = buildCustomIcDescriptor(wideIc);
      expect(wideDesc.gridWidth).toBe(4);
      expect(wideDesc.gridHeight).toBe(9);
    });

    it('T2-F2-05: unlabeled port markers are allowed during free schematic editing with 0 simulation primitives', () => {
      const alloc = new ComponentIdAllocator();
      const res = compileSchematic(
        {
          components: [
            {
              id: alloc.allocate(),
              typeId: 'port_input',
              ...makeGridCoords(0, 0),
              rotation: 0,
              label: '   ',
              params: {},
            },
          ],
          wires: [],
        },
        { netlistGeneration: 1 },
      );
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.primitiveCount).toBe(0);
        expect(res.netlist.components).toHaveLength(0);
      }
    });
  });

  // ---------------------------------------------------------------------------
  // F3: Schematic Model & Undo/Redo Boundaries
  // ---------------------------------------------------------------------------
  describe('F3: Schematic & CommandHistory Boundaries', () => {
    it('T2-F3-01: undo on empty CommandHistory and redo at stack tip return null cleanly', () => {
      const history = new CommandHistory();
      const project = createEmptyProject('p1', 'Empty');
      expect(history.undo(project)).toBeNull();
      expect(history.redo(project)).toBeNull();
    });

    it('T2-F3-02: executing a new command after undo truncates the redo tail cleanly', () => {
      const alloc = new ComponentIdAllocator();
      const history = new CommandHistory();
      let project = createEmptyProject('p1', 'Trunc');
      project = history.execute(
        new PlaceComponentCommand({
          id: alloc.allocate(),
          typeId: 'gate_not',
          ...makeGridCoords(0, 0),
          rotation: 0,
          label: 'A',
          params: {},
        }),
        project,
      );
      const undone = history.undo(project);
      expect(undone).not.toBeNull();
      if (!undone) return;
      project = undone;
      expect(history.canRedo).toBe(true);

      project = history.execute(
        new PlaceComponentCommand({
          id: alloc.allocate(),
          typeId: 'gate_and',
          ...makeGridCoords(2, 2),
          rotation: 0,
          label: 'B',
          params: {},
        }),
        project,
      );
      expect(history.canRedo).toBe(false);
      expect(history.redo(project)).toBeNull();
      expect(project.schematic.components[0]?.label).toBe('B');
    });

    it('T2-F3-03: exceeding bounded CommandHistory capacity drops oldest entries gracefully', () => {
      const alloc = new ComponentIdAllocator();
      const history = new CommandHistory(3);
      let project = createEmptyProject('p1', 'Cap');
      for (let i = 0; i < 5; i++) {
        project = history.execute(
          new PlaceComponentCommand({
            id: alloc.allocate(),
            typeId: 'gate_not',
            ...makeGridCoords(i * 4, 0),
            rotation: 0,
            label: `G${i}`,
            params: {},
          }),
          project,
        );
      }
      expect(history.undoDepth).toBe(3);
      for (let i = 0; i < 3; i++) {
        const next = history.undo(project);
        expect(next).not.toBeNull();
        if (next) project = next;
      }
      expect(history.undo(project)).toBeNull();
      expect(project.schematic.components).toHaveLength(2);
    });

    it('T2-F3-04: deleting or updating a non-existent ComponentId does not corrupt schematic', () => {
      const history = new CommandHistory();
      const project = createEmptyProject('p1', 'Noop');
      const missingId = asComponentId(9999);
      const afterDel = history.execute(new DeleteComponentsCommand([missingId]), project);
      const afterUpd = history.execute(
        new UpdateComponentPropsCommand(missingId, { label: 'Ghost' }),
        afterDel,
      );
      expect(afterUpd.schematic.components).toHaveLength(0);
    });

    it('T2-F3-05: undoing Delete followed by Move and Rotate restores exact ID, coords, rotation, and label', () => {
      const alloc = new ComponentIdAllocator();
      const history = new CommandHistory();
      let project = createEmptyProject('p1', 'Cycle');
      const id = alloc.allocate();
      project = history.execute(
        new PlaceComponentCommand({
          id,
          typeId: 'gate_xor',
          ...makeGridCoords(4, 6),
          rotation: 0,
          label: 'KEEP_ME',
          params: {},
        }),
        project,
      );
      project = history.execute(new MoveComponentsCommand([id], 2, 2), project);
      project = history.execute(new RotateComponentsCommand([id], 90), project);
      project = history.execute(new DeleteComponentsCommand([id]), project);
      expect(project.schematic.components).toHaveLength(0);

      project = history.undo(project) ?? project;
      expect(project.schematic.components[0]).toMatchObject({
        id,
        x: 6,
        y: 8,
        rotation: 90,
        label: 'KEEP_ME',
      });
      project = history.undo(project) ?? project;
      expect(project.schematic.components[0]?.rotation).toBe(0);
      project = history.undo(project) ?? project;
      expect(project.schematic.components[0]).toMatchObject({ id, x: 4, y: 6 });
    });
  });

  // ---------------------------------------------------------------------------
  // F4: Netlist Compiler & IC Validation Boundaries
  // ---------------------------------------------------------------------------
  describe('F4: Netlist Compiler & IC Validation Boundaries', () => {
    it('T2-F4-01: multi-driver contention fails compilation with diagnostic naming conflicting drivers', () => {
      const alloc = new ComponentIdAllocator();
      const { schematic } = buildMultiDriverContentionCircuit(alloc);
      const res = compileSchematic(schematic, { netlistGeneration: 1 });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        const diag = res.diagnostics.find((d) => d.code === 'MULTI_DRIVER_CONTENTION');
        expect(diag).toBeDefined();
        expect(diag?.componentId).toBeDefined();
        expect(diag?.secondaryComponentId).toBeDefined();
      }
    });

    it('T2-F4-02: direct self-cycle and transitive cycle (A -> B -> A) are rejected with SUBCIRCUIT_CYCLE', () => {
      const alloc = new ComponentIdAllocator();
      const selfIc: SubcircuitDefinition = {
        id: asSubcircuitId('self'),
        typeId: 'custom_self',
        name: 'Self',
        inputs: [],
        outputs: [],
        schematic: {
          components: [
            {
              id: alloc.allocate(),
              typeId: 'custom_self',
              ...makeGridCoords(0, 0),
              rotation: 0,
              label: '',
              params: {},
            },
          ],
          wires: [],
        },
        updatedAt: '2026-01-01T00:00:00.000Z',
      };
      const selfReg = createCustomIcRegistry([selfIc]);
      const selfRes = compileSchematic(selfIc.schematic, {
        netlistGeneration: 1,
        customIcs: selfReg,
      });
      expect(selfRes.ok).toBe(false);
      if (!selfRes.ok) {
        expect(selfRes.diagnostics.some((d) => d.code === 'SUBCIRCUIT_CYCLE')).toBe(true);
      }

      const icA: SubcircuitDefinition = {
        ...selfIc,
        id: asSubcircuitId('a'),
        typeId: 'custom_a',
        name: 'A',
        schematic: {
          components: [
            {
              id: alloc.allocate(),
              typeId: 'custom_b',
              ...makeGridCoords(0, 0),
              rotation: 0,
              label: '',
              params: {},
            },
          ],
          wires: [],
        },
      };
      const icB: SubcircuitDefinition = {
        ...selfIc,
        id: asSubcircuitId('b'),
        typeId: 'custom_b',
        name: 'B',
        schematic: {
          components: [
            {
              id: alloc.allocate(),
              typeId: 'custom_a',
              ...makeGridCoords(0, 0),
              rotation: 0,
              label: '',
              params: {},
            },
          ],
          wires: [],
        },
      };
      const abReg = createCustomIcRegistry([icA, icB]);
      const abRes = compileSchematic(icA.schematic, { netlistGeneration: 1, customIcs: abReg });
      expect(abRes.ok).toBe(false);
      if (!abRes.ok) {
        expect(abRes.diagnostics.some((d) => d.code === 'SUBCIRCUIT_CYCLE')).toBe(true);
      }
    });

    it('T2-F4-03: packaging rejects 0 ports, unlabeled port, and duplicate port names', () => {
      const alloc = new ComponentIdAllocator();
      const emptyPkg = validateCustomIcForPackaging(createEmptySchematic(), 'custom_empty');
      expect(emptyPkg.ok).toBe(false);
      expect(emptyPkg.diagnostics.some((d) => d.code === 'EMPTY_IC_PORTS')).toBe(true);

      const unlabeledPkg = validateCustomIcForPackaging(
        {
          components: [
            {
              id: alloc.allocate(),
              typeId: 'port_input',
              ...makeGridCoords(0, 0),
              rotation: 0,
              label: '   ',
              params: {},
            },
          ],
          wires: [],
        },
        'custom_unlabeled',
      );
      expect(unlabeledPkg.ok).toBe(false);
      expect(unlabeledPkg.diagnostics.some((d) => d.code === 'INVALID_PORT_NAME')).toBe(true);

      const dupPkg = validateCustomIcForPackaging(
        {
          components: [
            {
              id: alloc.allocate(),
              typeId: 'port_input',
              ...makeGridCoords(0, 0),
              rotation: 0,
              label: 'din',
              params: {},
            },
            {
              id: alloc.allocate(),
              typeId: 'port_input',
              ...makeGridCoords(0, 4),
              rotation: 0,
              label: 'din',
              params: {},
            },
          ],
          wires: [],
        },
        'custom_dup',
      );
      expect(dupPkg.ok).toBe(false);
      expect(dupPkg.diagnostics.some((d) => d.code === 'DUPLICATE_PORT_NAME')).toBe(true);
    });

    it('T2-F4-04: packaging rejects port_input connected to a net driven by an internal gate output', () => {
      const alloc = new ComponentIdAllocator();
      const pIn = {
        id: alloc.allocate(),
        typeId: 'port_input' as const,
        ...makeGridCoords(0, 0),
        rotation: 0 as const,
        label: 'a',
        params: {},
      };
      const inv = {
        id: alloc.allocate(),
        typeId: 'gate_not' as const,
        ...makeGridCoords(4, 0),
        rotation: 0 as const,
        label: 'INV',
        params: {},
      };
      const pInOut = getComponentPinWorldPositions(pIn)[0];
      const invOut = getComponentPinWorldPositions(inv).find((p) => p.name === 'out');
      if (!pInOut || !invOut) return;

      const pkg = validateCustomIcForPackaging(
        {
          components: [pIn, inv],
          wires: [
            {
              id: asWireId('short'),
              x1: pInOut.x,
              y1: pInOut.y,
              x2: invOut.x,
              y2: invOut.y,
              bitWidth: 1,
            },
          ],
        },
        'custom_driven_in',
      );
      expect(pkg.ok).toBe(false);
      expect(pkg.diagnostics.some((d) => d.code === 'INPUT_PORT_DRIVEN_INTERNALLY')).toBe(true);
    });

    it('T2-F4-05: extractSortedPorts tie-breaks identical Y coordinates by X ascending', () => {
      const alloc = new ComponentIdAllocator();
      const right = {
        id: alloc.allocate(),
        typeId: 'port_input' as const,
        ...makeGridCoords(20, 5),
        rotation: 0 as const,
        label: 'second_x',
        params: {},
      };
      const left = {
        id: alloc.allocate(),
        typeId: 'port_input' as const,
        ...makeGridCoords(10, 5),
        rotation: 0 as const,
        label: 'first_x',
        params: {},
      };
      const sorted = extractSortedPorts({ components: [right, left], wires: [] });
      expect(sorted.inputs.map((p) => p.name)).toEqual(['first_x', 'second_x']);
    });
  });

  // ---------------------------------------------------------------------------
  // F5: Worker, SAB Arena & SPSC Edge Cases
  // ---------------------------------------------------------------------------
  describe('F5: Worker, SAB Arena & SPSC Boundaries', () => {
    it('T2-F5-01: missing crossOriginIsolated fails strictIsolation and falls back cleanly when non-strict', async () => {
      vi.stubGlobal('crossOriginIsolated', false);
      vi.stubGlobal('isSecureContext', true);
      expect(() => assertCrossOriginIsolated()).toThrow(SimulationBridgeError);

      const strictClient = new SimulationClient({ strictIsolation: true });
      activeClients.push(strictClient);
      await expect(strictClient.init()).rejects.toMatchObject({
        code: 'CROSS_ORIGIN_ISOLATION_MISSING',
      });

      vi.stubGlobal('crossOriginIsolated', undefined);
      const lenientClient = new SimulationClient({ strictIsolation: false });
      activeClients.push(lenientClient);
      await lenientClient.init();
      expect(lenientClient.mode).toBe('degraded-mock');
      expect(lenientClient.isolationError?.code).toBe('CROSS_ORIGIN_ISOLATION_MISSING');
    });

    it('T2-F5-02: SPSC ring wraps u32 indices across 0xFFFF_FFFF -> 0x0000_0000 with 64-bit ComponentIds', () => {
      const { sab } = allocateArena({ arenaGeneration: 1, maxNodes: 64, ringCapacity: 64 });
      const u32 = new Uint32Array(sab);
      expect(u32[0]).toBe(ARENA_MAGIC);
      const nearWrap = 0xffff_fff8;
      Atomics.store(u32, U32_WRITE_IDX, nearWrap);
      // Set READ_IDX inside RING_CONSUMER_OFFSET (writeIdx is at 128B -> word 32, readIdx at 192B -> word 48)
      Atomics.store(u32, 48, nearWrap);

      const producer = new ArenaProducer(sab);
      const consumer = new ArenaConsumer(sab);
      const lowId = asComponentId(1);
      const highId = asComponentId(MAX_SAFE_COMPONENT_ID);

      const drainedIds: number[] = [];
      for (let i = 0; i < 1050; i++) {
        const id = i % 2 === 0 ? lowId : highId;
        producer.enqueue(id, INPUT_KIND_SWITCH_SET, (i % 2) as 0 | 1);
        if (i % 16 === 15) {
          for (const ev of consumer.drainUpTo()) {
            drainedIds.push(ev.componentId);
          }
        }
      }
      for (const ev of consumer.drainUpTo()) {
        drainedIds.push(ev.componentId);
      }

      expect(drainedIds).toHaveLength(1050);
      expect(drainedIds[0]).toBe(lowId);
      expect(drainedIds[1]).toBe(highId);
      expect(producer.getWriteIdx()).toBe((nearWrap + 1050) >>> 0);
    });

    it('T2-F5-03: saturating 256 SPSC slots coalesces ButtonSet(1)->ButtonSet(0), preserves distinct-ID FIFO, and increments SAB coalescedOverflowCount', async () => {
      vi.stubGlobal('crossOriginIsolated', true);
      vi.stubGlobal('isSecureContext', true);
      const transport = new InMemoryWorkerTransport({ manualStepping: true });
      const client = new SimulationClient({
        workerFactory: () => transport,
        initialMaxNodes: 64,
        ringCapacity: 256,
      });
      activeClients.push(client);
      await client.init();

      const alloc = new ComponentIdAllocator();
      const btnId = alloc.allocate();
      const swId = alloc.allocate();
      const netlist = compileSchematic(
        {
          components: [
            {
              id: btnId,
              typeId: 'io_button',
              ...makeGridCoords(0, 0),
              rotation: 0,
              label: 'BTN',
              params: {},
            },
            {
              id: swId,
              typeId: 'io_switch',
              ...makeGridCoords(0, 4),
              rotation: 0,
              label: 'SW',
              params: { defaultState: 0 },
            },
          ],
          wires: [],
        },
        { netlistGeneration: 1 },
      );
      expect(netlist.ok).toBe(true);
      if (!netlist.ok) return;
      await client.loadNetlist(netlist.netlist, 'coldReset');

      // Enqueue 256 distinct switch pokes to saturate all 256 slots without draining
      for (let i = 0; i < 256; i++) {
        client.pokeInput(asComponentId(1000 + i), 'switch', 1);
      }
      // Overflow into pendingPokes: distinct tracked switch (1) + coalesced btnId (1 -> 0)
      client.pokeInput(swId, 'switch', 1);
      client.pokeInput(btnId, 'button', 1);
      client.pokeInput(btnId, 'button', 0);

      // Step slice to drain ring + flush pendingPokes in FIFO order
      transport.stepScheduledSlice(16);
      client.flushPendingPokes();
      await client.stepTick();

      const btnNode = netlist.componentNodes.get(btnId)?.out;
      const swNode = netlist.componentNodes.get(swId)?.out;
      expect(btnNode).toBeDefined();
      expect(swNode).toBeDefined();
      if (btnNode !== undefined) {
        expect(client.readNodeState(btnNode)).toBe(0);
      }
      if (swNode !== undefined) {
        expect(client.readNodeState(swNode)).toBe(1);
      }
      expect(client.readTelemetry().tick).toBe(1n);

      const activeSab = transport.activeSab;
      expect(activeSab).not.toBeNull();
      if (activeSab !== null) {
        const reader = new ArenaReader(activeSab);
        const ringStats = reader.getRingStats();
        expect(ringStats.coalescedOverflowCount).toBeGreaterThanOrEqual(2);
        expect(ringStats.writeIdx).toBe(ringStats.readIdx);
        if (btnNode !== undefined) {
          expect(reader.readNodeState(btnNode)).toBe(0);
        }
        if (swNode !== undefined) {
          expect(reader.readNodeState(swNode)).toBe(1);
        }
      }
    });

    it('T2-F5-04: LoadNetlist with invalid JSON and nextArena Gen 2 swaps to Gen 2 and preserves prior valid netlist', async () => {
      vi.stubGlobal('crossOriginIsolated', true);
      vi.stubGlobal('isSecureContext', true);
      const messages: WorkerToMainMessage[] = [];
      const transport = new InMemoryWorkerTransport({
        onWorkerToMain: (m) => messages.push(m),
      });
      const client = new SimulationClient({
        workerFactory: () => transport,
        initialMaxNodes: 64,
        ringCapacity: 64,
      });
      activeClients.push(client);
      await client.init();

      const alloc = new ComponentIdAllocator();
      const swId = alloc.allocate();
      const valid = compileSchematic(
        {
          components: [
            {
              id: swId,
              typeId: 'io_switch',
              ...makeGridCoords(0, 0),
              rotation: 0,
              label: 'SW',
              params: { defaultState: 1 },
            },
          ],
          wires: [],
        },
        { netlistGeneration: 1 },
      );
      expect(valid.ok).toBe(true);
      if (!valid.ok) return;
      await client.loadNetlist(valid.netlist, 'coldReset');

      const oversizedBad = {
        schemaVersion: 1 as const,
        netlistGeneration: 2,
        nodeCount: 65, // > initialMaxNodes (64) -> triggers nextArena Gen 2
        components: [
          {
            id: asComponentId(99),
            typeId: 'gate_not' as const,
            inputs: [{ bitWidth: 1, nodes: [asNodeId(99)] }], // out-of-range nodeId -> worker validation error
            outputs: [{ bitWidth: 1, nodes: [asNodeId(0)] }],
            params: {},
          },
        ],
      };

      await expect(client.loadNetlist(oversizedBad, 'preserveState')).rejects.toThrow(
        SimulationBridgeError,
      );
      const cmdErr = messages.find((m) => m.type === 'CommandError');
      expect(cmdErr?.type).toBe('CommandError');
      if (cmdErr?.type === 'CommandError') {
        expect(cmdErr.arenaGeneration).toBe(2);
      }
      expect(client.readTelemetry().appliedNetlistGen).toBe(1);
    });

    it('T2-F5-05: Reset reconciles post-fence ButtonSet(0), and StepClockEdge handles no_clocks and budget_exhausted', () => {
      const engine = new MockSimEngine();
      const btnId = asComponentId(10);
      const heldBtnId = asComponentId(11);
      const btnNetlist = JSON.stringify({
        schemaVersion: 1,
        netlistGeneration: 1,
        nodeCount: 2,
        components: [
          {
            id: btnId,
            typeId: 'io_button',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [0] }],
            params: {},
          },
          {
            id: heldBtnId,
            typeId: 'io_button',
            inputs: [],
            outputs: [{ bitWidth: 1, nodes: [1] }],
            params: {},
          },
        ],
      });
      const btnLoad = engine.loadNetlist(btnNetlist, 'coldReset');
      expect(btnLoad.ok).toBe(true);
      expect(engine.getNodeCount()).toBe(2);

      expect(engine.applyInputPoke(btnId, INPUT_KIND_BUTTON_SET, 1, 5, 1)).toBe(true);
      expect(engine.getNodeState(asNodeId(0))).toBe(1);
      expect(engine.applyInputPoke(heldBtnId, INPUT_KIND_BUTTON_SET, 1, 4, 1)).toBe(true);
      expect(engine.getNodeState(asNodeId(1))).toBe(1);

      // Simulate post-fence ButtonSet(0) already drained before Reset arrived
      expect(engine.applyInputPoke(btnId, INPUT_KIND_BUTTON_SET, 0, 6, 1)).toBe(true);
      engine.reset([btnId, heldBtnId], 6, 1);
      expect(engine.getNodeState(asNodeId(0))).toBe(0);
      expect(engine.getNodeState(asNodeId(1))).toBe(1);

      expect(engine.stepClockEdge(100).stepOutcome).toBe('no_clocks');

      const alloc = new ComponentIdAllocator();
      const osc = buildRingOscillatorCircuit(alloc, 3);
      const compiledOsc = compileSchematic(
        {
          components: [
            ...osc.schematic.components,
            {
              id: alloc.allocate(),
              typeId: 'io_clock',
              ...makeGridCoords(0, 12),
              rotation: 0,
              label: 'FAR_CLK',
              params: { halfPeriodTicks: 1_000_000 },
            },
          ],
          wires: osc.schematic.wires,
        },
        { netlistGeneration: 2 },
      );
      expect(compiledOsc.ok).toBe(true);
      if (compiledOsc.ok) {
        const oscLoad = engine.loadNetlist(JSON.stringify(compiledOsc.netlist), 'coldReset');
        expect(oscLoad.ok).toBe(true);
        const edgeRes = engine.stepClockEdge(50);
        expect(edgeRes.stepOutcome).toBe('budget_exhausted');
      }
    });
  });

  // ---------------------------------------------------------------------------
  // F6: Dual Persistence & Preferences Boundaries
  // ---------------------------------------------------------------------------
  describe('F6: Persistence & Preferences Boundaries', () => {
    it('T2-F6-01: loadProject(nonexistent) returns null across both IndexedDB and localStorage', async () => {
      const svc = createProjectStorageService({
        localStorage: new MemoryStorage(),
        idbFactory: new MemoryIDBFactory(),
      });
      expect(await svc.loadProject('missing', 'indexeddb')).toBeNull();
      expect(await svc.loadProject('missing', 'localstorage')).toBeNull();
      svc.close();
    });

    it('T2-F6-02: corrupt or non-JSON UIPreferences falls back safely to defaults', () => {
      const storage = new MemoryStorage();
      storage.setItem(UI_PREFERENCES_STORAGE_KEY, '{corrupt json!!');
      expect(loadPreferences(storage)).toEqual(DEFAULT_UI_PREFERENCES);
    });

    it('T2-F6-03: out-of-range zoomPercent (5, 999, NaN) sanitizes safely within [25, 400]', () => {
      const storage = new MemoryStorage();
      storage.setItem(UI_PREFERENCES_STORAGE_KEY, JSON.stringify({ zoomPercent: 5 }));
      expect(loadPreferences(storage).zoomPercent).toBe(25);

      storage.setItem(UI_PREFERENCES_STORAGE_KEY, JSON.stringify({ zoomPercent: 999 }));
      expect(loadPreferences(storage).zoomPercent).toBe(400);

      storage.setItem(UI_PREFERENCES_STORAGE_KEY, JSON.stringify({ zoomPercent: 'NaN' }));
      expect(loadPreferences(storage).zoomPercent).toBe(100);
    });

    it('T2-F6-04: renameProject or duplicateProject on missing ID rejects with descriptive StorageError', async () => {
      const svc = createProjectStorageService({
        localStorage: new MemoryStorage(),
        idbFactory: new MemoryIDBFactory(),
      });
      await expect(svc.renameProject('ghost', 'indexeddb', 'NewTitle')).rejects.toThrow(
        StorageError,
      );
      await expect(svc.duplicateProject('ghost', 'localstorage')).rejects.toThrow(StorageError);
      svc.close();
    });

    it('T2-F6-05: deleting active project from storage preserves live schematic and allows re-save', async () => {
      const h = await makeHarness();
      h.workspace.placeComponent('gate_and', { x: 2, y: 2 });
      expect(await h.workspace.saveActiveProject('indexeddb')).toBe(true);

      await h.workspace.openProjectManagerModal();
      const summary = h.workspace.projectsList[0];
      expect(summary).toBeDefined();
      if (!summary) return;
      h.workspace.requestDeleteProject(summary);
      await h.workspace.confirmDeleteProject();

      expect(h.workspace.activeProject.schematic.components).toHaveLength(1);
      expect(h.workspace.isDirty).toBe(true);
      expect(await h.workspace.saveActiveProject('indexeddb')).toBe(true);
      expect(h.workspace.isDirty).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // F7: Atomic QuotaExceededError Rollback Boundaries
  // ---------------------------------------------------------------------------
  describe('F7: Quota Rollback Boundaries', () => {
    it('T2-F7-01: filling MemoryStorage near quota then exceeding leaves existing keys intact', async () => {
      const storage = new MemoryStorage({ maxBytes: 4_096 });
      const svc = createProjectStorageService({
        localStorage: storage,
        idbFactory: new MemoryIDBFactory(),
        localStorageLimitBytes: 4_096,
      });
      await svc.saveProject(createEmptyProject('ok-1', 'Small'), 'localstorage');
      const snap = storage.snapshot();

      const alloc = new ComponentIdAllocator();
      const big = buildOversizedProject(alloc, 4_000);
      const res = await svc.saveProject(big, 'localstorage');
      expect(res.ok).toBe(false);
      expect(storage.snapshot()).toEqual(snap);
      svc.close();
    });

    it('T2-F7-02: overwriting existing project past quota restores prior version atomically', () => {
      const storage = new MemoryStorage({ maxBytes: 4_096 });
      const store = new LocalStorageProjectStore({ storage, estimatedLimitBytes: 4_096 });
      const original = createEmptyProject('p1', 'Original');
      store.put(original);
      const beforeSnap = storage.snapshot();

      const alloc = new ComponentIdAllocator();
      const big = {
        ...buildOversizedProject(alloc, 8_192),
        id: 'p1',
        title: 'BlownUp',
      };
      expect(() => store.put(big)).toThrow(QuotaExceededStorageError);
      expect(storage.snapshot()).toEqual(beforeSnap);
      expect(store.get('p1')?.title).toBe('Original');
    });

    it('T2-F7-03: multi-key write failure on index key rolls back payload key atomically', () => {
      const storage = new MemoryStorage();
      const store = new LocalStorageProjectStore({ storage });
      store.put(createEmptyProject('first', 'First'));
      const beforeSnap = storage.snapshot();

      // Wrap storage so index key throws QuotaExceededError after payload write succeeds
      const failingIndexStorage = {
        get length() {
          return storage.length;
        },
        key: (i: number) => storage.key(i),
        getItem: (k: string) => storage.getItem(k),
        removeItem: (k: string) => storage.removeItem(k),
        clear: () => storage.clear(),
        setItem: (k: string, v: string) => {
          if (k === LOCAL_STORAGE_INDEX_KEY) {
            throw new DOMException('Quota exceeded on index write.', 'QuotaExceededError');
          }
          storage.setItem(k, v);
        },
      };
      const storeWithFault = new LocalStorageProjectStore({ storage: failingIndexStorage });
      expect(() => storeWithFault.put(createEmptyProject('second', 'Second'))).toThrow(
        QuotaExceededStorageError,
      );
      expect(storage.snapshot()).toEqual(beforeSnap);
    });

    it('T2-F7-04: QuotaExceededError during savePreferences fails gracefully without crashing workspace', async () => {
      const h = await makeHarness();
      h.storage.setQuotaLimitBytes(0);
      expect(() => h.workspace.toggleGridVisible()).not.toThrow();
      expect(h.workspace.preferences.gridVisible).toBe(false);
    });

    it('T2-F7-05: repeated QuotaExceededError retries keep MemoryStorage.snapshot invariant', async () => {
      const storage = new MemoryStorage({ maxBytes: 4_096 });
      const svc = createProjectStorageService({
        localStorage: storage,
        idbFactory: new MemoryIDBFactory(),
        localStorageLimitBytes: 4_096,
      });
      await svc.saveProject(createEmptyProject('base', 'Base'), 'localstorage');
      const snap = storage.snapshot();

      const alloc = new ComponentIdAllocator();
      const big = buildOversizedProject(alloc, 8_192);
      for (let i = 0; i < 3; i++) {
        const res = await svc.saveProject(big, 'localstorage');
        expect(res.ok).toBe(false);
        expect(storage.snapshot()).toEqual(snap);
      }
      svc.close();
    });
  });

  // ---------------------------------------------------------------------------
  // F8: Portable .json Bundle Boundaries
  // ---------------------------------------------------------------------------
  describe('F8: Portable .json Bundle Boundaries', () => {
    it('T2-F8-01: importBundle rejects malformed JSON syntax with StorageError', () => {
      const svc = createProjectStorageService({
        localStorage: new MemoryStorage(),
        idbFactory: new MemoryIDBFactory(),
      });
      expect(() => svc.importBundle('{not json')).toThrow(StorageError);
      svc.close();
    });

    it('T2-F8-02: importBundle rejects unsupported or missing schemaVersion cleanly', () => {
      const svc = createProjectStorageService({
        localStorage: new MemoryStorage(),
        idbFactory: new MemoryIDBFactory(),
      });
      const badVer = JSON.stringify({
        format: 'circuits-project-bundle',
        schemaVersion: 99,
        exportedAt: '2026-01-01T00:00:00.000Z',
        project: createEmptyProject('x', 'X'),
        customIcs: [],
      });
      expect(() => svc.importBundle(badVer)).toThrow(StorageError);
      svc.close();
    });

    it('T2-F8-03: importBundle rejects bundle missing transitively referenced custom IC definition', () => {
      const svc = createProjectStorageService({
        localStorage: new MemoryStorage(),
        idbFactory: new MemoryIDBFactory(),
      });
      const alloc = new ComponentIdAllocator();
      const project = createEmptyProject('missing-ic', 'MissingIC');
      const withMissing = {
        ...project,
        schematic: {
          components: [
            {
              id: alloc.allocate(),
              typeId: 'custom_missing_ic' as const,
              ...makeGridCoords(0, 0),
              rotation: 0 as const,
              label: '',
              params: {},
            },
          ],
          wires: [],
        },
      };
      const badBundle = JSON.stringify({
        format: 'circuits-project-bundle',
        schemaVersion: 1,
        exportedAt: '2026-01-01T00:00:00.000Z',
        project: withMissing,
        customIcs: [],
      });
      expect(() => svc.importBundle(badBundle)).toThrow(StorageError);
      svc.close();
    });

    it('T2-F8-04: importBundle rejects bundle with cyclic customIcs (A -> B -> A)', () => {
      const svc = createProjectStorageService({
        localStorage: new MemoryStorage(),
        idbFactory: new MemoryIDBFactory(),
      });
      const alloc = new ComponentIdAllocator();
      const icA: SubcircuitDefinition = {
        id: asSubcircuitId('a'),
        typeId: 'custom_a',
        name: 'A',
        inputs: [],
        outputs: [],
        schematic: {
          components: [
            {
              id: alloc.allocate(),
              typeId: 'custom_b',
              ...makeGridCoords(0, 0),
              rotation: 0,
              label: '',
              params: {},
            },
          ],
          wires: [],
        },
        updatedAt: '2026-01-01T00:00:00.000Z',
      };
      const icB: SubcircuitDefinition = {
        ...icA,
        id: asSubcircuitId('b'),
        typeId: 'custom_b',
        name: 'B',
        schematic: {
          components: [
            {
              id: alloc.allocate(),
              typeId: 'custom_a',
              ...makeGridCoords(0, 0),
              rotation: 0,
              label: '',
              params: {},
            },
          ],
          wires: [],
        },
      };
      const cyclicBundle = JSON.stringify({
        format: 'circuits-project-bundle',
        schemaVersion: 1,
        exportedAt: '2026-01-01T00:00:00.000Z',
        project: createEmptyProject('cyc', 'Cyclic'),
        customIcs: [icA, icB],
      });
      expect(() => svc.importBundle(cyclicBundle)).toThrow(StorageError);
      svc.close();
    });

    it('T2-F8-05: importBundle rejects out-of-range ComponentId (0 or MAX_SAFE_COMPONENT_ID + 1)', () => {
      const svc = createProjectStorageService({
        localStorage: new MemoryStorage(),
        idbFactory: new MemoryIDBFactory(),
      });
      for (const badId of [0, MAX_SAFE_COMPONENT_ID + 1]) {
        const bundle = JSON.stringify({
          format: 'circuits-project-bundle',
          schemaVersion: 1,
          exportedAt: '2026-01-01T00:00:00.000Z',
          project: {
            ...createEmptyProject('bad-id', 'BadID'),
            schematic: {
              components: [
                {
                  id: badId,
                  typeId: 'gate_not',
                  x: 0,
                  y: 0,
                  rotation: 0,
                  label: '',
                  params: {},
                },
              ],
              wires: [],
            },
          },
          customIcs: [],
        });
        expect(() => svc.importBundle(bundle)).toThrow();
      }
      svc.close();
    });
  });

  // ---------------------------------------------------------------------------
  // F9: Svelte 5 Reactive Model Boundaries
  // ---------------------------------------------------------------------------
  describe('F9: WorkspaceLogic Reactive Boundaries', () => {
    it('T2-F9-01: compile failure blocks worker upload, retains last valid netlist, and populates diagnostics', async () => {
      const alloc = new ComponentIdAllocator();
      const md = buildMultiDriverContentionCircuit(alloc);
      const h = await makeHarness();
      const sw1 = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 0 },
        { params: { defaultState: 0 } },
      );
      await h.workspace.waitForWorkerSync();
      const prevAppliedGen = h.workspace.telemetry.appliedNetlistGen;
      expect(sw1).not.toBeNull();

      // Inject conflicting wires via AddWiresCommand via a second harness starting valid then shorting
      const h2 = await makeHarness();
      const a = h2.workspace.placeComponent('io_switch', { x: 0, y: 0 });
      const b = h2.workspace.placeComponent('io_switch', { x: 0, y: 4 });
      expect(a && b).toBeTruthy();
      if (!a || !b) return;
      await h2.workspace.waitForWorkerSync();
      const validGen = h2.workspace.telemetry.appliedNetlistGen;

      const aOut = getComponentPinWorldPositions(a)[0];
      const bOut = getComponentPinWorldPositions(b)[0];
      if (!aOut || !bOut) return;
      h2.workspace.addWires([
        { id: asWireId('short1'), x1: aOut.x, y1: aOut.y, x2: bOut.x, y2: bOut.y, bitWidth: 1 },
      ]);
      await h2.workspace.waitForWorkerSync();

      expect(h2.workspace.hasCompileErrors).toBe(true);
      expect(h2.workspace.compileDiagnostics[0]?.code).toBe('MULTI_DRIVER_CONTENTION');
      expect(h2.workspace.telemetry.appliedNetlistGen).toBe(validGen);
      expect(prevAppliedGen).toBeGreaterThanOrEqual(2);
      void md;
    });

    it('T2-F9-02: editing io_switch.defaultState updates output at tick===0 unactuated, preserves when tick>0', async () => {
      const h = await makeHarness();
      const sw = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 0 },
        { params: { defaultState: 0 } },
      );
      expect(sw).not.toBeNull();
      if (!sw) return;
      await h.workspace.waitForWorkerSync();
      expect(h.workspace.getComponentPinStates(sw.id).out).toBe(0);

      h.workspace.updateComponentProps(sw.id, { params: { defaultState: 1 } });
      await h.workspace.waitForWorkerSync();
      expect(h.workspace.getComponentPinStates(sw.id).out).toBe(1);

      await h.workspace.stepTick();
      h.workspace.updateComponentProps(sw.id, { params: { defaultState: 0 } });
      await h.workspace.waitForWorkerSync();
      expect(h.workspace.getComponentPinStates(sw.id).out).toBe(1);
    });

    it('T2-F9-03: shortening io_clock.halfPeriodTicks from 100 to 2 mid-cycle clamps next edge <= 2 ticks', async () => {
      const alloc = new ComponentIdAllocator();
      const blinker = buildClockedBlinkerCircuit(alloc, { halfPeriodTicks: 100 });
      const h = await makeHarness({
        initialProject: {
          ...createEmptyProject('clk-clamp', 'Clamp'),
          schematic: blinker.schematic,
        },
      });
      const clk = h.workspace.activeProject.schematic.components.find(
        (c) => c.typeId === 'io_clock',
      );
      expect(clk).toBeDefined();
      if (!clk) return;

      await h.workspace.stepTick(); // tick = 1
      h.workspace.updateComponentProps(clk.id, { params: { halfPeriodTicks: 2 } });
      await h.workspace.waitForWorkerSync();

      await h.workspace.stepClockEdge();
      expect(h.workspace.telemetry.tick).toBeLessThanOrEqual(3n);
      expect(h.workspace.getComponentPinStates(clk.id).out).toBe(1);
    });

    it('T2-F9-04: arena growth (nodeCount > initialMaxNodes) reallocates Gen 2 without losing pending button pokes', async () => {
      const h = await makeHarness({ initialMaxNodes: 64, ringCapacity: 64 });
      const btn = h.workspace.placeComponent('io_button', { x: 0, y: 0 });
      expect(btn).not.toBeNull();
      if (!btn) return;
      await h.workspace.waitForWorkerSync();

      h.workspace.pressButton(btn.id);
      // Place 35 inverters (2 nodes each -> 70 nodes > 64) to trigger Gen 2 arena reallocation
      for (let i = 0; i < 35; i++) {
        h.workspace.placeComponent('gate_not', {
          x: (i % 10) * 4,
          y: (Math.floor(i / 10) + 1) * 4,
        });
      }
      await h.workspace.waitForWorkerSync();
      expect(h.workspace.telemetry.activeNodeCount).toBeGreaterThan(64);
      expect(h.workspace.getComponentPinStates(btn.id).out).toBe(1);

      h.workspace.releaseButton(btn.id);
      await h.workspace.setRunState(false);
      expect(h.workspace.getComponentPinStates(btn.id).out).toBe(0);
    });

    it('T2-F9-05: calling workspace actions after dispose() does not throw unhandled errors', async () => {
      const h = await makeHarness();
      h.dispose();
      expect(() => h.workspace.placeComponent('gate_not', { x: 0, y: 0 })).not.toThrow();
      expect(() => h.workspace.toggleGridVisible()).not.toThrow();
      await expect(h.workspace.stepTick()).resolves.toBeUndefined();
      await expect(h.workspace.saveActiveProject()).resolves.toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // F10: Top Transport & Telemetry Bar Boundaries
  // ---------------------------------------------------------------------------
  describe('F10: TopBar Transport Boundaries', () => {
    it('T2-F10-01: stepTick and stepClockEdge implicitly pause Running simulation and step once', async () => {
      const h = await makeHarness();
      h.workspace.placeComponent('io_clock', { x: 0, y: 0 }, { params: { halfPeriodTicks: 5 } });
      await h.workspace.waitForWorkerSync();

      await h.workspace.setRunState(true);
      expect(h.workspace.simStatus).toBe(SIM_STATUS_RUNNING);
      await h.workspace.stepTick();
      expect(h.workspace.simStatus).toBe(SIM_STATUS_PAUSED);
      expect(h.workspace.telemetry.tick).toBe(1n);

      await h.workspace.setRunState(true);
      await h.workspace.stepClockEdge();
      expect(h.workspace.simStatus).toBe(SIM_STATUS_PAUSED);
      expect(h.workspace.telemetry.tick).toBe(5n);
    });

    it('T2-F10-02: undo at root and redo at tip are no-ops keeping netlistGeneration and isDirty unchanged', async () => {
      const h = await makeHarness();
      const genBefore = h.workspace.netlistGeneration;
      expect(h.workspace.undo()).toBe(false);
      expect(h.workspace.redo()).toBe(false);
      expect(h.workspace.netlistGeneration).toBe(genBefore);
      expect(h.workspace.isDirty).toBe(false);
    });

    it('T2-F10-03: invalid SetTargetHz (0, -10, NaN, Infinity) is guarded in UI and rejected by worker', async () => {
      const h = await makeHarness();
      for (const bad of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
        await h.workspace.setTargetHz(bad);
        expect(h.workspace.targetHz).toBe(1);
        await expect(h.simClient.setTargetHz(bad)).rejects.toThrow(SimulationBridgeError);
      }

      // Direct worker protocol check returns CommandError INVALID_COMMAND_ARGS
      const workerMessages: WorkerToMainMessage[] = [];
      let listener: ((ev: { readonly data: MainToWorkerMessage }) => void) | null = null;
      const port: WorkerMessagePort = {
        addEventListener: (_type, l) => {
          listener = l;
        },
        postMessage: (m) => workerMessages.push(m),
      };
      const runtime = createWorkerRuntime(port);
      try {
        (listener as ((ev: { readonly data: MainToWorkerMessage }) => void) | null)?.({
          data: { type: 'SetTargetHz', requestId: 42, targetHz: 0 },
        });
        expect(
          workerMessages.some(
            (m) => m.type === 'CommandError' && m.code === 'INVALID_COMMAND_ARGS',
          ),
        ).toBe(true);
      } finally {
        runtime.dispose();
      }
    });

    it('T2-F10-04: reset keeps held button High while resetting io_clock to 0 and io_switch to defaultState', async () => {
      const h = await makeHarness();
      const btn = h.workspace.placeComponent('io_button', { x: 0, y: 0 });
      const sw = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 4 },
        { params: { defaultState: 0 } },
      );
      const clk = h.workspace.placeComponent(
        'io_clock',
        { x: 0, y: 8 },
        { params: { halfPeriodTicks: 2 } },
      );
      expect(btn && sw && clk).toBeTruthy();
      if (!btn || !sw || !clk) return;
      await h.workspace.waitForWorkerSync();

      h.workspace.pressButton(btn.id);
      h.workspace.toggleSwitch(sw.id);
      await h.workspace.stepClockEdge();
      expect(h.workspace.getComponentPinStates(clk.id).out).toBe(1);

      await h.workspace.reset();
      expect(h.workspace.getComponentPinStates(btn.id).out).toBe(1);
      expect(h.workspace.getComponentPinStates(sw.id).out).toBe(0);
      expect(h.workspace.getComponentPinStates(clk.id).out).toBe(0);
    });

    it('T2-F10-05: Unicode/long project titles persist verbatim and clear isDirty only after save resolves', async () => {
      const h = await makeHarness();
      const longTitle = `ALU_Δ_8bit_${'X'.repeat(80)}`;
      h.workspace.renameProject(longTitle);
      expect(h.workspace.isDirty).toBe(true);
      expect(h.workspace.activeProject.title).toBe(longTitle);

      const ok = await h.workspace.saveActiveProject('indexeddb');
      expect(ok).toBe(true);
      expect(h.workspace.isDirty).toBe(false);
      const reloaded = await h.storageService.loadProject(
        h.workspace.activeProject.id,
        'indexeddb',
      );
      expect(reloaded?.title).toBe(longTitle);
    });
  });

  // ---------------------------------------------------------------------------
  // F11: Searchable Parts Palette Boundaries
  // ---------------------------------------------------------------------------
  describe('F11: Searchable Parts Palette Boundaries', () => {
    it('T2-F11-01: zero-match palette search returns empty array safely', async () => {
      const h = await makeHarness();
      h.workspace.setPaletteSearchQuery('zzzz_no_match');
      expect(h.workspace.filteredCatalog).toEqual([]);
    });

    it('T2-F11-02: whitespace-padded mixed-case query ("  NaNd  ") matches gate_nand', async () => {
      const h = await makeHarness();
      h.workspace.setPaletteSearchQuery('  NaNd  ');
      expect(h.workspace.filteredCatalog.map((d) => d.typeId)).toEqual(['gate_nand']);
    });

    it('T2-F11-03: Escape when search is empty and part is armed disarms placement without opening modals', async () => {
      const h = await makeHarness();
      h.workspace.armPlacement('gate_not');
      const res = h.dispatchKeydown({ key: 'Escape', targetTagName: 'BODY' });
      expect(res.handled).toBe(true);
      expect(h.workspace.armedComponentTypeId).toBeNull();
      expect(h.workspace.activeModal).toBe('none');
    });

    it('T2-F11-04: toggling paletteCollapsed preserves search query and catalog items on clear', async () => {
      const h = await makeHarness();
      h.workspace.setPaletteSearchQuery('and');
      h.workspace.togglePaletteCollapsed();
      expect(h.workspace.preferences.paletteCollapsed).toBe(true);
      expect(h.workspace.paletteSearchQuery).toBe('and');
      h.workspace.setPaletteSearchQuery('');
      expect(h.workspace.filteredCatalog).toHaveLength(25);
    });

    it('T2-F11-05: placeComponent guards unknown typeIds and invalid NaN grid coordinates cleanly', async () => {
      const h = await makeHarness();
      expect(h.workspace.placeComponent('custom_unknown')).toBeNull();
      expect(() => h.workspace.placeComponent('gate_not', { x: Number.NaN, y: 0 })).toThrow(
        RangeError,
      );
      expect(h.workspace.activeProject.schematic.components).toHaveLength(0);
    });
  });

  // ---------------------------------------------------------------------------
  // F12: Central Viewport & CanvasPlaceholderList Boundaries
  // ---------------------------------------------------------------------------
  describe('F12: Viewport & CanvasPlaceholderList Boundaries', () => {
    it('T2-F12-01: pressButton followed by window.blur guarantees ButtonSet(0) so button never sticks High', async () => {
      const h = await makeHarness();
      const btn = h.workspace.placeComponent('io_button', { x: 0, y: 0 });
      expect(btn).not.toBeNull();
      if (!btn) return;
      await h.workspace.waitForWorkerSync();

      h.workspace.pressButton(btn.id);
      expect(h.workspace.heldButtons.has(btn.id)).toBe(true);
      h.dispatchWindowBlur();
      await h.workspace.setRunState(false);

      expect(h.workspace.heldButtons.has(btn.id)).toBe(false);
      expect(h.workspace.getComponentPinStates(btn.id).out).toBe(0);
    });

    it('T2-F12-02: zoom controls clamp strictly within [25%, 400%]', async () => {
      const h = await makeHarness();
      h.workspace.setZoomPercent(25);
      h.workspace.zoomOut();
      expect(h.workspace.preferences.zoomPercent).toBe(25);

      h.workspace.setZoomPercent(400);
      h.workspace.zoomIn();
      expect(h.workspace.preferences.zoomPercent).toBe(400);
    });

    it('T2-F12-03: calling resetZoom (Fit) on empty schematic resets zoom cleanly to 100 without NaN', async () => {
      const h = await makeHarness();
      h.workspace.setZoomPercent(250);
      h.workspace.resetZoom();
      expect(h.workspace.preferences.zoomPercent).toBe(100);
      expect(Number.isNaN(h.workspace.preferences.zoomPercent)).toBe(false);
    });

    it('T2-F12-04: toggling io_switch while Paused updates output immediately without changing selection', async () => {
      const h = await makeHarness();
      const sw = h.workspace.placeComponent(
        'io_switch',
        { x: 0, y: 0 },
        { params: { defaultState: 0 } },
      );
      const led = h.workspace.placeComponent('io_led', { x: 4, y: 0 });
      expect(sw && led).toBeTruthy();
      if (!sw || !led) return;
      h.workspace.selectComponent(led.id);
      await h.workspace.waitForWorkerSync();

      h.workspace.toggleSwitch(sw.id);
      expect(h.workspace.selectedComponentIds).toEqual([led.id]);
      expect(h.workspace.getComponentPinStates(sw.id).out).toBe(1);
    });

    it('T2-F12-05: additive multi-select, deselect, and mid-edit delete update Mode A1/A2/A3 cleanly', async () => {
      const h = await makeHarness();
      const a = h.workspace.placeComponent('gate_not', { x: 0, y: 0 });
      const b = h.workspace.placeComponent('gate_and', { x: 4, y: 0 });
      expect(a && b).toBeTruthy();
      if (!a || !b) return;

      h.workspace.selectComponent(a.id);
      expect(h.workspace.inspectorMode).toBe('single');
      h.workspace.selectComponent(b.id, true);
      expect(h.workspace.inspectorMode).toBe('multi');

      h.workspace.deleteComponents([b.id]);
      expect(h.workspace.inspectorMode).toBe('single');
      h.workspace.selectComponent(a.id, true); // toggle off
      expect(h.workspace.inspectorMode).toBe('empty');
    });
  });

  // ---------------------------------------------------------------------------
  // F13: Property Inspector Boundaries
  // ---------------------------------------------------------------------------
  describe('F13: Property Inspector Boundaries', () => {
    it('T2-F13-01: invalid io_clock.halfPeriodTicks (0, -1, 1.5, NaN) is ignored cleanly', async () => {
      const h = await makeHarness();
      const clk = h.workspace.placeComponent(
        'io_clock',
        { x: 0, y: 0 },
        { params: { halfPeriodTicks: 10 } },
      );
      expect(clk).not.toBeNull();
      if (!clk) return;

      for (const bad of [0, -1, 1.5, Number.NaN]) {
        h.workspace.updateComponentProps(clk.id, { params: { halfPeriodTicks: bad } });
      }
      expect(h.workspace.activeProject.schematic.components[0]?.params.halfPeriodTicks).toBe(10);
      expect(h.workspace.hasCompileErrors).toBe(false);
    });

    it('T2-F13-02: deleting single selected component switches Inspector from single to empty cleanly', async () => {
      const h = await makeHarness();
      const g = h.workspace.placeComponent('gate_or', { x: 2, y: 2 });
      expect(g).not.toBeNull();
      expect(h.workspace.inspectorMode).toBe('single');
      h.workspace.deleteSelected();
      expect(h.workspace.inspectorMode).toBe('empty');
      expect(h.workspace.selectedComponents).toEqual([]);
    });

    it('T2-F13-03: selecting 2+ heterogeneous components enters Mode A3 multi-select', async () => {
      const h = await makeHarness();
      const sw = h.workspace.placeComponent('io_switch', { x: 0, y: 0 });
      const clk = h.workspace.placeComponent('io_clock', { x: 4, y: 0 });
      const gate = h.workspace.placeComponent('gate_and', { x: 8, y: 0 });
      expect(sw && clk && gate).toBeTruthy();
      if (!sw || !clk || !gate) return;

      h.workspace.selectComponents([sw.id, clk.id, gate.id]);
      expect(h.workspace.inspectorMode).toBe('multi');
      expect(h.workspace.selectedComponents.map((c) => c.typeId)).toEqual([
        'io_switch',
        'io_clock',
        'gate_and',
      ]);
    });

    it('T2-F13-04: clearing port_input label causes Modal 03B packageValidation to block', async () => {
      const h = await makeHarness();
      const p = h.workspace.placeComponent('port_input', { x: 0, y: 0 }, { label: 'in0' });
      expect(p).not.toBeNull();
      if (!p) return;

      h.workspace.updateComponentProps(p.id, { label: '' });
      h.workspace.openPackageIcModal();
      h.workspace.setPackageIcName('MyIC');
      expect(h.workspace.confirmPackageIc()).toBe(false);
      expect(
        h.workspace.packageValidation.diagnostics.some((d) => d.code === 'INVALID_PORT_NAME'),
      ).toBe(true);
    });

    it('T2-F13-05: renaming project to empty or whitespace preserves previous valid title', async () => {
      const h = await makeHarness();
      h.workspace.renameProject('ValidTitle');
      h.workspace.renameProject('   ');
      h.workspace.renameProject('');
      expect(h.workspace.activeProject.title).toBe('ValidTitle');
    });
  });

  // ---------------------------------------------------------------------------
  // F14: Status Strip & Global Shortcut Boundaries
  // ---------------------------------------------------------------------------
  describe('F14: Status Strip & Shortcut Boundaries', () => {
    it('T2-F14-01: global shortcuts V/W/R/Shift+R/Delete/Backspace/Space are ignored inside form inputs', async () => {
      const h = await makeHarness();
      const g = h.workspace.placeComponent('gate_not', { x: 0, y: 0 });
      expect(g).not.toBeNull();

      for (const targetTagName of ['INPUT', 'TEXTAREA', 'SELECT'] as const) {
        for (const key of ['v', 'w', 'r', 'R', 'Delete', 'Backspace', ' ']) {
          const res = h.dispatchKeydown({ key, shiftKey: key === 'R', targetTagName });
          expect(res.handled).toBe(false);
        }
      }
      const editableRes = h.dispatchKeydown({ key: 'Delete', isContentEditable: true });
      expect(editableRes.handled).toBe(false);
      expect(h.workspace.toolMode).toBe('select');
      expect(h.workspace.activeProject.schematic.components).toHaveLength(1);
      expect(h.workspace.selectedComponents[0]?.rotation).toBe(0);
    });

    it('T2-F14-02: Escape inside INPUT clears search without deleting selected canvas components', async () => {
      const h = await makeHarness();
      h.workspace.placeComponent('gate_not', { x: 0, y: 0 });
      h.workspace.setPaletteSearchQuery('gate');
      const res = h.dispatchKeydown({ key: 'Escape', targetTagName: 'INPUT' });
      expect(res.handled).toBe(true);
      expect(h.workspace.paletteSearchQuery).toBe('');
      expect(h.workspace.activeProject.schematic.components).toHaveLength(1);
    });

    it('T2-F14-03: R with nothing selected rotates ghostRotation without mutating placed parts or isDirty', async () => {
      const h = await makeHarness();
      h.workspace.placeComponent('gate_not', { x: 0, y: 0 });
      await h.workspace.saveActiveProject();
      h.workspace.clearSelection();

      for (const expected of [90, 180, 270, 0] as const) {
        h.dispatchKeydown({ key: 'r', targetTagName: 'BODY' });
        expect(h.workspace.ghostRotation).toBe(expected);
      }
      expect(h.workspace.isDirty).toBe(false);
      expect(h.workspace.activeProject.schematic.components[0]?.rotation).toBe(0);
    });

    it('T2-F14-04: StatusStrip reflects compile error flag and SAB isolation loss accurately', async () => {
      const h = await makeHarness({ crossOriginIsolated: false, strictIsolation: false });
      expect(h.workspace.isSabIsolated).toBe(false);
      expect(h.workspace.isolationError?.code).toBe('CROSS_ORIGIN_ISOLATION_MISSING');

      const a = h.workspace.placeComponent('io_switch', { x: 0, y: 0 });
      const b = h.workspace.placeComponent('io_switch', { x: 0, y: 4 });
      if (!a || !b) return;
      const aOut = getComponentPinWorldPositions(a)[0];
      const bOut = getComponentPinWorldPositions(b)[0];
      if (!aOut || !bOut) return;
      h.workspace.addWires([
        { id: asWireId('err'), x1: aOut.x, y1: aOut.y, x2: bOut.x, y2: bOut.y, bitWidth: 1 },
      ]);
      expect(h.workspace.hasCompileErrors).toBe(true);
    });

    it('T2-F14-05: Ctrl/Cmd+S over localStorage quota opens QuotaExceededModal cleanly without unhandled rejection', async () => {
      const h = await makeHarness({
        localStorageQuotaBytes: 4_096,
        defaultBackend: 'localstorage',
      });
      const alloc = new ComponentIdAllocator();
      const big = buildOversizedProject(alloc, 8_192);
      for (const c of big.schematic.components) {
        h.workspace.placeComponent(c.typeId, { x: c.x, y: c.y }, { label: c.label });
      }
      const res = h.dispatchKeydown({ key: 's', ctrlKey: true, targetTagName: 'BODY' });
      expect(res.handled).toBe(true);
      await vi.waitFor(() => {
        expect(h.workspace.activeModal).toBe('quota-exceeded');
      });
    });
  });

  // ---------------------------------------------------------------------------
  // F15: 3 Wireframed Modals Boundaries
  // ---------------------------------------------------------------------------
  describe('F15: Wireframed Modals Boundaries', () => {
    it('T2-F15-01: New/Open in Modal 03A while isDirty triggers pendingUnsavedAction guard', async () => {
      const h = await makeHarness();
      await h.workspace.saveActiveProject('indexeddb');
      const id = h.workspace.activeProject.id;

      h.workspace.placeComponent('gate_not', { x: 0, y: 0 });
      expect(h.workspace.isDirty).toBe(true);

      await h.workspace.openProjectManagerModal();
      await h.workspace.requestNewBlankProject();
      expect(h.workspace.pendingUnsavedAction).toEqual({ type: 'new-blank' });
      await h.workspace.resolvePendingUnsavedAction('cancel');
      expect(h.workspace.pendingUnsavedAction).toBeNull();
      expect(h.workspace.activeProject.schematic.components).toHaveLength(1);

      await h.workspace.requestOpenProject(id, 'indexeddb');
      expect(h.workspace.pendingUnsavedAction?.type).toBe('open-project');
    });

    it('T2-F15-02: Modal 03B blocks packaging for 0 ports, duplicate ports, driven input port, and cyclic IC', async () => {
      const h = await makeHarness();
      h.workspace.openPackageIcModal();
      h.workspace.setPackageIcName('Empty');
      expect(h.workspace.confirmPackageIc()).toBe(false);
      expect(h.workspace.activeModal).toBe('package-ic');
      expect(h.workspace.modalError).toBeTruthy();
      expect(
        h.workspace.packageValidation.diagnostics.some((d) => d.code === 'EMPTY_IC_PORTS'),
      ).toBe(true);
      h.workspace.closeModal();

      const p1 = h.workspace.placeComponent('port_input', { x: 0, y: 0 }, { label: 'a' });
      const p2 = h.workspace.placeComponent('port_input', { x: 0, y: 4 }, { label: 'a' });
      expect(p1 && p2).toBeTruthy();
      h.workspace.openPackageIcModal();
      h.workspace.setPackageIcName('Dup');
      expect(h.workspace.confirmPackageIc()).toBe(false);
      expect(h.workspace.activeModal).toBe('package-ic');
      expect(h.workspace.modalError).toBeTruthy();
      expect(
        h.workspace.packageValidation.diagnostics.some((d) => d.code === 'DUPLICATE_PORT_NAME'),
      ).toBe(true);
      h.workspace.closeModal();

      if (p2) {
        h.workspace.deleteComponents([p2.id]);
      }
      const inv = h.workspace.placeComponent('gate_not', { x: 4, y: 0 });
      if (p1 && inv) {
        const p1Out = getComponentPinWorldPositions(p1)[0];
        const invOut = getComponentPinWorldPositions(inv).find((p) => p.name === 'out');
        if (p1Out && invOut) {
          h.workspace.addWires([
            {
              id: asWireId('drv'),
              x1: p1Out.x,
              y1: p1Out.y,
              x2: invOut.x,
              y2: invOut.y,
              bitWidth: 1,
            },
          ]);
        }
      }
      h.workspace.openPackageIcModal();
      h.workspace.setPackageIcName('Driven');
      expect(h.workspace.confirmPackageIc()).toBe(false);
      expect(h.workspace.activeModal).toBe('package-ic');
      expect(h.workspace.modalError).toBeTruthy();
      expect(
        h.workspace.packageValidation.diagnostics.some(
          (d) => d.code === 'INPUT_PORT_DRIVEN_INTERNALLY',
        ),
      ).toBe(true);
      h.workspace.closeModal();

      // (d) Cyclic IC packaging check (transitive + direct cycle via Modal 03B)
      const hCyc = await makeHarness();
      const aIn = hCyc.workspace.placeComponent('port_input', { x: 0, y: 0 }, { label: 'in' });
      const aOut = hCyc.workspace.placeComponent('port_output', { x: 6, y: 0 }, { label: 'out' });
      expect(aIn && aOut).toBeTruthy();
      if (aIn && aOut) {
        const pinIn = getComponentPinWorldPositions(aIn)[0];
        const pinOut = getComponentPinWorldPositions(aOut)[0];
        if (pinIn && pinOut) {
          hCyc.workspace.addWires([
            {
              id: asWireId('cyc-a-w'),
              x1: pinIn.x,
              y1: pinIn.y,
              x2: pinOut.x,
              y2: pinOut.y,
              bitWidth: 1,
            },
          ]);
        }
      }
      hCyc.workspace.openPackageIcModal();
      hCyc.workspace.setPackageIcName('Cycle A');
      expect(hCyc.workspace.confirmPackageIc()).toBe(true);

      hCyc.workspace.deleteComponents(
        hCyc.workspace.activeProject.schematic.components.map((c) => c.id),
      );
      const bIn = hCyc.workspace.placeComponent('port_input', { x: 0, y: 0 }, { label: 'in' });
      const bIcA = hCyc.workspace.placeComponent('custom_cycle_a', { x: 4, y: 0 });
      const bOut = hCyc.workspace.placeComponent('port_output', { x: 10, y: 0 }, { label: 'out' });
      expect(bIn && bIcA && bOut).toBeTruthy();
      const defA = hCyc.workspace.activeProject.customIcs.find(
        (ic) => ic.typeId === 'custom_cycle_a',
      );
      if (bIn && bIcA && bOut && defA) {
        const bInPin = getComponentPinWorldPositions(bIn)[0];
        const bOutPin = getComponentPinWorldPositions(bOut)[0];
        const icPins = getComponentPinWorldPositions(bIcA, createCustomIcRegistry([defA]));
        const icIn = icPins.find((p) => p.direction === 'input');
        const icOut = icPins.find((p) => p.direction === 'output');
        if (bInPin && bOutPin && icIn && icOut) {
          hCyc.workspace.addWires([
            {
              id: asWireId('cyc-b-1'),
              x1: bInPin.x,
              y1: bInPin.y,
              x2: icIn.x,
              y2: icIn.y,
              bitWidth: 1,
            },
            {
              id: asWireId('cyc-b-2'),
              x1: icOut.x,
              y1: icOut.y,
              x2: bOutPin.x,
              y2: bOutPin.y,
              bitWidth: 1,
            },
          ]);
        }
      }
      hCyc.workspace.openPackageIcModal();
      hCyc.workspace.setPackageIcName('Cycle B');
      expect(hCyc.workspace.confirmPackageIc()).toBe(true);

      hCyc.workspace.deleteComponents(
        hCyc.workspace.activeProject.schematic.components.map((c) => c.id),
      );
      const cIn = hCyc.workspace.placeComponent('port_input', { x: 0, y: 0 }, { label: 'in' });
      const cIcB = hCyc.workspace.placeComponent('custom_cycle_b', { x: 4, y: 0 });
      const cOut = hCyc.workspace.placeComponent('port_output', { x: 10, y: 0 }, { label: 'out' });
      expect(cIn && cIcB && cOut).toBeTruthy();
      const defB = hCyc.workspace.activeProject.customIcs.find(
        (ic) => ic.typeId === 'custom_cycle_b',
      );
      if (cIn && cIcB && cOut && defB) {
        const cInPin = getComponentPinWorldPositions(cIn)[0];
        const cOutPin = getComponentPinWorldPositions(cOut)[0];
        const icPins = getComponentPinWorldPositions(cIcB, createCustomIcRegistry([defB]));
        const icIn = icPins.find((p) => p.direction === 'input');
        const icOut = icPins.find((p) => p.direction === 'output');
        if (cInPin && cOutPin && icIn && icOut) {
          hCyc.workspace.addWires([
            {
              id: asWireId('cyc-c-1'),
              x1: cInPin.x,
              y1: cInPin.y,
              x2: icIn.x,
              y2: icIn.y,
              bitWidth: 1,
            },
            {
              id: asWireId('cyc-c-2'),
              x1: icOut.x,
              y1: icOut.y,
              x2: cOutPin.x,
              y2: cOutPin.y,
              bitWidth: 1,
            },
          ]);
        }
      }
      // Transitive cycle: custom_cycle_a -> custom_cycle_b -> custom_cycle_a
      hCyc.workspace.openPackageIcModal();
      hCyc.workspace.setPackageIcName('Cycle A');
      expect(hCyc.workspace.confirmPackageIc()).toBe(false);
      expect(hCyc.workspace.activeModal).toBe('package-ic');
      expect(hCyc.workspace.modalError).toBeTruthy();
      expect(
        hCyc.workspace.packageValidation.diagnostics.some((d) => d.code === 'SUBCIRCUIT_CYCLE'),
      ).toBe(true);

      // Direct self-cycle: custom_cycle_b -> custom_cycle_b
      hCyc.workspace.setPackageIcName('Cycle B');
      expect(hCyc.workspace.confirmPackageIc()).toBe(false);
      expect(hCyc.workspace.activeModal).toBe('package-ic');
      expect(hCyc.workspace.modalError).toBeTruthy();
      expect(
        hCyc.workspace.packageValidation.diagnostics.some((d) => d.code === 'SUBCIRCUIT_CYCLE'),
      ).toBe(true);
    });

    it('T2-F15-03: Modal 03B sanitizes "Half Adder (1b)!" -> custom_half_adder_1b and rejects empty name', async () => {
      const h = await makeHarness();
      h.workspace.placeComponent('port_input', { x: 0, y: 0 }, { label: 'a' });
      h.workspace.openPackageIcModal();
      h.workspace.setPackageIcName('   ');
      expect(h.workspace.packageValidation.nameError).not.toBeNull();
      expect(h.workspace.confirmPackageIc()).toBe(false);

      h.workspace.setPackageIcName('Half Adder (1b)!');
      expect(h.workspace.packageValidation.derivedTypeId).toBe('custom_half_adder_1b');
      expect(h.workspace.confirmPackageIc()).toBe(true);
    });

    it('T2-F15-04: Modal 03A requestImportBundle surfaces modalError on corrupt JSON or missing transitive IC without closing modal', async () => {
      const h = await makeHarness();
      h.workspace.placeComponent('gate_and', { x: 2, y: 2 });
      await h.workspace.saveActiveProject('indexeddb');
      await h.workspace.openProjectManagerModal();

      await h.workspace.requestImportBundle('{broken_json');
      expect(h.workspace.activeModal).toBe('project-manager');
      expect(h.workspace.modalError).toBeTruthy();
      expect(h.workspace.activeProject.schematic.components).toHaveLength(1);

      const missingTransitiveIcBundle = JSON.stringify({
        format: 'circuits-project-bundle',
        schemaVersion: 1,
        exportedAt: '2026-01-01T00:00:00.000Z',
        project: {
          ...createEmptyProject('missing-ic-proj', 'Missing IC Project'),
          schematic: {
            components: [
              {
                id: asComponentId(1),
                typeId: 'custom_outer_ic',
                x: asGridX(2),
                y: asGridY(2),
                rotation: 0,
                label: 'OUTER',
                params: {},
              },
            ],
            wires: [],
          },
        },
        customIcs: [
          {
            id: asSubcircuitId('sub-outer-ic'),
            typeId: 'custom_outer_ic',
            name: 'Outer IC',
            inputs: [{ name: 'a', direction: 'input', x: 0, y: 0, bitWidth: 1 }],
            outputs: [{ name: 'y', direction: 'output', x: 6, y: 0, bitWidth: 1 }],
            schematic: {
              components: [
                {
                  id: asComponentId(2),
                  typeId: 'port_input',
                  x: asGridX(0),
                  y: asGridY(0),
                  rotation: 0,
                  label: 'a',
                  params: {},
                },
                {
                  id: asComponentId(3),
                  typeId: 'custom_missing_inner_ic',
                  x: asGridX(3),
                  y: asGridY(0),
                  rotation: 0,
                  label: 'MISSING_INNER',
                  params: {},
                },
                {
                  id: asComponentId(4),
                  typeId: 'port_output',
                  x: asGridX(6),
                  y: asGridY(0),
                  rotation: 0,
                  label: 'y',
                  params: {},
                },
              ],
              wires: [],
            },
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      });
      await h.workspace.requestImportBundle(missingTransitiveIcBundle);
      expect(h.workspace.activeModal).toBe('project-manager');
      expect(h.workspace.modalError).toMatch(/missing custom IC/i);
      expect(h.workspace.activeProject.schematic.components).toHaveLength(1);
    });

    it('T2-F15-05: Modal 03C Dismiss leaves isDirty true and all in-memory edits intact', async () => {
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

      h.workspace.closeModal();
      expect(h.workspace.activeModal).toBe('none');
      expect(h.workspace.isDirty).toBe(true);
      expect(h.workspace.activeProject.schematic.components).toHaveLength(
        big.schematic.components.length,
      );
    });
  });

  // ---------------------------------------------------------------------------
  // F16: E2E Infrastructure & Memory Hygiene Boundaries
  // ---------------------------------------------------------------------------
  describe('F16: E2E Infrastructure Boundaries', () => {
    it('T2-F16-01: InMemoryWorkerTransport ignores postMessage after terminate() without mutating SAB', async () => {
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

      transport.terminate();
      expect(transport.terminated).toBe(true);
      expect(() => transport.postMessage({ type: 'Run', requestId: 999 })).not.toThrow();
      await Promise.resolve();
      expect(client.readTelemetry().simStatus).toBe(SIM_STATUS_PAUSED);
    });

    it('T2-F16-02: MemoryStorage.setQuotaLimitBytes(0) rejects any setItem leaving snapshot invariant', () => {
      const storage = new MemoryStorage();
      storage.setItem('keep', '123');
      const snap = storage.snapshot();
      storage.setQuotaLimitBytes(0);
      expect(() => storage.setItem('new', 'a')).toThrow(DOMException);
      expect(storage.snapshot()).toEqual(snap);
    });

    it('T2-F16-03: MemoryIDBFactory executes onupgradeneeded -> onsuccess -> tx.oncomplete deterministically', async () => {
      const idb = new MemoryIDBFactory();
      const events: string[] = [];

      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = idb.open('test-db', 1);
        req.onupgradeneeded = () => {
          events.push('upgradeneeded');
          req.result.createObjectStore('items', { keyPath: 'id' });
        };
        req.onsuccess = () => {
          events.push('open-success');
          resolve(req.result);
        };
        req.onerror = () => reject(req.error);
      });

      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('items', 'readwrite');
        const store = tx.objectStore('items');
        const r1 = store.put({ id: 'a', val: 1 });
        const r2 = store.put({ id: 'b', val: 2 });
        const r3 = store.delete('a');
        r1.onsuccess = () => events.push('put-a');
        r2.onsuccess = () => events.push('put-b');
        r3.onsuccess = () => events.push('del-a');
        tx.oncomplete = () => {
          events.push('tx-complete');
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      });

      expect(events.slice(0, 2)).toEqual(['upgradeneeded', 'open-success']);
      expect(events[events.length - 1]).toBe('tx-complete');
      expect(events).toContain('put-a');
      expect(events).toContain('put-b');
      expect(events).toContain('del-a');
    });

    it('T2-F16-04: MockRafScheduler.clear cancels all queued frames', () => {
      const raf = new MockRafScheduler();
      let calls = 0;
      raf.requestFrame(() => {
        calls += 1;
      });
      raf.requestFrame(() => {
        calls += 1;
      });
      expect(raf.pendingCount()).toBe(2);
      raf.clear();
      expect(raf.pendingCount()).toBe(0);
      expect(raf.flushNextFrame(16)).toBe(0);
      expect(calls).toBe(0);
    });

    it('T2-F16-05: calling harness.dispose() twice is idempotent and restores crossOriginIsolated', async () => {
      const preTestIso = globalThis.crossOriginIsolated;
      const h = await createE2EWorkspaceHarness({ crossOriginIsolated: true });
      expect(globalThis.crossOriginIsolated).toBe(true);
      h.dispose();
      h.dispose();
      expect(globalThis.crossOriginIsolated).toBe(preTestIso);
    });
  });

  // ---------------------------------------------------------------------------
  // F17: Static & Build Verification Boundaries
  // ---------------------------------------------------------------------------
  describe('F17: Static & Build Verification Boundaries', () => {
    it('T2-F17-01: core/**/*.ts contains zero forbidden UI, renderer, worker, or DOM references', () => {
      const forbidden =
        /svelte|pixi\.js|\.\.\/renderer|\.\.\/ui|\.\.\/worker|\bwindow\.|\bdocument\./;
      for (const [path, src] of Object.entries(coreSources)) {
        if (path.endsWith('.test.ts')) continue;
        expect(src, `Forbidden import/reference in ${path}`).not.toMatch(forbidden);
      }
    });

    it('T2-F17-02: vite.config.ts preserves COOP/COEP headers on both server and preview', () => {
      expect(viteConfigRaw).toContain('server:');
      expect(viteConfigRaw).toContain('preview:');
      expect(viteConfigRaw).toContain("'Cross-Origin-Opener-Policy': 'same-origin'");
      expect(viteConfigRaw).toContain("'Cross-Origin-Embedder-Policy': 'require-corp'");
    });

    it('T2-F17-03: tsconfig.json uses svelte and vite/client types without @types/node and enforces all 5 strict flags', () => {
      const ts = JSON.parse(tsconfigJsonRaw) as {
        compilerOptions: {
          types: string[];
          strict: boolean;
          noUncheckedIndexedAccess: boolean;
          exactOptionalPropertyTypes: boolean;
          noImplicitOverride: boolean;
          verbatimModuleSyntax: boolean;
        };
      };
      expect(ts.compilerOptions.strict).toBe(true);
      expect(ts.compilerOptions.noUncheckedIndexedAccess).toBe(true);
      expect(ts.compilerOptions.exactOptionalPropertyTypes).toBe(true);
      expect(ts.compilerOptions.noImplicitOverride).toBe(true);
      expect(ts.compilerOptions.verbatimModuleSyntax).toBe(true);
      expect(ts.compilerOptions.types).toEqual(['svelte', 'vite/client']);
      expect(ts.compilerOptions.types).not.toContain('node');
    });

    it('T2-F17-04: production modules never import from e2e/ ensuring vite build excludes test files', () => {
      for (const [path, src] of Object.entries(prodSources)) {
        expect(src, `Production file ${path} must not import e2e`).not.toMatch(
          /from\s+['"][^'"]*e2e/,
        );
      }
    });

    it('T2-F17-05: vite test configuration targets src/**/*.test.ts in node environment cleanly', () => {
      expect(viteConfigRaw).toContain("include: ['src/**/*.test.ts']");
      expect(viteConfigRaw).toContain("environment: 'node'");
    });
  });
});
