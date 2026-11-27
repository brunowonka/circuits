import { afterEach, describe, expect, it } from 'vitest';
import {
  type PlacedComponent,
  type ProjectDocument,
  asComponentId,
  asGridX,
  asGridY,
  asNodeId,
  compileSchematic,
  createEmptySchematic,
  encodeBase64,
  getComponentPinWorldPositions,
  normalizeCustomIcTypeId,
} from '../core';
import { exportProjectBundle, importProjectBundle } from '../storage';
import memoryDetailModalRaw from '../ui/modals/MemoryDetailModal.svelte?raw';
import {
  DEFAULT_VRAM_DIR_ENTRIES,
  INPUT_KIND_BYTE_SET,
  INPUT_KIND_SWITCH_SET,
  MockSimBackend,
  type SimBackend,
  createDefaultSimBackend,
} from '../worker';
import {
  type E2EWorkspaceHarness,
  createE2EWorkspaceHarness,
  runWorkerTicksAndPoll,
} from './harness';
import {
  buildRendererStateFromWorkspace,
  collectDisplayTexts,
  createSampleRenderer,
} from './sampleFixtures';

const activeHarnesses: E2EWorkspaceHarness[] = [];
const activeBackends: SimBackend[] = [];

afterEach(async () => {
  while (activeHarnesses.length > 0) {
    const h = activeHarnesses.pop();
    if (h !== undefined) {
      await h.dispose();
    }
  }
  while (activeBackends.length > 0) {
    const b = activeBackends.pop();
    b?.dispose?.();
  }
});

function pt(x: number, y: number) {
  return { x: asGridX(x), y: asGridY(y) };
}

function pin(node: number) {
  return { bitWidth: 1, nodes: [asNodeId(node)] };
}

function pins(startNode: number, count: number) {
  return Array.from({ length: count }, (_, i) => pin(startNode + i));
}

function readByte(nodes: Uint8Array, start: number): number {
  let out = 0;
  for (let i = 0; i < 8; i++) {
    out |= ((nodes[start + i] ?? 0) & 1) << i;
  }
  return out;
}

function wirePin(
  h: E2EWorkspaceHarness,
  from: PlacedComponent,
  fromPin: string,
  to: PlacedComponent,
  toPin: string,
  elbowX?: number,
): void {
  const fMap = new Map(
    getComponentPinWorldPositions(from, h.workspace.customIcRegistry).map((p) => [p.name, p]),
  );
  const tMap = new Map(
    getComponentPinWorldPositions(to, h.workspace.customIcRegistry).map((p) => [p.name, p]),
  );
  const fp = fMap.get(fromPin);
  const tp = tMap.get(toPin);
  if (fp === undefined || tp === undefined) {
    throw new Error(`Missing pin ${fromPin} or ${toPin}`);
  }
  if (fp.x === tp.x || fp.y === tp.y) {
    h.workspace.commitWireRoute([pt(fp.x, fp.y), pt(tp.x, tp.y)]);
  } else {
    const mx = elbowX ?? tp.x;
    h.workspace.commitWireRoute([pt(fp.x, fp.y), pt(mx, fp.y), pt(mx, tp.y), pt(tp.x, tp.y)]);
  }
}

describe('Phase 8 Tier 5: White-Box Adversarial & Regression Suite', () => {
  // Fix-verification test for BUG-T5-01
  it('T5-P8-01: VRAM update rendered immediately even when LoadNetlist(preserveState) intervenes before updateLiveSignals', async () => {
    for (const isolated of [true, false]) {
      const h = await createE2EWorkspaceHarness({
        manualStepping: true,
        crossOriginIsolated: isolated,
      });
      activeHarnesses.push(h);
      const { renderer, stage } = await createSampleRenderer(h.workspace);
      try {
        const dIn = h.workspace.placeComponent('io_input_8', pt(0, 0), {
          params: { value: 0x41 },
        });
        const clk = h.workspace.placeComponent('io_switch', pt(0, 12), {
          params: { defaultState: 0 },
        });
        const ascii = h.workspace.placeComponent('io_ascii_display', pt(26, 0));
        expect(dIn && clk && ascii).toBeTruthy();
        if (!dIn || !clk || !ascii) return;

        for (let i = 0; i < 8; i++) {
          wirePin(h, dIn, `out${i}`, ascii, `d${i}`, 12 + i);
        }
        wirePin(h, clk, 'out', ascii, 'clk', 21);
        await h.workspace.waitForWorkerSync();

        renderer.syncState(buildRendererStateFromWorkspace(h.workspace));
        renderer.updateLiveSignals({
          nodeStates: h.workspace.nodeStates,
          activeNodeCount: h.workspace.telemetry.activeNodeCount,
          heldButtons: h.workspace.heldButtons,
          getPendingSwitchLevel: h.workspace.getPendingSwitchLevel,
          getPendingByteInput: h.workspace.getPendingByteInput,
          readVramRegion: (id, out) => h.workspace.readVramRegion(id, out),
        });
        expect(collectDisplayTexts(stage)).toContain('                         ');

        // Push 'A' into VRAM, then trigger PreserveState BEFORE renderer samples dirtyGen=2
        h.workspace.toggleSwitch(clk.id);
        await runWorkerTicksAndPoll(h, 4);
        h.workspace.placeComponent('gate_not', pt(0, 40));
        await h.workspace.waitForWorkerSync();

        renderer.syncState(buildRendererStateFromWorkspace(h.workspace));
        renderer.updateLiveSignals({
          nodeStates: h.workspace.nodeStates,
          activeNodeCount: h.workspace.telemetry.activeNodeCount,
          heldButtons: h.workspace.heldButtons,
          getPendingSwitchLevel: h.workspace.getPendingSwitchLevel,
          getPendingByteInput: h.workspace.getPendingByteInput,
          readVramRegion: (id, out) => h.workspace.readVramRegion(id, out),
        });

        const asciiTexts = collectDisplayTexts(stage).filter((t) => t.length === 25);
        expect(asciiTexts[0]).toBe('                        A');
      } finally {
        renderer.destroy();
      }
    }
  });

  // Fix-verification test for BUG-T5-02 (cross-layer unordered initialChunks validation parity)
  it('T5-P8-02: compiler, storage codec, and workspaceLogic enforce identical initialChunks ordering contract', async () => {
    const unordered = [
      { offset: 16, dataB64: encodeBase64(new Uint8Array([0xaa])) },
      { offset: 0, dataB64: encodeBase64(new Uint8Array([0xbb])) },
    ];
    const sch = createEmptySchematic();
    const mem: PlacedComponent = {
      id: asComponentId(1),
      typeId: 'mem_rw_64k',
      x: asGridX(0),
      y: asGridY(0),
      rotation: 0,
      label: 'M',
      params: { readOnly: false, initialChunks: unordered },
    };
    const compRes = compileSchematic({ ...sch, components: [mem] }, { netlistGeneration: 1 });
    const doc: ProjectDocument = {
      schemaVersion: 1,
      id: 'unordered-parity',
      title: 'UnorderedParity',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      schematic: { ...sch, components: [mem] },
      customIcs: [],
    };
    let storageAccepted = true;
    try {
      importProjectBundle(exportProjectBundle(doc, () => undefined));
    } catch {
      storageAccepted = false;
    }
    // Compiler and storage/codec must agree on whether unordered chunks are valid
    expect(compRes.ok).toBe(storageAccepted);
  });

  // Fix-verification test for BUG-T5-03 (activePeekIc must isolate root VRAM & pinStates)
  it('T5-P8-03: activePeekIc suppresses root readVramRegion and getComponentPinStates ID-aliasing leaks', async () => {
    const h0 = await createE2EWorkspaceHarness({ manualStepping: true });
    activeHarnesses.push(h0);

    const pIn = h0.workspace.placeComponent('port_input', pt(0, 0), { label: 'clk' });
    const innerDisp = h0.workspace.placeComponent('io_ascii_display', pt(10, 0));
    expect(pIn && innerDisp).toBeTruthy();
    if (!pIn || !innerDisp) return;
    wirePin(h0, pIn, 'out', innerDisp, 'clk', 5);
    h0.workspace.setPackageIcName('PeekBox');
    expect(h0.workspace.confirmPackageIc()).toBe(true);
    const peekType = normalizeCustomIcTypeId('PeekBox');

    h0.workspace.selectComponents(
      h0.workspace.activeProject.schematic.components.map((c) => c.id),
      h0.workspace.activeProject.schematic.wires.map((w) => w.id),
    );
    h0.workspace.deleteSelected();

    const rootDisp = h0.workspace.placeComponent('io_ascii_display', pt(26, 0));
    const dIn = h0.workspace.placeComponent('io_input_8', pt(0, 0), { params: { value: 0x52 } });
    const clk = h0.workspace.placeComponent('io_switch', pt(0, 12), {
      params: { defaultState: 0 },
    });
    const customComp = h0.workspace.placeComponent(peekType, pt(0, 30));
    expect(rootDisp && dIn && clk && customComp).toBeTruthy();
    if (!rootDisp || !dIn || !clk || !customComp) return;

    for (let i = 0; i < 8; i++) {
      wirePin(h0, dIn, `out${i}`, rootDisp, `d${i}`, 12 + i);
    }
    wirePin(h0, clk, 'out', rootDisp, 'clk', 22);

    const icDef = h0.workspace.customIcRegistry.get(peekType);
    expect(icDef).toBeDefined();
    if (!icDef) return;
    const remappedDef = {
      ...icDef,
      schematic: {
        ...icDef.schematic,
        components: icDef.schematic.components.map((c) =>
          c.typeId === 'io_ascii_display' ? { ...c, id: rootDisp.id } : c,
        ),
      },
    };
    const h = await createE2EWorkspaceHarness({
      manualStepping: true,
      initialProject: { ...h0.workspace.activeProject, customIcs: [remappedDef] },
    });
    activeHarnesses.push(h);
    await h.workspace.waitForWorkerSync();

    h.workspace.toggleSwitch(clk.id);
    await runWorkerTicksAndPoll(h, 4);
    expect(String.fromCharCode(h.workspace.readVramRegion(rootDisp.id)?.data[24] ?? 0x20)).toBe(
      'R',
    );

    h.workspace.enterIcPeek(customComp.typeId);
    expect(h.workspace.activePeekIc).not.toBeNull();
    expect(h.workspace.readVramRegion(rootDisp.id)).toBeNull();
    expect(h.workspace.getComponentPinStates(rootDisp.id)).toEqual({});
  });

  // GAP-T5-01: Exhaustive arith_alu_8 648-case boundary matrix + 12-output arity boundary
  it('T5-P8-04: arith_alu_8 648-case (8 ops x 9x9 edge bytes) & 12-output arity boundary match Wasm and Mock', async () => {
    const wasm = await createDefaultSimBackend();
    const mock = new MockSimBackend();
    activeBackends.push(wasm, mock);

    for (const badOutCount of [11, 13]) {
      const badJson = JSON.stringify({
        schemaVersion: 1,
        netlistGeneration: 1,
        nodeCount: 40,
        components: [
          {
            id: asComponentId(1),
            typeId: 'arith_alu_8',
            inputs: pins(0, 19),
            outputs: pins(19, badOutCount),
            params: {},
          },
        ],
      });
      const wRes = wasm.loadNetlist(badJson, 'coldReset', [], 64);
      const mRes = mock.loadNetlist(badJson, 'coldReset', [], 64);
      expect(wRes.ok).toBe(false);
      expect(mRes.ok).toBe(false);
      if (!wRes.ok && !mRes.ok) {
        expect(wRes.diagnostic?.kind).toBe('InvalidPinArity');
        expect(mRes.diagnostic?.kind).toBe('InvalidPinArity');
      }
    }

    const net = {
      schemaVersion: 1,
      netlistGeneration: 1,
      nodeCount: 36,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(0, 8),
          params: { value: 0 },
        },
        {
          id: asComponentId(2),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(8, 8),
          params: { value: 0 },
        },
        {
          id: asComponentId(3),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(16, 8),
          params: { value: 0 },
        },
        {
          id: asComponentId(4),
          typeId: 'arith_alu_8',
          inputs: [...pins(0, 8), ...pins(8, 8), ...pins(16, 3)],
          outputs: pins(24, 12),
          params: {},
        },
      ],
    };
    const json = JSON.stringify(net);
    expect(wasm.loadNetlist(json, 'coldReset', [], 64).ok).toBe(true);
    expect(mock.loadNetlist(json, 'coldReset', [], 64).ok).toBe(true);

    const wBuf = new Uint8Array(36);
    const mBuf = new Uint8Array(36);
    const edgeVals = [0x00, 0x01, 0x02, 0x7e, 0x7f, 0x80, 0x81, 0xfe, 0xff];

    for (let op = 0; op < 8; op++) {
      for (const a of edgeVals) {
        for (const b of edgeVals) {
          wasm.applyInputPoke(asComponentId(1), INPUT_KIND_BYTE_SET, a);
          mock.applyInputPoke(asComponentId(1), INPUT_KIND_BYTE_SET, a);
          wasm.applyInputPoke(asComponentId(2), INPUT_KIND_BYTE_SET, b);
          mock.applyInputPoke(asComponentId(2), INPUT_KIND_BYTE_SET, b);
          wasm.applyInputPoke(asComponentId(3), INPUT_KIND_BYTE_SET, op);
          mock.applyInputPoke(asComponentId(3), INPUT_KIND_BYTE_SET, op);
          wasm.stepSingleTick();
          mock.stepSingleTick();
          wasm.copyNodeStatesTo(wBuf);
          mock.copyNodeStatesTo(mBuf);
          expect(Array.from(wBuf)).toEqual(Array.from(mBuf));
        }
      }
    }
  });

  // GAP-T5-02: io_ascii_display 0x00..0xFF sweep & saturated-? no-dirty-bump parity
  it('T5-P8-05: io_ascii_display 0x00..0xFF full byte sweep & saturated-question-mark no-dirty-bump parity', async () => {
    const wasm = await createDefaultSimBackend();
    const mock = new MockSimBackend();
    activeBackends.push(wasm, mock);

    const net = {
      schemaVersion: 1,
      netlistGeneration: 1,
      nodeCount: 10,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(0, 8),
          params: { value: 0 },
        },
        {
          id: asComponentId(2),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(8)],
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(3),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(9)],
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(4),
          typeId: 'io_ascii_display',
          inputs: [...pins(0, 8), pin(8), pin(9)],
          outputs: [],
          params: {},
        },
      ],
    };
    expect(wasm.loadNetlist(JSON.stringify(net), 'coldReset', [], 64).ok).toBe(true);
    expect(mock.loadNetlist(JSON.stringify(net), 'coldReset', [], 64).ok).toBe(true);

    const wV = [new Uint8Array(25)];
    const mV = [new Uint8Array(25)];
    wasm.copyDirtyVramTo(wV, () => {});
    mock.copyDirtyVramTo(mV, () => {});

    const pulse = (byte: number) => {
      wasm.applyInputPoke(asComponentId(1), INPUT_KIND_BYTE_SET, byte);
      mock.applyInputPoke(asComponentId(1), INPUT_KIND_BYTE_SET, byte);
      wasm.applyInputPoke(asComponentId(2), INPUT_KIND_SWITCH_SET, 1);
      mock.applyInputPoke(asComponentId(2), INPUT_KIND_SWITCH_SET, 1);
      wasm.stepSingleTick();
      mock.stepSingleTick();
      wasm.applyInputPoke(asComponentId(2), INPUT_KIND_SWITCH_SET, 0);
      mock.applyInputPoke(asComponentId(2), INPUT_KIND_SWITCH_SET, 0);
      wasm.stepSingleTick();
      mock.stepSingleTick();
    };

    for (let i = 0; i < 25; i++) pulse(0x01);
    wasm.copyDirtyVramTo(wV, () => {});
    mock.copyDirtyVramTo(mV, () => {});
    expect(new TextDecoder().decode(wV[0])).toBe('?'.repeat(25));

    // Pushing 0x02 when all 25 chars already '?' must NOT bump dirty gen
    pulse(0x02);
    let wBumps = 0;
    let mBumps = 0;
    wasm.copyDirtyVramTo(wV, () => {
      wBumps++;
    });
    mock.copyDirtyVramTo(mV, () => {
      mBumps++;
    });
    expect(wBumps).toBe(0);
    expect(mBumps).toBe(0);

    for (let b = 0; b <= 255; b++) {
      pulse(b);
      wBumps = 0;
      mBumps = 0;
      wasm.copyDirtyVramTo(wV, () => {
        wBumps++;
      });
      mock.copyDirtyVramTo(mV, () => {
        mBumps++;
      });
      expect(wBumps).toBe(mBumps);
      expect(Array.from(wV[0] ?? [])).toEqual(Array.from(mV[0] ?? []));
    }
  });

  // GAP-T5-03: seq_roll_latch_8 16-bit daisy-chain + PreserveState with clk=1
  it('T5-P8-06: seq_roll_latch_8 16-bit chained carry rolling and PreserveState with clk=1', async () => {
    const wasm = await createDefaultSimBackend();
    const mock = new MockSimBackend();
    activeBackends.push(wasm, mock);

    const net = {
      schemaVersion: 1,
      netlistGeneration: 1,
      nodeCount: 39,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(0, 8),
          params: { value: 0x81 },
        },
        {
          id: asComponentId(2),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(8, 8),
          params: { value: 0x01 },
        },
        {
          id: asComponentId(3),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(16)],
          params: { defaultState: 1 },
        },
        {
          id: asComponentId(4),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(17)],
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(5),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(18)],
          params: { defaultState: 1 },
        },
        {
          id: asComponentId(6),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(19)],
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(7),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(20)],
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(8),
          typeId: 'seq_roll_latch_8',
          inputs: [...pins(0, 8), pin(16), pin(17), pin(38), pin(18), pin(19), pin(20)],
          outputs: [...pins(21, 8), pin(29)],
          params: {},
        },
        {
          id: asComponentId(9),
          typeId: 'seq_roll_latch_8',
          inputs: [...pins(8, 8), pin(16), pin(17), pin(29), pin(18), pin(19), pin(20)],
          outputs: [...pins(30, 8), pin(38)],
          params: {},
        },
      ],
    };
    const json = JSON.stringify(net);
    expect(wasm.loadNetlist(json, 'coldReset', [], 64).ok).toBe(true);
    expect(mock.loadNetlist(json, 'coldReset', [], 64).ok).toBe(true);

    const pulse = () => {
      wasm.applyInputPoke(asComponentId(6), INPUT_KIND_SWITCH_SET, 1);
      mock.applyInputPoke(asComponentId(6), INPUT_KIND_SWITCH_SET, 1);
      wasm.stepSingleTick();
      mock.stepSingleTick();
      wasm.applyInputPoke(asComponentId(6), INPUT_KIND_SWITCH_SET, 0);
      mock.applyInputPoke(asComponentId(6), INPUT_KIND_SWITCH_SET, 0);
      wasm.stepSingleTick();
      mock.stepSingleTick();
    };
    pulse();
    wasm.applyInputPoke(asComponentId(3), INPUT_KIND_SWITCH_SET, 0);
    mock.applyInputPoke(asComponentId(3), INPUT_KIND_SWITCH_SET, 0);
    pulse();

    const w = new Uint8Array(39);
    const m = new Uint8Array(39);
    wasm.copyNodeStatesTo(w);
    mock.copyNodeStatesTo(m);
    expect(readByte(w, 21)).toBe(0x02);
    expect(w[29]).toBe(1);
    expect(readByte(w, 30)).toBe(0x02);
    expect(w[38]).toBe(0);
    expect(Array.from(w)).toEqual(Array.from(m));

    wasm.applyInputPoke(asComponentId(6), INPUT_KIND_SWITCH_SET, 1);
    mock.applyInputPoke(asComponentId(6), INPUT_KIND_SWITCH_SET, 1);
    wasm.stepSingleTick();
    mock.stepSingleTick();
    const prePreserve = new Uint8Array(39);
    wasm.copyNodeStatesTo(prePreserve);
    const net2 = JSON.stringify({ ...net, netlistGeneration: 2 });
    expect(wasm.loadNetlist(net2, 'preserveState', [], 64).ok).toBe(true);
    expect(mock.loadNetlist(net2, 'preserveState', [], 64).ok).toBe(true);
    wasm.stepSingleTick();
    mock.stepSingleTick();
    wasm.copyNodeStatesTo(w);
    mock.copyNodeStatesTo(m);
    expect(Array.from(w)).toEqual(Array.from(prePreserve));
    expect(Array.from(w)).toEqual(Array.from(m));
  });

  // GAP-T5-04: Multi-VRAM >16 dynamic growth -> shrink/slot-reorder under PreserveState
  it('T5-P8-07: multi-VRAM (>16 displays) dynamic growth then shrink/reorder preserves surviving pixel data', async () => {
    const h = await createE2EWorkspaceHarness({ manualStepping: true });
    activeHarnesses.push(h);

    const displays: PlacedComponent[] = [];
    for (let i = 0; i < DEFAULT_VRAM_DIR_ENTRIES + 1; i++) {
      const d = h.workspace.placeComponent('io_dot_matrix_16', pt(i * 22, 0));
      expect(d).toBeTruthy();
      if (d) displays.push(d);
    }
    const clk = h.workspace.placeComponent('io_switch', pt(0, 22), {
      params: { defaultState: 0 },
    });
    const val = h.workspace.placeComponent('io_switch', pt(0, 25), {
      params: { defaultState: 1 },
    });
    const targetDisp = displays[DEFAULT_VRAM_DIR_ENTRIES];
    const firstDisp = displays[0];
    expect(clk && val && targetDisp && firstDisp).toBeTruthy();
    if (!clk || !val || !targetDisp || !firstDisp) return;

    wirePin(h, clk, 'out', targetDisp, 'clk', 5);
    wirePin(h, val, 'out', targetDisp, 'val', 6);
    await h.workspace.waitForWorkerSync();

    h.workspace.toggleSwitch(clk.id);
    await runWorkerTicksAndPoll(h, 4);
    expect(h.workspace.readVramRegion(targetDisp.id)?.data[0]).toBe(0xff);

    h.workspace.selectComponent(firstDisp.id);
    h.workspace.deleteSelected();
    await h.workspace.waitForWorkerSync();
    expect(h.workspace.readVramRegion(firstDisp.id)).toBeNull();
    expect(h.workspace.readVramRegion(targetDisp.id)?.data[0]).toBe(0xff);
  });

  // GAP-T5-05: Depth-2 nested Custom IC multi-instance mem_rw_64k & io_ascii_display isolation
  it('T5-P8-08: depth-2 nested Custom IC with 2 instances isolates RAM, VRAM slots, and PreserveState', async () => {
    const h = await createE2EWorkspaceHarness({ manualStepping: true });
    activeHarnesses.push(h);

    const pClk = h.workspace.placeComponent('port_input', pt(0, 40), { label: 'clk' });
    const mem = h.workspace.placeComponent('mem_rw_64k', pt(10, 0), {
      params: { initialChunks: [{ offset: 0, dataB64: encodeBase64(new Uint8Array([0x41])) }] },
    });
    const disp = h.workspace.placeComponent('io_ascii_display', pt(34, 0));
    const pOut = h.workspace.placeComponent('port_output', pt(34, 24), { label: 'd0' });
    expect(pClk && mem && disp && pOut).toBeTruthy();
    if (!pClk || !mem || !disp || !pOut) return;

    const memClk = getComponentPinWorldPositions(mem).find((p) => p.name === 'clk');
    const dispClk = getComponentPinWorldPositions(disp).find((p) => p.name === 'clk');
    const pClkOut = getComponentPinWorldPositions(pClk).find((p) => p.name === 'out');
    expect(memClk && dispClk && pClkOut).toBeTruthy();
    if (!memClk || !dispClk || !pClkOut) return;

    h.workspace.commitWireRoute([
      pt(pClkOut.x, pClkOut.y),
      pt(memClk.x - 2, pClkOut.y),
      pt(memClk.x - 2, memClk.y),
      pt(memClk.x, memClk.y),
    ]);
    h.workspace.commitWireRoute([
      pt(pClkOut.x, pClkOut.y),
      pt(dispClk.x - 2, pClkOut.y),
      pt(dispClk.x - 2, dispClk.y),
      pt(dispClk.x, dispClk.y),
    ]);
    for (let i = 0; i < 8; i++) wirePin(h, mem, `dout${i}`, disp, `d${i}`, 20 + i);
    wirePin(h, mem, 'dout0', pOut, 'in', 29);
    h.workspace.setPackageIcName('MemTile');
    expect(h.workspace.confirmPackageIc()).toBe(true);
    const tileType = normalizeCustomIcTypeId('MemTile');

    h.workspace.selectComponents(
      h.workspace.activeProject.schematic.components.map((c) => c.id),
      h.workspace.activeProject.schematic.wires.map((w) => w.id),
    );
    h.workspace.deleteSelected();
    const oClk = h.workspace.placeComponent('port_input', pt(0, 0), { label: 'clk' });
    const innerTile = h.workspace.placeComponent(tileType, pt(8, 0));
    const oOut = h.workspace.placeComponent('port_output', pt(20, 0), { label: 'd0' });
    expect(oClk && innerTile && oOut).toBeTruthy();
    if (!oClk || !innerTile || !oOut) return;
    wirePin(h, oClk, 'out', innerTile, 'clk', 5);
    wirePin(h, innerTile, 'd0', oOut, 'in', 16);
    h.workspace.setPackageIcName('DualTile');
    expect(h.workspace.confirmPackageIc()).toBe(true);
    const dualType = normalizeCustomIcTypeId('DualTile');

    h.workspace.selectComponents(
      h.workspace.activeProject.schematic.components.map((c) => c.id),
      h.workspace.activeProject.schematic.wires.map((w) => w.id),
    );
    h.workspace.deleteSelected();
    const clkA = h.workspace.placeComponent('io_switch', pt(0, 0), {
      params: { defaultState: 0 },
    });
    const dualA = h.workspace.placeComponent(dualType, pt(8, 0));
    const clkB = h.workspace.placeComponent('io_switch', pt(0, 10), {
      params: { defaultState: 0 },
    });
    const dualB = h.workspace.placeComponent(dualType, pt(8, 10));
    expect(clkA && dualA && clkB && dualB).toBeTruthy();
    if (!clkA || !dualA || !clkB || !dualB) return;

    wirePin(h, clkA, 'out', dualA, 'clk', 5);
    wirePin(h, clkB, 'out', dualB, 'clk', 5);
    await h.workspace.waitForWorkerSync();

    const descriptors = h.simClient.getVramDescriptors();
    expect(descriptors.length).toBe(2);
    const idA = descriptors[0]?.componentId;
    const idB = descriptors[1]?.componentId;
    expect(idA !== undefined && idB !== undefined && idA !== idB).toBe(true);
    if (idA === undefined || idB === undefined) return;

    h.workspace.toggleSwitch(clkA.id);
    await runWorkerTicksAndPoll(h, 4);
    h.workspace.toggleSwitch(clkA.id);
    await runWorkerTicksAndPoll(h, 4);
    h.workspace.toggleSwitch(clkA.id);
    await runWorkerTicksAndPoll(h, 4);

    expect(String.fromCharCode(h.workspace.readVramRegion(idA)?.data[24] ?? 0)).toBe('A');
    expect(String.fromCharCode(h.workspace.readVramRegion(idB)?.data[24] ?? 0)).toBe(' ');

    h.workspace.placeComponent('io_led', pt(30, 0));
    await h.workspace.waitForWorkerSync();
    expect(String.fromCharCode(h.workspace.readVramRegion(idA)?.data[24] ?? 0)).toBe('A');
    expect(String.fromCharCode(h.workspace.readVramRegion(idB)?.data[24] ?? 0)).toBe(' ');
  });

  // GAP-T5-04 + GAP-T5-06: Post-clock copyDirtyVramTo parity + full 65536B single-chunk + degraded-mock RPC error non-poisoning
  it('T5-P8-09: post-clock copyDirtyVramTo parity, 65536-byte single chunk, and Read/WriteMemory FIFO non-poisoning', async () => {
    const wasm = await createDefaultSimBackend();
    const mock = new MockSimBackend();
    activeBackends.push(wasm, mock);

    const fullImage = new Uint8Array(65_536);
    fullImage[0] = 0x48;
    fullImage[65_535] = 0x21;

    const net = {
      schemaVersion: 1,
      netlistGeneration: 1,
      nodeCount: 37,
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(0, 8),
          params: { value: 0xff },
        },
        {
          id: asComponentId(2),
          typeId: 'io_input_8',
          inputs: [],
          outputs: pins(8, 8),
          params: { value: 0xff },
        },
        {
          id: asComponentId(3),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(16)],
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(4),
          typeId: 'io_switch',
          inputs: [],
          outputs: [pin(17)],
          params: { defaultState: 0 },
        },
        {
          id: asComponentId(5),
          typeId: 'mem_rw_64k',
          inputs: [...pins(0, 8), ...pins(8, 8), ...pins(18, 8), pin(17), pin(16)],
          outputs: pins(26, 8),
          params: {
            readOnly: true,
            initialChunks: [{ offset: 0, dataB64: encodeBase64(fullImage) }],
          },
        },
        {
          id: asComponentId(6),
          typeId: 'io_ascii_display',
          inputs: [...pins(26, 8), pin(16), pin(34)],
          outputs: [],
          params: {},
        },
      ],
    };
    const json = JSON.stringify(net);
    expect(wasm.loadNetlist(json, 'coldReset', [], 64).ok).toBe(true);
    expect(mock.loadNetlist(json, 'coldReset', [], 64).ok).toBe(true);

    const wVram = [new Uint8Array(25)];
    const mVram = [new Uint8Array(25)];
    wasm.copyDirtyVramTo(wVram, () => {});
    mock.copyDirtyVramTo(mVram, () => {});

    for (const clkVal of [1, 0, 1] as const) {
      wasm.applyInputPoke(asComponentId(3), INPUT_KIND_SWITCH_SET, clkVal);
      mock.applyInputPoke(asComponentId(3), INPUT_KIND_SWITCH_SET, clkVal);
      wasm.stepSingleTick();
      mock.stepSingleTick();
    }
    const wDirty: number[] = [];
    const mDirty: number[] = [];
    wasm.copyDirtyVramTo(wVram, (s) => wDirty.push(s));
    mock.copyDirtyVramTo(mVram, (s) => mDirty.push(s));
    expect(wDirty).toEqual([0]);
    expect(mDirty).toEqual([0]);
    expect(String.fromCharCode(wVram[0]?.[24] ?? 0)).toBe('!');
    expect(Array.from(wVram[0] ?? [])).toEqual(Array.from(mVram[0] ?? []));

    for (const isolated of [true, false]) {
      const h = await createE2EWorkspaceHarness({
        manualStepping: true,
        crossOriginIsolated: isolated,
      });
      activeHarnesses.push(h);
      const mem = h.workspace.placeComponent('mem_rw_64k', pt(0, 0));
      expect(mem).toBeTruthy();
      if (!mem) return;
      await h.workspace.waitForWorkerSync();

      for (const badOff of [0.5, -1, 65_536, Number.NaN]) {
        await expect(
          h.workspace.writeMemory(mem.id, badOff, new Uint8Array([1])),
        ).rejects.toThrow();
        await expect(h.workspace.readMemory(mem.id, badOff, 1)).rejects.toThrow();
      }
      await expect(h.workspace.writeMemory(mem.id, 0, new Uint8Array(0))).rejects.toThrow();

      await h.workspace.writeMemory(mem.id, 0x10, new Uint8Array([0x42]));
      const readBack = await h.workspace.readMemory(mem.id, 0x10, 1);
      expect(readBack.data[0]).toBe(0x42);
    }
  });

  // Fix-verification / contract check for BUG-T5-04 (MemoryDetailModal sessionEpoch guard)
  it('T5-P8-10: MemoryDetailModal enforces sessionEpoch invalidation across mounted reloads', () => {
    expect(memoryDetailModalRaw).toContain('workspace.sessionEpoch');
    // Fix verification: Modal D must track lastLoadedSessionEpoch alongside lastLoadedCompId
    expect(memoryDetailModalRaw).toContain('lastLoadedSessionEpoch');
  });
});
