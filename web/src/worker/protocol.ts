import type { ComponentId } from '../core';

export const IPC_PROTOCOL_VERSION = 1 as const;

export type SimulationBridgeErrorCode =
  | 'CROSS_ORIGIN_ISOLATION_MISSING'
  | 'WORKER_UNAVAILABLE'
  | 'WORKER_FAULTED'
  | 'ARENA_UNINITIALIZED'
  | 'COMMAND_FAILED';

export class SimulationBridgeError extends Error {
  readonly code: SimulationBridgeErrorCode;

  constructor(code: SimulationBridgeErrorCode, message: string) {
    super(message);
    this.name = 'SimulationBridgeError';
    this.code = code;
  }
}

/** Verifies COOP/COEP Cross-Origin Isolation before allocating a `SharedArrayBuffer` (`ARCH-006`). */
export function assertCrossOriginIsolated(): void {
  if (globalThis.crossOriginIsolated !== true || typeof SharedArrayBuffer !== 'function') {
    const reason =
      globalThis.isSecureContext === false
        ? 'Browser requires a Secure Context (https:// or http://localhost) before honoring COOP/COEP headers.'
        : 'SharedArrayBuffer requires Cross-Origin-Opener-Policy: same-origin and Cross-Origin-Embedder-Policy: require-corp headers.';
    throw new SimulationBridgeError('CROSS_ORIGIN_ISOLATION_MISSING', reason);
  }
}

export const SIM_STATUS_UNINITIALIZED = 0 as const;
export const SIM_STATUS_PAUSED = 1 as const;
export const SIM_STATUS_RUNNING = 2 as const;
export const SIM_STATUS_FAULTED = 3 as const;

export type SimStatus = 0 | 1 | 2 | 3;

export const INPUT_KIND_BUTTON_SET = 1 as const;
export const INPUT_KIND_SWITCH_SET = 2 as const;
export const INPUT_KIND_BYTE_SET = 3 as const;

export type InputKind = 1 | 2 | 3;

export interface TelemetrySnapshot {
  readonly tick: bigint;
  readonly achievedMilliHz: bigint;
  readonly targetMilliHz: bigint;
  readonly simStatus: SimStatus;
  readonly activeNodeCount: number;
  readonly appliedNetlistGen: number;
  readonly framePublishSeq: number;
  readonly lastFaultCode: number;
  readonly activeVramCount: number;
}

export interface ArenaAttachment {
  readonly sab: SharedArrayBuffer;
  readonly arenaGeneration: number;
}

export type LoadNetlistMode = 'coldReset' | 'preserveState';

export type StepOutcome = 'tick_advanced' | 'clock_edge_reached' | 'no_clocks' | 'budget_exhausted';

export type WorkerErrorCode =
  | 'UNSUPPORTED_PROTOCOL_VERSION'
  | 'INVALID_ARENA_HEADER'
  | 'ARENA_CAPACITY_EXCEEDED'
  | 'NETLIST_JSON_SYNTAX_ERROR'
  | 'NETLIST_VALIDATION_ERROR'
  | 'INVALID_COMMAND_ARGS'
  | 'ENGINE_INTERNAL_FAULT';

export type NetlistDiagnosticKind =
  | 'UnsupportedSchemaVersion'
  | 'InvalidComponentId'
  | 'DuplicateComponentId'
  | 'UnknownComponentType'
  | 'InvalidPinArity'
  | 'UnsupportedBitWidth'
  | 'NodeOutOfBounds'
  | 'MultiDriverNode'
  | 'InvalidParam';

export interface NetlistDiagnosticDto {
  readonly kind: NetlistDiagnosticKind;
  readonly message: string;
  readonly componentId?: ComponentId;
  readonly secondaryComponentId?: ComponentId;
  readonly nodeId?: number;
}

/** Main Thread -> Simulation Worker commands (`IPC_PROTOCOL.md` §4.1). */
export type MainToWorkerMessage =
  | {
      readonly type: 'InitArena';
      readonly requestId: number;
      readonly sab: SharedArrayBuffer;
      readonly arenaGeneration: number;
      readonly prevRingWriteIdxAtSend?: number;
    }
  | {
      readonly type: 'LoadNetlist';
      readonly requestId: number;
      readonly netlistJson: string;
      readonly mode: LoadNetlistMode;
      readonly ringWriteIdxAtSend: number;
      readonly nextArena?: ArenaAttachment;
      readonly heldButtons?: readonly ComponentId[];
    }
  | {
      readonly type: 'Run';
      readonly requestId: number;
    }
  | {
      readonly type: 'Pause';
      readonly requestId: number;
    }
  | {
      readonly type: 'StepTick';
      readonly requestId: number;
    }
  | {
      readonly type: 'StepClockEdge';
      readonly requestId: number;
      readonly maxActiveTicksBudget?: number;
    }
  | {
      readonly type: 'Reset';
      readonly requestId: number;
      readonly ringWriteIdxAtSend: number;
      readonly heldButtons?: readonly ComponentId[];
    }
  | {
      readonly type: 'SetTargetHz';
      readonly requestId: number;
      /** Strictly finite number `> 0` (e.g. `0.5`, `1`, `60`, `1_000_000`, `25_000_000`). */
      readonly targetHz: number;
    }
  | {
      readonly type: 'ReadMemory';
      readonly requestId: number;
      readonly componentId: ComponentId;
      readonly offset: number;
      readonly length: number;
    }
  | {
      readonly type: 'WriteMemory';
      readonly requestId: number;
      readonly componentId: ComponentId;
      readonly offset: number;
      readonly data: Uint8Array;
    };

/** Simulation Worker -> Main Thread messages (`IPC_PROTOCOL.md` §4.1). */
export type WorkerToMainMessage =
  | {
      readonly type: 'WorkerReady';
      readonly protocolVersion: 1;
      readonly backend: 'mock-ts' | 'wasm-rust';
    }
  | {
      readonly type: 'CommandAck';
      readonly requestId: number;
      readonly command: MainToWorkerMessage['type'];
      readonly tick: bigint;
      readonly arenaGeneration: number;
      readonly netlistGeneration: number;
      readonly ticksAdvanced?: bigint;
      readonly stepOutcome?: StepOutcome;
    }
  | {
      readonly type: 'MemoryData';
      readonly requestId: number;
      readonly componentId: ComponentId;
      readonly offset: number;
      readonly data: Uint8Array;
      readonly tick: bigint;
      readonly arenaGeneration: number;
      readonly netlistGeneration: number;
    }
  | {
      readonly type: 'CommandError';
      readonly requestId: number | null;
      readonly code: WorkerErrorCode;
      readonly message: string;
      readonly arenaGeneration: number;
      readonly diagnostic?: NetlistDiagnosticDto;
    };

export function workerErrorCodeToFaultCode(code: WorkerErrorCode): number {
  switch (code) {
    case 'UNSUPPORTED_PROTOCOL_VERSION':
      return 1;
    case 'INVALID_ARENA_HEADER':
      return 2;
    case 'ARENA_CAPACITY_EXCEEDED':
      return 3;
    case 'NETLIST_JSON_SYNTAX_ERROR':
      return 4;
    case 'NETLIST_VALIDATION_ERROR':
      return 5;
    case 'INVALID_COMMAND_ARGS':
      return 6;
    case 'ENGINE_INTERNAL_FAULT':
      return 7;
  }
}
