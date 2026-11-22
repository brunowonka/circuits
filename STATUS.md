# Implementation Status Tracker (`STATUS.md`)

**Companion Documents**:
- [PLAN.md](file:///home/agy/projects/circuits/PLAN.md) — Active roadmap, milestones, and next steps
- [REQUIREMENTS.md](file:///home/agy/projects/circuits/REQUIREMENTS.md) — Functional requirements (`REQ-*`)
- [ARCHITECTURE.md](file:///home/agy/projects/circuits/ARCHITECTURE.md) — Architecture & IPC specifications (`ARCH-*`, `IPC-*`)
- [IPC_PROTOCOL.md](file:///home/agy/projects/circuits/IPC_PROTOCOL.md) — Normative UI ↔ Simulation Worker wire & `SharedArrayBuffer` protocol
- [COMPONENTS.md](file:///home/agy/projects/circuits/COMPONENTS.md) — Built-in component specifications (`COMP-*`)
- [CODE_STYLE.md](file:///home/agy/projects/circuits/CODE_STYLE.md) — Coding style, lint & test standards (`STYLE-*`)

**Status Legend**:
- `[ ]` **Missing** — Not yet implemented
- `[~]` **In Progress** — Partially implemented or awaiting verification/tests
- `[x]` **Implemented** — Implemented and verified with automated tests/checks

---

## Summary Rollup

| Specification Domain | Source Document | Total | `[x]` Implemented | `[~]` In Progress | `[ ]` Missing |
| :--- | :--- | :---: | :---: | :---: | :---: |
| System Scope (`REQ-SYS-*`) | [REQUIREMENTS.md](file:///home/agy/projects/circuits/REQUIREMENTS.md) | 4 | 0 | 0 | 4 |
| Simulation Engine (`REQ-SIM-*`) | [REQUIREMENTS.md](file:///home/agy/projects/circuits/REQUIREMENTS.md) | 11 | 0 | 0 | 11 |
| Netlist & Subcircuits (`REQ-NET-*`) | [REQUIREMENTS.md](file:///home/agy/projects/circuits/REQUIREMENTS.md) | 7 | 0 | 0 | 7 |
| Schematic Editing (`REQ-EDIT-*`) | [REQUIREMENTS.md](file:///home/agy/projects/circuits/REQUIREMENTS.md) | 8 | 0 | 0 | 8 |
| Rendering (`REQ-REND-*`) | [REQUIREMENTS.md](file:///home/agy/projects/circuits/REQUIREMENTS.md) | 5 | 0 | 0 | 5 |
| UI Chrome (`REQ-UI-*`) | [REQUIREMENTS.md](file:///home/agy/projects/circuits/REQUIREMENTS.md) | 4 | 0 | 0 | 4 |
| Persistence (`REQ-STOR-*`) | [REQUIREMENTS.md](file:///home/agy/projects/circuits/REQUIREMENTS.md) | 4 | 0 | 0 | 4 |
| Component Rules (`REQ-COMP-*`) | [REQUIREMENTS.md](file:///home/agy/projects/circuits/REQUIREMENTS.md) | 4 | 0 | 0 | 4 |
| Architecture (`ARCH-*`) | [ARCHITECTURE.md](file:///home/agy/projects/circuits/ARCHITECTURE.md) | 6 | 1 | 2 | 3 |
| Worker & IPC (`IPC-*`) | [ARCHITECTURE.md](file:///home/agy/projects/circuits/ARCHITECTURE.md) | 7 | 0 | 0 | 7 |
| Built-In Components (`COMP-*`) | [COMPONENTS.md](file:///home/agy/projects/circuits/COMPONENTS.md) | 10 | 0 | 0 | 10 |
| Engineering & Style (`STYLE-*`) | [CODE_STYLE.md](file:///home/agy/projects/circuits/CODE_STYLE.md) | 16 | 2 | 9 | 5 |
| **Total** | **All Specs** | **86** | **3** | **11** | **72** |

---

## 1. Product & Functional Requirements (`REQUIREMENTS.md`)

### 1.1 System Scope (`REQ-SYS-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[ ]` | **REQ-SYS-001** | Browser-Native Operation | Phase 1–4 | — |
| `[ ]` | **REQ-SYS-002** | Architecture Compliance | Phase 1–4 | — |
| `[ ]` | **REQ-SYS-003** | Component Catalog Compliance | Phase 2–4 | — |
| `[ ]` | **REQ-SYS-004** | Engineering & Style Compliance | Phase 1–4 | — |

### 1.2 Simulation Engine & Timing (`REQ-SIM-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[ ]` | **REQ-SIM-001** | 2-State Binary Logic | Phase 4 | — |
| `[ ]` | **REQ-SIM-002** | Undriven Node Default | Phase 4 | — |
| `[ ]` | **REQ-SIM-003** | 1-Bit Engine Primitives | Phase 1, 4 | — |
| `[ ]` | **REQ-SIM-004** | Unified Gate-Delay Tick | Phase 4 | — |
| `[ ]` | **REQ-SIM-005** | Event-Driven Propagation | Phase 4 | — |
| `[ ]` | **REQ-SIM-006** | Asynchronous Feedback Support | Phase 4 | — |
| `[ ]` | **REQ-SIM-007** | Engine-Owned Clock Scheduling | Phase 4 | — |
| `[ ]` | **REQ-SIM-008** | Idle Clock Fast-Forwarding | Phase 4 | — |
| `[ ]` | **REQ-SIM-009** | Multi-Speed Continuous Execution | Phase 4 | — |
| `[ ]` | **REQ-SIM-010** | Transport & Stepping Modes | Phase 1, 4 | — |
| `[ ]` | **REQ-SIM-011** | Live Hot-Reload State Continuity | Phase 4 | — |

### 1.3 Netlist Compilation & Subcircuits (`REQ-NET-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[ ]` | **REQ-NET-001** | Dense Node Compilation | Phase 3 | — |
| `[ ]` | **REQ-NET-002** | Multi-Driver Contention Prevention | Phase 3 | — |
| `[ ]` | **REQ-NET-003** | Bus-Extensible Pin & Wire Schema | Phase 1, 3 | — |
| `[ ]` | **REQ-NET-004** | Custom Subcircuit (IC) Packaging | Phase 2, 3 | — |
| `[ ]` | **REQ-NET-005** | Recursive Subcircuit Flattening | Phase 3 | — |
| `[ ]` | **REQ-NET-006** | Subcircuit Cycle Rejection | Phase 3 | — |
| `[ ]` | **REQ-NET-007** | Subcircuit Input & Output Port Markers | Phase 3 | — |

### 1.4 Schematic Editing & Wiring (`REQ-EDIT-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[ ]` | **REQ-EDIT-001** | Infinite Grid Viewport | Phase 3 | — |
| `[ ]` | **REQ-EDIT-002** | Live Editing While Running | Phase 3, 4 | — |
| `[ ]` | **REQ-EDIT-003** | Component Manipulation | Phase 3 | — |
| `[ ]` | **REQ-EDIT-004** | Manhattan Orthogonal Wiring | Phase 3 | — |
| `[ ]` | **REQ-EDIT-005** | T-Junctions & Net Merging | Phase 3 | — |
| `[ ]` | **REQ-EDIT-006** | Rubber-Banding Connected Wires | Phase 3 | — |
| `[ ]` | **REQ-EDIT-007** | Hybrid Actuator vs. Frame Hit-Testing | Phase 3 | — |
| `[ ]` | **REQ-EDIT-008** | Undo / Redo History | Phase 3 | — |

### 1.5 Visual Feedback & Rendering (`REQ-REND-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[ ]` | **REQ-REND-001** | 60fps Cached-Geometry Rendering | Phase 3 | — |
| `[ ]` | **REQ-REND-002** | Live Wire & Pin State Coloring | Phase 3 | — |
| `[ ]` | **REQ-REND-003** | Hardware Illumination & Glow | Phase 3 | — |
| `[ ]` | **REQ-REND-004** | Crisp Pixel-Screen Scaling | Future / Ext | — |
| `[ ]` | **REQ-REND-005** | Off-Screen Viewport Culling | Phase 3 | — |

### 1.6 Application UI Chrome (`REQ-UI-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[ ]` | **REQ-UI-001** | Searchable Parts Palette | Phase 2 | — |
| `[ ]` | **REQ-UI-002** | Simulation Transport & Telemetry Bar | Phase 2 | — |
| `[ ]` | **REQ-UI-003** | Property Inspector | Phase 2 | — |
| `[ ]` | **REQ-UI-004** | Project Manager | Phase 2 | — |

### 1.7 Persistence & Portability (`REQ-STOR-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[ ]` | **REQ-STOR-001** | Dual Browser Project Storage (`IndexedDB` & `localStorage`) | Phase 2 | — |
| `[ ]` | **REQ-STOR-002** | UI Preferences Persistence | Phase 2 | — |
| `[ ]` | **REQ-STOR-003** | Self-Contained JSON Export & Import | Phase 2 | — |
| `[ ]` | **REQ-STOR-004** | Graceful `localStorage` Quota Handling | Phase 2 | — |

### 1.8 Component Library Rules (`REQ-COMP-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[ ]` | **REQ-COMP-001** | Normative Component Catalog | Phase 2–4 | — |
| `[ ]` | **REQ-COMP-002** | Shared `typeId` Identity | Phase 1–4 | — |
| `[ ]` | **REQ-COMP-003** | Backward-Compatible Catalog Growth | Phase 1–4 | — |
| `[ ]` | **REQ-COMP-004** | Common Component Properties (`label`) | Phase 2, 3 | — |

---

## 2. Architecture & IPC Specifications (`ARCHITECTURE.md`)

### 2.1 Architectural Invariants (`ARCH-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[ ]` | **ARCH-001** | Client-Only Execution | Phase 1–4 | — |
| `[~]` | **ARCH-002** | Stable Rust Compilation | Phase 1, 4 | `scripts/build-wasm.sh` builds `sim-core` + `sim-wasm` on stable `rustc 1.100.0` (`wasm32-unknown-unknown`) |
| `[ ]` | **ARCH-003** | Visual vs. Simulation Separation | Phase 1, 3, 4 | — |
| `[~]` | **ARCH-004** | Headless Frontend Core | Phase 1, 3 | `web/src/core/ids.ts` verified headless (`audit-codebase.sh` & `vitest` PASS) |
| `[ ]` | **ARCH-005** | Geometry Caching & GPU Tinting | Phase 3 | — |
| `[x]` | **ARCH-006** | Cross-Origin Isolation | Phase 1 | `web/vite.config.ts` (`server` + `preview`) & `scripts/serve-static.py` COOP/COEP headers verified (`audit-codebase.sh` + `curl -I`) |

### 2.2 Worker & SharedArrayBuffer IPC (`IPC-*`)
| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[ ]` | **IPC-001** | Dedicated Simulation Worker | Phase 1, 4 | — |
| `[ ]` | **IPC-002** | SharedArrayBuffer Arena | Phase 1 | — |
| `[ ]` | **IPC-003** | Node State Slice | Phase 1, 4 | — |
| `[ ]` | **IPC-004** | Peripheral VRAM Slices | Phase 1 | — |
| `[ ]` | **IPC-005** | Worker Frame Sync (Growth-Safe) | Phase 1, 4 | — |
| `[ ]` | **IPC-006** | Lock-Free Input Ring Buffer | Phase 1, 4 | — |
| `[ ]` | **IPC-007** | Live Telemetry Header | Phase 1, 4 | — |

---

## 3. Built-In Component Catalog (`COMPONENTS.md`)

*(Note: Full `[x]` completion for a component requires catalog metadata in Phase 2, PixiJS rendering/interaction in Phase 3, and Rust simulation behavior in Phase 4.)*

| Status | ID | `typeId` | Component Name | Catalog (P2) | Render/UX (P3) | Sim Engine (P4) | Evidence |
| :---: | :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| `[ ]` | **COMP-001** | `gate_not` | NOT Gate (Inverter) | `[ ]` | `[ ]` | `[ ]` | — |
| `[ ]` | **COMP-002** | `gate_and` | AND Gate | `[ ]` | `[ ]` | `[ ]` | — |
| `[ ]` | **COMP-003** | `gate_nand` | NAND Gate | `[ ]` | `[ ]` | `[ ]` | — |
| `[ ]` | **COMP-004** | `gate_or` | OR Gate | `[ ]` | `[ ]` | `[ ]` | — |
| `[ ]` | **COMP-005** | `gate_nor` | NOR Gate | `[ ]` | `[ ]` | `[ ]` | — |
| `[ ]` | **COMP-006** | `gate_xor` | XOR Gate | `[ ]` | `[ ]` | `[ ]` | — |
| `[ ]` | **COMP-007** | `io_button` | Momentary Push-Button | `[ ]` | `[ ]` | `[ ]` | — |
| `[ ]` | **COMP-008** | `io_switch` | Toggle Switch | `[ ]` | `[ ]` | `[ ]` | — |
| `[ ]` | **COMP-009** | `io_clock` | Clock Source | `[ ]` | `[ ]` | `[ ]` | — |
| `[ ]` | **COMP-010** | `io_led` | Single-Color LED | `[ ]` | `[ ]` | `[ ]` | — |

---

## 4. Coding Style & Engineering Gates (`CODE_STYLE.md`)

| Status | ID | Title | Target Phase | Implementation & Test Evidence |
| :---: | :--- | :--- | :---: | :--- |
| `[~]` | **STYLE-RS-001** | Zero Runtime Dependencies in `sim-core` | Phase 1, 4 | `crates/sim-core/Cargo.toml` (`0` runtime deps; `audit-codebase.sh` PASS) |
| `[~]` | **STYLE-RS-002** | Minimal FFI Dependencies in `sim-wasm` | Phase 1, 4 | `crates/sim-wasm/Cargo.toml` restricted to `sim-core`, `wasm-bindgen`, `serde`, `serde_json` (`audit-codebase.sh` PASS) |
| `[~]` | **STYLE-RS-003** | Ubiquitous Semantic Newtypes | Phase 1, 4 | `crates/sim-core/src/lib.rs`; `cargo test` PASS (`tests::logic_level_inverts_exhaustively`) |
| `[ ]` | **STYLE-RS-004** | Parse, Don't Validate (`ValidatedNetlist`) | Phase 4 | — |
| `[ ]` | **STYLE-RS-005** | Exhaustive Pattern Matching | Phase 4 | — |
| `[~]` | **STYLE-RS-006** | No Unsafe in Core (`forbid(unsafe_code)`) | Phase 1, 4 | `#![forbid(unsafe_code)]` in `crates/sim-core/src/lib.rs` & workspace lints (`audit-codebase.sh` PASS) |
| `[~]` | **STYLE-RS-007** | Panic-Free Library Code (`deny(unwrap/expect)`) | Phase 1, 4 | `unwrap_used` / `expect_used = "deny"` in `Cargo.toml` (`cargo clippy` & `audit-codebase.sh` PASS) |
| `[~]` | **STYLE-RS-008** | Rust Formatting & Clippy Cleanliness | Phase 1, 4 | `cargo fmt --check` & `cargo clippy --workspace --all-targets -- -D warnings` PASS (`scripts/check.sh`) |
| `[x]` | **STYLE-TS-001** | Strict TypeScript Compiler Configuration | Phase 1 | `web/tsconfig.json`; `tsc --noEmit`, `svelte-check`, and `audit-codebase.sh` PASS |
| `[~]` | **STYLE-TS-002** | Branded Domain Identifiers | Phase 1, 3 | `web/src/core/ids.ts` & `web/src/core/ids.test.ts` (`vitest` PASS) |
| `[~]` | **STYLE-TS-003** | Pure Headless `core/` Boundary | Phase 1, 3 | `web/src/core/` zero non-headless imports (`audit-codebase.sh` PASS) |
| `[~]` | **STYLE-TS-004** | Unified TS/Svelte Formatting & Linting | Phase 1–3 | `web/biome.json`; `biome check`, `svelte-check`, `tsc --noEmit` PASS (`scripts/check.sh`) |
| `[ ]` | **STYLE-TEST-001** | Rust Unit & Timing Suites | Phase 4 | — |
| `[ ]` | **STYLE-TEST-002** | Rust Property-Based Invariants (`proptest`) | Phase 4 | — |
| `[ ]` | **STYLE-TEST-003** | Frontend Headless Suites (`Vitest`) | Phase 1–3 | — |
| `[x]` | **STYLE-TEST-004** | Portable Shell Scripts (`./scripts/`) | Phase 1 | `scripts/{build-wasm.sh,dev.sh,check.sh,serve-static.py}`; `./scripts/check.sh` & `audit-codebase.sh` PASS |
