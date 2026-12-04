import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ComponentId,
  compileSchematic,
  createCustomIcRegistry,
  getComponentPinWorldPositions,
} from '../core';
import {
  type PixiSchematicRenderer,
  RENDERER_TYPOGRAPHY,
  UNIT_PX,
  computeFitCamera,
  getComponentLabelAnchor,
  getComponentWorldBounds,
  getInnerActuatorZones,
  hitTestCanvasPoint,
} from '../renderer';
import schematicSceneRaw from '../renderer/SchematicScene.ts?raw';
import { importProjectBundle, parseSampleManifest } from '../storage';
import {
  INPUT_KIND_BYTE_SET,
  INPUT_KIND_SWITCH_SET,
  MockSimBackend,
  type SimBackend,
  createDefaultSimBackend,
} from '../worker';
import {
  type E2EWorkspaceHarness,
  assertAllWiresOrthogonal,
  createE2EWorkspaceHarness,
  runWorkerTicksAndPoll,
} from './harness';
import {
  SAMPLE_BUNDLE_RAW_BY_SLUG,
  SAMPLE_MANIFEST_RAW,
  type SampleSlug,
  buildRendererStateFromWorkspace,
  collectDisplayTexts,
  createSampleFetchFn,
  createSampleRenderer,
  findComponentByLabel,
  readLedLevel,
  readScopeByte,
} from './sampleFixtures';

const activeHarnesses: E2EWorkspaceHarness[] = [];
const activeRenderers: PixiSchematicRenderer[] = [];
const activeBackends: SimBackend[] = [];

async function makeHarness(
  options: Parameters<typeof createE2EWorkspaceHarness>[0] = {},
): Promise<E2EWorkspaceHarness> {
  const h = await createE2EWorkspaceHarness({
    manualStepping: true,
    autoStartPolling: false,
    fetchFn: createSampleFetchFn(),
    ringCapacity: 512,
    ...options,
  });
  activeHarnesses.push(h);
  return h;
}

async function loadSampleViaPicker(h: E2EWorkspaceHarness, slug: SampleSlug): Promise<void> {
  await h.workspace.openProjectManagerModal();
  h.workspace.setProjectManagerTab('samples');
  await vi.waitFor(() => {
    expect(h.workspace.samplesManifestStatus).toBe('ready');
  });
  const entry = h.workspace.samplesList.find((s) => s.id === slug);
  expect(entry).toBeDefined();
  if (!entry) return;
  await h.workspace.requestLoadSample(entry);
  await h.workspace.waitForWorkerSync();
  h.workspace.pollTelemetryNow();
}

function readAsciiString(bytes: Uint8Array): string {
  return String.fromCharCode(...bytes);
}

function assertZeroPinCrossingsAndOverlaps(h: E2EWorkspaceHarness): void {
  const schematic = h.workspace.activeProject.schematic;
  const wires = schematic.wires;
  assertAllWiresOrthogonal(wires);

  // Zero collinear overlapping segments in O(W log W)
  const horizByY = new Map<number, Array<{ id: string; start: number; end: number }>>();
  const vertByX = new Map<number, Array<{ id: string; start: number; end: number }>>();
  for (const wire of wires) {
    if (wire.y1 === wire.y2) {
      const start = Math.min(wire.x1, wire.x2);
      const end = Math.max(wire.x1, wire.x2);
      if (end > start) {
        const bucket = horizByY.get(wire.y1) ?? [];
        bucket.push({ id: wire.id, start, end });
        horizByY.set(wire.y1, bucket);
      }
    } else {
      const start = Math.min(wire.y1, wire.y2);
      const end = Math.max(wire.y1, wire.y2);
      if (end > start) {
        const bucket = vertByX.get(wire.x1) ?? [];
        bucket.push({ id: wire.id, start, end });
        vertByX.set(wire.x1, bucket);
      }
    }
  }

  const overlaps: string[] = [];
  const checkBucket = (
    axisLabel: 'y' | 'x',
    buckets: Map<number, Array<{ id: string; start: number; end: number }>>,
  ): void => {
    for (const [coord, segs] of buckets) {
      if (segs.length < 2) continue;
      segs.sort((a, b) => a.start - b.start || a.end - b.end);
      let prev = segs[0];
      if (!prev) continue;
      for (let i = 1; i < segs.length; i++) {
        const cur = segs[i];
        if (!cur) continue;
        if (cur.start < prev.end) {
          overlaps.push(
            `${axisLabel}=${coord}: ${prev.id}[${prev.start},${prev.end}] vs ${cur.id}[${cur.start},${cur.end}]`,
          );
        }
        if (cur.end > prev.end) {
          prev = cur;
        }
      }
    }
  };
  checkBucket('y', horizByY);
  checkBucket('x', vertByX);
  expect(overlaps).toEqual([]);

  // Zero mid-wire unconnected pin pass-throughs
  const pinsByY = new Map<number, Array<{ coord: number; compId: ComponentId }>>();
  const pinsByX = new Map<number, Array<{ coord: number; compId: ComponentId }>>();
  for (const comp of schematic.components) {
    for (const pin of getComponentPinWorldPositions(comp, h.workspace.customIcRegistry)) {
      if (!Number.isInteger(pin.x) || !Number.isInteger(pin.y)) continue;
      const row = pinsByY.get(pin.y) ?? [];
      row.push({ coord: pin.x, compId: comp.id });
      pinsByY.set(pin.y, row);
      const col = pinsByX.get(pin.x) ?? [];
      col.push({ coord: pin.y, compId: comp.id });
      pinsByX.set(pin.x, col);
    }
  }

  const crossings: string[] = [];
  for (const wire of wires) {
    if (wire.y1 === wire.y2) {
      const minX = Math.min(wire.x1, wire.x2);
      const maxX = Math.max(wire.x1, wire.x2);
      const rowPins = pinsByY.get(wire.y1);
      if (rowPins) {
        for (const pin of rowPins) {
          if (pin.coord > minX && pin.coord < maxX) {
            crossings.push(`${wire.id}->${pin.compId}@(${pin.coord},${wire.y1})`);
          }
        }
      }
    } else {
      const minY = Math.min(wire.y1, wire.y2);
      const maxY = Math.max(wire.y1, wire.y2);
      const colPins = pinsByX.get(wire.x1);
      if (colPins) {
        for (const pin of colPins) {
          if (pin.coord > minY && pin.coord < maxY) {
            crossings.push(`${wire.id}->${pin.compId}@(${wire.x1},${pin.coord})`);
          }
        }
      }
    }
  }
  expect(crossings).toEqual([]);
}

async function runWorkspaceTicksFast(
  h: E2EWorkspaceHarness,
  minTicksToAdvance: bigint,
): Promise<void> {
  const startTick = h.workspace.telemetry.tick;
  const targetTick = startTick + minTicksToAdvance;
  await h.workspace.setTargetHz(1_000_000);
  await h.workspace.setRunState(true);
  let virtualMs = 10;
  for (let guard = 0; guard < 400 && h.workspace.telemetry.tick < targetTick; guard++) {
    h.workerTransport.stepScheduledSlice(virtualMs);
    h.workspace.pollTelemetryNow();
    virtualMs += 20;
  }
  await h.workspace.setRunState(false);
  h.workspace.pollTelemetryNow();
  expect(h.workspace.telemetry.tick).toBeGreaterThanOrEqual(targetTick);
}

afterEach(() => {
  while (activeRenderers.length > 0) {
    activeRenderers.pop()?.destroy();
  }
  while (activeHarnesses.length > 0) {
    activeHarnesses.pop()?.dispose();
  }
  while (activeBackends.length > 0) {
    activeBackends.pop()?.dispose?.();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Phase 9 Curated Sample Projects E2E Suite (SAMPLE-05 & SAMPLE-06, REQ-STOR-008)', () => {
  it('T1-P9-01: manifest lists SAMPLE-05, SAMPLE-06, and SAMPLE-07 at indices 4, 5, and 6 with clean picker isolation & annotations', async () => {
    const manifest = parseSampleManifest(SAMPLE_MANIFEST_RAW);
    expect(manifest.samples).toHaveLength(8);
    expect(manifest.samples[4]?.id).toBe('hello-world-memory-display');
    expect(manifest.samples[4]?.docPath).toBe('docs/samples/hello-world-memory-display.md');
    expect(manifest.samples[5]?.id).toBe('dot-matrix-switch-scanner');
    expect(manifest.samples[5]?.docPath).toBe('docs/samples/dot-matrix-switch-scanner.md');
    expect(manifest.samples[6]?.id).toBe('simple-8-bit-alu');
    expect(manifest.samples[6]?.docPath).toBe('docs/samples/simple-8-bit-alu.md');

    const h = await makeHarness();
    const storageBefore = new Map(h.storage.snapshot());
    let fitCalls = 0;
    h.workspace.registerFitHandler(() => {
      fitCalls += 1;
    });

    for (const slug of ['hello-world-memory-display', 'dot-matrix-switch-scanner'] as const) {
      await loadSampleViaPicker(h, slug);
      expect(h.workspace.isDirty).toBe(false);
      expect(h.workspace.lastSavedAt).toBeNull();
      expect(h.workspace.activeProject.customIcs).toEqual([]);
      expect(h.workspace.compileDiagnostics).toEqual([]);
      assertZeroPinCrossingsAndOverlaps(h);

      const boxes = h.workspace.activeProject.schematic.components.filter(
        (c) => c.typeId === 'anno_box',
      );
      const labels = h.workspace.activeProject.schematic.components.filter(
        (c) => c.typeId === 'anno_label',
      );
      expect(boxes.length).toBeGreaterThanOrEqual(3);
      expect(labels.length).toBeGreaterThanOrEqual(2);
      for (const box of boxes) {
        const w = box.params.width ?? 8;
        const hBox = box.params.height ?? 6;
        expect(box.rotation).toBe(0);
        expect(w).toBeGreaterThanOrEqual(5);
        expect(w).toBeLessThanOrEqual(100);
        expect(hBox).toBeGreaterThanOrEqual(5);
        expect(hBox).toBeLessThanOrEqual(100);
      }
      for (const lbl of labels) {
        expect(lbl.rotation).toBe(0);
      }
    }

    expect(fitCalls).toBe(2);
    expect(await h.storageService.listProjects()).toEqual([]);
    expect(new Map(h.storage.snapshot())).toEqual(storageBefore);
  });

  it('T2-P9-02: SAMPLE-05 ROM readOnly + ReadMemory RPC and glitch-free multi-cycle "Hello World     " -> 0xFF clear loop', async () => {
    const h = await makeHarness();
    await loadSampleViaPicker(h, 'hello-world-memory-display');

    const schematic = h.workspace.activeProject.schematic;
    const activePrimitives = schematic.components.filter(
      (c) =>
        c.typeId !== 'anno_box' &&
        c.typeId !== 'anno_label' &&
        c.typeId !== 'anno_note' &&
        c.typeId !== 'anno_inline_note',
    );
    expect(activePrimitives).toHaveLength(5);
    expect(schematic.components.filter((c) => c.typeId === 'gate_not')).toHaveLength(0);

    const rom = findComponentByLabel(schematic, 'Message ROM', 'mem_rw_64k');
    const ascii = findComponentByLabel(schematic, 'ASCII Display', 'io_ascii_display');
    const ctr = findComponentByLabel(schematic, 'Addr Counter', 'seq_counter_8');
    const clk = findComponentByLabel(schematic, 'Clock', 'io_clock');
    expect(rom.params.readOnly).toBe(true);
    expect(clk.params.halfPeriodTicks).toBe(10);

    // Verify ReadMemory RPC returns "Hello World     \x00\xFF" at 0x0000..0x0011
    const memRead = await h.workspace.readMemory(rom.id, 0, 20);
    expect(readAsciiString(memRead.data.subarray(0, 16))).toBe('Hello World     ');
    expect(memRead.data[16]).toBe(0x00);
    expect(memRead.data[17]).toBe(0xff);
    expect(memRead.data[18]).toBe(0x00);

    const { renderer, stage } = await createSampleRenderer(h.workspace, undefined, 1600, 900);
    activeRenderers.push(renderer);

    // Cycle 1: 16 characters shifted one per 20-tick clock period, zero duplicate 'H'
    const expectedMsg = 'Hello World     ';
    // Advance to T=15 (mid-cycle after first Clock rising edge at T=10)
    await runWorkerTicksAndPoll(h, 15);
    let vram = h.workspace.readVramRegion(ascii.id);
    expect(vram).not.toBeNull();
    if (!vram) return;
    expect(readAsciiString(vram.data)).toBe(`${' '.repeat(24)}H`);

    // Verify character-by-character progression for remaining 15 characters (T=35..315)
    for (let chIdx = 1; chIdx < expectedMsg.length; chIdx++) {
      await runWorkerTicksAndPoll(h, 20);
      vram = h.workspace.readVramRegion(ascii.id);
      expect(vram).not.toBeNull();
      if (!vram) return;
      const expectedWindow = `${' '.repeat(25 - (chIdx + 1))}${expectedMsg.slice(0, chIdx + 1)}`;
      expect(readAsciiString(vram.data)).toBe(expectedWindow);
    }

    // Confirm renderer displays full "         Hello World     " at T=315
    renderer.syncState(buildRendererStateFromWorkspace(h.workspace));
    const stageTexts = collectDisplayTexts(stage);
    expect(stageTexts.some((t) => t === '         Hello World     ')).toBe(true);

    // Next clock edge (T=330) clocks 0x00 no-op, increments addr->0x11 -> ROM 0xFF -> reset chain settles by T=334 (checked at T=335)
    await runWorkerTicksAndPoll(h, 20);
    const clearedVram = h.workspace.readVramRegion(ascii.id);
    expect(clearedVram).not.toBeNull();
    if (!clearedVram) return;
    expect(readAsciiString(clearedVram.data)).toBe(' '.repeat(25));
    for (let bit = 0; bit < 8; bit++) {
      expect(h.workspace.getComponentPinStates(ctr.id)[`q${bit}`]).toBe(0);
    }

    // Cycle 2 restart: next clock edge (T=350 -> checked at T=355) pushes single 'H' (no duplicate 'H')
    await runWorkerTicksAndPoll(h, 20);
    const restartVram = h.workspace.readVramRegion(ascii.id);
    expect(restartVram).not.toBeNull();
    if (!restartVram) return;
    expect(readAsciiString(restartVram.data)).toBe(`${' '.repeat(24)}H`);

    // Finish cycle 2 (15 more clock periods = 300 ticks -> T=655)
    await runWorkerTicksAndPoll(h, 300);
    const cycle2End = h.workspace.readVramRegion(ascii.id);
    expect(cycle2End).not.toBeNull();
    if (!cycle2End) return;
    expect(readAsciiString(cycle2End.data)).toBe('         Hello World     ');

    // Cycle 2 clear on 0xFF again (T=675)
    await runWorkerTicksAndPoll(h, 20);
    const cycle2Cleared = h.workspace.readVramRegion(ascii.id);
    expect(cycle2Cleared).not.toBeNull();
    if (!cycle2Cleared) return;
    expect(readAsciiString(cycle2Cleared.data)).toBe(' '.repeat(25));
  });

  it('T3-P9-03: SAMPLE-05 WasmSimBackend vs MockSimBackend multi-cycle VRAM parity', async () => {
    const imported = importProjectBundle(SAMPLE_BUNDLE_RAW_BY_SLUG['hello-world-memory-display'], {
      preserveId: false,
    });
    const compiled = compileSchematic(imported.schematic, {
      netlistGeneration: 1,
      customIcs: createCustomIcRegistry(imported.customIcs),
    });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    const wasm = await createDefaultSimBackend();
    const mock = new MockSimBackend();
    activeBackends.push(wasm, mock);
    const nlJson = JSON.stringify(compiled.netlist);
    expect(wasm.loadNetlist(nlJson, 'coldReset', [], compiled.netlist.nodeCount).ok).toBe(true);
    expect(mock.loadNetlist(nlJson, 'coldReset', [], compiled.netlist.nodeCount).ok).toBe(true);

    const wBuf = new Uint8Array(25);
    const mBuf = new Uint8Array(25);
    for (const stepTicks of [15n, 300n, 20n, 20n, 300n, 20n]) {
      wasm.advanceTicks(stepTicks);
      mock.advanceTicks(stepTicks);
      wasm.copyAllVramTo([wBuf]);
      mock.copyAllVramTo([mBuf]);
      expect(Array.from(wBuf)).toEqual(Array.from(mBuf));
    }
  });

  it('T2-P9-04: SAMPLE-06 inventory, 16x16 grid monotonicity, REQ-EDIT-007 clickability, and REQ-REND-004 nearest scaling', async () => {
    const h = await makeHarness();
    await loadSampleViaPicker(h, 'dot-matrix-switch-scanner');

    const schematic = h.workspace.activeProject.schematic;
    const switches = schematic.components.filter((c) => c.typeId === 'io_switch');
    const muxes = schematic.components.filter((c) => c.typeId === 'mux_4to1_1');
    const counters = schematic.components.filter((c) => c.typeId === 'seq_counter_8');
    const clocks = schematic.components.filter((c) => c.typeId === 'io_clock');
    const nots = schematic.components.filter((c) => c.typeId === 'gate_not');
    const matrices = schematic.components.filter((c) => c.typeId === 'io_dot_matrix_16');

    expect(switches).toHaveLength(256);
    expect(muxes).toHaveLength(85);
    expect(counters).toHaveLength(1);
    expect(clocks).toHaveLength(1);
    expect(nots).toHaveLength(1);
    expect(matrices).toHaveLength(1);
    expect(clocks[0]?.params.halfPeriodTicks).toBe(10);

    // Verify 16x16 grid monotonicity & uniform pitch with zero overlap
    const originX = switches[0]?.x ?? 0;
    const originY = switches[0]?.y ?? 0;
    for (let r = 0; r < 16; r++) {
      for (let c = 0; c < 16; c++) {
        const sw = switches[(r << 4) | c];
        expect(sw).toBeDefined();
        if (!sw) return;
        expect(sw.x).toBe(originX + 6 * c);
        expect(sw.y).toBe(originY + 6 * r);
        expect(sw.params.defaultState ?? 0).toBe(0);
      }
    }

    // Verify corner HUD pinning solely on io_dot_matrix_16 (256 io_switch + io_clock remain unpinned)
    const pinnedComponents = schematic.components.filter((c) => c.params.pinned === true);
    expect(switches.every((sw) => sw.params.pinned !== true)).toBe(true);
    expect(matrices[0]?.params.pinned).toBe(true);
    expect(clocks[0]?.params.pinned).toBeUndefined();
    expect(pinnedComponents.map((c) => c.id)).toEqual(matrices[0] ? [matrices[0].id] : []);

    // Verify unobstructed world-space switch actuator clickability at >= 50% zoom and Fit zoom
    const cam = computeFitCamera(schematic, { width: 1000, height: 700 });
    const unobstructedZoom = Math.max(0.5, cam.zoom);
    for (const idx of [0, 15, (5 << 4) | 10, (10 << 4) | 5, 240, 255]) {
      const sw = switches[idx];
      expect(sw).toBeDefined();
      if (!sw) return;
      const zones = getInnerActuatorZones(sw);
      expect(zones).toHaveLength(1);
      const z = zones[0];
      expect(z).toBeDefined();
      if (!z) return;
      const cx = (z.zone.bounds.minX + z.zone.bounds.maxX) / 2;
      const cy = (z.zone.bounds.minY + z.zone.bounds.maxY) / 2;
      for (const zoomToCheck of [unobstructedZoom, cam.zoom]) {
        const hit = hitTestCanvasPoint(cx, cy, schematic, zoomToCheck);
        expect(hit?.kind).toBe('inner-actuator');
        if (hit?.kind === 'inner-actuator') {
          expect(hit.component.id).toBe(sw.id);
        }
      }
    }

    const dotMatrix = matrices[0];
    if (dotMatrix) {
      const dmx = dotMatrix.x * UNIT_PX + 187;
      const dmy = dotMatrix.y * UNIT_PX + 153;
      const fitMatrixHit = hitTestCanvasPoint(dmx, dmy, schematic, cam.zoom);
      expect(fitMatrixHit?.kind).toBe('component');
      if (fitMatrixHit?.kind === 'component') {
        expect(fitMatrixHit.component.id).toBe(dotMatrix.id);
      }
    }

    // Verify REQ-REND-004 nearest-neighbor framebuffer scaling contract
    expect(schematicSceneRaw).toContain('BufferImageSource');
    expect(schematicSceneRaw).toContain("scaleMode: 'nearest'");
  });

  it('T4-P9-05: SAMPLE-06 multi-switch scan (corners, diagonals, arbitrary, toggle off) & reset via WorkspaceLogic', async () => {
    const h = await makeHarness();
    await loadSampleViaPicker(h, 'dot-matrix-switch-scanner');

    const schematic = h.workspace.activeProject.schematic;
    const switches = schematic.components.filter((c) => c.typeId === 'io_switch');
    const matrix = findComponentByLabel(schematic, 'Dot Matrix', 'io_dot_matrix_16');

    // Initial scan: all 256 pixels are 0x00
    await runWorkspaceTicksFast(h, 5_200n);
    const vramInit = h.workspace.readVramRegion(matrix.id);
    expect(vramInit).not.toBeNull();
    if (!vramInit) return;
    expect(vramInit.data).toHaveLength(256);
    expect(vramInit.data.every((b) => b === 0x00)).toBe(true);

    // Toggle corners (0,0)=0, (0,15)=15, (15,0)=240, (15,15)=255, diagonal (r,r), and (3,11), (10,5)
    const patternIndices = new Set<number>([0, 15, 240, 255, (3 << 4) | 11, (10 << 4) | 5]);
    for (let r = 1; r <= 14; r++) {
      patternIndices.add((r << 4) | r);
    }
    for (const idx of patternIndices) {
      const sw = switches[idx];
      expect(sw).toBeDefined();
      if (sw) {
        h.workspace.toggleSwitch(sw.id);
      }
    }

    await runWorkspaceTicksFast(h, 5_200n);
    const vramLit = h.workspace.readVramRegion(matrix.id);
    expect(vramLit).not.toBeNull();
    if (!vramLit) return;
    for (let idx = 0; idx < 256; idx++) {
      expect(vramLit.data[idx]).toBe(patternIndices.has(idx) ? 0xff : 0x00);
    }

    // Toggle selected switches OFF (0,0), (5,5), (15,15), (3,11) and verify exact pixel clearing
    const turnOffIndices = [0, (5 << 4) | 5, 255, (3 << 4) | 11];
    for (const idx of turnOffIndices) {
      patternIndices.delete(idx);
      const sw = switches[idx];
      if (sw) {
        h.workspace.toggleSwitch(sw.id);
      }
    }

    await runWorkspaceTicksFast(h, 5_200n);
    const vramClearedSubset = h.workspace.readVramRegion(matrix.id);
    expect(vramClearedSubset).not.toBeNull();
    if (!vramClearedSubset) return;
    for (let idx = 0; idx < 256; idx++) {
      expect(vramClearedSubset.data[idx]).toBe(patternIndices.has(idx) ? 0xff : 0x00);
    }

    // Verify workspace.reset() clears VRAM and restores defaultState=0
    await h.workspace.reset();
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();
    const vramReset = h.workspace.readVramRegion(matrix.id);
    expect(vramReset).not.toBeNull();
    if (!vramReset) return;
    expect(vramReset.data.every((b) => b === 0x00)).toBe(true);
  });

  it('T3-P9-06: SAMPLE-06 WasmSimBackend vs MockSimBackend full 256-switch scan parity', async () => {
    const imported = importProjectBundle(SAMPLE_BUNDLE_RAW_BY_SLUG['dot-matrix-switch-scanner'], {
      preserveId: false,
    });
    const compiled = compileSchematic(imported.schematic, {
      netlistGeneration: 1,
      customIcs: createCustomIcRegistry(imported.customIcs),
    });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    const switches = imported.schematic.components.filter((c) => c.typeId === 'io_switch');
    expect(switches).toHaveLength(256);

    const wasm = await createDefaultSimBackend();
    const mock = new MockSimBackend();
    activeBackends.push(wasm, mock);
    const nlJson = JSON.stringify(compiled.netlist);
    expect(wasm.loadNetlist(nlJson, 'coldReset', [], compiled.netlist.nodeCount).ok).toBe(true);
    expect(mock.loadNetlist(nlJson, 'coldReset', [], compiled.netlist.nodeCount).ok).toBe(true);

    // Apply asymmetric checkerboard + border pattern across all 4 quadrants
    const litSet = new Set<number>();
    for (let r = 0; r < 16; r++) {
      for (let c = 0; c < 16; c++) {
        if (r === 0 || r === 15 || c === 0 || c === 15 || (r + c) % 3 === 0) {
          const idx = (r << 4) | c;
          litSet.add(idx);
          const sw = switches[idx];
          if (sw) {
            wasm.applyInputPoke(sw.id, INPUT_KIND_SWITCH_SET, 1);
            mock.applyInputPoke(sw.id, INPUT_KIND_SWITCH_SET, 1);
          }
        }
      }
    }

    wasm.advanceTicks(5_200n);
    mock.advanceTicks(5_200n);

    const wVram = new Uint8Array(256);
    const mVram = new Uint8Array(256);
    wasm.copyAllVramTo([wVram]);
    mock.copyAllVramTo([mVram]);
    expect(Array.from(wVram)).toEqual(Array.from(mVram));
    for (let idx = 0; idx < 256; idx++) {
      expect(wVram[idx]).toBe(litSet.has(idx) ? 0xff : 0x00);
    }
  });

  it('T1-P9-07: SAMPLE-07 (Simple 8-Bit ALU) inventory, annotations, zero crossings/overlaps, all 8 opcodes, flags & reset', async () => {
    const h = await makeHarness();
    await loadSampleViaPicker(h, 'simple-8-bit-alu');

    expect(h.workspace.isDirty).toBe(false);
    expect(h.workspace.lastSavedAt).toBeNull();
    expect(h.workspace.activeProject.customIcs).toEqual([]);
    expect(h.workspace.compileDiagnostics).toEqual([]);
    assertZeroPinCrossingsAndOverlaps(h);

    const schematic = h.workspace.activeProject.schematic;
    expect(schematic.components.filter((c) => c.typeId === 'io_input_8')).toHaveLength(3);
    expect(schematic.components.filter((c) => c.typeId === 'arith_alu_8')).toHaveLength(1);
    expect(schematic.components.filter((c) => c.typeId === 'io_scope_8')).toHaveLength(1);
    expect(schematic.components.filter((c) => c.typeId === 'io_led')).toHaveLength(4);
    expect(
      schematic.components.filter((c) => c.typeId === 'port_input' || c.typeId === 'port_output'),
    ).toHaveLength(0);
    const boxes = schematic.components.filter((c) => c.typeId === 'anno_box');
    const labels = schematic.components.filter((c) => c.typeId === 'anno_label');
    const inlineNotes = schematic.components.filter((c) => c.typeId === 'anno_inline_note');
    expect(boxes).toHaveLength(3);
    expect(labels).toHaveLength(1);
    expect(inlineNotes).toHaveLength(1);

    expect(labels[0]).toMatchObject({
      id: 14,
      typeId: 'anno_label',
      x: 2,
      y: 34,
      rotation: 0,
      label: 'op[2:0] only; bits [7:3] unused',
      params: { fontSize: 'sm' },
    });

    expect(inlineNotes[0]).toMatchObject({
      id: 4,
      typeId: 'anno_inline_note',
      x: 42,
      y: 5,
      rotation: 0,
      label: 'Opcode Reference (op[2:0])',
      params: {
        width: 18,
        height: 10,
        lineStyle: 'solid',
        fontSize: 'sm',
        text: [
          '000 ADD : A + B',
          '001 SUB : A - B',
          '010 ROL : Rotate A Left',
          '011 ROR : Rotate A Right',
          '100 AND : A & B',
          '101 OR  : A | B',
          '110 XOR : A ^ B',
          "111 NEG : -A (2's comp)",
        ].join('\n'),
      },
    });

    const opA = findComponentByLabel(schematic, 'Operand A', 'io_input_8');
    const opB = findComponentByLabel(schematic, 'Operand B', 'io_input_8');
    const opcode = findComponentByLabel(schematic, 'Opcode [2:0]', 'io_input_8');
    const alu = findComponentByLabel(schematic, 'ALU', 'arith_alu_8');
    const resultScope = findComponentByLabel(schematic, 'Result', 'io_scope_8');
    const ledZero = findComponentByLabel(schematic, 'ZERO', 'io_led');
    const ledCarry = findComponentByLabel(schematic, 'CARRY', 'io_led');
    const ledNeg = findComponentByLabel(schematic, 'NEG', 'io_led');
    const ledOvf = findComponentByLabel(schematic, 'OVF', 'io_led');

    expect(opA.params.value).toBe(5);
    expect(opA.params.radix).toBe('dec');
    expect(opB.params.value).toBe(3);
    expect(opB.params.radix).toBe('dec');
    expect(opcode.params.value).toBe(0);
    expect(opcode.params.radix).toBe('bin');
    expect(resultScope.params.radix).toBe('dec');
    expect(resultScope.params.signed).toBe(false);
    expect(ledZero.params.color).toBe('green');
    expect(ledCarry.params.color).toBe('yellow');
    expect(ledNeg.params.color).toBe('blue');
    expect(ledOvf.params.color).toBe('red');
    expect(alu.typeId).toBe('arith_alu_8');

    // Verify status LED 4u pitch and >= 20px vertical label clearance below Result & adjacent LEDs
    const statusLeds = [ledZero, ledCarry, ledNeg, ledOvf] as const;
    expect(statusLeds.map((led) => ({ x: led.x, y: led.y }))).toEqual([
      { x: 32, y: 19 },
      { x: 32, y: 23 },
      { x: 32, y: 27 },
      { x: 32, y: 31 },
    ]);
    const outputBox = findComponentByLabel(schematic, 'Output & Status Flags', 'anno_box');
    const outputBoxBounds = getComponentWorldBounds(outputBox);
    const ovfBounds = getComponentWorldBounds(ledOvf);
    expect(ovfBounds.maxY).toBeLessThan(outputBoxBounds.maxY);

    // 11px primary label renders ~14px tall upward from anchorY = 1.0
    const maxRenderedLabelHeightPx = RENDERER_TYPOGRAPHY.primaryLabelSizePx + 3;
    let prevUpperBounds = getComponentWorldBounds(resultScope);
    for (const led of statusLeds) {
      const anchor = getComponentLabelAnchor(led, false);
      expect(anchor.anchorY).toBe(1.0);
      const labelTopPx = anchor.y - maxRenderedLabelHeightPx;
      expect(labelTopPx - prevUpperBounds.maxY).toBeGreaterThanOrEqual(20);
      prevUpperBounds = getComponentWorldBounds(led);
    }

    // Opcode[7:3] (out3..out7) are intentionally unconnected (distinct single-pin nets)
    const aluPins = h.workspace.lastValidComponentNodes.get(alu.id);
    const opcodePins = h.workspace.lastValidComponentNodes.get(opcode.id);
    const aluOpNodes = new Set([aluPins?.op0, aluPins?.op1, aluPins?.op2]);
    for (let bit = 3; bit < 8; bit++) {
      const nodeId = opcodePins?.[`out${bit}`];
      expect(nodeId).toBeDefined();
      expect(aluOpNodes.has(nodeId)).toBe(false);
    }

    // Default load vector: A=5, B=3, OP=0 -> Result=8, all flags 0
    await runWorkerTicksAndPoll(h, 1);
    expect(readScopeByte(h.workspace, resultScope.id)).toBe(8);
    expect(readLedLevel(h.workspace, ledZero.id)).toBe(0);
    expect(readLedLevel(h.workspace, ledCarry.id)).toBe(0);
    expect(readLedLevel(h.workspace, ledNeg.id)).toBe(0);
    expect(readLedLevel(h.workspace, ledOvf.id)).toBe(0);

    const vectors: ReadonlyArray<{
      readonly op: number;
      readonly a: number;
      readonly b: number;
      readonly result: number;
      readonly zero: 0 | 1;
      readonly carry: 0 | 1;
      readonly neg: 0 | 1;
      readonly ovf: 0 | 1;
    }> = [
      { op: 1, a: 5, b: 5, result: 0, zero: 1, carry: 0, neg: 0, ovf: 0 },
      { op: 0, a: 200, b: 100, result: 44, zero: 0, carry: 1, neg: 0, ovf: 0 },
      { op: 0, a: 127, b: 1, result: 128, zero: 0, carry: 0, neg: 1, ovf: 1 },
      { op: 2, a: 0x81, b: 0, result: 0x03, zero: 0, carry: 1, neg: 0, ovf: 0 },
      { op: 3, a: 0x81, b: 0, result: 0xc0, zero: 0, carry: 1, neg: 1, ovf: 0 },
      { op: 4, a: 0xaa, b: 0x55, result: 0x00, zero: 1, carry: 0, neg: 0, ovf: 0 },
      { op: 5, a: 0xaa, b: 0x55, result: 0xff, zero: 0, carry: 0, neg: 1, ovf: 0 },
      { op: 6, a: 0xaa, b: 0x55, result: 0xff, zero: 0, carry: 0, neg: 1, ovf: 0 },
      { op: 7, a: 0x80, b: 0, result: 0x80, zero: 0, carry: 1, neg: 1, ovf: 1 },
      { op: 8, a: 5, b: 3, result: 8, zero: 0, carry: 0, neg: 0, ovf: 0 },
    ];

    for (const v of vectors) {
      h.workspace.pokeByteInput(opcode.id, v.op);
      h.workspace.pokeByteInput(opA.id, v.a);
      h.workspace.pokeByteInput(opB.id, v.b);
      await runWorkerTicksAndPoll(h, 1);
      expect(readScopeByte(h.workspace, resultScope.id)).toBe(v.result);
      expect(readLedLevel(h.workspace, ledZero.id)).toBe(v.zero);
      expect(readLedLevel(h.workspace, ledCarry.id)).toBe(v.carry);
      expect(readLedLevel(h.workspace, ledNeg.id)).toBe(v.neg);
      expect(readLedLevel(h.workspace, ledOvf.id)).toBe(v.ovf);
    }

    await h.workspace.reset();
    await h.workspace.waitForWorkerSync();
    await runWorkerTicksAndPoll(h, 1);
    expect(readScopeByte(h.workspace, resultScope.id)).toBe(8);
    expect(readLedLevel(h.workspace, ledZero.id)).toBe(0);
    expect(readLedLevel(h.workspace, ledCarry.id)).toBe(0);
    expect(readLedLevel(h.workspace, ledNeg.id)).toBe(0);
    expect(readLedLevel(h.workspace, ledOvf.id)).toBe(0);
  });

  it('T3-P9-08: SAMPLE-07 WasmSimBackend vs MockSimBackend parity across all 8 opcodes and bit-3 ignore', async () => {
    const imported = importProjectBundle(SAMPLE_BUNDLE_RAW_BY_SLUG['simple-8-bit-alu'], {
      preserveId: false,
    });
    const compiled = compileSchematic(imported.schematic, {
      netlistGeneration: 1,
      customIcs: createCustomIcRegistry(imported.customIcs),
    });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    const opA = findComponentByLabel(imported.schematic, 'Operand A', 'io_input_8');
    const opB = findComponentByLabel(imported.schematic, 'Operand B', 'io_input_8');
    const opcode = findComponentByLabel(imported.schematic, 'Opcode [2:0]', 'io_input_8');
    const resultScope = findComponentByLabel(imported.schematic, 'Result', 'io_scope_8');
    const ledZero = findComponentByLabel(imported.schematic, 'ZERO', 'io_led');
    const ledCarry = findComponentByLabel(imported.schematic, 'CARRY', 'io_led');
    const ledNeg = findComponentByLabel(imported.schematic, 'NEG', 'io_led');
    const ledOvf = findComponentByLabel(imported.schematic, 'OVF', 'io_led');

    const wasm = await createDefaultSimBackend();
    const mock = new MockSimBackend();
    activeBackends.push(wasm, mock);
    const nlJson = JSON.stringify(compiled.netlist);
    expect(wasm.loadNetlist(nlJson, 'coldReset', [], compiled.netlist.nodeCount).ok).toBe(true);
    expect(mock.loadNetlist(nlJson, 'coldReset', [], compiled.netlist.nodeCount).ok).toBe(true);

    const readNodes = (backend: SimBackend): Uint8Array => {
      const buf = new Uint8Array(compiled.netlist.nodeCount);
      backend.copyNodeStatesTo(buf);
      return buf;
    };
    const readScopeFromBackend = (nodes: Uint8Array): number => {
      const scopePins = compiled.componentNodes.get(resultScope.id);
      let val = 0;
      for (let bit = 0; bit < 8; bit++) {
        const nodeId = scopePins?.[`in${bit}`];
        if (nodeId !== undefined && nodes[nodeId] === 1) {
          val |= 1 << bit;
        }
      }
      return val;
    };
    const readLedFromBackend = (nodes: Uint8Array, compId: ComponentId): number => {
      const nodeId = compiled.componentNodes.get(compId)?.in;
      return nodeId !== undefined && nodes[nodeId] === 1 ? 1 : 0;
    };

    const vectors: ReadonlyArray<{ readonly op: number; readonly a: number; readonly b: number }> =
      [
        { op: 0, a: 5, b: 3 },
        { op: 1, a: 5, b: 5 },
        { op: 0, a: 200, b: 100 },
        { op: 0, a: 127, b: 1 },
        { op: 2, a: 0x81, b: 0 },
        { op: 3, a: 0x81, b: 0 },
        { op: 4, a: 0xaa, b: 0x55 },
        { op: 5, a: 0xaa, b: 0x55 },
        { op: 6, a: 0xaa, b: 0x55 },
        { op: 7, a: 0x80, b: 0 },
        { op: 8, a: 5, b: 3 },
      ];

    for (const v of vectors) {
      wasm.applyInputPoke(opcode.id, INPUT_KIND_BYTE_SET, v.op);
      wasm.applyInputPoke(opA.id, INPUT_KIND_BYTE_SET, v.a);
      wasm.applyInputPoke(opB.id, INPUT_KIND_BYTE_SET, v.b);
      mock.applyInputPoke(opcode.id, INPUT_KIND_BYTE_SET, v.op);
      mock.applyInputPoke(opA.id, INPUT_KIND_BYTE_SET, v.a);
      mock.applyInputPoke(opB.id, INPUT_KIND_BYTE_SET, v.b);

      wasm.advanceTicks(1n);
      mock.advanceTicks(1n);

      const wNodes = readNodes(wasm);
      const mNodes = readNodes(mock);
      expect(readScopeFromBackend(wNodes)).toBe(readScopeFromBackend(mNodes));
      expect(readLedFromBackend(wNodes, ledZero.id)).toBe(readLedFromBackend(mNodes, ledZero.id));
      expect(readLedFromBackend(wNodes, ledCarry.id)).toBe(readLedFromBackend(mNodes, ledCarry.id));
      expect(readLedFromBackend(wNodes, ledNeg.id)).toBe(readLedFromBackend(mNodes, ledNeg.id));
      expect(readLedFromBackend(wNodes, ledOvf.id)).toBe(readLedFromBackend(mNodes, ledOvf.id));
    }
  });
});
