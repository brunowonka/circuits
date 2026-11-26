# 006: Clock Synchronization & Visual Organizational Components

This decision log records the reconciled specification, simulation-engine, IPC, headless-core, persistence, PixiJS v8 rendering, and UI/wireframe decisions for Phase 6: (1) synchronizing newly created, pasted, duplicated, undo-restored, or type-swapped `io_clock` (`COMP-009`) sources to global `Tick(0)` phase during live `PreserveState` edits, and (2) adding two zero-simulation visual organizational schematic annotations (`anno_box` and `anno_label`, tracked under `REQ-EDIT-009`). It documents all resolved ambiguities (`A1–A3` and `B1–B6`), options considered, rationale, and exact file/requirement references across `REQUIREMENTS.md`, `IPC_PROTOCOL.md`, `COMPONENTS.md`, `crates/sim-core/`, `web/src/`, and `docs/wireframes/`.

- **Date**: `2026-11-25`
- **Phases Covered**: Phase 6 — Clock Synchronization & Visual Organizational Components (`M1` specs/wireframes, `M2` `sim-core`/`sim-wasm`/`worker/`, `M3` `web/src/core/` & `web/src/storage/`, `M4` `web/src/renderer/` & `web/src/ui/`, `M5` E2E & gate closure)
- **Reconciles / Extends**: `REQUIREMENTS.md` (`REQ-SIM-007`, `REQ-SIM-011`, `REQ-EDIT-009`), `IPC_PROTOCOL.md §3.4.B`, `COMPONENTS.md`, `docs/wireframes/08-visual-annotations.md`, and [004](./004-simulation-engine.md)

---

## 1. Clock Source Global-Tick Synchronization (`A1–A3`, `REQ-SIM-007`, `REQ-SIM-011`, `COMP-009`)

### 1.1 Global `Tick(0)` Phase Synchronization Formula for Un-Migrated Clocks (`A1`)
- **Ambiguity**: Currently, `SimEngine::apply_netlist` (`crates/sim-core/src/engine.rs:1388-1413`), `NaiveOracle::apply_netlist` (`crates/sim-core/tests/engine_proptest.rs:928-943`), and `MockSimEngine::applyValidatedNetlist` (`web/src/worker/mockSimEngine.ts:793-805`) initialize any newly created, pasted, duplicated, undo-restored, or type-swapped `io_clock` (`prev_ref` is `None` or not `Clock`) unconditionally to `(LogicLevel::Low, half_period.get())` regardless of `current_tick`. As a result, two identical `io_clock` components created at different times during a running or paused simulation (`T > 0`) run out of phase with each other and behave differently than if the circuit were reset to `Tick(0)`.
- **Options Considered**:
  1. **Option A — Global `Tick(0)` Phase Alignment (`T / H` & `T % H`)**: Synchronize any un-migrated `io_clock` (where `prev_ref` is `None` or a different `ComponentKind`) to the exact output level and remaining countdown it would have had if it had been running since `Tick(0)`.
  2. **Option B — Peer-Copy Phase Alignment**: Copy phase from the first existing `io_clock` in the netlist with matching `half_period`. (Fails when no matching `half_period` clock exists, when all clocks were momentarily deleted, or when clocks have harmonic ratios like `H=5` and `H=10`.)
  3. **Option C — Keep Creation-Time `(Low, H)`**: Leaves clocks permanently dependent on creation timestamp relative to `Reset`.
- **Decision**: **Option A — Global `Tick(0)` Phase Alignment**:
  - For any `io_clock` with `prev_ref` absent (`None`) or non-`Clock` in `LoadMode::PreserveState` (and identically on `ColdReset` / `T = 0`), at engine tick `T = current_tick` (`u64` / `bigint`) with `H = half_period.get()` (`H >= 1`):
    - `half_cycles = T / H`
    - `current_output = if (half_cycles % 2) == 0 { LogicLevel::Low } else { LogicLevel::High }`
    - `ticks_until_next_edge = H - (T % H)` (always in `1..=H`)
  - At `T = 0` (and on `LoadMode::ColdReset` / `Reset`), `0 / H = 0`, `0 % H = 0`, yielding `(LogicLevel::Low, H)`.
- **Rationale & References**:
  - Guarantees deterministic parity between live-edited circuits at `T > 0` and freshly reset circuits with the same `halfPeriodTicks`, regardless of insertion order, undo/redo restoration, paste/duplication, or whether other clocks exist in the schematic.
  - Note on existing test `crates/sim-core/tests/engine_simulation.rs:874-898`: `ComponentId(5)` is swapped from `io_button` to `io_clock(half_period=20)` at `Tick(40)`. Under the global `Tick(0)` formula, `40 / 20 = 2` (`2 % 2 == 0 -> Low`) and `20 - (40 % 20) = 20`, so existing assertions at `T = 40` remain mathematically consistent while non-aligned ticks (e.g. `T = 25, H = 20 -> High, 15`) now synchronize accurately.
  - Both `SimEngine::apply_netlist` (`crates/sim-core/src/engine.rs`), `NaiveOracle::apply_netlist` (`crates/sim-core/tests/engine_proptest.rs`), and `MockSimEngine::applyValidatedNetlist` (`web/src/worker/mockSimEngine.ts`) must apply this identical formula to preserve `parity.test.ts` and `proptest` differential invariants.

### 1.2 Surviving Clock Preservation & `halfPeriodTicks` Clamping (`A2`)
- **Ambiguity**: When an already-existing `io_clock` (matching `(ComponentId, IoClock)`) survives a `PreserveState` hot-reload and its `halfPeriodTicks` is edited in the Inspector, should it snap to the global `Tick(0)` phase for the new period or preserve its live continuity/clamping behavior?
- **Options Considered**:
  1. **Option A — Preserve Surviving Clock Continuity & Clamp**: Keep the existing `IPC_PROTOCOL.md §3.4.B` rule (`crates/sim-core/src/engine.rs:1390-1397`, `crates/sim-core/tests/engine_simulation.rs:906-922`).
  2. **Option B — Snap Surviving Clocks on Period Change**: Force-overwrite `current_output` and `ticks_until_next_edge` to `(T / H_new) % 2` whenever `halfPeriodTicks` is edited.
- **Decision**: **Option A** — surviving `(ComponentId, IoClock)` instances preserve continuity:
  - Unchanged `half_period`: preserves `(old.current_output, old.ticks_until_next_edge)` verbatim.
  - Changed `half_period`: preserves `old.current_output` and clamps `ticks_until_next_edge = old.ticks_until_next_edge.min(new_half).max(1)`.
- **Rationale**: Editing an existing running clock's period (e.g., shortening `100 -> 5` or lengthening `5 -> 100`) must avoid mid-cycle output glitches and honor existing `REQ-SIM-011` continuity and `engine_simulation.rs:906-922` regression tests. Only newly created, pasted, duplicated, undo-restored, or type-swapped clocks synchronize to global `Tick(0)`.

### 1.3 Downstream Propagation on Hot-Reload (`A3`)
- **Ambiguity**: When a newly inserted `io_clock` at `T > 0` initializes directly to `LogicLevel::High` (`1`), downstream combinational or sequential gates connected at creation/reload time must see and propagate that `High` state cleanly.
- **Decision**: Write `current_output` into `next_node_states[output]` during `apply_netlist` / `applyValidatedNetlist` (`crates/sim-core/src/engine.rs:1414`, `web/src/worker/mockSimEngine.ts:806`). The post-restore evaluation scan (`eval_units` via `unit.needs_tick_work(&self.node_states)` at `engine.rs:1491-1500` and equivalent in `MockSimEngine`) automatically enqueues any downstream gate/FF/counter whose inputs differ from its current outputs (or `curr_clk != prev_clk`) for `current_tick + 1`.
- **Rationale**: Reuses the existing `apply_netlist` dirty-unit enqueueing invariant (`IPC_PROTOCOL.md §3.4.B` item 2) with zero special-case propagation paths.

---

## 2. Visual Organizational Components (`B1–B6`, `REQ-EDIT-009`)

### 2.1 Type IDs, Palette Placement & Non-Simulation Classification (`B1`)
- **Ambiguity**: Should organizational `Box` and `Label` items be assigned `COMP-022`/`COMP-023` simulation component IDs or modeled as non-simulation schematic annotations like `port_input`/`port_output`?
- **Options Considered**:
  1. **Option A — Non-Simulation Schematic Annotations (`REQ-EDIT-009`)**: Define `AnnotationTypeId = 'anno_box' | 'anno_label'` and `ANNOTATION_CATALOG` alongside `PORT_MARKER_CATALOG`, tracked under `REQ-EDIT-009` and excluded from `FlattenedNetlist` and `sim-core` (`ARCH-003`).
  2. **Option B — Full `COMP-022` / `COMP-023` Simulation Components**: Register in `BUILTIN_CATALOG` and teach `sim-core` / `sim-wasm` / `MockSimEngine` about annotation no-ops.
- **Decision**: **Option A** — `anno_box` and `anno_label` are non-simulation schematic annotations governed by **`REQ-EDIT-009`** (mirroring the `port_input`/`port_output` precedent under `REQ-NET-007` in `REQUIREMENTS.md` and `web/src/core/catalog.ts:453-478`):
  - `export type AnnotationTypeId = 'anno_box' | 'anno_label';`
  - `export function isAnnotationTypeId(typeId: string): typeId is AnnotationTypeId`
  - `PaletteCategory`: insert `'Annotations'` strictly **after `'Subcircuit Ports'`** (and before `'Custom ICs'`).
  - `ComponentDescriptor`: add optional `isAnnotation?: true`.
  - `ANNOTATION_CATALOG`:
    - `anno_box`: display name `'Box'`, category `'Annotations'`, default footprint `8×6`, `inputs: []`, `outputs: []`, `hasInnerActuator: false`, `isAnnotation: true`, default `label: 'Group'`, `defaultParams: { width: 8, height: 6, lineStyle: 'dashed' }`.
    - `anno_label`: display name `'Label'`, category `'Annotations'`, default placement footprint `4×1`, `inputs: []`, `outputs: []`, `hasInnerActuator: false`, `isAnnotation: true`, default `label: 'Label'`, `defaultParams: { fontSize: 'md' }`.
  - Neither `anno_box` nor `anno_label` is assigned a `COMP-NNN` ID (keeping `COMP-001`–`COMP-021` strictly reserved for electrical/simulation primitives in `COMPONENTS.md` and `STATUS.md`).
- **Rationale**: Preserves `ARCH-003` (zero UI/visual concepts inside `crates/sim-core` and `crates/sim-wasm`) and prevents unnecessary Rust/Wasm/SPSC churn for purely visual editor annotations.

### 2.2 `ComponentParams` Extensions & Storage Validation (`B2`, `REQ-STOR-003`)
- **Ambiguity**: How should box dimensions, border style, and floating text size be stored and validated under `schemaVersion: 1`?
- **Decision**: Extend `ComponentParams` (`web/src/core/schematic.ts`) and `parseComponentParams` (`web/src/storage/codec.ts`) under `schemaVersion: 1` with four optional properties (`exactOptionalPropertyTypes: true` safe):
  - `width?: number` — integer in `2..=100` (default `8` for `anno_box`).
  - `height?: number` — integer in `2..=100` (default `6` for `anno_box`).
  - `lineStyle?: 'dashed' | 'solid'` — default `'dashed'` for `anno_box`.
  - `fontSize?: 'sm' | 'md' | 'lg'` — default `'md'` (`sm = 12px`, `md = 14px`, `lg = 18px`) for `anno_label`.
- **Rationale**: Keeps `schemaVersion: 1` backward-compatible with all saved circuits and `.json` bundles (`REQ-COMP-003`, `REQ-STOR-003`), while rejecting out-of-range dimensions (`< 2` or `> 100` or non-integer) and unknown enum values during import/load validation.

### 2.3 Compiler Exclusion & Zero Simulation Effect (`B3`, `ARCH-003`)
- **Ambiguity**: How should `compileSchematic` (`web/src/core/compiler.ts`) handle `anno_box` and `anno_label` at top level and inside Custom ICs?
- **Decision**: `compileSchematic` skips `isAnnotationTypeId(comp.typeId)` alongside `isPortMarkerTypeId(comp.typeId)` both at the top-level schematic and recursively inside flattened Custom ICs. Annotations never allocate `ComponentId`s in `FlattenedNetlist`, never allocate `NodeId`s, never trigger contention, and never reach `sim-core`, `sim-wasm`, or `MockSimEngine`.
- **Rationale**: Enforces `ORIGINAL_REQUEST.md` ("No effect in simulation") and `ARCH-003` cleanly in a single compiler filter.

### 2.4 Upright `0°` Invariant & Undo/Redo Commands (`B4`, `REQ-EDIT-003`, `REQ-EDIT-008`)
- **Ambiguity**: How do `Rotate (R)` and 4-corner box resizing interact with `CommandHistory` (`REQ-EDIT-008`)?
- **Decision**:
  1. **Upright `0°` Lock**: `RotateComponentsCommand` (`web/src/core/commands.ts`) skips `isAnnotationTypeId` components (even in mixed multi-selections), ensuring boxes and labels always stay upright at `0°` rotation so box headers and text remain readable.
  2. **Resize & Property Undo/Redo**: `UpdateComponentPropsCommand` (supporting optional `x`/`y` alongside `label` and `params`, or a dedicated `ResizeAnnotationCommand`) records both position `(x, y)` (when dragging `NW`/`NE`/`SW` corners shifts the top-left origin) and `(width, height)` in one atomic undoable/redoable command.
  3. **`mergeComponentParams`**: Copies `width`, `height`, `lineStyle`, and `fontSize` safely under `exactOptionalPropertyTypes: true`.
- **Rationale**: Guarantees dragging any of the 4 corners of an `anno_box` or editing label/box properties in the Inspector is cleanly undoable/redoable via `Ctrl/Cmd+Z` and `Ctrl/Cmd+Shift+Z` (`REQ-EDIT-008`).

### 2.5 PixiJS v8 Layer Stack, Dark-CAD Tokens & Hollow-Interior Hit-Testing (`B5`, `REQ-REND-001`, `ARCH-005`)
- **Ambiguity**:
  1. How do we ensure `anno_box` always draws behind wires, junctions, and components (`"It always draws in the back"`), while `anno_label` stays legible above boxes and wires?
  2. How should clicking or marquee-dragging inside an `anno_box` behave when gates and wires live inside the box?
- **Decision**:
  1. **6-Layer `worldContainer` Order (`web/src/renderer/SchematicScene.ts`)**:
     `[annotationBackLayer, wireLayer, junctionLayer, componentLayer, labelLayer, overlayLayer]`
     - `anno_box` renders strictly in `annotationBackLayer` (fill `0x161b22` at `alpha = 0.25`, `1.5px` stroke `0x6e7681` dashed `6/4` or solid, and top-left inside header `label` text).
     - `anno_label` renders in `labelLayer` (`#e6edf3` default, `#93c5fd` selected; `sm=12px`, `md=14px`, `lg=18px`), remaining visible across normal zoom levels above boxes and wires.
  2. **Dynamic World Bounds (`getComponentWorldBounds`)**:
     - `anno_box`: uses `comp.params.width ?? 8` × `comp.params.height ?? 6` grid units (`1u = 24px`).
     - `anno_label`: uses text-measured/estimated width (`>= 2u`) × `1u` height.
  3. **Hollow-Interior Hit-Test Priority (`web/src/renderer/hitTest.ts`)**:
     `0. resize-handle (when a single anno_box is selected)` -> `1. inner-actuator` -> `2. pin` -> `3. non-annotation components` -> `4. wire` -> `5. anno_label` -> `6. anno_box (border perimeter ±hitTol OR top-left header label rect — hollow interior!)`
  4. **Hollow-Interior `marqueeSelect` (`web/src/renderer/hitTest.ts`)**:
     - `anno_box` is selected by marquee **only** when the marquee rectangle intersects any of its 4 border edges (or top-left header label rect), **never** when the marquee lies strictly inside the empty interior of the box.
- **Rationale**: Prevents an enclosing `anno_box` from stealing clicks or marquee box-selections aimed at components/wires placed inside it, while still making borders, header labels, and 4-corner resize handles effortless to grab.

### 2.6 Palette, Contextual Inspector & Resize UI (`B6`, `REQ-UI-001`, `REQ-UI-003`)
- **Decision**:
  - **`PartsPalette.svelte`**: Renders `▾ ANNOTATIONS (2)` after `Subcircuit Ports` with SVG glyphs for `Box` (`anno_box`) and `Label` (`anno_label`) and zero grid-dimension clutter on palette rows (`designer` `SKILL.md §3`).
  - **`PropertyInspector.svelte`**:
    - When `anno_box` is selected: shows `Label`, `Grid Pos`, `Width (u)` (`2..100`), `Height (u)` (`2..100`), and `Line Style` (`Dashed | Solid`).
    - When `anno_label` is selected: shows `Text` (bound to `comp.label`), `Grid Pos`, and `Text Size` (`S | M | L` -> `'sm' | 'md' | 'lg'`).
    - Hides `Rotation (R)` and `LIVE PINS & NETS (1-BIT)` for both annotation types.
  - **`PixiCanvas.svelte` & `workspaceLogic.ts`**: Wire 4-corner canvas resize drag commits (`x`, `y`, `width`, `height`) and annotation Inspector edits through `UpdateComponentPropsCommand` (without requiring netlist re-upload unless part of a mixed edit).

---

## 3. Verification & Compatibility Notes

- **Spec & Status Parity**: `anno_box` and `anno_label` are documented in `COMPONENTS.md §6` under `REQ-NET-007` / `REQ-EDIT-009` with **no** `COMP-022+` IDs, keeping `COMP-*` at `21` (`COMP-001`–`COMP-021`). `STATUS.md` tracks `REQ-EDIT-009` as `[ ]` during M1 (`98` total tracked items: `96 [x]`, `0 [~]`, `2 [ ]`), verified by `bash .agents/skills/pm/scripts/audit-status.sh`.
- **Wireframe Coverage**: `docs/wireframes/08-visual-annotations.md` + `docs/wireframes/assets/08-visual-annotations.svg` (`1280 x 920`) cover `REQ-EDIT-009` and pass `python3 .agents/skills/designer/scripts/validate-wireframes.py` (`48/48` core UI/COMP IDs).
