import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ComponentId,
  compileSchematic,
  createCustomIcRegistry,
  getComponentPinWorldPositions,
  isAnnotationTypeId,
  isTunnelTypeId,
  validateMemoryChunks,
} from '../core';
import {
  computeFitCamera,
  computePinnedHudLayout,
  getInnerActuatorZones,
  hitTestCanvasPoint,
  hitTestPinnedHudPoint,
} from '../renderer';
import { exportProjectBundle, importProjectBundle, parseSampleManifest } from '../storage';
import {
  INPUT_KIND_BUTTON_SET,
  INPUT_KIND_BYTE_SET,
  MockSimBackend,
  type SimBackend,
  WasmSimBackend,
  createDefaultSimBackend,
} from '../worker';
import {
  type E2EWorkspaceHarness,
  assertAllWiresOrthogonal,
  createE2EWorkspaceHarness,
} from './harness';
import {
  SAMPLE_BUNDLE_RAW_BY_SLUG,
  SAMPLE_MANIFEST_RAW,
  type SampleSlug,
  createSampleFetchFn,
  findComponentByLabel,
} from './sampleFixtures';

const CPU_SLUG: SampleSlug = 'simple-cpu-ascii-dot-matrix';
const RENDER_TICKS = 50_000n;
const IDLE_TICKS = 10_000n;

// Independent 8x8 reference glyphs (MSB-first, bit 7 = col 0) for spot-checking ROM + VRAM
const REFERENCE_FONT_8X8: Readonly<Record<number, readonly number[]>> = {
  32: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], // ' ' (0x20)
  33: [0x18, 0x18, 0x18, 0x18, 0x18, 0x00, 0x18, 0x00], // '!' (0x21)
  55: [0x7e, 0x06, 0x0c, 0x18, 0x30, 0x30, 0x30, 0x00], // '7' (0x37)
  63: [0x3c, 0x66, 0x06, 0x0c, 0x18, 0x00, 0x18, 0x00], // '?' (0x3f)
  64: [0x3c, 0x66, 0x6e, 0x6a, 0x6e, 0x60, 0x3c, 0x00], // '@' (0x40)
  65: [0x18, 0x3c, 0x66, 0x66, 0x7e, 0x66, 0x66, 0x00], // 'A' (0x41)
  90: [0x7e, 0x06, 0x0c, 0x18, 0x30, 0x60, 0x7e, 0x00], // 'Z' (0x5a)
  97: [0x00, 0x00, 0x3c, 0x06, 0x3e, 0x66, 0x3e, 0x00], // 'a' (0x61)
  126: [0x00, 0x00, 0x32, 0x7c, 0x4c, 0x00, 0x00, 0x00], // '~' (0x7e)
};

function expandReference8x8ToVram256(rows8: readonly number[]): Uint8Array {
  const out = new Uint8Array(256);
  for (let r = 0; r < 8; r++) {
    const rowByte = rows8[r] ?? 0;
    for (let c = 0; c < 8; c++) {
      const lit = ((rowByte >>> (7 - c)) & 1) === 1 ? 0xff : 0x00;
      const y0 = r * 2;
      const x0 = c * 2;
      out[y0 * 16 + x0] = lit;
      out[y0 * 16 + x0 + 1] = lit;
      out[(y0 + 1) * 16 + x0] = lit;
      out[(y0 + 1) * 16 + x0 + 1] = lit;
    }
  }
  return out;
}

function expandRom32ToVram256(rom32: Uint8Array): Uint8Array {
  expect(rom32).toHaveLength(32);
  const out = new Uint8Array(256);
  for (let row = 0; row < 16; row++) {
    const leftByte = rom32[row * 2] ?? 0;
    const rightByte = rom32[row * 2 + 1] ?? 0;
    for (let col = 0; col < 8; col++) {
      out[row * 16 + col] = ((leftByte >>> (7 - col)) & 1) === 1 ? 0xff : 0x00;
      out[row * 16 + 8 + col] = ((rightByte >>> (7 - col)) & 1) === 1 ? 0xff : 0x00;
    }
  }
  return out;
}

const activeHarnesses: E2EWorkspaceHarness[] = [];
const activeBackends: SimBackend[] = [];
const harnessVirtualTimeMs = new WeakMap<E2EWorkspaceHarness, number>();

async function makeHarness(
  options: Parameters<typeof createE2EWorkspaceHarness>[0] = {},
): Promise<E2EWorkspaceHarness> {
  const h = await createE2EWorkspaceHarness({
    manualStepping: true,
    autoStartPolling: false,
    fetchFn: createSampleFetchFn(),
    ringCapacity: 512,
    initialMaxNodes: 1024,
    ...options,
  });
  activeHarnesses.push(h);
  harnessVirtualTimeMs.set(h, 0);
  return h;
}

function stepRunningSlice(h: E2EWorkspaceHarness, dtMs: number): void {
  const nextMs = (harnessVirtualTimeMs.get(h) ?? 0) + dtMs;
  harnessVirtualTimeMs.set(h, nextMs);
  h.workerTransport.stepScheduledSlice(nextMs);
  h.workspace.pollTelemetryNow();
}

async function runWorkspaceTicksFast(
  h: E2EWorkspaceHarness,
  minTicksToAdvance: bigint,
): Promise<void> {
  const startTick = h.workspace.telemetry.tick;
  const targetTick = startTick + minTicksToAdvance;
  await h.workspace.setTargetHz(1_000_000);
  await h.workspace.setRunState(true);
  for (let guard = 0; guard < 200 && h.workspace.telemetry.tick < targetTick; guard++) {
    stepRunningSlice(h, 20);
  }
  await h.workspace.setRunState(false);
  h.workspace.pollTelemetryNow();
  expect(h.workspace.telemetry.tick).toBeGreaterThanOrEqual(targetTick);
}

async function loadCpuSampleViaPicker(h: E2EWorkspaceHarness): Promise<void> {
  await h.workspace.openProjectManagerModal();
  h.workspace.setProjectManagerTab('samples');
  await vi.waitFor(() => {
    expect(h.workspace.samplesManifestStatus).toBe('ready');
  });
  const entry = h.workspace.samplesList.find((s) => s.id === CPU_SLUG);
  expect(entry).toBeDefined();
  if (entry === undefined) {
    throw new Error(`Missing sample "${CPU_SLUG}" in samplesList.`);
  }
  await h.workspace.requestLoadSample(entry);
  await h.workspace.waitForWorkerSync();
  h.workspace.pollTelemetryNow();
}

function assertZeroPinCrossingsAndOverlaps(h: E2EWorkspaceHarness): void {
  const schematic = h.workspace.activeProject.schematic;
  const wires = schematic.wires;
  assertAllWiresOrthogonal(wires);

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

function compileCpuSampleAndSetupBackend(backend: SimBackend): {
  readonly asciiKeyId: ComponentId;
  readonly resetBtnId: ComponentId;
  readonly progRomId: ComponentId;
  readonly dataRamId: ComponentId;
} {
  const imported = importProjectBundle(SAMPLE_BUNDLE_RAW_BY_SLUG[CPU_SLUG], { preserveId: false });
  const compiled = compileSchematic(imported.schematic, {
    netlistGeneration: 1,
    customIcs: createCustomIcRegistry(imported.customIcs),
  });
  expect(compiled.ok).toBe(true);
  if (!compiled.ok) {
    throw new Error('Failed to compile CPU sample netlist.');
  }
  const loadRes = backend.loadNetlist(
    JSON.stringify(compiled.netlist),
    'coldReset',
    [],
    Math.max(512, compiled.netlist.nodeCount),
  );
  expect(loadRes.ok).toBe(true);

  const asciiKey = findComponentByLabel(imported.schematic, 'ASCII_KEY', 'io_ascii_input');
  const resetBtn = findComponentByLabel(imported.schematic, 'RESET', 'io_button');
  const progRom = findComponentByLabel(imported.schematic, 'PROG_FONT_ROM', 'mem_rw_64k');
  const dataRam = findComponentByLabel(imported.schematic, 'DATA_RAM', 'mem_rw_64k');
  return {
    asciiKeyId: asciiKey.id,
    resetBtnId: resetBtn.id,
    progRomId: progRom.id,
    dataRamId: dataRam.id,
  };
}

function readBackendVram(backend: SimBackend): Uint8Array {
  const out = new Uint8Array(256);
  backend.copyAllVramTo([out]);
  return out;
}

function readBackendMemory(
  backend: SimBackend,
  compId: ComponentId,
  offset: number,
  len: number,
): Uint8Array {
  const out = new Uint8Array(len);
  const res = backend.copyMemorySlice(compId, offset, out);
  expect(res.ok).toBe(true);
  return out;
}

afterEach(() => {
  while (activeHarnesses.length > 0) {
    activeHarnesses.pop()?.dispose();
  }
  while (activeBackends.length > 0) {
    activeBackends.pop()?.dispose?.();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Phase 13 Curated CPU Sample E2E Suite (SAMPLE-08, REQ-STOR-010)', () => {
  it('T1-P13-01: clean load via Sample Picker, manifest index 7, inventory, annotations, pinning, hit-testing, and zero crossings/overlaps', async () => {
    const manifest = parseSampleManifest(SAMPLE_MANIFEST_RAW);
    expect(manifest.samples).toHaveLength(8);
    expect(manifest.samples[7]).toEqual({
      id: 'simple-cpu-ascii-dot-matrix',
      title: 'Simple 8-Bit CPU: ASCII Glyph Renderer',
      description:
        'Executes a stored 16-bit machine-code program from 64 KiB ROM on a 4-phase 8-bit CPU, caching keystrokes in Data RAM and blitting 16×16 ASCII font bitmaps onto the dot matrix.',
      path: '/samples/simple-cpu-ascii-dot-matrix.json',
      docPath: 'docs/samples/simple-cpu-ascii-dot-matrix.md',
    });

    const h = await makeHarness();
    expect(h.simClient.backend).toBe('wasm-rust');
    const storageBefore = new Map(h.storage.snapshot());
    let fitCalls = 0;
    h.workspace.registerFitHandler(() => {
      fitCalls += 1;
    });

    await loadCpuSampleViaPicker(h);
    expect(fitCalls).toBe(1);
    expect(h.workspace.isDirty).toBe(false);
    expect(h.workspace.lastSavedAt).toBeNull();
    expect(h.workspace.activeProject.customIcs).toEqual([]);
    expect(h.workspace.compileDiagnostics).toEqual([]);
    expect(await h.storageService.listProjects()).toEqual([]);
    expect(new Map(h.storage.snapshot())).toEqual(storageBefore);

    assertZeroPinCrossingsAndOverlaps(h);

    const schematic = h.workspace.activeProject.schematic;
    expect(
      schematic.components.filter((c) => c.typeId === 'port_input' || c.typeId === 'port_output'),
    ).toHaveLength(0);

    const activePrimitives = schematic.components.filter(
      (c) => !isAnnotationTypeId(c.typeId) && !isTunnelTypeId(c.typeId),
    );
    expect(activePrimitives).toHaveLength(38);

    const tunnels = schematic.components.filter((c) => c.typeId === 'anno_tunnel');
    expect(tunnels.length).toBeGreaterThan(0);

    const boxes = schematic.components.filter((c) => c.typeId === 'anno_box');
    const labels = schematic.components.filter((c) => c.typeId === 'anno_label');
    const inlineNotes = schematic.components.filter((c) => c.typeId === 'anno_inline_note');
    expect(boxes).toHaveLength(5);
    expect(labels.length).toBeGreaterThanOrEqual(4);
    expect(inlineNotes).toHaveLength(1);

    for (const box of boxes) {
      const w = box.params.width ?? 0;
      const hBox = box.params.height ?? 0;
      expect(box.rotation).toBe(0);
      expect(w).toBeGreaterThanOrEqual(5);
      expect(w).toBeLessThanOrEqual(100);
      expect(hBox).toBeGreaterThanOrEqual(5);
      expect(hBox).toBeLessThanOrEqual(100);
    }

    const isaNote = inlineNotes[0];
    expect(isaNote).toBeDefined();
    expect(isaNote?.rotation).toBe(0);
    expect(isaNote?.label).toBe('8-Bit CPU ISA, Memory & Port Map');
    expect(isaNote?.params.text).toContain('LDI');
    expect(isaNote?.params.text).toContain('LDF');

    const asciiKey = findComponentByLabel(schematic, 'ASCII_KEY', 'io_ascii_input');
    const dotMatrix = findComponentByLabel(schematic, 'DOT_MATRIX', 'io_dot_matrix_16');
    const resetBtn = findComponentByLabel(schematic, 'RESET', 'io_button');
    const sysClk = findComponentByLabel(schematic, 'SYS_CLK', 'io_clock');
    const progRom = findComponentByLabel(schematic, 'PROG_FONT_ROM', 'mem_rw_64k');
    const dataRam = findComponentByLabel(schematic, 'DATA_RAM', 'mem_rw_64k');

    expect(asciiKey.params.value).toBe(65);
    expect(asciiKey.params.pinned).toBe(true);
    expect(dotMatrix.params.color).toBe('green');
    expect(dotMatrix.params.pinned).toBe(true);
    expect(sysClk.params.halfPeriodTicks).toBe(5);
    expect(progRom.params.readOnly).toBe(true);
    expect(dataRam.params.readOnly).toBe(false);

    const pinned = schematic.components.filter((c) => c.params.pinned === true);
    expect(pinned.map((c) => c.id).sort((a, b) => a - b)).toEqual(
      [asciiKey.id, dotMatrix.id].sort((a, b) => a - b),
    );

    // Actuator hit-testing passes at both 1000x700 and 600x400 computeFitCamera + Pinned HUD
    for (const vp of [
      { width: 1000, height: 700 },
      { width: 600, height: 400 },
    ]) {
      const cam = computeFitCamera(schematic, vp);
      for (const actuatorComp of [asciiKey, resetBtn]) {
        const zones = getInnerActuatorZones(actuatorComp);
        expect(zones).toHaveLength(1);
        const z = zones[0];
        if (!z) continue;
        const cx = (z.zone.bounds.minX + z.zone.bounds.maxX) / 2;
        const cy = (z.zone.bounds.minY + z.zone.bounds.maxY) / 2;
        const hit = hitTestCanvasPoint(cx, cy, schematic, cam.zoom);
        expect(hit).toMatchObject({
          kind: 'inner-actuator',
          component: { id: actuatorComp.id },
        });
      }
      const hud = computePinnedHudLayout(schematic.components, vp, true, 16);
      expect(hud.cards).toHaveLength(2);
      const asciiHud = hud.cards.find((c) => c.component.id === asciiKey.id);
      expect(asciiHud).toBeDefined();
      if (asciiHud) {
        const hudHit = hitTestPinnedHudPoint(
          asciiHud.cardCenterX,
          asciiHud.cardCenterY,
          schematic,
          vp,
          true,
        );
        expect(hudHit).toMatchObject({
          kind: 'inner-actuator',
          actuatorId: 'ascii-capture',
          component: { id: asciiKey.id },
        });
      }
    }
  });

  it('T2-P13-02: power-on boot renders exact 16x16 "A" (0x41) glyph in DOT_MATRIX VRAM and writes DATA_RAM[0x0000..0x0001] on both Wasm and Mock backends', async () => {
    // 1. WasmSimBackend via full WorkspaceLogic + SAB harness
    const h = await makeHarness();
    await loadCpuSampleViaPicker(h);

    const schematic = h.workspace.activeProject.schematic;
    const progRom = findComponentByLabel(schematic, 'PROG_FONT_ROM', 'mem_rw_64k');
    const dataRam = findComponentByLabel(schematic, 'DATA_RAM', 'mem_rw_64k');
    const dotMatrix = findComponentByLabel(schematic, 'DOT_MATRIX', 'io_dot_matrix_16');

    const romCode = await h.workspace.readMemory(progRom.id, 0x0000, 100);
    expect(romCode.data).toHaveLength(100);
    expect(romCode.data.some((b) => b !== 0)).toBe(true);
    // Boot preamble: 0x00: LDI R0,0 (0x00,0x00), 0x02: STM [0x00],R0 (0x60,0x00), 0x04: STM [0x01],R0 (0x60,0x01)
    expect(Array.from(romCode.data.subarray(0, 6))).toEqual([0x00, 0x00, 0x60, 0x00, 0x60, 0x01]);

    const romFontA = await h.workspace.readMemory(progRom.id, 0x41 << 8, 32);
    const expectedAFromRom = expandRom32ToVram256(romFontA.data);
    const expectedARef = expandReference8x8ToVram256(REFERENCE_FONT_8X8[0x41] ?? []);
    expect(Array.from(expectedAFromRom)).toEqual(Array.from(expectedARef));

    await runWorkspaceTicksFast(h, RENDER_TICKS);

    const wasmVram = h.workspace.readVramRegion(dotMatrix.id);
    expect(wasmVram).not.toBeNull();
    if (!wasmVram) return;
    expect(wasmVram.data).toHaveLength(256);
    expect(Array.from(wasmVram.data)).toEqual(Array.from(expectedARef));

    const wasmRam = await h.workspace.readMemory(dataRam.id, 0x0000, 16);
    expect(wasmRam.data[0]).toBe(0x41);
    expect(wasmRam.data[1]).toBe(1);

    // 2. MockSimBackend direct verification
    const mock = new MockSimBackend();
    activeBackends.push(mock);
    const ids = compileCpuSampleAndSetupBackend(mock);
    mock.advanceTicks(RENDER_TICKS);

    const mockVram = readBackendVram(mock);
    const mockRam = readBackendMemory(mock, ids.dataRamId, 0x0000, 16);
    expect(Array.from(mockVram)).toEqual(Array.from(expectedARef));
    expect(mockRam[0]).toBe(0x41);
    expect(mockRam[1]).toBe(1);
  });

  it('T3-P13-03: live ASCII input pokes ("A" -> "Z" -> " " -> "?" -> "7" -> "@" -> "a" -> "~") update RAM and overwrite all 256 DOT_MATRIX pixels on both Wasm and Mock backends', async () => {
    const h = await makeHarness();
    await loadCpuSampleViaPicker(h);

    const schematic = h.workspace.activeProject.schematic;
    const asciiKey = findComponentByLabel(schematic, 'ASCII_KEY', 'io_ascii_input');
    const progRom = findComponentByLabel(schematic, 'PROG_FONT_ROM', 'mem_rw_64k');
    const dataRam = findComponentByLabel(schematic, 'DATA_RAM', 'mem_rw_64k');
    const dotMatrix = findComponentByLabel(schematic, 'DOT_MATRIX', 'io_dot_matrix_16');

    const mock = new MockSimBackend();
    activeBackends.push(mock);
    const mockIds = compileCpuSampleAndSetupBackend(mock);

    // Boot 'A' first
    await runWorkspaceTicksFast(h, RENDER_TICKS);
    mock.advanceTicks(RENDER_TICKS);

    const sequence: ReadonlyArray<{
      readonly ch: string;
      readonly code: number;
      readonly count: number;
    }> = [
      { ch: 'Z', code: 0x5a, count: 2 },
      { ch: ' ', code: 0x20, count: 3 },
      { ch: '?', code: 0x3f, count: 4 },
      { ch: '7', code: 0x37, count: 5 },
      { ch: '@', code: 0x40, count: 6 },
      { ch: 'a', code: 0x61, count: 7 },
      { ch: '~', code: 0x7e, count: 8 },
    ];

    for (const step of sequence) {
      h.workspace.pokeByteInput(asciiKey.id, step.code);
      await runWorkspaceTicksFast(h, RENDER_TICKS);

      expect(mock.applyInputPoke(mockIds.asciiKeyId, INPUT_KIND_BYTE_SET, step.code)).toBe(true);
      mock.advanceTicks(RENDER_TICKS);

      const romGlyph = await h.workspace.readMemory(progRom.id, step.code << 8, 32);
      const expectedFromRom = expandRom32ToVram256(romGlyph.data);
      const expectedRef = expandReference8x8ToVram256(REFERENCE_FONT_8X8[step.code] ?? []);
      expect(Array.from(expectedFromRom)).toEqual(Array.from(expectedRef));

      if (step.code === 0x20) {
        expect(expectedRef.every((b) => b === 0x00)).toBe(true);
      }

      const wasmVram = h.workspace.readVramRegion(dotMatrix.id);
      expect(wasmVram).not.toBeNull();
      if (!wasmVram) return;
      expect(Array.from(wasmVram.data)).toEqual(Array.from(expectedRef));

      const wasmRam = await h.workspace.readMemory(dataRam.id, 0x0000, 16);
      expect(wasmRam.data[0], `Wasm RAM[0] for '${step.ch}'`).toBe(step.code);
      expect(wasmRam.data[1], `Wasm RAM[1] render_count for '${step.ch}'`).toBe(step.count);

      const mockVram = readBackendVram(mock);
      const mockRam = readBackendMemory(mock, mockIds.dataRamId, 0x0000, 16);
      expect(Array.from(mockVram)).toEqual(Array.from(expectedRef));
      expect(mockRam[0]).toBe(step.code);
      expect(mockRam[1]).toBe(step.count);
    }
  });

  it('T4-P13-04: idle polling stability (+10,000 ticks), workspace.reset(), and live canvas RESET button reboot on both Wasm and Mock backends', async () => {
    const h = await makeHarness();
    await loadCpuSampleViaPicker(h);

    const schematic = h.workspace.activeProject.schematic;
    const asciiKey = findComponentByLabel(schematic, 'ASCII_KEY', 'io_ascii_input');
    const resetBtn = findComponentByLabel(schematic, 'RESET', 'io_button');
    const dataRam = findComponentByLabel(schematic, 'DATA_RAM', 'mem_rw_64k');
    const dotMatrix = findComponentByLabel(schematic, 'DOT_MATRIX', 'io_dot_matrix_16');

    const mock = new MockSimBackend();
    activeBackends.push(mock);
    const mockIds = compileCpuSampleAndSetupBackend(mock);

    const expectedA = expandReference8x8ToVram256(REFERENCE_FONT_8X8[0x41] ?? []);
    const expectedZ = expandReference8x8ToVram256(REFERENCE_FONT_8X8[0x5a] ?? []);
    const expectedQ = expandReference8x8ToVram256(REFERENCE_FONT_8X8[0x3f] ?? []);
    const allZero256 = new Uint8Array(256);

    // Render 'A' then '?'
    await runWorkspaceTicksFast(h, RENDER_TICKS);
    h.workspace.pokeByteInput(asciiKey.id, 0x3f);
    await runWorkspaceTicksFast(h, RENDER_TICKS);

    mock.advanceTicks(RENDER_TICKS);
    mock.applyInputPoke(mockIds.asciiKeyId, INPUT_KIND_BYTE_SET, 0x3f);
    mock.advanceTicks(RENDER_TICKS);

    // 1. Idle stability: advancing 10,000 extra ticks with unchanged input does NOT increment render_count or alter VRAM
    await runWorkspaceTicksFast(h, IDLE_TICKS);
    mock.advanceTicks(IDLE_TICKS);

    const idleWasmVram = h.workspace.readVramRegion(dotMatrix.id);
    expect(idleWasmVram).not.toBeNull();
    if (!idleWasmVram) return;
    expect(Array.from(idleWasmVram.data)).toEqual(Array.from(expectedQ));
    const idleWasmRam = await h.workspace.readMemory(dataRam.id, 0x0000, 16);
    expect(idleWasmRam.data[0]).toBe(0x3f);
    expect(idleWasmRam.data[1]).toBe(2);

    expect(Array.from(readBackendVram(mock))).toEqual(Array.from(expectedQ));
    const idleMockRam = readBackendMemory(mock, mockIds.dataRamId, 0x0000, 16);
    expect(idleMockRam[0]).toBe(0x3f);
    expect(idleMockRam[1]).toBe(2);

    // 2. workspace.reset() / mock.reset(): clears RAM & VRAM, restores ASCII_KEY=0x41, re-renders 'A' with render_count=1
    await h.workspace.reset();
    await h.workspace.waitForWorkerSync();
    h.workspace.pollTelemetryNow();

    expect(mock.reset([]).ok).toBe(true);

    const resetWasmVram = h.workspace.readVramRegion(dotMatrix.id);
    expect(resetWasmVram).not.toBeNull();
    if (!resetWasmVram) return;
    expect(Array.from(resetWasmVram.data)).toEqual(Array.from(allZero256));
    const resetWasmRam = await h.workspace.readMemory(dataRam.id, 0x0000, 16);
    expect(resetWasmRam.data.every((b) => b === 0)).toBe(true);

    expect(Array.from(readBackendVram(mock))).toEqual(Array.from(allZero256));
    expect(readBackendMemory(mock, mockIds.dataRamId, 0x0000, 16).every((b) => b === 0)).toBe(true);

    await runWorkspaceTicksFast(h, RENDER_TICKS);
    mock.advanceTicks(RENDER_TICKS);

    const postResetWasmVram = h.workspace.readVramRegion(dotMatrix.id);
    expect(postResetWasmVram).not.toBeNull();
    if (!postResetWasmVram) return;
    expect(Array.from(postResetWasmVram.data)).toEqual(Array.from(expectedA));
    const postResetWasmRam = await h.workspace.readMemory(dataRam.id, 0x0000, 16);
    expect(postResetWasmRam.data[0]).toBe(0x41);
    expect(postResetWasmRam.data[1]).toBe(1);

    expect(Array.from(readBackendVram(mock))).toEqual(Array.from(expectedA));
    const postResetMockRam = readBackendMemory(mock, mockIds.dataRamId, 0x0000, 16);
    expect(postResetMockRam[0]).toBe(0x41);
    expect(postResetMockRam[1]).toBe(1);

    // 3. Poke 'Z' so active key !== 0x41 (count=2), then press & release canvas RESET io_button while running
    h.workspace.pokeByteInput(asciiKey.id, 0x5a);
    await runWorkspaceTicksFast(h, RENDER_TICKS);
    expect((await h.workspace.readMemory(dataRam.id, 0x0000, 2)).data[1]).toBe(2);

    mock.applyInputPoke(mockIds.asciiKeyId, INPUT_KIND_BYTE_SET, 0x5a);
    mock.advanceTicks(RENDER_TICKS);
    expect(readBackendMemory(mock, mockIds.dataRamId, 0x0000, 2)[1]).toBe(2);

    // Press RESET while running: VRAM clears immediately
    await h.workspace.setTargetHz(1_000);
    await h.workspace.setRunState(true);
    h.workspace.pressButton(resetBtn.id);
    stepRunningSlice(h, 10);
    const heldVram = h.workspace.readVramRegion(dotMatrix.id);
    expect(heldVram).not.toBeNull();
    if (!heldVram) return;
    expect(Array.from(heldVram.data)).toEqual(Array.from(allZero256));

    // Release RESET while still running -> CPU reboots from 0x00 and re-renders active key 'Z' with RAM[0x0001] === 1
    h.workspace.releaseButton(resetBtn.id);
    await h.workspace.setTargetHz(1_000_000);
    const rebootTargetTick = h.workspace.telemetry.tick + RENDER_TICKS;
    for (let guard = 0; guard < 200 && h.workspace.telemetry.tick < rebootTargetTick; guard++) {
      stepRunningSlice(h, 20);
    }
    await h.workspace.setRunState(false);
    h.workspace.pollTelemetryNow();
    expect(h.workspace.telemetry.tick).toBeGreaterThanOrEqual(rebootTargetTick);

    const rebootWasmVram = h.workspace.readVramRegion(dotMatrix.id);
    expect(rebootWasmVram).not.toBeNull();
    if (!rebootWasmVram) return;
    expect(Array.from(rebootWasmVram.data)).toEqual(Array.from(expectedZ));
    const rebootWasmRam = await h.workspace.readMemory(dataRam.id, 0x0000, 16);
    expect(rebootWasmRam.data[0]).toBe(0x5a);
    expect(rebootWasmRam.data[1]).toBe(1);

    // Same live RESET button press/release on MockSimBackend
    expect(mock.applyInputPoke(mockIds.resetBtnId, INPUT_KIND_BUTTON_SET, 1)).toBe(true);
    mock.advanceTicks(10n);
    expect(Array.from(readBackendVram(mock))).toEqual(Array.from(allZero256));
    expect(mock.applyInputPoke(mockIds.resetBtnId, INPUT_KIND_BUTTON_SET, 0)).toBe(true);
    mock.advanceTicks(RENDER_TICKS);
    expect(Array.from(readBackendVram(mock))).toEqual(Array.from(expectedZ));
    const rebootMockRam = readBackendMemory(mock, mockIds.dataRamId, 0x0000, 16);
    expect(rebootMockRam[0]).toBe(0x5a);
    expect(rebootMockRam[1]).toBe(1);
  });

  it('T5-P13-05: WasmSimBackend vs MockSimBackend byte-identical 256-byte VRAM and DATA_RAM (0x0000..0x0010) parity across "A", "Z", " ", "?"', async () => {
    const rawWasm = await createDefaultSimBackend();
    expect(rawWasm).toBeInstanceOf(WasmSimBackend);
    const wasm = rawWasm as WasmSimBackend;
    const mock = new MockSimBackend();
    activeBackends.push(wasm, mock);

    const wasmIds = compileCpuSampleAndSetupBackend(wasm);
    const mockIds = compileCpuSampleAndSetupBackend(mock);

    const assertByteIdenticalState = (label: string): void => {
      const wVram = readBackendVram(wasm);
      const mVram = readBackendVram(mock);
      expect(Array.from(wVram), `VRAM mismatch at ${label}`).toEqual(Array.from(mVram));

      const wRam = readBackendMemory(wasm, wasmIds.dataRamId, 0x0000, 16);
      const mRam = readBackendMemory(mock, mockIds.dataRamId, 0x0000, 16);
      expect(Array.from(wRam), `DATA_RAM mismatch at ${label}`).toEqual(Array.from(mRam));
    };

    // Boot 'A'
    wasm.advanceTicks(RENDER_TICKS);
    mock.advanceTicks(RENDER_TICKS);
    assertByteIdenticalState("boot 'A'");

    // 'Z' -> ' ' -> '?'
    for (const [ch, code] of [
      ['Z', 0x5a],
      [' ', 0x20],
      ['?', 0x3f],
    ] as const) {
      expect(wasm.applyInputPoke(wasmIds.asciiKeyId, INPUT_KIND_BYTE_SET, code)).toBe(true);
      expect(mock.applyInputPoke(mockIds.asciiKeyId, INPUT_KIND_BYTE_SET, code)).toBe(true);
      wasm.advanceTicks(RENDER_TICKS);
      mock.advanceTicks(RENDER_TICKS);
      assertByteIdenticalState(`char '${ch}' (0x${code.toString(16)})`);
    }

    // Idle 10,000 ticks
    wasm.advanceTicks(IDLE_TICKS);
    mock.advanceTicks(IDLE_TICKS);
    assertByteIdenticalState('idle +10,000 ticks');

    // Canvas RESET button press + release
    expect(wasm.applyInputPoke(wasmIds.resetBtnId, INPUT_KIND_BUTTON_SET, 1)).toBe(true);
    expect(mock.applyInputPoke(mockIds.resetBtnId, INPUT_KIND_BUTTON_SET, 1)).toBe(true);
    wasm.advanceTicks(10n);
    mock.advanceTicks(10n);
    assertByteIdenticalState('RESET held');

    expect(wasm.applyInputPoke(wasmIds.resetBtnId, INPUT_KIND_BUTTON_SET, 0)).toBe(true);
    expect(mock.applyInputPoke(mockIds.resetBtnId, INPUT_KIND_BUTTON_SET, 0)).toBe(true);
    wasm.advanceTicks(RENDER_TICKS);
    mock.advanceTicks(RENDER_TICKS);
    assertByteIdenticalState('RESET released + re-render');
  });

  it('T5-P13-06: mid-render keystroke preemption ("A" @ 15k -> "Z") and rapid burst ("7" -> "@" -> "!" @ 500t) recover cleanly with Wasm/Mock parity', async () => {
    const h = await makeHarness();
    await loadCpuSampleViaPicker(h);

    const schematic = h.workspace.activeProject.schematic;
    const asciiKey = findComponentByLabel(schematic, 'ASCII_KEY', 'io_ascii_input');
    const dataRam = findComponentByLabel(schematic, 'DATA_RAM', 'mem_rw_64k');
    const dotMatrix = findComponentByLabel(schematic, 'DOT_MATRIX', 'io_dot_matrix_16');

    const rawWasm = await createDefaultSimBackend();
    expect(rawWasm).toBeInstanceOf(WasmSimBackend);
    const wasm = rawWasm as WasmSimBackend;
    const mock = new MockSimBackend();
    activeBackends.push(wasm, mock);
    const wasmIds = compileCpuSampleAndSetupBackend(wasm);
    const mockIds = compileCpuSampleAndSetupBackend(mock);

    const expectedZ = expandReference8x8ToVram256(REFERENCE_FONT_8X8[0x5a] ?? []);
    const expectedBang = expandReference8x8ToVram256(REFERENCE_FONT_8X8[0x21] ?? []);

    // 1. Mid-render keystroke preemption: start boot 'A' for 15,000 ticks, then poke 'Z' mid-blit
    await runWorkspaceTicksFast(h, 15_000n);
    h.workspace.pokeByteInput(asciiKey.id, 0x5a);
    await runWorkspaceTicksFast(h, 100_000n);

    wasm.advanceTicks(15_000n);
    mock.advanceTicks(15_000n);
    expect(wasm.applyInputPoke(wasmIds.asciiKeyId, INPUT_KIND_BYTE_SET, 0x5a)).toBe(true);
    expect(mock.applyInputPoke(mockIds.asciiKeyId, INPUT_KIND_BYTE_SET, 0x5a)).toBe(true);
    wasm.advanceTicks(100_000n);
    mock.advanceTicks(100_000n);

    const preemptWasmVram = h.workspace.readVramRegion(dotMatrix.id);
    expect(preemptWasmVram).not.toBeNull();
    if (!preemptWasmVram) return;
    expect(Array.from(preemptWasmVram.data)).toEqual(Array.from(expectedZ));
    const preemptWasmRam = await h.workspace.readMemory(dataRam.id, 0x0000, 16);
    expect(preemptWasmRam.data[0]).toBe(0x5a);
    expect(preemptWasmRam.data[1]).toBe(2);

    expect(Array.from(readBackendVram(wasm))).toEqual(Array.from(expectedZ));
    expect(Array.from(readBackendVram(mock))).toEqual(Array.from(expectedZ));
    expect(Array.from(readBackendMemory(wasm, wasmIds.dataRamId, 0x0000, 16))).toEqual(
      Array.from(readBackendMemory(mock, mockIds.dataRamId, 0x0000, 16)),
    );

    // 2. Rapid burst ('7' -> '@' -> '!' @ 500-tick spacing) while first character is still rendering
    for (const burstCode of [0x37, 0x40] as const) {
      h.workspace.pokeByteInput(asciiKey.id, burstCode);
      await runWorkspaceTicksFast(h, 500n);
      expect(wasm.applyInputPoke(wasmIds.asciiKeyId, INPUT_KIND_BYTE_SET, burstCode)).toBe(true);
      expect(mock.applyInputPoke(mockIds.asciiKeyId, INPUT_KIND_BYTE_SET, burstCode)).toBe(true);
      wasm.advanceTicks(500n);
      mock.advanceTicks(500n);
    }
    h.workspace.pokeByteInput(asciiKey.id, 0x21);
    await runWorkspaceTicksFast(h, 100_000n);
    expect(wasm.applyInputPoke(wasmIds.asciiKeyId, INPUT_KIND_BYTE_SET, 0x21)).toBe(true);
    expect(mock.applyInputPoke(mockIds.asciiKeyId, INPUT_KIND_BYTE_SET, 0x21)).toBe(true);
    wasm.advanceTicks(100_000n);
    mock.advanceTicks(100_000n);

    const burstWasmVram = h.workspace.readVramRegion(dotMatrix.id);
    expect(burstWasmVram).not.toBeNull();
    if (!burstWasmVram) return;
    expect(Array.from(burstWasmVram.data)).toEqual(Array.from(expectedBang));
    const burstWasmRam = await h.workspace.readMemory(dataRam.id, 0x0000, 16);
    expect(burstWasmRam.data[0]).toBe(0x21);
    expect(burstWasmRam.data[1]).toBeGreaterThanOrEqual(3);

    expect(Array.from(readBackendVram(wasm))).toEqual(Array.from(expectedBang));
    expect(Array.from(readBackendVram(mock))).toEqual(Array.from(expectedBang));
    expect(Array.from(readBackendMemory(wasm, wasmIds.dataRamId, 0x0000, 16))).toEqual(
      Array.from(readBackendMemory(mock, mockIds.dataRamId, 0x0000, 16)),
    );
  });

  it('T1-P13-07: import -> export -> import round-trip preserves ordered validateMemoryChunks for PROG_FONT_ROM & DATA_RAM and executes cleanly', async () => {
    const imported1 = importProjectBundle(SAMPLE_BUNDLE_RAW_BY_SLUG[CPU_SLUG], {
      preserveId: false,
    });
    const rom1 = findComponentByLabel(imported1.schematic, 'PROG_FONT_ROM', 'mem_rw_64k');
    const ram1 = findComponentByLabel(imported1.schematic, 'DATA_RAM', 'mem_rw_64k');

    const romChunks1 = validateMemoryChunks(rom1.params.initialChunks, { requireOrdered: true });
    const ramChunks1 = validateMemoryChunks(ram1.params.initialChunks ?? [], {
      requireOrdered: true,
    });
    expect(romChunks1.length).toBeGreaterThan(0);
    expect(ramChunks1).toEqual([]);

    const exportedJson = exportProjectBundle(imported1, () => undefined);
    const imported2 = importProjectBundle(exportedJson, { preserveId: false });
    const rom2 = findComponentByLabel(imported2.schematic, 'PROG_FONT_ROM', 'mem_rw_64k');
    const ram2 = findComponentByLabel(imported2.schematic, 'DATA_RAM', 'mem_rw_64k');

    const romChunks2 = validateMemoryChunks(rom2.params.initialChunks, { requireOrdered: true });
    const ramChunks2 = validateMemoryChunks(ram2.params.initialChunks ?? [], {
      requireOrdered: true,
    });
    expect(romChunks2).toEqual(romChunks1);
    expect(ramChunks2).toEqual([]);
    expect(rom2.params.readOnly).toBe(true);
    expect(ram2.params.readOnly).toBe(false);

    const h = await makeHarness({ initialProject: imported2 });
    const dotMatrix = findComponentByLabel(
      h.workspace.activeProject.schematic,
      'DOT_MATRIX',
      'io_dot_matrix_16',
    );
    const dataRam = findComponentByLabel(
      h.workspace.activeProject.schematic,
      'DATA_RAM',
      'mem_rw_64k',
    );

    await runWorkspaceTicksFast(h, RENDER_TICKS);
    const vram = h.workspace.readVramRegion(dotMatrix.id);
    expect(vram).not.toBeNull();
    if (!vram) return;
    expect(Array.from(vram.data)).toEqual(
      Array.from(expandReference8x8ToVram256(REFERENCE_FONT_8X8[0x41] ?? [])),
    );
    const ramAfter = await h.workspace.readMemory(dataRam.id, 0x0000, 4);
    expect(ramAfter.data[0]).toBe(0x41);
    expect(ramAfter.data[1]).toBe(1);
  });
});
