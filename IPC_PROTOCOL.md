# UI ↔ Simulation Worker IPC & Wire Protocol Specification (`IPC_PROTOCOL.md`)

**Document Status**: Normative Phase 1 Specification  
**Protocol & Layout Version**: `1`  
**Companion Specifications**:
- [PLAN.md](file:///home/agy/projects/circuits/PLAN.md) — Project roadmap & phased execution plan
- [STATUS.md](file:///home/agy/projects/circuits/STATUS.md) — Requirement implementation & verification tracker
- [REQUIREMENTS.md](file:///home/agy/projects/circuits/REQUIREMENTS.md) — Normative functional & product requirements (`REQ-*`)
- [ARCHITECTURE.md](file:///home/agy/projects/circuits/ARCHITECTURE.md) — System stack, repository boundaries & IPC architecture (`ARCH-*`, `IPC-*`)
- [COMPONENTS.md](file:///home/agy/projects/circuits/COMPONENTS.md) — Built-in component catalog, pinouts & tick behaviors (`COMP-*`)
- [CODE_STYLE.md](file:///home/agy/projects/circuits/CODE_STYLE.md) — Rust & TypeScript semantic typing, lints & testing standards (`STYLE-*`)

**Normative Conventions**: The keywords **MUST**, **MUST NOT**, **SHOULD**, and **MAY** are to be interpreted as normative requirements per RFC 2119. All multi-byte binary fields in the `SharedArrayBuffer` arena are **little-endian** (matching WebAssembly linear memory and modern desktop architectures).

---

## 1. Scope, Module Boundaries & Cross-Origin Isolation

### 1.1 Architectural Purpose (`IPC-001`, `IPC-002`, `ARCH-001`, `ARCH-002`)
This specification defines every byte, atomic memory transaction, JSON payload, and control message crossing between:
1. **Browser Main Thread** (`60fps` Svelte 5 UI chrome, headless schematic/netlist core, and PixiJS v8 WebGL2/WebGPU renderer).
2. **Dedicated Simulation Web Worker** (`web/src/worker/`), hosting either the Phase 1 deterministic TypeScript mock responder or the Phase 4 stable-Rust WebAssembly engine (`crates/sim-wasm` + `crates/sim-core` compiled for `wasm32-unknown-unknown`).

Continuous MHz simulation stepping and 60fps visual state reads operate **exclusively** over a JavaScript-allocated `SharedArrayBuffer` (SAB) arena (`IPC-002`). Structured `Worker.postMessage` traffic is reserved strictly for low-frequency lifecycle, netlist compilation uploads, transport state transitions, arena capacity growth handshakes, and on-demand memory inspection/edit RPCs (`ReadMemory`/`WriteMemory`). **Zero `postMessage` calls MAY occur per animation frame or per simulation tick batch.**

### 1.2 Strict Repository & Dependency Boundaries (`ARCH-003`, `ARCH-004`, `STYLE-TS-003`, `STYLE-RS-001`, `STYLE-RS-002`)

```mermaid
flowchart LR
    subgraph Main["Main Thread (web/src/)"]
        UI["ui/<br/>(Svelte 5 Transport & Inspector)"]
        REND["renderer/<br/>(PixiJS v8 Tinting & VRAM Upload)"]
        CORE["core/<br/>(Pure Headless TS: Branded IDs, FlattenedNetlist)"]
        CLIENT["worker/client<br/>(ArenaProducer, ArenaReader, RPC Client)"]
    end

    subgraph Shared["SharedArrayBuffer Arena"]
        SAB["Header + Telemetry + SPSC Ring + node_states + VRAM"]
    end

    subgraph WorkerThread["Dedicated Web Worker"]
        HOST["worker/sim.worker.ts<br/>(SAB Sync Loop & Control Dispatcher)"]
        WASM["crates/sim-wasm<br/>(wasm-bindgen + serde_json FFI)"]
        SIMCORE["crates/sim-core<br/>(0-dep, #![forbid(unsafe_code)] Engine)"]
    end

    UI --> CORE
    UI --> CLIENT
    REND --> CORE
    REND --> CLIENT
    CLIENT --> CORE
    HOST --> CORE
    CLIENT -- "postMessage (Control / Netlist JSON)" --> HOST
    HOST -- "postMessage (Ready / Ack / Error)" --> CLIENT
    CLIENT -- "Atomics SPSC Pokes" --> SAB
    SAB -- "Zero-Copy 60fps Reads" --> CLIENT
    HOST -- "~60Hz Growth-Safe Copy" --> SAB
    HOST <--> WASM
    WASM --> SIMCORE
```

| Layer / Directory | Owns | Forbidden Dependencies / Leakage |
| :--- | :--- | :--- |
| `web/src/core/` | Branded IDs (`NodeId`, `ComponentId`, `WireId`, `SubcircuitId`, `GridX`, `GridY`), `FlattenedNetlist` types, monotonic 53-bit `ComponentId` allocator & subcircuit instance-path interner, schematic graph, Manhattan router, netlist compiler. | **MUST NOT** import `svelte`, `pixi.js`, `../renderer`, `../ui`, `../worker`, `window`, or `document` (`ARCH-004`, `STYLE-TS-003`). |
| `web/src/worker/` | SAB layout constants, `allocateArena`, `ArenaProducer` (SPSC + overflow coalescer), `ArenaReader` (telemetry, `node_states`, VRAM views), Worker RPC client, `sim.worker.ts` host loop, Phase 1 mock engine. | Imports inward from `web/src/core/` only; **MUST NOT** import `svelte` or `pixi.js`. |
| `crates/sim-wasm` | `#[wasm_bindgen]` FFI wrapper, `serde` / `serde_json` raw DTO deserialization, safe `Vec<u8>` frame staging buffers, error serialization. | `Cargo.toml` `[dependencies]` **MUST** contain **only** `sim-core`, `wasm-bindgen`, `serde`, and `serde_json` (`STYLE-RS-002`). **No** `js-sys`, `web-sys`, `bytemuck`, or `tsify`. |
| `crates/sim-core` | Domain newtypes, `ValidatedNetlist`, unit-delay event engine, clock scheduler, hot-reload state migration. | **Zero** runtime `[dependencies]` (`STYLE-RS-001`), `#![forbid(unsafe_code)]` (`STYLE-RS-006`), `deny(clippy::unwrap_used, clippy::expect_used)` (`STYLE-RS-007`), zero visual/UI fields (`ARCH-003`). |

### 1.3 Cross-Origin Isolation Prerequisite (`ARCH-006`, `REQ-SYS-001`)
`SharedArrayBuffer` requires browser Cross-Origin Isolation (`globalThis.crossOriginIsolated === true`).
- Vite (`web/vite.config.ts` in both `server.headers` and `preview.headers`) and static production hosts **MUST** emit:
  ```http
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
  ```
- Before allocating an arena or spawning the Worker, the Main Thread bridge **MUST** verify `globalThis.crossOriginIsolated === true && typeof SharedArrayBuffer === 'function'`. If false, initialization **MUST** fail fast with a typed `SimulationBridgeError` (`code: 'CROSS_ORIGIN_ISOLATION_MISSING'`) so the Svelte UI can render an actionable configuration diagnostic rather than throwing an uncaught `ReferenceError`.

---

## 2. Semantic Domain Types & Monotonic 53-Bit ID Bridging

### 2.1 Lossless 53-Bit Safe Integer `ComponentId` Bridging (`STYLE-RS-003`, `STYLE-TS-002`, `REQ-NET-005`)
`CODE_STYLE.md` (`STYLE-RS-003`) mandates `ComponentId(u64)` in Rust for stable component identity across recursive subcircuit flattening and live hot-reloads, while JavaScript `number` (IEEE-754 `f64`) represents exact integers up to `Number.MAX_SAFE_INTEGER` ($2^{53} - 1 = 9{,}007{,}199{,}254{,}740{,}991$).

Instead of 64-bit hashes or string-wrapped JSON IDs, all `ComponentId` values are allocated **monotonically within the 53-bit unsigned safe-integer range `1 .. Number.MAX_SAFE_INTEGER`** (`0` is reserved strictly as the empty/unused sentinel in `SharedArrayBuffer` tables and rejected in netlists):
1. **In TypeScript (`web/src/core/`)**: `ComponentId` is a plain branded `number` (`1 <= id <= Number.MAX_SAFE_INTEGER`, `Number.isSafeInteger(id) === true`), giving zero `bigint` friction across `core/`, `ui/`, `renderer/`, and `storage/`.
2. **In Flattened Netlist JSON & Control Messages**: Serialized directly as standard JSON integer numbers (`1 .. 9007199254740991`) with zero precision loss in `JSON.stringify` / `JSON.parse` and direct `u64` deserialization in `serde_json`.
3. **In `SharedArrayBuffer` (SPSC Ring & VRAM Table)**: Stored tear-free in 8-byte aligned `BigUint64Array` atomic slots (`BigInt(componentId)` on `Atomics.store`, `Number(Atomics.load(...)) as ComponentId` on read), keeping `BigUint64Array` conversion strictly encapsulated inside `web/src/worker/`.
4. **In Rust (`crates/sim-wasm` → `crates/sim-core`)**: Deserialized directly as `u64`, wrapped in `sim_core::ComponentId(u64)`, and proven within `1..=MAX_SAFE_COMPONENT_ID` (`(1u64 << 53) - 1`) inside `ValidatedNetlist::try_from`.

### 2.2 Canonical TypeScript Branded Types (`web/src/core/ids.ts`)
All TypeScript files compile under `"strict": true`, `"noUncheckedIndexedAccess": true`, `"exactOptionalPropertyTypes": true`, and `"noImplicitOverride": true` (`STYLE-TS-001`).

```ts
declare const NodeIdBrand: unique symbol;
declare const ComponentIdBrand: unique symbol;
declare const WireIdBrand: unique symbol;
declare const SubcircuitIdBrand: unique symbol;
declare const GridXBrand: unique symbol;
declare const GridYBrand: unique symbol;

/** Maximum valid `ComponentId` (`2^53 - 1 === 9_007_199_254_740_991`). */
export const MAX_SAFE_COMPONENT_ID = Number.MAX_SAFE_INTEGER;

/** Contiguous validated 1-bit electrical node index in `0 .. nodeCount - 1` (u32). */
export type NodeId = number & { readonly [NodeIdBrand]: 'NodeId' };

/** Monotonic non-zero JS safe-integer component identity (`1 .. Number.MAX_SAFE_INTEGER`). */
export type ComponentId = number & { readonly [ComponentIdBrand]: 'ComponentId' };

/** Schematic-layer identifiers & coordinates (headless `core/` only; never sent to Worker). */
export type WireId = string & { readonly [WireIdBrand]: 'WireId' };
export type SubcircuitId = string & { readonly [SubcircuitIdBrand]: 'SubcircuitId' };
export type GridX = number & { readonly [GridXBrand]: 'GridX' };
export type GridY = number & { readonly [GridYBrand]: 'GridY' };

/** Binary 2-state logic value (`REQ-SIM-001`). */
export type LogicLevel = 0 | 1;
```

### 2.3 Monotonic Allocation, Subcircuit Path Interning & Undo/Redo Stability (`REQ-NET-005`, `REQ-SIM-011`, `REQ-EDIT-008`)
`web/src/core/` assigns deterministic, collision-free `ComponentId`s across root schematics, nested custom ICs, project reloads, and Undo/Redo history using a shared monotonic counter (`ComponentIdAllocator`) paired with an instance-path interning map:
1. **Shared Monotonic Counter (`1 .. Number.MAX_SAFE_INTEGER`)**:
   - `ComponentIdAllocator` maintains `nextId: number` initialized to `1` (`nextId` **never** decrements on deletion or Undo). On project load or `.json` bundle import (`REQ-STOR-001`, `REQ-STOR-003`), `advancePast(maxPersistedId)` sets `nextId = Math.max(nextId, maxPersistedId + 1)` (after validating `1 <= id <= MAX_SAFE_COMPONENT_ID`) so newly allocated IDs never collide with loaded schematic parts. If `nextId > MAX_SAFE_COMPONENT_ID`, allocation throws a descriptive `RangeError`.
2. **Undo / Redo Identity Preservation (`REQ-EDIT-008`, `REQ-SIM-011`)**:
   - Root primitive components receive a `ComponentId` when first created (`PlaceComponent` / `Paste` / `Duplicate`).
   - Command objects record that `ComponentId`: undoing `DeleteItems` or redoing `PlaceComponent` **MUST restore the component's original `ComponentId`** rather than allocating a fresh counter value, preserving hot-reload continuity across Undo/Redo.
3. **Recursive Subcircuit (`IC`) Instance-Path Interning (`REQ-NET-005`, `REQ-SIM-011`)**:
   - Root primitive components keep their schematic `ComponentId` directly in `FlattenedNetlist`.
   - For primitives inside recursively flattened custom subcircuit instances, the compiler maintains a project-session interning table `internedPaths: Map<string, ComponentId>` keyed by the canonical chain of schematic `ComponentId`s from the root IC instance down to the leaf primitive: `"<icInstanceId_1>\x1f...\x1f<icInstanceId_k>\x1f<leafComponentId>"`.
   - **Lookup, Allocation & Session Retention**: On `internedPaths.get(path)` hit, the existing `ComponentId` is reused in $O(1)$; entries are retained across edits and Undo/Redo for the full project session (cleared only on project close / opening a new project) so undoing a custom IC deletion also preserves its nested primitive IDs and simulation state. On miss, a new ID is allocated from the **same** `ComponentIdAllocator` (`nextId++`) and stored in `internedPaths`, guaranteeing zero collisions with root component IDs, zero hash functions, and zero collision probing.

### 2.4 Canonical Rust Domain Newtypes (`crates/sim-core`, `STYLE-RS-003`)

```rust
#![forbid(unsafe_code)]

use std::num::NonZeroU64;

/// Maximum valid `ComponentId` (`(1 << 53) - 1 == 9_007_199_254_740_991`, matching JS `Number.MAX_SAFE_INTEGER`).
pub const MAX_SAFE_COMPONENT_ID: u64 = (1_u64 << 53) - 1;

/// Dense 0..node_count-1 index into the 1-bit simulation node array.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct NodeId(pub u32);

/// Stable monotonic component identity (`1..=MAX_SAFE_COMPONENT_ID`, proven by `ValidatedNetlist`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ComponentId(pub u64);

/// Component-local input or output pin slot index.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PinIndex(pub u8);

/// Discrete simulation timestamp (`1 tick == 1 primitive gate propagation delay`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Tick(pub u64);

/// Validated non-zero clock half-period in simulation ticks (`period == 2 * half_period`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct HalfPeriodTicks(pub NonZeroU64);

/// Strict 2-state binary signal value (`REQ-SIM-001`).
#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum LogicLevel {
    Low = 0,
    High = 1,
}
```

---

## 3. Flattened JSON Netlist Wire Specification

### 3.1 Wire Schema & Bus-Extensible Pin Lowering (`REQ-NET-001`–`003`, `REQ-SIM-003`, `REQ-COMP-002`–`003`)
All custom subcircuits are recursively flattened on the Main Thread prior to serialization (`REQ-NET-005`). Every electrical net—**including single-pin unwired stubs**—is assigned a contiguous `NodeId` in `0 .. nodeCount - 1`.

**Why unwired pins receive dense `NodeId`s**:
1. **Undriven Inputs (`REQ-SIM-002`)**: An unwired input pin gets its own single-pin `NodeId` with zero driving outputs; the engine initializes all undriven nodes to `LogicLevel::Low` (`0`), eliminating `Option<NodeId>` branches in the MHz evaluation loop.
2. **Unwired Output Pin Coloring (`REQ-REND-002`)**: An unwired output pin (e.g., a freshly placed `gate_not` or `io_clock` with no wire attached yet) writes its live `0 | 1` state to `node_states[outNodeId]`, allowing PixiJS to color unconnected pin stubs uniformly at 60fps.

**Bus-Extensible Pin Lowering (`REQ-NET-003` + `REQ-SIM-003`)**:
Each input or output pin slot carries an explicit `bitWidth` alongside its ordered LSB-first array of 1-bit `NodeId`s (`nodes.length === bitWidth`). In v1, every pin has `bitWidth: 1` and `nodes: [nodeId]`. Future $N$-bit bus pins (e.g., 8-bit RAM data ports or multi-bit display ports) will set `bitWidth: N` and pass `N` 1-bit `NodeId`s (`nodes[0..N-1]`, bit `0` = LSB) without changing the wire envelope or breaking 1-bit engine primitives (`REQ-SIM-003`).

```ts
/** Canonical built-in component `typeId`s (`COMPONENTS.md` COMP-001..COMP-047, `REQ-COMP-002`). */
export type BuiltinComponentTypeId =
  | 'gate_not'
  | 'gate_and'
  | 'gate_nand'
  | 'gate_or'
  | 'gate_nor'
  | 'gate_xor'
  | 'gate_and_4'
  | 'gate_and_8'
  | 'gate_nor_4'
  | 'gate_nor_8'
  | 'gate_xnor'
  | 'mux_2to1_1'
  | 'mux_2to1_4'
  | 'mux_2to1_8'
  | 'mux_4to1_1'
  | 'mux_4to1_4'
  | 'mux_4to1_8'
  | 'mux_8to1_1'
  | 'dec_2to4'
  | 'dec_3to8'
  | 'ff_d'
  | 'ff_sr'
  | 'ff_jk'
  | 'ff_t'
  | 'seq_latch_8'
  | 'seq_counter_8'
  | 'seq_roll_latch_8'
  | 'seq_reg_8'
  | 'seq_reg_4'
  | 'seq_pc_8'
  | 'seq_regfile_4x8'
  | 'seq_ring_4'
  | 'arith_adder_8'
  | 'arith_alu_8'
  | 'mem_rw_64k'
  | 'io_button'
  | 'io_switch'
  | 'io_clock'
  | 'io_input_8'
  | 'io_ascii_input'
  | 'io_const_1'
  | 'io_led'
  | 'io_7seg'
  | 'io_color_led'
  | 'io_scope_8'
  | 'io_ascii_display'
  | 'io_dot_matrix_16';

/** Bus-extensible pin connection (`REQ-NET-003`). `nodes.length` MUST equal `bitWidth` (v1: `1`). */
export interface NetlistPinBinding {
  readonly bitWidth: number;
  readonly nodes: readonly NodeId[];
}

export type EmptyParams = Readonly<Record<string, never>>;

export interface IoSwitchParams {
  readonly defaultState: LogicLevel;
}

export interface IoClockParams {
  /** Positive integer `>= 1` and `<= Number.MAX_SAFE_INTEGER` (validated into `HalfPeriodTicks(NonZeroU64)`). */
  readonly halfPeriodTicks: number;
}

export interface IoInput8Params {
  /** Optional integer `0..255` (default `0` for `io_input_8`, default `65` for `io_ascii_input`; validated into `ByteValue(u8)`). */
  readonly value?: number;
}

export interface MemoryChunkDto {
  /** Starting byte offset in `0..65535`. */
  readonly offset: number;
  /** Standard RFC 4648 base64 payload decoding to `1..=65536` bytes (`offset + len <= 65536`). */
  readonly dataB64: string;
}

export interface MemRw64kParams {
  /** When `true`, behaves as ROM (writes on `rw == 1` clock edges are ignored). Default `false`. */
  readonly readOnly?: boolean;
  /** Sparse non-zero initial memory chunks applied on cold load / Reset (unmentioned bytes are `0x00`). */
  readonly initialChunks?: readonly MemoryChunkDto[];
}

interface NetlistComponentBase<TType extends BuiltinComponentTypeId, TParams> {
  readonly id: ComponentId;
  readonly typeId: TType;
  readonly inputs: readonly NetlistPinBinding[];
  readonly outputs: readonly NetlistPinBinding[];
  readonly params: TParams;
}

export type NetlistComponent =
  | NetlistComponentBase<'gate_not', EmptyParams>
  | NetlistComponentBase<'gate_and', EmptyParams>
  | NetlistComponentBase<'gate_nand', EmptyParams>
  | NetlistComponentBase<'gate_or', EmptyParams>
  | NetlistComponentBase<'gate_nor', EmptyParams>
  | NetlistComponentBase<'gate_xor', EmptyParams>
  | NetlistComponentBase<'gate_and_4', EmptyParams>
  | NetlistComponentBase<'gate_and_8', EmptyParams>
  | NetlistComponentBase<'gate_nor_4', EmptyParams>
  | NetlistComponentBase<'gate_nor_8', EmptyParams>
  | NetlistComponentBase<'gate_xnor', EmptyParams>
  | NetlistComponentBase<'mux_2to1_1', EmptyParams>
  | NetlistComponentBase<'mux_2to1_4', EmptyParams>
  | NetlistComponentBase<'mux_2to1_8', EmptyParams>
  | NetlistComponentBase<'mux_4to1_1', EmptyParams>
  | NetlistComponentBase<'mux_4to1_4', EmptyParams>
  | NetlistComponentBase<'mux_4to1_8', EmptyParams>
  | NetlistComponentBase<'mux_8to1_1', EmptyParams>
  | NetlistComponentBase<'dec_2to4', EmptyParams>
  | NetlistComponentBase<'dec_3to8', EmptyParams>
  | NetlistComponentBase<'ff_d', EmptyParams>
  | NetlistComponentBase<'ff_sr', EmptyParams>
  | NetlistComponentBase<'ff_jk', EmptyParams>
  | NetlistComponentBase<'ff_t', EmptyParams>
  | NetlistComponentBase<'seq_latch_8', EmptyParams>
  | NetlistComponentBase<'seq_counter_8', EmptyParams>
  | NetlistComponentBase<'seq_roll_latch_8', EmptyParams>
  | NetlistComponentBase<'seq_reg_8', EmptyParams>
  | NetlistComponentBase<'seq_reg_4', EmptyParams>
  | NetlistComponentBase<'seq_pc_8', EmptyParams>
  | NetlistComponentBase<'seq_regfile_4x8', EmptyParams>
  | NetlistComponentBase<'seq_ring_4', EmptyParams>
  | NetlistComponentBase<'arith_adder_8', EmptyParams>
  | NetlistComponentBase<'arith_alu_8', EmptyParams>
  | NetlistComponentBase<'mem_rw_64k', MemRw64kParams>
  | NetlistComponentBase<'io_button', EmptyParams>
  | NetlistComponentBase<'io_switch', IoSwitchParams>
  | NetlistComponentBase<'io_clock', IoClockParams>
  | NetlistComponentBase<'io_input_8', IoInput8Params>
  | NetlistComponentBase<'io_ascii_input', IoInput8Params>
  | NetlistComponentBase<'io_const_1', EmptyParams>
  | NetlistComponentBase<'io_led', EmptyParams>
  | NetlistComponentBase<'io_7seg', EmptyParams>
  | NetlistComponentBase<'io_color_led', EmptyParams>
  | NetlistComponentBase<'io_scope_8', EmptyParams>
  | NetlistComponentBase<'io_ascii_display', EmptyParams>
  | NetlistComponentBase<'io_dot_matrix_16', EmptyParams>;

export interface FlattenedNetlist {
  readonly schemaVersion: 1;
  /** Monotonic unsigned 32-bit compiler revision (`1..0xFFFF_FFFF`), echoed into SAB telemetry on apply. */
  readonly netlistGeneration: number;
  /** Total dense 1-bit simulation nodes (`0 .. nodeCount - 1`). `0` is valid for an empty canvas. */
  readonly nodeCount: number;
  readonly components: readonly NetlistComponent[];
}
```

### 3.2 Normative Component Wire Signatures & Visual Stripping (`COMP-001`–`047`, `ARCH-003`)

| Spec ID | `typeId` | `inputs` (Index: Name, Width) | `outputs` (Index: Name, Width) | Wire `params` | Stripped Main-Thread-Only Fields (`ARCH-003`) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **COMP-001** | `gate_not` | `[0]: in (1b)` | `[0]: out (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-002** | `gate_and` | `[0]: a (1b)`, `[1]: b (1b)` | `[0]: out (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-003** | `gate_nand` | `[0]: a (1b)`, `[1]: b (1b)` | `[0]: out (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-004** | `gate_or` | `[0]: a (1b)`, `[1]: b (1b)` | `[0]: out (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-005** | `gate_nor` | `[0]: a (1b)`, `[1]: b (1b)` | `[0]: out (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-006** | `gate_xor` | `[0]: a (1b)`, `[1]: b (1b)` | `[0]: out (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-007** | `io_button` | `[]` | `[0]: out (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-008** | `io_switch` | `[]` | `[0]: out (1b)` | `{ "defaultState": 0 \| 1 }` | `x`, `y`, `rotation`, `label` |
| **COMP-009** | `io_clock` | `[]` | `[0]: out (1b)` | `{ "halfPeriodTicks": u64 >= 1 }` | `x`, `y`, `rotation`, `label` |
| **COMP-010** | `io_led` | `[0]: in (1b)` | `[]` | `{}` | `x`, `y`, `rotation`, `label`, **`color`** |
| **COMP-011** | `ff_d` | `[0]: d (1b)`, `[1]: clk (1b)` | `[0]: q (1b)`, `[1]: q_bar (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-012** | `ff_sr` | `[0]: s (1b)`, `[1]: clk (1b)`, `[2]: r (1b)` | `[0]: q (1b)`, `[1]: q_bar (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-013** | `ff_jk` | `[0]: j (1b)`, `[1]: clk (1b)`, `[2]: k (1b)` | `[0]: q (1b)`, `[1]: q_bar (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-014** | `ff_t` | `[0]: t (1b)`, `[1]: clk (1b)` | `[0]: q (1b)`, `[1]: q_bar (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-015** | `seq_latch_8` | `[0..7]: d0..d7 (1b)`, `[8]: en (1b)` | `[0..7]: q0..q7 (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-016** | `seq_counter_8` | `[0]: clk (1b)`, `[1]: rst (1b)` | `[0..7]: q0..q7 (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-017** | `arith_adder_8` | `[0..7]: a0..a7 (1b)`, `[8..15]: b0..b7 (1b)`, `[16]: cin (1b)` | `[0..7]: sum0..sum7 (1b)`, `[8]: cout (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-018** | `io_input_8` | `[]` | `[0..7]: out0..out7 (1b)` | `{ "value"?: u8 (0..255, default 0) }` | `x`, `y`, `rotation`, `label`, **`radix`** |
| **COMP-019** | `io_7seg` | `[0..7]: a, b, c, d, e, f, g, dp (1b)` | `[]` | `{}` | `x`, `y`, `rotation`, `label`, **`color`**, **`activeLow`** |
| **COMP-020** | `io_color_led` | `[0..7]: b0, b1, g0, g1, g2, r0, r1, r2 (1b)` | `[]` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-021** | `io_scope_8` | `[0..7]: in0..in7 (1b)` | `[]` | `{}` | `x`, `y`, `rotation`, `label`, **`radix`**, **`signed`** |
| **COMP-022** | `seq_roll_latch_8` | `[0..7]: d0..d7 (1b)`, `[8]: load (1b)`, `[9]: dir (1b)`, `[10]: cin (1b)`, `[11]: thru_c (1b)`, `[12]: clk (1b)`, `[13]: rst (1b)` | `[0..7]: q0..q7 (1b)`, `[8]: cout (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-023** | `mux_2to1_1` | `[0]: a (1b)`, `[1]: b (1b)`, `[2]: sel (1b)` | `[0]: out (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-024** | `mux_2to1_4` | `[0..3]: a0..a3 (1b)`, `[4..7]: b0..b3 (1b)`, `[8]: sel (1b)` | `[0..3]: out0..out3 (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-025** | `mux_2to1_8` | `[0..7]: a0..a7 (1b)`, `[8..15]: b0..b7 (1b)`, `[16]: sel (1b)` | `[0..7]: out0..out7 (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-026** | `mux_4to1_1` | `[0..3]: a, b, c, d (1b)`, `[4]: sel0 (1b)`, `[5]: sel1 (1b)` | `[0]: out (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-027** | `mux_4to1_4` | `[0..3]: a0..a3 (1b)`, `[4..7]: b0..b3 (1b)`, `[8..11]: c0..c3 (1b)`, `[12..15]: d0..d3 (1b)`, `[16]: sel0 (1b)`, `[17]: sel1 (1b)` | `[0..3]: out0..out3 (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-028** | `gate_and_4` | `[0..3]: in0..in3 (1b)` | `[0]: out (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-029** | `gate_and_8` | `[0..7]: in0..in7 (1b)` | `[0]: out (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-030** | `gate_nor_4` | `[0..3]: in0..in3 (1b)` | `[0]: out (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-031** | `gate_nor_8` | `[0..7]: in0..in7 (1b)` | `[0]: out (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-032** | `gate_xnor` | `[0]: a (1b)`, `[1]: b (1b)` | `[0]: out (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-033** | `arith_alu_8` | `[0..7]: a0..a7 (1b)`, `[8..15]: b0..b7 (1b)`, `[16..18]: op0..op2 (1b)` | `[0..7]: out0..out7 (1b)`, `[8]: zero (1b)`, `[9]: carry (1b)`, `[10]: neg (1b)`, `[11]: ovf (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-034** | `io_ascii_display` | `[0..7]: d0..d7 (1b)`, `[8]: clk (1b)`, `[9]: rst (1b)` | `[]` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-035** | `mem_rw_64k` | `[0..15]: a0..a15 (1b)`, `[16..23]: din0..din7 (1b)`, `[24]: rw (1b)`, `[25]: clk (1b)` | `[0..7]: dout0..dout7 (1b)` | `{ "readOnly"?: boolean, "initialChunks"?: MemoryChunkDto[] }` | `x`, `y`, `rotation`, `label` |
| **COMP-036** | `io_dot_matrix_16` | `[0..7]: a0..a7 (1b)`, `[8]: val (1b)`, `[9]: clk (1b)`, `[10]: rst (1b)` | `[]` | `{}` | `x`, `y`, `rotation`, `label`, **`color`**, **`pinned`** |
| **COMP-037** | `seq_reg_8` | `[0..7]: d0..d7 (1b)`, `[8]: we (1b)`, `[9]: clk (1b)`, `[10]: rst (1b)` | `[0..7]: q0..q7 (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-038** | `seq_reg_4` | `[0..3]: d0..d3 (1b)`, `[4]: we (1b)`, `[5]: clk (1b)`, `[6]: rst (1b)` | `[0..3]: q0..q3 (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-039** | `seq_pc_8` | `[0..7]: d0..d7 (1b)`, `[8]: load (1b)`, `[9]: inc (1b)`, `[10]: clk (1b)`, `[11]: rst (1b)` | `[0..7]: q0..q7 (1b)`, `[8]: cout (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-040** | `seq_regfile_4x8` | `[0..7]: din0..din7 (1b)`, `[8..9]: wa0..wa1 (1b)`, `[10]: we (1b)`, `[11..12]: ra0..ra1 (1b)`, `[13..14]: rb0..rb1 (1b)`, `[15]: clk (1b)`, `[16]: rst (1b)` | `[0..7]: qa0..qa7 (1b)`, `[8..15]: qb0..qb7 (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-041** | `seq_ring_4` | `[0]: clk (1b)`, `[1]: halt (1b)`, `[2]: rst (1b)` | `[0..3]: t0..t3 (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-042** | `dec_2to4` | `[0]: sel0 (1b)`, `[1]: sel1 (1b)`, `[2]: en (1b)` | `[0..3]: y0..y3 (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-043** | `dec_3to8` | `[0..2]: sel0..sel2 (1b)`, `[3]: en (1b)` | `[0..7]: y0..y7 (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-044** | `mux_4to1_8` | `[0..7]: a0..a7 (1b)`, `[8..15]: b0..b7 (1b)`, `[16..23]: c0..c7 (1b)`, `[24..31]: d0..d7 (1b)`, `[32..33]: sel0..sel1 (1b)` | `[0..7]: out0..out7 (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-045** | `mux_8to1_1` | `[0..7]: in0..in7 (1b)`, `[8..10]: sel0..sel2 (1b)` | `[0]: out (1b)` | `{}` | `x`, `y`, `rotation`, `label` |
| **COMP-046** | `io_ascii_input` | `[]` | `[0..7]: out0..out7 (1b)` | `{ "value"?: u8 (0..255, default 65) }` | `x`, `y`, `rotation`, `label`, **`pinned`** |
| **COMP-047** | `io_const_1` | `[]` | `[0]: out (1b)` | `{}` | `x`, `y`, `rotation`, `label` |

- **Non-Simulation Schematic Annotations & Net Tunnels (`REQ-NET-007`, `REQ-NET-008`, `REQ-EDIT-009`, `REQ-EDIT-010`, `ARCH-003`)**: `port_input`, `port_output`, `anno_tunnel`, `anno_box`, `anno_label`, `anno_note`, and `anno_inline_note` are resolved and stripped entirely inside `compileSchematic()` before `FlattenedNetlist` emission and never enter `sim-core` or `sim-wasm`.
- **Observational & VRAM-Backed Sink Rules (`COMP-010`, `COMP-019`–`021`, `COMP-034`, `COMP-036`, `REQ-COMP-002`)**: `io_led` (`1`-in/`0`-out) and `io_7seg`, `io_color_led`, and `io_scope_8` (`8`-in/`0`-out) **MUST** be accepted by `ValidatedNetlist` as passive observational sinks scheduling zero simulation evaluation events. `io_ascii_display` (`10`-in/`0`-out) and `io_dot_matrix_16` (`11`-in/`0`-out) are stateful clocked display sinks that execute inside `sim-core` (scheduling zero downstream node fanout) and stream their framebuffers to the Main Thread via SAB VRAM slots (`IPC-004`, §5.6). All visual-only params (`color`, `activeLow`, `radix`, `signed`, `pinned`, `text`, `width`, `height`, `lineStyle`, `fontSize`) **MUST** be stripped before netlist serialization (`ARCH-003`).
- **Forward-Compatible Catalog Growth (`REQ-COMP-003`, `STYLE-RS-005`)**: Adding `COMP-048+` in future milestones adds a new `typeId` variant to `ComponentKind` (forcing exhaustive compile-time `match` updates in `sim-core` without `_ =>` wildcards) while keeping `schemaVersion: 1` wire structure (`inputs`, `outputs`, `params`) unchanged for all existing circuits.

#### Example Wire Payload (`FlattenedNetlist` JSON)
```json
{
  "schemaVersion": 1,
  "netlistGeneration": 7,
  "nodeCount": 4,
  "components": [
    {
      "id": 1,
      "typeId": "io_switch",
      "inputs": [],
      "outputs": [{ "bitWidth": 1, "nodes": [0] }],
      "params": { "defaultState": 1 }
    },
    {
      "id": 2,
      "typeId": "io_clock",
      "inputs": [],
      "outputs": [{ "bitWidth": 1, "nodes": [1] }],
      "params": { "halfPeriodTicks": 10 }
    },
    {
      "id": 3,
      "typeId": "gate_nand",
      "inputs": [
        { "bitWidth": 1, "nodes": [0] },
        { "bitWidth": 1, "nodes": [1] }
      ],
      "outputs": [{ "bitWidth": 1, "nodes": [2] }],
      "params": {}
    },
    {
      "id": 4,
      "typeId": "io_led",
      "inputs": [{ "bitWidth": 1, "nodes": [2] }],
      "outputs": [],
      "params": {}
    }
  ]
}
```

### 3.3 Construction-Time Invariant Proof (`ValidatedNetlist::try_from`, `STYLE-RS-004`)
`sim-wasm` deserializes JSON into untrusted raw structs (`RawNetlist`) and converts them into `sim_core::ValidatedNetlist` via `ValidatedNetlist::try_from(raw) -> Result<ValidatedNetlist, NetlistError>`. Every simulation invariant **MUST** be proven upfront:

| `NetlistError` Variant | Invariant Proven |
| :--- | :--- |
| `UnsupportedSchemaVersion { found: u32 }` | `schemaVersion == 1`. |
| `InvalidComponentId { raw_id: u64 }` | `1 <= raw_id && raw_id <= MAX_SAFE_COMPONENT_ID` (`1 ..= (1 << 53) - 1`; `0` and `> 2^53 - 1` rejected). |
| `DuplicateComponentId { component_id: ComponentId }` | Every `ComponentId` in `components` is strictly unique. |
| `UnknownComponentType { component_id: ComponentId, type_id: String }` | `typeId` maps to a known `ComponentKind` enum variant (`STYLE-RS-005`). |
| `InvalidPinArity { component_id: ComponentId, direction: PinDirection, expected: usize, found: usize }` | Exact input and output pin counts match `COMPONENTS.md` for `ComponentKind`. |
| `UnsupportedBitWidth { component_id: ComponentId, pin: PinIndex, found_bit_width: u32, found_nodes: usize }` | In v1, `bitWidth == 1` and `nodes.len() == 1` (`REQ-NET-003`). |
| `NodeOutOfBounds { component_id: ComponentId, node_id: u32, node_count: u32 }` | Every referenced `NodeId < node_count`. |
| `MultiDriverNode { node_id: NodeId, first_driver: ComponentId, second_driver: ComponentId }` | Defense-in-depth enforcement of `REQ-NET-002`: at most 1 output pin drives any `NodeId`. |
| `InvalidParam { component_id: ComponentId, param: &'static str, reason: String }` | `defaultState` in `{0, 1}`; `halfPeriodTicks >= 1` (`HalfPeriodTicks(NonZeroU64)`); `io_input_8.params.value` (default `0`) and `io_ascii_input.params.value` (default `65`) (when present) integer in `0..=255` (`ByteValue(u8)`); `mem_rw_64k.params.initialChunks` (when present) entries have `offset` in `0..=65535`, valid RFC 4648 base64 `dataB64` decoding to `1..=65536` bytes with `offset + len <= 65536`. |

### 3.4 Power-On Evaluation & Live Hot-Reload State Migration (`REQ-SIM-004`, `REQ-SIM-006`, `REQ-SIM-011`)

#### A. Cold Load (`mode: 'coldReset'`) & Simulation `Reset`
1. `current_tick` resets to `Tick(0)`; event queue clears; all `node_states[0..nodeCount]` initialize to `LogicLevel::Low` (`0`, `REQ-SIM-002`).
2. **Primary Sources at `Tick(0)`**:
   - `io_switch`: `current_output = defaultState`, `has_been_actuated = false`; writes `defaultState` onto `out` node immediately at `Tick(0)`.
   - `io_button`: `current_output = High` if listed in `Reset.heldButtons`, else `Low` (`COMP-007`); writes `current_output` onto `out` node immediately at `Tick(0)`.
   - `io_clock`: `current_output = Low` (`0`), `ticks_until_next_edge = half_period.get()`; next toggle scheduled for `Tick(half_period)`.
   - `io_input_8`: `current_value = default_value` (`params.value ?? 0`), `has_been_actuated = false`; writes LSB-first bits `0..7` of `default_value` onto `out0..out7` immediately at `Tick(0)`.
   - `io_ascii_input`: `current_value = default_value` (`params.value ?? 65`), `has_been_actuated = false`; writes LSB-first bits `0..7` of `default_value` onto `out0..out7` immediately at `Tick(0)`.
3. **Tick `0 → 1` Unit Settling (`COMP-001`–`006`, `COMP-011`–`017`, `COMP-022`–`047`, `REQ-SIM-004`)**:
   - All combinational units (`COMP-001`–`006`, `COMP-017`, `COMP-023`–`033`, `COMP-042`–`045`), `io_const_1` (`current_output = Low` at `Tick(0)` settling `0 → 1` on `Tick(1)`), flip-flops (`COMP-011`–`014`: `stored_q = Low`, `prev_clk = Low`, `out_q_current = Low`, `out_q_bar_current = Low`), `seq_latch_8` (`stored_value = 0x00`, `out_current = 0x00`), `seq_counter_8` (`count = 0x00`, `prev_clk = Low`, `out_current = 0x00`), `seq_roll_latch_8` (`stored_value = 0x00`, `stored_cout = Low`, `prev_clk = Low`, `out_current = 0x00`, `out_cout_current = Low`), `seq_reg_8`/`seq_reg_4` (`stored_value = 0x00`, `prev_clk = Low`, `out_current = 0x00`), `seq_pc_8` (`count = 0x00`, `prev_clk = Low`, `out_current = 0x00`, `cout_current = Low`), `seq_regfile_4x8` (`regs = [0; 4]`, `prev_clk = Low`, `qa_current = 0x00`, `qb_current = 0x00`), `seq_ring_4` (`step = 0`, `prev_clk = Low`, `out_current = 0b0000` settling `t0 = 1` on `Tick(1)`), and `mem_rw_64k` (`mem` initialized from `initialChunks` or `0x00`, `dout_current = 0x00`, `prev_clk = Low`) start with output nodes at `Low` (`0`) at `Tick(0)`.
   - Peripheral displays initialize `io_ascii_display` (`[0x20; 25]`, `prev_clk = Low`) and `io_dot_matrix_16` (`[0x00; 256]`, `prev_clk = Low`) and mark their VRAM slices dirty so initial blank frames publish to SAB.
   - Every combinational, constant, and sequential evaluation unit is inspected against `Tick(0)` node states (`needs_tick_work`):
     - Inverting gates (`gate_not`, `gate_nand`, `gate_nor`, `gate_nor_4`, `gate_nor_8`, `gate_xnor` with `0` inputs -> `1`), `io_const_1` (`0 → 1`), `seq_ring_4` (`0b0000 → 0b0001`, settling `t0 = 1`), `mem_rw_64k` (whenever `mem[addr] != dout_current`, e.g., non-zero `mem[0x0000]`), or combinational units (`gate_and`/`gate_and_4`/`gate_and_8`/`gate_or`/`gate_xor`/`mux_*`/`dec_*`/`arith_adder_8`/`arith_alu_8`) driven by active `Tick(0)` primary sources (`io_switch`/`io_input_8`/`io_ascii_input`, or `arith_alu_8` `NEG` with `A=0 -> Z=1`, `XNOR` with `0==0 -> 1`) schedule transitions for **`Tick(1)`**.
     - Flip-flops (`ff_d`, `ff_sr`, `ff_jk`, `ff_t`) always schedule for `Tick(1)` so `q_bar` settles `0 → 1` (`Q = 0, Q_bar = 1`) when no `clk` rising edge occurred at `Tick(0)` (and capture any `Tick(0)` `clk == 1` rising edge against `prev_clk == 0`).
     - `seq_latch_8` schedules for `Tick(1)` if `en == High && d_byte != 0x00`; `seq_counter_8`, `seq_roll_latch_8`, `seq_reg_8`, `seq_reg_4`, `seq_pc_8`, `seq_regfile_4x8`, `mem_rw_64k`, `io_ascii_display`, and `io_dot_matrix_16` schedule for `Tick(1)` if `clk == High` (with `rst == Low` where applicable) or whenever combinatorial outputs (`mem_rw_64k` `mem[addr] != dout_current`, `seq_regfile_4x8` `qa`/`qb`, `seq_pc_8` `cout`) differ from `out_current`.

#### B. Live Hot-Reload (`mode: 'preserveState'`) (`REQ-SIM-011`, `REQ-EDIT-002`, `REQ-UI-003`)
State migration is keyed **strictly by `(ComponentId, ComponentKindDiscriminant)`** (matching both `id` and `typeId`):
1. **Type Replacement Reset**: If a component at `ComponentId` `X` had `typeId: 'io_switch'` and is replaced with `typeId: 'io_clock'` at the same `X`, the mismatching discriminant discards the old state and initializes `X` fresh. Removed `(ComponentId)` entries are dropped cleanly.
2. **Stateful & SR-Latch-Safe Output Restoration (`REQ-SIM-006` + `REQ-SIM-011`)**:
   - Cross-coupled `NAND`/`NOR` SR latches store memory in the driven outputs of primitive `gate_nand` (`COMP-003`) and `gate_nor` (`COMP-005`) gates; sequential components (`COMP-011`–`016`, `COMP-022`, `COMP-037`–`041`), memories (`COMP-035`: preserving live `64 KiB` RAM array, `dout_current`, and `prev_clk`, while updating `readOnly` and `initialChunks` for subsequent `Reset`), VRAM displays (`COMP-034`, `COMP-036`: preserving buffer + `prev_clk` and marking VRAM dirty so any newly swapped arena receives the preserved display bytes), `io_const_1` (`COMP-047`: preserving `current_output`), and combinational blocks (`COMP-017`, `COMP-023`–`033`, `COMP-042`–`045`) carry their last driven outputs and internal state.
   - Therefore, on `preserveState`, **every** surviving `(ComponentId, ComponentKind)` restores its internal state and writes its last driven outputs onto its new output `NodeId`(s) at `current_tick` (all newly undriven nodes default to `Low`).
   - Next, the engine evaluates every evaluation unit against the restored node states at `current_tick`:
     - If `needs_tick_work(unit, node_states)` is `false` (all outputs already match, including `mem_rw_64k` `mem[addr] == dout_current` and `seq_regfile_4x8` `qa`/`qb`, and for edge-triggered `ff_*` / `seq_counter_8` / `seq_roll_latch_8` / `seq_reg_*` / `seq_pc_8` / `seq_regfile_4x8` / `seq_ring_4` / `mem_rw_64k` / `io_ascii_display` / `io_dot_matrix_16`, `curr_clk == prev_clk`), **zero events are scheduled** and latch/flip-flop/counter/register/memory/display states hold without glitching or oscillating.
     - If `needs_tick_work(unit, node_states)` is `true` (an output would change—such as `mem_rw_64k` `mem[addr] != dout_current`, `io_const_1` `current_output != High`, or `curr_clk != prev_clk`), the unit is scheduled into `current_queue` for **`current_tick + 1`**.
3. **`io_switch.defaultState` Live Inspector Edit Rule (`REQ-UI-003`, `COMP-008`)**:
   - On `preserveState` for a matching `(ComponentId, IoSwitch)`:
     - Stored `default_state` **always** updates to `params.defaultState` (taking effect on future `Reset`).
     - If `!switch.has_been_actuated && current_tick == Tick(0)` (initial schematic setup before advancing ticks or manually clicking the switch), `switch.current_output` **also** updates immediately to `params.defaultState` (updating its output node at `Tick(0)` and re-checking downstream fanout gates for `Tick(1)`).
     - If `current_tick > Tick(0)` or `switch.has_been_actuated == true`, live `switch.current_output` is preserved unchanged until `Reset` or manual toggle.
4. **`io_clock` Synchronization & `halfPeriodTicks` Live Inspector Edit Rule (`REQ-SIM-007`, `REQ-SIM-011`, `REQ-UI-003`, `COMP-009`)**:
   - Each `io_clock` stores `{ current_output: LogicLevel, half_period: HalfPeriodTicks, ticks_until_next_edge: u64 }` (`>= 1`).
   - **Matching `(ComponentId, IoClock)` (Surviving Clock)**:
     - `current_output` is preserved.
     - If `new_half_period == old_half_period`, `ticks_until_next_edge` is preserved unchanged.
     - If `new_half_period != old_half_period`, `ticks_until_next_edge = ticks_until_next_edge.min(new_half_period.0.get()).max(1)` so shortening a long period takes effect within at most `new_half_period` ticks without underflow or panics.
   - **New / Un-Migrated `io_clock` (`prev_ref` absent or non-`IoClock` — live creation, paste, duplicate, undo-restore, or type-swap)**:
     - Synchronizes to the global `Tick(0)` phase at `T = current_tick` with `H = new_half_period.0.get()` (`>= 1`):
       - `half_cycles = T / H`
       - `current_output = if (half_cycles % 2) == 0 { LogicLevel::Low } else { LogicLevel::High }`
       - `ticks_until_next_edge = H - (T % H)` (always in `1..=H`)
     - At `T = 0` (and on `coldReset`), this yields `(LogicLevel::Low, H)`.
     - Writes `current_output` into `next_node_states[output]` so the post-restore `needs_tick_work(&node_states)` scan schedules downstream gates/sequential units for `current_tick + 1` whenever `current_output == High`.
5. **`io_input_8.value` & `io_ascii_input.value` Live Inspector Edit Rule (`REQ-UI-003`, `COMP-018`, `COMP-046`)**:
   - Both `io_input_8` and `io_ascii_input` use `Input8` runtime `{ current_value: ByteValue, default_value: ByteValue, has_been_actuated: bool }` (`params.value` defaults to `0` for `io_input_8`, **`65`** for `io_ascii_input`).
   - On `preserveState` for a matching `(ComponentId, IoInput8 | IoAsciiInput)`:
     - If `new_default_value != old.default_value` (Inspector `Value` property edit): updates both `default_value = new_default_value` and `current_value = new_default_value` immediately onto `out0..out7` at `current_tick`, scheduling fanout for changed bits.
     - Else if `!old.has_been_actuated && current_tick == Tick(0)`: updates `current_value = new_default_value` onto `out0..out7`.
     - Else (unrelated schematic edit while running or after canvas `▲`/`▼` / keyboard poke): preserves `old.current_value` and `old.has_been_actuated` untouched.

---

## 4. Worker Control `postMessage` Protocol

### 4.1 TypeScript Message Unions (`exactOptionalPropertyTypes: true` Safe, `STYLE-TS-001`)
Under `exactOptionalPropertyTypes: true`, optional fields (`prop?: T`) **MUST** be omitted from object literals when absent rather than assigned `undefined`. Every `MainToWorkerMessage` carries a monotonically increasing unsigned 32-bit `requestId` (`1 .. 0xFFFF_FFFF`).

```ts
export interface ArenaAttachment {
  readonly sab: SharedArrayBuffer;
  readonly arenaGeneration: number; // u32 >= 1
}

export type LoadNetlistMode = 'coldReset' | 'preserveState';

export type StepOutcome =
  | 'tick_advanced'
  | 'clock_edge_reached'
  | 'no_clocks'
  | 'budget_exhausted';

export type WorkerErrorCode =
  | 'UNSUPPORTED_PROTOCOL_VERSION'
  | 'INVALID_ARENA_HEADER'
  | 'ARENA_CAPACITY_EXCEEDED'
  | 'NETLIST_JSON_SYNTAX_ERROR'
  | 'NETLIST_VALIDATION_ERROR'
  | 'INVALID_COMMAND_ARGS'
  | 'ENGINE_INTERNAL_FAULT';

export interface NetlistDiagnosticDto {
  readonly kind:
    | 'UnsupportedSchemaVersion'
    | 'InvalidComponentId'
    | 'DuplicateComponentId'
    | 'UnknownComponentType'
    | 'InvalidPinArity'
    | 'UnsupportedBitWidth'
    | 'NodeOutOfBounds'
    | 'MultiDriverNode'
    | 'InvalidParam';
  readonly message: string;
  readonly componentId?: ComponentId;
  readonly secondaryComponentId?: ComponentId;
  readonly nodeId?: number;
}

/** Main Thread -> Simulation Worker commands (`web/src/worker/protocol.ts`). */
export type MainToWorkerMessage =
  | {
      readonly type: 'InitArena';
      readonly requestId: number;
      readonly sab: SharedArrayBuffer;
      readonly arenaGeneration: number;
      /** Present when replacing a live arena: final WRITE_IDX flushed to the previous SAB. */
      readonly prevRingWriteIdxAtSend?: number;
    }
  | {
      readonly type: 'LoadNetlist';
      readonly requestId: number;
      readonly netlistJson: string;
      readonly mode: LoadNetlistMode;
      /** SPSC WRITE_IDX snapshot on the pre-send active SAB after flushing pendingPokes. */
      readonly ringWriteIdxAtSend: number;
      /** Attached when `nodeCount > maxNodes` or peripheral VRAM capacity grew (`IPC-005`). */
      readonly nextArena?: ArenaAttachment;
      /** Optional physically held `io_button` IDs when `mode === 'coldReset'` (`COMP-007`). */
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
      /** Max active gate-evaluation ticks before yielding (default `1_000_000`). */
      readonly maxActiveTicksBudget?: number;
    }
  | {
      readonly type: 'Reset';
      readonly requestId: number;
      /** SPSC WRITE_IDX snapshot on active SAB separating pre-Reset vs post-Reset pokes. */
      readonly ringWriteIdxAtSend: number;
      /** Momentary `io_button` IDs physically held down at Reset invocation (`COMP-007`). */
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
      /** Active `mem_rw_64k` (`COMP-035`) `ComponentId`. */
      readonly componentId: ComponentId;
      /** Byte start address (`0 .. 65535`). */
      readonly offset: number;
      /** Byte length (`1 .. 65536`, `offset + length <= 65536`). */
      readonly length: number;
    }
  | {
      readonly type: 'WriteMemory';
      readonly requestId: number;
      /** Active `mem_rw_64k` (`COMP-035`) `ComponentId`. */
      readonly componentId: ComponentId;
      /** Byte start address (`0 .. 65535`). */
      readonly offset: number;
      /** Raw bytes to write (`1 .. 65536`, `offset + data.byteLength <= 65536`). */
      readonly data: Uint8Array;
    };

/** Simulation Worker -> Main Thread messages (`web/src/worker/protocol.ts`). */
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
      /** Echoes command `requestId`, or `null` for an unsolicited asynchronous Worker fault. */
      readonly requestId: number | null;
      readonly code: WorkerErrorCode;
      readonly message: string;
      /** Always echoes the Worker's currently active SAB generation (including after `nextArena` swap). */
      readonly arenaGeneration: number;
      readonly diagnostic?: NetlistDiagnosticDto;
    };
```

### 4.2 Exact Command Semantics (`REQ-SIM-010`, `IPC-005`)

1. **`InitArena`**:
   - Validates `MAGIC`, `LAYOUT_VERSION == 1`, `RING_CAPACITY` power-of-two in `64..32768` (`2^6..2^15`), and section bounds inside `sab`.
   - If replacing an existing arena standalone, drains the previous SAB's SPSC ring up to `prevRingWriteIdxAtSend`, copies current active `node_states`, VRAM, and telemetry into `sab`, switches active SAB to `sab`, drains any pokes already queued in `sab`, publishes `FRAME_PUBLISH_SEQ`, and replies `CommandAck`.
2. **`LoadNetlist`**:
   - Drains SPSC ring on the pre-command SAB up to `ringWriteIdxAtSend` (if a `Running` tick slice already drained past `ringWriteIdxAtSend`, signed wrap-safe `fenceDelta <= 0` makes this a safe no-op; see §6.2).
   - If `nextArena` is provided, **unconditionally completes the arena cutover to `nextArena.sab`** (validating `nextArena.sab` header first) even if `netlistJson` subsequently fails validation.
   - Parses and validates `netlistJson`:
     - **On success**: Verifies `validated.node_count <= activeSab.maxNodes`, `requiredVramEntries <= activeSab.vramDirMaxEntries`, and `requiredVramPoolBytes <= activeSab.vramPoolByteLength`; applies `coldReset` (honoring `heldButtons` reconciled against `physicalButtonState` just like `Reset`) or `preserveState`; populates the active SAB's `VRAM_DIR` descriptors (§5.6); drains any unread post-`ringWriteIdxAtSend` pokes on the active SAB; immediately flushes `node_states`, VRAM, and telemetry (`APPLIED_NETLIST_GEN = netlistGeneration`, `ACTIVE_NODE_COUNT = nodeCount`, `ACTIVE_VRAM_COUNT`) to the active SAB; replies `CommandAck`.
     - **On validation/parse failure**: Keeps the previously loaded valid netlist and simulation state intact (does **not** crash or clear running state unless no prior netlist existed), syncs current state into active SAB (including if `nextArena` was just swapped in), and replies `CommandError` (`code: 'NETLIST_JSON_SYNTAX_ERROR' | 'NETLIST_VALIDATION_ERROR'`) with `arenaGeneration` set to the active SAB generation.
3. **`Run` & `Pause`**:
   - `Run`: Sets `SIM_STATUS = Running` (`2`), starts the continuous tick-batch scheduler at `targetHz`, flushes telemetry, replies `CommandAck`.
   - `Pause`: Cancels continuous batch stepping, drains pending SPSC pokes (applying 0-delay primary input updates at `current_tick`), sets `SIM_STATUS = Paused` (`1`) and `ACHIEVED_MILLIHZ = 0n`, flushes full SAB snapshot, replies `CommandAck`.
4. **`StepTick` (Implicit Pause Rule)**:
   - If `SIM_STATUS === Running`, **implicitly pauses continuous execution first** (`SIM_STATUS = Paused`, `ACHIEVED_MILLIHZ = 0n`).
   - Drains SPSC input ring, advances simulation by **exactly `1` gate-delay tick** (`current_tick -> current_tick + 1`), immediately flushes `node_states`, VRAM, and telemetry to SAB, and replies `CommandAck { stepOutcome: 'tick_advanced', ticksAdvanced: 1n }`.
5. **`StepClockEdge` (Bounded Execution & Implicit Pause Rule, `REQ-SIM-010`, `REQ-SIM-008`)**:
   - If `SIM_STATUS === Running`, **implicitly pauses continuous execution first** (`SIM_STATUS = Paused`, `ACHIEVED_MILLIHZ = 0n`).
   - Drains SPSC input ring.
   - **Zero-Clock Case**: If the active netlist contains **zero** `io_clock` components, returns **immediately** without advancing ticks: flushes SAB and replies `CommandAck { stepOutcome: 'no_clocks', ticksAdvanced: 0n }`.
   - **With `io_clock` Components**: Determines the earliest next clock toggle tick `T_edge = min_c(current_tick + c.ticks_until_next_edge)` (`T_edge >= current_tick + 1`). Advances toward `T_edge`:
     - Whenever the pending evaluation queue contains zero units with pending work (`needs_tick_work == false`, meaning no output node would change and no queued edge-triggered sequential unit has `curr_clk != prev_clk`), jumps `current_tick` directly to `T_edge` in $O(1)$ time (`REQ-SIM-008`), toggles all clocks scheduled at `T_edge` (driving their output nodes at `T_edge` and queuing fanout units for `T_edge + 1`), flushes SAB, and replies `CommandAck { stepOutcome: 'clock_edge_reached', ticksAdvanced: T_edge - start_tick }`. (When an edge-triggered `ff_*` or `seq_counter_8` sees a falling clock edge `1 → 0`, `curr_clk != prev_clk` consumes 1 tick to update `prev_clk = Low` before $O(1)$ idle jumping resumes.)
     - If asynchronous oscillators (e.g. a 3-`NOT` ring oscillator) keep the gate queue non-empty while `T_edge` is millions of ticks away, active gate-tick evaluations are capped at `budget = maxActiveTicksBudget ?? 1_000_000` ticks. If `T_edge` is not reached within `budget` active ticks, the Worker stops cleanly at `start_tick + budget`, flushes SAB, and replies `CommandAck { stepOutcome: 'budget_exhausted', ticksAdvanced: BigInt(budget) }` so `Pause`/`Reset` remain immediately responsive.
6. **`Reset` (SPSC Fence & Pre-Drained Button Reconciliation Rule, `COMP-007`, `COMP-008`)**:
   - The Worker maintains `physicalButtonState: Map<ComponentId, { level: LogicLevel; ringIdx: number; arenaGen: number }>` updated on every drained `ButtonSet` event at SPSC cursor `ringIdx`.
   - Drains SPSC ring entries **up to `ringWriteIdxAtSend`** (`fenceDelta = (ringWriteIdxAtSend - readIdx) | 0`; if `fenceDelta <= 0` because a `Running` tick slice already drained past `ringWriteIdxAtSend`, `0` entries are drained here).
   - Resets simulation to `Tick(0)` (`io_switch -> defaultState`, `io_clock -> Low`, schedules tick `0 -> 1` inverting gate transitions). For each `id` in `heldButtons`: if `physicalButtonState.get(id)` has `entry.arenaGen === activeArenaGen && ((entry.ringIdx - ringWriteIdxAtSend) | 0) >= 0` (meaning a post-fence `ButtonSet`—such as an in-flight `pointerup(0)`—was *already* drained by a `Running` tick slice before `onmessage(Reset)` fired), the Worker sets `io_button` to `entry.level` instead of stale `High`; otherwise sets `io_button` to `High`.
   - Immediately drains any remaining unread SPSC ring entries (`drainUpTo()`), flushes SAB, and replies `CommandAck`.
7. **`SetTargetHz`**:
   - Validates `Number.isFinite(targetHz) && targetHz > 0` (else returns `CommandError { code: 'INVALID_COMMAND_ARGS' }`). Updates target tick rate (`TARGET_MILLIHZ = BigInt(Math.max(1, Math.round(targetHz * 1000)))`), adjusts scheduler pacing immediately if `Running`, and replies `CommandAck`.
8. **`ReadMemory` (On-Demand Memory Detail Modal RPC, `COMP-035`)**:
   - Validates `componentId` belongs to an active `mem_rw_64k` (`COMP-035`) component, `Number.isInteger(offset)` in `0..65535`, `Number.isInteger(length)` in `1..65536`, and `offset + length <= 65536` (else returns `CommandError { code: 'INVALID_COMMAND_ARGS' }`).
   - Copies `[offset .. offset + length)` from the component's live 64 KiB buffer in `sim-core` (or `MockSimEngine`) without modifying `current_tick` or `node_states`, and replies `MemoryData`.
9. **`WriteMemory` (On-Demand Memory Detail Modal Edit RPC, `COMP-035`)**:
   - Validates `componentId` belongs to an active `mem_rw_64k` (`COMP-035`) component, `data instanceof Uint8Array`, `Number.isInteger(offset)` in `0..65535`, `data.byteLength >= 1`, and `offset + data.byteLength <= 65536` (else returns `CommandError { code: 'INVALID_COMMAND_ARGS' }`).
   - Overwrites `[offset .. offset + data.byteLength)` in the component's live 64 KiB buffer immediately (allowed regardless of `readOnly` so the user can edit ROM/RAM live in the modal without altering `current_tick` or synchronously mutating `node_states`/`dout_current`). Because `mem_rw_64k` reads combinationally, whenever the write mutates `mem` at or covering the currently addressed `addr` (`mem[addr] != dout_current`), the engine **MUST** enqueue that `mem_rw_64k` unit onto `current_queue` (if not already scheduled in the current epoch) so `dout0..dout7` syncs to the updated byte on the very next tick (`T + 1`) and `clear_idle_queue()` does not fast-forward past it, then replies `CommandAck`.

### 4.3 Race-Free SAB Reallocation & Producer/Reader Cutover Sequence (`IPC-005`, `IPC-006`)

To guarantee that **zero `io_button` release pokes are lost** and **zero out-of-bounds/torn `node_states` or VRAM reads occur** when `nodeCount > maxNodes` or peripheral VRAM capacity (`requiredVramEntries > vramDirMaxEntries || requiredVramBytes > vramPoolByteLength`) grows, the Main Thread decouples `ArenaProducer` cutover from `ArenaReader` cutover:

```mermaid
sequenceDiagram
    participant UI as Main Thread (Compiler / PixiJS)
    participant Prod as ArenaProducer (SPSC)
    participant Read as ArenaReader (60fps Render)
    participant Work as Sim Worker (Wasm / Mock)

    Note over Prod,Read: Both bound to SAB Gen 1 (maxNodes = 4096)
    UI->>UI: Edit adds nodes -> nodeCount = 4200 > 4096
    UI->>UI: Allocate SAB Gen 2 (maxNodes = 8192)
    UI->>Prod: flushPendingPokes() to SAB Gen 1
    Prod-->>UI: ringWriteIdxAtSend (Gen 1)
    UI->>Prod: switchTargetArena(SAB Gen 2) IMMEDIATELY
    Note over Prod,Read: Producer writes new pokes (e.g. button release) to Gen 2!<br/>Reader keeps rendering tear-free from Gen 1!
    UI->>Work: postMessage(LoadNetlist { mode: 'preserveState', ringWriteIdxAtSend, nextArena: Gen 2 })
    UI->>Prod: User releases io_button -> enqueued into SAB Gen 2 ring
    Work->>Work: 1. Drain SAB Gen 1 ring up to ringWriteIdxAtSend
    Work->>Work: 2. Swap active Worker SAB -> Gen 2 (unconditional)
    Work->>Work: 3. Validate & migrate netlist state (or retain old state on error)
    Work->>Work: 4. Drain SAB Gen 2 ring (applies in-flight button release!)
    Work->>Work: 5. Copy node_states/VRAM + publish telemetry & FRAME_PUBLISH_SEQ to Gen 2
    Work-->>UI: postMessage(CommandAck { arenaGeneration: 2, netlistGeneration })
    UI->>Read: switchReaderArena(SAB Gen 2)
    Note over Prod,Read: Both Producer & Reader now on SAB Gen 2
```

---

## 5. `SharedArrayBuffer` Arena Byte Layout

### 5.1 Dynamic Sizing & 64-Byte Cache-Line Alignment Formulas (`IPC-002`–`004`, `IPC-007`)
Every major arena section begins on a **64-byte cache-line boundary** (`offset % 64 === 0`) to prevent CPU false sharing between producer/consumer indices and guarantee natural 8-byte alignment (`offset % 8 === 0`) for all `BigUint64Array` fields:

```ts
export const ARENA_MAGIC = 0x43495243; // ASCII "CIRC" (little-endian: 0x43, 0x49, 0x52, 0x43)
export const ARENA_LAYOUT_VERSION = 1;
export const DEFAULT_RING_CAPACITY = 256;       // MUST be power of 2 in 64..32768 (fits strictly in u16)
export const DEFAULT_INITIAL_MAX_NODES = 4096;  // Grows by 2x power-of-two when exceeded
export const DEFAULT_VRAM_DIR_ENTRIES = 16;     // 16 descriptors * 32B = 512B

export function alignUp64(byteOffset: number): number {
  return Math.ceil(byteOffset / 64) * 64;
}

export const HEADER_OFFSET = 0x0000;            // 64 bytes  (0x0000 .. 0x003F)
export const TELEMETRY_OFFSET = 0x0040;         // 64 bytes  (0x0040 .. 0x007F)
export const RING_PRODUCER_OFFSET = 0x0080;     // 64 bytes  (0x0080 .. 0x00BF)
export const RING_CONSUMER_OFFSET = 0x00C0;     // 64 bytes  (0x00C0 .. 0x00FF)
export const RING_SLOTS_OFFSET = 0x0100;        // ringCapacity * 16 bytes (default 4096B: 0x0100 .. 0x10FF)

// Dynamic offsets (stored in Header at allocation time):
// NODE_STATES_OFFSET = alignUp64(RING_SLOTS_OFFSET + ringCapacity * 16)         -> default 0x1100
// VRAM_DIR_OFFSET    = alignUp64(NODE_STATES_OFFSET + maxNodes)                 -> default 0x2100
// VRAM_POOL_OFFSET   = alignUp64(VRAM_DIR_OFFSET + vramDirMaxEntries * 32)      -> default 0x2300
// TOTAL_BYTE_LENGTH  = alignUp64(VRAM_POOL_OFFSET + vramPoolByteLength)         -> default 0x2300 (8960 bytes when VRAM pool = 0)
```

### 5.2 Section 0A: Immutable Arena Header (`0x0000 .. 0x003F`, 64 Bytes)
Written once by Main Thread `allocateArena()` prior to sending `InitArena` / `LoadNetlist.nextArena`; read-only thereafter.

| Byte Offset | Size | Typed View | Field Name | Specification |
| :--- | :---: | :--- | :--- | :--- |
| `0x0000` | `4B` | `Uint32Array[0]` | `MAGIC` | Constant `0x43495243` (`"CIRC"`). |
| `0x0004` | `2B` | `Uint16Array[2]` | `LAYOUT_VERSION` | Constant `1`. |
| `0x0006` | `2B` | `Uint16Array[3]` | `RING_CAPACITY` | Power-of-two slot count in `64..32768` (default `256`). |
| `0x0008` | `4B` | `Uint32Array[2]` | `ARENA_GENERATION` | Monotonic `u32 >= 1` identifying this SAB instance. |
| `0x000C` | `4B` | `Uint32Array[3]` | `TOTAL_BYTE_LENGTH` | Exact `sab.byteLength` (64B-aligned). |
| `0x0010` | `4B` | `Uint32Array[4]` | `MAX_NODES` | Byte capacity of `node_states` region (`>= 64`). |
| `0x0014` | `4B` | `Uint32Array[5]` | `NODE_STATES_OFFSET` | Byte offset of `node_states` (`0x1100` for `RING_CAPACITY=256`). |
| `0x0018` | `4B` | `Uint32Array[6]` | `RING_SLOTS_OFFSET` | Byte offset of SPSC slot array (`0x0100`). |
| `0x001C` | `4B` | `Uint32Array[7]` | `VRAM_DIR_OFFSET` | 64B-aligned offset of Peripheral VRAM Descriptor Table. |
| `0x0020` | `4B` | `Uint32Array[8]` | `VRAM_DIR_MAX_ENTRIES` | Max peripheral descriptors in table (default `16`). |
| `0x0024` | `4B` | `Uint32Array[9]` | `VRAM_POOL_OFFSET` | 64B-aligned offset of Peripheral VRAM pixel byte pool. |
| `0x0028` | `4B` | `Uint32Array[10]` | `VRAM_POOL_BYTE_LENGTH` | Capacity in bytes of the VRAM pixel pool (`0` when unused). |
| `0x002C..0x003F` | `20B` | — | `RESERVED_HEADER` | Zero-filled (`0`). |

### 5.3 Section 0B: Live Atomic Telemetry Cache Line (`0x0040 .. 0x007F`, 64 Bytes, `IPC-007`)
Written exclusively by the Worker via `Atomics.store`; read at 60fps by Main Thread Svelte UI and PixiJS via `Atomics.load`. Because JavaScript `Atomics` only supports integer TypedArrays (never `Float32Array`/`Float64Array`), frequencies are encoded as **unsigned 64-bit integer millihertz** (`1 Hz = 1000n`, `1 MHz = 1_000_000_000n`), providing tear-free `0.001 Hz` to `1.8 × 10^16 Hz` precision with zero float bit-casting.

| Byte Offset | Size | Atomic View Index | Field Name | Specification |
| :--- | :---: | :--- | :--- | :--- |
| `0x0040` | `8B` | `BigUint64Array[8]` | `CURRENT_TICK` | Elapsed simulation tick counter (`Tick(u64)`), 8B-aligned. |
| `0x0048` | `8B` | `BigUint64Array[9]` | `ACHIEVED_MILLIHZ` | Measured rolling tick rate in millihertz (`0n` when `Paused`). |
| `0x0050` | `8B` | `BigUint64Array[10]` | `TARGET_MILLIHZ` | Configured target tick rate in millihertz (default `1000n` = `1 Hz` or UI preset). |
| `0x0058` | `4B` | `Int32Array[22]` | `SIM_STATUS` | `0 = Uninitialized`, `1 = Paused`, `2 = Running`, `3 = Faulted`. |
| `0x005C` | `4B` | `Uint32Array[23]` | `ACTIVE_NODE_COUNT` | `nodeCount` of the currently active netlist (`0 .. MAX_NODES`). |
| `0x0060` | `4B` | `Uint32Array[24]` | `APPLIED_NETLIST_GEN` | `netlistGeneration` of the snapshot currently reflected in `node_states`. |
| `0x0064` | `4B` | `Uint32Array[25]` | `FRAME_PUBLISH_SEQ` | Monotonic `u32` release counter incremented *after* each SAB sync. |
| `0x0068` | `4B` | `Uint32Array[26]` | `LAST_FAULT_CODE` | `0` = healthy; non-zero = `WorkerErrorCode` ordinal when `SIM_STATUS == 3`. |
| `0x006C` | `4B` | `Uint32Array[27]` | `ACTIVE_VRAM_COUNT` | Number of active entries `[0 .. ACTIVE_VRAM_COUNT)` in VRAM Descriptor Table. |
| `0x0070..0x007F` | `16B` | — | `RESERVED_TELEMETRY` | Zero-filled (`0`). |

### 5.4 Section 1: Cache-Isolated SPSC Input Ring (`0x0080 .. 0x10FF` for `256` Slots, `IPC-006`)

| Byte Offset | Size | Atomic View Index | Owner | Field Name & Specification |
| :--- | :---: | :--- | :--- | :--- |
| `0x0080` | `4B` | `Uint32Array[32]` | **Main (Producer)** | `WRITE_IDX` — monotonic `u32` producer cursor (wraps modulo $2^{32}$). |
| `0x0084` | `4B` | `Uint32Array[33]` | **Main (Producer)** | `COALESCED_OVERFLOW_COUNT` — diagnostic count of overflow coalesces. |
| `0x0088..0x00BF` | `56B` | — | — | Cache-line padding isolating `WRITE_IDX` from `READ_IDX`. |
| `0x00C0` | `4B` | `Uint32Array[48]` | **Worker (Consumer)** | `READ_IDX` — monotonic `u32` consumer cursor (wraps modulo $2^{32}$). |
| `0x00C4..0x00FF` | `60B` | — | — | Cache-line padding isolating `READ_IDX` from slot `0`. |
| `0x0100 + k*16` | `16B` | Slot `k` (`0..RING_CAPACITY-1`) | SPSC Shared | **16-byte 8B-aligned Input Event Slot** (see Section 6.1). |

### 5.5 Section 2: `node_states` Contiguous Slice (`NODE_STATES_OFFSET`, `IPC-003`)
- View: `new Uint8Array(sab, NODE_STATES_OFFSET, MAX_NODES)`.
- For every `nodeId` in `0 .. ACTIVE_NODE_COUNT - 1`, `node_states[nodeId]` holds strictly `0` (`LogicLevel::Low`) or `1` (`LogicLevel::High`).
- Bytes in `ACTIVE_NODE_COUNT .. MAX_NODES - 1` are `0`.
- PixiJS reads `node_states[nodeId]` at 60fps with zero copying and zero allocations to update cached display-object `.tint` / `.alpha` (`ARCH-005`, `REQ-REND-001`, `REQ-REND-002`).

### 5.6 Section 3: Extensible Peripheral VRAM Descriptor Table & Pixel Pool (`IPC-004`, `REQ-REND-004`)
Starts at `VRAM_DIR_OFFSET = alignUp64(NODE_STATES_OFFSET + MAX_NODES)`. Contains `VRAM_DIR_MAX_ENTRIES` (`>= DEFAULT_VRAM_DIR_ENTRIES = 16`, grown dynamically when a netlist contains `> 16` VRAM-backed peripherals) fixed **32-byte descriptors** (`8`-byte aligned), followed at `VRAM_POOL_OFFSET = alignUp64(VRAM_DIR_OFFSET + VRAM_DIR_MAX_ENTRIES * 32)` by the contiguous pixel byte pool. Each individual peripheral buffer allocated inside the pool **MUST** have `byteOffset = alignUp64(poolCursor)`.

#### Deterministic Netlist-Order VRAM Peripheral Allocation (`COMP-034`, `COMP-036`)
Scanning `FlattenedNetlist.components` in order, each VRAM-backed peripheral is assigned sequential slot `slot = 0 .. ACTIVE_VRAM_COUNT - 1` (`0` when none are present):

| Spec ID | `typeId` | `WIDTH` | `HEIGHT` | `PIXEL_FORMAT` | `STRIDE_BYTES` | `BYTE_LENGTH` | Pool Stride (`alignUp64`) | Payload Semantics |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **COMP-034** | `io_ascii_display` | `25` | `1` | `1` (`R8_UNORM`) | `25` | `25` | `64` B | 25 ASCII bytes (`0x20..0x7E`; initial/cleared = `0x20` space). |
| **COMP-036** | `io_dot_matrix_16` | `16` | `16` | `1` (`R8_UNORM`) | `16` | `256` | `256` B | Row-major `row * 16 + col` (`0x00` = Off, `0xFF` = Lit). |

- On `LoadNetlist` (and `InitArena` when a netlist is active), the Worker writes all `ACTIVE_VRAM_COUNT` 32-byte descriptors into `VRAM_DIR` (zeroing `COMPONENT_ID = 0n` on unused slots `[ACTIVE_VRAM_COUNT .. VRAM_DIR_MAX_ENTRIES)`) and constructs per-slot `sabVramSlices[slot] = new Uint8Array(sab, BYTE_OFFSET, BYTE_LENGTH)`.
- On the Main Thread, `SimulationClient.loadNetlist()` computes `requiredVramEntries` and `requiredVramPoolBytes` from `netlist` using the exact same `alignUp64` cursor formula and reallocates `nextArena` (§4.3) whenever `requiredVramEntries > currentVramDirMaxEntries || requiredVramPoolBytes > currentVramPoolByteLength`.

#### 32-Byte VRAM Descriptor Layout (`entryBase = VRAM_DIR_OFFSET + i * 32`)

| Rel Offset | Size | View / Alignment | Field Name | Specification |
| :--- | :---: | :--- | :--- | :--- |
| `+0x00` | `8B` | `BigUint64Array` | `COMPONENT_ID` | Owning peripheral `ComponentId` stored tear-free via `BigInt(id)` inside `worker/` (`0n` = unused descriptor; `1 <= id <= 2^53 - 1`). |
| `+0x08` | `4B` | `Uint32Array` | `BYTE_OFFSET` | 64B-aligned byte offset from start of `sab` into `VRAM_POOL`. |
| `+0x0C` | `4B` | `Uint32Array` | `BYTE_LENGTH` | Exact byte length of pixel slice (`height * strideBytes`). |
| `+0x10` | `2B` | `Uint16Array` | `WIDTH` | Framebuffer width in pixels / matrix columns. |
| `+0x12` | `2B` | `Uint16Array` | `HEIGHT` | Framebuffer height in pixels / matrix rows. |
| `+0x14` | `2B` | `Uint16Array` | `PIXEL_FORMAT` | `1 = R8_UNORM` (1B/px monochrome/LED matrix), `2 = RGBA8_UNORM` (4B/px RGB screen). |
| `+0x16` | `2B` | `Uint16Array` | `STRIDE_BYTES` | Row stride in bytes (`width * bytesPerPixel`). |
| `+0x18` | `4B` | `Uint32Array` (Atomic) | `DIRTY_GENERATION` | Incremented via `Atomics.store` *only* when pixel bytes changed. |
| `+0x1C` | `4B` | `Uint32Array` | `RESERVED` | Zero-filled (`0`). |

- **Conditional WebGL Upload (`IPC-004`, `ARCH-005`)**: For each active peripheral `i < ACTIVE_VRAM_COUNT`, PixiJS reads `gen = Atomics.load(u32, dirtyGenWord)`. Only when `gen !== cachedGen[i]` does PixiJS upload `sabVramSlice` via `texSubImage2D` (using nearest-neighbor `scaleMode = 'nearest'` per `REQ-REND-004`) and record `cachedGen[i] = gen`. Note: because WebGL2 `texSubImage2D` in some browsers rejects views backed directly by a `SharedArrayBuffer`, the renderer maintains a reusable per-screen non-shared `Uint8Array(byteLength)` scratch buffer (`scratch.set(sabVramSlice)` only on dirty frames—zero per-frame heap allocation!).

### 5.7 Strict Worker Frame Publish Ordering (`IPC-005`, `IPC-007`)
On every ~60Hz frame sync (and immediately after paused commands or paused SPSC pokes), the Worker **MUST** execute writes in this exact release order:
1. Copy `node_states[0 .. activeNodeCount]` into SAB `node_states`.
2. For each dirty peripheral `i`, copy pixel bytes into `sab[BYTE_OFFSET .. BYTE_OFFSET + BYTE_LENGTH]` **strictly before** calling `Atomics.store(u32, dirtyGenWord[i], nextGen)`.
3. Publish updated telemetry words (`CURRENT_TICK`, `ACHIEVED_MILLIHZ`, `TARGET_MILLIHZ`, `SIM_STATUS`, `ACTIVE_NODE_COUNT`, `APPLIED_NETLIST_GEN`, `LAST_FAULT_CODE`, `ACTIVE_VRAM_COUNT`) via `Atomics.store`.
4. Execute final release fence: `Atomics.store(u32, FRAME_PUBLISH_SEQ_WORD, (seq + 1) >>> 0)`.

---

## 6. Lock-Free `Atomics` SPSC Input Ring Buffer & Paused Poke Semantics

### 6.1 16-Byte Input Event Slot Encoding (`IPC-006`)
For slot index `slot = idx & (RING_CAPACITY - 1)` at `slotByteOffset = RING_SLOTS_OFFSET + slot * 16`:

| Slot Offset | Size | Atomic Typed View | Encoding |
| :--- | :---: | :--- | :--- |
| `+0x00` | `8B` | `BigUint64Array[slotByteOffset >> 3]` | `componentId` (`1 .. Number.MAX_SAFE_INTEGER`), written via `BigInt(componentId)` and read via `Number(...) as ComponentId` strictly inside `web/src/worker/` |
| `+0x08` | `4B` | `Uint32Array[slotByteOffset >> 2 + 2]` | `packedEvent = (value & 0xFF) \| ((inputKind & 0xFF) << 8) \| ((pinIndex & 0xFF) << 16)`<br/>• `value`: `0 \| 1` (`LogicLevel`) for `ButtonSet`/`SwitchSet`; `0..255` (`u8`) for `ByteSet`<br/>• `inputKind`: `1 = ButtonSet` (`COMP-007`), `2 = SwitchSet` (`COMP-008`), `3 = ByteSet` (`COMP-018`, `COMP-046`)<br/>• `pinIndex`: `0` in v1 |
| `+0x0C` | `4B` | `Uint32Array[slotByteOffset >> 2 + 3]` | `0` (reserved) |

### 6.2 Acquire / Release Memory Ordering & Wrap-Around Arithmetic (`IPC-006`)
Both `WRITE_IDX` and `READ_IDX` are **unmasked monotonic `u32` counters** advancing via `(idx + 1) >>> 0`. Occupancy is computed with unsigned 32-bit modular subtraction `used = (writeIdx - readIdx) >>> 0`, which remains exact across `0xFFFF_FFFF -> 0x0000_0000` wrap-around and uses all `RING_CAPACITY` slots without wasting a sentinel slot.

- **Producer (`ArenaProducer` on Main Thread — NEVER calls `Atomics.wait`)**:
  ```ts
  private tryWriteSlotToRing(componentId: ComponentId, kind: InputKind, value: number): boolean {
    if (!Number.isSafeInteger(componentId) || componentId < 1) {
      throw new RangeError(`Invalid ComponentId: ${componentId}`);
    }
    const readIdx = Atomics.load(this.u32, READ_IDX_WORD); // Acquire consumer progress
    const used = (this.writeIdx - readIdx) >>> 0;
    if (used >= this.ringCapacity) {
      return false;
    }
    const slot = this.writeIdx & this.ringMask;
    const u64Index = (this.ringSlotsOffset + slot * 16) >>> 3;
    const u32EventIndex = ((this.ringSlotsOffset + slot * 16) >>> 2) + 2;
    const packed = (value & 0xff) | ((kind & 0xff) << 8);

    // 1. Write payload words FIRST (BigUint64Array conversion isolated inside worker/)
    Atomics.store(this.u64, u64Index, BigInt(componentId));
    Atomics.store(this.u32, u32EventIndex, packed);

    // 2. Release-publish updated WRITE_IDX STRICTLY AFTER payload writes
    const nextWriteIdx = (this.writeIdx + 1) >>> 0;
    Atomics.store(this.u32, WRITE_IDX_WORD, nextWriteIdx);
    this.writeIdx = nextWriteIdx;
    return true;
  }
  ```

- **Consumer (`ArenaConsumer` on Worker Thread)**:
  ```ts
  public drainUpTo(limitWriteIdx?: number | undefined): DrainedInputEvent[] {
    // 1. Acquire producer progress FIRST
    const publishedWriteIdx = Atomics.load(this.u32, WRITE_IDX_WORD);
    const available = (publishedWriteIdx - this.readIdx) >>> 0;
    // Signed 32-bit modular delta prevents unsigned underflow if a prior tick slice already
    // drained this.readIdx past limitWriteIdx (valid across 2^32 wrap since RING_CAPACITY <= 32768 << 2^31).
    const fenceDelta = limitWriteIdx === undefined ? 0 : (limitWriteIdx - this.readIdx) | 0;
    const maxToRead =
      limitWriteIdx === undefined
        ? available
        : fenceDelta <= 0
          ? 0
          : Math.min(available, fenceDelta);

    const events: DrainedInputEvent[] = [];
    for (let i = 0; i < maxToRead; i++) {
      const idx = (this.readIdx + i) >>> 0;
      const slot = idx & this.ringMask;
      const u64Index = (this.ringSlotsOffset + slot * 16) >>> 3;
      const u32EventIndex = ((this.ringSlotsOffset + slot * 16) >>> 2) + 2;

      // 2. Read payload words STRICTLY AFTER Atomics.load(WRITE_IDX)
      const componentId = Number(Atomics.load(this.u64, u64Index)) as ComponentId;
      const packed = Atomics.load(this.u32, u32EventIndex);
      events.push({
        componentId,
        value: packed & 0xff, // 0|1 for ButtonSet/SwitchSet; 0..255 for ByteSet
        kind: ((packed >>> 8) & 0xff) as InputKind,
        ringIdx: idx,
      });
    }

    if (maxToRead > 0) {
      // 3. Release-publish updated READ_IDX STRICTLY AFTER reading slot payloads
      const nextReadIdx = (this.readIdx + maxToRead) >>> 0;
      Atomics.store(this.u32, READ_IDX_WORD, nextReadIdx);
      this.readIdx = nextReadIdx;
    }
    return events;
  }
  ```

### 6.3 Guaranteed Non-Lossy Backpressure & Release Coalescing (`REQ-EDIT-007`, `COMP-007`, `COMP-018`)
Dropping an SPSC event when the 256-slot ring is temporarily full **MUST NEVER** happen, because dropping a `pointerup`, `pointerupoutside`, `pointercancel`, or window `blur` (`value = 0`) event on an `io_button` would leave the momentary button permanently stuck `High (1)`.

`ArenaProducer` maintains an in-memory insertion-ordered `pendingPokes: Map<ComponentId, { kind: InputKind; value: number }>` bounded by the number of interactive components in the schematic:
1. **Input Guard & Strict Ordering Rule**: At the start of every `enqueue(componentId, kind, value)` call, `ArenaProducer` first asserts `Number.isSafeInteger(componentId) && componentId >= 1` (throwing `RangeError` synchronously even on the overflow path) and validates `value` per `kind` (`0 | 1` for `ButtonSet`/`SwitchSet`; integer `0..255` for `ByteSet`), then if `pendingPokes.size > 0`, **MUST** call `flushPendingPokes()` first so a new poke never overtakes previously queued overflow pokes.
2. **Direct Fast Path**: If `pendingPokes.size === 0` after Step 1 and `tryWriteSlotToRing(...)` succeeds, `enqueue` completes in $O(1)$.
3. **Coalescing Overflow Path**: If the ring is full (`used >= RING_CAPACITY`), `pendingPokes.set(componentId, { kind, value })` updates that component's pending entry in place (preserving FIFO order across distinct components while replacing stale intermediate values for the same `componentId` with its latest authoritative actuator state—so `press(1)` followed by `release(0)` while full **always** resolves to `0`, and rapid `io_input_8` clicks resolve to the latest byte!) and increments `COALESCED_OVERFLOW_COUNT` via `Atomics.store`.
4. **Automatic Drain Hooks**: `flushPendingPokes()` is invoked on every `requestAnimationFrame` tick, immediately before sending state-preserving control `postMessage`s (`LoadNetlist(preserveState)`, `StepTick`, `StepClockEdge`, `Pause`), and immediately upon switching `ArenaProducer` to `nextArena` during `preserveState` growth. On `Reset` or `LoadNetlist(coldReset)`, pre-command `pendingPokes` entries are cleared once `heldButtons` is captured so stale pre-reset actuator pokes are never flushed into the reset circuit (nor into `nextArena`).

### 6.4 Paused Primary-Input Actuation vs. Gate Delay (`COMP-007`, `COMP-008`, `COMP-018`, `COMP-046`, `REQ-SIM-004`, `REQ-SIM-010`)
- `io_button`, `io_switch`, `io_input_8`, and `io_ascii_input` are **0-delay physical primary sources**, whereas combinational and sequential evaluation units (`COMP-001`–`006`, `COMP-011`–`017`, `COMP-022`–`033`, `COMP-035`, `COMP-037`–`045`, `COMP-047`) have a **1-tick propagation delay** (`REQ-SIM-004`).
- While `SIM_STATUS === Paused`, the Worker runs a lightweight `16ms` (~60Hz) idle poll calling `consumer.drainUpTo()`.
- If any poke is drained while `Paused`:
  1. The actuated `io_button` or `io_switch` updates its `current_output` (`SwitchSet` also sets `has_been_actuated = true`) and updates its driven output node `node_states[outNodeId]` **immediately at `current_tick`**. An `io_input_8` or `io_ascii_input` (`ByteSet`) updates its `current_value` (`has_been_actuated = true`) and writes all 8 LSB-first bits onto `node_states[out0..out7]` **atomically at `current_tick`**.
  2. For every driven output `NodeId` whose state transitioned (`0 -> 1` or `1 -> 0`), downstream fanout evaluation units reading that `NodeId` are **queued for `current_tick + 1`**.
  3. **`CURRENT_TICK` MUST NOT increment** and downstream units **MUST NOT** evaluate until the user triggers `StepTick`, `StepClockEdge`, or `Run`.
  4. The Worker immediately publishes the updated `node_states` and `FRAME_PUBLISH_SEQ` to SAB so the actuator and attached net wires illuminate immediately at 60fps while paused.

---

## 7. Rust / WebAssembly FFI & Worker Scheduler (`IPC-005`, `REQ-SIM-009`)

### 7.1 Zero-Unsafe, Minimal-Crate `sim-wasm` Surface (`STYLE-RS-001`–`008`)
- `crates/sim-core/Cargo.toml`: empty `[dependencies]`; `#![forbid(unsafe_code)]` in `src/lib.rs`; workspace Clippy lints `unwrap_used = "deny"` and `expect_used = "deny"` (`STYLE-RS-007`, `STYLE-RS-008`).
- Every public API boundary on `sim_core::SimEngine` accepts and returns semantic domain types exclusively (`ValidatedNetlist`, `ComponentId`, `NodeId`, `PinIndex`, `Tick`, `HalfPeriodTicks`, `LogicLevel`, `ByteValue`, `StepClockOutcome` — never bare `u32`/`u64`/`u8`/`bool` domain values per `STYLE-RS-003`), plus `pub fn copy_node_states_to(&self, out: &mut [u8])` for safe bulk byte staging.
- `crates/sim-wasm/Cargo.toml`: `[dependencies]` restricted strictly to `sim-core`, `wasm-bindgen`, `serde`, and `serde_json` (`STYLE-RS-002`).
- `WasmSimEngine` translates raw `#[wasm_bindgen]` FFI primitives into validated `sim-core` semantic types at the boundary, owns a contiguous `staging_nodes: Vec<u8>` buffer inside Wasm linear memory, and exposes raw pointer + length getters:

```rust
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct WasmSimEngine {
    engine: sim_core::SimEngine,
    staging_nodes: Vec<u8>,
}

impl Default for WasmSimEngine {
    fn default() -> Self {
        Self::new()
    }
}

#[wasm_bindgen]
impl WasmSimEngine {
    #[wasm_bindgen(constructor)]
    #[must_use]
    pub fn new() -> Self { /* initializes empty engine */ }

    /// Atomically parses, validates, checks `node_count <= max_nodes`, and loads netlist.
    /// Returns empty string `""` on ok, or JSON `WasmCommandErrorDto` on error (without mutating state).
    pub fn load_netlist(
        &mut self,
        netlist_json: &str,
        preserve_state: bool,
        held_buttons_json: &str,
        max_nodes: u32,
    ) -> String { /* ... */ }

    /// Resets active netlist to `Tick(0)` using pre-reconciled `held_buttons_json` (`"[1,4]"`).
    /// Returns empty string `""` on ok, or JSON `WasmCommandErrorDto` (`INVALID_COMMAND_ARGS`) on error.
    pub fn reset(&mut self, held_buttons_json: &str) -> String { /* ... */ }

    /// Applies an SPSC poke (`input_kind`: 1 = ButtonSet, 2 = SwitchSet, 3 = ByteSet; `value`: 0 | 1 or 0..=255) at `current_tick`.
    pub fn apply_input_poke(&mut self, component_id: u64, input_kind: u8, value: u8) -> bool { /* ... */ }

    /// Steps 1 gate-delay tick (`StepTick`). Returns updated `current_tick`.
    pub fn step_single_tick(&mut self) -> u64 { /* ... */ }

    /// Advances up to `ticks` simulation ticks (using O(1) idle clock jumps per REQ-SIM-008).
    /// Returns updated `current_tick`.
    pub fn advance_ticks(&mut self, ticks: u64) -> u64 { /* ... */ }

    /// Steps to next clock edge (`StepClockEdge`), bounded by `max_active_ticks`.
    /// Outcome code: 1 = clock_edge_reached, 2 = no_clocks, 3 = budget_exhausted.
    pub fn step_clock_edge(&mut self, max_active_ticks: u64) -> u32 { /* ... */ }

    #[must_use]
    pub fn current_tick(&self) -> u64 { /* ... */ }

    #[must_use]
    pub fn node_count(&self) -> u32 { /* ... */ }

    /// Returns `netlistGeneration` of the active netlist (`0` if no netlist loaded).
    #[must_use]
    pub fn netlist_generation(&self) -> u32 { /* ... */ }

    /// Copies `0..node_count` into `self.staging_nodes` and returns pointer into Wasm linear memory.
    pub fn sync_node_states_ptr(&mut self) -> *const u8 {
        let count = usize::try_from(self.engine.node_count().0).unwrap_or(usize::MAX);
        self.staging_nodes.resize(count, 0);
        if self.staging_nodes.is_empty() {
            return core::ptr::NonNull::<u8>::dangling().as_ptr();
        }
        self.engine.copy_node_states_to(&mut self.staging_nodes);
        self.staging_nodes.as_ptr()
    }

    /// Peripheral VRAM staging getters (`IPC-004`, matching §5.6 descriptors & slots).
    #[must_use]
    pub fn vram_region_count(&self) -> u32 { /* ... */ }
    #[must_use]
    pub fn vram_component_id(&self, slot: u32) -> f64 { /* safe-integer ComponentId or 0.0 */ }
    #[must_use]
    pub fn vram_width(&self, slot: u32) -> u16 { /* ... */ }
    #[must_use]
    pub fn vram_height(&self, slot: u32) -> u16 { /* ... */ }
    #[must_use]
    pub fn vram_pixel_format(&self, slot: u32) -> u16 { /* 1 = R8_UNORM, 2 = RGBA8_UNORM */ }
    #[must_use]
    pub fn vram_stride_bytes(&self, slot: u32) -> u16 { /* ... */ }
    pub fn take_vram_dirty_flag(&mut self, slot: u32) -> bool { /* ... */ }
    #[must_use]
    pub fn vram_slice_len(&self, slot: u32) -> u32 { /* ... */ }
    pub fn sync_vram_slice_ptr(&mut self, slot: u32) -> *const u8 { /* ... */ }

    /// On-demand 64 KiB memory inspection & edit RPCs (`COMP-035`; returns `""` or JSON error).
    pub fn copy_memory_slice(&self, component_id: u64, offset: u32, out: &mut [u8]) -> String { /* ... */ }
    pub fn write_memory_slice(&mut self, component_id: u64, offset: u32, data: &[u8]) -> String { /* ... */ }
}
```

### 7.2 Growth-Safe ~60Hz Linear Memory Copy Pattern (`IPC-005`)
Because stable-Rust Wasm allocations (`load_netlist`, `Vec` growth) can invoke `memory.grow()` and detach previously constructed `ArrayBuffer` views, `wasmInit.memory.buffer` **MUST NEVER** leave the Worker, and transient `Uint8Array` views **MUST** be constructed *immediately after* each `sync_*_ptr()` call with zero intervening Wasm calls:

```ts
import initSimWasm, { WasmSimEngine, type InitOutput } from '../wasm-pkg/sim_wasm.js';

const wasmInit: InitOutput = await initSimWasm();
const engine = new WasmSimEngine();

function publishWasmSnapshotToSab(
  sabNodeStates: Uint8Array,
  sabVramSlices: readonly Uint8Array[],
  u32: Uint32Array,
  vramDirOffset: number,
): void {
  const count = engine.node_count();
  if (count > 0) {
    const ptr = engine.sync_node_states_ptr();
    // Re-read wasmInit.memory.buffer AFTER sync_node_states_ptr() so memory.grow() detachment is impossible
    const transientWasmNodes = new Uint8Array(wasmInit.memory.buffer, ptr, count);
    sabNodeStates.subarray(0, count).set(transientWasmNodes);
  }
  const vramCount = engine.vram_region_count();
  for (let slot = 0; slot < vramCount; slot++) {
    const dstSlice = sabVramSlices[slot];
    if (dstSlice !== undefined && engine.take_vram_dirty_flag(slot)) {
      const len = engine.vram_slice_len(slot);
      const vramPtr = engine.sync_vram_slice_ptr(slot);
      const transientVram = new Uint8Array(wasmInit.memory.buffer, vramPtr, len);
      dstSlice.subarray(0, len).set(transientVram);
      // Publish DIRTY_GENERATION strictly AFTER copying pixel bytes (§5.7)
      const dirtyGenWord = ((vramDirOffset + slot * 32) >>> 2) + 6;
      Atomics.store(u32, dirtyGenWord, ((Atomics.load(u32, dirtyGenWord) + 1) >>> 0));
    }
  }
  // Follow Section 5.7 release sequence: VRAM dirtyGen -> telemetry -> FRAME_PUBLISH_SEQ
}
```

### 7.3 Multi-Speed Continuous Execution Scheduler (`REQ-SIM-009`)
While `SIM_STATUS === Running`, the Worker runs a `16ms` (~60Hz) frame loop (`setTimeout` / `MessageChannel` slice scheduler so incoming `postMessage` commands are never starved):
1. Measure wall-clock `dtSeconds` via `performance.now()` (clamped to `<= 0.050s` after tab backgrounding to prevent multi-second catch-up stalls).
2. Accumulate fractional tick budget `tickAccumulator += dtSeconds * targetHz`; compute `batchTicks = Math.floor(tickAccumulator)`.
3. Drain SPSC input ring before stepping.
4. Execute `advance_ticks(batchTicks)` in time-boxed sub-slices (~`8ms` max wall-clock budget per frame slice so `Pause` / `LoadNetlist` stay responsive even if target Hz exceeds hardware capacity; `ACHIEVED_MILLIHZ` reports actual ticks completed over a rolling `250ms` window).
5. Publish snapshot to SAB (~60Hz) per Section 5.7.

---

## 8. Phase 1 Mock Worker Contract & Vitest Verification Plan

### 8.1 Phase 1 Mock Worker Scope (`PLAN.md` Phase 1 Step 3)
To enable Phase 2 (Svelte UI) and Phase 3 (PixiJS schematic editor & netlist compiler) to run at 60fps against the live IPC contract **without** prematurely implementing Phase 4's event-driven Rust engine, Phase 1 implements `web/src/worker/mockSimEngine.ts` + `sim.worker.ts` with strictly bounded behavior:
1. **Full Protocol & SAB Fidelity**: Uses the **production** `allocateArena`, `ArenaProducer` (including `pendingPokes` coalescing), `ArenaConsumer`, atomic telemetry header, `InitArena` / `LoadNetlist` (`nextArena` swap + `ringWriteIdxAtSend`), `Run`, `Pause`, `StepTick`, `StepClockEdge`, `Reset`, and `SetTargetHz`, emitting `WorkerReady { protocolVersion: 1, backend: 'mock-ts' }`.
2. **Netlist Validation**: Validates `schemaVersion === 1`, unique safe-integer `ComponentId`s (`Number.isSafeInteger(id) && id >= 1`), `COMP-001`–`010` `typeId`s & pin arities, `bitWidth === 1`, `nodeId < nodeCount`, single-driver contention, and `halfPeriodTicks >= 1`, returning exact `CommandError` diagnostics on invalid inputs.
3. **Bounded Flat-Array 1-Tick Evaluation (No Event Min-Heap)**:
   - Stores dense `Uint8Array(nodeCount)` plus a `Map<ComponentId, MockComponentState>`.
   - Evaluates `COMP-001`–`006` synchronously across one flat pass per tick (`nextOutputs` applied on `tick + 1`), ensuring `gate_not`, `gate_nand`, and `gate_nor` transition `0 -> 1` on tick `0 -> 1` (`COMP-001`/`003`/`005`).
   - Updates `io_button` and `io_switch` outputs at 0 delay on SPSC pokes (even while `Paused`), toggles `io_clock` every `halfPeriodTicks`, implements `(ComponentId, typeId)` hot-reload preservation (including SR latch outputs and `io_switch.defaultState` rules), and jumps directly to `T_edge` on `StepClockEdge` when combinational outputs are steady.

### 8.2 Normative Phase 1 Vitest Verification Suite (`STYLE-TEST-003`)
`web/src/worker/__tests__/` **MUST** verify the following behavioral and concurrency edge cases under `vitest`:
1. **SAB Layout & Alignment Invariants**: Verifies 64-byte alignment of `HEADER`, `TELEMETRY`, `RING_PRODUCER`, `RING_CONSUMER`, `RING_SLOTS`, `NODE_STATES`, `VRAM_DIR`, and `VRAM_POOL` across non-multiple-of-64 `maxNodes` values (e.g. `maxNodes = 100`, `4096`, `5000`), and 8-byte alignment of all `BigUint64Array` telemetry, ring-slot, and VRAM `COMPONENT_ID` offsets.
2. **Tear-Free 64-Bit Telemetry**: Verifies `CURRENT_TICK` (`> 2^32`), `ACHIEVED_MILLIHZ`, `TARGET_MILLIHZ`, `SIM_STATUS`, and `FRAME_PUBLISH_SEQ` round-trip via `Atomics`.
3. **SPSC Ring Wrap-Around & 53-Bit Safe Integer Boundary Integrity**: Enqueues and drains `> 1000` pokes across a `256`-slot ring (including `WRITE_IDX` initialized near `0xFFFF_FFF8` to test `u32` wrap-around across `0`) using boundary safe-integer `ComponentId`s (`1`, `2 ** 32 + 1`, and `Number.MAX_SAFE_INTEGER = 9_007_199_254_740_991`), verifying exact FIFO ordering, lossless `BigUint64Array` ↔ `ComponentId` round-trip, and deterministic rejection of invalid `ComponentId`s (`0`, negative, non-integer, and `Number.MAX_SAFE_INTEGER + 1 = 9_007_199_254_740_992`) in both `ArenaProducer` and netlist validation.
4. **Full-Queue Backpressure & Momentary Button Release Guarantee**: Fills all `256` ring slots without draining, then fires `enqueue(btnId, ButtonSet, 1)` followed by `enqueue(btnId, ButtonSet, 0)` plus a second switch toggle; verifies `COALESCED_OVERFLOW_COUNT > 0`, strict FIFO order when `flushPendingPokes()` drains as consumer frees slots, and final `btnId` state `=== 0` (never stuck `High`).
5. **Race-Free SAB Reallocation Cutover & Fence Ordering**: Exercises (a) `LoadNetlist` with `nodeCount > maxNodes` (`nextArena`) while an `io_button` release poke occurs mid-flight, (b) `drainUpTo(limitWriteIdx)` when a `Running` tick slice has already advanced `readIdx` past `limitWriteIdx` (verifying signed `fenceDelta <= 0` prevents unsigned underflow), and (c) `Reset` while `Running` with `heldButtons: [btnId]` where a post-fence `ButtonSet(0)` release is pre-drained by a tick slice before `onmessage(Reset)` fires (`physicalButtonState` reconciliation), verifying zero lost releases and clean `ArenaReader` generation swap on both `CommandAck` and `CommandError`.
6. **Mock Worker Transport, Inverting Gates & Hot-Reload**: Verifies tick `0 -> 1` `gate_not`/`gate_nand`/`gate_nor` settling, paused 0-delay `io_switch` poke vs 1-tick gate step, `StepTick`/`StepClockEdge` implicit pause when `Running`, `StepClockEdge` immediate `'no_clocks'` return on clockless circuits, SR-latch preservation on `LoadNetlist(preserveState)`, and `io_switch.defaultState` inspector edit behavior at `tick == 0` vs `tick > 0`.

---

## 9. Normative Requirement Traceability Matrix

| Spec ID | Title | Satisfying Section(s) in `IPC_PROTOCOL.md` |
| :--- | :--- | :--- |
| **REQ-SYS-001** | Browser-Native Operation | §1.1, §1.3 |
| **REQ-SYS-002** | Architecture Compliance | §1.1, §1.2, §5, §6, §7 |
| **REQ-SYS-003** | Component Catalog Compliance | §3.1, §3.2 |
| **REQ-SYS-004** | Engineering & Style Compliance | §1.2, §2.2, §2.4, §3.3, §7.1, §8.2 |
| **REQ-SIM-001** | 2-State Binary Logic | §2.2, §2.4, §5.5 |
| **REQ-SIM-002** | Undriven Node Default | §3.1, §3.4.A |
| **REQ-SIM-003** | 1-Bit Engine Primitives | §2.2, §2.4, §3.1 |
| **REQ-SIM-004** | Unified Gate-Delay Tick | §3.4.A, §4.2, §6.4 |
| **REQ-SIM-005** | Event-Driven Propagation | §3.4, §7.1 |
| **REQ-SIM-006** | Asynchronous Feedback Support | §3.4.B, §4.2 (`StepClockEdge` budget) |
| **REQ-SIM-007** | Engine-Owned Clock Scheduling | §3.2, §3.4, §4.2 |
| **REQ-SIM-008** | Idle Clock Fast-Forwarding | §4.2 (`StepClockEdge`), §7.1 |
| **REQ-SIM-009** | Multi-Speed Continuous Execution | §4.1 (`SetTargetHz`), §5.3 (`MILLIHZ`), §7.3 |
| **REQ-SIM-010** | Transport & Stepping Modes | §4.1, §4.2 (`Run`, `Pause`, `StepTick`, `StepClockEdge`, `Reset`) |
| **REQ-SIM-011** | Live Hot-Reload State Continuity | §2.3, §3.4.B, §4.1 (`LoadNetlistMode`) |
| **REQ-NET-001** | Dense Node Compilation | §2.2, §3.1 |
| **REQ-NET-002** | Multi-Driver Contention Prevention | §3.3 (`MultiDriverNode`) |
| **REQ-NET-003** | Bus-Extensible Pin & Wire Schema | §3.1 (`NetlistPinBinding.bitWidth`), §3.3 |
| **REQ-NET-005** | Recursive Subcircuit Flattening | §2.1, §2.3 (monotonic 53-bit allocation & instance-path interning) |
| **REQ-NET-008** | Named Net Tunnels (`anno_tunnel`) | §3.2 (scope-local net aliasing stripped prior to `FlattenedNetlist` per `ARCH-003`) |
| **REQ-EDIT-002** | Live Editing While Running | §3.4.B, §4.2, §4.3 |
| **REQ-EDIT-007** | Hybrid Actuator vs. Frame Hit-Testing | §6.1, §6.3, §6.4 |
| **REQ-REND-001** | 60fps Cached-Geometry Rendering | §5.5, §5.6 |
| **REQ-REND-002** | Live Wire & Pin State Coloring | §3.1 (unwired pin `NodeId`), §5.5 |
| **REQ-REND-004** | Crisp Pixel-Screen Scaling | §5.6 (VRAM descriptor table & `texSubImage2D`) |
| **REQ-UI-002** | Simulation Transport & Telemetry Bar | §4.1, §4.2, §5.3 |
| **REQ-UI-003** | Property Inspector | §3.2, §3.4.B (`io_switch.defaultState`, `io_clock.halfPeriodTicks`) |
| **REQ-COMP-001** | Normative Component Catalog | §3.1, §3.2 |
| **REQ-COMP-002** | Shared `typeId` Identity | §3.1, §3.2 (`io_led` sink parity) |
| **REQ-COMP-003** | Backward-Compatible Catalog Growth | §3.1 (`schemaVersion: 1`), §3.2 |
| **REQ-COMP-004** | Common Component Properties (`label`) | §3.2 (`label` stripped at netlist boundary) |
| **ARCH-001** | Client-Only Execution | §1.1, §1.3 |
| **ARCH-002** | Stable Rust Compilation | §1.1, §7.1, §7.2 |
| **ARCH-003** | Visual vs. Simulation Separation | §1.2, §3.2 |
| **ARCH-004** | Headless Frontend Core | §1.2, §2.2 |
| **ARCH-005** | Geometry Caching & GPU Tinting | §5.5, §5.6 |
| **ARCH-006** | Cross-Origin Isolation | §1.3 |
| **IPC-001** | Dedicated Simulation Worker | §1.1, §1.2, §4 |
| **IPC-002** | SharedArrayBuffer Arena | §1.1, §5.1, §5.2 |
| **IPC-003** | Node State Slice | §5.5 |
| **IPC-004** | Peripheral VRAM Slices | §5.6, §5.7 |
| **IPC-005** | Worker Frame Sync (Growth-Safe) | §4.3, §5.7, §7.2 |
| **IPC-006** | Lock-Free Input Ring Buffer | §5.4, §6.1, §6.2, §6.3 |
| **IPC-007** | Live Telemetry Header | §5.3, §5.7 |
| **COMP-001** | `gate_not` (NOT Gate / Inverter) | §3.1, §3.2, §3.4.A (tick `0 -> 1` inversion), §8.1 |
| **COMP-002** | `gate_and` (AND Gate) | §3.1, §3.2, §3.4, §8.1 |
| **COMP-003** | `gate_nand` (NAND Gate) | §3.1, §3.2, §3.4.A–B (tick `0 -> 1` & SR latch hot-reload), §8.1 |
| **COMP-004** | `gate_or` (OR Gate) | §3.1, §3.2, §3.4, §8.1 |
| **COMP-005** | `gate_nor` (NOR Gate) | §3.1, §3.2, §3.4.A–B (tick `0 -> 1` & SR latch hot-reload), §8.1 |
| **COMP-006** | `gate_xor` (XOR Gate) | §3.1, §3.2, §3.4, §8.1 |
| **COMP-007** | `io_button` (Momentary Push-Button) | §3.2, §3.4.A, §4.2 (`heldButtons`), §6.1, §6.3, §6.4 |
| **COMP-008** | `io_switch` (Toggle Switch) | §3.2, §3.4.A–B (`defaultState` rules), §6.1, §6.4 |
| **COMP-009** | `io_clock` (Clock Source) | §2.4, §3.2, §3.4.A–B (`halfPeriodTicks`), §4.2 (`StepClockEdge`) |
| **COMP-010** | `io_led` (Single-Color LED) | §3.2 (1-in/0-out sink parity; `color` stripped per `ARCH-003`) |
| **COMP-011** | `ff_d` (D Flip-Flop) | §3.1, §3.2, §3.4.A–B, §4.2 (`curr_clk != prev_clk` idle-jump guard) |
| **COMP-012** | `ff_sr` (SR Flip-Flop) | §3.1, §3.2, §3.4.A–B, §4.2 |
| **COMP-013** | `ff_jk` (JK Flip-Flop) | §3.1, §3.2, §3.4.A–B, §4.2 |
| **COMP-014** | `ff_t` (T Flip-Flop) | §3.1, §3.2, §3.4.A–B, §4.2 |
| **COMP-015** | `seq_latch_8` (8-Bit Latch) | §3.1, §3.2, §3.4.A–B |
| **COMP-016** | `seq_counter_8` (8-Bit Counter) | §3.1, §3.2, §3.4.A–B, §4.2 (`curr_clk != prev_clk` idle-jump guard) |
| **COMP-017** | `arith_adder_8` (8-Bit Adder) | §3.1, §3.2, §3.4.A–B |
| **COMP-018** | `io_input_8` (8-Bit Input Config) | §3.1 (`IoInput8Params`), §3.2 (`radix` stripped per `ARCH-003`), §3.3, §3.4.A–B, §6.1–6.4 (`ByteSet = 3`), §7.1 |
| **COMP-019** | `io_7seg` (7-Segment Display) | §3.1, §3.2 (8-in/0-out sink parity; `color`, `activeLow` stripped per `ARCH-003`) |
| **COMP-020** | `io_color_led` (8-Bit Color LED) | §3.1, §3.2 (8-in/0-out RGB332 sink parity) |
| **COMP-021** | `io_scope_8` (8-Bit Scope) | §3.1, §3.2 (8-in/0-out sink parity; `radix`, `signed` stripped per `ARCH-003`) |
| **COMP-022** | `seq_roll_latch_8` (Rolling 8-Bit Latch) | §3.1, §3.2, §3.4.A–B, §4.2 (`curr_clk != prev_clk` idle-jump guard) |
| **COMP-023** | `mux_2to1_1` (2:1 MUX 1-Bit) | §3.1, §3.2, §3.4.A–B |
| **COMP-024** | `mux_2to1_4` (2:1 MUX 4-Bit) | §3.1, §3.2, §3.4.A–B |
| **COMP-025** | `mux_2to1_8` (2:1 MUX 8-Bit) | §3.1, §3.2, §3.4.A–B |
| **COMP-026** | `mux_4to1_1` (4:1 MUX 1-Bit) | §3.1, §3.2, §3.4.A–B |
| **COMP-027** | `mux_4to1_4` (4:1 MUX 4-Bit) | §3.1, §3.2, §3.4.A–B |
| **COMP-028** | `gate_and_4` (4-Input AND Gate) | §3.1, §3.2, §3.4 |
| **COMP-029** | `gate_and_8` (8-Input AND Gate) | §3.1, §3.2, §3.4 |
| **COMP-030** | `gate_nor_4` (4-Input NOR Gate) | §3.1, §3.2, §3.4.A–B (`tick 0 -> 1` inversion) |
| **COMP-031** | `gate_nor_8` (8-Input NOR Gate) | §3.1, §3.2, §3.4.A–B (`tick 0 -> 1` inversion) |
| **COMP-032** | `gate_xnor` (XNOR Gate) | §3.1, §3.2, §3.4.A–B (`tick 0 -> 1` `0 == 0 -> 1`) |
| **COMP-033** | `arith_alu_8` (8-Bit ALU) | §3.1, §3.2, §3.4.A–B (12-output combinatorial unit) |
| **COMP-034** | `io_ascii_display` (ASCII Rolling Display) | §3.1, §3.2, §3.4.A–B, §5.6 (`25×1` `R8_UNORM` VRAM), §7.1–7.2 |
| **COMP-035** | `mem_rw_64k` (64 KiB R/W Memory) | §3.1 (`MemRw64kParams`), §3.2–3.4 (1-tick combinatorial read + rising-edge write-through), §4.1–4.2 (`ReadMemory`/`WriteMemory` `dout` sync), §7.1 |
| **COMP-036** | `io_dot_matrix_16` (16×16 Dot Matrix) | §3.1, §3.2 (`color`, `pinned` stripped per `ARCH-003`), §3.4.A–B, §5.6 (`16×16` `R8_UNORM` VRAM), §7.1–7.2 |
| **COMP-037** | `seq_reg_8` (8-Bit Register) | §3.1, §3.2, §3.4.A–B |
| **COMP-038** | `seq_reg_4` (4-Bit Register) | §3.1, §3.2, §3.4.A–B |
| **COMP-039** | `seq_pc_8` (8-Bit Program Counter) | §3.1, §3.2, §3.4.A–B (combinatorial `cout` + clocked `load`/`inc`) |
| **COMP-040** | `seq_regfile_4x8` (4x8 Register File) | §3.1, §3.2, §3.4.A–B (16-output `OutputNodes::from_16`, clocked write / comb. dual read) |
| **COMP-041** | `seq_ring_4` (4-Phase Ring Counter) | §3.1, §3.2, §3.4.A–B (`Tick(0 → 1)` `t0 = 1`, `halt` freeze) |
| **COMP-042** | `dec_2to4` (2:4 Decoder) | §3.1, §3.2, §3.4.A–B |
| **COMP-043** | `dec_3to8` (3:8 Decoder) | §3.1, §3.2, §3.4.A–B |
| **COMP-044** | `mux_4to1_8` (4:1 MUX 8-Bit) | §3.1, §3.2, §3.4.A–B |
| **COMP-045** | `mux_8to1_1` (8:1 MUX 1-Bit) | §3.1, §3.2, §3.4.A–B |
| **COMP-046** | `io_ascii_input` (ASCII Key Input) | §3.1 (`IoInput8Params` default `65`), §3.2 (`pinned` stripped per `ARCH-003`), §3.3, §3.4.A–B, §6.1–6.4 (`ByteSet = 3`), §7.1 |
| **COMP-047** | `io_const_1` (Constant HIGH `1`) | §3.1, §3.2, §3.4.A–B (`Tick(0 → 1)` `0 -> 1` settling) |
| **STYLE-RS-001** | Zero Runtime Dependencies in `sim-core` | §1.2, §7.1 |
| **STYLE-RS-002** | Minimal FFI Dependencies in `sim-wasm` | §1.2, §7.1 |
| **STYLE-RS-003** | Ubiquitous Semantic Newtypes | §2.1, §2.4, §7.1 |
| **STYLE-RS-004** | Parse, Don't Validate (`ValidatedNetlist`) | §3.3 |
| **STYLE-RS-005** | Exhaustive Pattern Matching | §3.2, §3.3 |
| **STYLE-RS-006** | No Unsafe in Core (`forbid(unsafe_code)`) | §1.2, §2.4, §7.1 |
| **STYLE-RS-007** | Panic-Free Library Code (`deny(unwrap/expect)`) | §1.2, §3.3, §7.1 |
| **STYLE-RS-008** | Rust Formatting & Clippy Cleanliness | §7.1 |
| **STYLE-TS-001** | Strict TypeScript Compiler Configuration | §2.2, §4.1 (`exactOptionalPropertyTypes` safe) |
| **STYLE-TS-002** | Branded Domain Identifiers | §2.1, §2.2 |
| **STYLE-TS-003** | Pure Headless `core/` Boundary | §1.2, §2.2 |
| **STYLE-TS-004** | Unified TS/Svelte Formatting & Linting | §1.2, §2.2 |
| **STYLE-TEST-003** | Frontend Headless Suites (`Vitest`) | §8.2 |
| **STYLE-TEST-004** | Portable Shell Scripts (`./scripts/`) | §1.2, §8.2 |
