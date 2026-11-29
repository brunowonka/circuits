# 02 — Contextual Inspector Modes & Interactive Canvas States

**Covered Requirements**: `REQ-UI-003`, `REQ-COMP-004`, `REQ-EDIT-002`–`007`, `REQ-NET-002`, `REQ-STOR-001`, `COMP-007`–`010`, `IPC-006`

## 1. Wireframe Artboard (`1280 x 860`)

![02 — Inspector Modes and Interactive Canvas States Low-Fi Wireframe](./assets/02-inspector-and-canvas-states.svg)

---

## 2. Numbered Callout Specification

| Callout | Panel | Behavior & UX Rules | Requirement IDs |
| :---: | :--- | :--- | :--- |
| **1** | **A1. Empty Selection (Schematic Summary)** | When `selection.size === 0`, the Right Inspector avoids an empty blank sidebar: it displays editable Project Title, flattened primitive & `0..N-1` `NodeId` telemetry, and detected West/East Subcircuit Port markers (projects always save to Browser `IndexedDB`, `REQ-STOR-001`). | `REQ-UI-003`, `REQ-NET-001`, `REQ-STOR-001` |
| **2** | **A2. Component-Specific Parameter Controls** | Shows how the `COMPONENT PARAMETERS` section adapts dynamically by `typeId` while keeping `IDENTITY & TRANSFORM` (`label` + `rotation`) uniform:<br/>• **`io_clock` (`COMP-009`)**: Integer `halfPeriodTicks >= 1` input + quick presets (`1t`, `10t`, `100t`), full-cycle tick readout (`2 * P`), and live effective frequency preview computed against the current target tick rate.<br/>• **`io_led` (`COMP-010`)**: Four color swatches (`red`, `green`, `yellow`, `blue`) previewing lit/unlit hex tokens. | `REQ-UI-003`, `REQ-COMP-004`, `COMP-009`, `COMP-010` |
| **3** | **A3. Marquee Multi-Selection (`>= 2` Items)** | Summarizes selected component and wire counts via **Unified Intersecting** marquee selection ([05-renderer-theme-and-canvas-spec.md](./05-renderer-theme-and-canvas-spec.md)), hides single-item `label`/parameter inputs to prevent accidental bulk overwrites, and exposes group actions: **Rotate Selection +90°**, **Copy / Duplicate** (`Cmd/Ctrl+D`, duplicates components **without** cloning internal wires and isolates any overlapping pins via `isolatedPins` so clones start disconnected; pure wire-only selection still duplicates selected wires), and **Delete Selected Items**. | `REQ-UI-003`, `REQ-EDIT-003` |
| **4** | **B1. Ghost Placement & Manhattan Routing** | • **Ghost Part Preview (Zero Auto-Connect on Drop)**: Semi-transparent grid-snapped footprint tracks cursor (`Snap: 1u` snaps live; `Snap: OFF` previews pixel-smoothly and commits to nearest integer `1u` on drop); `R` rotates before click-to-place. Dropping/placing a new component records `isolatedPins` for any pins overlapping existing wires or pins so newly dropped parts never auto-connect.<br/>• **Orthogonal Wire Tool**: Clicking an output/input pin or existing segment starts a two-leg horizontal/vertical route preview. Clicking empty grid space drops an explicit bend waypoint (`◆`); clicking another pin or existing wire segment (within `0.45u` snap radius) commits the route, clears `isolatedPins` on explicitly wired endpoint pins, and merges electrical nets (rendering a T-junction dot where degree `>= 3`). | `REQ-EDIT-003`, `REQ-EDIT-004`, `REQ-EDIT-005` |
| **5** | **B2. Rubber-Banding & Hybrid Hit-Zones** | • **Rubber-Banding & Drag Auto-Connect (`REQ-EDIT-006`)**: Drag-moving already placed components keeps attached wire endpoints anchored to their pins, stretches orthogonal dogleg segments dynamically, clears `isolatedPins` on moved components, and auto-connects pins landing onto overlapping wires or pins (undoable).<br/>• **Hybrid Hit-Testing (`REQ-EDIT-007`)**: `io_button` and `io_switch` partition pointer events into two concentric zones: the **outer housing frame** initiates selection/drag, whereas the **inner dashed plunger/rocker** calls `stopPropagation()` on drag gestures and writes `(ComponentId, InputKind, LogicLevel)` directly into the `SharedArrayBuffer` `Atomics` input ring buffer (`IPC-006`). Momentary buttons listen to `pointerup`, `pointerupoutside`, `pointercancel`, and `window.blur` so they never stick High (`1`). | `REQ-EDIT-006`, `REQ-EDIT-007`, `COMP-007`, `COMP-008`, `IPC-006` |
| **6** | **B3. Multi-Driver Contention Diagnostics** | Connecting two or more driving output pins onto the same net (`REQ-NET-002`) flags conflicted `WireSegment`s in dashed `#f85149` stroke (`6/3` dash + `#dc2626` glow), `r=5px` red junctions, ringed driver pins, and a compact `! N Drivers on Net #M` canvas pill ([05-renderer-theme-and-canvas-spec.md](./05-renderer-theme-and-canvas-spec.md)), paired with a non-blocking banner at the top of the canvas naming conflicting outputs (`U1.out`, `U3.out`). Invalid netlists are blocked before Worker upload while keeping the editor live so the user can Undo (`Cmd/Ctrl+Z`) or delete the offending wire. | `REQ-NET-002`, `REQ-EDIT-002`, `REQ-EDIT-008` |

---

## 3. Inspector Parameter Matrix Across All Component Types

| Component `typeId` | Common `label` (`REQ-COMP-004`) | Rotation (`0°/90°/180°/270°`) | Specific Inspector Control(s) |
| :--- | :---: | :---: | :--- |
| `gate_not`, `gate_and`, `gate_nand`, `gate_or`, `gate_nor`, `gate_xor` | Yes | Yes | *None* (displays truth equation & `1 tick` delay note) |
| `io_button` (`COMP-007`) | Yes | Yes | *None* (displays momentary press hint + current `0/1` output) |
| `io_switch` (`COMP-008`) | Yes | Yes | `defaultState`: segmented `0 (Low)` / `1 (High)` toggle |
| `io_clock` (`COMP-009`) | Yes | Yes | `halfPeriodTicks`: integer stepper (`>= 1`, default `10`) + presets + derived Hz |
| `io_led` (`COMP-010`) | Yes | Yes | `color`: `'red' \| 'green' \| 'yellow' \| 'blue'` swatch selector |
| Custom Subcircuit IC (`REQ-NET-004`) | Yes | Yes | Read-only subcircuit `typeId`, port/primitive counts & `Inspect Internal Circuit` (in-place read-only peek) |
