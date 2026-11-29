# 009: IndexedDB-Only Persistence, Extended Zoom, Pinned IO, Non-Connecting Placement & Simple ALU Sample

This decision log records the reconciled specification, architectural, UI/UX, renderer, schematic-editing, persistence, and sample-circuit decisions for **Phase 10** across **R1–R5** (`ORIGINAL_REQUEST.md`): (1) removing `localStorage` project-save support in favor of `IndexedDB`-only persistence while keeping UI preferences in `localStorage` and permanently retiring `REQ-STOR-004`, (2) extending the canvas zoom-out floor from `25%` down to `1%` with adaptive stepping and $O(1)$-bounded major-grid LOD, (3) adding zoom-pinned `100%`-scale floating presentation (`REQ-REND-006`) for 9 eligible interactive IO types and pinning `dot-matrix-switch-scanner.json`, (4) disabling wire cloning and coordinate auto-connection on component duplication and canvas drop while preserving drag-over-wires auto-connect, and (5) shipping `SAMPLE-07` (`simple-8-bit-alu`, `REQ-STOR-009`). It reconciles and supersedes conflicting provisions of [001](./001-svelte-ui-shell.md), [002](./002-rendering-engine.md), [007](./007-sample-project-picker.md), and [008](./008-component-library-expansion-and-samples.md) across `REQUIREMENTS.md`, `COMPONENTS.md`, `ARCHITECTURE.md`, `CODE_STYLE.md`, `PLAN.md`, `STATUS.md`, `docs/samples/`, `docs/wireframes/`, `AGENTS.md`, and `web/src/`.

- **Date**: `2026-11-27`
- **Phases Covered**: Phase 10 — R1–R5 Fixes (`M0` Decision Log `009`, Specs & Wireframes; `M1`–`M6` Implementation & Verification)
- **Supersedes / Reconciles**:
  - [001 §1.3](./001-svelte-ui-shell.md#13-saveresult-return-vs-thrown-quotaexceededstorageerror--exported-bundle-ic-layout), [001 §1.7](./001-svelte-ui-shell.md#17-exact-3-wireframed-modals-only-no-standalone-settings-or-truth-table-modals) (`03C` `QuotaExceededModal` removed; `03A`, `03B`, and `008 §3.1` Modal `D` retained), [001 §1.8](./001-svelte-ui-shell.md#18-initial-boot-project-untitled-circuit--default-indexeddb-storage-backend) (dual-backend option removed; `IndexedDB` sole project backend), and [001 §2](./001-svelte-ui-shell.md#2-canvas-placeholder-swap-boundary--deferred-phase-3-controls) (`25%` zoom floor)
  - [002 §1.5](./002-rendering-engine.md#15-zoom-step-granularity-ephemeral-pan--fit-padding--empty-canvas-rules) (`25%` zoom floor, `FIT_MIN_ZOOM = 0.25`, linear `±25%` steps) and [002 §1.6](./002-rendering-engine.md#16-wire-selection-splitting-collinear-normalization-z-dogleg-rubber-banding--duplicate-wire-closure) (`duplicateSelected` cloning internal wires on component duplication)
  - [007 §2–§3](./007-sample-project-picker.md) (any `"IndexedDB or localStorage"` sample-storage phrasing superseded to `IndexedDB`-only)
  - [008 §5.3](./008-component-library-expansion-and-samples.md#53-sample-06-256-toggle-switches-1616-grid--1616-dot-matrix-display-dot-matrix-switch-scanner) (`SAMPLE-06` `256 × io_switch` + `1 × io_dot_matrix_16` now pinned by default, clarifying `6u × 6u` switch pitch and `T5-P7-14` zoom rules)

---

## 1. R1 — IndexedDB-Only Project Persistence & `REQ-STOR-004` Retirement

### 1.1 `PreferencesStore` Boundary vs. Project Persistence (`REQ-STOR-001`, `REQ-STOR-002`, `REQ-STOR-003`, `REQ-STOR-005`)
- **Ambiguity**: `ORIGINAL_REQUEST.md` requires removing *"all support code and UI mentions for saving projects to Local Storage so projects always save to IndexedDB"*, while `web/src/storage/preferences.ts` stores lightweight UI settings (`gridVisible`, `snapToGrid`, `paletteCollapsed`, `zoomPercent`, plus `defaultBackend`) in `localStorage` under `circuits:ui-preferences:v1`.
- **Options Considered**:
  1. **Option A — Delete Project-Save `localStorage` Only; Retain `PreferencesStore` Without `defaultBackend`**: Delete `LocalStorageProjectStore` (`web/src/storage/localStorageStore.ts` + `.test.ts`), `QuotaExceededStorageError`, `StorageBackend`, `DEFAULT_STORAGE_BACKEND`, `UIPreferences.defaultBackend`, `QuotaExceededModal.svelte` (Modal `03C`), and all backend-switching/quota-meter UI (`ProjectManagerModal.svelte`, `PropertyInspector.svelte` Mode A1, `StatusStrip.svelte`, `App.svelte`, `workspaceLogic.ts`), while keeping `PreferencesStore` in `localStorage` strictly for UI preferences and ignoring any legacy `defaultBackend` key on read.
  2. **Option B — Migrate UI Preferences to `IndexedDB`**: Forces async initialization on every boot before grid/snap/zoom preferences are readable, unnecessarily complicating startup for non-project state.
- **Decision**: **Option A** (superseding [001 §1.3](./001-svelte-ui-shell.md#13-saveresult-return-vs-thrown-quotaexceededstorageerror--exported-bundle-ic-layout), `03C` in [001 §1.7](./001-svelte-ui-shell.md#17-exact-3-wireframed-modals-only-no-standalone-settings-or-truth-table-modals), and dual-backend framing in [001 §1.8](./001-svelte-ui-shell.md#18-initial-boot-project-untitled-circuit--default-indexeddb-storage-backend) and [007](./007-sample-project-picker.md)).
  - `ProjectStorageService` (`web/src/storage/manager.ts`) becomes strictly `IndexedDB`-backed (`listProjects`, `loadProject`, `saveProject`, `deleteProject`, `renameProject`, `duplicateProject`, `importBundleToIndexedDb`), moving `measureUtf8Bytes` to `web/src/storage/codec.ts` and simplifying `SaveResult` to `{ ok: true, project, summary, payloadBytes }`.
  - `PreferencesStore` (`circuits:ui-preferences:v1`) remains in `localStorage` strictly for `gridVisible`, `snapToGrid`, `paletteCollapsed`, and `zoomPercent`. `parseUIPreferences()` safely ignores any legacy `defaultBackend` property on existing browsers and drops it on next write.
  - `StatusStrip.svelte` displays `Storage: IndexedDB`, `ProjectManagerModal.svelte` drops the backend switcher sidebar card, quota bar, and `BACKEND` column (`4` columns: `PROJECT NAME | PARTS / ICs | MODIFIED | ACTIONS`), and `PropertyInspector.svelte` Mode A1 removes `STORAGE PREFERENCE`.
- **Rationale & References**: Satisfies R1 completely with zero `localStorage` project/subcircuit persistence while preserving synchronous UI preference hydration (`REQ-STOR-002`).

### 1.2 Permanent Retirement of `REQ-STOR-004`
- **Ambiguity**: How to handle `REQ-STOR-004` (*Graceful `localStorage` Quota Handling*) once `LocalStorageProjectStore` and `QuotaExceededModal` are deleted, given `.agents/skills/pm/SKILL.md §2.C.1` (never reuse retired IDs), `.agents/skills/pm/scripts/audit-status.sh` (requires 1:1 token parity across specs and `STATUS.md`), and `.agents/skills/designer/scripts/validate-wireframes.py:38` (lists `REQ-STOR-004` in `EXPECTED_UI_IDS`).
- **Options Considered**:
  1. **Option A — Permanently Retire & Remove `REQ-STOR-004` Without Reuse**: Remove `REQ-STOR-004` from `REQUIREMENTS.md`, `STATUS.md`, `docs/wireframes/`, and `validate-wireframes.py`, never reuse ID `REQ-STOR-004`, and avoid leaving the literal token `REQ-STOR-004` in `REQUIREMENTS.md` so `audit-status.sh` does not expect an orphaned `STATUS.md` row.
  2. **Option B — Leave `REQ-STOR-004` Marked `[x]` in `REQUIREMENTS.md`/`STATUS.md`**: Misreports a deleted feature as implemented and forces `validate-wireframes.py` to keep dead Modal `03C` references.
- **Decision**: **Option A** — `REQ-STOR-004` is permanently retired and removed from `REQUIREMENTS.md`, `STATUS.md`, `docs/wireframes/`, and `validate-wireframes.py` (never reused). `STYLE-TEST-003` in `CODE_STYLE.md` replaces *"localStorage quota-exceeded graceful rollback/error handling"* with *"IndexedDB project persistence and UI preferences persistence"*.
- **Rationale & References**: Keeps `audit-status.sh` and `validate-wireframes.py` 100% truthful and synchronized.

---

## 2. R2 — Extended Zoom-Out Floor (`1%–400%`), `FIT_MIN_ZOOM`, Adaptive Stepping & Grid LOD (`REQ-EDIT-001`, `REQ-REND-005`)

### 2.1 Minimum Zoom Floor & `Fit` Alignment
- **Ambiguity**: `ORIGINAL_REQUEST.md` targets *"around 1%, with the exact floor decided by the team"*, leaving exact `MIN_CAMERA_ZOOM`, `FIT_MIN_ZOOM`, button step increments below `25%`, and deep-zoom grid rendering open.
- **Options Considered**:
  1. **Option A — Exact `1%` (`0.01`) Floor for Both Manual Zoom & `Fit`, Adaptive Stops, and 3-Tier Major Grid LOD**: Lower `MIN_CAMERA_ZOOM`, `FIT_MIN_ZOOM`, `MIN_ZOOM_PERCENT`, and `MIN_CAMERA_ZOOM_PERCENT` to `1%` (`0.01`); keep `MAX_CAMERA_ZOOM = 4.0` (`400%`) and `FIT_MAX_ZOOM = 1.5`; replace linear `±25%` below `25%` with discrete adaptive stops; and scale major grid line step size (`5u / 25u / 125u`).
  2. **Option B — Keep `FIT_MIN_ZOOM = 0.25` or Fixed `5u` Grid**: Clips `Fit` on large schematics like `dot-matrix-switch-scanner` (`~7%` natural fit on `1280×800`) and draws `1,700–2,500+` sub-2px lines at `1%` zoom.
- **Decision**: **Option A** (superseding [001 §2](./001-svelte-ui-shell.md#2-canvas-placeholder-swap-boundary--deferred-phase-3-controls) and [002 §1.5](./002-rendering-engine.md#15-zoom-step-granularity-ephemeral-pan--fit-padding--empty-canvas-rules)):
  - **Bounds**: `MIN_CAMERA_ZOOM = 0.01`, `FIT_MIN_ZOOM = 0.01`, `MIN_ZOOM_PERCENT = 1`, `MIN_CAMERA_ZOOM_PERCENT = 1`, `MAX_CAMERA_ZOOM = 4.0`, `MAX_ZOOM_PERCENT = 400`, `FIT_MAX_ZOOM = 1.5`. Remove all hardcoded `25` clamps in `web/src/renderer/camera.ts` and `web/src/renderer/PixiSchematicRenderer.ts`.
  - **Adaptive Zoom Stops (`web/src/storage/preferences.ts` `ZOOM_STOPS` + `stepZoomPercent`)**:
    `[1, 2, 5, 10, 15, 20, 25, 50, 75, 100, 125, 150, 175, 200, 225, 250, 275, 300, 325, 350, 375, 400]`.
    Toolbar `+`/`-` and `Cmd/Ctrl + +/-` (`workspaceLogic.zoomIn` / `zoomOut`) advance to the strictly next/previous stop in `ZOOM_STOPS` (so e.g. `30% -> 25% -> 20% -> 15% -> 10% -> 5% -> 2% -> 1%`), while mouse-wheel zoom uses smooth multiplicative scaling down to `1%` with the existing `±1%` minimum delta guard.
  - **$O(1)$-Bounded Major Grid LOD (`SchematicScene.ts` `computeGridLod` & `updateGridLayer`)**:
    - `zoom >= 0.20` (`20%–400%`): `majorGridStepUnits = 5` (`120px` world, `>= 24px` screen spacing), `majorLineAlpha = 0.85`.
    - `0.04 <= zoom < 0.20` (`4%–19%`): `majorGridStepUnits = 25` (`600px` world, `24–114px` screen spacing), `majorLineAlpha = 0.55`.
    - `zoom < 0.04` (`1%–3%`): `majorGridStepUnits = 125` (`3,000px` world, `30–119px` screen spacing), `majorLineAlpha = 0.40`.
    - Keeps existing `getCameraLod(zoom)` 4-tier thresholds (`>= 0.75`, `> 0.5`, `>= 0.35`, `< 0.35`) and screen-clamped wire/handle widths (`>= 1.25px` / `>= 5px`) intact.
- **Rationale & References**: Guarantees `updateGridLayer()` draws `O(viewport_px / 24)` lines (`<= ~100` total on `1920×1080`) with zero Moiré down to `1%` zoom, while `Fit` (`f`) frames arbitrarily large circuits cleanly.

---

## 3. R3 — Zoom-Pinned Interactive IO Components (`REQ-REND-006`) & `SAMPLE-06` Pinning

### 3.1 Eligible Component Set (`9` of `10` `io_*` Primitives)
- **Ambiguity**: `ORIGINAL_REQUEST.md` enables pinning *"only for interactive IO components (such as buttons, scopes, displays, and LEDs, with the exact component set decided by the team)"*, leaving `io_clock` and non-IO/annotation/custom types to be classified.
- **Options Considered**:
  1. **Option A — Include 9 Interactive Input & Visual Display/Indicator `io_*` Types; Exclude `io_clock` & Non-IO Types**: Include `io_button` (`COMP-007`), `io_switch` (`COMP-008`), `io_input_8` (`COMP-018`), `io_led` (`COMP-010`), `io_7seg` (`COMP-019`), `io_color_led` (`COMP-020`), `io_scope_8` (`COMP-021`), `io_ascii_display` (`COMP-034`), and `io_dot_matrix_16` (`COMP-036`). Exclude `io_clock` (`COMP-009`), all gates/MUXes/flip-flops/sequential/arithmetic/memory (`mem_rw_64k`), ports, annotations, and `custom_*` ICs.
  2. **Option B — Include `io_clock` or `mem_rw_64k`**: `io_clock` has no interactive canvas actuator (`hasInnerActuator: false`) and no data readout, while `mem_rw_64k` is a `7×30u` memory array opened via Modal D (`REQ-UI-006`).
- **Decision**: **Option A** — Define `PINNABLE_IO_TYPE_IDS` and `isPinnableIoType(typeId)` in `web/src/core/schematic.ts` (exported via `web/src/core/index.ts`) for the exact 9 eligible `io_*` primitives:
  - **Interactive Inputs (`3`)**: `io_button`, `io_switch`, `io_input_8`
  - **Indicators, Scopes & Displays (`6`)**: `io_led`, `io_7seg`, `io_color_led`, `io_scope_8`, `io_ascii_display`, `io_dot_matrix_16`
  - **Excluded**: `io_clock` and all non-IO/port/memory/annotation/custom components.

### 3.2 Persistence, Netlist Stripping & Property Inspector Control
- **Decision**:
  - Add optional `pinned?: boolean` to `ComponentParams` (`web/src/core/schematic.ts`), canonically omitted when `false` or `undefined` (`schemaVersion: 1` backward compatible).
  - `web/src/storage/codec.ts` validates `typeof raw.pinned === 'boolean'`, rejects `pinned: true` on non-eligible types (`INVALID_PROJECT_DATA`), and strips `false`.
  - `web/src/core/commands.ts` (`mergeComponentParams`) and `workspaceLogic.ts` (`updateComponentProps`) gate `pinned` via `isPinnableIoType`, emit undoable `UpdateComponentPropsCommand` entries (`true <-> false`), and keep `false -> false` as a clean no-op.
  - `web/src/core/compiler.ts` omits `pinned` from `FlattenedNetlist` (`ARCH-003`).
  - `PropertyInspector.svelte` (Mode A2 single-select) renders the **Zoom Pinning** toggle (`Pin at 100% scale when zoomed out`) **only** when `isPinnableIoType(selectedComp.typeId)` is `true`, disabled when `workspace.activePeekIc !== null` (Custom IC Peek).

### 3.3 `overlayLayer.pinnedLayer` Rendering, Floating Card Tokens, Culling & Hitboxes
- **Ambiguity**: How to render `100%`-scale main-display cards without wires, preserve existing scene container count assertions (`SchematicScene.test.ts:112-113`, `phase6_t1_features.test.ts:770`), maintain `ARCH-005` zero per-frame allocations, cull off-screen widgets on pan, and map hitboxes cleanly—especially for dense arrays like `dot-matrix-switch-scanner.json`.
- **Options Considered**:
  1. **Option A — `overlayLayer.pinnedLayer` + World-Center Anchor + Pre-Allocated Floating Frame**: Create `pinnedLayer` inside `overlayLayer` (preserving `stage.children.length === 2` and `worldContainer.children.length === 6`), reparent active pinned entries (`pinned === true && zoom < 1.0`) upright (`0°`) centered on `(cx, cy)` at `invScale = 1 / zoom`, hide stubs/dots/pin-labels/wires, render pre-allocated vector elevation skirt + opaque backdrop + floating border, cull via `getEffectiveComponentWorldBounds`, and hit-test in reverse draw order before unpinned items.
  2. **Option B — Top-Level `stage` Layer or Edge-Docked HUD**: Breaks `stage.children.length === 2` tests or violates R3's panning visibility requirement (*"stays visible only when panning puts it on screen"*).
- **Decision**: **Option A**:
  - **Scene Hierarchy**: `readonly pinnedLayer = new Container()` inside `overlayLayer` (between `contentionContainer` and `selectionOverlayGfx`), preserving `stage.children.length === 2` and `worldContainer.children.length === 6`.
  - **Transform & Main-Display Presentation (`zoom < 1.0`)**:
    - Upright (`0°`) `100%` screen scale (`invScale = 1 / zoom`) anchored at component world center `(cx, cy) = ((bounds.minX + bounds.maxX)/2, (bounds.minY + bounds.maxY)/2)`.
    - Hide pin stubs (`stubGfx`), pin dots (`dotContainer`), and pin-side micro-labels (`pinLabelObjects`: `o0..o7`, `i0..i7`, `a..dp`, `b0..r2`, `d0..d7`, `CLK`, `VAL`, `RST`, `clkChevron`), keeping main display badges (`displayBadgeObjects`) and `primaryLabelText` visible, while schematic wires remain behind the card on `wireLayer`.
    - When `zoom >= 1.0`, entries return to `componentLayer` / `labelLayer` with `scale = 1`, `pivot = (0, 0)`, normal rotation, and hidden floating card border.
  - **Pre-Allocated Floating Border Tokens (`ARCH-005`, zero `DropShadowFilter` / per-frame rebuilds)**:
    - Pre-allocated `pinnedBorderGfx` behind the housing: elevation skirt (`0x010409`, `alpha: 0.65`), opaque card backdrop (`0x1c2128`, `alpha: 0.96`, `rx = 8px`), and floating border stroke (`0x93c5fd` at `alpha: 0.55` idle / `0.95` hover + `#3b82f6` selection outline/handles at `100%` screen scale).
  - **Expanded Culling & Panning Visibility**: `getEffectiveComponentWorldBounds(c, zoom)` expands bounds by `invScale` (+ border/halo margin). Both `updateLiveSignals` culling and `outerContainer`/`labelContainer` visibility test `effBounds` against `getViewportWorldBounds`, so pinned widgets update and display **only** while panning keeps their expanded bounds on screen.
  - **Hitbox Mapping (`hitTest.ts`, `interaction.ts`)**: When `zoom < 1.0`, `hitTestCanvasPoint` checks active pinned entries first (after `anno_box` `resize-handle`, in reverse `pinnedLayer` draw order—selected/hovered topmost first), mapping `(worldX, worldY)` via `worldToPinnedLocal` (`cx + (worldX - cx) * zoom`, `cy + (worldY - cy) * zoom`) onto inner actuators (`io_button`, `io_switch`, `io_input_8` `▲`/`▼`) and the floating card body, while skipping pin hits on pinned components. `pointerup`/`pointercancel`/`blur` release tracks `(componentId, pointerId)` so mid-press zoom changes never stick.

### 3.4 `dot-matrix-switch-scanner.json` (`SAMPLE-06`) Pinning & `T5-P7-14` Zoom Rule
- **Ambiguity**: `ORIGINAL_REQUEST.md` requests *"Pin all the buttons and the display in the dot matrix sample project"*, whereas `web/public/samples/dot-matrix-switch-scanner.json` uses **`256 × io_switch`** (on a `6u × 6u` = `144px` pitch) and **`1 × io_dot_matrix_16`** (and `0 × io_button`). Furthermore, `docs/samples/dot-matrix-switch-scanner.md §5.2` (`T5-P7-14`) previously tested hitting all `256` switches at `computeFitCamera` zoom—which drops from `25%` to `~7%–12%` under R2, where `100%`-scale pinned switch cards overlap.
- **Decision** (superseding unpinned state in [008 §5.3](./008-component-library-expansion-and-samples.md#53-sample-06-256-toggle-switches-1616-grid--1616-dot-matrix-display-dot-matrix-switch-scanner)):
  - Set `params.pinned = true` on all **`256 × io_switch`** instances and **`1 × io_dot_matrix_16`** in `web/public/samples/dot-matrix-switch-scanner.json`.
  - Update `docs/samples/dot-matrix-switch-scanner.md §5.2` and `phase9_samples.test.ts` (`T5-P7-14`): verify unobstructed individual hit-testing of all `256` pinned `io_switch` actuators at **`zoom >= 35%`** (e.g., `50%`, clear of the `~32%–39%` card-overlap threshold on the `6u` pitch), while verifying `Fit` (`~7%–12%`) renders `pinnedLayer` cleanly and routes clicks in reverse-painter order to the visibly topmost switch alongside the unobstructed `io_dot_matrix_16` display.

---

## 4. R4 — Non-Connecting Canvas Drop & Duplicate vs. Drag-Over-Wires Auto-Connect (`REQ-EDIT-003`, `REQ-EDIT-005`, `REQ-EDIT-006`)

### 4.1 Disabling Auto-Connect & Wire Cloning on Drop and Duplicate
- **Ambiguity**: `compiler.ts` connects pins unconditionally by `(x, y)` grid coordinate overlap, and `workspaceLogic.duplicateSelected()` invokes `collectInternalWireIds()` to clone attached/internal wires onto duplicated components. R4 requires newly dropped or duplicated components to always end up with **zero** connections while preserving auto-connect when dragging an existing component over existing wires.
- **Options Considered**:
  1. **Option A — `wireIds: []` on Component Duplicate + `PlacedComponent.isolatedPins?: readonly string[]`**:
     - `workspaceLogic.duplicateSelected()` passes `wireIds: []` when `selectedComponentIds.length > 0` (preserving pure-wire duplication when `selectedComponentIds.length === 0`).
     - Add `PlacedComponent.isolatedPins?: readonly string[]` (`web/src/core/schematic.ts`, omitted when empty, persisted in `codec.ts`), computed via `findOverlappingPinNames` on canvas drop (`placeComponent`) and component duplicate (`createDuplicateComponentsCommand`), respected by `compileSchematic()` and `computeRubberBandPlan()`, and cleared on drag-move (`MoveWithRubberBandCommand`/`MoveComponentsCommand`) or explicit manual wire endpoint routing (`CommitWireRouteCommand`) with Undo/Redo snapshots.
  2. **Option B — Reject Overlapping Drops/Duplicates**: Prevents placing parts on or near existing wires, violating the R4 requirement that dropped/duplicated components succeed at the target position with zero connections.
- **Decision**: **Option A** (superseding internal-wire cloning on component duplication in [002 §1.6](./002-rendering-engine.md#16-wire-selection-splitting-collinear-normalization-z-dogleg-rubber-banding--duplicate-wire-closure)):
  - **Drop (`placeComponent`)**: Computes `isolatedPins = findOverlappingPinNames(...)` against existing wires and components; `compileSchematic()` gives isolated pins unique `UnionFind` tokens so zero connections occur.
  - **Duplicate (`duplicateSelected`)**: Passes `wireIds: []` whenever `selectedComponentIds.length > 0` and computes `isolatedPins` against both existing schematic geometry and previously cloned siblings (`extraComponents`), guaranteeing zero connections even on `(+2, +2)` overlap. Pure-wire duplication (`selectedComponentIds.length === 0`) remains supported.
  - **Drag-Move (`MoveWithRubberBandCommand`, `MoveComponentsCommand`)**: `computeRubberBandPlan` excludes `isolatedPins` pre-move (`movedPinPoints`, `stationaryPinPoints`) so nearby wires aren't falsely stretched, includes all moved pins in `postMovePinPoints` so landing splits wires and auto-connects, and clears `isolatedPins` on move (restored on `undo()`).
  - **Explicit Wire Route (`CommitWireRouteCommand`)**: Clears `isolatedPins` only for pins matching explicit route endpoints `points[0]` or `points[points.length - 1]` (restored on `undo()`).
  - **Test Updates**: Update `T1-P3-F06-05`, `T1-P3-F11-04`, and `workspaceLogic.test.ts:1022-1030` (which previously asserted internal wire cloning on component duplicate) to assert zero connections on component duplicate.

---

## 5. R5 — Simple 8-Bit ALU Sample (`SAMPLE-07`, `REQ-STOR-009`) & E2E File Cap

### 5.1 Circuit Identity, Wiring & Visual Layout
- **Ambiguity**: `ORIGINAL_REQUEST.md` specifies *"a simple ALU sample project with three 8-bit inputs for A, B, and selector, one 8-bit scope on the output, and LEDs on the status pins (with exact wiring and status-pin details resolved by the team)"*. `arith_alu_8` (`COMP-033`) has a 3-bit opcode port `op0..op2`, whereas `io_input_8` has 8 outputs `out0..out7`.
- **Decision**:
  - **Identity**: `SAMPLE-07`, slug `simple-8-bit-alu`, title `Simple 8-Bit ALU`, bundle `web/public/samples/simple-8-bit-alu.json`, spec `docs/samples/simple-8-bit-alu.md`, `manifest.json` entry #7, tracked under **`REQ-STOR-009`** in `REQUIREMENTS.md` and `STATUS.md`.
  - **Inputs (`3 × io_input_8`, West of `arith_alu_8` at `(18, 4)`)**:
    1. `Operand A`: `value: 5`, `radix: "dec"` — `out0..out7` wired to `arith_alu_8.a0..a7`.
    2. `Operand B`: `value: 3`, `radix: "dec"` — `out0..out7` wired straight to `arith_alu_8.b0..b7`.
    3. `Opcode [2:0]`: `value: 0`, `radix: "bin"` — `out0..out2` wired to `arith_alu_8.op0..op2`; **`out3..out7` intentionally left unconnected** and explained with an `anno_label` (`"op[2:0] only; bits [7:3] unused"`).
  - **Output & Status Indicators (East of `arith_alu_8`, zero wire crossings)**:
    - `io_scope_8` (`label: "Result"`, `radix: "dec"`, `signed: false`) wired from `arith_alu_8.out0..out7`.
    - `4 × io_led` spaced cleanly with staircase routing: `ZERO` (`color: "green"` <- `zero`), `CARRY` (`color: "yellow"` <- `carry`), `NEG` (`color: "blue"` <- `neg`), `OVF` (`color: "red"` <- `ovf`).
  - **Annotations (`REQ-EDIT-009`)**: `anno_box` functional groups (`Inputs (A, B, Opcode)`, `8-Bit Combinational ALU`, `Output & Status Flags`, `Opcode Reference (op[2:0])`) plus `anno_label` listing all 8 opcodes (`000 ADD` .. `111 NEG`).
  - **Initial State**: Settles in `1` tick to `5 + 3 = 8` (`ZERO=0`, `CARRY=0`, `NEG=0`, `OVF=0`).

### 5.2 Sample Count & E2E Allowlist Updates
- **Decision**:
  - Update sample count assertions (`6 -> 7`) in `web/src/e2e/sampleFixtures.ts`, `web/src/storage/sampleCatalog.test.ts`, `web/src/e2e/phase7_t1..t5_*.test.ts`, and `web/src/e2e/phase9_samples.test.ts`.
  - Add `web/src/e2e/phase10_r1_r5.test.ts` covering R1–R5 acceptance criteria, and update `allowedE2eSources` / `allowedE2eTestFiles` and the file cap (`39 -> 40`) in `web/src/e2e/tier1_features.test.ts` and `web/src/e2e/tier4_scenarios.test.ts`.

---

## 6. Traceability & Phase 10 Rollup Summary

- **`STATUS.md` Parity (`audit-status.sh`)**:
  - Remove `REQ-STOR-004` (permanently retired; never reused).
  - Add **`REQ-REND-006`** (*Zoom-Pinned Interactive IO Components*) and **`REQ-STOR-009`** (*Simple 8-Bit ALU Curated Sample Circuit*).
  - Total tracked items: `119 - 1 + 2 = 120` (`REQ-REND-*`: `5 -> 6`, `REQ-STOR-*`: `8 -> 8`).
  - Section 5 (`Curated Sample Circuits`): add **`SAMPLE-07`** (`simple-8-bit-alu`, `Simple 8-Bit ALU`), bringing curated samples to `7`.
