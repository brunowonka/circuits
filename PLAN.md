# Project Roadmap & Execution Plan (`PLAN.md`)

**Companion Documents**:
- [STATUS.md](STATUS.md) — Live requirement implementation checklist (`135` tracked items)
- [decision-log/README.md](decision-log/README.md) — Chronological decision log, resolved ambiguities & Phase 3/4/5/7/8/10/11/12/13 follow-ups
- [REQUIREMENTS.md](REQUIREMENTS.md) | [ARCHITECTURE.md](ARCHITECTURE.md) | [IPC_PROTOCOL.md](IPC_PROTOCOL.md) | [COMPONENTS.md](COMPONENTS.md) | [CODE_STYLE.md](CODE_STYLE.md)

---

## Current Focus

- **Active Phase**: **Phase 13 — Simple 8-Bit CPU Curated Sample (`SAMPLE-08`, `REQ-STOR-010`, `decision-log/013`)** *(COMPLETED — Milestones M1–M5 Complete; `135/135` `[x]`, `0` `[~]`, `0` `[ ]`, `8/8` samples `[x]`)*
- **Completed in Active / Recent Slices**:
  1. **Phase 1 Complete (`IPC_PROTOCOL.md`, `web/src/core/netlist.ts`, `web/src/worker/`)**: Finalized [IPC_PROTOCOL.md](IPC_PROTOCOL.md), scaffolded Rust/TS workspaces with COOP/COEP headers (`ARCH-006`), and implemented Phase 1 Step 3 (`protocol.ts`, 64B-aligned `arena.ts` with `Atomics` SPSC input ring + overflow coalescer + 2x SAB growth cutover, deterministic `mockSimEngine.ts`, `sim.worker.ts`, and `SimulationClient` supporting `'worker-sab'` + `'degraded-mock'`).
  2. **Phase 2 + Headless Compiler Core Complete (`web/src/core/`, `web/src/storage/`, `web/src/ui/`)**:
     - Headless catalog & compiler (`catalog.ts` `COMP-001`–`010` + `port_input`/`port_output`, `schematic.ts`, `commands.ts` bounded Undo/Redo preserving `ComponentId`, `compiler.ts` dense `NodeId` & recursive subcircuit flattener + `MULTI_DRIVER_CONTENTION` + 3-color DFS cycle rejection).
     - Historical dual persistence (`indexedDbStore.ts`, `localStorageStore.ts` with atomic rollback & `QuotaExceededStorageError` *(retired in Phase 10; see decision-log/009)*, `preferences.ts`, `bundle.ts` transitive custom IC `.json` export/import, `manager.ts`).
     - Full Svelte 5 dark hardware CAD shell (`tokens.css`, pure TS `workspaceLogic.ts` + thin `$state` `workspace.svelte.ts` adapter, `TopBar.svelte`, `PartsPalette.svelte`, `SchematicViewport.svelte` wrapping `<CanvasPlaceholderList>` at the Phase 3 swap boundary, `PropertyInspector.svelte`, `StatusStrip.svelte`, and wireframed modals `ProjectManagerModal`, `PackageIcModal`, `QuotaExceededModal` *(retired in Phase 10; see decision-log/009)*).
  3. **Verification & Documentation**: Recorded all resolved ambiguities and boundaries in [decision-log/001-svelte-ui-shell.md](decision-log/001-svelte-ui-shell.md) (indexed in [decision-log/README.md](decision-log/README.md)), updated [STATUS.md](STATUS.md) (`21 [x]`, `48 [~]`, `17 [ ]`), and verified `317/317` Vitest tests across `21` files (`98` unit + `219` E2E Tiers 1–5) + `2/2` Rust tests + `vite build` + `audit-codebase.sh` + `audit-status.sh` + `validate-wireframes.py`.
  4. **Phase 3 M0 Alignment Complete (`decision-log/002-rendering-engine.md`, `docs/wireframes/`)**: Installed `web/node_modules` (`npm ci`), authored the Designer Phase 3 visual/interaction addendum ([04-component-catalog-sheet.md](docs/wireframes/04-component-catalog-sheet.md), [05-renderer-theme-and-canvas-spec.md](docs/wireframes/05-renderer-theme-and-canvas-spec.md)), resolved all 12 technical/UX ambiguities in [decision-log/002-rendering-engine.md](decision-log/002-rendering-engine.md), and verified baseline gates (`./scripts/check.sh`, `audit-codebase.sh`, `audit-status.sh`, `validate-wireframes.py`).
  5. **Milestone 3A Complete (`web/src/core/`)**: Implemented `routing.ts` (Manhattan orthogonal router, wire splitting, collinear normalization, ray-degree T-junction detection), `rubberband.ts` (Z-dogleg stretching + rigid internal translation), `compiler.ts` (`wireNodes`, `junctionPoints`, `conflictedWireIds`), and `commands.ts` (`CommitWireRouteCommand`, `MoveWithRubberBandCommand`, `collectInternalWireIds`), verified with headless Vitest unit suites.
  6. **Milestone 3B Complete (`web/src/renderer/`)**: Implemented PixiJS v8 cached-geometry renderer (`theme.ts`, `camera.ts`, `hitTest.ts`, `assets.ts`, `SchematicScene.ts`, `interaction.ts`, `PixiSchematicRenderer.ts`) supporting `1u = 24px` dark-CAD visuals, `COMP-001`–`010` + `port_input`/`port_output` + `custom_*` DIP ICs, zero-alloc `.tint` updates, `±48px` viewport culling, 4-tier zoom LOD, contention overlays, hybrid hit-testing, and Vitest unit suites.
  7. **Milestone 3C Complete (`web/src/ui/`, `scripts/check.sh`, `decision-log/003-viewport-ui-integration.md`, `STATUS.md`)**: Swapped `<CanvasPlaceholderList>` for `<PixiCanvas>` in `SchematicViewport.svelte` (retaining `CanvasPlaceholderList.svelte` on disk for M4 E2E migration per [decision-log/003-viewport-ui-integration.md](decision-log/003-viewport-ui-integration.md)), wired `WorkspaceLogic` / `WorkspaceStore` single-`rAF` `registerFrameHook`, `fitToView`/`f`, `commitWireRoute`, `moveComponentsWithRubberBand`, `selectWire`, internal-wire `duplicateSelected`, and Mode A2 `peekIcStack` (`Inspect Internal Circuit` + read-only subcircuit banner + `Mode A3` retirement in `PropertyInspector.svelte`), bumped `scripts/check.sh` / `DEVELOPMENT.md` `NODE_OPTIONS` to `512` MB, updated [STATUS.md](STATUS.md) (`37 [x]`, `37 [~]`, `12 [ ]`), and verified `391/391` Vitest across `30` files + `2/2` Rust tests + `vite build` + all audit/wireframe gates.
  8. **Milestone M4 Phase 1 Complete (`web/src/e2e/`, `web/src/ui/`, `STATUS.md`, `PLAN.md`)**: Removed obsolete `web/src/ui/components/CanvasPlaceholderList.svelte` (`10` `.svelte` files remaining in `web/src/ui/`, zero importers), passed all E2E Tiers 1–4 (`314/314`) and full `src/e2e` (`335/335` across `9` files), aligned [STATUS.md](STATUS.md) and [PLAN.md](PLAN.md) evidence counts, and verified `507/507` Vitest across `34` files + `85` Biome-checked files + `2/2` Rust tests + `vite build` + all audit/wireframe gates.
  9. **Milestone M4 Phase 2 Complete (`web/src/renderer/`, `web/src/ui/`, `web/src/e2e/tier5_adversarial.test.ts`, `STATUS.md`, `PLAN.md`)**: Remediated all 5 white-box Tier 5 defects (`interaction.ts` multi-button chord cleanup on shared `pointerId`, `SchematicScene.ts` stale `lastValidComponentNodes` contention pin highlighting, `PixiSchematicRenderer.ts` zero-effect `onWindowPointerUp` overlay clear + post-`destroy` `fitToView`/`setZoomPercent` guards + `NaN` `resize` guard + shared `initPromise`, and `PropertyInspector.svelte` `clockValidationErrorState` selection reset), integrated `T5-P3-01`..`T5-P3-10` into `web/src/e2e/tier5_adversarial.test.ts` (`31/31` Tier 5 tests), and verified `520/520` Vitest across `34` files (`345/345` E2E across `9` files) + `85` Biome-checked files + `2/2` Rust tests + `vite build` + all audit/wireframe gates.
  10. **Phase 4 Complete — Milestones 4A–4E (`crates/sim-core/`, `crates/sim-wasm/`, `web/src/worker/`, `web/src/ui/`, `web/src/e2e/phase4_sim_t*.test.ts`, `decision-log/004-simulation-engine.md`, `STATUS.md`, `PLAN.md`)**:
      - `sim-core` (`types.rs`, `netlist.rs`, `engine.rs`): `#![forbid(unsafe_code)]`, `0` runtime deps, 9-variant `NetlistError` + `ValidatedNetlist::try_from`, unit-delay event-driven `SimEngine` (`COMP-001`–`010`, `Tick(0)->Tick(1)` settling, $O(1)$ clock fast-forward + `clear_idle_queue()`, `(ComponentId, ComponentKindId)` `preserveState` migration, `35` tests incl. `6` `proptest` suites).
      - `sim-wasm` (`lib.rs`, `dto.rs`): `WasmSimEngine` two-stage JSON validation, transactional `max_nodes` atomicity, linear-memory `staging_nodes`, VRAM v1 stubs (`11` tests), plus `scripts/build-wasm.sh`/`check.sh` & `IPC_PROTOCOL.md §7.1–7.2` path sync.
      - Worker & UI integration (`wasmEngine.ts`, `sim.worker.ts`, `client.ts`, `TopBar.svelte`, `StatusStrip.svelte`, `workspaceLogic.ts`): sync-Node/async-Browser `WasmSimBackend` (`backend: 'wasm-rust'`), `physicalButtonState` `(ringIdx, arenaGen)` fence reconciliation, growth-safe SAB copy, `65_536n` MHz+ sub-batching, `StepClockEdgeResult` auto-clearing status notice, `Engine:` pill, `25 MHz` slider, `GHz`/compact `>=10^12` tick formatting, and `BUG-1`/`BUG-2` init/error fixes.
      - E2E Tiers 1–5 & Closure: `phase4_sim_t1..t5` (`73` tests across `5` files incl. Wasm vs Mock parity & `WebAssembly.Memory.grow()` SAB sync), [decision-log/004-simulation-engine.md](decision-log/004-simulation-engine.md), [STATUS.md](STATUS.md) (`85 [x]`, `0 [~]`, `1 [ ]`), and full gates (`46/46` Rust, `607/607` Vitest across `40` files, `vite build`, `./scripts/dev.sh --static` COOP/COEP + `.wasm` MIME, `audit-codebase.sh`, `audit-status.sh`, `validate-wireframes.py`).
  11. **Phase 5 Complete — Milestones 5A–5E (`COMP-011`–`COMP-021`)**:
      - **5A (Specs & Wireframes)**: Authored [decision-log/005-component-library-expansion.md](decision-log/005-component-library-expansion.md), updated [COMPONENTS.md](COMPONENTS.md), [REQUIREMENTS.md](REQUIREMENTS.md), and [IPC_PROTOCOL.md](IPC_PROTOCOL.md), and created [06-expanded-component-catalog.md](docs/wireframes/06-expanded-component-catalog.md) + [07-expanded-inspector-and-palette.md](docs/wireframes/07-expanded-inspector-and-palette.md) (`validate-wireframes.py` `PASS`, `47/47` core IDs).
      - **5B (Catalog, Compiler & Storage)**: Extended `web/src/core/{catalog,compiler,netlist,schematic,commands}.ts` (`Sequential` & `Arithmetic` categories, `COMP-011`–`021` footprints/pins, param validation) and `web/src/storage/codec.ts` (`value`, `radix`, `signed`, `activeLow`).
      - **5C (Rust `sim-core`, `sim-wasm` & Worker IPC)**: Implemented multi-pin `EvalUnitRuntime` evaluation & `LoadMode::PreserveState` for `COMP-011`–`021` + `InputKind::ByteSet` in `crates/sim-core/src/{types,netlist,engine}.rs`, updated `crates/sim-wasm/src/{dto,lib}.rs`, rebuilt Wasm (`./scripts/build-wasm.sh`), and synced `web/src/worker/{protocol,arena,wasmEngine,sim.worker,client,mockSimEngine}.ts` (`parity.test.ts`).
      - **5D (PixiJS v8 Renderer & Svelte 5 UI)**: Added cached geometry, additive 7-seg & RGB332 halos, dirty-checked byte readouts, dual `▲`/`▼` hit-zones (`web/src/renderer/{theme,assets,hitTest,interaction,SchematicScene,PixiSchematicRenderer}.ts`), and expanded palette/inspector controls (`PartsPalette.svelte`, `PropertyInspector.svelte`, `inspectorHelpers.ts`, `workspaceLogic.ts`).
      - **5E (E2E Tiers 1–5, Adversarial Hardening & Closure)**: Verified `web/src/e2e/phase5_t{1..5}_*.test.ts` (`148/148` Phase 5 E2E tests), resolved `BUG-M4-01..07`, updated [STATUS.md](STATUS.md) (`96/97 [x]`, `COMP-*` `21/21`), and passed all verification gates (`59/59` Rust tests, `776/776` web tests across `47` files, `vite build` `922` modules, `audit-codebase.sh`, `audit-status.sh`, `validate-wireframes.py`).
  12. **Phase 6 Complete — Milestones M1–M5 (`REQ-SIM-007`, `REQ-SIM-011`, `REQ-EDIT-009`, `COMP-009`)**:
      - **M1 (Specs, Decision Log & Wireframes)**: Encoded global `Tick(0)` `io_clock` synchronization contracts (`A1–A3`) and zero-simulation `anno_box`/`anno_label` specifications (`B1–B6`, `REQ-EDIT-009`) in [decision-log/006-clock-sync-and-visual-annotations.md](decision-log/006-clock-sync-and-visual-annotations.md), [REQUIREMENTS.md](REQUIREMENTS.md), [IPC_PROTOCOL.md](IPC_PROTOCOL.md), [COMPONENTS.md](COMPONENTS.md), and [docs/wireframes/08-visual-annotations.md](docs/wireframes/08-visual-annotations.md).
      - **M2 (Clock Sync Engine & Worker Parity)**: Synchronized un-migrated `io_clock` instances to global `Tick(0)` phase (`(T / H) % 2`, `H - (T % H)`) in `crates/sim-core/src/engine.rs`, `NaiveOracle` (`engine_proptest.rs`), and `web/src/worker/mockSimEngine.ts` while preserving surviving clock `halfPeriodTicks` clamping, and rebuilt `web/src/wasm-pkg/` (`./scripts/build-wasm.sh`).
      - **M3 (Visual Annotations Core & Storage)**: Added `AnnotationTypeId` (`anno_box`, `anno_label`), `ANNOTATION_CATALOG`, `isAnnotationTypeId`, `ComponentParams` (`width`, `height`, `lineStyle`, `fontSize`), `RotateComponentsCommand` `0°` lock, resize/props Undo/Redo, `compileSchematic` exclusion (`web/src/core/`), and `schemaVersion: 1` validation (`web/src/storage/codec.ts`).
      - **M4 (Visual Annotations Renderer & UI)**: Added `annotationBackLayer` before `wireLayer` (`SchematicScene.ts`), `anno_label` in `labelLayer`, hollow-interior perimeter/header hit-testing & marquee, 4-corner `anno_box` resize handles (`bounds.ts`, `hitTest.ts`, `interaction.ts`), `'Annotations'` palette category, contextual Inspector controls (`PartsPalette.svelte`, `PropertyInspector.svelte`, `PixiCanvas.svelte`), and `workspaceLogic.updateComponentProps` no-op/`rotation` guard fix.
      - **M5 (E2E Tiers 1–5 & Closure)**: Verified `59/59` Phase 6 E2E tests across `5` files (`web/src/e2e/phase6_t1..t5_*.test.ts`, incl. `9/9` Tier 5 adversarial tests in `phase6_t5_adversarial.test.ts`), `854/854` total Vitest tests across `52` files, `64/64` Rust tests (`49` `sim-core` + `15` `sim-wasm`), updated [STATUS.md](STATUS.md) (`97/98 [x]`, `REQ-EDIT-009` `[x]`), and marked **Phase 6 Complete**.
  13. **Phase 7 Complete — Milestones M1–M4 & E2E Track (`decision-log/007-sample-project-picker.md`, `web/src/storage/`, `web/src/ui/`, `web/public/samples/`, `web/src/e2e/phase7_t*.test.ts`)**:
      - **M1 (Specs, Decision Log, Per-Sample Docs & Wireframes)**: Locked 13 product, UX, persistence, and digital-logic decisions in [decision-log/007-sample-project-picker.md](decision-log/007-sample-project-picker.md) (indexed in [decision-log/README.md](decision-log/README.md)), added `REQ-UI-005`, `REQ-STOR-005`, and `REQ-STOR-006` to [REQUIREMENTS.md](REQUIREMENTS.md), authored [docs/samples/README.md](docs/samples/README.md) + all 4 per-sample specs (`8-bit-adder-with-gates`, `8-bit-counter-with-gates`, `flip-flops-with-gates`, `7-segment-encoder`), and authored [docs/wireframes/09-sample-project-picker.md](docs/wireframes/09-sample-project-picker.md) + `docs/wireframes/assets/09-sample-project-picker.svg` (`validate-wireframes.py` PASS).
      - **M2 (Sample Loader & Tabbed Project Manager UI)**: Implemented `web/src/storage/sampleCatalog.ts` (`SampleManifestV1`, `resolvePublicAssetUrl`, `parseSampleManifest`, `createSampleCatalogService`, URL traversal/scheme guards, `sampleCatalog.test.ts`), extended `WorkspaceLogic`/`WorkspaceStore` (`fetchFn`, `AbortController`, `sessionEpoch`, `PendingUnsavedAction` `'load-sample'`, `isResolvingUnsavedAction`, clean in-memory bundle load, `fitToView()`), and updated `ProjectManagerModal.svelte` + `modalFocus.ts` with WAI-ARIA `tablist` (`Saved Projects` | `Sample Projects`), arrow/Home/End navigation, sidebar hiding, and loading/empty/error-retry states (`workspaceLogic.test.ts`, `modalFocus.test.ts`).
      - **M3 (Static Sample Manifest & Four Curated Sample Circuits)**: Shipped `web/public/samples/manifest.json` and all 4 `ProjectBundleV1` circuits (`8-bit-adder-with-gates.json`, `8-bit-counter-with-gates.json`, `flip-flops-with-gates.json`, `7-segment-encoder.json`) with `anno_box`/`anno_label` organizational annotations, clean `compileSchematic` output, Vite build copying (`web/dist/samples/`), and `scripts/serve-static.py` `application/json` + COOP/COEP serving.
      - **E2E & M4 (Tiers 1–5 E2E Verification, Adversarial Hardening & Gate Closure)**: Passed `105/105` Phase 7 E2E tests across `5` files (`phase7_t1_features.test.ts` `35`, `phase7_t2_boundaries.test.ts` `35`, `phase7_t3_pairwise.test.ts` `14`, `phase7_t4_scenarios.test.ts` `7`, `phase7_t5_adversarial.test.ts` `14`), resolved 4 Tier 5 modal/async-token concurrency bugs across `workspaceLogic.ts`/`workspace.svelte.ts`/`ProjectManagerModal.svelte`, updated [STATUS.md](STATUS.md) (`100/101` `[x]`, `REQ-UI-005`, `REQ-STOR-005`, `REQ-STOR-006`, `SAMPLE-01`–`SAMPLE-04` `[x]`), and passed full workspace gates (`58/58` Vitest files / `974/974` tests, `64/64` Rust tests, `114` Biome files, `svelte-check`/`tsc` `0` errors, `vite build`, `audit-status.sh`, `validate-wireframes.py`).
  14. **Phase 8 Complete — Milestones M1–M5 (`COMP-022`–`036`, `REQ-REND-004`, `REQ-UI-006`, `REQ-STOR-007`, `IPC-004`)**:
      - **M1 (Specs, Decision Log `008`, IPC & Wireframes)**: Authored [decision-log/008-component-library-expansion-and-samples.md](decision-log/008-component-library-expansion-and-samples.md) (indexed in [decision-log/README.md](decision-log/README.md)), updated [IPC_PROTOCOL.md](IPC_PROTOCOL.md), [COMPONENTS.md](COMPONENTS.md), and [REQUIREMENTS.md](REQUIREMENTS.md), and authored wireframes [10-component-library-expansion-2.md](docs/wireframes/10-component-library-expansion-2.md), [11-memory-detail-modal.md](docs/wireframes/11-memory-detail-modal.md), and [12-expanded-palette-and-inspector-2.md](docs/wireframes/12-expanded-palette-and-inspector-2.md) (`validate-wireframes.py` `48/48` PASS).
      - **M2 (Headless Core Catalog, Compiler & Compact Memory Storage)**: Expanded `web/src/core/catalog.ts` to `10` ordered categories with `COMP-022`–`036`, added `web/src/core/memory.ts` (RFC 4648 base64 sparse chunks), enforced `{ requireOrdered: true }` in `compiler.ts`/`codec.ts`/`workspaceLogic.ts` (`BUG-T5-02`), and added unit tests (`catalog.test.ts`, `memory.test.ts`, `compiler.test.ts`, `codec.test.ts`).
      - **M3 (Rust `sim-core`, `sim-wasm` FFI & Worker VRAM / Memory RPC)**: Enlarged `OutputNodes` to `12` (`types.rs`), implemented `COMP-022`–`036` + VRAM dirty tracking + `read_memory_slice`/`write_memory_slice` (`netlist.rs`, `engine.rs`, `sim-wasm`), rebuilt Wasm, added `nextArena` VRAM growth + `ReadMemory`/`WriteMemory` RPCs + `vramDirtyGensByComponentId`/`mockVramDirtyGenByComponentId` `preserveState` retention (`BUG-T5-01`), and verified `MockSimEngine` parity (`77/77` Rust, `parity.test.ts`).
      - **M4 (PixiJS v8 Renderer, Nearest-Neighbor VRAM & Memory Detail Modal)**: Added cached symbols for `COMP-022`–`036`, `io_dot_matrix_16` `BufferImageSource` (`scaleMode: 'nearest'`, reusable staging `Uint8Array`, **REQ-REND-004**), `io_ascii_display` (`25×1` VRAM), `mem_rw_64k` (`RAM`/`ROM` badge + double-click trigger), `PropertyInspector.svelte` ALU truth table, `activePeekIc` isolation (`BUG-T5-03`), and **Modal D (`MemoryDetailModal.svelte`, `REQ-UI-006`)** with `4,096`-row virtualized `4×32-bit` table, `BE`/`LE` toggle, inline hex/ASCII edit, ROM lock, and `sessionEpoch`/`lastLoadedSessionEpoch`/edit-state guards (`BUG-T5-04`).
      - **M5 (E2E Tiers 1–5, Tier 5 Adversarial Hardening & Tech Lead Sign-Off)**: Passed `230/230` Phase 8 E2E tests (`phase8_t1..t5_*.test.ts`), `1,250/1,250` Vitest across `65` files, `77/77` Rust tests, `124` Biome files, `svelte-check`/`tsc` (`0` errors), `vite build` (`928` modules), `audit-codebase.sh` (`0` violations), and `validate-wireframes.py` (`48/48` PASS); transitioned all 18 Phase 8 items to `[x]` in [STATUS.md](STATUS.md) (`118/119 [x]`).
  15. **Phase 9 Complete — Milestones M1–M3 & Final Closeout (`SAMPLE-05`, `SAMPLE-06`, `REQ-STOR-008`)**:
      - **M1 (Pre-Condition Gate & Per-Sample Specs)**: Confirmed `118/119 [x]` Phase 8 exit gate, authored [docs/samples/hello-world-memory-display.md](docs/samples/hello-world-memory-display.md) (`SAMPLE-05`) and [docs/samples/dot-matrix-switch-scanner.md](docs/samples/dot-matrix-switch-scanner.md) (`SAMPLE-06`), and updated [docs/samples/README.md](docs/samples/README.md) (`SAMPLE-01`–`SAMPLE-06`).
      - **M2 (Curated Sample Circuits & Manifest)**: Shipped `web/public/samples/hello-world-memory-display.json` (`13` components, `54` wires, `mem_rw_64k` ROM `"Hello World     \xFF"` -> `io_ascii_display` + `gate_and_8` reset), `web/public/samples/dot-matrix-switch-scanner.json` (`360` components incl. `256 × io_switch` `16×16` grid + `85 × mux_4to1_1` `256:1` tree -> `io_dot_matrix_16`, `1,780` wires), and updated `web/public/samples/manifest.json` (`6` entries).
      - **M3 (E2E Verification, Performance Optimization & Final Sign-Off)**: Added `web/src/e2e/phase9_samples.test.ts` (`6/6`: `T1-P9-01`, `T2-P9-02`, `T3-P9-03`, `T2-P9-04`, `T4-P9-05`, `T3-P9-06`) and updated `phase7_t1..t5`, `sampleCatalog.test.ts`, and `tier1`/`tier4` E2E checks; applied non-weakening `O(W log W)` compiler/routing (`compiler.ts`, `routing.ts`), `SchematicScene.ts` pooling/`syncState` short-circuit/`clearRendererAssetListeners`, `hitTest.ts` Step 1 AABB pre-filter, and `getCustomIcRegistry()` memoization; passed Tech Lead Final Sign-Off Audit (`77/77` Rust, `1,259/1,259` Vitest across `66` files, `125` Biome files, `0` `svelte-check`/`tsc` errors, `vite build` `928` modules, `audit-codebase.sh` `0` violations, `validate-wireframes.py` `48/48` PASS) and transitioned `REQ-STOR-008`, `SAMPLE-05`, and `SAMPLE-06` to `[x]` in [STATUS.md](STATUS.md) (`119/119 [x]`, `audit-status.sh` 100% parity).
  16. **Phase 10 Complete — Milestones M0–M6 & Tech Lead M6 Sign-Off (`decision-log/009-storage-zoom-pinning-placement-and-alu-sample.md`)**:
      - **M0 (Specs, Decision Log `009` & Wireframes)**: Authored [decision-log/009-storage-zoom-pinning-placement-and-alu-sample.md](decision-log/009-storage-zoom-pinning-placement-and-alu-sample.md) (indexed in [decision-log/README.md](decision-log/README.md)); updated [REQUIREMENTS.md](REQUIREMENTS.md) (permanently retiring ID `004`, updating `REQ-STOR-001..003/005`, `REQ-EDIT-001/003/005/006/007`, `REQ-REND-005`, `REQ-UI-003/004`, adding `REQ-REND-006` & `REQ-STOR-009`), [COMPONENTS.md](COMPONENTS.md), [ARCHITECTURE.md](ARCHITECTURE.md), [CODE_STYLE.md](CODE_STYLE.md), `docs/samples/`, and `docs/wireframes/` (`13-zoom-pinned-io-components.{md,svg}`, `validate-wireframes.py` `49/49` PASS).
      - **M1 (`IndexedDB`-Only Persistence — R1)**: Deleted `localStorageStore.ts` (+ `.test.ts`), `QuotaExceededModal.svelte`, `StorageBackend`, `QuotaExceededStorageError`, and `defaultBackend` UI/storage switches; simplified `ProjectStorageService` (`manager.ts`) to `IndexedDB`-only and retained `PreferencesStore` (`circuits:ui-preferences:v1`) strictly for UI prefs.
      - **M2 (Non-Connecting Drop & Duplicate — R4)**: Added `PlacedComponent.isolatedPins` (`core/schematic.ts`, `storage/codec.ts`) on `placeComponent` and `duplicateSelected` (`wireIds: []` when `selectedComponentIds.length > 0`), isolated overlapping pins in `compileSchematic()` & `computeRubberBandPlan()`, and preserved drag-over-wires auto-connect (`MoveWithRubberBandCommand` / `MoveComponentsCommand` + `CommitWireRouteCommand` endpoint clearing with Undo/Redo).
      - **M3 (Extended Zoom `1%–400%` & Grid LOD — R2)**: Lowered `MIN_CAMERA_ZOOM`, `FIT_MIN_ZOOM`, `MIN_ZOOM_PERCENT`, and `MIN_CAMERA_ZOOM_PERCENT` to `1%` (`0.01`), added adaptive `ZOOM_STOPS` + `stepZoomPercent` (`preferences.ts`), and added $O(1)$-bounded `5u/25u/125u` `computeGridLod` scaling (`SchematicScene.ts`).
      - **M4 (Zoom-Pinned Interactive IO & `SAMPLE-06` Pinning — R3)**: Added `PINNABLE_IO_TYPE_IDS` (`9` `io_*` primitives, `io_clock` excluded), `ComponentParams.pinned?: boolean` (stripped before `FlattenedNetlist`), Inspector toggle (disabled in `activePeekIc`), `overlayLayer.pinnedLayer` upright `100%`-scale floating cards (`0x1c2128` backdrop, `0x010409` skirt, `0x93c5fd`/`#3b82f6` border, omitted wires/stubs/pin-labels), expanded viewport culling (`bounds.ts`), reverse-painter `worldToPinnedLocal` hitboxes (`hitTest.ts`, `interaction.ts`), and `pinned: true` on `256 × io_switch` + `1 × io_dot_matrix_16` in `dot-matrix-switch-scanner.json`.
      - **M5 (`SAMPLE-07` Simple 8-Bit ALU & E2E Coverage — R5)**: Shipped `web/public/samples/simple-8-bit-alu.json` + `manifest.json` (#7), updated `sampleFixtures.ts` and `6 -> 7` sample assertions (`sampleCatalog.test.ts`, `phase7_t1..t5_*.test.ts`, `phase9_samples.test.ts`), and added `web/src/e2e/phase10_r1_r5.test.ts` (E2E file cap `39 -> 40` in `tier1_features.test.ts` & `tier4_scenarios.test.ts`).
      - **M6 (Tech Lead Audit & PM Closure)**: Passed `audit-codebase.sh` (`0` violations), `./scripts/check.sh` (`77/77` Rust tests, `1,292/1,292` Vitest across `66` files incl. `40` E2E files & `phase10_r1_r5.test.ts`, `123` Biome files, `0` `svelte-check`/`tsc` errors), `npm --prefix web run build` (`925` Vite modules), `validate-wireframes.py` (`49/49` PASS), and `audit-status.sh` (`120/120 [x]`, `0 [~]`, `0 [ ]`); Tech Lead M6 Audit verdict **`PASS WITH MINORS`** (`0` blockers, `0` majors, `3` benign minors) recorded in [STATUS.md](STATUS.md).
  17. **Phase 10 Follow-Up Complete — Milestones M1–M6 & PM Closure M6.5 (`decision-log/010-pinned-hud-global-toggle-and-sample-layout.md`)**:
      - **M1 / Track A1 (PM)**: Authored [decision-log/010](decision-log/010-pinned-hud-global-toggle-and-sample-layout.md) (superseding `009 §3.3/§3.4/§5.1`) and synced [decision-log/README.md](decision-log/README.md), [REQUIREMENTS.md](REQUIREMENTS.md), [COMPONENTS.md](COMPONENTS.md), [ARCHITECTURE.md](ARCHITECTURE.md), [PLAN.md](PLAN.md), [STATUS.md](STATUS.md), and `docs/samples/{README,dot-matrix-switch-scanner,simple-8-bit-alu}.md`.
      - **M2 / Track A2 (Designer)**: Updated `docs/wireframes/{README,01-workspace-shell,05-renderer-theme-and-canvas-spec,13-zoom-pinned-io-components}.{md,svg}` (`validate-wireframes.py`: `14` specs, `13` SVGs, `87` IDs, `49/49` core coverage — PASS).
      - **M3 / Track B1 (Storage + UI/State)**: Added `UIPreferences.pinnedEnabled` (`default: true`, backward-compatible `parseUIPreferences()`), non-destructive `togglePinnedEnabled()` + `P` shortcut (`workspaceLogic.ts`, `workspace.svelte.ts`), adjacent `.pinned-pill` + dynamic `hudTopInset` (`SchematicViewport.svelte`, `PixiCanvas.svelte`), and `PINNED HUD DISPLAY` / `Pin to corner HUD` Inspector copy (`PropertyInspector.svelte`).
      - **M4 / Track B2 (Renderer)**: Replaced `overlayLayer.pinnedLayer` with screen-space `pinnedHudLayer` (`stage.children[2]`), pure `computePinnedHudLayout` & `hitTestPinnedHudPoint` (`bounds.ts`, `hitTest.ts`), `16px` label reserve, shared `BufferImageSource` + `Texture` on `io_dot_matrix_16`, `updateLiveSignals()` off-screen culling exemption (`!worldVisible && !hudVisible`), and screen-first pointer routing (`interaction.ts`, `PixiSchematicRenderer.ts`).
      - **M5 / Track B3 (Curated Samples)**: Restricted `dot-matrix-switch-scanner.json` pinning solely to `io_dot_matrix_16` (`id: 366`; `256 × io_switch` unpinned) and shifted `simple-8-bit-alu.json` status LEDs to `(32, 19/23/27/31)` with `anno_box id: 3` `height: 30` and descending zero-crossing channels `x = 30, 29, 28, 27`.
      - **M6 & M6.5 (Integration, E2E & PM Closure)**: Updated `tier5_adversarial.test.ts` (`T5-P3-03`) & `phase10_r1_r5.test.ts` (`P10-R3-02..04`, `P10-R5-01`), verified `./scripts/check.sh` (`77/77` Rust, `66/66` Vitest / `1,294/1,294` tests, `123` Biome files, `0` `svelte-check`/`tsc` errors), `npm --prefix web run build` (`925` modules), `validate-wireframes.py` (`49/49` PASS), and `audit-status.sh` (`120/120 [x]`, `0 [~]`, `0 [ ]`, `7/7` samples `[x]`), and closed Phase 10 Follow-Up M1–M6 in [PLAN.md](PLAN.md).
  18. **Phase 11 Complete — Milestones M1–M5, E2E Track, Tech Lead Final Audit & PM Closure (`decision-log/011-multiline-note-elements.md`, `REQ-EDIT-010`, `REQ-UI-007`, `REQ-STOR-009`, `SAMPLE-07`)**:
      - **M1 (Specs, Wireframes & Decision Log `011`)**: Locked non-simulation `AnnotationTypeId` (`anno_note`, `anno_inline_note`), plain-text `comp.label` vs `comp.params.text` (`<= 16_384` chars), layer/priority placement, `NoteEditorModal.svelte` (Modal E), and `SAMPLE-07` consolidation in [decision-log/011-multiline-note-elements.md](decision-log/011-multiline-note-elements.md), [REQUIREMENTS.md](REQUIREMENTS.md), [COMPONENTS.md](COMPONENTS.md) §8, [docs/samples/simple-8-bit-alu.md](docs/samples/simple-8-bit-alu.md), and [14-multiline-notes.md](docs/wireframes/14-multiline-notes.md).
      - **E2E Track & M2–M4 (Core, Storage, Renderer, UI & Sample)**: Implemented `anno_note` / `anno_inline_note` catalog/commands/compiler stripping & `codec.ts` `schemaVersion: 1` validation (`42` catalog items), migrated `web/public/samples/simple-8-bit-alu.json` (`id: 4` `18 × 10` `anno_inline_note`), built PixiJS v8 `componentLayer` Priority `3` `anno_note` + `annotationBackLayer` wrapped/clipped `anno_inline_note` with deterministic GPU cleanup (`ARCH-005`), 4-corner resize, hollow-interior marquee, and `open-note-editor` double-click (editable + Peek read-only), shipped focus-trapped plain-text `NoteEditorModal.svelte` + Inspector/Palette integration, and verified `web/src/e2e/phase11_multiline_notes.test.ts` (`78/78`).
      - **M5 (Tech Lead Final Audit & PM Closure)**: Passed Tech Lead Final Audit (**`PASS WITH MINORS`**, `0` blockers, `0` majors, `2` minors; Minor #1 resolved in `decision-log/011` §6 & `STATUS.md` `STYLE-TEST-003`), `./scripts/check.sh` (`77/77` Rust, `1,383/1,383` Vitest across `67` files incl. `41` E2E files, `125` Biome files, `0` `svelte-check`/`tsc` errors), `npm --prefix web run build` (`927` modules), `validate-wireframes.py` (`49/49` PASS), `audit-codebase.sh` (`0` violations), and `audit-status.sh` (`122/122` `[x]`, `0` `[~]`, `0` `[ ]`, `7/7` samples `[x]`).
  19. **Phase 12 Complete — Milestones M1–M6 & Tech Lead Final Audit (`decision-log/012-cpu-components-library-and-ram-timing.md`, `COMP-035`, `COMP-037`–`COMP-047`, `REQ-NET-008`, `REQ-REND-006`, `REQ-STOR-008`, `SAMPLE-05`)**:
      - **M1 (PM Specs, Decision Log `012` & Designer Wireframes)**: Authored [decision-log/012-cpu-components-library-and-ram-timing.md](decision-log/012-cpu-components-library-and-ram-timing.md), updated [decision-log/README.md](decision-log/README.md), [COMPONENTS.md](COMPONENTS.md), [REQUIREMENTS.md](REQUIREMENTS.md), [IPC_PROTOCOL.md](IPC_PROTOCOL.md), [PLAN.md](PLAN.md), and [STATUS.md](STATUS.md); authored [15-cpu-components-library-and-tunnels.md](docs/wireframes/15-cpu-components-library-and-tunnels.md) + SVG and updated [13-zoom-pinned-io-components.md](docs/wireframes/13-zoom-pinned-io-components.md) & [docs/wireframes/README.md](docs/wireframes/README.md) (`validate-wireframes.py`: `16` specs, `15` SVGs, `101` IDs, `49/49` PASS).
      - **M2 (Headless Core & Storage)**: Implemented `COMP-037`–`047`, `TUNNEL_CATALOG`, `TunnelTypeId`/`isTunnelTypeId`, `PINNABLE_IO_TYPE_IDS` (`9 -> 10`), `anno_tunnel` `0°–270°` rotation & `isolatedPins`, scope-isolated trimmed case-sensitive label unioning & `ARCH-003` stripping in `compileScope`, and `codec.ts` validation (`web/src/core/*.test.ts`, `web/src/storage/codec.test.ts` PASS).
      - **M3 (Rust Engine, Wasm & Worker)**: Enlarged `MAX_COMPONENT_OUTPUTS = 16` (`OutputNodes::from_16`), implemented `COMP-037`–`047` (`IoAsciiInput` default `65`), switched `COMP-035` (`mem_rw_64k`) to `1-tick` combinatorial read + rising-edge write-through + `WriteMemory` `dout` enqueue + `a0..a15`/`clk` fanout, rebuilt Wasm (`./scripts/build-wasm.sh`), and verified `MockSimEngine` parity (`crates/sim-core/tests/*`, `crates/sim-wasm/tests/wasm_ffi.rs`, `web/src/worker/__tests__/*.test.ts` PASS).
      - **M4 (PixiJS v8 Renderer & Svelte 5 UI)**: Implemented cached symbols, reverse-tapered decoders, `anno_tunnel` net-tag + warning pill, dirty-checked live readouts, `io_ascii_input` world & HUD `ascii-capture` actuator + focus ring, `PINNED_DISPLAY_SPECS.io_ascii_input`, `WorkspaceLogic` `armedAsciiInputId` capture/disarm lifecycle, `65` default-byte fallbacks, and Inspector/Palette UI (`web/src/renderer/*.test.ts`, `web/src/ui/state/workspaceLogic.test.ts` PASS).
      - **M5 (`SAMPLE-05` Rework & E2E Suites)**: Reworked `web/public/samples/hello-world-memory-display.json` and [docs/samples/hello-world-memory-display.md](docs/samples/hello-world-memory-display.md) to `5` active primitives (`"Hello World     \x00\xFF"`, no `gate_not`), updated Phase 8/9/10 & Tier 1/2 suites, and added `web/src/e2e/phase12_cpu_components.test.ts` (`10/10` PASS; `phase9_samples.test.ts` `8/8` PASS).
      - **M6 (Tech Lead Audit & PM Closure)**: Passed Tech Lead Final Audit (**`PASS`**, `0` blockers, `0` majors, `0` minors), `audit-codebase.sh` (`0` violations), `./scripts/check.sh` (`85/85` Rust tests, `68/68` Vitest files / `1,405/1,405` tests, Biome/svelte-check/tsc `0` errors), `validate-wireframes.py` (`16` specs/`15` SVGs PASS), and `audit-status.sh` (`134/134` `[x]`, `0` `[~]`, `0` `[ ]`, `7/7` samples `[x]`).
  20. **Phase 13 Complete — Milestones M1–M5 (`decision-log/013-cpu-sample-circuit.md`, `SAMPLE-08`, `REQ-STOR-010`)**:
      - **M1 (PM Specs, Decision Log `013` & Verification Heap Cap)**: Authored [decision-log/013-cpu-sample-circuit.md](decision-log/013-cpu-sample-circuit.md) and indexed it in [decision-log/README.md](decision-log/README.md), added `REQ-STOR-010` and `SAMPLE-08`, and set `NODE_OPTIONS=--max-old-space-size=1024` in `scripts/check.sh` and [DEVELOPMENT.md](DEVELOPMENT.md).
      - **M2 (Designer Picker Wireframes & Layout Spec)**: Updated `docs/wireframes/09-sample-project-picker.{md,svg}`, `docs/wireframes/README.md`, and `.agents/skills/designer/scripts/validate-wireframes.py` (`7 -> 8` samples, `REQ-STOR-010`, `50/50` core UI/COMP IDs; `16` specs, `15` SVGs — `PASS`).
      - **M3 (CPU Generator, Bundle, Manifest & Sample Doc)**: Shipped deterministic `scripts/generate-cpu-sample.mjs` (`--check` PASS, `170,802` B), `web/public/samples/simple-cpu-ascii-dot-matrix.json` (`38` active primitives, `0` diagnostics, `0` wire overlaps, `0` pin crossings), `web/public/samples/manifest.json` (`8` entries), [docs/samples/simple-cpu-ascii-dot-matrix.md](docs/samples/simple-cpu-ascii-dot-matrix.md), and [docs/samples/README.md](docs/samples/README.md).
      - **M4 (E2E & Catalog Verification Suite)**: Updated `7 -> 8` manifest assertions (`sampleCatalog.test.ts`, `phase7_t1..t5`, `phase9_samples`, `phase10_r1_r5`), bumped `web/src/e2e/` file cap `42 -> 43` (`tier1_features.test.ts`, `tier4_scenarios.test.ts`), and added `web/src/e2e/phase13_cpu_sample.test.ts` (`7/7`: `T1-P13-01`..`T5-P13-06`, `T1-P13-07`) covering clean load, zero crossings/overlaps, boot `'A'` + RAM, live `'A'->'Z'->' '->'?'->'7'->'@'->'a'->'~'`, mid-render preemption & burst recovery, idle stability, `workspace.reset()`, canvas `RESET` button, export/import round-trip, and `WasmSimBackend` vs `MockSimBackend` byte-identical parity.
      - **M5 (Final Audit & PM Closure)**: Verified `node scripts/generate-cpu-sample.mjs --check`, `./scripts/check.sh` (`85/85` Rust, `69/69` Vitest / `1,412/1,412` tests, Biome/svelte-check/tsc `0` errors), `npm --prefix web run build`, `audit-codebase.sh`, `validate-wireframes.py` (`16` specs/`15` SVGs/`50/50` core IDs PASS), and `audit-status.sh` (`135/135 [x]`, `0 [~]`, `0 [ ]`, `8/8` samples `[x]`), transitioning `REQ-STOR-010` and `SAMPLE-08` to `[x]` in [STATUS.md](STATUS.md) and closing Phase 13 in [PLAN.md](PLAN.md).
- **Next Actionable Step**: **Phase 13 Complete** — all `135/135` tracked requirements, components, architecture/IPC invariants, and style gates and all `8/8` curated sample circuits are `[x]` verified; ready for next feature phase or maintenance task.

---

## Strategic Execution Order

We build **outside-in from a rock-solid boundary contract**:

1. **Phase 1 — Spec UI ↔ Rust Simulation Communication (+ Workspace Skeleton)** *(Completed)*
2. **Phase 2 — Build Out the Basic Svelte 5 UI, Catalog & Persistence** *(Completed with `<CanvasPlaceholderList>` viewport boundary)*
3. **Phase 3 — Build the PixiJS v8 Renderer, Interactive Canvas Wiring & Rubber-Banding** *(Completed — M4 Phases 1 & 2 E2E Tiers 1–5 Complete)*
4. **Phase 4 — Build the Rust/Wasm Simulation Engine & End-to-End Integration** *(Completed)*
5. **Phase 5 — Component Library Expansion (`COMP-011`–`COMP-021`)** *(Completed — Milestones 5A–5E Complete)*
6. **Phase 6 — Clock Synchronization & Visual Organizational Components** *(Completed — Milestones M1–M5 Complete)*
7. **Phase 7 — Sample Project Picker & Curated Sample Circuits** *(Completed — Milestones M1–M4 & E2E Track Complete)*
8. **Phase 8 — Component Library Expansion II (`COMP-022`–`COMP-036`), VRAM Pipeline & Memory Detail Modal** *(Completed — Milestones M1–M5 & Tech Lead Sign-Off Complete)*
9. **Phase 9 — Expanded Curated Sample Circuits (`SAMPLE-05` & `SAMPLE-06`)** *(Completed — Milestones M1–M3 & Final Tech Lead / PM Sign-Off Complete)*
10. **Phase 10 — R1–R5 Fixes: IndexedDB-Only Storage, Extended Zoom, Pinned IO, Non-Connecting Placement & Simple ALU Sample** *(Completed — Milestones M0–M6 & Tech Lead M6 Sign-Off Complete)*
11. **Phase 10 Follow-Up — Corner Pinned HUD, Global `Pinned` Toggle, `SAMPLE-06` Display-Only Pinning & `SAMPLE-07` ALU LED Layout** *(Completed — Milestones M1–M6 & PM Closure M6.5 Complete)*
12. **Phase 11 — Multiline Note & Inline Note Annotations** *(Completed — Milestones M1–M5 & Tech Lead Final Audit Complete)*
13. **Phase 12 — CPU Components Library Expansion (`COMP-037`–`COMP-047`), Combinatorial `COMP-035`, `SAMPLE-05` Rework & `anno_tunnel` (`REQ-NET-008`)** *(Completed — Milestones M1–M6 & Tech Lead Final Audit Complete)*
14. **Phase 13 — Simple 8-Bit CPU Curated Sample (`SAMPLE-08`, `REQ-STOR-010`, `decision-log/013`)** *(Completed — Milestones M1–M5 Complete)*

**Why this sequence works cleanly**: Locking down the JSON netlist schema, Worker control messages, `SharedArrayBuffer` byte offsets, and `Atomics` input ring buffer in Phase 1 (paired with a deterministic TypeScript mock Worker responder) lets us build, see, click, and test the entire Svelte UI (Phase 2) and PixiJS schematic editor/renderer (Phase 3) at 60fps before swapping in the real `sim-core` / `sim-wasm` engine in Phase 4.

---

## Detailed Phase Breakdown

### Phase 1: Spec UI ↔ Rust Simulation Communication & Scaffold Workspace *(Completed)*
**Objective**: Define every byte and message crossing between the Main Thread, Web Worker, and Rust/Wasm, and stand up the repository skeleton with working toolchains and verification scripts.

#### How to Tackle It
1. **Write [IPC_PROTOCOL.md](IPC_PROTOCOL.md)** *(Completed)* specifying:
   - **Flattened JSON Netlist Schema**: `schemaVersion: 1`, `netlistGeneration`, `nodeCount`, component entries (`id: ComponentId` as monotonic 53-bit safe integer, `typeId`, bus-extensible `inputs` / `outputs: NetlistPinBinding[]`, typed `params` for `defaultState`, `halfPeriodTicks`, etc.).
   - **Worker Control `postMessage` Protocol** (Main → Worker & Worker → Main): `InitArena`, `LoadNetlist`, `Run`, `Pause`, `StepTick`, `StepClockEdge`, `Reset`, `SetTargetHz`, plus error/ready acks.
   - **`SharedArrayBuffer` Arena Memory Layout**:
     - Fixed-aligned `Int32Array` / `Uint32Array` / `BigUint64Array` telemetry & synchronization header (status flags, current tick counter, achieved/target millihertz, arena generation/capacity).
     - Fixed-capacity `Atomics` SPSC ring buffer for interactive input events (`(ComponentId, InputKind, LogicLevel)` with release-safe overflow coalescing).
     - `Uint8Array` `node_states` region (`0..maxNodes`).
     - Extensible peripheral VRAM region table (`offset`, `byteLength`, dirty generation counter) for future matrices/screens (`activeVramCount = 0` until Phase 3/4 peripherals).
2. **Verify/Provision Local Toolchains & Scaffold Repo** *(Completed)*:
   - Configured stable Rust (`wasm32-unknown-unknown`), `wasm-bindgen-cli` / `wasm-pack`, and Node.js LTS.
   - Created root `Cargo.toml` (`[workspace]`, strict `[workspace.lints]`), `crates/sim-core`, `crates/sim-wasm`, `web/` (Vite + TS + Svelte 5 + PixiJS v8 + Biome + Vitest), and `./scripts/` (`build-wasm.sh`, `dev.sh`, `check.sh`, `serve-static.py`).
   - Configured Vite COOP/COEP headers (`ARCH-006`) so `crossOriginIsolated === true` in dev and preview.
3. **Implement Shared Protocol Module & Stub Worker (`web/src/worker/`)** *(Completed)*:
   - Implemented 64B-aligned `SharedArrayBuffer` allocator & 2x growth cutover (`arena.ts`), `Atomics` SPSC input queue + overflow coalescer, telemetry reader/writer, `SimulationClient` (`'worker-sab'` + `'degraded-mock'` fallback), and deterministic `MockSimEngine` (`sim.worker.ts`, `mockSimEngine.ts`) verified by `Vitest`.

#### Targeted Requirements
- `ARCH-002`, `ARCH-003`, `ARCH-004`, `ARCH-006`
- `IPC-001` – `IPC-007`
- `REQ-SIM-003`, `REQ-SIM-010` (protocol surface), `REQ-NET-003`, `REQ-COMP-002`, `REQ-COMP-003`
- `STYLE-RS-001` – `003`, `STYLE-RS-006` – `008`, `STYLE-TS-001` – `004`, `STYLE-TEST-003` (IPC tests), `STYLE-TEST-004`

#### Exit Criteria *(Met)*
- `IPC_PROTOCOL.md` reviewed and finalized.
- `./scripts/check.sh` runs `cargo fmt`, `cargo clippy`, `cargo test`, `biome check`, `svelte-check`, `tsc --noEmit`, and `vitest` cleanly with 0 warnings/errors.
- Vitest verifies `SharedArrayBuffer` allocation, telemetry reads, and lock-free `Atomics` ring-buffer enqueue/drain.

---

### Phase 2: Build Out the Basic UI, Component Metadata & Persistence *(Completed)*
**Objective**: Build the Svelte 5 application shell, component catalog definitions, transport controls, inspector, and `IndexedDB` + JSON persistence.

#### How to Tackle It
1. **Component Catalog Registry (`web/src/core/catalog.ts`)** *(Completed)*:
   - Defined strongly-typed component descriptors for `COMP-001` – `COMP-010` plus `port_input`/`port_output` schematic markers (`typeId`, category, grid size, pin layouts, `COMP-010` LED hex tokens, property schemas, default values) and `buildCustomIcDescriptor`.
2. **Svelte 5 Application Shell (`web/src/ui/`)** *(Completed)*:
   - **Top Transport & Telemetry Bar (`REQ-UI-002`, `TopBar.svelte`)**: Project switcher + `*` dirty indicator, Save, Undo/Redo, Run/Pause toggle, +1 Tick, Edge, Reset, 1 Hz–10 MHz log speed slider/presets, and 60fps reactive telemetry readout wired to the Phase 1 Worker bridge.
   - **Left Searchable Parts Palette (`REQ-UI-001`, `PartsPalette.svelte`)**: Collapsible 248px/36px sidebar grouped by *Logic Gates*, *Inputs & Sources*, *Indicators & Displays*, *Subcircuit Ports*, and *Custom ICs* with instant search (`Esc` clear), drag/click-to-arm/double-click placement, and `+ Package Current as IC...`.
   - **Central Viewport Swap Boundary (`SchematicViewport.svelte` + `CanvasPlaceholderList.svelte`)**: Temporary `<CanvasPlaceholderList>` inside `<SchematicViewport>` supporting drag/drop, click-to-place, multi-select, and live inner actuators (`io_button`, `io_switch`, `io_clock`, `io_led`), cleanly replaceable by `<PixiCanvas>` in Phase 3 (`SchematicViewport.svelte:187-190`).
   - **Right Property Inspector (`REQ-UI-003`, `PropertyInspector.svelte`)**: 3 contextual modes (Empty summary + historical default backend *(retired in Phase 10; see decision-log/009)*, Single component transform/label/`defaultState`/`halfPeriodTicks`/`color`/live pins, Multi-select batch actions).
   - **Status Strip & Wireframed Modals (`REQ-UI-004`, `REQ-NET-004`, `ID 004` *(retired in Phase 10; see decision-log/009)*)**: `StatusStrip.svelte` and the historical 3 wireframed modals (`ProjectManagerModal.svelte`, `PackageIcModal.svelte`, `QuotaExceededModal.svelte` *(retired in Phase 10; see decision-log/009)*) with focus trapping (`modalFocus.ts`).
3. **Browser Storage Layer (`web/src/storage/`)** *(Completed)*:
   - Implemented historical dual storage providers (`indexedDbStore.ts` with `$state` proxy stripping, `localStorageStore.ts` with atomic snapshot/rollback and `QuotaExceededStorageError` *(retired in Phase 10; see decision-log/009)*), `UIPreferences` (`preferences.ts`), and transitive custom IC `.json` bundle export/import (`bundle.ts`), verified with Vitest (including historical simulated 5 MB quota exhaustion *(retired in Phase 10; see decision-log/009)*).

#### Targeted Requirements
- `REQ-UI-001` – `REQ-UI-004`
- `REQ-STOR-001` – `REQ-STOR-003` *(historical `ID 004` retired in Phase 10; see decision-log/009)*
- `REQ-COMP-001`, `REQ-COMP-004`
- Catalog portion of `COMP-001` – `COMP-010`

#### Exit Criteria *(Met)*
- App builds and launches with full dark-themed hardware CAD layout (toolbar, searchable palette, central `<CanvasPlaceholderList>` viewport mount, inspector, status strip, and 3 modals).
- Transport controls send commands to the Worker and display live tick/Hz telemetry.
- Projects and custom IC definitions save/reload cleanly and round-trip via `.json` export/import.

---

### Phase 3: Build the PixiJS Renderer, Interactive Canvas Wiring & Netlist Compiler *(Completed — Milestones 3A–3C & M4 Phases 1–2 Complete)*
**Objective**: Complete interactive schematic manipulation/routing and build the GPU-accelerated PixiJS v8 interactive schematic canvas, swapping out `<CanvasPlaceholderList>`.

#### How to Tackle It
1. **Headless Schematic & Compiler Core (`web/src/core/`)** *(Completed)*:
   - **Schematic Graph & Undo/Redo (`REQ-EDIT-003`, `REQ-EDIT-008`)** *(Completed)*: Immutable/command-driven mutations (`PlaceComponent`, `MoveComponents`, `RotateComponents`, `DuplicateComponents` with `collectInternalWireIds`, `AddWires`, `CommitWireRoute`, `MoveWithRubberBand`, `DeleteComponents`, `UpdateComponentProps`, `RenameProject`, `SaveCustomIc`) with bounded `CommandHistory` (`100`) preserving `ComponentId`.
   - **Netlist Compiler & Subcircuit Flattener (`REQ-NET-001` – `007`)** *(Completed)*: Union-find net extraction into `0..N-1` `NodeId`s, `wireNodes` & `junctionPoints`, multi-driver contention check + `conflictedWireIds` (`REQ-NET-002`), zero-simulation schematic `port_input`/`port_output` marker resolution (`REQ-NET-007`), and cycle-checked recursive custom IC flattening with monotonic 53-bit instance-path `ComponentId` interning (`REQ-NET-005`, `REQ-NET-006`).
   - **Manhattan Router, Interactive Wire Splitting & Rubber-Banding (`REQ-EDIT-004` – `006`)** *(Completed)*: Interactive grid-snapped orthogonal segment builder/router (`routing.ts`), collinear normalization & interactive wire splitting on canvas drop, ray-degree T-junction emission, and orthogonal Z-dogleg stretching when dragging connected components (`rubberband.ts`).
2. **PixiJS v8 WebGL2 Renderer & Viewport Interaction (`web/src/renderer/` + `SchematicViewport.svelte`)** *(Completed)*:
   - **Camera & Grid (`REQ-EDIT-001`, `REQ-REND-005`)**: Cursor-centered zoom, middle-drag / Space-drag pan, bounding-box `Fit` (`f`), dynamic 4-tier LOD schematic grid, and `±48px` viewport culling (`camera.ts`).
   - **Cached Component & Wire Visuals (`ARCH-005`, `REQ-REND-001` – `003`)**: Static white/tintable IEEE gate vectors (`COMP-001` – `006`), tactile button/switch visuals (`COMP-007` – `008`), clock block (`COMP-009`), domed LED + additive glow sprite (`COMP-010`), `port_input`/`port_output`, `custom_*` DIP ICs, wires, junction dots, contention overlays, and upright `0°` labels cached once on edit (`assets.ts`, `SchematicScene.ts`); `.tint`/`.alpha`/`.visible` mutated on a single `rAF` via `registerFrameHook` (`PixiSchematicRenderer.ts`).
   - **Interactive Tools, Inspector Mode A2/A3 & `<PixiCanvas>` Swap (`REQ-EDIT-002`, `REQ-EDIT-007`, `REQ-UI-003`)**: Ghost preview on placement, click/drag pin-to-pin & pin-to-wire orthogonal wiring, marquee box-selection, inner-actuator click/hold handling on `io_button` and `io_switch` pushing straight into the `Atomics` input queue, live netlist hot-reload on drag, Inspector Mode A2 read-only subcircuit peek (`Inspect Internal Circuit`, `peekIcStack`) + Mode A3 `Snap Group to Grid` retirement (`PropertyInspector.svelte`), and swapping `<CanvasPlaceholderList>` for `<PixiCanvas>` in `SchematicViewport.svelte`.

#### Targeted Requirements
- `REQ-EDIT-001` – `REQ-EDIT-008` *(Verified `[x]`; `REQ-EDIT-002` completed with Phase 4 Rust hot-reload)*
- `REQ-NET-001` – `REQ-NET-007` *(Verified `[x]`)*
- `REQ-REND-001` – `REQ-REND-003`, `REQ-REND-005` *(Verified `[x]`)*
- `REQ-COMP-004` *(Verified `[x]`)*
- `ARCH-004`, `ARCH-005` *(Verified `[x]`)*
- Render/UX portion of `COMP-001` – `COMP-010` *(Verified `[x]`)*
- `STYLE-TS-002` – `004`, `STYLE-TEST-003` *(Verified `[x]`)*

#### Exit Criteria *(Met)*
- Users can place, rotate, wire, box-select, drag (with rubber-banding wires), undo/redo, and package subcircuits smoothly at 60fps on the PixiJS v8 canvas.
- Multi-driver shorts and cyclic subcircuits are caught and prevented/flagged cleanly.
- Comprehensive Vitest suite passes for all headless routing, net merging, rubber-banding, flattening, and Undo/Redo edge cases.

---

### Phase 4: Build the Rust/Wasm Simulation Engine & End-to-End Integration *(Completed — Milestones 4A–4E Complete)*
**Objective**: Implement the zero-dependency `sim-core` digital simulation engine and `sim-wasm` Worker adapter, replacing the Phase 1 TypeScript mock engine inside `sim.worker.ts` with full MHz-capable hardware simulation.

#### How to Tackle It
1. **Domain Types & `ValidatedNetlist` (`crates/sim-core/src/{types,netlist}.rs`)** *(Completed)*:
   - Implemented `NodeId`, `NodeCount`, `ComponentId`, `NetlistGeneration`, `PinIndex`, `BitWidth`, `Tick`, `TickCount`, `HalfPeriodTicks(NonZeroU64)`, `LogicLevel`, `ComponentKind`, `ComponentKindId`, `PinDirection`, `InputKind`, `LoadMode`, `PokeOutcome`, `StepClockOutcome`, 9-variant `NetlistError`, and `ValidatedNetlist::try_from(RawNetlist)` (`STYLE-RS-001` – `007`).
2. **Event-Driven Unit-Delay Engine & Clock Scheduler (`crates/sim-core/src/engine.rs`)** *(Completed)*:
   - Implemented double-buffered + epoch-deduplicated event queue (`1 tick = 1 gate delay`, `REQ-SIM-004` – `006`), `Tick(0)->Tick(1)` settling, native `io_clock` scheduling + $O(1)$ idle fast-forwarding (`clear_idle_queue()`), batched `advance_ticks(N)` (`REQ-SIM-009`), single-tick & next-clock-edge stepping (`REQ-SIM-010`), runtime input pokes (`io_button`, `io_switch`), and live hot-reload state migration keyed by `(ComponentId, ComponentKindId)` (`REQ-SIM-011`, `REQ-EDIT-002`).
3. **Comprehensive Rust Test & `proptest` Suites (`crates/sim-core/tests/`)** *(Completed)*:
   - Implemented `35` `sim-core` tests (`4` unit + `8` validation in `domain_and_netlist.rs` + `17` simulation/timing in `engine_simulation.rs` + `6` `proptest` suites in `engine_proptest.rs`) covering all `COMP-001` – `COMP-010` behaviors, cross-coupled `NAND`/`NOR` SR latches, 1-gate & 3-gate `NOT` ring oscillators, clock fast-forwarding accuracy, hot-reload state continuity, and determinism/differential-oracle invariants (`STYLE-TEST-001`, `STYLE-TEST-002`).
4. **Wasm FFI, Live Worker Swap, UI Telemetry & E2E Integration (`crates/sim-wasm/src/{lib,dto}.rs`, `web/src/worker/`, `web/src/ui/`, `web/src/e2e/`)** *(Completed)*:
   - Implemented `WasmSimEngine` two-stage `serde_json::Value` netlist ingestion, transactional `max_nodes` atomicity, `staging_nodes`, and VRAM v1 stubs (`11` `sim-wasm` tests); wired `WasmSimBackend` (`wasmEngine.ts` sync-Node / async-Browser) into `sim.worker.ts` (retaining `MockSimEngine` for `'degraded-mock'` fallback), hardened `SimulationClient` & `WorkspaceLogic` startup errors (`BUG-1`/`BUG-2`), delivered UI telemetry/status refinements (`TopBar.svelte`, `StatusStrip.svelte`), verified `73` Phase 4 E2E tests across `5` files (`phase4_sim_t1..t5`), and checked `./scripts/dev.sh --static` COOP/COEP + `.wasm` MIME headers (no headless browser binary installed in this environment).

#### Targeted Requirements
- `REQ-SIM-001` – `REQ-SIM-011`, `REQ-SYS-001` – `004`, `REQ-EDIT-002`, `REQ-COMP-001` – `003` *(Verified `[x]`)*
- `ARCH-001`, `ARCH-002`, `ARCH-003` *(Verified `[x]`)*
- `IPC-001`, `IPC-003`, `IPC-004`, `IPC-005`, `IPC-006`, `IPC-007` *(Verified `[x]`)*
- Simulation portion of `COMP-001` – `COMP-010` *(Verified `[x]`)*
- `STYLE-RS-001` – `008`, `STYLE-TEST-001`, `STYLE-TEST-002` *(Verified `[x]`)*

#### Exit Criteria *(Met)*
- `85` of `86` baseline items (`REQ-REND-004` `[ ]` `Future / Ext` until a pixel-screen component is added to `COMPONENTS.md`) are `[x]` verified in [STATUS.md](STATUS.md) (`100%` parity via `audit-status.sh`).
- `./scripts/check.sh` passes `46/46` Rust unit + `proptest` tests, Clippy/rustfmt gates, Biome (`92` files) / TypeScript / Svelte checks (`0` errors), and `607/607` Vitest across `40` files, alongside `vite build`, `audit-codebase.sh`, `audit-status.sh`, and `validate-wireframes.py`.

---

### Phase 5: Component Library Expansion (`COMP-011`–`COMP-021`) *(Completed — Milestones 5A–5E Complete)*
**Objective**: Expand the built-in component library with common rising-edge flip-flops (`ff_d`, `ff_sr`, `ff_jk`, `ff_t`), 8-bit sequential and arithmetic blocks (`seq_latch_8`, `seq_counter_8`, `arith_adder_8`), interactive `8-Bit Input Config` (`io_input_8`), and visual/decoded displays (`io_7seg`, `io_color_led`, `io_scope_8`) using discrete 1-bit LSB-first pins (`bitWidth = 1`), complete with wireframe mockups, 60fps PixiJS rendering, and unit-delay Rust/Wasm simulation.

#### Milestones
1. **Milestone 5A — Specifications, Decision Log & Wireframes** *(Completed)*:
   - Authored [decision-log/005-component-library-expansion.md](decision-log/005-component-library-expansion.md) and indexed in [decision-log/README.md](decision-log/README.md).
   - Updated [COMPONENTS.md](COMPONENTS.md) (`COMP-011`–`COMP-021`), [REQUIREMENTS.md](REQUIREMENTS.md) (clarifications on `REQ-EDIT-007` & `REQ-REND-001`), [IPC_PROTOCOL.md](IPC_PROTOCOL.md) (`BuiltinComponentTypeId`, `params`, `InputKind::ByteSet`), [PLAN.md](PLAN.md), and [STATUS.md](STATUS.md) (`audit-status.sh` 100% parity at `97` items).
   - Authored low-fi wireframes in `docs/wireframes/06-expanded-component-catalog.{md,svg}` and `docs/wireframes/07-expanded-inspector-and-palette.{md,svg}`, updated `docs/wireframes/README.md`, and updated/ran `validate-wireframes.py`.
2. **Milestone 5B — Headless Core Catalog, Compiler & Storage (`Catalog` sub-stage)** *(Completed)*:
   - Extended `web/src/core/{netlist,schematic,catalog,compiler,commands}.ts`: added `'Sequential'` and `'Arithmetic'` to `PaletteCategory`, registered `COMP-011`–`COMP-021` descriptors/pinouts in `BUILTIN_CATALOG`, validated params, and updated `mergeComponentParams`.
   - Extended `web/src/storage/codec.ts` (`parseComponentParams` for `value`, `radix`, `signed`, `activeLow`).
   - Added headless unit tests covering footprints, 4-angle pin rotations, netlist emission, and `.json` round-trip persistence.
3. **Milestone 5C — Rust Simulation Engine, Wasm FFI & Worker IPC (`Sim Engine` sub-stage)** *(Completed)*:
   - Extended `crates/sim-core/src/{types,netlist,engine}.rs`: multi-output component storage/emission, flip-flop/latch/counter/adder runtime state & evaluation, `prev_clk` maintenance across `clear_idle_queue()` and `LoadMode::PreserveState`, and `InputKind::ByteSet` handling (`io_input_8`), plus Rust unit and `proptest` suites (`44/44` `sim-core` tests).
   - Extended `crates/sim-wasm/src/{dto,lib}.rs`, rebuilt Wasm (`./scripts/build-wasm.sh`), and added `wasm_ffi.rs` tests (`15/15` `sim-wasm` tests).
   - Extended `web/src/worker/{protocol,arena,wasmEngine,sim.worker,client,mockSimEngine}.ts` (`InputKind::ByteSet` SPSC queue encoding/draining + `MockSimEngine` parity verified in `parity.test.ts`).
4. **Milestone 5D — PixiJS v8 Renderer & Svelte 5 UI (`Render/UX` sub-stage)** *(Completed)*:
   - Extended `web/src/renderer/{theme,assets,hitTest,interaction,SchematicScene,PixiSchematicRenderer}.ts`: cached symbols for `COMP-011`–`COMP-021`, 7-segment additive glow segments (`io_7seg`), RGB332 Color LED + halo (`io_color_led`), dirty-checked `Pixi.Text` readouts (`io_input_8`, `io_scope_8`), and dual `▲`/`▼` inner actuator hit-zones (`io_input_8`).
   - Extended `web/src/ui/components/{PartsPalette,PropertyInspector,PixiCanvas}.svelte`, `web/src/ui/state/inspectorHelpers.ts`, and `web/src/ui/state/workspaceLogic.ts`: `'Sequential'` & `'Arithmetic'` palette groups/glyphs, `value`/`radix`/`signed`/`color`/`activeLow` inspector controls, multi-pin live readout, and `ByteSet` canvas actuation wiring.
5. **Milestone 5E — E2E Verification, Audit & Closure** *(Completed)*:
   - Added `web/src/e2e/phase5_t{1..5}_*.test.ts` (`148/148` Phase 5 E2E tests across Tiers 1–5) verifying all `COMP-011`–`COMP-021` components end-to-end (Wasm vs Mock parity, live hot-reload `PreserveState`, Undo/Redo, `.json` bundle export/import, and white-box adversarial hardening `BUG-M4-01..07`).
   - Verified `./scripts/check.sh` (`59/59` Rust tests + `776/776` Vitest across `47` files + Biome `100` files + `0` typecheck errors), `vite build` (`922` modules), `audit-codebase.sh`, `audit-status.sh`, and `validate-wireframes.py`.
   - Transitioned `COMP-011`–`COMP-021` and all sub-checkboxes to `[x]` with concrete module/test evidence in [STATUS.md](STATUS.md), synced Summary Rollup (`96/97 [x]`, leaving only future `REQ-REND-004`), and closed Phase 5 in [PLAN.md](PLAN.md).

#### Targeted Requirements
- `COMP-011` – `COMP-021` *(Verified `[x]`)*
- `REQ-COMP-001` – `004`, `REQ-SIM-001` – `011`, `REQ-EDIT-003`, `REQ-EDIT-007`, `REQ-REND-001` – `003`, `REQ-UI-001`, `REQ-UI-003`, `REQ-STOR-003` *(Verified `[x]`)*
- `ARCH-001` – `005`, `IPC-001` – `006`, `STYLE-RS-001` – `008`, `STYLE-TS-001` – `004`, `STYLE-TEST-001` – `003` *(Verified `[x]`)*

#### Exit Criteria *(Met)*
- All `COMP-011`–`COMP-021` rows `[x]` across `Catalog`, `Render/UX`, and `Sim Engine` in [STATUS.md](STATUS.md) (`96/97 [x]`, `COMP-*` `21/21`).
- `bash .agents/skills/pm/scripts/audit-status.sh` exits `0` (`100%` parity, `97/96/0/1`), `validate-wireframes.py` passes, `audit-codebase.sh` passes, and `./scripts/check.sh` passes (`59/59` Rust + `776/776` web tests, `0` errors/warnings).

---

### Phase 6: Clock Synchronization & Visual Organizational Components *(Completed — Milestones M1–M5 Complete)*
**Objective**: Automatically synchronize newly inserted, pasted, duplicated, undo-restored, or type-swapped `io_clock` (`COMP-009`) sources to global `Tick(0)` phase in both `SimEngine` and `MockSimEngine`, and introduce two non-simulation visual organizational annotations (`anno_box` and `anno_label`, `REQ-EDIT-009`) with back-layer rendering, hollow-interior hit-testing/marquee, 4-corner resizing, Undo/Redo, and `schemaVersion: 1` persistence.

#### Milestones
1. **Milestone M1 — Specifications, Decision Log & Wireframes** *(Completed)*:
   - Authored [decision-log/006-clock-sync-and-visual-annotations.md](decision-log/006-clock-sync-and-visual-annotations.md) and indexed in [decision-log/README.md](decision-log/README.md).
   - Updated [REQUIREMENTS.md](REQUIREMENTS.md) (`REQ-EDIT-009`, `REQ-SIM-007`, `REQ-SIM-011`), [IPC_PROTOCOL.md](IPC_PROTOCOL.md) (`§3.4.B`), [COMPONENTS.md](COMPONENTS.md) (`§6 Non-Simulation Schematic Annotations`), [STATUS.md](STATUS.md) (`98` items), and [PLAN.md](PLAN.md).
   - Authored low-fi wireframes in [docs/wireframes/08-visual-annotations.md](docs/wireframes/08-visual-annotations.md) and `docs/wireframes/assets/08-visual-annotations.svg`, updated [docs/wireframes/README.md](docs/wireframes/README.md), and updated `.agents/skills/designer/scripts/validate-wireframes.py` (`48/48` core IDs).
2. **Milestone M2 — Clock Synchronization Engine & Worker Parity** *(Completed)*:
   - Synchronized un-migrated `io_clock` instances to global `Tick(0)` phase (`(T / H) % 2`, `H - (T % H)`) in `crates/sim-core/src/engine.rs`, `crates/sim-core/tests/engine_proptest.rs` (`NaiveOracle`), and `web/src/worker/mockSimEngine.ts` while preserving surviving clock `halfPeriodTicks` clamping (`crates/sim-core/tests/engine_simulation.rs`).
   - Rebuilt `web/src/wasm-pkg/` via `./scripts/build-wasm.sh` and added Rust + Worker parity tests (`engine_simulation.rs`, `engine_proptest.rs`, `worker/__tests__/parity.test.ts`, `worker/__tests__/mockSimEngine.test.ts`).
3. **Milestone M3 — Visual Annotations Core & Storage** *(Completed)*:
   - Added `AnnotationTypeId = 'anno_box' | 'anno_label'`, `ANNOTATION_CATALOG` (`'Annotations'` category), `isAnnotationTypeId`, `ComponentParams` (`width`, `height`, `lineStyle`, `fontSize`), `RotateComponentsCommand` upright `0°` handling, `UpdateComponentPropsCommand` resize support, and `compileSchematic` exclusion in `web/src/core/`.
   - Extended `web/src/storage/codec.ts` `schemaVersion: 1` validation/serialization for annotations.
4. **Milestone M4 — Visual Annotations Renderer & UI** *(Completed)*:
   - Added `annotationBackLayer` before `wireLayer` in `web/src/renderer/SchematicScene.ts`, `anno_label` in `labelLayer`, hollow-interior perimeter/header hit-testing & marquee selection, and 4-corner `anno_box` resize handles in `bounds.ts` / `hitTest.ts` / `interaction.ts`.
   - Integrated `'Annotations'` palette category + glyphs in `PartsPalette.svelte`, contextual controls in `PropertyInspector.svelte` (hiding `Rotation` and `LIVE PINS & NETS`), and resize/update wiring in `PixiCanvas.svelte` / `workspaceLogic.ts` (incl. `workspaceLogic.updateComponentProps` no-op/`rotation` guard fix).
5. **Milestone M5 — E2E Verification, Tier 5 Hardening & Gate Closure** *(Completed)*:
   - Passed `59/59` Phase 6 E2E tests across `5` files (`web/src/e2e/phase6_t1_features.test.ts` through `phase6_t5_adversarial.test.ts`), `854/854` total Vitest tests across `52` files, and `64/64` Rust tests (`49` `sim-core` + `15` `sim-wasm`).
   - Transitioned `REQ-EDIT-009` to `[x]` and updated `REQ-SIM-007`/`REQ-SIM-011` clock-sync evidence + `Summary Rollup` (`97/98 [x]`) in [STATUS.md](STATUS.md), updated [PLAN.md](PLAN.md) (`Phase 6 Complete` / ready for final gate), and verified `./scripts/check.sh` & `audit-status.sh`.

#### Targeted Requirements
- `REQ-EDIT-009` *(Verified `[x]`)*
- `REQ-SIM-007`, `REQ-SIM-011`, `COMP-009` *(Clock sync behavior — Verified `[x]`)*
- `ARCH-003`, `ARCH-005`, `REQ-EDIT-003`, `REQ-EDIT-008`, `REQ-REND-001`, `REQ-UI-001`, `REQ-UI-003`, `REQ-STOR-003`, `STYLE-*` *(Verified `[x]`)*

#### Exit Criteria *(Met)*
- All newly created/pasted/duplicated/undo-restored/type-swapped `io_clock` components synchronize to global `Tick(0)` phase in both `SimEngine` and `MockSimEngine`.
- `anno_box` and `anno_label` render, resize, persist, undo/redo, and exclude cleanly from simulation compilation (`REQ-EDIT-009` marked `[x]` in [STATUS.md](STATUS.md)).
- `59/59` Phase 6 E2E tests across `5` files (`phase6_t1..t5`), `854/854` total Vitest tests across `52` files, and `64/64` Rust tests pass; `bash .agents/skills/pm/scripts/audit-status.sh` (`98` items, `97` `[x]`, `0` `[~]`, `1` `[ ]` future `REQ-REND-004`) and `./scripts/check.sh` pass with `0` errors/warnings (`Phase 6 Complete` / ready for final gate).

---

### Phase 7: Sample Project Picker & Curated Sample Circuits *(Completed — Milestones M1–M4 & E2E Track Complete)*
**Objective**: Add a **Sample Projects** tab to the Project Manager modal (**REQ-UI-005**) backed by a static `/samples/manifest.json` catalog and `/samples/<slug>.json` `ProjectBundleV1` payloads (**REQ-STOR-005**) loaded cleanly into memory, and ship four curated, annotated (`anno_box`/`anno_label`), E2E-verified sample circuits with per-sample requirements docs (**REQ-STOR-006**).

#### Milestones
1. **Milestone M1 — Specifications, Decision Log, Per-Sample Docs & Wireframes** *(Completed)*:
   - Authored [decision-log/007-sample-project-picker.md](decision-log/007-sample-project-picker.md) and indexed in [decision-log/README.md](decision-log/README.md), plus installed `web/node_modules` (`npm ci`) and verified baseline checks.
   - Updated [REQUIREMENTS.md](REQUIREMENTS.md) (`REQ-UI-005`, `REQ-STOR-005`, `REQ-STOR-006`), [PLAN.md](PLAN.md), and [STATUS.md](STATUS.md) (`101` tracked items + `SAMPLE-01`–`SAMPLE-04` table), and authored [docs/samples/README.md](docs/samples/README.md) plus all four per-sample requirements docs (`8-bit-adder-with-gates`, `8-bit-counter-with-gates`, `flip-flops-with-gates`, `7-segment-encoder`).
   - Authored sequential low-fidelity wireframe [docs/wireframes/09-sample-project-picker.md](docs/wireframes/09-sample-project-picker.md) + `docs/wireframes/assets/09-sample-project-picker.svg`, cross-linked from [docs/wireframes/03-modals-and-persistence.md](docs/wireframes/03-modals-and-persistence.md) and [docs/wireframes/README.md](docs/wireframes/README.md), and verified `validate-wireframes.py` & `audit-status.sh`.
2. **Milestone M2 — Sample Loader Service & Tabbed Project Manager UI** *(Completed)*:
   - Implemented `SampleManifestV1` / `SampleFetchFn` / `resolvePublicAssetUrl` / `parseSampleManifest` / `createSampleCatalogService` and `StorageErrorCode` extensions (`SAMPLE_FETCH_FAILED`, `INVALID_SAMPLE_MANIFEST`) in `web/src/storage/` (`sampleCatalog.test.ts`).
   - Extended `WorkspaceLogic` (`web/src/ui/state/workspaceLogic.ts`) and `WorkspaceStore` (`web/src/ui/state/workspace.svelte.ts`) with injectable `fetchFn`, sample catalog state (`samplesManifestStatus`, `samplesList`, `samplesError`, `loadingSampleId`), `PendingUnsavedAction` (`'load-sample'`) + `isResolvingUnsavedAction` guard, `AbortController` + request-token + `sessionEpoch` stale-fetch cancellation, clean in-memory bundle activation (`importBundle(..., { preserveId: false })`, `lastSavedAt = null`, `isDirty = false`), and post-modal-close `fitToView()`.
   - Updated `web/src/ui/modals/ProjectManagerModal.svelte` and `modalFocus.ts` with WAI-ARIA `tablist` (`Saved Projects` | `Sample Projects`), arrow/Home/End keyboard navigation, full-width single-column sample browser (hiding the storage sidebar on `Sample Projects`), loading/empty/error-with-retry states, and unit/focus-trap tests (`workspaceLogic.test.ts`, `modalFocus.test.ts`).
3. **Milestone M3 — Static Sample Manifest & Four Curated Sample Circuits** *(Completed)*:
   - Authored `web/public/samples/manifest.json` (`SampleManifestV1`) and all four `ProjectBundleV1` JSON circuits (`web/public/samples/8-bit-adder-with-gates.json`, `8-bit-counter-with-gates.json`, `flip-flops-with-gates.json`, `7-segment-encoder.json`) with clean grid geometry (`dy >= 3` stacked gates, zero pin crossings) and `anno_box`/`anno_label` regional explanations.
   - Verified Vite dev/build asset copying (`web/dist/samples/`), `scripts/serve-static.py` `application/json` + COOP/COEP serving, bundle validation (`importProjectBundle`), and headless simulation behavior against `docs/samples/*.md`.
4. **E2E Track & Milestone M4 — E2E Verification, Tier 5 Adversarial Hardening & Gate Closure** *(Completed)*:
   - Completed the Phase 7 E2E Testing Track (`91/91` across Tiers 1–4 in `phase7_t1_features.test.ts` [`35`], `phase7_t2_boundaries.test.ts` [`35`], `phase7_t3_pairwise.test.ts` [`14`], `phase7_t4_scenarios.test.ts` [`7`]) plus Tier 5 adversarial hardening (`14/14` in `phase7_t5_adversarial.test.ts`, totaling `105/105` Phase 7 E2E tests), resolving 4 modal/async-token concurrency bugs in `workspaceLogic.ts`/`workspace.svelte.ts`/`ProjectManagerModal.svelte`.
   - Verified full workspace quality gates (`58/58` Vitest files / `974/974` tests, `64/64` Rust tests, `114` Biome files, `svelte-check`/`tsc` `0` errors, `vite build`, `audit-status.sh`, `validate-wireframes.py`) and transitioned `REQ-UI-005`, `REQ-STOR-005`, `REQ-STOR-006`, and `SAMPLE-01`–`SAMPLE-04` to `[x]` in [STATUS.md](STATUS.md).

#### Targeted Requirements
- `REQ-UI-005`, `REQ-STOR-005`, `REQ-STOR-006`, `SAMPLE-01`–`SAMPLE-04` *(Verified `[x]`)*
- `REQ-UI-004`, `REQ-STOR-001`, `REQ-STOR-003`, `REQ-EDIT-009`, `REQ-COMP-001`, `ARCH-001`, `STYLE-*` *(Supporting invariants — Verified `[x]`; historical `ID 004` retired in Phase 10; see decision-log/009)*

#### Exit Criteria *(Met)*
- All four curated sample circuits (`SAMPLE-01`–`SAMPLE-04`) are documented in `docs/samples/`, shipped as valid `ProjectBundleV1` JSONs under `web/public/samples/` indexed by `manifest.json`, annotated with `anno_box`/`anno_label`, and verified end-to-end (`105/105` Phase 7 E2E tests across Tiers 1–5) against every documented truth table and timing requirement.
- Users can browse **Sample Projects** inside the Project Manager modal, handle unsaved edits safely, retry failed manifest fetches, and load any sample cleanly in memory with automatic `fitToView()`.
- `REQ-UI-005`, `REQ-STOR-005`, `REQ-STOR-006`, and `SAMPLE-01`–`SAMPLE-04` are `[x]` in [STATUS.md](STATUS.md) (`100/101` `[x]`, leaving only future `REQ-REND-004`), and `58/58` Vitest files (`974/974` tests), `64/64` Rust tests, `audit-status.sh` (`100%` parity), `validate-wireframes.py`, and `vite build` pass with zero errors/warnings.

---

### Phase 8: Component Library Expansion II (`COMP-022`–`COMP-036`), VRAM Pipeline & Memory Detail Modal *(Completed — Milestones M1–M5 Complete)*
**Objective**: Add 15 new built-in simulation primitives (`seq_roll_latch_8`, `mux_2to1_1`, `mux_2to1_4`, `mux_2to1_8`, `mux_4to1_1`, `mux_4to1_4`, `gate_and_4`, `gate_and_8`, `gate_nor_4`, `gate_nor_8`, `gate_xnor`, `arith_alu_8`, `io_ascii_display`, `mem_rw_64k`, `io_dot_matrix_16`), activate SAB VRAM streaming (`IPC-004`) and nearest-neighbor pixel rendering (**REQ-REND-004**), implement sparse `64 KiB` memory image persistence (**REQ-STOR-007**), and ship the virtualized hybrid Hex/ASCII Memory Detail View Modal (**REQ-UI-006**) backed by `ReadMemory`/`WriteMemory` Worker RPCs.

#### Milestones
1. **Milestone M1 — Specifications, Decision Log `008`, IPC & Wireframes** *(Completed)*:
   - Authored [decision-log/008-component-library-expansion-and-samples.md](decision-log/008-component-library-expansion-and-samples.md) (indexed in [decision-log/README.md](decision-log/README.md)).
   - Updated [IPC_PROTOCOL.md](IPC_PROTOCOL.md) (§3.1–3.4 `COMP-022`–`036`, `MemRw64kParams`, §4.1–4.2 `ReadMemory`/`WriteMemory`, §4.3 & §5.6–5.7 dynamic SAB VRAM allocation & publish ordering, §7.1–7.2 FFI), [COMPONENTS.md](COMPONENTS.md) (`10` categories, `COMP-022`–`COMP-036`), [REQUIREMENTS.md](REQUIREMENTS.md) (`REQ-REND-004`, `REQ-UI-006`, `REQ-STOR-007`, `REQ-STOR-008`), [PLAN.md](PLAN.md), and [STATUS.md](STATUS.md).
   - Authored low-fi wireframes in `docs/wireframes/10-component-library-expansion-2.{md,svg}`, `11-memory-detail-modal.{md,svg}`, and `12-expanded-palette-and-inspector-2.{md,svg}`, registered in `docs/wireframes/README.md`, and verified `validate-wireframes.py` & `audit-status.sh`.
2. **Milestone M2 — Headless Core Catalog, Compiler & Compact Memory Storage (`Catalog` sub-stage)** *(Completed)*:
   - Extended `web/src/core/{catalog,netlist,schematic,compiler,commands}.ts`: expanded `PaletteCategory` to `10` ordered groups (`'Multiplexers'`, `'Memory'`), registered `COMP-022`–`COMP-036` descriptors/pinouts, updated `mergeComponentParams` & `compileSchematic` (`mem_rw_64k` `readOnly`/`initialChunks`, visual `color` stripping on `io_dot_matrix_16`).
   - Added `web/src/core/memory.ts` and extended `web/src/storage/codec.ts` & `web/src/core/compiler.ts` with canonical sparse RFC 4648 base64 `initialChunks` encoding/decoding (`>= 16`-zero-byte gap splitting, `{ requireOrdered: true }`) and `readOnly` validation (**REQ-STOR-007**), plus unit tests (`catalog.test.ts`, `memory.test.ts`, `compiler.test.ts`, `codec.test.ts`).
3. **Milestone M3 — Rust `sim-core`, `sim-wasm` FFI & Worker VRAM / Memory RPC (`Sim Engine` sub-stage)** *(Completed)*:
   - Enlarged `OutputNodes` in `crates/sim-core/src/types.rs` (`MAX_COMPONENT_OUTPUTS = 12`), added `COMP-022`–`COMP-036` `ComponentKind`/`ComponentKindId` variants and `ValidatedNetlist` param checks (`netlist.rs`), and implemented unit-delay evaluation, `Tick(0→1)` settling (`gate_nor_4/8`, `gate_xnor`, `arith_alu_8`), `clear_idle_queue()` `curr_clk != prev_clk` guards, `PreserveState` migration, `read_memory_slice` / `write_memory_slice`, and VRAM dirty tracking (`engine.rs`) with `60` `sim-core` tests (incl. `8` `proptest`).
   - Extended `crates/sim-wasm/src/{dto,lib}.rs` with VRAM metadata/staging and `copy_memory_slice`/`write_memory_slice` FFI exports (`17` `sim-wasm` tests), rebuilt Wasm (`./scripts/build-wasm.sh`), and implemented SAB VRAM `nextArena` growth (`arena.ts`), `sim.worker.ts`, `wasmEngine.ts`, `client.ts` (`ReadMemory`/`WriteMemory`, `vramDirtyGensByComponentId`/`mockVramDirtyGenByComponentId` retention), and `MockSimEngine` parity (`parity.test.ts`).
4. **Milestone M4 — PixiJS v8 Renderer, Nearest-Neighbor VRAM & Memory Detail Modal (`Render/UX` sub-stage)** *(Completed)*:
   - Extended `web/src/renderer/{theme,assets,hitTest,interaction,SchematicScene,PixiSchematicRenderer}.ts`: cached trapezoid MUXes, wide 4-/8-input gates & XNOR, rolling latch, ALU + dirty-checked live opcode badge, `io_ascii_display` (`25×1` VRAM dirty-checked `Pixi.Text`), `io_dot_matrix_16` (`16×16` `BufferImageSource` with `scaleMode: 'nearest'` & reusable non-shared staging `Uint8Array`, **REQ-REND-004**), `mem_rw_64k` (`RAM`/`ROM` badge, `sig` including `readOnly` & excluding `initialChunks`, canvas double-click Modal D trigger).
   - Extended `web/src/ui/` (`PartsPalette.svelte` `10` categories, `PropertyInspector.svelte` ALU truth table + memory/display readouts, `workspaceLogic.ts` / `workspace.svelte.ts` with `activePeekIc` isolation) and built **Modal D (`MemoryDetailModal.svelte`, `memoryDetailHelpers.ts`, `REQ-UI-006`)** with `modalFocus.ts` focus trapping, `4,096`-row virtualized `4×32-bit` word table (`BE` default + `LE` toggle), inline hex/ASCII editing, `Save edits to Initial Image`, ROM lock/unlock, 2-step Clear/Restore, and `sessionEpoch`/`lastLoadedSessionEpoch`/edit-state cleanup.
5. **Milestone M5 — E2E Verification, Adversarial Hardening & Gate Closure** *(Completed)*:
   - Verified `230/230` Phase 8 E2E Tiers 1–5 tests (`phase8_t1_features.test.ts` `96`, `phase8_t2_boundaries.test.ts` `96`, `phase8_t3_pairwise.test.ts` `19`, `phase8_t4_scenarios.test.ts` `9`, `phase8_t5_adversarial.test.ts` `10`), resolving `BUG-T5-01..04`.
   - Passed `./scripts/check.sh` (`77/77` Rust, `1,250/1,250` Vitest across `65` files, `124` Biome files, `0` `svelte-check`/`tsc` errors), `vite build` (`928` modules), `audit-codebase.sh` (`0` violations), `validate-wireframes.py` (`48/48` PASS), and `audit-status.sh` (`118/119 [x]`), transitioning all 18 Phase 8 items to `[x]` in [STATUS.md](STATUS.md) and advancing `Current Focus` to Phase 9.

#### Targeted Requirements
- `COMP-022` – `COMP-036` *(Verified `[x]`)*
- `REQ-REND-004`, `REQ-UI-006`, `REQ-STOR-007` *(Verified `[x]`)*
- `IPC-004`, `IPC-005`, `REQ-SIM-001` – `011`, `REQ-NET-002`, `REQ-NET-003`, `REQ-EDIT-002`, `REQ-EDIT-003`, `REQ-UI-001`, `REQ-UI-003`, `ARCH-003`, `ARCH-005`, `STYLE-*` *(Supporting invariants — Verified `[x]`)*

#### Exit Criteria *(Met)*
- All `COMP-022`–`COMP-036` rows `[x]` across `Catalog`, `Render/UX`, and `Sim Engine`, plus `REQ-REND-004`, `REQ-UI-006`, and `REQ-STOR-007` `[x]` in [STATUS.md](STATUS.md).
- `./scripts/check.sh`, `audit-codebase.sh`, `audit-status.sh`, and `validate-wireframes.py` pass with zero errors/warnings.

---

### Phase 9: Expanded Curated Sample Circuits (`SAMPLE-05` & `SAMPLE-06`) *(Completed — Milestones M1–M3 Complete)*
**Objective**: Strictly after **Phase 8** passes all component, rendering, simulation, modal, and audit gates (`ORIGINAL_REQUEST.md:23`), author, ship, and E2E-verify two new annotated curated sample projects (**REQ-STOR-008**): **Sample 5 (`hello-world-memory-display`)** and **Sample 6 (`dot-matrix-switch-scanner`)**.

#### Milestones
1. **Milestone M1 — Pre-Condition Gate & Per-Sample Specifications (`docs/samples/`)** *(Completed)*:
   - Confirmed Phase 8 exit criteria 100% `[x]` in [STATUS.md](STATUS.md) (`118/119 [x]`).
   - Authored `docs/samples/hello-world-memory-display.md` (`SAMPLE-05`) and `docs/samples/dot-matrix-switch-scanner.md` (`SAMPLE-06`) and registered both in [docs/samples/README.md](docs/samples/README.md).
2. **Milestone M2 — Curated `ProjectBundleV1` Circuits & Manifest (`web/public/samples/`)** *(Completed)*:
   - Built `web/public/samples/hello-world-memory-display.json` (`13` components: `io_clock` `halfPeriodTicks: 10`, `gate_not` `!clock`, `seq_counter_8`, `mem_rw_64k` ROM `"Hello World     \xFF"`, `gate_and_8`, `io_ascii_display` + `3` `anno_box` + `4` `anno_label`; `54` wires).
   - Built `web/public/samples/dot-matrix-switch-scanner.json` (`360` components: `256 × io_switch` in a `16 × 16` grid matching the display + `85 × mux_4to1_1` `256:1` tree + `seq_counter_8` + `io_clock` + `gate_not` + `io_dot_matrix_16` + `13` `anno_box` + `2` `anno_label`; `1,780` wires).
   - Registered both in `web/public/samples/manifest.json` (`6` entries) and verified `importProjectBundle()` + `compileSchematic()` emit zero diagnostics.
3. **Milestone M3 — E2E Verification & Gate Closure** *(Completed)*:
   - Added `web/src/e2e/phase9_samples.test.ts` (`6/6`: `T1-P9-01`..`T3-P9-06`) verifying `SAMPLE-05` (`"Hello World     "` shift-in, `0xFF` clear & wrap to index `0` with zero duplicate `'H'`) and `SAMPLE-06` (`256`-switch `16 × 16` layout alignment, `REQ-EDIT-007`, `REQ-REND-004`, full scan cycle updating all `256` pixels on `io_dot_matrix_16`), alongside `phase7_t1..t5`, `sampleCatalog.test.ts`, and `WasmSimBackend` vs `MockSimBackend` parity.
   - Passed `./scripts/check.sh` (`77/77` Rust, `1,259/1,259` Vitest across `66` files, `125` Biome files, `0` `svelte-check`/`tsc` errors), `vite build` (`928` modules), `audit-codebase.sh` (`0` violations), `audit-status.sh` (`119/119 [x]`, 100% parity), and `validate-wireframes.py` (`48/48` PASS), transitioning `REQ-STOR-008` and `SAMPLE-05`–`SAMPLE-06` to `[x]` in [STATUS.md](STATUS.md) and closing Phase 9.

#### Targeted Requirements
- `REQ-STOR-008`, `SAMPLE-05`, `SAMPLE-06` *(Verified `[x]`)*
- `REQ-STOR-005`, `REQ-STOR-006`, `REQ-STOR-007`, `REQ-EDIT-009`, `COMP-023`–`027`, `COMP-029`, `COMP-034`–`036` *(Supporting dependencies — Verified `[x]`)*

#### Exit Criteria *(Met)*
- `SAMPLE-05` and `SAMPLE-06` are documented in `docs/samples/`, registered in `web/public/samples/manifest.json`, pass `importProjectBundle()` and `compileSchematic()`, and pass E2E behavioral verification against `SimEngine` (`REQ-STOR-008` and `SAMPLE-05`–`SAMPLE-06` `[x]` in [STATUS.md](STATUS.md), `119/119` `[x]`, `audit-status.sh` 100% parity, `validate-wireframes.py` PASS, `audit-codebase.sh` PASS).

---

### Phase 10: R1–R5 Fixes — IndexedDB-Only Storage, Extended Zoom, Pinned IO, Non-Connecting Drop/Duplicate & Simple ALU Sample *(Completed — Milestones M0–M6 Complete)*
**Objective**: Execute five cross-cutting improvements (**R1–R5**) cleanly per [decision-log/009-storage-zoom-pinning-placement-and-alu-sample.md](decision-log/009-storage-zoom-pinning-placement-and-alu-sample.md): remove `localStorage` project-save support while retaining UI-only `PreferencesStore` (R1), extend canvas zoom-out down to `1%` with adaptive stepping and $O(1)$-bounded grid LOD (R2), implement `100%`-scale zoom-pinned interactive IO presentation (`REQ-REND-006`) and pin `SAMPLE-06` (R3), disable wire cloning and coordinate auto-connection on canvas drop and component duplication while retaining drag-over-wires auto-connect (R4), and ship `SAMPLE-07` (`simple-8-bit-alu`, `REQ-STOR-009`) (R5).

#### Milestones
1. **Milestone M0 — Team Docs, Decision Log `009` & Wireframes** *(Completed)*:
   - **PM** *(Completed)*: Authored [decision-log/009-storage-zoom-pinning-placement-and-alu-sample.md](decision-log/009-storage-zoom-pinning-placement-and-alu-sample.md) + [decision-log/README.md](decision-log/README.md); updated [REQUIREMENTS.md](REQUIREMENTS.md), [COMPONENTS.md](COMPONENTS.md), [PLAN.md](PLAN.md), [STATUS.md](STATUS.md), [AGENTS.md](AGENTS.md), and `docs/samples/{README,dot-matrix-switch-scanner,simple-8-bit-alu}.md` (`audit-status.sh` `120` items 100% parity).
   - **Designer & Tech Lead** *(Completed)*: Updated `docs/wireframes/` (`01`, `02`, `03`, `05`, `09`, `11`, `README.md`, new `13-zoom-pinned-io-components.{md,svg}`), `.agents/skills/designer/scripts/validate-wireframes.py` (`49/49` PASS), [ARCHITECTURE.md](ARCHITECTURE.md), and [CODE_STYLE.md](CODE_STYLE.md) (`STYLE-TEST-003`).
2. **Milestone M1 — R1: IndexedDB-Only Project Persistence** *(Completed)*:
   - Deleted `web/src/storage/localStorageStore.ts` (+ `.test.ts`), `QuotaExceededStorageError`, `StorageBackend`, `DEFAULT_STORAGE_BACKEND`, `UIPreferences.defaultBackend`, `QuotaExceededModal.svelte` (`03C`), and backend-switching/meter UI in `ProjectManagerModal.svelte`, `PropertyInspector.svelte` Mode A1, `StatusStrip.svelte`, `App.svelte`, and `workspaceLogic.ts`.
   - Retained `PreferencesStore` (`circuits:ui-preferences:v1`) in `localStorage` for UI prefs only (ignoring legacy `defaultBackend` on read), and migrated storage/E2E tests and `e2e/harness.ts` to `IndexedDB`.
3. **Milestone M2 — R4: No Auto-Connect on Drop & Duplicate** *(Completed)*:
   - Added `PlacedComponent.isolatedPins?: readonly string[]` (`core/schematic.ts`, `storage/codec.ts`) computed via `findOverlappingPinNames` on canvas drop (`placeComponent`) and component duplicate (`createDuplicateComponentsCommand`), passed `wireIds: []` in `duplicateSelected()` when `selectedComponentIds.length > 0` (preserving pure-wire duplication), respected `isolatedPins` in `compileSchematic()` and `computeRubberBandPlan()`, and cleared `isolatedPins` on drag-move (`MoveWithRubberBandCommand`/`MoveComponentsCommand`) and explicit wire endpoint routing (`CommitWireRouteCommand`) with Undo/Redo snapshots.
4. **Milestone M3 — R2: Extended Zoom-Out (`1%–400%`) & Grid LOD** *(Completed)*:
   - Lowered `MIN_CAMERA_ZOOM`, `FIT_MIN_ZOOM`, `MIN_ZOOM_PERCENT`, and `MIN_CAMERA_ZOOM_PERCENT` to `1%` (`0.01`), removed all hardcoded `25` clamps (`camera.ts`, `PixiSchematicRenderer.ts`), implemented `ZOOM_STOPS` + `stepZoomPercent` (`[1, 2, 5, 10, 15, 20, 25, 50, ..., 400]`), and bounded `SchematicScene.updateGridLayer()` to `5u / 25u / 125u` major grid LOD via `computeGridLod`.
5. **Milestone M4 — R3: Zoom-Pinned IO (`REQ-REND-006`) & `SAMPLE-06` Pinning** *(Completed)*:
   - Implemented `PINNABLE_IO_TYPE_IDS` / `isPinnableIoType` (9 eligible `io_*` types, `io_clock` excluded), `ComponentParams.pinned?: boolean` (`schemaVersion: 1`, stripped before `FlattenedNetlist`), Property Inspector toggle (disabled in `activePeekIc`), `overlayLayer.pinnedLayer` `100%`-scale upright main-display cards (`0x1c2128` backdrop, `0x010409` skirt, `0x93c5fd`/`#3b82f6` border, omitted wires/stubs/pin-labels), expanded viewport culling (`getEffectiveComponentWorldBounds`), inverse-zoom reverse-painter `worldToPinnedLocal` hitboxes, and `pinned: true` on all `256 × io_switch` + `1 × io_dot_matrix_16` in `web/public/samples/dot-matrix-switch-scanner.json` (`T2-P9-04` `>= 35%` vs `Fit` tests).
6. **Milestone M5 — R5: Simple 8-Bit ALU Sample (`SAMPLE-07`, `REQ-STOR-009`)** *(Completed)*:
   - Shipped `web/public/samples/simple-8-bit-alu.json`, updated `web/public/samples/manifest.json` (`7` entries), updated `sampleFixtures.ts` and `6 -> 7` sample assertions (`sampleCatalog.test.ts`, `phase7_t1..t5_*.test.ts`, `phase9_samples.test.ts`), and added `web/src/e2e/phase10_r1_r5.test.ts` updating the E2E allowlist/cap (`39 -> 40`) in `tier1_features.test.ts` and `tier4_scenarios.test.ts`.
7. **Milestone M6 — Final E2E, Tech Lead Audit & Closure** *(Completed)*:
   - Passed `audit-codebase.sh` (`0` violations), `./scripts/check.sh` (`77/77` Rust tests, `1,292/1,292` Vitest across `66` files incl. `40` E2E files & `phase10_r1_r5.test.ts`, `123` Biome files, `0` `svelte-check`/`tsc` errors), `npm --prefix web run build` (`925` Vite modules, `7` samples in `web/dist/samples/`), `validate-wireframes.py` (`49/49` PASS), and `audit-status.sh` (`120/120 [x]`, `0 [~]`, `0 [ ]`).
   - Recorded Tech Lead M6 Audit sign-off (**`PASS WITH MINORS`**, `0` blockers, `0` majors, `3` benign minors), transitioned all `25` pending Phase 10 items + `SAMPLE-06`/`SAMPLE-07` to `[x]` (`120/120 [x]`, `7/7` samples `[x]`) in [STATUS.md](STATUS.md), and closed Phase 10 in [PLAN.md](PLAN.md).

#### Targeted Requirements
- `REQ-STOR-001` – `003`, `005`, `009` *(Verified `[x]`; ID `004` permanently retired)*
- `REQ-EDIT-001`, `003`, `005`, `006`, `007` *(Verified `[x]`)*
- `REQ-REND-005`, `006` *(Verified `[x]`)*
- `REQ-UI-003`, `004` *(Verified `[x]`)*
- `ARCH-003`, `STYLE-TEST-003` *(Verified `[x]`)*
- `COMP-007`, `008`, `010`, `018`, `019`, `020`, `021`, `034`, `036` (`pinned?: boolean`) *(Verified `[x]`)*
- `SAMPLE-06`, `SAMPLE-07` *(Verified `[x]`)*

#### Exit Criteria *(Met)*
- Zero `localStorage` project-save support code or backend-switching UI remains; `IndexedDB` project persistence & `localStorage` UI preferences pass all tests.
- Zoom range `1%–400%`, `FIT_MIN_ZOOM = 0.01`, adaptive `< 25%` zoom steps, and $O(1)$-bounded `5u/25u/125u` grid LOD pass automated tests.
- `REQ-REND-006` zoom pinning works end-to-end for the 9 eligible `io_*` types (excluding `io_clock`), and `dot-matrix-switch-scanner.json` pins all `256 × io_switch` + `1 × io_dot_matrix_16`.
- Component drop and component duplicate create zero electrical connections while drag-over-wires auto-connect and pure-wire duplication remain intact.
- `SAMPLE-07` (`simple-8-bit-alu`) loads cleanly and passes automated E2E behavioral verification (`T1-P9-07`, `T3-P9-08`, `P10-R5-01`, `P10-R5-02`).
- `./scripts/check.sh`, `npm --prefix web run build`, `audit-codebase.sh`, `audit-status.sh` (`120/120 [x]`, `0 [~]`, `0 [ ]`), and `validate-wireframes.py` (`49/49` PASS) pass with zero errors or warnings.

---

### Phase 10 Follow-Up: Corner Pinned HUD, Global Toggle, Sample Pinning & ALU LED Layout *(COMPLETED — Milestones M1–M6 & PM Closure M6.5 Complete; Ready for Final M7 Audit Sign-Off)*
**Objective**: Re-architect IO pinning per [decision-log/010-pinned-hud-global-toggle-and-sample-layout.md](decision-log/010-pinned-hud-global-toggle-and-sample-layout.md) (`009 §3.3`, `§3.4`, and `§5.1` superseded) into a non-overlapping top-right corner Pinned HUD (`pinnedHudLayer`) active across `1%–400%` zoom while preserving schematic components in place, add a non-destructive global `Pinned: ON / OFF` toggle (`UIPreferences.pinnedEnabled`, shortcut `P`), restrict `SAMPLE-06` default pinning solely to `io_dot_matrix_16` (`id: 366`), and shift `SAMPLE-07` ALU status LEDs to `4u` vertical pitch (`y = 19, 23, 27, 31`) with descending zero-crossing channels (`x = 30, 29, 28, 27`).

#### Milestones
1. **Milestone M1 — Track A1 (PM): Decision Log `010`, Specs & Sample Docs** *(Completed)*:
   - Authored [decision-log/010-pinned-hud-global-toggle-and-sample-layout.md](decision-log/010-pinned-hud-global-toggle-and-sample-layout.md) and updated [decision-log/README.md](decision-log/README.md), [REQUIREMENTS.md](REQUIREMENTS.md), [COMPONENTS.md](COMPONENTS.md), [ARCHITECTURE.md](ARCHITECTURE.md), [PLAN.md](PLAN.md), [STATUS.md](STATUS.md), and `docs/samples/{README,dot-matrix-switch-scanner,simple-8-bit-alu}.md` (`audit-status.sh` 100% parity at `120` tracked items).
2. **Milestone M2 — Track A2 (Designer): Wireframes & Visual Spec Sync** *(Completed)*:
   - Updated `docs/wireframes/{README,01-workspace-shell,05-renderer-theme-and-canvas-spec,13-zoom-pinned-io-components}.{md,svg}` and verified `python3 .agents/skills/designer/scripts/validate-wireframes.py` (`14` Markdown specs, `13` SVGs, `87` IDs, `49/49` PASS).
3. **Milestone M3 — Track B1 (Storage + UI/State): Global `Pinned` Toggle & Inspector Copy** *(Completed)*:
   - Added `UIPreferences.pinnedEnabled` (`default: true`, backward-compatible `parseUIPreferences()`), `togglePinnedEnabled()` + `P` shortcut (`workspaceLogic.ts` / `workspace.svelte.ts`), adjacent `.pinned-pill` in `.hud-top-left` (`SchematicViewport.svelte`, disabled during `activePeekIc`), updated `PINNED HUD DISPLAY` / `Pin to corner HUD` copy in `PropertyInspector.svelte`, and `PixiCanvas.svelte` wiring (`pinnedEnabled` + dynamic `hudTopInset`), verified by `preferences.test.ts`, `manager.test.ts`, `workspaceLogic.test.ts`, and `e2e/tier1_features.test.ts` (`T1-F6-05`).
4. **Milestone M4 — Track B2 (Renderer): Corner Pinned HUD, Layout, Culling Bypass & Interaction** *(Completed)*:
   - Added `pinnedHudLayer` as 3rd `stage` child (removing `overlayLayer.pinnedLayer`), pure `computePinnedHudLayout` & `hitTestPinnedHudPoint` (`bounds.ts`, `hitTest.ts`, `index.ts`), `16px` label reserve below labeled cards, dynamic `hudTopInset`, `io_dot_matrix_16` shared `BufferImageSource` + `Texture`, `updateLiveSignals()` off-screen culling exemption (`!worldVisible && !hudVisible`), and screen-first pointer routing (direct actuator pokes, single-click select without drag/marquee, double-click pan to world center), verified by `hitTest.test.ts`, `interaction.test.ts`, `SchematicScene.test.ts`, `PixiSchematicRenderer.test.ts`, and `e2e/tier1_phase3_features.test.ts` (`T1-P10-R3-02`).
5. **Milestone M5 — Track B3 (Curated Samples): `SAMPLE-06` Display-Only Pinning & `SAMPLE-07` ALU LED Layout** *(Completed)*:
   - Updated `web/public/samples/dot-matrix-switch-scanner.json` (`pinned: true` solely on `io_dot_matrix_16` `id: 366`, all `256 × io_switch` unpinned) and `web/public/samples/simple-8-bit-alu.json` (LEDs at `(32, 19/23/27/31)`, `anno_box id: 3` `height: 30`, descending channels `x = 30, 29, 28, 27`), verified by `e2e/phase7_t5_adversarial.test.ts` (`T5-P7-13`, `T5-P7-14`) and `e2e/phase9_samples.test.ts` (`T2-P9-04`, `T1-P9-07`, `T3-P9-08`).
6. **Milestone M6 & M6.5 — Integration, Final E2E & PM Closure** *(Completed)*:
   - Updated `web/src/e2e/tier5_adversarial.test.ts` (`T5-P3-03`) and `web/src/e2e/phase10_r1_r5.test.ts` (`P10-R3-02..04`, `P10-R5-01`), passed `./scripts/check.sh` (`77/77` Rust tests, `66/66` Vitest files / `1,294/1,294` tests, `biome check` `123` files, `0` `svelte-check`/`tsc` errors) + `npm --prefix web run build` (`925` modules), transitioned all `18` `[~]` items + `SAMPLE-06`/`SAMPLE-07` to `[x]` in [STATUS.md](STATUS.md) (`audit-status.sh` `120/120 [x]`, `0 [~]`, `0 [ ]`, `7/7` samples `[x]`), and marked Phase 10 Follow-Up `COMPLETED` in [PLAN.md](PLAN.md).
7. **Milestone M7 — Verification Wave** *(Pending / Running)*:
   - Parallel Reviewer + Challenger + Forensic Auditor + final verification gate (`audit-codebase.sh`, `audit-status.sh`, `validate-wireframes.py`, `./scripts/check.sh`).

#### Targeted Requirements
- `REQ-EDIT-007`, `REQ-REND-005`, `REQ-REND-006`, `REQ-UI-003`, `REQ-STOR-002`, `REQ-STOR-008`, `REQ-STOR-009` *(Verified `[x]`)*
- `ARCH-005`, `STYLE-TEST-003` *(Verified `[x]`)*
- `COMP-007`, `008`, `010`, `018`, `019`, `020`, `021`, `034`, `036` *(Verified `[x]`)*
- `SAMPLE-06`, `SAMPLE-07` *(Verified `[x]`)*

#### Exit Criteria *(Met; M7 Final Audit Sign-Off Pending)*
- Corner Pinned HUD renders at `100%` scale in `pinnedHudLayer` across `1%–400%` zoom when `pinnedEnabled === true`, leaving world components and wires intact and updating off-screen pinned cards without per-frame allocations.
- Global `Pinned: ON / OFF` toggle (`P` shortcut) persists non-destructively in `UIPreferences.pinnedEnabled` (`default: true`) and disables cleanly during `activePeekIc`.
- `SAMPLE-06` pins only `io_dot_matrix_16` (`id: 366`), and `SAMPLE-07` places status LEDs at `(32, 19/23/27/31)` with `anno_box id: 3` `height: 30` and zero-crossing channels `x = 30, 29, 28, 27`.
- `./scripts/check.sh`, `npm --prefix web run build`, `audit-status.sh` (`120/120 [x]`, `0 [~]`, `0 [ ]`), and `validate-wireframes.py` (`49/49` PASS) pass with zero errors or warnings (M7 final audit sign-off pending).

---

### Phase 11: Multiline Note & Inline Note Annotations *(Completed — Milestones M1–M5 & Tech Lead Final Audit Complete)*
**Objective**: Introduce two non-simulation plain-text multiline organizational annotations (`anno_note` compact `2 × 2u` card and `anno_inline_note` `10 × 6u` default / `2..100u` resizable inline text region) under **REQ-EDIT-010**, add focus-trapped plain-text **Modal E (`NoteEditorModal.svelte`, `REQ-UI-007`)** accessible via canvas double-click (in both editable mode and Custom IC Peek read-only mode) or Property Inspector controls, and consolidate `SAMPLE-07` (`simple-8-bit-alu.json`) Opcode Reference (`id: 4`) into a single `18 × 10` `anno_inline_note` per [decision-log/011-multiline-note-elements.md](decision-log/011-multiline-note-elements.md).

#### Milestones
1. **Milestone M1 — Design, Architecture Alignment & PM Specs** *(Completed)*:
   - **Designer**: Authored [14-multiline-notes.md](docs/wireframes/14-multiline-notes.md) + `docs/wireframes/assets/14-multiline-notes.svg` and updated [08-visual-annotations.md](docs/wireframes/08-visual-annotations.md) & [docs/wireframes/README.md](docs/wireframes/README.md).
   - **Tech Lead**: Locked architecture & interface contracts across `web/src/core/`, `web/src/storage/`, `web/src/renderer/`, `web/src/ui/`, and `web/public/samples/simple-8-bit-alu.json` with zero `crates/` or `web/src/worker/` changes (`ARCH-003`).
   - **PM**: Authored [decision-log/011-multiline-note-elements.md](decision-log/011-multiline-note-elements.md), updated [decision-log/README.md](decision-log/README.md), [REQUIREMENTS.md](REQUIREMENTS.md) (`REQ-EDIT-010`, `REQ-UI-007`, `REQ-STOR-009`, `REQ-UI-003`), [COMPONENTS.md](COMPONENTS.md) §8, [PLAN.md](PLAN.md), [STATUS.md](STATUS.md) (`122` tracked items), and [docs/samples/simple-8-bit-alu.md](docs/samples/simple-8-bit-alu.md), and reconciled [14-multiline-notes.md](docs/wireframes/14-multiline-notes.md) & [docs/wireframes/README.md](docs/wireframes/README.md) (`annotationBackLayer` for `anno_inline_note` body text, Priority `3` for `anno_note`).
2. **E2E Testing Track — Requirement-Driven Opaque-Box Suite** *(Completed)*:
   - Added `web/src/e2e/phase11_multiline_notes.test.ts` (`78/78` passing opaque-box tests across Tiers 1–4 & adversarial paths) exercising `anno_note`, `anno_inline_note`, `NoteEditorModal`, Inspector controls, Peek read-only mode, `codec.ts` round-trip, and `SAMPLE-07` (`simple-8-bit-alu.json`), registered in `tier1_features.test.ts` & `tier4_scenarios.test.ts` (`41` total E2E files: `37` `.test.ts` + `4` helpers, `<= 41` cap in `tier1_features.test.ts:1852`).
3. **Milestone M2 — Core Domain, Storage Codec & ALU Sample** *(Completed)*:
   - Extended `AnnotationTypeId`, `ComponentParams.text`, `ANNOTATION_CATALOG` (`40 -> 42`), helpers (`isNoteAnnotationTypeId`, `isResizableAnnotationTypeId`, `normalizeNoteText`, `MAX_NOTE_TEXT_LENGTH = 16_384`), `RotateComponentsCommand` `0°` lock, `mergeComponentParams` surrogate-safe clamping, `compileSchematic` stripping (`web/src/core/`), `schemaVersion: 1` validation (`web/src/storage/codec.ts`), and migrated `web/public/samples/simple-8-bit-alu.json` (`id: 4` `18 × 10` `anno_inline_note`, removing `id: 15..22`), plus unit tests & `catalog.test.ts` updates.
4. **Milestone M3 — PixiJS v8 Renderer & Canvas Interaction** *(Completed)*:
   - Implemented `anno_note` (`componentLayer` card + empty/populated indicator + `labelLayer` caption + Priority `3` hit-testing) and `anno_inline_note` (`annotationBackLayer` frame + optional header/hairline + wrapped/clipped `ownedNoteBodyText` with deterministic `ownedAnnoClipMaskGfx`/`ownedNoteTextStyle` `.destroy()` per `ARCH-005`, Priority `6` header/border/`getInlineNoteBodyHitRect` hit-testing, hollow-interior `marqueeSelect`, 4-corner resize), plus `open-note-editor` double-click deduplication (editable + `readOnly` Peek pan-threshold tracking) across `web/src/renderer/` + unit tests.
5. **Milestone M4 — Svelte 5 UI, Modal E, Inspector & Palette** *(Completed)*:
   - Extended `ModalKind` (`'note-editor'`), `activeNoteComponentId`, `openNoteEditor`, `updateComponentProps` `text` validation/no-op diff (`workspaceLogic.ts`, `workspace.svelte.ts`), created `NoteEditorModal.svelte` (focus-trapped plain `<textarea>`, `Enter`/`Ctrl+Enter`/`Esc`, Peek read-only mode), wired `App.svelte` & `PixiCanvas.svelte`, updated `PropertyInspector.svelte` & `PartsPalette.svelte`, and synced catalog/sample assertions (`workspaceLogic.test.ts`, `tier1_features.test.ts`, `tier2_boundaries.test.ts`, `phase9_samples.test.ts`).
6. **Milestone M5 — E2E Verification, Tier 5 Hardening, Tech Lead Audit & PM Closure** *(Completed)*:
   - Passed `1,383/1,383` Vitest across `67` files (incl. `78/78` in `phase11_multiline_notes.test.ts`), `77/77` Rust tests, `125` Biome files, `0` `svelte-check`/`tsc` errors, `npm --prefix web run build` (`927` modules), `validate-wireframes.py` (`49/49` PASS), and `audit-codebase.sh` (`0` violations).
   - Obtained Tech Lead Final Audit sign-off (**`PASS WITH MINORS`**, `0` blockers, `0` majors, `2` minors; Minor #1 resolved in [decision-log/011](decision-log/011-multiline-note-elements.md) §6 & `STYLE-TEST-003`), closed `REQ-EDIT-010`, `REQ-UI-007`, `REQ-STOR-009`, and `SAMPLE-07` to `[x]` in [STATUS.md](STATUS.md) (`122/122` `[x]`, `audit-status.sh` 100% parity), and marked Phase 11 `COMPLETED` in [PLAN.md](PLAN.md).

#### Targeted Requirements
- `REQ-EDIT-010`, `REQ-UI-007`, `REQ-STOR-009`, `SAMPLE-07` *(Verified `[x]`)*
- `REQ-EDIT-003`, `REQ-EDIT-008`, `REQ-UI-001`, `REQ-UI-003`, `REQ-STOR-003`, `REQ-COMP-004`, `REQ-REND-001`, `ARCH-003`, `ARCH-005`, `STYLE-TEST-003` *(Verified `[x]`)*

#### Exit Criteria *(Met)*
- `anno_note` and `anno_inline_note` appear in `'Annotations'` (`42` total static catalog entries), remain locked at `0°`, strip cleanly in `compileSchematic()` (`ARCH-003`), and round-trip under `schemaVersion: 1` (`codec.ts`).
- `anno_inline_note` renders wrapped/clipped plain text behind wires/gates in `annotationBackLayer` with 4-corner resize (`2..100u`) and hollow-interior marquee; `anno_note` renders `2 × 2u` card in `componentLayer` at Priority `3`.
- Double-clicking either note (editable or Peek read-only) or clicking `Edit Note Text...` / `View Note Text...` in the Inspector opens focus-trapped plain-text `NoteEditorModal.svelte` (`Modal E`) with Undo/Redo support.
- `simple-8-bit-alu.json` consolidates `id: 4` + `id: 15..22` into one `18 × 10` `anno_inline_note` (`id: 4`) with identical compiled netlist and simulation results.
- `./scripts/check.sh`, `npm --prefix web run build`, `audit-codebase.sh`, `audit-status.sh` (`122/122 [x]`), and `validate-wireframes.py` pass with zero errors or warnings.

---

### Phase 12: CPU Components Library Expansion (`COMP-037`–`COMP-047`), Combinatorial `COMP-035`, `SAMPLE-05` Rework & `anno_tunnel` (`REQ-NET-008`) *(Completed — Milestones M1–M6 & Tech Lead Final Audit Complete)*
**Objective**: Prepare the full CPU sampler building blocks per [decision-log/012-cpu-components-library-and-ram-timing.md](decision-log/012-cpu-components-library-and-ram-timing.md): switch `COMP-035` (`mem_rw_64k`) reads to `1-tick` combinatorial lookup with rising-edge write-through and `WriteMemory` `dout` sync, rework `SAMPLE-05` (`hello-world-memory-display`) to `5` active primitives, add `11` new simulation primitives (`COMP-037`–`COMP-047`: `seq_reg_8`, `seq_reg_4`, `seq_pc_8`, `seq_regfile_4x8`, `seq_ring_4`, `dec_2to4`, `dec_3to8`, `mux_4to1_8`, `mux_8to1_1`, `io_ascii_input` with default `65` + keyboard capture + Corner HUD pinning, and `io_const_1`), and add scope-isolated named net tunnels (`anno_tunnel`, `REQ-NET-008`).

#### Milestones
1. **Milestone M1 — Specs, Decision Log `012` & Wireframes** *(Completed)*:
   - **PM** *(Completed)*: Authored [decision-log/012-cpu-components-library-and-ram-timing.md](decision-log/012-cpu-components-library-and-ram-timing.md) + [decision-log/README.md](decision-log/README.md); updated [COMPONENTS.md](COMPONENTS.md), [REQUIREMENTS.md](REQUIREMENTS.md), [IPC_PROTOCOL.md](IPC_PROTOCOL.md), [PLAN.md](PLAN.md), and [STATUS.md](STATUS.md) (`134` tracked items, `audit-status.sh` 100% parity).
   - **Designer** *(Completed)*: Authored `docs/wireframes/15-cpu-components-library-and-tunnels.{md,svg}`, updated `docs/wireframes/13-zoom-pinned-io-components.md` (`9 -> 10` pinnable IO types) and `docs/wireframes/README.md`, and verified `validate-wireframes.py` (`16` specs, `15` SVGs, `101` IDs, `49/49` PASS).
2. **Milestone M2 — Headless Core & Storage (`Catalog` sub-stage)** *(Completed)*:
   - Extended `web/src/core/{schematic,netlist,catalog,compiler,commands,index}.ts` (`COMP-037`–`047`, `TUNNEL_CATALOG`, `TunnelTypeId`/`isTunnelTypeId`, `PINNABLE_IO_TYPE_IDS` `9 -> 10`, scope-local trimmed case-sensitive `anno_tunnel` unioning & stripping in `compileScope`, `RotateComponentsCommand` & `isolatedPins` support for `anno_tunnel`) and `web/src/storage/codec.ts` (`io_ascii_input` `params.value`/`pinned`, `anno_tunnel` rotation, excluding `io_const_1`/`anno_tunnel` from `pinned`), verified by `web/src/core/*.test.ts` and `web/src/storage/codec.test.ts`.
3. **Milestone M3 — Rust Engine, Wasm & Worker (`Sim Engine` sub-stage)** *(Completed)*:
   - Updated `crates/sim-core/src/{types,netlist,engine}.rs`: enlarged `MAX_COMPONENT_OUTPUTS = 16` + `OutputNodes::from_16`, implemented `COMP-037`–`047` (`IoAsciiInput` default `65`), and updated `MemRw64k` (`COMP-035`) to combinatorial read + rising-edge write-through + `a0..a15`/`clk` fanout + `write_memory_slice` `dout` enqueue.
   - Updated `crates/sim-wasm/src/{dto,lib}.rs`, rebuilt Wasm (`./scripts/build-wasm.sh`), and synced `web/src/worker/{mockSimEngine,sim.worker}.ts` (`crates/sim-core/tests/*`, `crates/sim-wasm/tests/wasm_ffi.rs`, `web/src/worker/__tests__/*.test.ts` PASS).
4. **Milestone M4 — PixiJS v8 Renderer & Svelte 5 UI (`Render/UX` sub-stage)** *(Completed)*:
   - Extended `web/src/renderer/{theme,bounds,assets,hitTest,interaction,SchematicScene,PixiSchematicRenderer,index}.ts`: cached symbols/trapezoids/reverse-tapered decoders/`anno_tunnel` net-tag + warning pill, dirty-checked live readouts (`seq_reg_*`, `seq_pc_8`, `seq_regfile_4x8`, `seq_ring_4`, `io_ascii_input`), world & HUD `ascii-capture` actuator hit-zone + focus ring, and `PINNED_DISPLAY_SPECS.io_ascii_input`.
   - Extended `web/src/ui/components/{PartsPalette,PropertyInspector,PixiCanvas}.svelte` and `web/src/ui/state/{workspaceLogic,workspace.svelte,inspectorHelpers}.ts`: `armedAsciiInputId` headless capture/disarm lifecycle in `WorkspaceLogic`, `65` default-byte fallbacks, Inspector capture toggle + byte presets + `anno_tunnel` panel, and palette icons (`web/src/renderer/*.test.ts`, `web/src/ui/state/workspaceLogic.test.ts` PASS).
5. **Milestone M5 — `SAMPLE-05` Rework & E2E Suites** *(Completed)*:
   - Reworked `web/public/samples/hello-world-memory-display.json` and `docs/samples/hello-world-memory-display.md` to `5` active primitives (`"Hello World     \x00\xFF"`, no `gate_not`, `gate_and_8.out -> Addr Counter.rst + ASCII Display.rst`).
   - Updated Phase 8/9/10 & Tier 1/2 assertions (`42 -> 54` catalog, `<= 42` E2E file cap) and added `web/src/e2e/phase12_cpu_components.test.ts` (`10/10` PASS; `phase9_samples.test.ts` `8/8` PASS).
6. **Milestone M6 — Tech Lead Audit & PM Closure** *(Completed)*:
   - Passed Tech Lead Final Audit (**`PASS`**, `0` blockers, `0` majors, `0` minors), `audit-codebase.sh` (`0` violations), `./scripts/check.sh` (`85/85` Rust tests, `68/68` Vitest files / `1,405/1,405` tests, Biome/svelte-check/tsc `0` errors), `validate-wireframes.py` (`16` specs/`15` SVGs PASS), and `audit-status.sh` (`134/134` `[x]`, `0` `[~]`, `0` `[ ]`, `7/7` samples `[x]`), closing Phase 12 in [STATUS.md](STATUS.md) and [PLAN.md](PLAN.md).

#### Targeted Requirements
- `COMP-037`–`COMP-047`, `COMP-035` *(combinatorial read rework)*, `REQ-NET-008` *(anno_tunnel)* *(Verified `[x]`)*
- `REQ-REND-006` *(`9 -> 10` pinnable IO types)*, `REQ-STOR-008`, `SAMPLE-05` *(`5`-primitive rework)* *(Verified `[x]`)*
- `REQ-COMP-001`–`004`, `REQ-SIM-001`–`011`, `REQ-EDIT-003`, `REQ-EDIT-007`, `REQ-REND-001`, `REQ-UI-001`, `REQ-UI-003`, `ARCH-002`–`005`, `IPC-006`, `STYLE-*` *(Verified `[x]`)*

#### Exit Criteria *(Met)*
- All `COMP-037`–`COMP-047` rows `[x]` across `Catalog`, `Render/UX`, and `Sim Engine`, plus `COMP-035`, `REQ-NET-008`, `REQ-REND-006`, `REQ-STOR-008`, and `SAMPLE-05` `[x]` in [STATUS.md](STATUS.md).
- `bash .agents/skills/pm/scripts/audit-status.sh` exits `0` (`134/134 [x]`, `100%` parity), `validate-wireframes.py` passes, `audit-codebase.sh` passes, and `./scripts/check.sh` passes with zero errors/warnings.

---

### Phase 13: Simple 8-Bit CPU Curated Sample (`SAMPLE-08`, `REQ-STOR-010`) *(Completed — Milestones M1–M5 Complete)*
**Objective**: Design, deterministically generate, document, and E2E-verify the **`SAMPLE-08` (`simple-cpu-ascii-dot-matrix`)** curated sample project per [decision-log/013-cpu-sample-circuit.md](decision-log/013-cpu-sample-circuit.md): a stored-program 4-phase (`seq_ring_4`, `io_clock` `halfPeriodTicks: 5`) 8-bit CPU built from `38` active primitives + `anno_tunnel`, executing a 16-bit 8-instruction ISA from Harvard `PROG_FONT_ROM` (`0x0000..0x0063` program + `0x2000..0x7E1F` 95-glyph `16×16` ASCII font), caching `last_char`/`render_count` in `DATA_RAM` (`0x0000..0x0001`), and rendering live keystrokes from pinned `io_ascii_input` onto pinned `io_dot_matrix_16`.

#### Milestones
1. **Milestone M1 — Specs, Decision Log `013` & Verification Heap Cap** *(Completed)*:
   - **PM**: Authored [decision-log/013-cpu-sample-circuit.md](decision-log/013-cpu-sample-circuit.md) and indexed it in [decision-log/README.md](decision-log/README.md); added `REQ-STOR-010` to [REQUIREMENTS.md](REQUIREMENTS.md), `SAMPLE-08` and Phase 13 tracking to [STATUS.md](STATUS.md) and [PLAN.md](PLAN.md); bumped default `NODE_OPTIONS` heap cap `512 -> 1024` MB in `scripts/check.sh` and [DEVELOPMENT.md](DEVELOPMENT.md).
2. **Milestone M2 — Visual Layout & Sample Picker Wireframes** *(Completed)*:
   - **Designer**: Updated `docs/wireframes/09-sample-project-picker.{md,svg}`, `docs/wireframes/README.md`, and `.agents/skills/designer/scripts/validate-wireframes.py` (`7 -> 8` samples, `REQ-STOR-010`, `49 -> 50` core UI IDs; `16` specs, `15` SVGs — `PASS`), and specified the 5-region `anno_box` layout, `anno_label` callouts, `anno_inline_note` ISA/memory/port card, and `io_ascii_input` / `io_dot_matrix_16` Corner HUD pinning.
3. **Milestone M3 — CPU Generator, Bundle, Manifest & Sample Documentation** *(Completed)*:
   - **Coder**: Implemented pure Node ESM generator/assembler `scripts/generate-cpu-sample.mjs` (supporting `--check`, `170,802` B), emitted `web/public/samples/simple-cpu-ascii-dot-matrix.json` (`38` active primitives, `0` compiler diagnostics, `0` wire overlaps, `0` mid-wire pin crossings), appended `SAMPLE-08` to `web/public/samples/manifest.json` (`8` entries), authored `docs/samples/simple-cpu-ascii-dot-matrix.md`, and registered `SAMPLE-08` in `docs/samples/README.md`.
4. **Milestone M4 — E2E & Catalog Verification Suite** *(Completed)*:
   - **Test Writer**: Updated `7 -> 8` manifest assertions (`web/src/storage/sampleCatalog.test.ts`, `phase7_t1..t5`, `phase9_samples`, `phase10_r1_r5`), bumped `web/src/e2e/` cap `42 -> 43` in `tier1_features.test.ts` & `tier4_scenarios.test.ts`, and added `web/src/e2e/phase13_cpu_sample.test.ts` (`7/7`: `T1-P13-01`..`T5-P13-06`, `T1-P13-07`) verifying clean load, geometry invariants, boot `'A'` render + RAM writes, live `'A' -> 'Z' -> ' ' -> '?' -> '7' -> '@' -> 'a' -> '~'` updates, mid-render preemption & rapid burst recovery, idle stability, `workspace.reset()`, canvas `RESET` `io_button`, import/export round-trip, and `WasmSimBackend` vs `MockSimBackend` byte-identical parity.
5. **Milestone M5 — Final Audit & PM Closure** *(Completed)*:
   - **Tech Lead & PM**: Verified `./scripts/check.sh` (`85/85` Rust, `69/69` Vitest / `1,412/1,412` tests, Biome/svelte-check/tsc `0` errors), `npm --prefix web run build`, `bash .agents/skills/tech-lead/scripts/audit-codebase.sh`, `python3 .agents/skills/designer/scripts/validate-wireframes.py` (`16` specs/`15` SVGs/`50/50` core IDs PASS), `node scripts/generate-cpu-sample.mjs --check`, and `bash .agents/skills/pm/scripts/audit-status.sh` (`135/135 [x]`, `0 [~]`, `0 [ ]`, `8/8` samples `[x]`); transitioned `REQ-STOR-010` and `SAMPLE-08` to `[x]` in [STATUS.md](STATUS.md) and closed Phase 13 in [PLAN.md](PLAN.md).

#### Targeted Requirements
- `REQ-STOR-010`, `SAMPLE-08` *(Verified `[x]`)*
- `REQ-STOR-003`, `REQ-STOR-005`, `REQ-STOR-007`, `REQ-NET-002`, `REQ-NET-008`, `REQ-EDIT-004`, `REQ-EDIT-009`, `REQ-EDIT-010`, `REQ-REND-004`, `REQ-REND-006`, `REQ-UI-005`, `REQ-UI-006`, `COMP-035`, `COMP-037`–`047`, `STYLE-TEST-003` *(Verified `[x]`)*

#### Exit Criteria *(Met)*
- `node scripts/generate-cpu-sample.mjs --check` passes and `web/public/samples/manifest.json` contains `8` valid curated samples ending with `simple-cpu-ascii-dot-matrix`.
- `web/src/e2e/phase13_cpu_sample.test.ts` (`7/7`) passes all acceptance checks against both `WasmSimBackend` and `MockSimBackend` with zero compiler diagnostics, zero wire overlaps, and zero mid-wire pin crossings.
- `./scripts/check.sh`, `npm --prefix web run build`, `audit-codebase.sh`, `validate-wireframes.py`, and `audit-status.sh` (`135/135 [x]`, `8/8` samples `[x]`) all exit `0`.
