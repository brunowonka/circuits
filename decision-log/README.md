# Decision Log (`decision-log/`)

Central index and phase-by-phase tracker for architectural trade-offs, resolved specification ambiguities, scope boundaries, and cross-phase follow-ups across the **Circuits** repository.

**Companion Documents**:
- [PLAN.md](../PLAN.md) — Active roadmap, milestones, and execution sequence
- [STATUS.md](../STATUS.md) — Live requirement implementation checklist (`86` tracked IDs)
- [ARCHITECTURE.md](../ARCHITECTURE.md) | [IPC_PROTOCOL.md](../IPC_PROTOCOL.md) | [REQUIREMENTS.md](../REQUIREMENTS.md) | [COMPONENTS.md](../COMPONENTS.md) | [CODE_STYLE.md](../CODE_STYLE.md)

---

## 1. Decision Log Index

Decision logs are monotonically numbered (`001`, `002`, `003`, …) in chronological order of creation.

| Log # | Document | Date | Phases Touched | Short Description |
| :---: | :--- | :---: | :---: | :--- |
| `001` | [001: Svelte 5 UI Shell](./001-svelte-ui-shell.md) | `2026-11-22` | Phase 1 – Phase 4 | Scaffolding the Svelte 5 CAD shell, wireframed modals, headless core/compiler, dual browser storage, SAB/mock worker bridge, and `<CanvasPlaceholderList>` viewport swap boundary. |
| `002` | [002: PixiJS v8 Rendering Engine & Canvas Routing](./002-rendering-engine.md) | `2026-11-23` | Phase 3 | Reconciles `1u = 24px` dark-CAD PixiJS tokens, top-left rotation pivots, `compiler.ts` `wireNodes`/contention wires, Manhattan splitting & Z-dogleg rubber-banding contracts, camera/snap/zoom rules, Inspector Mode A2/A3 resolution, single-`rAF` coordination, and Node Vitest verification scope. |
| `003` | [003: Viewport `<PixiCanvas>` Swap, UI Integration & Verification Tooling](./003-viewport-ui-integration.md) | `2026-11-23` | Phase 3 | Documents the `512 MB` `NODE_OPTIONS` heap bump (superseding `002 §4`), `<PixiCanvas>` swap with temporary `CanvasPlaceholderList.svelte` retention until M4 E2E cleanup, and single-`rAF` sync gating / Mode A2 peek isolation. |
| `004` | [004: Rust/Wasm Simulation Engine, FFI Surface & Worker Startup](./004-simulation-engine.md) | `2026-11-24` | Phase 4 | Reconciles `WasmSimEngine` FFI (`IPC_PROTOCOL.md §7.1–7.2`), transactional error/atomicity contracts, 4-phase unit-delay + `clear_idle_queue()` `sim-core` semantics, dual sync-Node/async-Browser Wasm startup (`BUG-1`/`BUG-2`), `scripts/check.sh` Wasm build gate, and high-MHz+ UI telemetry/notice refinements. |

---

## 2. Decision Tracking by Project Phase

### Phase 1 — UI ↔ Simulation Worker IPC & Workspace Skeleton *(Completed)*
- **Netlist & Worker Control Normalization** ([001 §1.1](./001-svelte-ui-shell.md#11-flattenednetlistnetlistgeneration-customsubcircuits-omission-and-loadnetlist-mode-normalization)): Adopted normative `FlattenedNetlist.netlistGeneration` (omitting `customSubcircuits` after flattening) and normalized `'reset' -> 'coldReset'` in `SimulationClient.loadNetlist()`.
- **Frequency Precision & Safe-Integer Guards** ([001 §1.2](./001-svelte-ui-shell.md#12-simulationclientsettargethztargethz-vs-settargetmillihzmillihz--safe-integer-validation)): Standardized `setTargetHz(targetHz)` in Hz alongside `setTargetMilliHz(milliHz)` with finite/safe-integer guards prior to `BigInt` conversion.
- **SAB Arena & `'degraded-mock'` Fallback** ([001 §3](./001-svelte-ui-shell.md#3-workersab-architecture-storage-safety--ui-policies)): Implemented 64B-aligned `SharedArrayBuffer` arena + `Atomics` SPSC ring buffer with graceful fallback to `'degraded-mock'` when `crossOriginIsolated === false`, and `U32_ACTIVE_VRAM_COUNT = 0` until peripheral components land.

### Phase 2 — Svelte 5 UI Shell, Headless Model & Persistence *(Completed)*
- **Quota Recovery & Transitive IC Bundles** ([001 §1.3](./001-svelte-ui-shell.md#13-saveresult-return-vs-thrown-quotaexceededstorageerror--exported-bundle-ic-layout)): Combined atomic `localStorage` rollback with `SaveResult` / `QuotaExceededStorageError` recovery across Save, Rename, Duplicate, and Import; stored transitive custom ICs once at top-level `bundle.customIcs`.
- **Early Subcircuit Port Markers** ([001 §1.4](./001-svelte-ui-shell.md#14-subcircuit-port_input--port_output-markers-exposed-early-in-partspalettesvelte)): Exposed `port_input` and `port_output` in `PartsPalette` and `compileSchematic()` so `PackageIcModal` (`03B`) and recursive IC flattening work end-to-end in Phase 2.
- **Headless Controller + Thin Svelte 5 `$state` Adapter** ([001 §1.5](./001-svelte-ui-shell.md#15-pure-typescript-workspacelogicts-option-a--thin-svelte-5-state-adapter-workspacesveltets)): Isolated reactive/worker/storage orchestration in pure TS `workspaceLogic.ts` (`environment: 'node'` testable) wrapped by a single revision counter in `workspace.svelte.ts` with zero `$effect` calls.
- **Dark Hardware CAD Theme & Wireframe Fidelity** ([001 §1.6](./001-svelte-ui-shell.md#16-dark-hardware-cad-theme-polarity-vs-low-fi-grayscale-svg-wireframes), [001 §1.7](./001-svelte-ui-shell.md#17-exact-3-wireframed-modals-only-no-standalone-settings-or-truth-table-modals), [001 §1.8](./001-svelte-ui-shell.md#18-initial-boot-project-untitled-circuit--default-indexeddb-storage-backend)): Applied dark CAD color tokens over exact 5-region wireframe geometry, restricted dialogs to the 3 wireframed modals (`03A`, `03B`, `03C`), and booted into a clean `'Untitled Circuit'` backed by `'indexeddb'` by default.
- **Plain-Object Stripping & Input Safety Policies** ([001 §3](./001-svelte-ui-shell.md#3-workersab-architecture-storage-safety--ui-policies), [001 §4.1](./001-svelte-ui-shell.md#41-node-vitest-verification-scope-no-live-chromium--playwright-execution)): Stripped Svelte `$state` proxies before `IndexedDB` writes, enforced auto-pause on reset/load, guarded momentary button release and optimistic switch toggles, and verified under Node `Vitest` + static Svelte/TS/wireframe checks.

### Phase 3 — PixiJS v8 Renderer, Interactive Canvas Wiring & Rubber-Banding *(Implemented — Aligned via [002](./002-rendering-engine.md) & [003](./003-viewport-ui-integration.md))*
- **Canvas Swap Boundary**: Replaced `<CanvasPlaceholderList>` inside `web/src/ui/components/SchematicViewport.svelte` with `<PixiCanvas>` (`web/src/renderer/`), retaining floating HUD pills, change-gated structural `syncState` vs. single-`rAF` `updateLiveSignals`, and temporary `CanvasPlaceholderList.svelte` disk retention (deleted in M4 Phase 1) ([001 §2](./001-svelte-ui-shell.md#2-canvas-placeholder-swap-boundary--deferred-phase-3-controls), [002 §1.9](./002-rendering-engine.md#19-single-raf-loop-coordination--race-safe-pixijs-v8-gpu-disposal), [003 §2](./003-viewport-ui-integration.md#2-pixicanvas-swap--temporary-retention-of-canvasplaceholderlistsvelte), [003 §3](./003-viewport-ui-integration.md#3-single-raf-scene-sync-gating--mode-a2-read-only-peek-wiring)).
- **Verification Heap Default**: Bumped `scripts/check.sh` and `DEVELOPMENT.md` `NODE_OPTIONS` default from `256` to `512` MB for `svelte-check` / `pixi.js` `.d.ts` footprint, superseding [002 §4](./002-rendering-engine.md#4-verification-scope--residual-caveats) ([003 §1](./003-viewport-ui-integration.md#1-verification-heap-default-256-mb--512-mb)).
- **Scale, Rotation & Dark-CAD Visual Contract**: Standardized `1u = 24px`, top-left rotated bounding boxes matching `getComponentPinWorldPositions()`, `port_input`/`port_output` tags, and dark-CAD PixiJS hex tokens ([002 §1.1](./002-rendering-engine.md#11-top-left-rotation-pivot--3x2-gate-pin-alignment-catalogts-vs-04-component-catalog-sheetmd), [002 §1.2](./002-rendering-engine.md#12-canonical-1u--24px-world-scale--proportional-geometry-metrics), [002 §1.7](./002-rendering-engine.md#17-port_input--port_output-canvas-vector-visuals--missing-label-indicator), [002 §1.8](./002-rendering-engine.md#18-zero-allocation-optimistic-signal-reads--dark-hardware-cad-renderer-theme)).
- **Headless Routing, Splitting, Rubber-Banding & `wireNodes`**: Defined `CompileSuccess.wireNodes`/`junctionPoints`, `conflictedWireIds`, Manhattan routing, collinear splitting/normalization, Z-dogleg rubber-banding, atomic Undoable commands, and internal wire duplication ([002 §1.3](./002-rendering-engine.md#13-compiler-wirenodes-junction-points--contention-wire-extraction-compilerts), [002 §1.6](./002-rendering-engine.md#16-wire-selection-splitting-collinear-normalization-z-dogleg-rubber-banding--duplicate-wire-closure)).
- **Camera, Snap & Inspector Mode A2/A3 Resolution**: Defined wheel vs. `±25%` zoom, empty/padded `Fit`, preview-only `Snap: OFF`, read-only in-place IC Peek (`Mode A2`), and `Snap Group to Grid` retirement (`Mode A3`) ([002 §1.4](./002-rendering-engine.md#14-snap-1u-vs-snap-off-under-safe-integer-gridx--gridy-idsts), [002 §1.5](./002-rendering-engine.md#15-zoom-step-granularity-ephemeral-pan--fit-padding--empty-canvas-rules), [002 §2.1](./002-rendering-engine.md#21-inspector-mode-a2-read-only-subcircuit-peek--mode-a3-snap-group-to-grid-retirement)).

### Phase 4 — Rust/Wasm Simulation Engine & Browser E2E *(Implemented — Aligned via [004](./004-simulation-engine.md); Live Chromium E2E Deferred)*
- **Reconciled `WasmSimEngine` FFI, `physicalButtonState` & Atomicity** ([004 §1](./004-simulation-engine.md#1-specification--ffi-interface-reconciliations-ipc_protocolmd-71)): Retained SPSC `(ringIdx, arenaGen)` `physicalButtonState` reconciliation in `sim.worker.ts`, standardized `WasmSimEngine::load_netlist` / `reset` / `netlist_generation()` + two-stage transactional error JSON in `crates/sim-wasm/`, and locked `u64`↔`bigint` / `u32`↔`number` FFI types (`IPC_PROTOCOL.md §7.1`).
- **`sim-core` Unit-Delay Engine, `clear_idle_queue()` & `proptest` Invariants** ([004 §2](./004-simulation-engine.md#2-simulation-core-semantics-cratessim-core)): Implemented zero-dependency `crates/sim-core/` (`#![forbid(unsafe_code)]`, 4-phase `step_single_tick()` with epoch rollover, `clear_idle_queue()` $O(1)$ fast-forwarding parity, `(ComponentId, ComponentKindId)` `PreserveState`, and saturating `u64` safety). *(Supersedes Phase 1 skeleton note in [001 §4.2](./001-svelte-ui-shell.md#42-residual-low-severity-tier-5-caveats).)*
- **Dual Sync/Async Worker Startup, Error Hardening (`BUG-1`/`BUG-2`) & Build Gate** ([004 §3](./004-simulation-engine.md#3-worker-runtime-startup-hardening--build-pipeline)): Wired `WasmSimBackend` (`initSync` + `process.getBuiltinModule('node:fs')` in Node; `initSimWasm()` + FIFO message buffering in browser Workers), hardened `SimulationClient`/`WorkspaceLogic` startup fault handling (`BUG-1`/`BUG-2`), gated `scripts/check.sh` on `./scripts/build-wasm.sh` (`IPC_PROTOCOL.md §7.2`), retained `MockSimEngine` for `'degraded-mock'`, and closed `IPC-004` VRAM staging stubs.
- **High-MHz+ Telemetry, `StepClockEdge` Notice & Backend Visibility** ([004 §4](./004-simulation-engine.md#4-ui-telemetry-step-notices--backend-visibility-websrcui)): Exposed `SimulationBackend` + `StatusStrip.svelte` `Engine:` status and non-error `StepClockEdge` `role="status"` notices, raised `TopBar.svelte` slider to `25 MHz` (`max="7.4"`), added `GHz` / compact `>= 10^12` tick formatters, and guarded uninitialized transport controls.
- **Live Browser E2E Verification *(Deferred Optional Follow-Up)*** ([001 §4.1](./001-svelte-ui-shell.md#41-node-vitest-verification-scope-no-live-chromium--playwright-execution), [004 §5](./004-simulation-engine.md#5-verification-scope--residual-caveats)): Phase 4 Rust/Wasm + Node `Vitest` (`InMemoryWorkerTransport` + real `sim_wasm_bg.wasm`) + `vite build` are verified; live Chromium/Playwright browser E2E (`<input type="file">`, browser `IndexedDB`, multi-threaded `Worker` COOP/COEP) remains unexecuted due to no browser binary installed in this environment.

---

## 3. How to Maintain This Decision Log

Follow these conventions whenever a task resolves specification ambiguities, introduces architectural trade-offs, or establishes phase boundaries:

1. **Monotonic Numbering & Simple Titles**:
   - Create a new file in `decision-log/` named `NNN-<short-slug>.md` using strictly increasing 3-digit numbers (`001`, `002`, `003`, …).
   - Give the file a short, simple top-level heading (`# NNN: <Simple Title>`).
   - Never renumber or delete historical logs; if a later milestone revises an earlier choice, record the new decision in the next numbered file and note which prior decision it supersedes.
2. **Task-Focus Opening Paragraph**:
   - Immediately below the `# NNN: <Simple Title>` heading, write a short paragraph describing the main focus and boundaries of the task that produced the decision log.
3. **Structured Decision Entries**:
   - Group decisions clearly (e.g., *Specification & Interface Reconciliations*, *Architectural & UI Choices*, *Deferred Scope / Swap Boundaries*, *Verification Caveats & Follow-Ups*), citing concrete file paths and requirement IDs (`REQ-*`, `ARCH-*`, `IPC-*`, `COMP-*`, `STYLE-*`).
4. **Update This Index (`decision-log/README.md`)**:
   - Append a row to **Section 1 (Decision Log Index)** with the new monotonic number, file link, date, phases touched, and a concise one-sentence description.
   - Link any phase-impacting decisions or follow-ups under the corresponding phase(s) in **Section 2 (Decision Tracking by Project Phase)**.
