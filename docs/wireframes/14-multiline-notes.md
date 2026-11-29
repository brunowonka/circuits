# 14 — Multiline Note Elements (`anno_note`, `anno_inline_note`) & Note Editor Modal

**Covered Requirements**: `REQ-EDIT-009`, `REQ-EDIT-010`, `REQ-UI-007`, `REQ-STOR-009`, `REQ-EDIT-003`, `REQ-EDIT-008`, `REQ-UI-001`, `REQ-UI-003`, `REQ-COMP-004`, `REQ-REND-001`, `REQ-STOR-003`, `ARCH-003`, `ARCH-005`

## 1. Wireframe Artboard (`1280 x 1020`)

![14 — Multiline Note Elements & Note Editor Modal Low-Fi Wireframe](./assets/14-multiline-notes.svg)

---

## 2. Category, Layering & Modal E Sizing Budget

Extends [08-visual-annotations.md](./08-visual-annotations.md) with two plain-text multiline annotation elements under the **`Annotations`** category (`ANNOTATION_CATALOG`: `anno_box`, `anno_label`, `anno_note`, `anno_inline_note`) and reconciles the modal inventory ([11-memory-detail-modal.md](./11-memory-detail-modal.md)) by adding **Modal E (`NoteEditorModal.svelte`, `activeModal = 'note-editor'`)**.

| Region / Element | Scope / Selector | Dimensions & Layout | Layering, Overflow & Isolation Rules |
| :--- | :--- | :--- | :--- |
| **Parts Palette (`Annotations`)** | `anno_note` (`Note`), `anno_inline_note` (`Inline Note`) | `248px` sidebar (`14 × 14` SVG glyph + label) | Placed in **`Annotations (4)`** after `Subcircuit Ports` and before `Custom ICs`; no grid-dimension clutter on palette rows (`designer` `SKILL.md §3`). |
| **Compact Note (`anno_note`)** | `componentLayer` (`card`) + `labelLayer` (`label`) | Fixed `2 × 2u` (`48 × 48px` at `1u = 24px`); `36 × 36px` folded-corner card inset `6px` | Locked upright `0°`; `0` pins; empty vs populated line indicator inside card; optional upright `comp.label` centered below (`y + 58px`); solid `2 × 2u` hit-test at Priority `3` (above wires, below pins/actuators). |
| **Inline Note (`anno_inline_note`)** | `annotationBackLayer` (frame, header, masked body text) | Default `10 × 6u` (`240 × 144px`), resizable `2..100u` (`width`/`height`) | Dashed or solid frame behind wires/parts; optional single-line header (`comp.label`) + `1px` hairline (`y + 24px`) + plain monospace body (`8px` pad, `wordWrapWidth = boxW - 16px`, cached `Graphics` mask clip) all in `annotationBackLayer` so wires and gates draw unobstructed in front. |
| **Property Inspector** | `PropertyInspector.svelte` (`288px` sidebar) | Contextual `anno_note` & `anno_inline_note` panels | Hides `Rotation (R)` and `LIVE PINS & NETS (1-BIT)`. Shows plain-text preview + **`Edit Note Text...`** button; `anno_inline_note` adds `Width (u)`, `Height (u)`, `Line Style`, and `Text Size`. |
| **Modal E (`NoteEditorModal`)** | `.modal-dialog` (`role="dialog"`, `aria-modal="true"`) | `width: min(640px, calc(100vw - 32px))`, `max-height: calc(100vh - 48px)` | Centered backdrop; optional single-line Title `<input>` + monospace plain-text `<textarea>` (`min-height: 240px`, `resize: vertical`, no rich text); read-only when `activePeekIc !== null`. |

---

## 3. Numbered Callout Specification

| Callout | UI Element / State | Visual, Interaction & Data Contract | Requirement IDs |
| :---: | :--- | :--- | :--- |
| **1** | **`Annotations (4)` Palette Category & Glyphs** | Expands `ANNOTATION_CATALOG` from `2` to `4` items (`40 → 42` static catalog entries): `Box` (`anno_box`), `Label` (`anno_label`), **`Note`** (`anno_note`, folded-corner document icon with lines), and **`Inline Note`** (`anno_inline_note`, dashed region frame with left-aligned lines). Clicking arms placement (`0°` ghost preview); double-clicking or drag-dropping places immediately; `Esc` cancels. | `REQ-UI-001`, `REQ-EDIT-009`, `REQ-EDIT-010` |
| **2** | **`anno_note` Canvas Element (`2 × 2u`, Empty vs. Populated)** | Renders a `36 × 36px` folded-corner sticky/note card (`M6,6 L32,6 L42,16 L42,42 L6,42 Z`, `10 × 10px` dog-ear flap) centered inside a `2 × 2u` (`48 × 48px`) upright `0°` footprint with `"NOTE"` micro-badge (`7px` mono). **Populated** (`params.text.trim().length > 0`): renders `3` crisp `#e6edf3` text-line bars (`y = 22, 28, 34`); **Empty** (`params.text.trim() === ""`): renders `2` dimmed dashed `#484f58` placeholder lines. Optional `comp.label` (default `"Note"`) renders upright `0°` below the card (`labelLayer`, hidden when empty, LOD-gated at `zoom < 0.35` unless selected). Hovering shows `3px` blue hover frame + `cursor: pointer`; double-clicking opens Modal E. `hitTestCanvasPoint` checks `anno_note` at **Priority `3`** (above wires, `anno_label`, `anno_box`, and `anno_inline_note`, below pins and inner-actuators, matching `componentLayer` z-order). | `REQ-EDIT-010`, `REQ-COMP-004`, `REQ-REND-001`, `ARCH-005` |
| **3** | **`anno_inline_note` Resizable Region, Wrapping & Clipping** | Default `10 × 6u` (`240 × 144px`), `lineStyle: 'dashed' \| 'solid'` (default `'dashed'`), `fontSize: 'sm' \| 'md' \| 'lg'` (`12px` / `14px` / `18px`, default `'sm'`), default `label: 'Inline Note'`. Frame renders in `annotationBackLayer` (`#161b22` `alpha 0.25`, `1.5px` `#6e7681` stroke). When `comp.label.trim()` is non-empty, renders top-left header (`11px` `600` mono) at `(x + 8, y + 6)` + `1px` `#30363d` hairline at `y + 24px` (header collapses when `label === ""`). Multiline plain text (`params.text`) renders together with the frame and header inside **`annotationBackLayer`** (`fontMono`, top-left aligned, `8px` horizontal padding, `wordWrap: true`, `wordWrapWidth = max(16, boxW - 16)`, `breakWords: true`, explicit `\n` preserved) clipped by a cached `Graphics` inner-rect mask (`ARCH-005`: rebuilt only on `sig` change, destroyed on cleanup) so wires and gates remain unobstructed in front. When empty & selected, shows muted `"[Double-click to edit note...]"`. `hitTestCanvasPoint` (**Priority `6`**) hits border perimeter `±hitTol`, header rect, or rendered text/empty-prompt rect while keeping remaining open interior hollow for marquee; `marqueeSelect` uses hollow-interior border/header intersection; 4-corner handles (`NW`/`NE`/`SW`/`SE`) resize across `2..100u`. | `REQ-EDIT-003`, `REQ-EDIT-009`, `REQ-EDIT-010`, `ARCH-005` |
| **4** | **ALU Sample Consolidation (`simple-8-bit-alu.json`)** | Replaces `anno_box` `id: 4` (`(42, 5)`, `18 × 19u`, `"Opcode Reference (op[2:0])"`) and the `8` separate floating `anno_label`s (`id: 15..22` at `x: 43, y: 7..21`) with a single **`anno_inline_note`** at `(42, 5)` (`id: 4`, `width: 18`, `height: 10`, `lineStyle: "solid"`, `fontSize: "sm"`, `label: "Opcode Reference (op[2:0])"`, `params.text` holding all `8` opcode lines `000 ADD : A + B` through `111 NEG : -A (2's comp)`). `anno_label` `id: 14` (`"op[2:0] only; bits [7:3] unused"`) inside `Inputs` remains an `anno_label`. Schematic annotation counts update from `4` boxes / `9` labels to `3` boxes / `1` label / `1` inline note with zero netlist or wire changes. | `REQ-STOR-009`, `REQ-EDIT-010` |
| **5** | **Property Inspector — `anno_note` Selected** | Displays `anno_note` pill, `Component ID` + `Grid Pos` (`(x, y) • Footprint: 2 × 2u`), single-line `Label` `<input>` (`REQ-COMP-004`), read-only 2–3 line plain-text preview snippet + line/char count, primary **`Edit Note Text...`** button (opens Modal E; **`View Note Text...`** in Peek mode), and `Duplicate (⌘D)` / `Delete (⌫)` footer actions. Omits `Rotation (R)` and `LIVE PINS & NETS (1-BIT)`. | `REQ-UI-003`, `REQ-UI-007`, `REQ-EDIT-010`, `REQ-COMP-004` |
| **6** | **Property Inspector — `anno_inline_note` Selected** | Displays `anno_inline_note` pill, `Component ID`, `Header Label` `<input>`, `Grid Pos` (`(x, y) • Footprint: W × Hu`), plain-text preview + **`Edit Note...`** button (clicking either opens Modal E), `Width (u)` & `Height (u)` steppers (`2..100`), `Line Style` (`Dashed \| Solid`), `Text Size` (`S (12px) \| M (14px) \| L (18px)`), and `Duplicate (⌘D)` / `Delete (⌫)`. Omits `Rotation (R)` and `LIVE PINS & NETS`. | `REQ-UI-003`, `REQ-UI-007`, `REQ-EDIT-010`, `REQ-COMP-004` |
| **7** | **Modal E Header & Dual Trigger Parity** | Opens `NoteEditorModal.svelte` (`activeModal = 'note-editor'`) either via **canvas double-click** (Select tool `V`, no modifiers, `<= 4px` drift, deduplicated via `handledDoubleClickInPointerUp` so `pointerup(detail >= 2)` + `dblclick` never double-fires) or via **`Edit Note Text...`** in the Property Inspector. Header shows element type (`Edit Note` vs `Edit Inline Note`), `#ID`, footprint pill (`2×2u` or `W×Hu`), and `✕` close button. | `REQ-UI-007`, `REQ-EDIT-010` |
| **8** | **Custom IC Peek Read-Only Mode (`activePeekIc !== null`)** | Double-clicking a note or clicking `View Note Text...` inside a Custom IC Peek view opens Modal E in **Read-Only** mode: displays an amber info banner (`Custom IC Peek Mode (Read-Only) — Exit IC Peek to edit`), marks `<textarea>` `readonly` (allowing text selection/copying), disables the Title `<input>`, and disables **`Save Note`** so internal IC schematics remain immutable. | `REQ-UI-007`, `REQ-NET-004` |
| **9** | **Plain-Text `<textarea>` & Keyboard Contract** | Strictly plain-text `<textarea>` (monospace `13px`, `line-height: 1.5`, zero rich-text/Markdown rendering/toolbars) paired with an optional single-line `Header Title` `<input>` above it. `setupModalFocus()` sets initial focus directly into `<textarea>` and restores opener focus on close; `trapModalTabKey()` wraps `Tab`/`Shift+Tab` inside the dialog. Inside `<textarea>`, **`Enter`** inserts a newline (`\n`), **`Ctrl/Cmd + Enter`** saves and closes, and **`Escape`** cancels without saving. | `REQ-UI-007`, `REQ-EDIT-010` |
| **10** | **Save / Cancel Actions & Undoable Commit** | Tracks `hasUnsavedChanges` against initial `(label, text)`. **`Save Note`** normalizes `\r\n → \n` (clamped to `<= 16,384` chars), commits a single undoable `UpdateComponentPropsCommand` (`{ label, params: { text } }`) only if changed, and closes Modal E. **`Cancel`** / `Esc` / backdrop click discards draft changes and closes Modal E without pushing to `CommandHistory`. | `REQ-UI-007`, `REQ-EDIT-008`, `REQ-EDIT-010` |
| **11** | **Schema Persistence (`schemaVersion: 1`) & `ARCH-003` / `ARCH-005`** | `AnnotationTypeId` unions `'anno_box' \| 'anno_label' \| 'anno_note' \| 'anno_inline_note'`. `ComponentParams.text?: string` (default `""`, omitted or persisted cleanly) is validated in `codec.ts` `parseComponentParams` and `workspaceLogic.ts` `updateComponentProps`, and cloned in `mergeComponentParams` / `DuplicateComponentsCommand`. `compileSchematic()` skips `isAnnotationTypeId` (`0` simulation nodes, zero Rust/Wasm/Worker changes). `SchematicScene` `sig` tracks `comp.label` and `params.text` with zero per-frame allocations. | `REQ-EDIT-010`, `REQ-STOR-003`, `ARCH-003`, `ARCH-005` |

---

## 4. Interactive Trigger, Modal E & Keyboard State Flow

```mermaid
flowchart TD
    Trigger["Canvas Double-Click on anno_note / anno_inline_note<br/>(Select Tool V, <=4px drift, deduplicated)<br/>OR Inspector 'Edit Note Text...' / Preview Click"] --> OpenModal["Open Modal E (NoteEditorModal)<br/>Snapshot (label, params.text) &amp; Focus &lt;textarea&gt;"]

    OpenModal --> PeekCheck{"activePeekIc !== null?"}
    PeekCheck -- "Yes (Custom IC Peek)" --> ReadOnly["Read-Only View: Banner Shown,<br/>&lt;textarea&gt; readonly, Save Disabled"]
    PeekCheck -- "No (Editable Canvas)" --> Editing["Plain-Text Editing:<br/>Enter = newline | Tab = focus trap"]

    ReadOnly -- "Escape / Close / Backdrop" --> CloseDiscard["Close Modal E &amp; Restore Opener Focus<br/>(No CommandHistory entry)"]
    Editing -- "Escape / Cancel / Backdrop" --> CloseDiscard
    Editing -- "Click 'Save Note' OR Ctrl/Cmd+Enter" --> ChangedCheck{"label or normalized text<br/>changed?"}

    ChangedCheck -- "No" --> CloseDiscard
    ChangedCheck -- "Yes" --> CommitCmd["Normalize \\r\\n -&gt; \\n, Push Undoable<br/>UpdateComponentPropsCommand({ label, params: { text } })<br/>&amp; Rebuild Scene sig / Mask"]
    CommitCmd --> CloseSaved["Close Modal E &amp; Restore Opener Focus"]
```

---

## 5. Hit-Test Priority, Manipulation & Defaults Matrix

| Attribute / Behavior | `anno_note` (`"Note"`) | `anno_inline_note` (`"Inline Note"`) |
| :--- | :--- | :--- |
| **Default Footprint (`1u = 24px`)** | `2 × 2u` (`48 × 48px`, fixed) | `10 × 6u` (`240 × 144px`, resizable `2..100u`) |
| **Default `label` / `params`** | `label: "Note"`, `params: { text: "" }` | `label: "Inline Note"`, `params: { width: 10, height: 6, lineStyle: "dashed", fontSize: "sm", text: "" }` |
| **Scene Layering (`worldContainer`)** | Card in `componentLayer` (`3`); label in `labelLayer` (`4`) | Frame, optional header &amp; masked body text in `annotationBackLayer` (`0`) (behind wires/parts) |
| **`hitTestCanvasPoint` Priority** | **Priority `3`** (solid `2 × 2u` bounds; above wires / `anno_label` / `anno_box` / `anno_inline_note`, below pins/actuators) | **Priority `6`** (hits border `±hitTol`, header rect, or rendered text/empty-prompt rect) |
| **Marquee Selection Rule** | Intersects `2 × 2u` bounding box | Hollow interior: intersects `4` border edges or header rect only |
| **Rotation (`R` / `Shift+R`)** | Locked `0°` (`RotateComponentsCommand` skips) | Locked `0°` (`RotateComponentsCommand` skips) |
| **Resize Handles** | None (`2 × 2u` fixed) | `4`-corner `6 × 6` handles (`NW`/`NE`/`SW`/`SE`, clamped `2..100u`) |
| **Double-Click Action** | Opens Modal E (`open-note-editor`) | Opens Modal E (`open-note-editor`) |
