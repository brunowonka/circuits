# Implementation Status Tracker (`STATUS.md`)

**Last Verified**: `2026-11-22` (`317/317` Vitest across `21` files + `2/2` Rust tests + `vite build` + `audit-codebase.sh` + `audit-status.sh` + `validate-wireframes.py` PASS)

**Companion Documents**:
- [PLAN.md](PLAN.md) — Active roadmap, milestones, and next steps
- [DECISION_FOLLOW_UP.md](DECISION_FOLLOW_UP.md) — Resolved spec ambiguities, placeholder swap boundary & Phase 3/4 follow-ups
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
| System Scope (`REQ-SYS-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) | 4 | 0 | 4 | 0 |
| Simulation Engine (`REQ-SIM-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) | 11 | 0 | 4 | 7 |
| Netlist & Subcircuits (`REQ-NET-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) | 7 | 7 | 0 | 0 |
| Schematic Editing (`REQ-EDIT-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) | 8 | 1 | 5 | 2 |
| Rendering (`REQ-REND-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) | 5 | 0 | 2 | 3 |
| UI Chrome (`REQ-UI-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) | 4 | 4 | 0 | 0 |
| Persistence (`REQ-STOR-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) | 4 | 4 | 0 | 0 |
| Component Rules (`REQ-COMP-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) | 4 | 0 | 4 | 0 |
| Architecture (`ARCH-*`) | [ARCHITECTURE.md](ARCHITECTURE.md) | 6 | 1 | 4 | 1 |
| Worker & IPC (`IPC-*`) | [ARCHITECTURE.md](ARCHITECTURE.md) | 7 | 1 | 6 | 0 |
| Built-In Components (`COMP-*`) | [COMPONENTS.md](COMPONENTS.md) | 10 | 0 | 10 | 0 |
| Engineering & Style (`STYLE-*`) | [CODE_STYLE.md](CODE_STYLE.md) | 16 | 3 | 9 | 4 |
| **Total** | **All Specs** | **86** | **21** | **48** | **17** |

---

## 1. Product & Functional Requirements (`REQUIREMENTS.md`)

### 1.1 System Scope (`REQ-SYS-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[~]` | **REQ-SYS-001** | Browser-Native Operation | Phase 1–4 | Client-side Svelte 5 UI, TS core/compiler, storage & mock worker in `web/src/` (`vite build` + `317/317` Vitest PASS; Phase 3 PixiJS & Phase 4 Wasm pending) |
| `[~]` | **REQ-SYS-002** | Architecture Compliance | Phase 1–4 | `ARCH-004`/`006` & Phase 1 SAB IPC (`web/src/worker/`) verified (`audit-codebase.sh` PASS; Phase 3 PixiJS `ARCH-005` & Phase 4 Wasm `ARCH-002`/`003` pending) |
| `[~]` | **REQ-SYS-003** | Component Catalog Compliance | Phase 2–4 | `COMP-001`–`010` catalog (`web/src/core/catalog.ts`) + TS mock sim (`web/src/worker/mockSimEngine.ts`) verified (`317/317` Vitest; P3 PixiJS & P4 Rust sim-core pending) |
| `[~]` | **REQ-SYS-004** | Engineering & Style Compliance | Phase 1–4 | `./scripts/check.sh` & `audit-codebase.sh` PASS (`317/317` Vitest, `2/2` Rust; Phase 4 Rust `STYLE-RS-004`/`005` & `STYLE-TEST-001`/`002` pending) |

### 1.2 Simulation Engine & Timing (`REQ-SIM-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[ ]` | **REQ-SIM-001** | 2-State Binary Logic | Phase 4 | Phase 4 Rust `sim-core` pending (temporary TS mock in `web/src/worker/mockSimEngine.ts`) |
| `[ ]` | **REQ-SIM-002** | Undriven Node Default | Phase 4 | Phase 4 Rust `sim-core` pending (temporary TS mock in `web/src/worker/mockSimEngine.ts`) |
| `[~]` | **REQ-SIM-003** | 1-Bit Engine Primitives | Phase 1, 4 | `LogicLevel` & `bitWidth: 1` enforced across `web/src/core/netlist.ts`, `mockSimEngine.ts`, and `crates/sim-core/src/lib.rs` (Phase 4 Rust engine pending) |
| `[ ]` | **REQ-SIM-004** | Unified Gate-Delay Tick | Phase 4 | Phase 4 Rust `sim-core` pending (temporary TS unit-delay mock in `web/src/worker/mockSimEngine.ts`) |
| `[ ]` | **REQ-SIM-005** | Event-Driven Propagation | Phase 4 | Phase 4 Rust `sim-core` pending |
| `[ ]` | **REQ-SIM-006** | Asynchronous Feedback Support | Phase 4 | Phase 4 Rust `sim-core` pending (mock verified in `web/src/e2e/tier4_scenarios.test.ts`) |
| `[ ]` | **REQ-SIM-007** | Engine-Owned Clock Scheduling | Phase 4 | Phase 4 Rust `sim-core` pending (mock in `web/src/worker/mockSimEngine.ts`) |
| `[ ]` | **REQ-SIM-008** | Idle Clock Fast-Forwarding | Phase 4 | Phase 4 Rust `sim-core` pending (mock `stepClockEdge` in `web/src/worker/mockSimEngine.ts`) |
| `[~]` | **REQ-SIM-009** | Multi-Speed Continuous Execution | Phase 4 | `TopBar.svelte` 1 Hz–10 MHz log slider, `SetTargetHz`, and `mockSimEngine.ts` pacing verified (`client.ts`, `e2e/tier1_features.test.ts`; MHz+ Rust/Wasm pending Phase 4) |
| `[~]` | **REQ-SIM-010** | Transport & Stepping Modes | Phase 1, 4 | Run, Pause, StepTick, StepClockEdge, Reset wired across `TopBar.svelte`, `SimulationClient`, `sim.worker.ts`, and `mockSimEngine.ts` (Phase 4 Rust `sim-core` pending) |
| `[~]` | **REQ-SIM-011** | Live Hot-Reload State Continuity | Phase 4 | `LoadNetlist('preserveState')`, `ComponentIdAllocator`, `internedPaths`, & `mockSimEngine.ts` continuity verified (`e2e/tier1_features.test.ts`, `tier4_scenarios.test.ts`; Phase 4 Rust pending) |

### 1.3 Netlist Compilation & Subcircuits (`REQ-NET-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[x]` | **REQ-NET-001** | Dense Node Compilation | Phase 3 | `web/src/core/compiler.ts` (`compileSchematic` dense `0..N-1` `NodeId` allocation); `compiler.test.ts`, `e2e/tier1_features.test.ts`, `e2e/tier4_scenarios.test.ts` |
| `[x]` | **REQ-NET-002** | Multi-Driver Contention Prevention | Phase 3 | `web/src/core/compiler.ts` (`MULTI_DRIVER_CONTENTION`), `SchematicViewport.svelte` non-blocking error banner + Undo; `compiler.test.ts`, `e2e/tier1_features.test.ts`, `tier2_boundaries.test.ts`, `tier4_scenarios.test.ts` |
| `[x]` | **REQ-NET-003** | Bus-Extensible Pin & Wire Schema | Phase 1, 3 | `web/src/core/netlist.ts` (`NetlistPinBinding`), `web/src/core/schematic.ts` (`WireSegment.bitWidth: 1`), `web/src/storage/codec.ts`; `netlist` & `compiler.test.ts` |
| `[x]` | **REQ-NET-004** | Custom Subcircuit (IC) Packaging | Phase 2, 3 | `web/src/ui/modals/PackageIcModal.svelte`, `web/src/core/compiler.ts` (`validateCustomIcForPackaging`), `commands.ts` (`SaveCustomIcCommand`), `workspaceLogic.ts`; `e2e/tier1_features.test.ts`, `tier2_boundaries.test.ts` |
| `[x]` | **REQ-NET-005** | Recursive Subcircuit Flattening | Phase 3 | `web/src/core/compiler.ts` (recursive flattener + `\x1f` `internedPaths`); `compiler.test.ts`, `e2e/tier4_scenarios.test.ts`, `tier5_adversarial.test.ts` |
| `[x]` | **REQ-NET-006** | Subcircuit Cycle Rejection | Phase 3 | `web/src/core/compiler.ts` (`detectCustomIcCycle` 3-color DFS), `PackageIcModal.svelte`, `web/src/storage/bundle.ts`; `compiler.test.ts`, `bundle.test.ts`, `e2e/tier2_boundaries.test.ts` |
| `[x]` | **REQ-NET-007** | Subcircuit Input & Output Port Markers | Phase 3 | `web/src/core/catalog.ts` (`port_input`, `port_output`), `compiler.ts` (`extractSortedPorts` Y-then-X, stripped from `FlattenedNetlist`), `PartsPalette.svelte`, `PackageIcModal.svelte`; `compiler.test.ts`, `e2e/tier4_scenarios.test.ts` |

### 1.4 Schematic Editing & Wiring (`REQ-EDIT-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[~]` | **REQ-EDIT-001** | Infinite Grid Viewport | Phase 3 | `ViewportHudPill` (`Grid`, `Snap`, `Zoom 25%–400%`, `Fit`), `Pan (Spc)` mode, & CSS dot grid in `SchematicViewport.svelte` + `workspaceLogic.ts` (PixiJS infinite pan & cursor-centered zoom deferred to Phase 3) |
| `[~]` | **REQ-EDIT-002** | Live Editing While Running | Phase 3, 4 | Live schematic edits hot-reload `FlattenedNetlist` (`preserveState`) while `isRunning` (`workspaceLogic.ts`, `workspaceLogic.test.ts`, `e2e/tier4_scenarios.test.ts`; PixiJS canvas dragging & Phase 4 Rust engine pending) |
| `[~]` | **REQ-EDIT-003** | Component Manipulation | Phase 3 | Place, single/additive select, `MoveComponentsCommand`, rotate `0°/90°/180°/270°`, duplicate, delete in `commands.ts`, `CanvasPlaceholderList.svelte`, `PropertyInspector.svelte` (PixiJS marquee box-select, drag-move & wire delete deferred to Phase 3) |
| `[ ]` | **REQ-EDIT-004** | Manhattan Orthogonal Wiring | Phase 3 | `WireSegment` orthogonal validation & `Wire (W)` tool stub exist; interactive Manhattan router & waypoint bends deferred to Phase 3 |
| `[~]` | **REQ-EDIT-005** | T-Junctions & Net Merging | Phase 3 | `web/src/core/compiler.ts` merges collinear segments, L-corners, T-junctions & pin abutments (`compiler.test.ts`); interactive wire splitting & PixiJS junction dots deferred to Phase 3 |
| `[ ]` | **REQ-EDIT-006** | Rubber-Banding Connected Wires | Phase 3 | Deferred to Phase 3 (`MoveComponentsCommand` in `commands.ts` translates components only) |
| `[~]` | **REQ-EDIT-007** | Hybrid Actuator vs. Frame Hit-Testing | Phase 3 | `CanvasPlaceholderList.svelte` isolates inner `io_button` hold & `io_switch` rocker via `stopPropagation()` from card selection (`e2e/tier1_features.test.ts`, `tier5_adversarial.test.ts`; PixiJS vector hit-zones deferred to Phase 3) |
| `[x]` | **REQ-EDIT-008** | Undo / Redo History | Phase 3 | `web/src/core/commands.ts` (bounded `CommandHistory` max `100` preserving `ComponentId` across 9 commands), `TopBar.svelte`, `workspaceLogic.ts` (`Ctrl/Cmd+Z`/`Shift+Z`); `commands.test.ts`, `workspaceLogic.test.ts`, `e2e/tier1_features.test.ts`, `tier2_boundaries.test.ts` |

### 1.5 Visual Feedback & Rendering (`REQ-REND-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[ ]` | **REQ-REND-001** | 60fps Cached-Geometry Rendering | Phase 3 | `web/src/renderer/index.ts` stubbed for Phase 3 PixiJS v8 integration |
| `[~]` | **REQ-REND-002** | Live Wire & Pin State Coloring | Phase 3 | Live `0`/`1` pin & LED states rendered in HTML/CSS inside `CanvasPlaceholderList.svelte` & `PropertyInspector.svelte` (PixiJS GPU wire/pin tinting deferred to Phase 3) |
| `[~]` | **REQ-REND-003** | Hardware Illumination & Glow | Phase 3 | `COMP-010` exact lit/unlit hex tokens in `tokens.css`, `catalog.ts`, `CanvasPlaceholderList.svelte`, `PropertyInspector.svelte` (PixiJS additive-blend halo glow deferred to Phase 3) |
| `[ ]` | **REQ-REND-004** | Crisp Pixel-Screen Scaling | Future / Ext | Future extension beyond MVP |
| `[ ]` | **REQ-REND-005** | Off-Screen Viewport Culling | Phase 3 | Deferred to Phase 3 PixiJS renderer (`web/src/renderer/`) |

### 1.6 Application UI Chrome (`REQ-UI-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[x]` | **REQ-UI-001** | Searchable Parts Palette | Phase 2 | `web/src/ui/components/PartsPalette.svelte`, `web/src/core/catalog.ts` (`searchCatalog`), `workspaceLogic.ts`; `validate-wireframes.py`, `e2e/tier1_features.test.ts`, `tier2_boundaries.test.ts` |
| `[x]` | **REQ-UI-002** | Simulation Transport & Telemetry Bar | Phase 2 | `web/src/ui/components/TopBar.svelte`, `workspaceLogic.ts`, `SimulationClient`; `validate-wireframes.py`, `e2e/tier1_features.test.ts`, `tier2_boundaries.test.ts` |
| `[x]` | **REQ-UI-003** | Property Inspector | Phase 2 | `web/src/ui/components/PropertyInspector.svelte` (Modes A1/A2/A3), `workspaceLogic.ts`; `validate-wireframes.py`, `e2e/tier1_features.test.ts`, `tier2_boundaries.test.ts`, `tier5_adversarial.test.ts` |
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
| `[~]` | **REQ-COMP-001** | Normative Component Catalog | Phase 2–4 | `web/src/core/catalog.ts` descriptors & `mockSimEngine.ts` behaviors complete (`catalog.test.ts`; Phase 3 PixiJS visuals & Phase 4 Rust `sim-core` pending) |
| `[~]` | **REQ-COMP-002** | Shared `typeId` Identity | Phase 1–4 | Canonical `typeId`s shared across `core/`, `storage/`, `worker/`, and `ui/` (Phase 4 Rust `sim-core`/`sim-wasm` pending) |
| `[~]` | **REQ-COMP-003** | Backward-Compatible Catalog Growth | Phase 1–4 | `schemaVersion: 1`, `NetlistPinBinding`, `storage/codec.ts`, and `mockSimEngine.ts` `UNKNOWN_COMPONENT_TYPE` guard verified (Phase 4 Rust engine pending) |
| `[~]` | **REQ-COMP-004** | Common Component Properties (`label`) | Phase 2, 3 | `PlacedComponent.label` in `core/schematic.ts`, `PropertyInspector.svelte`, `CanvasPlaceholderList.svelte`, `storage/codec.ts` (Phase 3 PixiJS canvas label rendering pending) |

---

## 2. Architecture & IPC Specifications (`ARCHITECTURE.md`)

### 2.1 Architectural Invariants (`ARCH-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[~]` | **ARCH-001** | Client-Only Execution | Phase 1–4 | Frontend editing, netlist compilation, storage & TS mock simulation execute 100% client-side in `web/src/` (`vite build` PASS; Phase 3 PixiJS & Phase 4 Wasm pending) |
| `[~]` | **ARCH-002** | Stable Rust Compilation | Phase 1, 4 | `scripts/build-wasm.sh` & `./scripts/check.sh` compile `sim-core` + `sim-wasm` on stable `rustc` (`wasm32-unknown-unknown`; Phase 4 full engine pending) |
| `[~]` | **ARCH-003** | Visual vs. Simulation Separation | Phase 1, 3, 4 | `compileSchematic` (`web/src/core/compiler.ts`) strips coordinates, rotations, labels, wires & `port_input`/`port_output` before `FlattenedNetlist`; `crates/sim-core` clean (Phase 4 Rust engine pending) |
| `[~]` | **ARCH-004** | Headless Frontend Core | Phase 1, 3 | `web/src/core/{ids,catalog,schematic,commands,netlist,compiler}.ts` verified 100% headless (`audit-codebase.sh` & Vitest PASS; Phase 3 Manhattan router & rubber-banding pending) |
| `[ ]` | **ARCH-005** | Geometry Caching & GPU Tinting | Phase 3 | `web/src/renderer/index.ts` stubbed for Phase 3 PixiJS v8 integration |
| `[x]` | **ARCH-006** | Cross-Origin Isolation | Phase 1 | `web/vite.config.ts` (`server` + `preview`) & `scripts/serve-static.py` COOP/COEP headers verified (`audit-codebase.sh` PASS) |

### 2.2 Worker & SharedArrayBuffer IPC (`IPC-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[~]` | **IPC-001** | Dedicated Simulation Worker | Phase 1, 4 | `web/src/worker/{sim.worker,client,mockSimEngine,protocol}.ts` verified in Node Vitest (`client.test.ts`, `e2e/`; Phase 4 Rust/Wasm inside worker pending) |
| `[x]` | **IPC-002** | SharedArrayBuffer Arena | Phase 1 | `web/src/worker/arena.ts` (64B-aligned `allocateArena`, `validateArenaHeader`, `ArenaProducer`/`Consumer`/`Reader`); `arena.test.ts`, `client.test.ts`, `e2e/tier1`–`tier5` |
| `[~]` | **IPC-003** | Node State Slice | Phase 1, 4 | Contiguous `Uint8Array` `node_states` slice & 60fps snapshot reads (`arena.ts`, `sim.worker.ts`, `workspaceLogic.ts`; Phase 4 Wasm linear memory -> SAB copy pending) |
| `[~]` | **IPC-004** | Peripheral VRAM Slices | Phase 1 | 64B-aligned VRAM directory & pool layout/header validated in `arena.ts` + `arena.test.ts` (`activeVramCount = 0` in `sim.worker.ts`; active VRAM writers/readers deferred to Phase 3/4 peripherals) |
| `[~]` | **IPC-005** | Worker Frame Sync (Growth-Safe) | Phase 1, 4 | 2x SAB growth cutover & ~60Hz atomic snapshot publish verified (`client.ts`, `sim.worker.ts`, `e2e/tier3_pairwise.test.ts`, `tier5_adversarial.test.ts`; Phase 4 Wasm `memory.grow()` staging pending) |
| `[~]` | **IPC-006** | Lock-Free Input Ring Buffer | Phase 1, 4 | `Atomics` SPSC ring + FIFO overflow coalescer verified (`arena.ts`, `client.ts`, `arena.test.ts`, `e2e/tier2_boundaries.test.ts`, `tier5_adversarial.test.ts`; Phase 4 Wasm drain pending) |
| `[~]` | **IPC-007** | Live Telemetry Header | Phase 1, 4 | Atomic telemetry header wired end-to-end to `TopBar.svelte` & `StatusStrip.svelte` (`arena.ts`, `workspaceLogic.ts`; Phase 4 Wasm telemetry updates pending) |

---

## 3. Built-In Component Catalog (`COMPONENTS.md`)

*(Note: Full `[x]` completion for a component requires catalog metadata in Phase 2, PixiJS rendering/interaction in Phase 3, and Rust simulation behavior in Phase 4.)*

| Status | ID | `typeId` | Component Name | Catalog (P2) | Render/UX (P3) | Sim Engine (P4) | Evidence |
| :---: | :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| `[~]` | **COMP-001** | `gate_not` | NOT Gate (Inverter) | `[x]` | `[ ]` | `[ ]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`, `web/src/ui/`; TS mock sim in `web/src/worker/mockSimEngine.ts` (P3 PixiJS & P4 Rust sim-core pending) |
| `[~]` | **COMP-002** | `gate_and` | AND Gate | `[x]` | `[ ]` | `[ ]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`, `web/src/ui/`; TS mock sim in `web/src/worker/mockSimEngine.ts` (P3 PixiJS & P4 Rust sim-core pending) |
| `[~]` | **COMP-003** | `gate_nand` | NAND Gate | `[x]` | `[ ]` | `[ ]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`, `web/src/ui/`; TS mock sim in `web/src/worker/mockSimEngine.ts` (P3 PixiJS & P4 Rust sim-core pending) |
| `[~]` | **COMP-004** | `gate_or` | OR Gate | `[x]` | `[ ]` | `[ ]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`, `web/src/ui/`; TS mock sim in `web/src/worker/mockSimEngine.ts` (P3 PixiJS & P4 Rust sim-core pending) |
| `[~]` | **COMP-005** | `gate_nor` | NOR Gate | `[x]` | `[ ]` | `[ ]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`, `web/src/ui/`; TS mock sim in `web/src/worker/mockSimEngine.ts` (P3 PixiJS & P4 Rust sim-core pending) |
| `[~]` | **COMP-006** | `gate_xor` | XOR Gate | `[x]` | `[ ]` | `[ ]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`, `web/src/ui/`; TS mock sim in `web/src/worker/mockSimEngine.ts` (P3 PixiJS & P4 Rust sim-core pending) |
| `[~]` | **COMP-007** | `io_button` | Momentary Push-Button | `[x]` | `[ ]` | `[ ]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`, `web/src/ui/`; TS mock sim in `web/src/worker/mockSimEngine.ts` (P3 PixiJS & P4 Rust sim-core pending) |
| `[~]` | **COMP-008** | `io_switch` | Toggle Switch | `[x]` | `[ ]` | `[ ]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`, `web/src/ui/`; TS mock sim in `web/src/worker/mockSimEngine.ts` (P3 PixiJS & P4 Rust sim-core pending) |
| `[~]` | **COMP-009** | `io_clock` | Clock Source | `[x]` | `[ ]` | `[ ]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`, `web/src/ui/`; TS mock sim in `web/src/worker/mockSimEngine.ts` (P3 PixiJS & P4 Rust sim-core pending) |
| `[~]` | **COMP-010** | `io_led` | Single-Color LED | `[x]` | `[ ]` | `[ ]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`, `tokens.css`, `web/src/ui/`; TS mock sim in `web/src/worker/mockSimEngine.ts` (P3 PixiJS & P4 Rust sim-core pending) |

---

## 4. Coding Style & Engineering Gates (`CODE_STYLE.md`)

| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[~]` | **STYLE-RS-001** | Zero Runtime Dependencies in `sim-core` | Phase 1, 4 | `crates/sim-core/Cargo.toml` (`0` runtime deps; `audit-codebase.sh` PASS; Phase 4 full engine pending) |
| `[~]` | **STYLE-RS-002** | Minimal FFI Dependencies in `sim-wasm` | Phase 1, 4 | `crates/sim-wasm/Cargo.toml` restricted to `sim-core`, `wasm-bindgen`, `serde`, `serde_json` (`audit-codebase.sh` PASS; Phase 4 FFI pending) |
| `[~]` | **STYLE-RS-003** | Ubiquitous Semantic Newtypes | Phase 1, 4 | `crates/sim-core/src/lib.rs`; `cargo test` PASS (`tests::logic_level_inverts_exhaustively`; Phase 4 full engine pending) |
| `[ ]` | **STYLE-RS-004** | Parse, Don't Validate (`ValidatedNetlist`) | Phase 4 | Phase 4 `crates/sim-core` pending |
| `[ ]` | **STYLE-RS-005** | Exhaustive Pattern Matching | Phase 4 | Phase 4 `crates/sim-core` pending |
| `[~]` | **STYLE-RS-006** | No Unsafe in Core (`forbid(unsafe_code)`) | Phase 1, 4 | `#![forbid(unsafe_code)]` in `crates/sim-core/src/lib.rs` & workspace lints (`audit-codebase.sh` PASS; Phase 4 full engine pending) |
| `[~]` | **STYLE-RS-007** | Panic-Free Library Code (`deny(unwrap/expect)`) | Phase 1, 4 | `unwrap_used` / `expect_used = "deny"` in `Cargo.toml` (`cargo clippy` & `audit-codebase.sh` PASS; Phase 4 full engine pending) |
| `[~]` | **STYLE-RS-008** | Rust Formatting & Clippy Cleanliness | Phase 1, 4 | `cargo fmt --check` & `cargo clippy --workspace --all-targets -- -D warnings` PASS (`scripts/check.sh`; Phase 4 full engine pending) |
| `[x]` | **STYLE-TS-001** | Strict TypeScript Compiler Configuration | Phase 1 | `web/tsconfig.json`; `tsc --noEmit`, `svelte-check`, and `audit-codebase.sh` PASS |
| `[x]` | **STYLE-TS-002** | Branded Domain Identifiers | Phase 1, 3 | `web/src/core/ids.ts` (`NodeId`, `ComponentId`, `WireId`, `SubcircuitId`, `GridX`, `GridY`, `ComponentIdAllocator`), `compiler.ts` (`internedPaths`); `ids.test.ts` & `317/317` Vitest PASS |
| `[~]` | **STYLE-TS-003** | Pure Headless `core/` Boundary | Phase 1, 3 | `web/src/core/` (`6` source modules) zero non-headless imports (`audit-codebase.sh` PASS; Phase 3 Manhattan router & rubber-banding modules pending) |
| `[~]` | **STYLE-TS-004** | Unified TS/Svelte Formatting & Linting | Phase 1–3 | `web/biome.json`; `biome check` (`63` files), `svelte-check` (`0` errors/`0` warnings), `tsc --noEmit` PASS (`scripts/check.sh`; Phase 3 `renderer/` files pending) |
| `[ ]` | **STYLE-TEST-001** | Rust Unit & Timing Suites | Phase 4 | Phase 4 `crates/sim-core` pending |
| `[ ]` | **STYLE-TEST-002** | Rust Property-Based Invariants (`proptest`) | Phase 4 | Phase 4 `crates/sim-core` pending |
| `[~]` | **STYLE-TEST-003** | Frontend Headless Suites (`Vitest`) | Phase 1–3 | `317/317` Vitest across `21` files (`core/`, `worker/`, `storage/`, `ui/`, `e2e/` tiers 1–5); Phase 3 Manhattan router & rubber-banding suites pending |
| `[x]` | **STYLE-TEST-004** | Portable Shell Scripts (`./scripts/`) | Phase 1 | `scripts/{build-wasm.sh,dev.sh,check.sh,serve-static.py}`; `./scripts/check.sh` & `audit-codebase.sh` PASS |
