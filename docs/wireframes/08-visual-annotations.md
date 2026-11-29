# 08 — Visual Organizational Annotations (`anno_box` & `anno_label`)

**Covered Requirements**: `REQ-EDIT-009`, `REQ-EDIT-002`, `REQ-EDIT-003`, `REQ-EDIT-008`, `REQ-UI-001`, `REQ-UI-003`, `REQ-COMP-004`, `REQ-REND-001`, `REQ-STOR-003`, `ARCH-003`, `ARCH-005`

> **Extension Note**: Multiline plain-text annotations (`anno_note` and `anno_inline_note`) and Modal E (`NoteEditorModal.svelte`) extend this **`Annotations`** category and layer stack in [14-multiline-notes.md](./14-multiline-notes.md).

## 1. Wireframe Artboard (`1280 x 920`)

![08 — Visual Organizational Annotations Low-Fi Wireframe](./assets/08-visual-annotations.svg)

---

## 2. Category, Layer Stack & Property Budget

| Region / Layer | Scope (`typeId`) | Layout & Behavior Rules |
| :--- | :--- | :--- |
| **Left Parts Palette (`248px` world / `268px` sheet)** | **7. `Annotations`**: `anno_box` (`Box`), `anno_label` (`Label`) | Positioned directly after **`Subcircuit Ports`** and before **`Custom ICs`**. Full-width rows render leading glyphs and display names only (no grid-dimension badges on palette rows per `designer` `SKILL.md §3`). |
| **Canvas `worldContainer` (6-Layer Stack)** | `annotationBackLayer` (`anno_box`), `wireLayer`, `junctionLayer`, `componentLayer`, `labelLayer` (`anno_label`), `overlayLayer` | `anno_box` always renders in `annotationBackLayer` strictly behind wires, junctions, and components. `anno_label` always renders in `labelLayer` above boxes and wires. |
| **Right Property Inspector (`288px` world)** | Contextual `anno_box` & `anno_label` panels | Hides `Rotation (R)` and `LIVE PINS & NETS (1-BIT)`. `anno_box` exposes `Label`, `Grid Pos`, `Width (u)` (`2..100`), `Height (u)` (`2..100`), and `Line Style` (`Dashed \| Solid`); `anno_label` exposes `Text`, `Grid Pos`, and `Text Size` (`S \| M \| L`). |

---

## 3. Numbered Callout Specification

| Callout | UI Element / State | Behavior & Data Contract | Requirement IDs |
| :---: | :--- | :--- | :--- |
| **1** | **`Annotations` Palette Category** | Adds `Annotations (2)` after `Subcircuit Ports` (`Box` = `anno_box`, `Label` = `anno_label`). Clicking highlights the active placing state (`Ctrl/Cmd+Click` or `Esc` to cancel). Stripped prior to `FlattenedNetlist` compilation (`isAnnotationTypeId`). | `REQ-UI-001`, `REQ-EDIT-009`, `ARCH-003` |
| **2** | **`anno_box` Back-Layer Rendering (`annotationBackLayer`)** | Renders `anno_box` (`fill: #161b22` at `alpha = 0.25`, `1.5px` `#6e7681` stroke, top-left inside header `label`) inside `annotationBackLayer`, strictly behind `wireLayer`, `junctionLayer`, `componentLayer`, and `labelLayer`. | `REQ-EDIT-009`, `REQ-REND-001`, `ARCH-005` |
| **3** | **Border Styles & `anno_label` Typography** | `anno_box` supports `lineStyle: 'dashed' \| 'solid'` (default `'dashed'`, default `8×6u`, `label: 'Group'`). `anno_label` renders upright `0°` borderless text in `labelLayer` (`#e6edf3` default, `#93c5fd` selected) with `fontSize: 'sm' \| 'md' \| 'lg'` (`12px` / `14px` / `18px`, default `'md'`, default `label: 'Label'`). | `REQ-EDIT-009`, `REQ-COMP-004`, `ARCH-005` |
| **4** | **Hollow-Interior Hit-Testing & Marquee** | `anno_box` has a hollow interior so clicks and marquee drags strictly inside select enclosed gates/wires without selecting the box. `hitTestCanvasPoint` checks `0. resize-handle > 1. inner-actuator > 2. pin > 3. non-annotation components > 4. wire > 5. anno_label > 6. anno_box (border ±hitTol OR top-left header rect)`. Marquee selects `anno_box` only when intersecting any of its 4 border edges or header label rect. | `REQ-EDIT-003`, `REQ-EDIT-009` |
| **5** | **4-Corner Resize Handles & Upright `0°` Lock** | Selecting a single `anno_box` reveals `6×6` corner resize handles (`NW`, `NE`, `SW`, `SE`). Dragging any corner snaps to `1u` grid, clamps `width`/`height` to `2..100`, and commits an undoable `UpdateComponentPropsCommand` (`x`, `y`, `width`, `height`). `RotateComponentsCommand` (`R`) skips `isAnnotationTypeId` so boxes and labels stay upright `0°`. | `REQ-EDIT-003`, `REQ-EDIT-008`, `REQ-EDIT-009` |
| **6** | **Inspector — `anno_box` Selected** | Displays `anno_box` badge, `Component ID`, `Label`, `Grid Pos` (`(x, y) • Footprint: W × Hu`), `Width (u)` stepper (`2..100`), `Height (u)` stepper (`2..100`), `Line Style` (`Dashed \| Solid`), `Duplicate (⌘D)`, and `Delete (⌫)`. Omits `Rotation (R)` and `LIVE PINS & NETS`. | `REQ-UI-003`, `REQ-EDIT-009`, `REQ-COMP-004` |
| **7** | **Inspector — `anno_label` Selected** | Displays `anno_label` badge, `Component ID`, `Text` (bound to `comp.label`), `Grid Pos`, `Text Size` (`S (12px) \| M (14px) \| L (18px)`), `Duplicate (⌘D)`, and `Delete (⌫)`. Persists under `schemaVersion: 1` JSON validation (`codec.ts`) and `.json` bundle export/import (`REQ-STOR-003`). Omits `Rotation (R)` and `LIVE PINS & NETS`. | `REQ-UI-003`, `REQ-EDIT-009`, `REQ-COMP-004`, `REQ-STOR-003` |

---

## 4. Hit-Test Priority, Hollow Marquee & Resize Flow

```mermaid
flowchart TD
    Down["Pointer Down on Canvas (Select Tool V)"] --> H0{"Single anno_box selected<br/>&amp; hit 4-corner handle?"}
    H0 -- Yes --> Resize["Start 4-Corner Resize Drag<br/>(clamp 2..100u; NW/NE/SW shifts x,y)"]
    Resize --> CommitResize["Pointer Up: Commit Undoable<br/>UpdateComponentPropsCommand"]

    H0 -- No --> H14["Check Priority 1..4:<br/>Actuator -> Pin -> Non-Annotation -> Wire"]
    H14 -- Hit --> HandleNorm["Actuate / Wire / Select Normal Target"]
    H14 -- Miss --> H5{"Hit anno_label bounds<br/>(max(2u, textW) x 1u)?"}
    H5 -- Yes --> DragLabel["Select / Drag anno_label"]
    H5 -- No --> H6{"Hit anno_box border ±hitTol<br/>OR top-left header label rect?"}
    H6 -- Yes --> DragBox["Select / Drag anno_box"]
    H6 -- "No (Inside Hollow Interior or Empty)" --> Marquee["Start Marquee Drag:<br/>Selects parts/wires/anno_label;<br/>anno_box only if border/header intersects"]
```
