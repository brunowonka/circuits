import { type ComponentId, MAX_SAFE_COMPONENT_ID, asComponentId } from '../core';
import initSimWasm, { type InitOutput, WasmSimEngine, initSync } from '../wasm-pkg/sim_wasm.js';
import {
  VRAM_PIXEL_FORMAT_R8_UNORM,
  VRAM_PIXEL_FORMAT_RGBA8_UNORM,
  type VramPixelFormat,
} from './arena';
import { MockSimEngine, parseAndValidateNetlist } from './mockSimEngine';
import type {
  InputKind,
  LoadNetlistMode,
  NetlistDiagnosticDto,
  NetlistDiagnosticKind,
  StepOutcome,
  WorkerErrorCode,
} from './protocol';

export interface VramRegionMetadata {
  readonly componentId: ComponentId;
  readonly width: number;
  readonly height: number;
  readonly pixelFormat: VramPixelFormat;
  readonly strideBytes: number;
  readonly byteLength: number;
}

export type BackendCommandResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: WorkerErrorCode;
      readonly message: string;
      readonly diagnostic?: NetlistDiagnosticDto;
    };

export interface SimBackend {
  readonly backendKind: 'wasm-rust' | 'mock-ts';
  loadNetlist(
    netlistJson: string,
    mode: LoadNetlistMode,
    resolvedHeldButtons: readonly ComponentId[],
    maxNodes: number,
  ): BackendCommandResult;
  reset(resolvedHeldButtons: readonly ComponentId[]): BackendCommandResult;
  applyInputPoke(componentId: ComponentId, kind: InputKind, value: number): boolean;
  stepSingleTick(): bigint;
  advanceTicks(ticks: bigint): bigint;
  stepClockEdge(maxActiveTicksBudget: bigint): {
    readonly stepOutcome: Exclude<StepOutcome, 'tick_advanced'>;
    readonly ticksAdvanced: bigint;
  };
  getCurrentTick(): bigint;
  getNodeCount(): number;
  getNetlistGeneration(): number;
  copyNodeStatesTo(dst: Uint8Array): void;
  getVramDescriptors(): readonly VramRegionMetadata[];
  copyDirtyVramTo(
    sabVramSlices: readonly Uint8Array[],
    onSlotCopied?: (slot: number) => void,
  ): number;
  copyAllVramTo(
    sabVramSlices: readonly Uint8Array[],
    onSlotCopied?: (slot: number) => void,
  ): number;
  copyMemorySlice(componentId: ComponentId, offset: number, out: Uint8Array): BackendCommandResult;
  writeMemorySlice(
    componentId: ComponentId,
    offset: number,
    data: Uint8Array,
  ): BackendCommandResult;
  dispose?(): void;
}

const VALID_DIAGNOSTIC_KINDS: ReadonlySet<NetlistDiagnosticKind> = new Set([
  'UnsupportedSchemaVersion',
  'InvalidComponentId',
  'DuplicateComponentId',
  'UnknownComponentType',
  'InvalidPinArity',
  'UnsupportedBitWidth',
  'NodeOutOfBounds',
  'MultiDriverNode',
  'InvalidParam',
]);

function isValidDiagnosticKind(value: unknown): value is NetlistDiagnosticKind {
  return typeof value === 'string' && VALID_DIAGNOSTIC_KINDS.has(value as NetlistDiagnosticKind);
}

function mapWasmErrorCode(code: unknown): WorkerErrorCode {
  switch (code) {
    case 'NETLIST_JSON_SYNTAX_ERROR':
    case 'NETLIST_VALIDATION_ERROR':
    case 'ARENA_CAPACITY_EXCEEDED':
    case 'INVALID_COMMAND_ARGS':
      return code;
    default:
      return 'ENGINE_INTERNAL_FAULT';
  }
}

export function parseWasmCommandError(
  jsonStr: string,
): Exclude<BackendCommandResult, { readonly ok: true }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonStr);
  } catch {
    return {
      ok: false,
      code: 'ENGINE_INTERNAL_FAULT',
      message: jsonStr.length > 0 ? jsonStr : 'Wasm engine returned malformed error payload.',
    };
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      code: 'ENGINE_INTERNAL_FAULT',
      message: 'Wasm engine returned non-object error payload.',
    };
  }

  const dto = parsed as {
    readonly code?: unknown;
    readonly message?: unknown;
    readonly diagnostic?: unknown;
  };

  const code = mapWasmErrorCode(dto.code);
  const message =
    typeof dto.message === 'string' && dto.message.length > 0
      ? dto.message
      : 'Wasm simulation command failed.';

  let diagnostic: NetlistDiagnosticDto | undefined;
  if (
    typeof dto.diagnostic === 'object' &&
    dto.diagnostic !== null &&
    !Array.isArray(dto.diagnostic)
  ) {
    const rawDiag = dto.diagnostic as {
      readonly kind?: unknown;
      readonly message?: unknown;
      readonly componentId?: unknown;
      readonly secondaryComponentId?: unknown;
      readonly nodeId?: unknown;
    };
    if (isValidDiagnosticKind(rawDiag.kind) && typeof rawDiag.message === 'string') {
      const compId =
        typeof rawDiag.componentId === 'number' &&
        Number.isSafeInteger(rawDiag.componentId) &&
        rawDiag.componentId >= 1
          ? asComponentId(rawDiag.componentId)
          : undefined;
      const secondaryCompId =
        typeof rawDiag.secondaryComponentId === 'number' &&
        Number.isSafeInteger(rawDiag.secondaryComponentId) &&
        rawDiag.secondaryComponentId >= 1
          ? asComponentId(rawDiag.secondaryComponentId)
          : undefined;
      const nodeId =
        typeof rawDiag.nodeId === 'number' &&
        Number.isInteger(rawDiag.nodeId) &&
        rawDiag.nodeId >= 0
          ? rawDiag.nodeId
          : undefined;

      diagnostic = {
        kind: rawDiag.kind,
        message: rawDiag.message,
        ...(compId !== undefined ? { componentId: compId } : {}),
        ...(secondaryCompId !== undefined ? { secondaryComponentId: secondaryCompId } : {}),
        ...(nodeId !== undefined ? { nodeId } : {}),
      };
    }
  }

  return {
    ok: false,
    code,
    message,
    ...(diagnostic !== undefined ? { diagnostic } : {}),
  };
}

export class WasmSimBackend implements SimBackend {
  readonly backendKind = 'wasm-rust' as const;
  private readonly memory: WebAssembly.Memory;
  private readonly engine: WasmSimEngine;
  private disposed = false;

  constructor(memory: WebAssembly.Memory, engine: WasmSimEngine) {
    this.memory = memory;
    this.engine = engine;
  }

  loadNetlist(
    netlistJson: string,
    mode: LoadNetlistMode,
    resolvedHeldButtons: readonly ComponentId[],
    maxNodes: number,
  ): BackendCommandResult {
    const errJson = this.engine.load_netlist(
      netlistJson,
      mode === 'preserveState',
      JSON.stringify(resolvedHeldButtons),
      maxNodes,
    );
    if (errJson === '') {
      return { ok: true };
    }
    return parseWasmCommandError(errJson);
  }

  reset(resolvedHeldButtons: readonly ComponentId[]): BackendCommandResult {
    const errJson = this.engine.reset(JSON.stringify(resolvedHeldButtons));
    if (errJson === '') {
      return { ok: true };
    }
    return parseWasmCommandError(errJson);
  }

  applyInputPoke(componentId: ComponentId, kind: InputKind, value: number): boolean {
    if (
      !Number.isSafeInteger(componentId) ||
      componentId < 1 ||
      componentId > MAX_SAFE_COMPONENT_ID
    ) {
      return false;
    }
    if (!Number.isInteger(value) || value < 0 || value > 255) {
      return false;
    }
    return this.engine.apply_input_poke(BigInt(componentId), kind, value === 0 ? 0 : value);
  }

  stepSingleTick(): bigint {
    return this.engine.step_single_tick();
  }

  advanceTicks(ticks: bigint): bigint {
    return this.engine.advance_ticks(ticks);
  }

  stepClockEdge(maxActiveTicksBudget: bigint): {
    readonly stepOutcome: Exclude<StepOutcome, 'tick_advanced'>;
    readonly ticksAdvanced: bigint;
  } {
    const beforeTick = this.engine.current_tick();
    const code = this.engine.step_clock_edge(maxActiveTicksBudget);
    const afterTick = this.engine.current_tick();
    const ticksAdvanced = afterTick >= beforeTick ? afterTick - beforeTick : 0n;

    switch (code) {
      case 1:
        return { stepOutcome: 'clock_edge_reached', ticksAdvanced };
      case 2:
        return { stepOutcome: 'no_clocks', ticksAdvanced };
      case 3:
        return { stepOutcome: 'budget_exhausted', ticksAdvanced };
      default:
        throw new Error(`Unexpected Wasm step_clock_edge outcome code: ${String(code)}`);
    }
  }

  getCurrentTick(): bigint {
    return this.engine.current_tick();
  }

  getNodeCount(): number {
    return this.engine.node_count();
  }

  getNetlistGeneration(): number {
    return this.engine.netlist_generation();
  }

  copyNodeStatesTo(dst: Uint8Array): void {
    const count = Math.min(this.engine.node_count(), dst.length);
    if (count > 0) {
      const ptr = this.engine.sync_node_states_ptr();
      // Construct view strictly AFTER sync_node_states_ptr() so memory.grow() cannot detach it.
      const transient = new Uint8Array(this.memory.buffer, ptr, count);
      dst.subarray(0, count).set(transient);
    }
    if (count < dst.length) {
      dst.fill(0, count);
    }
  }

  getVramDescriptors(): readonly VramRegionMetadata[] {
    const count = this.engine.vram_region_count();
    const descriptors: VramRegionMetadata[] = [];
    for (let slot = 0; slot < count; slot++) {
      const rawId = this.engine.vram_component_id(slot);
      if (!Number.isSafeInteger(rawId) || rawId < 1 || rawId > MAX_SAFE_COMPONENT_ID) {
        continue;
      }
      const rawFormat = this.engine.vram_pixel_format(slot);
      const pixelFormat: VramPixelFormat =
        rawFormat === VRAM_PIXEL_FORMAT_RGBA8_UNORM
          ? VRAM_PIXEL_FORMAT_RGBA8_UNORM
          : VRAM_PIXEL_FORMAT_R8_UNORM;
      descriptors.push({
        componentId: asComponentId(rawId),
        width: this.engine.vram_width(slot),
        height: this.engine.vram_height(slot),
        pixelFormat,
        strideBytes: this.engine.vram_stride_bytes(slot),
        byteLength: this.engine.vram_slice_len(slot),
      });
    }
    return descriptors;
  }

  copyDirtyVramTo(
    sabVramSlices: readonly Uint8Array[],
    onSlotCopied?: (slot: number) => void,
  ): number {
    const vramCount = this.engine.vram_region_count();
    const limit = Math.min(vramCount, sabVramSlices.length);
    for (let slot = 0; slot < limit; slot++) {
      const dstSlice = sabVramSlices[slot];
      if (dstSlice !== undefined && this.engine.take_vram_dirty_flag(slot)) {
        const len = Math.min(this.engine.vram_slice_len(slot), dstSlice.length);
        if (len > 0) {
          const vramPtr = this.engine.sync_vram_slice_ptr(slot);
          // Construct view strictly AFTER sync_vram_slice_ptr() so memory.grow() cannot detach it.
          const transientVram = new Uint8Array(this.memory.buffer, vramPtr, len);
          dstSlice.subarray(0, len).set(transientVram);
          onSlotCopied?.(slot);
        }
      }
    }
    return vramCount;
  }

  copyAllVramTo(
    sabVramSlices: readonly Uint8Array[],
    onSlotCopied?: (slot: number) => void,
  ): number {
    const vramCount = this.engine.vram_region_count();
    const limit = Math.min(vramCount, sabVramSlices.length);
    for (let slot = 0; slot < limit; slot++) {
      const dstSlice = sabVramSlices[slot];
      if (dstSlice !== undefined) {
        const len = Math.min(this.engine.vram_slice_len(slot), dstSlice.length);
        if (len > 0) {
          const vramPtr = this.engine.sync_vram_slice_ptr(slot);
          // Construct view strictly AFTER sync_vram_slice_ptr() so memory.grow() cannot detach it.
          const transientVram = new Uint8Array(this.memory.buffer, vramPtr, len);
          dstSlice.subarray(0, len).set(transientVram);
          onSlotCopied?.(slot);
        }
      }
    }
    return vramCount;
  }

  copyMemorySlice(componentId: ComponentId, offset: number, out: Uint8Array): BackendCommandResult {
    if (
      !Number.isSafeInteger(componentId) ||
      componentId < 1 ||
      componentId > MAX_SAFE_COMPONENT_ID
    ) {
      return {
        ok: false,
        code: 'INVALID_COMMAND_ARGS',
        message: `Invalid memory ComponentId: ${String(componentId)}.`,
      };
    }
    if (!Number.isInteger(offset) || offset < 0 || offset > 65_535) {
      return {
        ok: false,
        code: 'INVALID_COMMAND_ARGS',
        message: `Memory offset ${String(offset)} out of bounds 0..=65535.`,
      };
    }
    if (!(out instanceof Uint8Array) || out.byteLength === 0 || offset + out.byteLength > 65_536) {
      return {
        ok: false,
        code: 'INVALID_COMMAND_ARGS',
        message: 'Memory read length out of bounds 1..=65536.',
      };
    }
    const errJson = this.engine.copy_memory_slice(BigInt(componentId), offset, out);
    return errJson === '' ? { ok: true } : parseWasmCommandError(errJson);
  }

  writeMemorySlice(
    componentId: ComponentId,
    offset: number,
    data: Uint8Array,
  ): BackendCommandResult {
    if (
      !Number.isSafeInteger(componentId) ||
      componentId < 1 ||
      componentId > MAX_SAFE_COMPONENT_ID
    ) {
      return {
        ok: false,
        code: 'INVALID_COMMAND_ARGS',
        message: `Invalid memory ComponentId: ${String(componentId)}.`,
      };
    }
    if (!Number.isInteger(offset) || offset < 0 || offset > 65_535) {
      return {
        ok: false,
        code: 'INVALID_COMMAND_ARGS',
        message: `Memory offset ${String(offset)} out of bounds 0..=65535.`,
      };
    }
    if (
      !(data instanceof Uint8Array) ||
      data.byteLength === 0 ||
      offset + data.byteLength > 65_536
    ) {
      return {
        ok: false,
        code: 'INVALID_COMMAND_ARGS',
        message: 'Memory write payload out of bounds 1..=65536.',
      };
    }
    const errJson = this.engine.write_memory_slice(BigInt(componentId), offset, data);
    return errJson === '' ? { ok: true } : parseWasmCommandError(errJson);
  }

  dispose(): void {
    if (!this.disposed) {
      this.disposed = true;
      this.engine.free();
    }
  }
}

export class MockSimBackend implements SimBackend {
  readonly backendKind = 'mock-ts' as const;
  private readonly engine: MockSimEngine;

  constructor(engine: MockSimEngine = new MockSimEngine()) {
    this.engine = engine;
  }

  loadNetlist(
    netlistJson: string,
    mode: LoadNetlistMode,
    resolvedHeldButtons: readonly ComponentId[],
    maxNodes: number,
  ): BackendCommandResult {
    const preCheck = parseAndValidateNetlist(netlistJson);
    if (!preCheck.ok) {
      return preCheck;
    }
    if (preCheck.netlist.nodeCount > maxNodes) {
      return {
        ok: false,
        code: 'ARENA_CAPACITY_EXCEEDED',
        message: `Netlist nodeCount (${preCheck.netlist.nodeCount}) exceeds arena maxNodes (${maxNodes}).`,
      };
    }
    // Pass fenceArenaGen = -1 (while applyInputPoke uses 0, 0) so MockSimEngine trusts
    // the already-reconciled resolvedHeldButtons passed by sim.worker.ts.
    const res = this.engine.loadNetlist(netlistJson, mode, resolvedHeldButtons, 0, -1);
    if (!res.ok) {
      return res;
    }
    return { ok: true };
  }

  reset(resolvedHeldButtons: readonly ComponentId[]): BackendCommandResult {
    this.engine.reset(resolvedHeldButtons, 0, -1);
    return { ok: true };
  }

  applyInputPoke(componentId: ComponentId, kind: InputKind, value: number): boolean {
    return this.engine.applyInputPoke(componentId, kind, value, 0, 0);
  }

  stepSingleTick(): bigint {
    return this.engine.stepSingleTick();
  }

  advanceTicks(ticks: bigint): bigint {
    return this.engine.advanceTicks(ticks);
  }

  stepClockEdge(maxActiveTicksBudget: bigint): {
    readonly stepOutcome: Exclude<StepOutcome, 'tick_advanced'>;
    readonly ticksAdvanced: bigint;
  } {
    const budgetNum =
      maxActiveTicksBudget > BigInt(Number.MAX_SAFE_INTEGER)
        ? Number.MAX_SAFE_INTEGER
        : Number(maxActiveTicksBudget);
    const res = this.engine.stepClockEdge(budgetNum);
    const stepOutcome: Exclude<StepOutcome, 'tick_advanced'> =
      res.stepOutcome === 'no_clocks' || res.stepOutcome === 'budget_exhausted'
        ? res.stepOutcome
        : 'clock_edge_reached';
    return {
      stepOutcome,
      ticksAdvanced: res.ticksAdvanced,
    };
  }

  getCurrentTick(): bigint {
    return this.engine.getCurrentTick();
  }

  getNodeCount(): number {
    return this.engine.getNodeCount();
  }

  getNetlistGeneration(): number {
    return this.engine.getNetlistGeneration();
  }

  copyNodeStatesTo(dst: Uint8Array): void {
    this.engine.copyNodeStatesTo(dst);
  }

  getVramDescriptors(): readonly VramRegionMetadata[] {
    return this.engine.getVramDescriptors();
  }

  copyDirtyVramTo(
    sabVramSlices: readonly Uint8Array[],
    onSlotCopied?: (slot: number) => void,
  ): number {
    const vramCount = this.engine.getVramRegionCount();
    const limit = Math.min(vramCount, sabVramSlices.length);
    for (let slot = 0; slot < limit; slot++) {
      const dstSlice = sabVramSlices[slot];
      if (dstSlice !== undefined && this.engine.takeVramDirtyFlag(slot)) {
        const copied = this.engine.copyVramSliceTo(slot, dstSlice);
        if (copied > 0) {
          onSlotCopied?.(slot);
        }
      }
    }
    return vramCount;
  }

  copyAllVramTo(
    sabVramSlices: readonly Uint8Array[],
    onSlotCopied?: (slot: number) => void,
  ): number {
    const vramCount = this.engine.getVramRegionCount();
    const limit = Math.min(vramCount, sabVramSlices.length);
    for (let slot = 0; slot < limit; slot++) {
      const dstSlice = sabVramSlices[slot];
      if (dstSlice !== undefined) {
        const copied = this.engine.copyVramSliceTo(slot, dstSlice);
        if (copied > 0) {
          onSlotCopied?.(slot);
        }
      }
    }
    return vramCount;
  }

  copyMemorySlice(componentId: ComponentId, offset: number, out: Uint8Array): BackendCommandResult {
    return this.engine.copyMemorySlice(componentId, offset, out);
  }

  writeMemorySlice(
    componentId: ComponentId,
    offset: number,
    data: Uint8Array,
  ): BackendCommandResult {
    return this.engine.writeMemorySlice(componentId, offset, data);
  }
}

interface NodeFsLike {
  readFileSync(path: URL): Uint8Array;
}

interface NodeProcessLike {
  readonly versions?: { readonly node?: string };
  getBuiltinModule?(id: string): NodeFsLike | undefined;
}

let cachedWasmModule: WebAssembly.Module | null = null;

export function createDefaultSimBackend(): SimBackend | Promise<SimBackend> {
  const nodeProcess = (globalThis as { readonly process?: NodeProcessLike }).process;
  if (
    nodeProcess?.versions?.node !== undefined &&
    typeof nodeProcess.getBuiltinModule === 'function'
  ) {
    const fsMod = nodeProcess.getBuiltinModule('node:fs');
    if (fsMod !== undefined) {
      if (cachedWasmModule === null) {
        const wasmUrl = new URL('../wasm-pkg/sim_wasm_bg.wasm', import.meta.url);
        const wasmBytes = fsMod.readFileSync(wasmUrl);
        cachedWasmModule = new WebAssembly.Module(new Uint8Array(wasmBytes));
      }
      const wasmInit: InitOutput = initSync({ module: cachedWasmModule });
      return new WasmSimBackend(wasmInit.memory, new WasmSimEngine());
    }
  }

  return initSimWasm().then((wasmInit) => new WasmSimBackend(wasmInit.memory, new WasmSimEngine()));
}
