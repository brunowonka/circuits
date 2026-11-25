# 004: Rust/Wasm Simulation Engine, FFI Surface & Worker Startup

This decision log records the architectural, FFI, simulation-semantics, Worker-startup, build-pipeline, and UI-telemetry decisions made during Phase 4 while implementing the zero-dependency Rust engine (`crates/sim-core/`), the WebAssembly FFI adapter (`crates/sim-wasm/`), the `WasmSimBackend` Worker swap (`web/src/worker/`), high-MHz+ telemetry/status refinements (`web/src/ui/`), and Phase 4 verification gates (`scripts/`, `web/src/e2e/phase4_sim_t*.test.ts`). Future pixel-producing peripheral screen components (`REQ-REND-004`) remain out of scope.

- **Date**: `2026-11-24`
- **Phases Covered**: Phase 4 (`crates/sim-core/`, `crates/sim-wasm/`, `web/src/worker/`, `web/src/ui/`, `scripts/`, `web/src/e2e/`)
- **Reconciles / Supersedes**: `IPC_PROTOCOL.md §7.1` & `§7.2`; closes Phase 4 follow-ups from [001 §4.2 #4 / §5 #2](./001-svelte-ui-shell.md#42-residual-low-severity-tier-5-caveats) and [002 §3](./002-rendering-engine.md#3-deferred-scope--phase-boundaries)

---

## 1. Specification & FFI Interface Reconciliations (`IPC_PROTOCOL.md §7.1`)

### 1.1 `physicalButtonState` Fence Ownership & Reconciled `WasmSimEngine` FFI
- **Ambiguity**: `IPC_PROTOCOL.md §7.1` previously sketched `load_netlist(&mut self, netlist_json: &str, preserve_state: bool) -> String` and `apply_input_poke` without `held_buttons`, `max_nodes`, or `netlist_generation()`, whereas `§4.2.2`/`§4.2.6` require SPSC `(ringIdx, arenaGen)` fence reconciliation (`ARCH-003`, `IPC-006`).
- **Decision**:
  - `web/src/worker/sim.worker.ts:72, 99-123, 180-192` retains `physicalButtonState` (`Map<ComponentId, PhysicalButtonEntry>`) and `resolveHeldButtons(heldButtons, ringWriteIdxAtSend, fenceArenaGen)` so `crates/sim-core` and `crates/sim-wasm` remain 100% free of `SharedArrayBuffer` / `ringIdx` / `arenaGen` transport state.
  - `crates/sim-wasm/src/lib.rs:46-207` (and `IPC_PROTOCOL.md §7.1:776-850`) standardizes `WasmSimEngine::load_netlist(&mut self, netlist_json: &str, preserve_state: bool, held_buttons_json: &str, max_nodes: u32) -> String`, `reset(&mut self, held_buttons_json: &str) -> String`, and `netlist_generation(&self) -> u32`.
  - `sim.worker.ts:430-438` validates `StepClockEdge.maxActiveTicksBudget` (`Number.isSafeInteger(budgetNum) && budgetNum >= 0`) prior to `pauseImplicitly()`, ensuring invalid `StepClockEdge` args return `INVALID_COMMAND_ARGS` without halting a running simulation.

### 1.2 Two-Stage Error JSON Contract & Transactional `load_netlist` Atomicity
- **Ambiguity**: Direct `serde_json::from_str::<RawNetlistDto>` deserialization would collapse valid JSON containing wrong field types (e.g., `schemaVersion: "1"`, negative `id`, `halfPeriodTicks: 0`) into `NETLIST_JSON_SYNTAX_ERROR`, and partial mutations prior to `node_count <= max_nodes` would corrupt state on failure.
- **Decision**:
  - `crates/sim-wasm/src/dto.rs:18-40, 351-589` parses `netlist_json` in two stages (`serde_json::from_str::<serde_json::Value>` -> structural extraction in exact `mockSimEngine.ts` parity order -> `ValidatedNetlist::try_from`), returning `""` on success or camelCase JSON `WasmCommandErrorDto` (`NETLIST_JSON_SYNTAX_ERROR`, `NETLIST_VALIDATION_ERROR` + `NetlistDiagnosticDto`, `ARENA_CAPACITY_EXCEEDED`, `INVALID_COMMAND_ARGS`) matching `web/src/worker/protocol.ts:66-92`.
  - `WasmSimEngine::load_netlist` (`crates/sim-wasm/src/lib.rs:78-106`) validates `held_buttons_json`, `parse_netlist_json`, and `node_count <= max_nodes` *before* mutating `self.engine` or `self.staging_nodes` (`STYLE-RS-004`, `IPC-005`). On `LoadNetlist` failure with `nextArena`, `sim.worker.ts:354-386` binds `nextArena` unconditionally, preserves the prior valid engine state, publishes it to `nextArena`, and replies `CommandError`.

### 1.3 `wasm-bindgen` `u64` / `bigint` & `u32` Type Contract
- **Decision**: Across `#[wasm_bindgen]` (`crates/sim-wasm/src/lib.rs:122-206`), `component_id` (poke), `ticks` (`advance_ticks`), `max_active_ticks`, and `current_tick()` use `u64` ↔ JS `bigint`; `node_count`, `netlist_generation`, `max_nodes`, `step_clock_edge` outcome codes (`1 | 2 | 3`), and VRAM counts/lengths use `u32` ↔ JS `number`. `usize` is strictly confined to internal Rust indexing and never crosses FFI or `sim-core` domain boundaries (`STYLE-RS-003`).

---

## 2. Simulation Core Semantics (`crates/sim-core/`)

### 2.1 4-Phase Unit-Delay Tick Ordering, Self-Loops, Epoch Rollover & `u64::MAX` Safety
- **Decision**: `SimEngine::step_single_tick` (`crates/sim-core/src/engine.rs:335-390`) executes:
  1. **Phase 1 (Evaluate `T`)**: Evaluate `current_queue` against tick-`T` `node_states`, buffering `(gate_idx, next_level)` in `pending_writes` when `next_level != gate.current_output`; clear `current_queue`.
  2. **Epoch Advance**: Call `advance_epoch(&mut self.scheduled_epoch, &mut self.enqueue_epoch)` (`engine.rs:168-175, 350`) *before* Phases 3–4 so gates evaluated in Phase 1 (e.g., 1-gate `NOT` self-loops) can re-enqueue into `next_queue` for `T + 2` (wrapping `u64::MAX` cleanly via `scheduled_epoch.fill(0); enqueue_epoch = 1`).
  3. **Phase 2 (Advance Tick)**: `current_tick = Tick(current_tick.0.saturating_add(1))`.
  4. **Phase 3 (Clocks at `T + 1`)**: Decrement `ticks_until_next_edge` (`saturating_sub(1)`); on `0`, invert output, reload `half_period.get()`, write `node_states`, and enqueue fanout into `next_queue`.
  5. **Phase 4 (Commit Gate Writes at `T + 1`)**: Commit `pending_writes`, write `node_states`, enqueue fanout into `next_queue`, and swap `current_queue` with `next_queue`.
- **Settling, Pokes & `preserveState` (`engine.rs:241-332, 556-893`, `types.rs:231-424`)**:
  - `ColdReset` / `reset` initializes `Tick(0)` (`io_switch` -> `default_state` with `has_been_actuated = false`; `io_button` -> `High` iff in `held_buttons`; `io_clock` -> `Low`; gates -> `Low`) and enqueues gates where `eval != Low` for `Tick(1)`.
  - `apply_input_poke` updates `out_node` at `current_tick` (0 delay), unconditionally sets `io_switch.has_been_actuated = true`, and enqueues fanout iff `level != prev`.
  - `PreserveState` migrates state strictly by `(ComponentId, ComponentKindId)` (`types.rs:231, 388`), restores surviving `current_output` values onto new `out_node`s *before* gate evaluation (preserving cross-coupled `NAND`/`NOR` latches), clamps `io_clock` countdown to `[1, half_period]`, and re-queues only gates where `eval != current_output`. (`REQ-SIM-001`–`011`, `COMP-001`–`010`, `STYLE-RS-005`, `STYLE-RS-007`)

### 2.2 Idle-Queue Fast-Forward Reconciliation (`SimEngine::clear_idle_queue`)
- **Context**: `prop_preserve_state_identity_reload_invariance` uncovered a divergence on `[StepSingleTick], [], [StepClockEdge(0)]`: `enqueue_fanout` enqueues masked no-op downstream gates into `current_queue`, whereas `PreserveState` (`apply_netlist`) and `MockSimEngine::hasPendingGateChange()` (`web/src/worker/mockSimEngine.ts:640-647`) only treat queues containing an actual `eval != current_output` gate as active.
- **Decision**: Introduce `SimEngine::clear_idle_queue(&mut self) -> bool` (`crates/sim-core/src/engine.rs:539-554`) in both `advance_ticks` (`line 400`) and `step_clock_edge` (`line 448`). When `current_queue` contains no gate with `eval(&node_states) != current_output`, it clears `current_queue` and calls `advance_epoch` (preserving the global invariant `g ∈ current_queue ⇔ scheduled_epoch[g] == enqueue_epoch`) before $O(1)$ clock fast-forwarding (`REQ-SIM-008`, `STYLE-TEST-002`).

---

## 3. Worker Runtime, Startup Hardening & Build Pipeline

### 3.1 Dual Sync-Node / Async-Browser Wasm Startup (`wasmEngine.ts`, `sim.worker.ts`)
- **Ambiguity**: Browser Workers must `await initSimWasm()` asynchronously, whereas Node Vitest (`web/vite.config.ts:22`, `environment: 'node'`, no `@types/node`) runs `InMemoryWorkerTransport` and `createWorkerRuntime(port)` synchronously.
- **Decision**:
  - `web/src/worker/wasmEngine.ts:22-44, 159-278, 371-401` defines `SimBackend` (`WasmSimBackend` and `MockSimBackend`) and `createDefaultSimBackend()`. In Node, `wasmEngine.ts` reads `web/src/wasm-pkg/sim_wasm_bg.wasm` via `globalThis.process.getBuiltinModule?.('node:fs')` (zero static `node:*` imports in Vite browser bundles, zero `@types/node`), caches one compiled `WebAssembly.Module` per process, and instantiates isolated `WasmSimEngine` memory synchronously via `initSync({ module })`. In browsers, it awaits `initSimWasm()`.
  - `WasmSimBackend.copyNodeStatesTo` (`lines 241-252`) and `copyDirtyVramTo` (`lines 254-270`) construct transient `Uint8Array(this.memory.buffer, ptr, ...)` views strictly *after* `sync_node_states_ptr()` / `sync_vram_slice_ptr()` so `WebAssembly.Memory.grow()` cannot detach live views (`IPC-005`).
  - `sim.worker.ts:535-610` attaches `port.addEventListener('message', onPortMessage)` synchronously, buffers pre-ready messages in `pendingMessages` during async init, posts `WorkerReady { protocolVersion: 1, backend: 'wasm-rust' }`, and drains `pendingMessages` FIFO (`IPC-001`, `STYLE-TEST-003`).

### 3.2 Startup Error Lifecycle Hardening (`BUG-1` & `BUG-2`)
- **Context**: Tier 5 adversarial analysis identified two startup-failure defects: (`BUG-1`) `SimulationClient.init()` hung if `sim.worker.ts` emitted `failStartup()` (`CommandError { requestId: null }`) before `WorkerReady`; (`BUG-2`) `WorkspaceLogic.init()` mislabeled non-isolation startup failures as `'CROSS_ORIGIN_ISOLATION_MISSING'` (due to a `type`-only import of `SimulationBridgeError`) and `pollTelemetryNow()` overwrote `workerError` with `null` while `simClient.mode === 'uninitialized'`.
- **Decision**:
  - `web/src/worker/client.ts:222-350` wraps `workerFactory()` / `new Worker(...)` in `try/catch`, settles `readyPromise` on pre-`WorkerReady` `CommandError { requestId: null }` (`lines 276-280`) and unsupported `protocolVersion` (`lines 259-267`), and populates `this._lastError` inside `performInit()`'s `catch` (`lines 341-346`).
  - `web/src/ui/state/workspaceLogic.ts:93, 896-899, 1310-1318` imports `SimulationBridgeError` as a runtime value and preserves `(simClient.lastError ?? workerError)` in `pollTelemetryNow()` while `simClient.mode === 'uninitialized'`.

### 3.3 `scripts/check.sh` Wasm Build Gate & `IPC_PROTOCOL.md §7.2` Path
- **Decision**: `scripts/build-wasm.sh:10-23` guards `command -v wasm-bindgen` and generates gitignored/Biome-ignored bindings at `web/src/wasm-pkg/`; `scripts/check.sh:30-35` runs `"$ROOT_DIR/scripts/build-wasm.sh"` in step `[4/5]` before step `[5/5]` `cd "$ROOT_DIR/web" && npm run check`. `IPC_PROTOCOL.md §7.2:857` updates `'../../pkg/sim_wasm.js'` to `'../wasm-pkg/sim_wasm.js'` (`STYLE-TEST-004`).

### 3.4 `MockSimEngine` Retention, Worker MHz+ Batching & `IPC-004` Closure
- **Decision**:
  - Retain `web/src/worker/mockSimEngine.ts` permanently behind `MockSimBackend` (`sim.worker.ts` defaults to `'wasm-rust'`) for `'degraded-mock'` fallback (`crossOriginIsolated === false` or `Worker` unavailable) and differential parity testing.
  - Increase `runTickSlice` `maxSubBatch` (`sim.worker.ts:280`) from `4096n` to `65536n` (within the `8ms` slice budget) and compute `elapsedWindowMs` using post-loop `endMs = performance.now()` (`line 293`), while preserving the `16ms` paused ring-drain snapshot loop.
  - Close `IPC-004` as `[x]` in `STATUS.md` based on verified `WasmSimEngine` VRAM stub getters (`crates/sim-wasm/src/lib.rs:191-206`), `WasmSimBackend::copyDirtyVramTo` (`wasmEngine.ts:254-270`), `sim.worker.ts:161, 170` `U32_ACTIVE_VRAM_COUNT` publishing, and `arena.test.ts:181-204` 64B VRAM layout/bounds tests (noting active pixel-producing peripherals remain future `REQ-REND-004`).

---

## 4. UI Telemetry, Step Notices & Backend Visibility (`web/src/ui/`)

### 4.1 Non-Error `StepClockEdge` Outcomes in `StatusStrip.svelte` (Designer Decision A)
- **Decision**: Expose `StepClockEdgeResult` (`web/src/worker/client.ts:56-59`) and return `{ stepOutcome, ticksAdvanced }` from `SimulationClient.stepClockEdge` (`lines 556-587`) and `WorkspaceLogic.stepClockEdge` (`workspaceLogic.ts:1991-2020`). Surface `'no_clocks'` (`Edge: no clocks`, tone `'info'`) and `'budget_exhausted'` (`Edge paused (<N>t limit)`, tone `'warn'`) via `workspace.statusNotice` (`role="status"`, `aria-live="polite"`) in `StatusStrip.svelte:67-78` with a `5_000` ms auto-clear timer cleared on user transport/edit/load/dispose actions (`workspaceLogic.ts:662-689`), leaving `.error-banner` (`role="alert"`) strictly for compile/worker errors.

### 4.2 Simulation Backend Visibility (Designer Decision B)
- **Decision**: Expose `SimulationBackend = 'uninitialized' | 'wasm-rust' | 'mock-ts' | 'degraded-mock'` on `SimulationClient.backend` (`client.ts:54, 155-157`), `WorkspaceLogic.simBackend` (`workspaceLogic.ts:1535-1537`), and `WorkspaceStore.simBackend` (`workspace.svelte.ts:293-296`), rendered in `StatusStrip.svelte:21-49, 81` (`Engine: Wasm`, `Engine: TS Mock`, `Engine: Degraded`, `Engine: Init`) without altering wireframe layout dimensions (`validate-wireframes.py` PASS).

### 4.3 `25 MHz` Slider, `GHz` / Compact-Tick Formatting & Startup Transport Guard (Designer Decision C)
- **Decision**:
  - Align `TopBar.svelte:14-15, 38-46, 155-166` to `MAX_TARGET_HZ = 25_000_000` (`max="7.4"`, `step="0.05"`), bump `.speed-readout` to `min-width: 74px` (`line 310`) and `.telemetry-pill` to `min-width: 288px` (`line 320`), and disable `.transport-btn` + `#target-hz-slider` while `workspace.clientMode === 'uninitialized'` (`lines 109, 123, 133, 143, 163`).
  - Add a `GHz` formatting tier (`formatFrequencyHz`, `formatFrequencyMilliHz`) and `formatTickCount` (`< 10^12` comma-formatted, `>= 10^12` compact `T` with exact `toLocaleString('en-US')` in `.telemetry-pill` `title`) in `workspaceLogic.ts:183-233` (`REQ-SIM-009`, `REQ-UI-002`, `IPC-007`).

---

## 5. Verification Scope & Residual Caveats

- **Verified Automated Suite**:
  - Rust (`cargo fmt`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace`, `cargo check -p sim-wasm --target wasm32-unknown-unknown`): `46/46` tests (`35` `sim-core` incl. `proptest` invariants + `11` `sim-wasm` FFI tests).
  - Frontend (`./scripts/check.sh`, `audit-codebase.sh`, `audit-status.sh`, `validate-wireframes.py`, `vite build`): Biome, `svelte-check`, `tsc --noEmit`, `40/40` Vitest files / `607/607` tests (including `web/src/worker/__tests__/wasmEngine.test.ts` and `web/src/e2e/phase4_sim_t1`–`t5` `73/73` tests executing real `sim_wasm_bg.wasm` via `InMemoryWorkerTransport`).
- **Residual Caveat (Live Browser Execution)**: No headless Chromium/Firefox binary is installed in this environment; live browser DOM layout, `<input type="file">`, browser `IndexedDB`, and multi-threaded `new Worker(...)` COOP/COEP isolation remain verified via Node `Vitest`, `vite.config.ts` / `scripts/serve-static.py` COOP/COEP headers, and Vite production bundling (`001 §4.1`, `002 §4`).
