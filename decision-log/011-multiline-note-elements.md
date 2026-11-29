# 011: Multiline Note Elements, Note Editor Modal & ALU Sample Inline Note

This decision log records the reconciled specification, architectural, UI/UX, PixiJS renderer, persistence, and curated-sample decisions for **Phase 11 — Multiline Note & Inline Note Annotations** (`ORIGINAL_REQUEST.md` `2026-11-29`): (1) introducing two non-simulation `AnnotationTypeId` elements—compact **`anno_note`** (`"Note"`, `2 × 2u` card) and resizable **`anno_inline_note`** (`"Inline Note"`, `10 × 6u` default, `2..100u`)—under `REQ-EDIT-010`, (2) separating optional single-line header/title (`comp.label`) from plain-text multiline body (`comp.params.text`), (3) rendering `anno_inline_note` wrapped/clipped text in `annotationBackLayer` and `anno_note` in `componentLayer`, (4) adding **Modal E (`NoteEditorModal.svelte`, `REQ-UI-007`)** accessible via canvas double-click (in both editable and Custom IC Peek read-only modes) or Property Inspector controls, and (5) consolidating the Opcode Reference in `SAMPLE-07` (`simple-8-bit-alu.json`) into a single `18 × 10` `anno_inline_note`.

- **Date**: `2026-11-29`
- **Phases Covered**: Phase 11 (`M1`–`M5`, `E2E`)
- **Extends / Reconciles**:
  - [006 §2](./006-clock-sync-and-visual-annotations.md#2-visual-organizational-components-b1b6-req-edit-009) (`anno_box` / `anno_label` non-simulation annotation baseline under `REQ-EDIT-009`)
  - [001 §1.7](./001-svelte-ui-shell.md#17-exact-3-wireframed-modals-only-no-standalone-settings-or-truth-table-modals) & [008 §3](./008-component-library-expansion-and-samples.md#3-memory-detail-view-modal-modal-d-memorydetailmodalsvelte-req-ui-006) (adds **Modal E** `NoteEditorModal.svelte` alongside Modals A, B, and D)
  - [010 §4](./010-pinned-hud-global-toggle-and-sample-layout.md#4-sample-07-simple-8-bit-alujson-non-overlapping-status-led-layout-009-51-superseded-req-stor-009) (consolidates `SAMPLE-07` Opcode Reference `anno_box id: 4` + `anno_label id: 15..22` into `anno_inline_note id: 4` while preserving the `4u`-pitched status LED layout)

---

## 1. Classification, Compiler Stripping & Data Model (`REQ-EDIT-010`, `ARCH-003`, `REQ-STOR-003`, `REQ-COMP-004`)

### 1.1 Non-Simulation `AnnotationTypeId` Classification & `ANNOTATION_CATALOG`
- **Ambiguity**: `ORIGINAL_REQUEST.md` asks for two new visual element types (`"note"` and `"inline note"`) similar to `"label"` and `"group"` (`anno_box`), without specifying whether they enter simulation netlists or occupy `COMP-NNN` IDs.
- **Decision**: Model both elements as non-simulation schematic annotations under **`REQ-EDIT-010`** (`web/src/core/schematic.ts`, `web/src/core/catalog.ts`):
  - Extend `AnnotationTypeId`:
    ```ts
    export type AnnotationTypeId = 'anno_box' | 'anno_label' | 'anno_note' | 'anno_inline_note';
    ```
  - Export `MAX_NOTE_TEXT_LENGTH = 16_384` and type-guard/normalization helpers from `web/src/core/schematic.ts` (re-exported via `web/src/core/index.ts`):
    - `isAnnotationTypeId(typeId)`: returns `true` for all four `AnnotationTypeId` literals.
    - `isNoteAnnotationTypeId(typeId)`: returns `typeId === 'anno_note' || typeId === 'anno_inline_note'`.
    - `isResizableAnnotationTypeId(typeId)`: returns `typeId === 'anno_box' || typeId === 'anno_inline_note'`.
    - `normalizeNoteText(raw)`: normalizes `\r\n?` line endings to `\n` and strips ASCII control characters except `\n` and `\t` (`raw.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')`).
  - Append two descriptors to `ANNOTATION_CATALOG` (`category: 'Annotations'`, `reqId: 'REQ-EDIT-010'`, expanding `'Annotations'` from `2 -> 4` entries and static catalog total from `40 -> 42`, while keeping `searchCatalog('REQ-EDIT-009')` strictly `['anno_box', 'anno_label']`):
    - `anno_note`: `name: 'Note'`, `gridWidth: 2`, `gridHeight: 2`, `inputs: []`, `outputs: []`, `isAnnotation: true`, `defaultLabel: 'Note'`, `defaultParams: { text: '' }`.
    - `anno_inline_note`: `name: 'Inline Note'`, `gridWidth: 10`, `gridHeight: 6`, `inputs: []`, `outputs: []`, `isAnnotation: true`, `defaultLabel: 'Inline Note'`, `defaultParams: { width: 10, height: 6, lineStyle: 'dashed', fontSize: 'sm', text: '' }`.
  - **Compiler & Rust/Worker Isolation (`ARCH-003`)**: `compileSchematic()` (`web/src/core/compiler.ts`) skips `isAnnotationTypeId(comp.typeId)` in both root schematics and nested Custom ICs (`0` `NodeId`s, `0` `FlattenedNetlist` entries). `crates/sim-core/`, `crates/sim-wasm/`, and `web/src/worker/` remain untouched.

### 1.2 Data Split (`comp.label` vs. `comp.params.text`) & Plain-Text Normalization
- **Ambiguity**: `PlacedComponent.label: string` (`REQ-COMP-004`) already exists on every component and renders as the header on `anno_box` or text on `anno_label`. Should multiline note text overload `comp.label` or use `comp.params.text`?
- **Decision**: Separate the **optional single-line header/title** (`comp.label: string`) from the **plain-text multiline body** (`ComponentParams.text?: string`):
  - **Rationale**:
    1. `PropertyInspector.svelte` binds `comp.label` to a single-line `<input type="text">`, which strips `\n` characters on edit.
    2. `anno_inline_note` must display **both** an optional region header (`comp.label`, e.g., `"Opcode Reference (op[2:0])"` in `11px` mono semi-bold) and the multiline plain-text body below it (`params.text`).
    3. `anno_note` can display an optional short canvas caption (`comp.label`) below its `2 × 2u` card and in the modal title while keeping the multiline note body in `params.text`.
  - **Plain-Text Only**: Zero rich text, Markdown parsing, inline formatting, or rich-text toolbars. Text is normalized via `normalizeNoteText()` and bounded to `<= 16_384` characters (`MAX_NOTE_TEXT_LENGTH`).

### 1.3 Commands, Undo/Redo & `schemaVersion: 1` Storage (`codec.ts`)
- **Decision**:
  - `RotateComponentsCommand` (`web/src/core/commands.ts`) skips all `isAnnotationTypeId` elements (`anno_note` and `anno_inline_note` remain locked upright at `0°` rotation; `UpdateComponentPropsCommand` also forces `0°`).
  - `mergeComponentParams` copies `normalizeNoteText(text)` whenever `text !== undefined` (preserving `''` when explicitly set and omitting the key when `undefined` under `exactOptionalPropertyTypes: true`), ensuring `DuplicateComponentsCommand` and `UpdateComponentPropsCommand` preserve note bodies and Undo/Redo atomically.
  - `web/src/storage/codec.ts` (`schemaVersion: 1` preserved with full backward compatibility):
    - `parseComponentParams` accepts optional `text?: string`: if present and not `undefined`, requires `typeof raw.text === 'string'` and `normalizeNoteText(raw.text).length <= MAX_NOTE_TEXT_LENGTH`, otherwise throws `StorageError('INVALID_PROJECT_DATA', ...)`. Existing saved projects lacking `params.text` load without migration.
    - `parsePlacedComponent` enforces `rotation === 0` for all `isAnnotationTypeId(typeId)`.
  - `workspaceLogic.ts:updateComponentProps` applies the same `typeof text === 'string'`, `normalizeNoteText`, and `<= MAX_NOTE_TEXT_LENGTH` validation, and compares `(existing.params.text ?? '') !== value` so saving an unchanged empty note on an older/imported component does not push a spurious Undo entry.

---

## 2. Compact Note (`anno_note`) Visual & Interaction Contract (`REQ-EDIT-010`, `REQ-REND-001`, `ARCH-005`)

- **Decision**:
  - **Geometry & Layers**: Fixed `2 × 2u` (`48 × 48px` at `1u = 24px`) footprint with `0` pins. Renders a `36 × 36px` folded-corner card inset `6px` from grid edges (`10 × 10px` top-right dog-ear flap + `7px` mono `"NOTE"` micro-badge) in **`componentLayer`** (`index 3`) using shared `GraphicsContext` assets registered in `RendererAssets` (`assets.ts`).
  - **Populated vs. Empty Indicator**: When `(comp.params.text ?? '').trim().length > 0`, renders `3` crisp `#e6edf3` horizontal bars; when empty, renders `2` dimmed dashed `#484f58` placeholder lines.
  - **Optional Caption**: Optional `comp.label` (default `'Note'`) renders upright `0°` centered below the card in **`labelLayer`** (`index 4`, hidden when empty, LOD-hidden at `zoom < 0.35` unless selected).
  - **Hit-Testing Priority Reconciliation** *(reconciling Designer `14-multiline-notes.md` draft)*: `hitTestCanvasPoint` evaluates `anno_note` at **Priority `3`** (`!isAnnotationTypeId(comp.typeId) || comp.typeId === 'anno_note'`), matching its `componentLayer` z-order above `wireLayer` (`4`), `anno_label` (`5`), and `anno_box`/`anno_inline_note` (`6`), and below pins (`2`) and inner-actuators (`1`). This guarantees wires passing behind a `2 × 2u` note card cannot steal clicks or double-clicks from the note.

---

## 3. Inline Note (`anno_inline_note`) Rendering, Resize & Hit-Testing (`REQ-EDIT-010`, `REQ-EDIT-003`, `ARCH-005`)

- **Decision**:
  - **Footprint & Defaults**: Default `10 × 6u` (`240 × 144px`), resizable `2..100u` (`width`, `height`), `lineStyle: 'dashed' | 'solid'` (default `'dashed'`), `fontSize: 'sm' | 'md' | 'lg'` (`12px` / `14px` / `18px`, default `'sm'`), `defaultLabel: 'Inline Note'`, `defaultParams.text: ''`.
  - **Layer Placement Reconciliation** *(reconciling Designer `14-multiline-notes.md` draft)*: Renders the frame, optional single-line header (`comp.label.trim()`, `11px` `600` mono at `(8, 6)` + `1px` `#30363d` hairline divider at `y = 24`, collapsing to `bodyTopY = 8` when `label.trim() === ''`), wrapped/clipped monospace body text, and cached `Graphics` clip mask inside `bodyContainer` in **`annotationBackLayer`** (`index 0`, matching `anno_box` header placement in `SchematicScene.ts`).
    - **Rationale**: Because an inline note region can frame wires and gates, placing its body text in `labelLayer` (`index 4`) would paint note prose *on top of* wires and logic components. Keeping frame, header, and body text in `annotationBackLayer` keeps circuits unobstructed in front while allowing `bodyContainer` drag-preview transforms to move the entire element cohesively.
  - **Text Wrapping, Clipping & GPU Cleanup (`ARCH-005`)**:
    - Uses a per-entry `ownedNoteTextStyle` (never mutating shared `assets.annoLabelStyles`) with `wordWrap: true`, `wordWrapWidth: innerW` (`Math.max(16, boxW - 16)`), `breakWords: true`, `lineHeight: Math.round(px * 1.4)`, preserving explicit `\n` newlines, and displaying `"[Double-click to edit note...]"` (`alpha: 0.65`) when empty and selected.
    - Clips body text via `ownedAnnoClipMaskGfx` rebuilt only when `sig` changes (`comp.label`, `params.text`, `width`, `height`, `lineStyle`, `fontSize`, `isSelected`, `hasError`), with **zero** per-frame allocations. `destroyComponentEntryResources()` clears `ownedNoteBodyText.mask = null` and destroys `ownedAnnoClipMaskGfx`, `ownedNoteTextStyle`, and `ownedAnnoBoxGfx` deterministically.
    - `applyLodVisibility()` keeps `primaryLabelText` and `ownedNoteBodyText` visible when `zoom >= 0.35 || isSelected`.
  - **Hollow-Interior Hit-Testing, Marquee & 4-Corner Resize (`bounds.ts`, `hitTest.ts`)**:
    - `getAnnotationResizeHandles` and Priority `0` (`resize-handle`) accept `isResizableAnnotationTypeId(comp.typeId)` (`anno_box` | `anno_inline_note`) when single-selected and `!readOnly`, resizing across `2..100u`.
    - `hitTestCanvasPoint` checks `anno_inline_note` at **Priority `6`** (after actuators, pins, parts/`anno_note`, wires, and `anno_label`): hits border perimeter `<= wireTol`, `getAnnotationBoxHeaderRect`, OR `getInlineNoteBodyHitRect(comp)` (rendered text block bounds, or compact top-interior prompt rect when empty), while leaving open unoccupied interior hollow so marquee drags inside a framing inline note still select enclosed gates.
    - `marqueeSelect` uses hollow-interior border + header intersection for `isResizableAnnotationTypeId(comp.typeId)`.

---

## 4. Double-Click Trigger, Inspector Controls & Modal E (`NoteEditorModal.svelte`, `REQ-UI-007`, `REQ-UI-003`)

### 4.1 Double-Click Canvas Pipeline & Custom IC Peek (`interaction.ts`, `PixiSchematicRenderer.ts`)
- **Decision**:
  - Add `InteractionEffect` variant `{ readonly type: 'open-note-editor'; readonly componentId: ComponentId }` and callback `SchematicRendererCallbacks.onOpenNoteEditor?: (componentId: ComponentId) => void`.
  - Double-clicking an `anno_note` or `anno_inline_note` in Select mode (`V`, left button, no modifier keys, `<= DRAG_THRESHOLD_SCREEN_PX` pointer drift) emits `open-note-editor`, deduplicated across `pointerup(detail >= 2)` and `dblclick` via `handledDoubleClickInPointerUp` and `suppressNextDoubleClick`.
  - **Editable & Read-Only Peek Support**: Unlike `open-memory-detail` (`mem_rw_64k`, which remains strictly blocked when `readOnly: true`), `hitNoteBodyForOpen` executes in **both** editable mode (`readOnly: false`) and Custom IC Peek mode (`readOnly: true`, tracking `startScreenX`/`startScreenY`/`movedBeyondThreshold` on `InternalPanState`) so users inspecting a Custom IC can double-click notes inside it to read their full multiline text in read-only Modal E.

### 4.2 Property Inspector Integration (`PropertyInspector.svelte`)
- **Decision**:
  - Both `anno_note` and `anno_inline_note` omit `Rotation (R)` and `LIVE PINS & NETS (1-BIT)` (`isAnnotationTypeId`), while retaining `Duplicate (⌘D)` and `Delete (⌫)`.
  - Both show single-line `Label` / `Header Label` `<input>`, a read-only plain-text preview snippet (`<pre>` with `white-space: pre-wrap`) + line/char count, and an **`Edit Note Text...`** button (labeled **`View Note Text...`** when `activePeekIc !== null`) wired to `workspace.openNoteEditor(selectedComp.id)`.
  - `anno_inline_note` additionally exposes `Width (u)` (`2..100`), `Height (u)` (`2..100`), `Line Style` (`Dashed | Solid`), and `Text Size` (`S (12px) | M (14px) | L (18px)`), preserving existing `selectedComp.typeId === 'anno_box'` literal checks alongside `'anno_inline_note'`.

### 4.3 Modal E (`NoteEditorModal.svelte`, `workspaceLogic.ts`, `REQ-UI-007`)
- **Decision**:
  - Extend `ModalKind` in `web/src/ui/state/workspaceLogic.ts`:
    ```ts
    export type ModalKind = 'none' | 'project-manager' | 'package-ic' | 'memory-detail' | 'note-editor';
    ```
  - Track `activeNoteComponentId: ComponentId | null` on `WorkspaceLogic` / `WorkspaceStore`, cleared on `closeModal()`, modal switches, `resetSessionForLoadedProject`, `enterIcPeek`/`exitIcPeek`/`exitAllIcPeek`, and `clearNoteEditorIfTargetMissing()` after `executeCommand`/`undo`/`redo`.
  - `NoteEditorModal.svelte` (`width: min(640px, calc(100vw - 32px))`, `role="dialog"`, `aria-modal="true"`):
    - Uses `setupModalFocus(() => dialogEl, () => textareaEl)` to focus `<textarea>` on open and restore opener focus on close, plus `trapModalTabKey(dialogEl, e)` for `Tab`/`Shift+Tab`.
    - Contains an optional single-line `Header Title` `<input type="text">` (`draftLabel`) and a monospace plain-text `<textarea>` (`draftText`, `maxlength={MAX_NOTE_TEXT_LENGTH}`, zero rich-text controls).
    - **Keyboard Rules**: `Enter` inside `<textarea>` inserts `\n`; `Ctrl+Enter` / `Cmd+Enter` (when `!isReadOnly`) saves `{ label: draftLabel, params: { text: normalizeNoteText(draftText) } }` via `workspace.updateComponentProps` (pushing one undoable `UpdateComponentPropsCommand` only when changed) and closes; `Escape`, `Cancel`, or backdrop click closes without mutating `CommandHistory`.
    - **Custom IC Peek Read-Only Mode (`activePeekIc !== null`)**: Displays an amber `Custom IC Peek Mode (Read-Only)` banner, disables the Title `<input>` and `Save Note` button, and sets `<textarea readonly>` so text can still be scrolled, selected, and copied.

---

## 5. `SAMPLE-07` ALU Sample Consolidation (`web/public/samples/simple-8-bit-alu.json`, `REQ-STOR-009`)

- **Decision**:
  - Replace `anno_box` `id: 4` (`(42, 5)`, `width: 18`, `height: 19`, `lineStyle: "solid"`, `label: "Opcode Reference (op[2:0])"`) and the `8` separate `anno_label`s (`id: 15..22` at `(43, 7..21)`) in `web/public/samples/simple-8-bit-alu.json` with a single **`anno_inline_note`** (`id: 4`, `x: 42`, `y: 5`, `rotation: 0`, `label: "Opcode Reference (op[2:0])"`, `params: { width: 18, height: 10, lineStyle: "solid", fontSize: "sm", text: "000 ADD : A + B\n001 SUB : A - B\n010 ROL : Rotate A Left\n011 ROR : Rotate A Right\n100 AND : A & B\n101 OR  : A | B\n110 XOR : A ^ B\n111 NEG : -A (2's comp)" }`).
  - Keep `anno_label` `id: 14` (`"op[2:0] only; bits [7:3] unused"` at `(2, 34)` inside `Inputs` `id: 1`) as an `anno_label`.
  - Zero electrical components or wires are modified; `compileSchematic()` output remains bit-for-bit identical.

---

## 6. Traceability, Test Impact & Verification Gates

- **Normative IDs (`audit-status.sh`)**: Adds **`REQ-EDIT-010`** (Multiline Note & Inline Note Annotations) and **`REQ-UI-007`** (Multiline Note Editor Modal) to [REQUIREMENTS.md](../REQUIREMENTS.md) and [STATUS.md](../STATUS.md) (`120 -> 122` tracked items), updates **`REQ-STOR-009`** in [REQUIREMENTS.md](../REQUIREMENTS.md) (`STATUS.md` marked `[~]` pending M2 `simple-8-bit-alu.json` migration and M5 E2E verification), and documents `anno_note` and `anno_inline_note` in [COMPONENTS.md](../COMPONENTS.md) §8.
- **Wireframes (`validate-wireframes.py`)**: Reconciles [14-multiline-notes.md](../docs/wireframes/14-multiline-notes.md) and [docs/wireframes/README.md](../docs/wireframes/README.md) (`annotationBackLayer` for `anno_inline_note` body text; Priority `3` for `anno_note`; removes `(provisional)` tags).
- **Existing Tests Requiring Expected-Value Updates in M2–M5**:
  - `web/src/core/catalog.test.ts` (`ANNOTATION_CATALOG` `2 -> 4`, `getAllCatalogDescriptors()` `40 -> 42`, `searchCatalog('Annotations')` `2 -> 4`, `REQ-EDIT-010` coverage while keeping `REQ-EDIT-009` = `['anno_box', 'anno_label']`).
  - `web/src/ui/state/workspaceLogic.test.ts` (`setPaletteSearchQuery('anno')` `['anno_box', 'anno_label', 'anno_note', 'anno_inline_note']`).
  - `web/src/e2e/tier1_features.test.ts` & `web/src/e2e/tier2_boundaries.test.ts` (`filteredCatalog` `40 -> 42`).
  - `web/src/e2e/phase9_samples.test.ts` (`simple-8-bit-alu.json` annotation counts from `boxes: 4, labels: 9` to `boxes: 3, labels: 1, inlineNotes: 1`).
  - **E2E File Cap (`<= 41`)**: Prior to Phase 11, `web/src/e2e/` held `40` files (`36` `.test.ts` + `4` helper modules: `circuits.ts`, `harness.ts`, `mocks.ts`, `sampleFixtures.ts`). Adding `web/src/e2e/phase11_multiline_notes.test.ts` brings the directory to `41` files (`37` `.test.ts` + `4` helpers), registered in `allowedE2eSources` (`tier1_features.test.ts`) and `allowedE2eTestFiles` (`tier4_scenarios.test.ts`) with the total E2E file cap updated to `<= 41` (`tier1_features.test.ts:1852`).
