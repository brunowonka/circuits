# Project Roadmap & Execution Plan (`PLAN.md`)

**Companion Documents**:
- [STATUS.md](file:///home/agy/projects/circuits/STATUS.md) — Live requirement implementation checklist (`86` tracked items)
- [REQUIREMENTS.md](file:///home/agy/projects/circuits/REQUIREMENTS.md) | [ARCHITECTURE.md](file:///home/agy/projects/circuits/ARCHITECTURE.md) | [IPC_PROTOCOL.md](file:///home/agy/projects/circuits/IPC_PROTOCOL.md) | [COMPONENTS.md](file:///home/agy/projects/circuits/COMPONENTS.md) | [CODE_STYLE.md](file:///home/agy/projects/circuits/CODE_STYLE.md)

---

## Current Focus

- **Active Phase**: **Phase 1 — UI ↔ Rust Simulation Communication Spec & Workspace Skeleton**
- **Completed in Active Phase**:
  1. Formal UI ↔ Worker IPC & Netlist wire specification finalized in [IPC_PROTOCOL.md](file:///home/agy/projects/circuits/IPC_PROTOCOL.md) (`schemaVersion: 1` flattened JSON netlist, 64B-aligned `SharedArrayBuffer` layout, release-safe `Atomics` SPSC input ring buffer, and Phase 1 mock worker contract).
  2. Repository workspace scaffolded ([Cargo.toml](file:///home/agy/projects/circuits/Cargo.toml), `crates/sim-core`, `crates/sim-wasm`, `web/`, `./scripts/`), local toolchains verified (`rustc 1.100.0`, `cargo`, `clippy`, `rustfmt`, `wasm32-unknown-unknown`, `wasm-bindgen`, `wasm-pack`, `zig cc`, `node v22.23.5`, `npm`, `python3`), Vite + temporary static server ([scripts/serve-static.py](file:///home/agy/projects/circuits/scripts/serve-static.py)) configured with COOP/COEP headers (`ARCH-006`), and `./scripts/build-wasm.sh` + `./scripts/check.sh` + `audit-codebase.sh` verified green (`0` warnings/errors).
- **Next Actionable Step**: Implement Phase 1 Step 3 — `web/src/core/` `FlattenedNetlist` schema types (`REQ-NET-003`) and `web/src/worker/` 64B-aligned `SharedArrayBuffer` arena allocator, `Atomics` SPSC input ring buffer + overflow coalescer, telemetry reader/writer, and deterministic mock simulation worker verified by `Vitest` (`IPC-001`–`IPC-007`, `STYLE-TEST-003`).

---

## Strategic Execution Order

We build **outside-in from a rock-solid boundary contract**:

1. **Phase 1 — Spec UI ↔ Rust Simulation Communication (+ Workspace Skeleton)**
2. **Phase 2 — Build Out the Basic Svelte 5 UI, Catalog & Persistence**
3. **Phase 3 — Build the PixiJS v8 Renderer, Circuit Manipulation & Netlist Compiler**
4. **Phase 4 — Build the Rust/Wasm Simulation Engine & End-to-End Integration**

**Why this sequence works cleanly**: Locking down the JSON netlist schema, Worker control messages, `SharedArrayBuffer` byte offsets, and `Atomics` input ring buffer in Phase 1 (paired with a tiny TypeScript mock Worker responder) lets us build, see, click, and test the entire Svelte UI (Phase 2) and PixiJS schematic editor/renderer (Phase 3) at 60fps before swapping in the real `sim-core` / `sim-wasm` engine in Phase 4.

---

## Detailed Phase Breakdown

### Phase 1: Spec UI ↔ Rust Simulation Communication & Scaffold Workspace
**Objective**: Define every byte and message crossing between the Main Thread, Web Worker, and Rust/Wasm, and stand up the repository skeleton with working toolchains and verification scripts.

#### How to Tackle It
1. **Write [IPC_PROTOCOL.md](file:///home/agy/projects/circuits/IPC_PROTOCOL.md)** *(Completed)* specifying:
   - **Flattened JSON Netlist Schema**: `schemaVersion: 1`, `netlistGeneration`, `nodeCount`, component entries (`id: ComponentId` as monotonic 53-bit safe integer, `typeId`, bus-extensible `inputs` / `outputs: NetlistPinBinding[]`, typed `params` for `defaultState`, `halfPeriodTicks`, etc.).
   - **Worker Control `postMessage` Protocol** (Main → Worker & Worker → Main): `InitArena`, `LoadNetlist`, `Run`, `Pause`, `StepTick`, `StepClockEdge`, `Reset`, `SetTargetHz`, plus error/ready acks.
   - **`SharedArrayBuffer` Arena Memory Layout**:
     - Fixed-aligned `Int32Array` / `Uint32Array` / `BigUint64Array` telemetry & synchronization header (status flags, current tick counter, achieved/target millihertz, arena generation/capacity).
     - Fixed-capacity `Atomics` SPSC ring buffer for interactive input events (`(ComponentId, InputKind, LogicLevel)` with release-safe overflow coalescing).
     - `Uint8Array` `node_states` region (`0..maxNodes`).
     - Extensible peripheral VRAM region table (`offset`, `byteLength`, dirty generation counter) for future matrices/screens.
2. **Verify/Provision Local Toolchains & Scaffold Repo**:
   - Ensure stable Rust (`wasm32-unknown-unknown`), `wasm-bindgen-cli` / `wasm-pack`, and Node.js LTS are configured.
   - Create root `Cargo.toml` (`[workspace]`, strict `[workspace.lints]`), `crates/sim-core`, `crates/sim-wasm`, `web/` (Vite + TS + Svelte 5 + PixiJS v8 + Biome + Vitest), and `./scripts/` (`build-wasm.sh`, `dev.sh`, `check.sh`).
   - Configure Vite COOP/COEP headers (`ARCH-006`) so `crossOriginIsolated === true` in dev and preview.
3. **Implement Shared Protocol Module & Stub Worker (`web/src/worker/`)**:
   - Implement the real `SharedArrayBuffer` allocator, `Atomics` SPSC input queue, and telemetry reader/writer, backed initially by a deterministic mock Worker loop and covered by `Vitest` unit tests.

#### Targeted Requirements
- `ARCH-002`, `ARCH-003`, `ARCH-004`, `ARCH-006`
- `IPC-001` – `IPC-007`
- `REQ-SIM-003`, `REQ-SIM-010` (protocol surface), `REQ-NET-003`, `REQ-COMP-002`, `REQ-COMP-003`
- `STYLE-RS-001` – `003`, `STYLE-RS-006` – `008`, `STYLE-TS-001` – `004`, `STYLE-TEST-003` (IPC tests), `STYLE-TEST-004`

#### Exit Criteria
- `IPC_PROTOCOL.md` reviewed and finalized.
- `./scripts/check.sh` runs `cargo fmt`, `cargo clippy`, `cargo test`, `biome check`, `svelte-check`, `tsc --noEmit`, and `vitest` cleanly with 0 warnings/errors.
- Vitest verifies `SharedArrayBuffer` allocation, telemetry reads, and lock-free `Atomics` ring-buffer enqueue/drain.

---

### Phase 2: Build Out the Basic UI, Component Metadata & Persistence
**Objective**: Build the Svelte 5 application shell, component catalog definitions, transport controls, inspector, and `IndexedDB` + JSON persistence.

#### How to Tackle It
1. **Component Catalog Registry (`web/src/core/catalog/`)**:
   - Define strongly-typed component descriptors for `COMP-001` – `COMP-010` (`typeId`, category, grid size, pin layouts, property schemas, default values).
2. **Svelte 5 Application Shell (`web/src/ui/`)**:
   - **Top Transport & Speed Bar (`REQ-UI-002`)**: Run/Pause toggle, Step 1 Gate Tick, Step Next Clock Edge, Reset, target frequency presets/slider (`1 Hz` – `MHz`), and 60fps reactive telemetry readout wired to the Phase 1 Worker bridge.
   - **Left Searchable Parts Palette (`REQ-UI-001`)**: Grouped by category (*Logic Gates*, *Inputs & Sources*, *Indicators & Displays*, *Custom ICs*) with instant filter search and active part selection.
   - **Right Property Inspector (`REQ-UI-003`)**: Displays/edits common `label` (`REQ-COMP-004`) plus component-specific fields (`defaultState` on `io_switch`, `halfPeriodTicks` on `io_clock`, `color` on `io_led`), and shows selection summary.
   - **Project Manager & Subcircuit Packaging Modals (`REQ-UI-004`, `REQ-NET-004` UI)**: Create, open, rename, duplicate, delete projects, package current circuit as a custom IC, and import/export `.json` bundles.
3. **Browser Storage Layer (`web/src/storage/`)**:
   - Implement dual storage providers for `IndexedDB` and `localStorage` (`REQ-STOR-001`), graceful `QuotaExceededError` (~5MB limit) handling without corrupting prior `localStorage` entries (`REQ-STOR-004`), `localStorage` UI preferences (`REQ-STOR-002`), and self-contained `.json` export/import bundling transitive custom IC dependencies (`REQ-STOR-003`), tested with Vitest (including simulated 5MB quota exhaustion).

#### Targeted Requirements
- `REQ-UI-001` – `REQ-UI-004`
- `REQ-STOR-001` – `REQ-STOR-004`
- `REQ-COMP-001`, `REQ-COMP-004`
- Catalog portion of `COMP-001` – `COMP-010`

#### Exit Criteria
- App launches with full dark-themed hardware CAD layout (toolbar, searchable palette, central viewport mount, inspector, project manager).
- Transport controls send commands to the Worker and display live tick/Hz telemetry.
- Projects and custom IC definitions save/reload across refreshes and round-trip cleanly via `.json` export/import.

---

### Phase 3: Build the PixiJS Renderer, Circuit Manipulation & Netlist Compiler
**Objective**: Implement the pure headless schematic/routing/compilation core and the GPU-accelerated PixiJS v8 interactive schematic canvas.

#### How to Tackle It
1. **Headless Schematic & Compiler Core (`web/src/core/`)**:
   - **Schematic Graph & Undo/Redo (`REQ-EDIT-003`, `REQ-EDIT-008`)**: Immutable/command-driven mutations (`PlaceComponent`, `MoveItems`, `RotateItems`, `AddWire`, `DeleteItems`, `UpdateProperty`) with bounded Undo/Redo stack.
   - **Manhattan Router, T-Junctions & Rubber-Banding (`REQ-EDIT-004` – `006`)**: Grid-snapped orthogonal segment builder, collinear segment normalization, T-junction detection (`degree >= 3`), and orthogonal dogleg stretching when dragging connected components.
   - **Netlist Compiler & Subcircuit Flattener (`REQ-NET-001` – `007`)**: Union-find net extraction into `0..N-1` `NodeId`s, multi-driver contention check (`REQ-NET-002`), zero-simulation schematic `Input`/`Output` port marker resolution (`REQ-NET-007`), and cycle-checked recursive custom IC flattening with monotonic 53-bit instance-path `ComponentId` interning (`REQ-NET-005`, `REQ-NET-006`).
2. **PixiJS v8 WebGL2 Renderer & Viewport Interaction (`web/src/renderer/`)**:
   - **Camera & Grid (`REQ-EDIT-001`, `REQ-REND-005`)**: Cursor-centered zoom, middle-drag / space-drag pan, dynamic dot/line schematic grid, and viewport culling.
   - **Cached Component & Wire Visuals (`ARCH-005`, `REQ-REND-001` – `003`)**: Build white/tintable IEEE gate vectors (`COMP-001` – `006`), tactile button/switch visuals (`COMP-007` – `008`), clock block (`COMP-009`), domed LED + additive glow sprite (`COMP-010`), wires, junction dots, and labels once on edit; update `.tint` from `SharedArrayBuffer` `node_states` every animation frame.
   - **Interactive Tools & Hybrid Hit-Testing (`REQ-EDIT-002`, `REQ-EDIT-007`)**: Ghost preview on placement, click/drag pin-to-pin & pin-to-wire orthogonal wiring, marquee box-selection, inner-actuator click/hold handling on `io_button` and `io_switch` pushing straight into the `Atomics` input queue, and live netlist hot-reload on every schematic edit.

#### Targeted Requirements
- `REQ-EDIT-001` – `REQ-EDIT-008`
- `REQ-NET-001` – `REQ-NET-007`
- `REQ-REND-001` – `REQ-REND-003`, `REQ-REND-005`
- `ARCH-004`, `ARCH-005`
- Render/UX portion of `COMP-001` – `COMP-010`
- `STYLE-TS-002`, `STYLE-TS-003`, `STYLE-TEST-003`

#### Exit Criteria
- Users can place, rotate, wire, box-select, drag (with rubber-banding wires), undo/redo, and package subcircuits smoothly at 60fps.
- Multi-driver shorts and cyclic subcircuits are caught and prevented/flagged cleanly.
- Comprehensive Vitest suite passes for all headless routing, net merging, rubber-banding, flattening, and Undo/Redo edge cases.

---

### Phase 4: Build the Rust/Wasm Simulator & End-to-End Integration
**Objective**: Implement the zero-dependency `sim-core` digital simulation engine and `sim-wasm` Worker adapter, replacing the Phase 1 stub Worker with full MHz-capable hardware simulation.

#### How to Tackle It
1. **Domain Types & `ValidatedNetlist` (`crates/sim-core`)**:
   - Implement `NodeId`, `ComponentId`, `PinIndex`, `Tick`, `HalfPeriodTicks(NonZeroU64)`, `LogicLevel`, `ComponentKind`, and `ValidatedNetlist::try_from(...)` (`STYLE-RS-001` – `007`).
2. **Event-Driven Unit-Delay Engine & Clock Scheduler (`crates/sim-core`)**:
   - Implement double-buffered / min-heap event queue (`1 tick = 1 gate delay`, `REQ-SIM-004` – `006`), initial tick-0 evaluation for inverting gates (`COMP-001`, `COMP-003`, `COMP-005`), native clock scheduling + $O(1)$ idle fast-forwarding (`REQ-SIM-007`, `REQ-SIM-008`), batched `advance_ticks(N)` (`REQ-SIM-009`), single-tick & next-clock-edge stepping (`REQ-SIM-010`), runtime input pokes (`io_button`, `io_switch`), and live hot-reload state migration keyed by `(ComponentId, ComponentKind)` (`REQ-SIM-011`).
3. **Comprehensive Rust Test & `proptest` Suites (`crates/sim-core`)**:
   - Unit tests for all `COMP-001` – `COMP-010` behaviors, cross-coupled `NAND`/`NOR` SR latches, 3-`NOT` ring oscillator waveforms, clock fast-forwarding accuracy, hot-reload state continuity, and `proptest` determinism/batch-splitting invariants (`STYLE-TEST-001`, `STYLE-TEST-002`).
4. **Wasm FFI & Live Worker Integration (`crates/sim-wasm` + `web/src/worker/`)**:
   - Implement `serde_json` netlist ingestion in `sim-wasm`, export linear-memory state views to the Worker, hook up the ~60Hz `SharedArrayBuffer` slice sync + `Atomics` input drain loop, and run end-to-end verification across interactive circuits (gates, switches, buttons, clocks, SR latches, oscillators, subcircuits, LEDs).

#### Targeted Requirements
- `REQ-SIM-001` – `REQ-SIM-011`, `REQ-SYS-001` – `004`
- `ARCH-001`, `ARCH-002`, `ARCH-003`
- `IPC-001`, `IPC-003`, `IPC-005`, `IPC-006`, `IPC-007`
- Simulation portion of `COMP-001` – `COMP-010`
- `STYLE-RS-001` – `008`, `STYLE-TEST-001`, `STYLE-TEST-002`

#### Exit Criteria
- All `86` baseline items (excluding future screen texture `REQ-REND-004` until a screen component is added to `COMPONENTS.md`) are `[x]` verified in [STATUS.md](file:///home/agy/projects/circuits/STATUS.md).
- `./scripts/check.sh` passes 100% of Rust unit + `proptest` tests, Clippy/rustfmt gates, Biome/TypeScript/Svelte checks, and Vitest suites.
