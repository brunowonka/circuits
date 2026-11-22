# 02 — Contextual Inspector Modes & Interactive Canvas States

**Covered Requirements**: `REQ-UI-003`, `REQ-COMP-004`, `REQ-EDIT-002`–`007`, `REQ-NET-002`, `REQ-STOR-001`, `REQ-STOR-002`, `COMP-007`–`010`, `IPC-006`

## 1. Wireframe Artboard (`1280 x 860`)

![02 — Inspector Modes and Interactive Canvas States Low-Fi Wireframe](./assets/02-inspector-and-canvas-states.svg)

---

## 2. Numbered Callout Specification

| Callout | Panel | Behavior & UX Rules | Requirement IDs |
| :---: | :--- | :--- | :--- |
| **1** | **A1. Empty Selection (Schematic Summary)** | When `selection.size === 0`, the Right Inspector avoids an empty blank sidebar: it displays editable Project Title, flattened primitive & `0..N-1` `NodeId` telemetry, detected West/East Subcircuit Port markers, and the default storage backend preference (`IndexedDB` vs `localStorage`). | `REQ-UI-003`, `REQ-NET-001`, `REQ-STOR-001`, `REQ-STOR-002` |
| **2** | **A2. Component-Specific Parameter Controls** | Shows how the `COMPONENT PARAMETERS` section adapts dynamically by `typeId` while keeping `IDENTITY & TRANSFORM` (`label` + `rotation`) uniform:<br/>• **`io_clock` (`COMP-009`)**: Integer `halfPeriodTicks >= 1` input + quick presets (`1t`, `10t`, `100t`), full-cycle tick readout (`2 * P`), and live effective frequency preview computed against the current target tick rate.<br/>• **`io_led` (`COMP-010`)**: Four color swatches (`red`, `green`, `yellow`, `blue`) previewing lit/unlit hex tokens. | `REQ-UI-003`, `REQ-COMP-004`, `COMP-009`, `COMP-010` |
| **3** | **A3. Marquee Multi-Selection (`>= 2` Items)** | Summarizes selected component and wire counts, hides single-item `label`/parameter inputs to prevent accidental bulk overwrites, and exposes group actions: **Rotate Selection +90°**, **Copy / Duplicate**, and **Delete Selected Items**. | `REQ-UI-003`, `REQ-EDIT-003` |
| **4** | **B1. Ghost Placement & Manhattan Routing** | • **Ghost Part Preview**: Semi-transparent grid-snapped footprint tracks cursor; `R` rotates before click-to-place.<br/>• **Orthogonal Wire Tool**: Clicking an output/input pin or existing segment starts a two-leg horizontal/vertical route preview. Clicking empty grid space drops an explicit bend waypoint (`◆`); clicking another pin or existing wire segment commits the route and merges electrical nets, rendering a T-junction dot where degree `>= 3`. | `REQ-EDIT-003`, `REQ-EDIT-004`, `REQ-EDIT-005` |
| **5** | **B2. Rubber-Banding & Hybrid Hit-Zones** | • **Rubber-Banding (`REQ-EDIT-006`)**: Dragging placed components keeps attached wire endpoints anchored to their pins and stretches orthogonal dogleg segments dynamically.<br/>• **Hybrid Hit-Testing (`REQ-EDIT-007`)**: `io_button` and `io_switch` partition pointer events into two concentric zones: the **outer housing frame** initiates selection/drag, whereas the **inner dashed plunger/rocker** calls `stopPropagation()` on drag gestures and writes `(ComponentId, InputKind, LogicLevel)` directly into the `SharedArrayBuffer` `Atomics` input ring buffer (`IPC-006`). Momentary buttons listen to `pointerup`, `pointerupoutside`, `pointercancel`, and `window.blur` so they never stick High (`1`). | `REQ-EDIT-006`, `REQ-EDIT-007`, `COMP-007`, `COMP-008`, `IPC-006` |
| **6** | **B3. Multi-Driver Contention Diagnostics** | Connecting two or more driving output pins onto the same net (`REQ-NET-002`) flags the shorted net in dashed red stroke with a conflict badge (`! 2 Drivers on Net #4`) and surfaces a non-blocking banner at the top of the canvas naming the conflicting component outputs (`U1.out`, `U3.out`). Invalid netlists are blocked before Worker upload while keeping the editor live so the user can Undo (`Cmd/Ctrl+Z`) or delete the offending wire. | `REQ-NET-002`, `REQ-EDIT-002`, `REQ-EDIT-008` |

---

## 3. Inspector Parameter Matrix Across All Component Types

| Component `typeId` | Common `label` (`REQ-COMP-004`) | Rotation (`0°/90°/180°/270°`) | Specific Inspector Control(s) |
| :--- | :---: | :---: | :--- |
| `gate_not`, `gate_and`, `gate_nand`, `gate_or`, `gate_nor`, `gate_xor` | Yes | Yes | *None* (displays truth equation & `1 tick` delay note) |
| `io_button` (`COMP-007`) | Yes | Yes | *None* (displays momentary press hint + current `0/1` output) |
| `io_switch` (`COMP-008`) | Yes | Yes | `defaultState`: segmented `0 (Low)` / `1 (High)` toggle |
| `io_clock` (`COMP-009`) | Yes | Yes | `halfPeriodTicks`: integer stepper (`>= 1`, default `10`) + presets + derived Hz |
| `io_led` (`COMP-010`) | Yes | Yes | `color`: `'red' \| 'green' \| 'yellow' \| 'blue'` swatch selector |
| Custom Subcircuit IC (`REQ-NET-004`) | Yes | Yes | Read-only subcircuit `typeId`, flattened primitive count & `Open Source Project` action |
