# 01 — Application Workspace Shell

**Covered Requirements**: `REQ-UI-001`, `REQ-UI-002`, `REQ-UI-003`, `REQ-UI-004`, `REQ-SIM-009`, `REQ-SIM-010`, `REQ-EDIT-001`–`003`, `REQ-EDIT-005`, `REQ-EDIT-007`, `REQ-EDIT-008`, `REQ-REND-001`–`003`, `REQ-REND-006`, `REQ-COMP-004`, `REQ-STOR-002`, `ARCH-005`, `IPC-006`, `IPC-007`

## 1. Wireframe Artboard (`1280 x 800`)

![01 — Application Workspace Shell Low-Fi Wireframe](./assets/01-workspace-shell.svg)

---

## 2. Layout Architecture

The primary workspace divides a single full-viewport desktop window (`100vw x 100vh`, zero page scroll) into four persistent Svelte 5 chrome regions framing the central PixiJS v8 WebGL2 schematic canvas:

1. **Top Bar (`52px` height)**: Groups file/project identity on the far left, edit history (`Undo`/`Redo`), simulation transport & speed controls in the center, and a fixed-width monospace telemetry readout on the far right so fluctuating tick numbers never cause layout jitter.
2. **Left Searchable Parts Palette (`248px` width)**: Instant filter search bar over collapsible categories (*Logic Gates*, *Inputs & Sources*, *Indicators & Displays*, *Custom ICs*). Entries show only clean human-readable names (and compact icons) without grid-dimension clutter.
3. **Central Infinite Schematic Canvas (`flex: 1`)**: Grid-snapped (`1u = 24px` at `100%` zoom) PixiJS v8 surface with lightweight floating Svelte HUD pills—top-left **Tool Mode** (`Select`, `Wire`, `Pan`, `Rotation`) + adjacent **Global Pinned Toggle** (`Pinned: ON / OFF (P)`), optional top-right **Corner Pinned IO HUD Tray** (in `pinnedHudLayer` when `Pinned: ON` and at least one IO component is pinned; [13-zoom-pinned-io-components.md](./13-zoom-pinned-io-components.md)), and bottom-right **Viewport Controls** (`Grid`, `Snap`, `Zoom %`, `Fit`).
4. **Right Property Inspector (`288px` width)** & **Bottom Status Bar (`28px` height)**: Live editing of the selected component's `label`, rotation, and component-specific parameters, plus bottom cursor/compiler/storage health indicators.

---

## 3. Numbered Callout Specification

| Callout | UI Element | Interaction & Data Contract | Requirement IDs |
| :---: | :--- | :--- | :--- |
| **1** | **Project Switcher & Quick Save** | Displays active project name plus `*` dirty marker when unsaved mutations exist. Clicking the project pill opens the **Project Manager Modal** ([03-modals-and-persistence.md](./03-modals-and-persistence.md)); `Save` persists immediately to Browser `IndexedDB`. | `REQ-UI-004`, `REQ-STOR-001` |
| **2** | **Undo / Redo Controls** | Buttons disable automatically when the bounded command stack is at its root or tip. Mirrors `Cmd/Ctrl+Z` and `Cmd/Ctrl+Shift+Z` across all placement, wiring, move, rotate, delete, and property commands. | `REQ-EDIT-008` |
| **3** | **Simulation Transport & Target Speed** | Five normative actions: **Run / Pause** toggle, **+1 Tick** (`StepTick`), **Edge** (`StepClockEdge`), and **Reset** (`Reset`). Note that `+1 Tick` and `Edge` automatically pause continuous execution if clicked while running (or step directly while paused). Target speed slider spans `1 Hz` visual ripple inspection up to `MHz+` full-speed batches (`SetTargetHz`). | `REQ-UI-002`, `REQ-SIM-009`, `REQ-SIM-010` |
| **4** | **Live Telemetry Readout** | Reactive 60fps `requestAnimationFrame` reader polling the `SharedArrayBuffer` telemetry header (`IPC-007`): execution state badge (`RUN` / `PAUSE`), achieved tick rate auto-scaled (`Hz` / `kHz` / `MHz`), and monotonic elapsed `Tick` counter in tabular monospace digits. | `REQ-UI-002`, `IPC-007` |
| **5** | **Instant Palette Search** | Filters built-in primitives and user-packaged Custom ICs case-insensitively by display name, category, or canonical `typeId` (e.g., typing `nand` or `io_clock`). Pressing `Escape` clears the filter or cancels active part placement. | `REQ-UI-001`, `REQ-COMP-002` |
| **6** | **Custom ICs & Packaging Trigger** | Lists saved user-packaged Custom ICs (`SR_LATCH`, `HALF_ADDER`) and `+ Package Current as IC...` to open the packaging modal ([03-modals-and-persistence.md](./03-modals-and-persistence.md)). *(Note: schematic `Input` / `Output` port markers per `REQ-NET-007` are zero-simulation net markers introduced alongside IC packaging rather than `COMPONENTS.md` primitives.)* | `REQ-UI-001`, `REQ-NET-004`, `REQ-NET-007` |
| **7** | **Canvas Tool, Rotation & Global Pinned Toggle** | Displays active pointer mode (`Select (V)`, `Wire (W)`, `Pan (Space)`), placement/selection rotation (`0°`, `90°`, `180°`, `270°` toggled via `R`), and the adjacent `.pinned-pill` (`Pinned: ON / OFF`, toggled by click or `P`). Toggling `Pinned` non-destructively shows/hides the top-right Corner Pinned IO HUD Tray (`pinnedHudLayer`) without mutating component `params.pinned` or dirty state (`disabled` while `activePeekIc !== null`). All edits work live while simulation is running (`LoadNetlist` hot-swap). | `REQ-EDIT-002`, `REQ-EDIT-003`, `REQ-REND-006` |
| **8** | **Live Wire State & T-Junctions** | Cached wire geometry updates `.tint` every frame from `SharedArrayBuffer` `node_states[nodeId]`: logic `0` renders dim/thin, logic `1` renders bright/accented, and any orthogonal intersection of `>= 3` segments renders a solid junction dot. | `REQ-EDIT-005`, `REQ-REND-001`, `REQ-REND-002`, `ARCH-005` |
| **9** | **Selected Interactive Component (`SW_EN`)** | Demonstrates simultaneous selection handles on the **outer body frame** (drag/move/rotate) and live toggle access on the **inner dashed rocker actuator** (`IPC-006` ring buffer poke) without moving the switch. | `REQ-EDIT-007`, `COMP-008`, `IPC-006` |
| **10** | **Viewport Camera & Grid Preferences** | Cursor-centered wheel zoom (`1%–400%`), adaptive toolbar `-`/`+` steps centered on viewport (`[1, 2, 5, 10, 15, 20, 25, 50, ..., 400]`), `Fit` camera to schematic bounds (`FIT_MIN_ZOOM = 0.01`, `FIT_MAX_ZOOM = 1.50`, `{ top: 68, right: 48, bottom: 68, left: 48 }` padding or empty-canvas `zoom = 1.0, pan = (48, 72)`), `Grid: ON/OFF`, and `Snap: 1u / OFF` (pixel-smooth drag/ghost preview with integer `1u` commit on drop). Grid/panel/zoom/`pinnedEnabled` UI preferences persist to `localStorage` (`REQ-STOR-002`; project data always persists to `IndexedDB`); pan is ephemeral. See [05-renderer-theme-and-canvas-spec.md](./05-renderer-theme-and-canvas-spec.md). | `REQ-EDIT-001`, `REQ-REND-005`, `REQ-STOR-002` |
| **11** | **Property Inspector (`io_switch` Selected)** | Shows stable monotonic `ComponentId`, editable common `label` (`SW_EN`), 4-way rotation selector, component-specific `defaultState` (`0 | 1`), live compiled `NodeId` & binary pin state, and `Duplicate` / `Delete` actions. | `REQ-UI-003`, `REQ-COMP-004`, `COMP-008` |
| **12** | **Bottom Diagnostics & Isolation Status** | Confirms grid cursor `(x, y)`, compiled node & primitive counts, netlist generation health, `Storage: IndexedDB (Saved \| Unsaved *)` status, and `crossOriginIsolated` (`SharedArrayBuffer`) readiness. | `ARCH-006`, `REQ-NET-001`, `REQ-STOR-001` |

---

## 4. Transport & Live Hot-Reload State Machine

```mermaid
stateDiagram-v2
    [*] --> Paused: Initial Load / Reset (Tick = 0)
    Paused --> Running: Click Run (Space / Play)
    Running --> Paused: Click Pause
    Paused --> Paused: +1 Tick (StepTick) / Next Edge (StepClockEdge)
    Running --> Paused: +1 Tick / Next Edge (pauses then steps)
    Running --> Running: Schematic Edit -> Hot-Swap Flattened Netlist (preserves ComponentId state)
    Paused --> Paused: Schematic Edit -> Hot-Swap Flattened Netlist (preserves ComponentId state)
    Running --> Paused: Reset (restores Tick=0 & defaultState)
    Paused --> Paused: Reset (restores Tick=0 & defaultState)
```
