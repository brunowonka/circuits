# 001: Svelte 5 UI Shell

This decision log was created while scaffolding the main Svelte 5 UI shell, wireframed modals, reactive workspace model, dual browser persistence, and `SharedArrayBuffer` simulation worker bridge for **Circuits**. Per task scope, PixiJS v8 main-canvas rendering was intentionally skipped in favor of an interactive component list placeholder (`<CanvasPlaceholderList>`) for components dropped onto the canvas, and all specification, interface, and verification ambiguities encountered during execution were resolved and recorded here across PM, Designer, and Tech Lead gates.

- **Date**: `2026-11-22`
- **Branch**: `teamwork_let_s_scaffold`
- **Phases Covered**: Phase 2 primary build (+ Phase 1 Step 3 Worker/SAB bridge; Phase 3 & Phase 4 boundaries/follow-ups)

---

## 1. Resolved Specification & Interface Ambiguities

### 1.1 `FlattenedNetlist.netlistGeneration`, `customSubcircuits` Omission, and `loadNetlist` Mode Normalization
- **Ambiguity**: `IPC_PROTOCOL.md §3.1` specifies `FlattenedNetlist.netlistGeneration` and omits `customSubcircuits` (since custom ICs are recursively flattened into primitives prior to worker upload), whereas internal planning prose referenced `netlistGen` and `customSubcircuits?`. Similarly, `IPC_PROTOCOL.md §4.1` defines `LoadNetlist.mode` as `'coldReset' | 'preserveState'`, while early interface drafts wrote `'reset' | 'preserveState'`.
- **Decision**:
  - `web/src/core/netlist.ts` (`FlattenedNetlist`, lines `55-62`) and `web/src/core/compiler.ts` (`compileSchematic`) implement the normative `IPC_PROTOCOL.md §3.1` field name `netlistGeneration` and omit `customSubcircuits`. Telemetry retains `TelemetrySnapshot.appliedNetlistGen` per `IPC_PROTOCOL.md §5.2`.
  - `SimulationClient.loadNetlist(netlist, mode)` (`web/src/worker/client.ts:388-391`) accepts `LoadNetlistMode | 'reset'` and normalizes `'reset' -> 'coldReset'` before dispatching to `MockSimEngine` or `sim.worker.ts`.

### 1.2 `SimulationClient.setTargetHz(targetHz)` vs. `setTargetMilliHz(milliHz)` & Safe-Integer Validation
- **Ambiguity**: `IPC_PROTOCOL.md §4.1` specifies `SetTargetHz` with `targetHz: number` in Hz, whereas some early notes wrote `setTargetHz(milliHz: number)`.
- **Decision**:
  - `SimulationClient.setTargetHz(targetHz)` (`web/src/worker/client.ts:582-610`) accepts Hz per `IPC_PROTOCOL.md §4.1`, and `SimulationClient.setTargetMilliHz(milliHz)` (`web/src/worker/client.ts:612-622`) is also exposed for callers needing explicit integer milli-Hz precision.
  - Both `SimulationClient` (`client.ts:585-592, 613-620`), `sim.worker.ts` (`SetTargetHz` handler, lines `399-418`), and `createWorkspaceLogic().setTargetHz` (`web/src/ui/state/workspaceLogic.ts:1698-1708`) validate `Number.isFinite(hz) && hz > 0` and `Number.isSafeInteger(Math.round(hz * 1000))` before converting to `BigInt` micro-Hz/milli-Hz, preventing `RangeError` or `NaN` corruption on extreme inputs.

### 1.3 `SaveResult` Return vs. Thrown `QuotaExceededStorageError` & Exported Bundle IC Layout
- **Ambiguity**: Storage design notes left open whether `ProjectStorageService` returns a discriminated `SaveResult` or throws `QuotaExceededStorageError`, and whether exported `.json` bundles duplicate custom IC definitions inside both `bundle.project.customIcs` and `bundle.customIcs`.
- **Decision**:
  - `LocalStorageProjectStore` (`web/src/storage/localStorageStore.ts`) performs atomic snapshot-and-rollback writes and throws `QuotaExceededStorageError` (`web/src/storage/types.ts:116-146`) on 5 MB / DOM quota exhaustion.
  - `ProjectStorageService.saveProject()` (`web/src/storage/manager.ts:144-191`) catches `QuotaExceededStorageError` and returns `{ ok: false, error: QuotaExceededStorageError }` (`SaveResult`, `types.ts:67-79`), while `renameProject()`, `duplicateProject()`, and `importBundleToBackend()` (`manager.ts:201-250+`) allow `QuotaExceededStorageError` to throw.
  - `workspaceLogic.ts` (`saveActiveProject` lines `1011-1061`, plus rename/duplicate/import recovery paths) handles both `{ ok: false }` results and thrown `QuotaExceededStorageError`, capturing `pendingQuotaProject` / `pendingQuotaImportJson` / `pendingQuotaOrigin` so `QuotaExceededModal.svelte` (`03C`) recovers cleanly across Save, Rename, Duplicate, and Bundle Import.
  - `exportProjectBundle()` (`web/src/storage/bundle.ts:122-140`) collects the transitive custom IC closure into top-level `bundle.customIcs` and sets `bundle.project.customIcs = []` so IC definitions are not duplicated inside the `.json` file; `importProjectBundle()` validates, merges, and cycle-checks both on import.

### 1.4 Subcircuit `port_input` / `port_output` Markers Exposed Early in `PartsPalette.svelte`
- **Ambiguity**: Wireframe notes (`docs/wireframes/01-workspace-shell.md`, `03-modals-and-persistence.md`) mentioned port markers might wait until later IC packaging phases, yet `+ Package Current as IC...` (`PackageIcModal`, `03B`) is wired into the left palette footer in this shell and requires schematic `Input` / `Output` port markers (`REQ-NET-007`).
- **Decision**:
  - Defined `port_input` and `port_output` as non-primitive schematic markers (`isPortMarker: true` in `web/src/core/catalog.ts:208-233` and `PORT_MARKER_CATALOG`) under the `'Subcircuit Ports'` category in `PartsPalette.svelte:11-17`.
  - `compileSchematic()` (`web/src/core/compiler.ts`) extracts and sorts them (`Y` asc, `X` asc, `id` asc) as `ExtractedPort[]` and strips them prior to emitting `FlattenedNetlist` (`ARCH-003`), making `PackageIcModal` (`03B`) and recursive subcircuit compilation work end-to-end today.

### 1.5 Pure TypeScript `workspaceLogic.ts` (Option A) + Thin Svelte 5 `$state` Adapter (`workspace.svelte.ts`)
- **Ambiguity**: `ARCH-004` forbids Svelte imports in `web/src/core/`, and Vitest runs in `environment: 'node'` (`web/vite.config.ts:22`) without `jsdom` or `@testing-library/svelte`.
- **Decision**:
  - Separated all reactive coordination, compilation, worker task serialization, persistence flows, keyboard shortcut handling, and 60fps `requestAnimationFrame` telemetry polling into pure TypeScript `createWorkspaceLogic()` (`web/src/ui/state/workspaceLogic.ts`, zero `svelte`, `pixi.js`, `$effect`, or `node:*` imports) with explicit `subscribe`/`notify` callbacks.
  - Wrapped `createWorkspaceLogic()` in a minimal Svelte 5 adapter `createWorkspaceStore()` (`web/src/ui/state/workspace.svelte.ts:50-56`) using a single `let revision = $state(0)` counter bumped by `logic.subscribe(...)` and read via `void revision;` in getters, with **zero** `$effect` calls across the entire codebase.

### 1.6 Dark Hardware CAD Theme Polarity vs. Low-Fi Grayscale SVG Wireframes
- **Ambiguity**: `docs/wireframes/assets/*.svg` use a light grayscale palette (`#F8F9FA`, `#FFFFFF`, `#CED4DA`) per low-fi wireframing convention, whereas `COMPONENTS.md` (`COMP-010`, pp. 37, 204-208) and `PLAN.md` specify a dark hardware CAD aesthetic.
- **Decision**:
  - Preserved exact wireframe 5-region geometry and callout structure (`52px` TopBar, `248px`/`36px` PartsPalette, `flex: 1` `SchematicViewport` with `16px` HUD inset and `24px` grid unit, `288px` PropertyInspector, `28px` StatusStrip, `100vw x 100vh`, `overflow: hidden`) in `web/src/ui/styles/tokens.css:70-103` and `web/src/ui/App.svelte:66-104`.
  - Applied the dark hardware CAD palette in `web/src/ui/styles/tokens.css:1-63` (imported at `web/src/main.ts:1`): `#0d1117` canvas (`--bg-canvas`), `#161b22` panels (`--bg-panel`), `#2563eb`/`#3b82f6` accents (`--accent-primary`/`--accent-bright`), `#dc2626`/`#d97706`/`#16a34a` status tokens, and normative `COMP-010` LED lit/unlit hex tokens (`#ff2e4c`/`#3d1018`, `#22ff66`/`#0e3b1d`, `#ffd426`/`#3d330d`, `#2ea8ff`/`#0e2a40`).

### 1.7 Exact 3 Wireframed Modals Only (No Standalone Settings or Truth-Table Modals)
- **Ambiguity**: Whether to invent extra dialogs (e.g., Settings or Truth-Table modals) beyond `docs/wireframes/03-modals-and-persistence.md`.
- **Decision**:
  - Implemented strictly the three wireframed modals in `web/src/ui/App.svelte:77-83`:
    1. `ProjectManagerModal.svelte` (`03A`) — New Blank (with unsaved guard), Import `.json`, backend selector (`IndexedDB` vs. `localStorage` + 5 MB meter), Open, inline Rename, Duplicate, Export `.json`, two-step Delete.
    2. `PackageIcModal.svelte` (`03B`) — Display Name, auto `custom_<slug>` `typeId`, Y-then-X sorted West/East port mapping, `4 x Nu` DIP preview, hierarchy/port/cycle validation gate.
    3. `QuotaExceededModal.svelte` (`03C`) — Atomic rollback assurance, payload vs. limit diagnostics, `Switch & Save to Browser IndexedDB`, `Export .json`, Dismiss.
  - All three modals share focus initialization, `Tab`/`Shift+Tab` trapping, and focus restoration via `web/src/ui/modals/modalFocus.ts`. Preferences live inline in `ViewportHudPill`, `PropertyInspector` Mode A1, and `ProjectManagerModal`.

### 1.8 Initial Boot Project (`Untitled Circuit`) & Default `'indexeddb'` Storage Backend
- **Ambiguity**: Whether the app boots with a sample circuit or a blank project, and which persistence provider is the default.
- **Decision**:
  - App boots cleanly (`isDirty: false`) into a blank `'Untitled Circuit'` (`createEmptyProject(...)` in `web/src/ui/state/workspaceLogic.ts:497-500`) ready for immediate editing or loading.
  - Default storage backend is `'indexeddb'` (`DEFAULT_STORAGE_BACKEND = 'indexeddb'` in `web/src/storage/types.ts:14,51-57` and `ProjectStorageService` in `web/src/storage/manager.ts:53,58-63`), matching `03-modals-and-persistence.md` (`IndexedDB (Recommended)`).

---

## 2. Canvas Placeholder Swap Boundary & Deferred Phase 3 Controls

Per the task scope, main PixiJS canvas rendering is skipped in this milestone and replaced by a live component list inside `<SchematicViewport>`.

- **Swap Boundary**: `web/src/ui/components/SchematicViewport.svelte:187-190`:
  ```svelte
  <!-- Phase 3 swap boundary: replace <CanvasPlaceholderList> with <PixiCanvas> -->
  <div class="viewport-content-slot">
    <CanvasPlaceholderList {workspace} />
  </div>
  ```
- **What `<CanvasPlaceholderList>` (`web/src/ui/components/CanvasPlaceholderList.svelte`) Provides Today**:
  - HTML5 drag-and-drop from `PartsPalette`, click-to-arm + viewport/dropzone click-to-place, and palette double-click insertion.
  - Single selection and `Ctrl`/`Cmd`/`Shift` additive multi-selection.
  - Live `nodeStates` pin badges and `REQ-EDIT-007` inner interactive actuators (`stopPropagation()` isolated from card selection): momentary `io_button` plunger, `io_switch` rocker, `io_clock` pulse badge, and `io_led` `COMP-010` lens swatch, plus quick rotate/delete.
- **Stubbed / Deferred Phase 3 Canvas HUD & Inspector Controls**:
  - **`Wire (W)` (`SchematicViewport.svelte:115-122`, `workspaceLogic.ts:1557-1563`)**: Switches `toolMode` to `'wire'` and disarms part placement; interactive pin-to-pin / pin-to-wire Manhattan routing (`REQ-EDIT-004`) and rubber-banding (`REQ-EDIT-006`) await Phase 3 PixiJS (`workspace.addWires()` and compiler union-find/T-junction logic are already implemented and tested).
  - **`Pan (Spc)` (`SchematicViewport.svelte:123-130`, `workspace.svelte.ts:118-125`)**: Switches `effectiveToolMode` to `'pan'` and sets `.pan-cursor` (`cursor: grab`); actual 2D camera translation awaits Phase 3 PixiJS.
  - **`Grid` / `Snap` / `Zoom` (`SchematicViewport.svelte:18,95,97,194-227`)**: Persist `UIPreferences` (`gridVisible`, `snapToGrid`, `zoomPercent` clamped `25%–400%` in `25%` steps) and update the CSS dot-grid `--grid-step` and explicit coordinate rounding (`workspaceLogic.ts:1429-1430`), while DOM cards stay at 1:1 readable scale and interactive drag snapping awaits Phase 3.
  - **`Fit` (`SchematicViewport.svelte:228-235`, `workspaceLogic.ts:1654-1656`)**: Calls `workspace.resetZoom()` (resets zoom to `100%`) rather than fitting a 2D bounding-box camera viewport (Phase 3 PixiJS).
  - **Inspector Mode A2 `Open Source Project` & Mode A3 `Snap Group to Grid` (`PropertyInspector.svelte:375-388, 447-469`)**: Wireframe-noted `Open Source Project` (custom ICs are stored inline in `project.customIcs`, not separate projects) and batch `Snap Group to Grid` are deferred to Phase 3 alongside canvas editing.

---

## 3. Worker/SAB Architecture, Storage Safety & UI Policies

- **Phase 1 Step 3 SAB/Mock Worker + `'degraded-mock'` Fallback (`web/src/worker/`)**:
  - `arena.ts`, `protocol.ts`, `mockSimEngine.ts`, `sim.worker.ts`, and `client.ts` implement the full 64B-aligned `SharedArrayBuffer` arena, `Atomics` SPSC input ring buffer + FIFO overflow coalescer, 2x SAB growth cutover, and deterministic TS mock engine.
  - `workspaceLogic.ts:481` instantiates `new SimulationClient({ strictIsolation: false })` so when `crossOriginIsolated === false` (e.g., an unisolated host), the client enters `'degraded-mock'` mode with a clear `StatusStrip` diagnostic rather than crashing or touching `SharedArrayBuffer`/`Atomics`.
  - `sim.worker.ts:109` publishes `U32_ACTIVE_VRAM_COUNT = 0` (`IPC-004` directory/pool layout validated in `arena.ts`; active peripheral VRAM writers/readers are deferred to Phase 3/4 peripherals).
- **IndexedDB `$state` Proxy Stripping (`web/src/storage/indexedDbStore.ts`, `codec.ts`)**:
  - All `ProjectDocument` objects are stripped to plain JSON-clonable objects via `toPlainProjectDocument()` before `IDBObjectStore.put()` so Svelte 5 `$state` proxies never cause browser `DataCloneError`, and `IndexedDbProjectStore` restricts calls to the `MemoryIDBFactory`-compatible API surface.
- **Simulation & UI Safety Policies (`workspaceLogic.ts`)**:
  - **Reset / Project Load Auto-Pause**: `reset()` (`lines 1687-1696`) and `resetSessionForLoadedProject()` (`lines 852-858`) pause a running simulation before resetting/reloading.
  - **Momentary `io_button` Release Safeguards**: Releases on `pointerup`, `pointercancel`, `lostpointercapture`, `pointerleave` (when not captured), component deletion/undo (`releaseRemovedHeldButtons`, `lines 632-643`), `window` blur (`handleWindowBlur`), project switch, and `dispose()`.
  - **`io_switch` Optimistic Ring/Sequence Reconciliation**: `toggleSwitch()` (`lines 1734-1765`) + `pollTelemetryNow()` (`lines 732-777`) track `arenaGenAtPoke`, `writeIdxAtPoke`, `framePublishSeq`, and `flushPendingPokes()` so switch UI state never flickers backward before the Worker drains the ring.
  - **Broken Project Load Isolation**: `compileAndUpload('coldReset')` (`lines 654-671`) uploads an empty `FlattenedNetlist` (`nodeCount: 0, components: []`) when a newly loaded project fails compilation, preventing stale Worker state from leaking across project loads.

---

## 4. Verification Scope & Residual Caveats

### 4.1 Node Vitest Verification Scope (No Live Chromium / Playwright Execution)
- `web/vite.config.ts:20-23` configures `environment: 'node'`, and `web/package.json` intentionally omits `playwright`, `jsdom`, and `@testing-library/svelte`.
- Consequently, all `317/317` Vitest tests across `21` files execute in Node against real `SharedArrayBuffer` / `Atomics`, `MockSimEngine`, `InMemoryWorkerTransport`, `MemoryStorage`, `MemoryIDBFactory`, `MockRafScheduler`, and mock DOM nodes (`modalFocus.test.ts`), while `.svelte` components and CSS/wireframe contracts are verified statically via `svelte-check` (`0` errors/`0` warnings), `tsc --noEmit`, `biome check`, `vite build`, `audit-codebase.sh`, and `validate-wireframes.py`.
- Live browser Chromium/Playwright testing (DOM layout, `<input type="file">`, real browser `IndexedDB`, pointer capture, and multi-threaded `new Worker(...)` COOP/COEP headers) was **not** executed and remains recommended as a manual check or future Playwright suite.

### 4.2 Residual Low-Severity Tier-5 Caveats
1. **`web/src/worker/client.ts:440-460` (`bindArena` rejection split-brain)**: If `sim.worker.ts` ever rejected `LoadNetlist` after `producer.switchTargetArena(allocated.sab)`, `producer` would point at the new SAB while `finally` also switches `reader`. Effectively unreachable because `allocateArena()` constructs a valid header internally.
2. **`web/src/ui/state/workspaceLogic.ts:743-768, 1750-1754` (1-frame cutover flicker)**: During a sub-microsecond race where `ringProgress.readerArenaGeneration < ringProgress.producerArenaGeneration` sets `seqAtPoke = 0` and the first post-cutover telemetry frame lands before the switch poke is drained, UI state can show a self-healing 1-frame (~16 ms) revert before converging on the next poll.
3. **`web/src/ui/state/workspaceLogic.ts:2141-2180` (`switchAndSaveToIndexedDb`)**: Captures `savedRevSnapshot` during Modal `03C` recovery; safe today because Modal `03C` blocks canvas edits while open.
4. **Rust Engine Remains Phase 1 Skeleton**: `crates/sim-core/src/lib.rs` and `crates/sim-wasm/src/lib.rs` remain Phase 1 domain newtype skeletons (`2/2` Rust tests passing); `MockSimEngine` executes all simulation in Phase 1–3 until Phase 4.

---

## 5. Recommended Phase 3 & Phase 4 Follow-Ups

1. **Phase 3 (Interactive Canvas & PixiJS v8 Renderer)**:
   - Implement interactive Manhattan orthogonal wiring (`REQ-EDIT-004`), wire rubber-banding (`REQ-EDIT-006`), interactive wire splitting / junction dot rendering (`REQ-EDIT-005`), marquee box-selection, cursor-centered zoom, middle/Space-drag pan, and bounding-box `Fit` (`REQ-EDIT-001`, `REQ-EDIT-003`).
   - Implement cached-geometry PixiJS v8 WebGL2 visuals (`ARCH-005`, `REQ-REND-001`–`003`, `005`, `COMP-001`–`010` `Render/UX (P3)`) in `web/src/renderer/` and swap `<CanvasPlaceholderList>` for `<PixiCanvas>` inside `SchematicViewport.svelte:187-190`.
   - Implement deferred Inspector actions (`Open Source Project` / in-place subcircuit peek and Mode A3 `Snap Group to Grid`).
2. **Phase 4 (Rust/Wasm Simulation Engine & Browser E2E)**:
   - Implement `ValidatedNetlist::try_from(...)`, event-driven unit-delay engine (`1 tick = 1 gate delay`), clock scheduler + $O(1)$ idle fast-forwarding, hot-reload state migration, and `proptest` invariants in `crates/sim-core/` (`REQ-SIM-001`–`011`, `COMP-001`–`010` `Sim Engine (P4)`, `STYLE-RS-004`/`005`, `STYLE-TEST-001`/`002`).
   - Wire `crates/sim-wasm` inside `web/src/worker/sim.worker.ts` (replacing `MockSimEngine` while preserving `IPC_PROTOCOL.md` and `SimulationClient`), and add optional headless Chromium / Playwright browser E2E verification.
