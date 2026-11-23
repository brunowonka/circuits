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

### Phase 3 — PixiJS v8 Renderer, Interactive Canvas Wiring & Rubber-Banding *(Active Follow-Ups)*
- **Canvas Swap Boundary** ([001 §2](./001-svelte-ui-shell.md#2-canvas-placeholder-swap-boundary--deferred-phase-3-controls), [001 §5](./001-svelte-ui-shell.md#5-recommended-phase-3--phase-4-follow-ups)): Replace `<CanvasPlaceholderList>` inside `web/src/ui/components/SchematicViewport.svelte` with `<PixiCanvas>` (`web/src/renderer/`).
- **Deferred Interactive Canvas & Inspector Actions** ([001 §2](./001-svelte-ui-shell.md#2-canvas-placeholder-swap-boundary--deferred-phase-3-controls), [001 §5](./001-svelte-ui-shell.md#5-recommended-phase-3--phase-4-follow-ups)): Wire interactive Manhattan routing (`Wire (W)`), wire splitting/T-junctions, rubber-banding, 2D camera pan/zoom/bounding-box `Fit`, Inspector Mode A2 `Open Source Project`, and Mode A3 `Snap Group to Grid`.

### Phase 4 — Rust/Wasm Simulation Engine & Browser E2E *(Pending Follow-Ups)*
- **Wasm Engine Swap & Property Testing** ([001 §4.2](./001-svelte-ui-shell.md#42-residual-low-severity-tier-5-caveats), [001 §5](./001-svelte-ui-shell.md#5-recommended-phase-3--phase-4-follow-ups)): Implement `crates/sim-core` unit-delay simulation engine + `proptest` invariants and wire `crates/sim-wasm` into `sim.worker.ts` in place of `MockSimEngine`.
- **Live Browser E2E Verification** ([001 §4.1](./001-svelte-ui-shell.md#41-node-vitest-verification-scope-no-live-chromium--playwright-execution), [001 §5](./001-svelte-ui-shell.md#5-recommended-phase-3--phase-4-follow-ups)): Complement the Node `Vitest` suite with live Chromium/Playwright browser E2E checks covering real DOM layout, `<input type="file">`, `IndexedDB`, and COOP/COEP `Worker` isolation.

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
