# 03 — Project Manager & Custom IC Packaging Modals

**Covered Requirements**: `REQ-UI-004`, `REQ-STOR-001`, `REQ-STOR-002`, `REQ-STOR-003`, `REQ-NET-004`, `REQ-NET-005`, `REQ-NET-006`, `REQ-NET-007`, `REQ-COMP-002`, `REQ-COMP-004`

## 1. Wireframe Artboard (`1280 x 900`)

![03 — Modals and IndexedDB Persistence Low-Fi Wireframe](./assets/03-modals-and-persistence.svg)

> **Note (Modal A Tabs & Sample Picker)**: Modal A (`ProjectManagerModal.svelte`) also hosts a WAI-ARIA `role="tablist"` switching between **Saved Projects** (shown above) and **Sample Projects** (`REQ-UI-005`, `REQ-STOR-005`, `REQ-STOR-006`). See [09-sample-project-picker.md](./09-sample-project-picker.md) for the Sample Projects tab layout, hidden-sidebar full-width mode, dirty confirmation, and manifest/bundle error-retry states.

---

## 2. Numbered Callout Specification

| Callout | Modal & Element | Interaction & Persistence Contract | Requirement IDs |
| :---: | :--- | :--- | :--- |
| **1** | **Modal A — Create & `.json` Bundle Import** | `+ Create New Blank Project` initializes an empty schematic (prompting to save if current work has unsaved edits). `Import .json Project Bundle...` parses and validates a standalone `.json` file, restoring both the root schematic and all bundled transitive Custom IC definitions directly into Browser `IndexedDB`. | `REQ-UI-004`, `REQ-STOR-001`, `REQ-STOR-003` |
| **2** | **Modal A — IndexedDB-Only Storage Note & Portability** | Displays a non-interactive informational note confirming that all projects and Custom IC libraries persist locally in Browser `IndexedDB` (`REQ-STOR-001`, with no backend switcher or `localStorage` project-save quota meter; `localStorage` is used solely for lightweight UI preferences per `REQ-STOR-002`). | `REQ-STOR-001`, `REQ-STOR-002`, `REQ-STOR-003` |
| **3** | **Modal A — Saved Projects Table & Row Actions** | Lists projects persisted in `IndexedDB` across four columns (**`PROJECT NAME`**, **`CUSTOM ICs`**, **`MODIFIED`**, **`ACTIONS`**) with primitive/net counts, transitive Custom IC count, and relative timestamp. Per-row actions cover every `REQ-UI-004` operation: **Open**, **Rename**, **Duplicate**, **Export `.json`** (bundling transitive Custom ICs per `REQ-STOR-003`), and **Delete** (with confirmation). | `REQ-UI-004`, `REQ-STOR-001`, `REQ-STOR-003` |
| **4** | **Modal B — Package Circuit as Custom IC** | Triggered from the Parts Palette (`+ Package Current as IC...`). Auto-generates a `snake_case` `typeId` from the display name (`REQ-COMP-002`), extracts external pins from schematic `Input` and `Output` port markers (`REQ-NET-007`) sorted top-to-bottom by schematic `Y` coordinate (tie-broken by `X`), and renders a live grid-scaled preview of the resulting IC symbol. | `REQ-NET-004`, `REQ-NET-007`, `REQ-COMP-002` |
| **5** | **Modal B — Hierarchy & Cycle Validation Gate** | Runs recursive subcircuit validation before enabling `Save to Custom ICs`. Blocks packaging with an inline error banner if:<br/>1. The circuit has zero `Input` and zero `Output` port markers, or has unlabeled/duplicate port marker names (`REQ-NET-007`).<br/>2. An `Input` port marker is attached to a net already driven by an internal gate output (would cause multi-driver contention when instantiated, `REQ-NET-002`).<br/>3. Updating an existing IC introduces a direct or transitive subcircuit cycle (`A -> B -> A`, `REQ-NET-006`). | `REQ-NET-002`, `REQ-NET-004`–`007` |

---

## 3. Subcircuit Port Marker Semantics (`REQ-NET-007`)

`Input` and `Output` port markers are **schematic-layer net annotations**, not simulation primitives (and therefore are intentionally excluded from `COMPONENTS.md`):

1. **Zero Simulation Behavior (`ARCH-003`)**:
   - Port markers never appear in `FlattenedNetlist` and never schedule or evaluate ticks in `sim-core`.
   - When editing/running a circuit directly on the root canvas, an `Output` marker passively observes its connected net's `NodeId` state, and an `Input` marker applies no signal driver (leaving an otherwise undriven net at `0` per `REQ-SIM-002`).
   - When a packaged Custom IC is instantiated and flattened (`REQ-NET-005`), each `Input` and `Output` port marker simply merges/aliases the caller's connected net directly onto the subcircuit's marked internal net with `0` tick propagation delay.
2. **Pin Naming & Deterministic Ordering**:
   - Each marker's `label` (`REQ-COMP-004`) defines the exposed pin identifier on the packaged IC (`a`, `b`, `cin`, `sum`, `cout`). Packaging requires every port marker to have a unique, non-empty label within its direction/chip.
   - West `Input` pins and East `Output` pins are ordered top-to-bottom by the markers' schematic `Y` coordinates (breaking ties left-to-right by `X`).

---

## 4. IndexedDB Save & Portable `.json` Bundle Flow

```mermaid
flowchart TD
    SaveTrigger["User Clicks Save (Cmd/Ctrl+S) / Import .json Bundle"] --> WriteIDB["Write Project + Transitive Custom ICs<br/>Transactionally to Browser IndexedDB"]
    WriteIDB -- "Success" --> SaveOK["Update 'Storage: IndexedDB (Saved)' in Top & Bottom Bars"]
    WriteIDB -- "IndexedDB Error / Unavailable" --> ShowErr["Display Inline Error Alert;<br/>Keep Active Schematic Intact in Memory"]
    ShowErr --> ExportJSON["Optional: Export Self-Contained .json Bundle to Disk (REQ-STOR-003)"]
```
