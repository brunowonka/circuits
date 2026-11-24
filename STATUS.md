# Implementation Status Tracker (`STATUS.md`)

**Last Verified**: `2026-11-23` (`520/520` Vitest across `34` files, incl. `345/345` E2E across `9` files + `2/2` Rust tests + `vite build` + `audit-codebase.sh` + `audit-status.sh` + `validate-wireframes.py` PASS)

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
| System Scope (`REQ-SYS-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) | 4 | 0 | 4 | 0 |
| Simulation Engine (`REQ-SIM-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) | 11 | 0 | 4 | 7 |
| Netlist & Subcircuits (`REQ-NET-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) | 7 | 7 | 0 | 0 |
| Schematic Editing (`REQ-EDIT-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) | 8 | 7 | 1 | 0 |
| Rendering (`REQ-REND-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) | 5 | 4 | 0 | 1 |
| UI Chrome (`REQ-UI-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) | 4 | 4 | 0 | 0 |
| Persistence (`REQ-STOR-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) | 4 | 4 | 0 | 0 |
| Component Rules (`REQ-COMP-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) | 4 | 1 | 3 | 0 |
| Architecture (`ARCH-*`) | [ARCHITECTURE.md](ARCHITECTURE.md) | 6 | 3 | 3 | 0 |
| Worker & IPC (`IPC-*`) | [ARCHITECTURE.md](ARCHITECTURE.md) | 7 | 1 | 6 | 0 |
| Built-In Components (`COMP-*`) | [COMPONENTS.md](COMPONENTS.md) | 10 | 0 | 10 | 0 |
| Engineering & Style (`STYLE-*`) | [CODE_STYLE.md](CODE_STYLE.md) | 16 | 6 | 6 | 4 |
| **Total** | **All Specs** | **86** | **37** | **37** | **12** |

---

## 1. Product & Functional Requirements (`REQUIREMENTS.md`)

### 1.1 System Scope (`REQ-SYS-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[~]` | **REQ-SYS-001** | Browser-Native Operation | Phase 1–4 | Client-side Svelte 5 UI, PixiJS v8 `<PixiCanvas>`, TS core/compiler, storage & mock worker in `web/src/` (`vite build` + `520/520` Vitest PASS; Phase 4 Wasm pending) |
| `[~]` | **REQ-SYS-002** | Architecture Compliance | Phase 1–4 | `ARCH-004`, `ARCH-005`, `ARCH-006` & Phase 1 SAB IPC (`web/src/worker/`) verified (`audit-codebase.sh` PASS; Phase 4 Wasm `ARCH-002`/`003` pending) |
| `[~]` | **REQ-SYS-003** | Component Catalog Compliance | Phase 2–4 | `COMP-001`–`010` catalog (`web/src/core/catalog.ts`), PixiJS visuals (`web/src/renderer/`), & TS mock sim (`web/src/worker/mockSimEngine.ts`) verified (`520/520` Vitest; P4 Rust sim-core pending) |
| `[~]` | **REQ-SYS-004** | Engineering & Style Compliance | Phase 1–4 | `./scripts/check.sh` & `audit-codebase.sh` PASS (`520/520` Vitest, `2/2` Rust; Phase 4 Rust `STYLE-RS-004`/`005` & `STYLE-TEST-001`/`002` pending) |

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
| `[~]` | **REQ-EDIT-002** | Live Editing While Running | Phase 3, 4 | Live PixiJS canvas dragging/rubber-banding/wiring & schematic edits hot-reload `FlattenedNetlist` (`preserveState`) while `isRunning` (`workspaceLogic.ts`, `PixiCanvas.svelte`, `workspaceLogic.test.ts`, `e2e/tier4_scenarios.test.ts`; Phase 4 Rust engine pending) |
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
| `[~]` | **REQ-COMP-001** | Normative Component Catalog | Phase 2–4 | `web/src/core/catalog.ts` descriptors, `web/src/renderer/{assets,SchematicScene}.ts` PixiJS visuals, & `mockSimEngine.ts` behaviors complete (`catalog.test.ts`, `assets.test.ts`, `SchematicScene.test.ts`; Phase 4 Rust `sim-core` pending) |
| `[~]` | **REQ-COMP-002** | Shared `typeId` Identity | Phase 1–4 | Canonical `typeId`s shared across `core/`, `storage/`, `worker/`, `renderer/`, and `ui/` (Phase 4 Rust `sim-core`/`sim-wasm` pending) |
| `[~]` | **REQ-COMP-003** | Backward-Compatible Catalog Growth | Phase 1–4 | `schemaVersion: 1`, `NetlistPinBinding`, `storage/codec.ts`, and `mockSimEngine.ts` `UNKNOWN_COMPONENT_TYPE` guard verified (Phase 4 Rust engine pending) |
| `[x]` | **REQ-COMP-004** | Common Component Properties (`label`) | Phase 2, 3 | `PlacedComponent.label` in `core/schematic.ts`, `PropertyInspector.svelte`, `web/src/renderer/{hitTest,SchematicScene}.ts` (upright `0°` labels & zoom LOD), `storage/codec.ts`; `hitTest.test.ts`, `SchematicScene.test.ts` |

---

## 2. Architecture & IPC Specifications (`ARCHITECTURE.md`)

### 2.1 Architectural Invariants (`ARCH-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[~]` | **ARCH-001** | Client-Only Execution | Phase 1–4 | Frontend editing, PixiJS v8 rendering, netlist compilation, storage & TS mock simulation execute 100% client-side in `web/src/` (`vite build` PASS; Phase 4 Wasm pending) |
| `[~]` | **ARCH-002** | Stable Rust Compilation | Phase 1, 4 | `scripts/build-wasm.sh` & `./scripts/check.sh` compile `sim-core` + `sim-wasm` on stable `rustc` (`wasm32-unknown-unknown`; Phase 4 full engine pending) |
| `[~]` | **ARCH-003** | Visual vs. Simulation Separation | Phase 1, 3, 4 | `compileSchematic` (`web/src/core/compiler.ts`) strips coordinates, rotations, labels, wires & `port_input`/`port_output` before `FlattenedNetlist`; `crates/sim-core` clean (Phase 4 Rust engine pending) |
| `[x]` | **ARCH-004** | Headless Frontend Core | Phase 1, 3 | `web/src/core/` (`8` headless modules incl. `routing.ts`, `rubberband.ts`) zero non-headless imports (`audit-codebase.sh` & Vitest PASS) |
| `[x]` | **ARCH-005** | Geometry Caching & GPU Tinting | Phase 3 | `web/src/renderer/{assets,SchematicScene,PixiSchematicRenderer}.ts` + `PixiCanvas.svelte` cached geometry & zero-alloc `.tint` loop (`assets.test.ts`, `SchematicScene.test.ts`, `PixiSchematicRenderer.test.ts`) |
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
| `[~]` | **COMP-001** | `gate_not` | NOT Gate (Inverter) | `[x]` | `[x]` | `[ ]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`; Render/UX (P3): `web/src/renderer/{assets,SchematicScene,hitTest,interaction}.ts`, `assets.test.ts`, `SchematicScene.test.ts`, `hitTest.test.ts`, `interaction.test.ts` (P4 Rust sim-core pending) |
| `[~]` | **COMP-002** | `gate_and` | AND Gate | `[x]` | `[x]` | `[ ]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`; Render/UX (P3): `web/src/renderer/{assets,SchematicScene,hitTest,interaction}.ts`, `assets.test.ts`, `SchematicScene.test.ts`, `hitTest.test.ts`, `interaction.test.ts` (P4 Rust sim-core pending) |
| `[~]` | **COMP-003** | `gate_nand` | NAND Gate | `[x]` | `[x]` | `[ ]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`; Render/UX (P3): `web/src/renderer/{assets,SchematicScene,hitTest,interaction}.ts`, `assets.test.ts`, `SchematicScene.test.ts`, `hitTest.test.ts`, `interaction.test.ts` (P4 Rust sim-core pending) |
| `[~]` | **COMP-004** | `gate_or` | OR Gate | `[x]` | `[x]` | `[ ]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`; Render/UX (P3): `web/src/renderer/{assets,SchematicScene,hitTest,interaction}.ts`, `assets.test.ts`, `SchematicScene.test.ts`, `hitTest.test.ts`, `interaction.test.ts` (P4 Rust sim-core pending) |
| `[~]` | **COMP-005** | `gate_nor` | NOR Gate | `[x]` | `[x]` | `[ ]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`; Render/UX (P3): `web/src/renderer/{assets,SchematicScene,hitTest,interaction}.ts`, `assets.test.ts`, `SchematicScene.test.ts`, `hitTest.test.ts`, `interaction.test.ts` (P4 Rust sim-core pending) |
| `[~]` | **COMP-006** | `gate_xor` | XOR Gate | `[x]` | `[x]` | `[ ]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`; Render/UX (P3): `web/src/renderer/{assets,SchematicScene,hitTest,interaction}.ts`, `assets.test.ts`, `SchematicScene.test.ts`, `hitTest.test.ts`, `interaction.test.ts` (P4 Rust sim-core pending) |
| `[~]` | **COMP-007** | `io_button` | Momentary Push-Button | `[x]` | `[x]` | `[ ]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`; Render/UX (P3): `web/src/renderer/{assets,SchematicScene,hitTest,interaction}.ts`, `assets.test.ts`, `SchematicScene.test.ts`, `hitTest.test.ts`, `interaction.test.ts` (P4 Rust sim-core pending) |
| `[~]` | **COMP-008** | `io_switch` | Toggle Switch | `[x]` | `[x]` | `[ ]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`; Render/UX (P3): `web/src/renderer/{assets,SchematicScene,hitTest,interaction}.ts`, `assets.test.ts`, `SchematicScene.test.ts`, `hitTest.test.ts`, `interaction.test.ts` (P4 Rust sim-core pending) |
| `[~]` | **COMP-009** | `io_clock` | Clock Source | `[x]` | `[x]` | `[ ]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`; Render/UX (P3): `web/src/renderer/{assets,SchematicScene,hitTest,interaction}.ts`, `assets.test.ts`, `SchematicScene.test.ts`, `hitTest.test.ts`, `interaction.test.ts` (P4 Rust sim-core pending) |
| `[~]` | **COMP-010** | `io_led` | Single-Color LED | `[x]` | `[x]` | `[ ]` | Catalog (P2): `web/src/core/catalog.ts`, `catalog.test.ts`, `tokens.css`; Render/UX (P3): `web/src/renderer/{theme,assets,SchematicScene,hitTest,interaction}.ts`, `theme.test.ts`, `assets.test.ts`, `SchematicScene.test.ts` (P4 Rust sim-core pending) |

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
| `[x]` | **STYLE-TS-002** | Branded Domain Identifiers | Phase 1, 3 | `web/src/core/ids.ts` (`NodeId`, `ComponentId`, `WireId`, `SubcircuitId`, `GridX`, `GridY`, `ComponentIdAllocator`), `compiler.ts` (`internedPaths`); `ids.test.ts` & `520/520` Vitest PASS |
| `[x]` | **STYLE-TS-003** | Pure Headless `core/` Boundary | Phase 1, 3 | `web/src/core/` (`8` source modules incl. `routing.ts`, `rubberband.ts`) zero non-headless imports (`audit-codebase.sh` & Vitest PASS) |
| `[x]` | **STYLE-TS-004** | Unified TS/Svelte Formatting & Linting | Phase 1–3 | `web/biome.json`; `biome check` (`85` files), `svelte-check` (`0` errors/`0` warnings), `tsc --noEmit` PASS via `./scripts/check.sh` |
| `[ ]` | **STYLE-TEST-001** | Rust Unit & Timing Suites | Phase 4 | Phase 4 `crates/sim-core` pending |
| `[ ]` | **STYLE-TEST-002** | Rust Property-Based Invariants (`proptest`) | Phase 4 | Phase 4 `crates/sim-core` pending |
| `[x]` | **STYLE-TEST-003** | Frontend Headless Suites (`Vitest`) | Phase 1–3 | `520/520` Vitest across `34` files (`core/`, `worker/`, `renderer/`, `storage/`, `ui/`, `e2e/` tiers 1–5: `345/345` across `9` files incl. `31/31` Tier 5 adversarial) PASS via `./scripts/check.sh` |
| `[x]` | **STYLE-TEST-004** | Portable Shell Scripts (`./scripts/`) | Phase 1 | `scripts/{build-wasm.sh,dev.sh,check.sh,serve-static.py}`; `./scripts/check.sh` & `audit-codebase.sh` PASS |
