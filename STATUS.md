# Implementation Status Tracker (`STATUS.md`)

**Last Verified**: `2026-11-24` (`607/607` Vitest across `40` files, incl. `418/418` E2E across `14` files [`345/345` Phase 1–3 + `73/73` Phase 4] + `46/46` Rust tests [`35` `sim-core` + `11` `sim-wasm`] + `vite build` + `audit-codebase.sh` + `audit-status.sh` + `validate-wireframes.py` PASS)

**Companion Documents**:
- [PLAN.md](PLAN.md) — Active roadmap, milestones, and next steps
- [decision-log/README.md](decision-log/README.md) — Chronological decision log, resolved ambiguities & Phase 3/4 follow-ups
- [REQUIREMENTS.md](REQUIREMENTS.md) — Functional requirements (`REQ-*`)
- [ARCHITECTURE.md](ARCHITECTURE.md) — Architecture & IPC specifications (`ARCH-*`, `IPC-*`)
- [IPC_PROTOCOL.md](IPC_PROTOCOL.md) — Normative UI ↔ Simulation Worker wire & `SharedArrayBuffer` protocol
- [COMPONENTS.md](COMPONENTS.md) — Built-in component specifications (`COMP-*`)
- [CODE_STYLE.md](CODE_STYLE.md) — Coding style, lint & test standards (`STYLE-*`)

**Status Legend**:
- `[ ]` **Missing** — Not yet implemented
- `[~]` **In Progress** — Partially implemented or awaiting verification/tests
- `[x]` **Implemented** — Implemented and verified with automated tests/checks

---

## Summary Rollup

| Specification Domain | Source Document | Total | `[x]` Implemented | `[~]` In Progress | `[ ]` Missing |
| :--- | :--- | :---: | :---: | :---: | :---: |
| System Scope (`REQ-SYS-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) | 4 | 4 | 0 | 0 |
| Simulation Engine (`REQ-SIM-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) | 11 | 11 | 0 | 0 |
| Netlist & Subcircuits (`REQ-NET-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) | 7 | 7 | 0 | 0 |
| Schematic Editing (`REQ-EDIT-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) | 8 | 8 | 0 | 0 |
| Rendering (`REQ-REND-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) | 5 | 4 | 0 | 1 |
| UI Chrome (`REQ-UI-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) | 4 | 4 | 0 | 0 |
| Persistence (`REQ-STOR-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) | 4 | 4 | 0 | 0 |
| Component Rules (`REQ-COMP-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) | 4 | 4 | 0 | 0 |
| Architecture (`ARCH-*`) | [ARCHITECTURE.md](ARCHITECTURE.md) | 6 | 6 | 0 | 0 |
| Worker & IPC (`IPC-*`) | [ARCHITECTURE.md](ARCHITECTURE.md) | 7 | 7 | 0 | 0 |
| Built-In Components (`COMP-*`) | [COMPONENTS.md](COMPONENTS.md) | 10 | 10 | 0 | 0 |
| Engineering & Style (`STYLE-*`) | [CODE_STYLE.md](CODE_STYLE.md) | 16 | 16 | 0 | 0 |
| **Total** | **All Specs** | **86** | **85** | **0** | **1** |

---

## 1. Product & Functional Requirements (`REQUIREMENTS.md`)

### 1.1 System Scope (`REQ-SYS-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[x]` | **REQ-SYS-001** | Browser-Native Operation | Phase 1–4 | Client-side Svelte 5 UI, PixiJS v8 `<PixiCanvas>`, TS core/compiler, storage & Rust/Wasm worker (`crates/sim-core`, `crates/sim-wasm`, `web/src/worker/wasmEngine.ts`) execute 100% in browser (`vite build`, `607/607` Vitest, `./scripts/dev.sh --static` COOP/COEP + `.wasm` MIME PASS) |
| `[x]` | **REQ-SYS-002** | Architecture Compliance | Phase 1–4 | `ARCH-001`–`006` & `IPC-001`–`007` across `crates/sim-core/`, `crates/sim-wasm/`, `web/src/{core,worker,renderer,ui}/` verified (`audit-codebase.sh`, `46/46` Rust, `607/607` Vitest PASS) |
| `[x]` | **REQ-SYS-003** | Component Catalog Compliance | Phase 2–4 | `COMP-001`–`010` catalog (`web/src/core/catalog.ts`), PixiJS visuals (`web/src/renderer/`), & Rust `sim-core` (`crates/sim-core/src/engine.rs`) verified (`46/46` Rust, `607/607` Vitest incl. `phase4_sim_t1..t5` PASS) |
| `[x]` | **REQ-SYS-004** | Engineering & Style Compliance | Phase 1–4 | `./scripts/check.sh` & `audit-codebase.sh` PASS (`46/46` Rust incl. `proptest`, `92` Biome files, `svelte-check`/`tsc` `0` errors, `607/607` Vitest across `40` files) |

### 1.2 Simulation Engine & Timing (`REQ-SIM-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[x]` | **REQ-SIM-001** | 2-State Binary Logic | Phase 4 | `crates/sim-core/src/types.rs` (`LogicLevel::{Low, High}` `#[repr(u8)]`), `engine.rs`, `web/src/core/ids.ts`; `domain_and_netlist.rs` (`logic_level_and_domain_enums_cover_all_variants`), `engine_simulation.rs`, `e2e/phase4_sim_t1_features.test.ts` |
| `[x]` | **REQ-SIM-002** | Undriven Node Default | Phase 4 | `crates/sim-core/src/engine.rs` (`SimEngine` initializes undriven nodes `Low`); `engine_simulation.rs` (`undriven_nodes_default_low_and_shared_input_fanout_deduplicated`, `comp_001_to_006_exhaustive_truth_tables_and_tick0_settling`), `e2e/phase4_sim_t1_features.test.ts` (`T1-P4-C1`) |
| `[x]` | **REQ-SIM-003** | 1-Bit Engine Primitives | Phase 1, 4 | `crates/sim-core/src/{types,netlist}.rs` (`BitWidth::ONE`, `UnsupportedBitWidth`), `web/src/core/netlist.ts`; `domain_and_netlist.rs`, `wasm_ffi.rs` (`ffi_adversarial_boundaries_*`), `e2e/phase4_sim_t2_boundaries.test.ts` |
| `[x]` | **REQ-SIM-004** | Unified Gate-Delay Tick | Phase 4 | `crates/sim-core/src/engine.rs` (`Tick(u64)`, 4-phase `T -> T+1` & `Tick(0)->Tick(1)` settling); `engine_simulation.rs` (`multi_level_combinational_chain_ripples_one_tick_per_gate`, `comp_001_to_006_*`), `e2e/phase4_sim_t1_features.test.ts` (`T1-P4-A6`) |
| `[x]` | **REQ-SIM-005** | Event-Driven Propagation | Phase 4 | `crates/sim-core/src/engine.rs` (`fanout` + epoch-deduplicated `current_queue`/`next_queue` + `clear_idle_queue()`); `engine_simulation.rs` (`undriven_nodes_default_low_and_shared_input_fanout_deduplicated`), `engine_proptest.rs` (`prop_differential_parity_against_naive_full_scan_oracle`) |
| `[x]` | **REQ-SIM-006** | Asynchronous Feedback Support | Phase 4 | `crates/sim-core/src/engine.rs`; `engine_simulation.rs` (`cross_coupled_nand_and_nor_sr_latches_set_hold_reset`, `async_feedback_one_gate_not_self_loop_and_three_gate_rings`), `e2e/phase4_sim_t1_features.test.ts` (`T1-P4-B5`), `phase4_sim_t5_adversarial.test.ts` (`T5-P4-03`) |
| `[x]` | **REQ-SIM-007** | Engine-Owned Clock Scheduling | Phase 4 | `crates/sim-core/src/engine.rs` (`ClockRuntime`, `HalfPeriodTicks(NonZeroU64)`); `engine_simulation.rs` (`io_clock_half_period_one_and_five_with_downstream_not_and_led`), `e2e/phase4_sim_t1_features.test.ts` (`T1-P4-A5`, `T1-P4-B2`) |
| `[x]` | **REQ-SIM-008** | Idle Clock Fast-Forwarding | Phase 4 | `crates/sim-core/src/engine.rs` ($O(1)$ idle fast-forward in `advance_ticks` & `step_clock_edge`); `engine_simulation.rs` (`fast_forward_step_clock_edge_budgets_and_copy_node_states`, `u64_max_tick_saturation_with_active_clocks`), `e2e/phase4_sim_t1_features.test.ts` (`T1-P4-B3`) |
| `[x]` | **REQ-SIM-009** | Multi-Speed Continuous Execution | Phase 4 | `TopBar.svelte` 1 Hz–25 MHz log slider & `GHz` formatter, `sim.worker.ts` `65_536n` MHz+ batching & `achievedMilliHz`, `crates/sim-core/src/engine.rs` (`advance_ticks`); `wasmEngine.test.ts`, `workspaceLogic.test.ts`, `e2e/phase4_sim_t1_features.test.ts` (`T1-P4-D5`, `T1-P4-E2`), `phase4_sim_t4_workloads.test.ts` |
| `[x]` | **REQ-SIM-010** | Transport & Stepping Modes | Phase 1, 4 | Run, Pause, `StepTick`, `StepClockEdge` (`no_clocks`/`budget_exhausted`/`clock_edge_reached`), `Reset` (`heldButtons` fence) across `TopBar.svelte`, `StatusStrip.svelte`, `SimulationClient`, `sim.worker.ts`, `WasmSimEngine`, `SimEngine`; `engine_simulation.rs`, `wasm_ffi.rs`, `client.test.ts`, `e2e/phase4_sim_t1`–`t5` |
| `[x]` | **REQ-SIM-011** | Live Hot-Reload State Continuity | Phase 4 | `crates/sim-core/src/engine.rs` (`LoadMode::PreserveState` keyed by `(ComponentId, ComponentKindId)`), `web/src/core/compiler.ts` (`internedPaths`); `engine_simulation.rs` (`preserve_state_*`), `engine_proptest.rs` (`prop_preserve_state_identity_reload_invariance`), `e2e/phase4_sim_t1` (`T1-P4-C3..C5`), `phase4_sim_t5_adversarial.test.ts` (`T5-P4-02`, `T5-P4-05`) |

### 1.3 Netlist Compilation & Subcircuits (`REQ-NET-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[x]` | **REQ-NET-001** | Dense Node Compilation | Phase 3 | `web/src/core/compiler.ts` (`compileSchematic` dense `0..N-1` `NodeId` allocation); `compiler.test.ts`, `e2e/tier1_features.test.ts`, `e2e/tier4_scenarios.test.ts` |
| `[x]` | **REQ-NET-002** | Multi-Driver Contention Prevention | Phase 3 | `web/src/core/compiler.ts` (`MULTI_DRIVER_CONTENTION` + `conflictedWireIds`), `web/src/renderer/SchematicScene.ts` (dashed-red contention overlay), `SchematicViewport.svelte` banner + Undo; `compiler.test.ts`, `SchematicScene.test.ts`, `e2e/tier1_features.test.ts`, `tier2_boundaries.test.ts`, `tier4_scenarios.test.ts` |
| `[x]` | **REQ-NET-003** | Bus-Extensible Pin & Wire Schema | Phase 1, 3 | `web/src/core/netlist.ts` (`NetlistPinBinding`), `web/src/core/schematic.ts` (`WireSegment.bitWidth: 1`), `web/src/storage/codec.ts`; `netlist` & `compiler.test.ts` |
| `[x]` | **REQ-NET-004** | Custom Subcircuit (IC) Packaging | Phase 2, 3 | `web/src/ui/modals/PackageIcModal.svelte`, `web/src/core/compiler.ts` (`validateCustomIcForPackaging`), `commands.ts` (`SaveCustomIcCommand`), `workspaceLogic.ts`; `e2e/tier1_features.test.ts`, `tier2_boundaries.test.ts` |
| `[x]` | **REQ-NET-005** | Recursive Subcircuit Flattening | Phase 3 | `web/src/core/compiler.ts` (recursive flattener + `\x1f` `internedPaths`); `compiler.test.ts`, `e2e/tier4_scenarios.test.ts`, `tier5_adversarial.test.ts` |
| `[x]` | **REQ-NET-006** | Subcircuit Cycle Rejection | Phase 3 | `web/src/core/compiler.ts` (`detectCustomIcCycle` 3-color DFS), `PackageIcModal.svelte`, `web/src/storage/bundle.ts`; `compiler.test.ts`, `bundle.test.ts`, `e2e/tier2_boundaries.test.ts` |
| `[x]` | **REQ-NET-007** | Subcircuit Input & Output Port Markers | Phase 3 | `web/src/core/catalog.ts` (`port_input`, `port_output`), `compiler.ts` (`extractSortedPorts` Y-then-X, stripped from `FlattenedNetlist`), `PartsPalette.svelte`, `PackageIcModal.svelte`; `compiler.test.ts`, `e2e/tier4_scenarios.test.ts` |

### 1.4 Schematic Editing & Wiring (`REQ-EDIT-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[x]` | **REQ-EDIT-001** | Infinite Grid Viewport | Phase 3 | `web/src/renderer/{camera,SchematicScene,interaction}.ts` (pan, cursor-centered zoom `25%–400%`, `Fit`, LOD grid), `PixiCanvas.svelte`, `SchematicViewport.svelte`, `workspaceLogic.ts` (`fitToView`, `'f'`); `camera.test.ts`, `interaction.test.ts`, `workspaceLogic.test.ts` |
| `[x]` | **REQ-EDIT-002** | Live Editing While Running | Phase 3, 4 | Live PixiJS canvas dragging/rubber-banding/wiring & schematic edits hot-reload `FlattenedNetlist` (`preserveState`) into `WasmSimEngine` while `isRunning` (`workspaceLogic.ts`, `PixiCanvas.svelte`, `sim.worker.ts`, `crates/sim-core/src/engine.rs`; `workspaceLogic.test.ts`, `e2e/tier4_scenarios.test.ts`, `e2e/phase4_sim_t1_features.test.ts` `T1-P4-C3`/`C4`, `phase4_sim_t4_workloads.test.ts`) |
| `[x]` | **REQ-EDIT-003** | Component Manipulation | Phase 3 | Place, single/additive/marquee/wire select, drag-move, rotate `0°/90°/180°/270°`, duplicate with `collectInternalWireIds`, delete components/wires in `commands.ts`, `web/src/renderer/{hitTest,interaction}.ts`, `workspaceLogic.ts`, `PropertyInspector.svelte`; `commands.test.ts`, `hitTest.test.ts`, `interaction.test.ts`, `workspaceLogic.test.ts` |
| `[x]` | **REQ-EDIT-004** | Manhattan Orthogonal Wiring | Phase 3 | `web/src/core/routing.ts` (`buildManhattanPath`, `pointsToWireSegments`), `commands.ts` (`CommitWireRouteCommand`), `web/src/renderer/{interaction,SchematicScene}.ts` (`Wire (W)` snap + `◆` waypoints), `workspaceLogic.ts`; `routing.test.ts`, `commands.test.ts`, `interaction.test.ts`, `workspaceLogic.test.ts` |
| `[x]` | **REQ-EDIT-005** | T-Junctions & Net Merging | Phase 3 | `web/src/core/routing.ts` (`planWireSplitCommit`, `normalizeWireSegments`, `computeJunctionPoints`), `compiler.ts` (`wireNodes`/`junctionPoints`), `web/src/renderer/SchematicScene.ts`, `workspaceLogic.ts`; `routing.test.ts`, `compiler.test.ts`, `SchematicScene.test.ts`, `workspaceLogic.test.ts` |
| `[x]` | **REQ-EDIT-006** | Rubber-Banding Connected Wires | Phase 3 | `web/src/core/rubberband.ts` (`computeRubberBandPlan` Z-doglegs & rigid translation), `commands.ts` (`MoveWithRubberBandCommand`), `web/src/renderer/interaction.ts`, `workspaceLogic.ts`; `rubberband.test.ts`, `commands.test.ts`, `interaction.test.ts`, `workspaceLogic.test.ts` |
| `[x]` | **REQ-EDIT-007** | Hybrid Actuator vs. Frame Hit-Testing | Phase 3 | `web/src/renderer/{hitTest,interaction}.ts` (inner actuator > pin > body > wire, `pointerupoutside`/`pointercancel`/`blur` release), `PixiCanvas.svelte`, `workspaceLogic.ts`; `hitTest.test.ts`, `interaction.test.ts`, `workspaceLogic.test.ts` |
| `[x]` | **REQ-EDIT-008** | Undo / Redo History | Phase 3 | `web/src/core/commands.ts` (bounded `CommandHistory` max `100` preserving `ComponentId` across `11` commands incl. `CommitWireRouteCommand` & `MoveWithRubberBandCommand`), `TopBar.svelte`, `workspaceLogic.ts`; `commands.test.ts`, `workspaceLogic.test.ts`, `e2e/tier1_features.test.ts`, `tier2_boundaries.test.ts` |

### 1.5 Visual Feedback & Rendering (`REQ-REND-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[x]` | **REQ-REND-001** | 60fps Cached-Geometry Rendering | Phase 3 | `web/src/renderer/{assets,SchematicScene,PixiSchematicRenderer}.ts` (`autoStart: false`, cached `GraphicsContext`/textures), `PixiCanvas.svelte`, `workspaceLogic.ts` (`registerFrameHook` single-`rAF`); `assets.test.ts`, `SchematicScene.test.ts`, `PixiSchematicRenderer.test.ts`, `workspaceLogic.test.ts` |
| `[x]` | **REQ-REND-002** | Live Wire & Pin State Coloring | Phase 3 | `web/src/core/compiler.ts` (`wireNodes`), `web/src/renderer/SchematicScene.ts` (zero-alloc `.tint` + optimistic switch/button overlays), `PropertyInspector.svelte`; `SchematicScene.test.ts`, `compiler.test.ts` |
| `[x]` | **REQ-REND-003** | Hardware Illumination & Glow | Phase 3 | `web/src/renderer/{theme,assets,SchematicScene}.ts` (`blendMode: 'add'` halo & `RENDERER_LED_COLORS`), `tokens.css`, `PropertyInspector.svelte`; `theme.test.ts`, `assets.test.ts`, `SchematicScene.test.ts` |
| `[ ]` | **REQ-REND-004** | Crisp Pixel-Screen Scaling | Future / Ext | Future extension beyond MVP |
| `[x]` | **REQ-REND-005** | Off-Screen Viewport Culling | Phase 3 | `web/src/renderer/camera.ts` (`getViewportWorldBounds`, `rectsIntersect`), `SchematicScene.ts` (`±48px` frustum culling + 4-tier zoom LOD); `camera.test.ts`, `SchematicScene.test.ts` |

### 1.6 Application UI Chrome (`REQ-UI-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[x]` | **REQ-UI-001** | Searchable Parts Palette | Phase 2 | `web/src/ui/components/PartsPalette.svelte`, `web/src/core/catalog.ts` (`searchCatalog`), `workspaceLogic.ts`; `validate-wireframes.py`, `e2e/tier1_features.test.ts`, `tier2_boundaries.test.ts` |
| `[x]` | **REQ-UI-002** | Simulation Transport & Telemetry Bar | Phase 2 | `web/src/ui/components/TopBar.svelte`, `workspaceLogic.ts`, `SimulationClient`; `validate-wireframes.py`, `e2e/tier1_features.test.ts`, `tier2_boundaries.test.ts` |
| `[x]` | **REQ-UI-003** | Property Inspector | Phase 2 | `web/src/ui/components/PropertyInspector.svelte` (Modes A1/A2/A3, `Inspect Internal Circuit` peek, Mode A3 retirement), `workspaceLogic.ts`; `validate-wireframes.py`, `workspaceLogic.test.ts`, `e2e/tier1_features.test.ts`, `tier2_boundaries.test.ts`, `tier5_adversarial.test.ts` |
| `[x]` | **REQ-UI-004** | Project Manager | Phase 2 | `web/src/ui/modals/{ProjectManagerModal,PackageIcModal,QuotaExceededModal}.svelte`, `modalFocus.ts`, `workspaceLogic.ts`; `modalFocus.test.ts`, `e2e/tier1_features.test.ts`, `tier2_boundaries.test.ts`, `tier5_adversarial.test.ts` |

### 1.7 Persistence & Portability (`REQ-STOR-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[x]` | **REQ-STOR-001** | Dual Browser Project Storage (`IndexedDB` & `localStorage`) | Phase 2 | `web/src/storage/{indexedDbStore,localStorageStore,manager}.ts`; `indexedDbStore.test.ts`, `localStorageStore.test.ts`, `manager.test.ts`, `e2e/tier1_features.test.ts`, `tier2_boundaries.test.ts` |
| `[x]` | **REQ-STOR-002** | UI Preferences Persistence | Phase 2 | `web/src/storage/preferences.ts`, `workspaceLogic.ts`; `preferences.test.ts`, `e2e/tier1_features.test.ts` |
| `[x]` | **REQ-STOR-003** | Self-Contained JSON Export & Import | Phase 2 | `web/src/storage/bundle.ts`, `manager.ts`; `bundle.test.ts`, `e2e/tier1_features.test.ts`, `tier2_boundaries.test.ts`, `tier4_scenarios.test.ts` |
| `[x]` | **REQ-STOR-004** | Graceful `localStorage` Quota Handling | Phase 2 | `web/src/storage/localStorageStore.ts` (atomic snapshot rollback + `QuotaExceededStorageError`), `manager.ts` (`SaveResult`), `QuotaExceededModal.svelte`; `localStorageStore.test.ts`, `e2e/tier1_features.test.ts`, `tier2_boundaries.test.ts`, `tier4_scenarios.test.ts` |

### 1.8 Component Library Rules (`REQ-COMP-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[x]` | **REQ-COMP-001** | Normative Component Catalog | Phase 2–4 | `web/src/core/catalog.ts`, `web/src/renderer/{assets,SchematicScene}.ts`, `crates/sim-core/src/{types,netlist,engine}.rs`; `catalog.test.ts`, `domain_and_netlist.rs` (`component_kind_id_catalog_metadata_matches_spec`), `engine_simulation.rs`, `e2e/phase4_sim_t1_features.test.ts` (`T1-P4-A1..A5`) |
| `[x]` | **REQ-COMP-002** | Shared `typeId` Identity | Phase 1–4 | Canonical `typeId`s shared across `core/`, `storage/`, `worker/`, `renderer/`, `ui/`, `crates/sim-wasm/src/dto.rs`, and `crates/sim-core/src/types.rs` (`ComponentKindId::from_type_id`); `domain_and_netlist.rs` (`validates_all_ten_component_kinds_in_single_netlist`) |
| `[x]` | **REQ-COMP-003** | Backward-Compatible Catalog Growth | Phase 1–4 | `schemaVersion: 1`, `NetlistPinBinding`, `storage/codec.ts`, `crates/sim-core/src/netlist.rs` (`UnsupportedSchemaVersion`, `UnknownComponentType`), and `crates/sim-wasm/src/dto.rs`; `wasm_ffi.rs`, `e2e/phase4_sim_t2_boundaries.test.ts` |
| `[x]` | **REQ-COMP-004** | Common Component Properties (`label`) | Phase 2, 3 | `PlacedComponent.label` in `core/schematic.ts`, `PropertyInspector.svelte`, `web/src/renderer/{hitTest,SchematicScene}.ts` (upright `0°` labels & zoom LOD), `storage/codec.ts`; `hitTest.test.ts`, `SchematicScene.test.ts` |

---

## 2. Architecture & IPC Specifications (`ARCHITECTURE.md`)

### 2.1 Architectural Invariants (`ARCH-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[x]` | **ARCH-001** | Client-Only Execution | Phase 1–4 | All editing, PixiJS v8 rendering, netlist compilation, storage, and Rust/Wasm simulation (`web/src/wasm-pkg/sim_wasm_bg.wasm`) run 100% client-side (`vite build`, `607/607` Vitest, `./scripts/dev.sh --static` COOP/COEP + `.wasm` MIME PASS) |
| `[x]` | **ARCH-002** | Stable Rust Compilation | Phase 1, 4 | `scripts/build-wasm.sh` & `./scripts/check.sh` compile `sim-core` + `sim-wasm` on stable `rustc` (`wasm32-unknown-unknown`, `129,413` bytes; `46/46` Rust tests PASS) |
| `[x]` | **ARCH-003** | Visual vs. Simulation Separation | Phase 1, 3, 4 | `compileSchematic` (`web/src/core/compiler.ts`) strips coordinates, rotations, labels, LED `color`, wires & `port_input`/`port_output` before `FlattenedNetlist`; `crates/sim-core` & `crates/sim-wasm` contain zero visual/coordinate concepts (`domain_and_netlist.rs`, `e2e/phase4_sim_t1_features.test.ts` `T1-P4-A5`, `T1-P4-C2`) |
| `[x]` | **ARCH-004** | Headless Frontend Core | Phase 1, 3 | `web/src/core/` (`8` headless modules incl. `routing.ts`, `rubberband.ts`) zero non-headless imports (`audit-codebase.sh` & Vitest PASS) |
| `[x]` | **ARCH-005** | Geometry Caching & GPU Tinting | Phase 3 | `web/src/renderer/{assets,SchematicScene,PixiSchematicRenderer}.ts` + `PixiCanvas.svelte` cached geometry & zero-alloc `.tint` loop (`assets.test.ts`, `SchematicScene.test.ts`, `PixiSchematicRenderer.test.ts`) |
| `[x]` | **ARCH-006** | Cross-Origin Isolation | Phase 1 | `web/vite.config.ts` (`server` + `preview`) & `scripts/serve-static.py` COOP/COEP headers verified (`audit-codebase.sh` PASS) |

### 2.2 Worker & SharedArrayBuffer IPC (`IPC-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[x]` | **IPC-001** | Dedicated Simulation Worker | Phase 1, 4 | `web/src/worker/{sim.worker,wasmEngine,client,mockSimEngine,protocol}.ts` (`WasmSimBackend` `'wasm-rust'` + `'degraded-mock'` fallback) verified in Node Vitest & Wasm Worker harness (`wasmEngine.test.ts`, `client.test.ts`, `e2e/phase4_sim_t1`–`t5`) |
| `[x]` | **IPC-002** | SharedArrayBuffer Arena | Phase 1 | `web/src/worker/arena.ts` (64B-aligned `allocateArena`, `validateArenaHeader`, `ArenaProducer`/`Consumer`/`Reader`); `arena.test.ts`, `client.test.ts`, `e2e/tier1`–`tier5` |
| `[x]` | **IPC-003** | Node State Slice | Phase 1, 4 | Contiguous `Uint8Array` `node_states` slice copied growth-safely from `WasmSimEngine::sync_node_states_ptr()` (`crates/sim-wasm/src/lib.rs`, `wasmEngine.ts`, `sim.worker.ts`, `arena.ts`); `wasm_ffi.rs`, `wasmEngine.test.ts`, `e2e/phase4_sim_t1_features.test.ts` (`T1-P4-D2`, `T1-P4-E3`) |
| `[x]` | **IPC-004** | Peripheral VRAM Slices | Phase 1 | 64B-aligned VRAM directory & pool layout/header validated in `arena.ts`, `WasmSimEngine` VRAM staging stubs (`vram_region_count`/`take_vram_dirty_flag`/`vram_slice_len`/`sync_vram_slice_ptr`), & `wasmEngine.ts` (`copyDirtyVramTo`, `activeVramCount = 0` for v1 primitives); `arena.test.ts`, `wasm_ffi.rs` (`ffi_stepping_pokes_preserve_state_and_vram_stubs`), `wasmEngine.test.ts` |
| `[x]` | **IPC-005** | Worker Frame Sync (Growth-Safe) | Phase 1, 4 | 2x SAB growth cutover, ~60Hz atomic `FRAME_PUBLISH_SEQ` publish, & `WebAssembly.Memory.grow()` buffer-reacquisition staging (`crates/sim-wasm/src/lib.rs`, `wasmEngine.ts`, `sim.worker.ts`, `client.ts`); `wasmEngine.test.ts`, `e2e/phase4_sim_t1_features.test.ts` (`T1-P4-D4`, `T1-P4-E3`), `phase4_sim_t5_adversarial.test.ts` (`T5-P4-05`) |
| `[x]` | **IPC-006** | Lock-Free Input Ring Buffer | Phase 1, 4 | `Atomics` SPSC ring + FIFO overflow coalescer + Worker `(ringIdx, arenaGen)` `physicalButtonState` drain into `WasmSimEngine::apply_input_poke` (`arena.ts`, `client.ts`, `sim.worker.ts`, `crates/sim-wasm/src/lib.rs`); `arena.test.ts`, `wasmEngine.test.ts`, `e2e/phase4_sim_t1` (`T1-P4-D3`), `phase4_sim_t5_adversarial.test.ts` (`T5-P4-01`) |
| `[x]` | **IPC-007** | Live Telemetry Header | Phase 1, 4 | Atomic 64-bit telemetry header (`CURRENT_TICK`, `ACHIEVED_MILLIHZ`, `TARGET_MILLIHZ`, `SIM_STATUS`, `ACTIVE_NODE_COUNT`, `APPLIED_NETLIST_GEN`, `FRAME_PUBLISH_SEQ`, `LAST_FAULT_CODE`) driven by `WasmSimBackend` to `TopBar.svelte` & `StatusStrip.svelte` (`arena.ts`, `sim.worker.ts`, `workspaceLogic.ts`); `arena.test.ts`, `workspaceLogic.test.ts`, `e2e/phase4_sim_t1` (`T1-P4-B4`, `T1-P4-D5`, `T1-P4-E2`) |

---

## 3. Built-In Component Catalog (`COMPONENTS.md`)

*(Note: Full `[x]` completion for a component requires catalog metadata in Phase 2, PixiJS rendering/interaction in Phase 3, and Rust simulation behavior in Phase 4.)*

| Status | ID | `typeId` | Component Name | Catalog (P2) | Render/UX (P3) | Sim Engine (P4) | Evidence |
| :---: | :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| `[x]` | **COMP-001** | `gate_not` | NOT Gate (Inverter) | `[x]` | `[x]` | `[x]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`; Render/UX (P3): `web/src/renderer/{assets,SchematicScene,hitTest,interaction}.ts`, `assets.test.ts`, `SchematicScene.test.ts`, `hitTest.test.ts`, `interaction.test.ts`; Sim Engine (P4): `crates/sim-core/src/engine.rs`, `engine_simulation.rs` (`comp_001_to_006_exhaustive_truth_tables_and_tick0_settling`, `async_feedback_one_gate_not_self_loop_and_three_gate_rings`), `e2e/phase4_sim_t1_features.test.ts` (`T1-P4-A1`) |
| `[x]` | **COMP-002** | `gate_and` | AND Gate | `[x]` | `[x]` | `[x]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`; Render/UX (P3): `web/src/renderer/{assets,SchematicScene,hitTest,interaction}.ts`, `assets.test.ts`, `SchematicScene.test.ts`, `hitTest.test.ts`, `interaction.test.ts`; Sim Engine (P4): `crates/sim-core/src/engine.rs`, `engine_simulation.rs` (`comp_001_to_006_exhaustive_truth_tables_and_tick0_settling`), `e2e/phase4_sim_t1_features.test.ts` (`T1-P4-A2`) |
| `[x]` | **COMP-003** | `gate_nand` | NAND Gate | `[x]` | `[x]` | `[x]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`; Render/UX (P3): `web/src/renderer/{assets,SchematicScene,hitTest,interaction}.ts`, `assets.test.ts`, `SchematicScene.test.ts`, `hitTest.test.ts`, `interaction.test.ts`; Sim Engine (P4): `crates/sim-core/src/engine.rs`, `engine_simulation.rs` (`comp_001_to_006_*`, `cross_coupled_nand_and_nor_sr_latches_set_hold_reset`), `e2e/phase4_sim_t1_features.test.ts` (`T1-P4-A2`, `T1-P4-B5`) |
| `[x]` | **COMP-004** | `gate_or` | OR Gate | `[x]` | `[x]` | `[x]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`; Render/UX (P3): `web/src/renderer/{assets,SchematicScene,hitTest,interaction}.ts`, `assets.test.ts`, `SchematicScene.test.ts`, `hitTest.test.ts`, `interaction.test.ts`; Sim Engine (P4): `crates/sim-core/src/engine.rs`, `engine_simulation.rs` (`comp_001_to_006_exhaustive_truth_tables_and_tick0_settling`), `e2e/phase4_sim_t1_features.test.ts` (`T1-P4-A3`) |
| `[x]` | **COMP-005** | `gate_nor` | NOR Gate | `[x]` | `[x]` | `[x]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`; Render/UX (P3): `web/src/renderer/{assets,SchematicScene,hitTest,interaction}.ts`, `assets.test.ts`, `SchematicScene.test.ts`, `hitTest.test.ts`, `interaction.test.ts`; Sim Engine (P4): `crates/sim-core/src/engine.rs`, `engine_simulation.rs` (`comp_001_to_006_*`, `cross_coupled_nand_and_nor_sr_latches_set_hold_reset`), `e2e/phase4_sim_t1_features.test.ts` (`T1-P4-A3`) |
| `[x]` | **COMP-006** | `gate_xor` | XOR Gate | `[x]` | `[x]` | `[x]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`; Render/UX (P3): `web/src/renderer/{assets,SchematicScene,hitTest,interaction}.ts`, `assets.test.ts`, `SchematicScene.test.ts`, `hitTest.test.ts`, `interaction.test.ts`; Sim Engine (P4): `crates/sim-core/src/engine.rs`, `engine_simulation.rs` (`comp_001_to_006_exhaustive_truth_tables_and_tick0_settling`), `e2e/phase4_sim_t1_features.test.ts` (`T1-P4-A3`) |
| `[x]` | **COMP-007** | `io_button` | Momentary Push-Button | `[x]` | `[x]` | `[x]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`; Render/UX (P3): `web/src/renderer/{assets,SchematicScene,hitTest,interaction}.ts`, `assets.test.ts`, `SchematicScene.test.ts`, `hitTest.test.ts`, `interaction.test.ts`; Sim Engine (P4): `crates/sim-core/src/engine.rs`, `sim.worker.ts` (`physicalButtonState` fence), `engine_simulation.rs` (`io_button_held_on_reset_and_zero_delay_pokes`), `e2e/phase4_sim_t1_features.test.ts` (`T1-P4-A4`), `phase4_sim_t5_adversarial.test.ts` (`T5-P4-01`) |
| `[x]` | **COMP-008** | `io_switch` | Toggle Switch | `[x]` | `[x]` | `[x]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`; Render/UX (P3): `web/src/renderer/{assets,SchematicScene,hitTest,interaction}.ts`, `assets.test.ts`, `SchematicScene.test.ts`, `hitTest.test.ts`, `interaction.test.ts`; Sim Engine (P4): `crates/sim-core/src/engine.rs`, `engine_simulation.rs` (`preserve_state_hot_reload_sr_latch_renumbering_switches_clocks_and_type_swaps`, `poke_edge_cases_*`), `e2e/phase4_sim_t1_features.test.ts` (`T1-P4-A4`, `T1-P4-C3`) |
| `[x]` | **COMP-009** | `io_clock` | Clock Source | `[x]` | `[x]` | `[x]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`; Render/UX (P3): `web/src/renderer/{assets,SchematicScene,hitTest,interaction}.ts`, `assets.test.ts`, `SchematicScene.test.ts`, `hitTest.test.ts`, `interaction.test.ts`; Sim Engine (P4): `crates/sim-core/src/engine.rs`, `engine_simulation.rs` (`io_clock_half_period_one_and_five_with_downstream_not_and_led`, `fast_forward_step_clock_edge_budgets_and_copy_node_states`, `preserve_state_clock_remaining_one_across_half_period_changes`), `e2e/phase4_sim_t1_features.test.ts` (`T1-P4-A5`, `T1-P4-B2`, `T1-P4-B3`) |
| `[x]` | **COMP-010** | `io_led` | Single-Color LED | `[x]` | `[x]` | `[x]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`, `tokens.css`; Render/UX (P3): `web/src/renderer/{theme,assets,SchematicScene,hitTest,interaction}.ts`, `theme.test.ts`, `assets.test.ts`, `SchematicScene.test.ts`; Sim Engine (P4): `crates/sim-core/src/{netlist,engine}.rs` (observational 1-in/0-out sink), `engine_simulation.rs` (`io_clock_half_period_one_and_five_with_downstream_not_and_led`), `e2e/phase4_sim_t1_features.test.ts` (`T1-P4-A5`) |

---

## 4. Coding Style & Engineering Gates (`CODE_STYLE.md`)

| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[x]` | **STYLE-RS-001** | Zero Runtime Dependencies in `sim-core` | Phase 1, 4 | `crates/sim-core/Cargo.toml` (`0` runtime `[dependencies]`; `proptest` dev-only); `audit-codebase.sh` PASS |
| `[x]` | **STYLE-RS-002** | Minimal FFI Dependencies in `sim-wasm` | Phase 1, 4 | `crates/sim-wasm/Cargo.toml` (`[dependencies]` strictly `sim-core`, `wasm-bindgen`, `serde`, `serde_json`); `audit-codebase.sh` PASS |
| `[x]` | **STYLE-RS-003** | Ubiquitous Semantic Newtypes | Phase 1, 4 | `crates/sim-core/src/types.rs` (`NodeId`, `NodeCount`, `ComponentId`, `NetlistGeneration`, `PinIndex`, `BitWidth`, `Tick`, `TickCount`, `HalfPeriodTicks`, `LogicLevel`, `ComponentKind`, `ComponentKindId`, `PinDirection`, `InputKind`, `LoadMode`, `PokeOutcome`, `StepClockOutcome`); `domain_and_netlist.rs` (`semantic_newtype_boundaries_are_enforced`) |
| `[x]` | **STYLE-RS-004** | Parse, Don't Validate (`ValidatedNetlist`) | Phase 4 | `crates/sim-core/src/netlist.rs` (`ValidatedNetlist::try_from(RawNetlist)` + 9 `NetlistError` variants), `crates/sim-wasm/src/dto.rs` (two-stage `serde_json::Value` parse); `domain_and_netlist.rs` (`rejects_all_nine_netlist_error_variants_with_accurate_diagnostics`), `wasm_ffi.rs` |
| `[x]` | **STYLE-RS-005** | Exhaustive Pattern Matching | Phase 4 | Exhaustive `match` without `_ =>` on `ComponentKind`, `ComponentKindId`, `LogicLevel`, `NetlistError` across `crates/sim-core/src/{types,netlist,engine}.rs`; `cargo clippy --workspace --all-targets -- -D warnings` PASS |
| `[x]` | **STYLE-RS-006** | No Unsafe in Core (`forbid(unsafe_code)`) | Phase 1, 4 | `#![forbid(unsafe_code)]` in `crates/sim-core/src/lib.rs`, `crates/sim-wasm/src/lib.rs`, & `Cargo.toml` (`[workspace.lints.rust] unsafe_code = "forbid"`); `audit-codebase.sh` PASS |
| `[x]` | **STYLE-RS-007** | Panic-Free Library Code (`deny(unwrap/expect)`) | Phase 1, 4 | `unwrap_used = "deny"` / `expect_used = "deny"` in `Cargo.toml` with zero bypasses in library code; `cargo clippy` & `audit-codebase.sh` PASS |
| `[x]` | **STYLE-RS-008** | Rust Formatting & Clippy Cleanliness | Phase 1, 4 | `cargo fmt --all -- --check` & `cargo clippy --workspace --all-targets -- -D warnings` PASS via `./scripts/check.sh` |
| `[x]` | **STYLE-TS-001** | Strict TypeScript Compiler Configuration | Phase 1 | `web/tsconfig.json`; `tsc --noEmit`, `svelte-check`, and `audit-codebase.sh` PASS |
| `[x]` | **STYLE-TS-002** | Branded Domain Identifiers | Phase 1, 3 | `web/src/core/ids.ts` (`NodeId`, `ComponentId`, `WireId`, `SubcircuitId`, `GridX`, `GridY`, `ComponentIdAllocator`), `compiler.ts` (`internedPaths`); `ids.test.ts` & `520/520` Vitest PASS |
| `[x]` | **STYLE-TS-003** | Pure Headless `core/` Boundary | Phase 1, 3 | `web/src/core/` (`8` source modules incl. `routing.ts`, `rubberband.ts`) zero non-headless imports (`audit-codebase.sh` & Vitest PASS) |
| `[x]` | **STYLE-TS-004** | Unified TS/Svelte Formatting & Linting | Phase 1–3 | `web/biome.json`; `biome check` (`92` files), `svelte-check` (`0` errors/`0` warnings), `tsc --noEmit` PASS via `./scripts/check.sh` |
| `[x]` | **STYLE-TEST-001** | Rust Unit & Timing Suites | Phase 4 | `crates/sim-core`: `4` unit tests (`src/engine.rs`) + `8` validation (`tests/domain_and_netlist.rs`) + `17` simulation/timing (`tests/engine_simulation.rs`) = `29` non-proptest tests (`46/46` workspace Rust tests incl. `11` `sim-wasm` tests) PASS |
| `[x]` | **STYLE-TEST-002** | Rust Property-Based Invariants (`proptest`) | Phase 4 | `crates/sim-core/tests/engine_proptest.rs`: `6/6` `proptest` suites (`prop_determinism`, `prop_zero_tick_idempotency`, `prop_batch_split_and_tick_by_tick_equivalence`, `prop_step_clock_edge_invariants`, `prop_preserve_state_identity_reload_invariance`, `prop_differential_parity_against_naive_full_scan_oracle`) PASS |
| `[x]` | **STYLE-TEST-003** | Frontend Headless Suites (`Vitest`) | Phase 1–3 | `607/607` Vitest across `40` files (`core/`, `worker/`, `renderer/`, `storage/`, `ui/`, `e2e/` Tiers 1–5: `418/418` across `14` files incl. `345/345` Phase 1–3 across `9` files + `73/73` Phase 4 across `5` files) PASS via `./scripts/check.sh` |
| `[x]` | **STYLE-TEST-004** | Portable Shell Scripts (`./scripts/`) | Phase 1 | `scripts/{build-wasm.sh,dev.sh,check.sh,serve-static.py}`; `./scripts/check.sh` & `audit-codebase.sh` PASS |
