# 05 — PixiJS v8 Renderer Theme, Canvas Interaction, Contention & LOD Spec

**Covered Requirements**: `REQ-REND-001`, `REQ-REND-002`, `REQ-REND-003`, `REQ-REND-005`, `REQ-REND-006`, `ARCH-005`, `REQ-EDIT-001`–`008`, `REQ-NET-002`, `REQ-NET-007`, `REQ-COMP-004`

## 1. Wireframe Artboard (`1280 x 920`, Canonical World Scale: `1u = 24px`)

![05 — PixiJS v8 Renderer Theme, Canvas Interaction, Contention and LOD Spec](./assets/05-renderer-theme-and-canvas-spec.svg)

---

## 2. Numbered Callout Specification

| Callout | Specification Area | Behavior, Exact Metrics & Contracts | Requirement IDs |
| :---: | :--- | :--- | :--- |
| **1** | **Dark Hardware CAD Theme Palette (`web/src/renderer/theme.ts`)** | Synchronizes PixiJS numeric `0xRRGGBB` + `alpha` tokens 1:1 with `web/src/ui/styles/tokens.css` at **`UNIT_PX = 24`** (`--grid-unit-px: 24px`). Static white (`0xffffff`) or housing-shaded `GraphicsContext`/textures are built once on edit and mutated at 60fps strictly via `.tint`, `.alpha`, and `.visible` (`ARCH-005`). | `REQ-REND-001`–`003`, `ARCH-005` |
| **2** | **Interactive Wire States, Snap, Unified Marquee & `Fit`** | Defines `Select (V)` wire hover/selection, `Wire (W)` `0.45u` (`10.8px` world / `>= 10px` screen) snap target ring + `◆` waypoints, **Unified Intersecting** marquee selection, preview-only `Snap: OFF` vs `Snap: 1u` integer commit, cursor-centered continuous wheel zoom (`1%–400%`) vs adaptive toolbar `ZOOM_STOPS` (`[1, 2, 5, 10, 15, 20, 25]` below `25%`, `±25%` steps on `25%–400%`), and HUD-clearing `Fit` camera framing (`FIT_MIN_ZOOM = 0.01`, `FIT_MAX_ZOOM = 1.50`). | `REQ-EDIT-001`–`008`, `REQ-REND-005` |
| **3** | **Multi-Driver Contention Canvas Overlay** | Pairs the authoritative Svelte top error banner with an explicit PixiJS `overlayLayer` representation: dashed `#f85149` wires + `#dc2626` glow, `r=5px` red junction dots, ringed conflicting driver pins, and a centroid `! N Drivers on Net #M` canvas pill (`zoom >= 50%`). | `REQ-NET-002`, `REQ-EDIT-002`, `REQ-EDIT-008` |
| **4** | **Extended Zoom LOD & Grid Attenuation (`1% – 400%`)** | Prevents sub-pixel Moiré and label overlap across the full `1%–400%` zoom range (`MIN_CAMERA_ZOOM = 0.01`, `MAX_CAMERA_ZOOM = 4.0`) by fading/hiding `1u` minor dots (`<= 50%`), micro-text (`< 50%`), pin dots (`< 45%`), and unselected primary labels (`< 35%`), attenuating major grid lines across three O(1)-bounded tiers (`5u` `>= 20%`, `25u` `4%–19%`, `125u` `< 4%`), clamping wire screen width `>= 1.25px` and handles `>= 5px`, while the screen-space Corner Pinned HUD (`pinnedHudLayer`) remains crisp at `100%` scale across all `1%–400%` zoom levels when `Pinned: ON` ([13-zoom-pinned-io-components.md](./13-zoom-pinned-io-components.md)). | `REQ-REND-005`, `REQ-REND-006`, `REQ-EDIT-001`, `REQ-COMP-004` |

---

## 3. Canonical Dark-CAD Hex & Alpha Token Table (`web/src/renderer/theme.ts`)

| Token Group | Role | Hex (`tokens.css` Ref) | Numeric (`0x`) | Alpha | Stroke / Size @ 100% (`1u = 24px`) |
| :--- | :--- | :--- | :---: | :---: | :--- |
| **Backdrop** | Canvas fill | `#0d1117` (`--bg-canvas`) | `0x0d1117` | `1.00` | Full viewport |
| **Grid** | Minor `1u` (`24px`) dots | `#30363d` (`--border-default`) | `0x30363d` | `0.75` | `r = 1.2px` (hidden `<= 50%`) |
| **Grid** | Major lines (`5u` / `25u` / `125u`) | `#21262d` (`--border-subtle`) | `0x21262d` | `0.85 / 0.55 / 0.40` | `1px` screen hairline (`5u >=20%`, `25u 4–19%`, `125u <4%`) |
| **Component** | Body fill (gates, IC, ports, switch/btn housing) | `#161b22` (`--bg-panel`) | `0x161b22` | `1.00` | — |
| **Component** | Inner recess well (LED bezel base, IC notch, switch/btn well) | `#21262d` (`--bg-ctrl`) | `0x21262d` | `1.00` | — |
| **Component** | Primary symbol outline (`COMP-001..009`, ports, IC) | `#b1bac4` (`--text-secondary`) | `0xb1bac4` | `1.00` | `2px` (`lineJoin: 'round'`) |
| **Component** | Secondary bezel ring (`COMP-010` LED housing) | `#484f58` (`--border-strong`) | `0x484f58` | `1.00` | `1.5px` |
| **Hover** | Component hover frame fill / outline | `#3b82f6` / `#93c5fd` | `0x3b82f6` / `0x93c5fd` | `0.10` / `0.90` | `1.5px` stroke, `+3px` outset |
| **Selection** | Component dashed frame stroke / fill | `#3b82f6` / `#2563eb` | `0x3b82f6` / `0x2563eb` | `1.00` / `0.08` | `1.5px` dash `5/3`, `+6px` outset |
| **Selection** | 4 corner handles | `#3b82f6` fill / `#0d1117` stroke | `0x3b82f6` / `0x0d1117` | `1.00` / `1.00` | `6x6px` (`>= 5px` screen), `1px` border |
| **Pins** | Unconnected / uncompiled stub & dot ring | `#8b949e` (`--text-muted`), fill `#161b22` | `0x8b949e` / `0x161b22` | `1.00` | Stub `2px`, dot `r=3px` (`1.5px` stroke) |
| **Pins** | Logic `0` stub & dot ring | `#6e7681` (`--signal-low`), fill `#21262d` | `0x6e7681` / `0x21262d` | `1.00` | Stub `2px`, dot `r=3px` |
| **Pins** | Logic `1` stub & dot | `#3b82f6` (`--signal-high`), ring `#93c5fd` | `0x3b82f6` / `0x93c5fd` | `1.00` | Stub `2px`, dot `r=3px` |
| **Pins** | Hover / Wire snap target ring | `#3b82f6` stroke / `#2563eb` fill / `#93c5fd` dot | `0x3b82f6` / `0x2563eb` / `0x93c5fd` | `1.00` / `0.22` / `1.00` | Ring `r=7px` (`2px` stroke), dot `r=3.5px` |
| **Wires** | Logic `0` / uncompiled | `#6e7681` (`--signal-low`) | `0x6e7681` | `1.00` | `2px` (`>= 1.25px` screen) |
| **Wires** | Logic `1` | `#3b82f6` (`--signal-high`) | `0x3b82f6` | `1.00` | `3px` (`>= 1.25px` screen) |
| **Wires** | Hover highlight | `#93c5fd` (`--accent-text`) | `0x93c5fd` | `0.95` | `4px` under-halo (`alpha 0.45`) or core tint |
| **Wires** | Selected wire | `#93c5fd` core + `#3b82f6` glow | `0x93c5fd` / `0x3b82f6` | `1.00` / `0.38` | `3px` core + `7px` under-glow |
| **Wires** | Manhattan preview + `◆` waypoint | `#3b82f6` line / `#e6edf3` `◆` stroke | `0x3b82f6` / `0xe6edf3` | `0.92` / `1.00` | `2.25px` dash `5/3`; `◆` `half-diag=5px` |
| **Wires** | Multi-driver contention | `#f85149` (`--danger-bright`) + `#dc2626` glow | `0xf85149` / `0xdc2626` | `1.00` / `0.20` | `3.25px` dash `6/3` + `7px` glow |
| **Junctions** | Low `0` / High `1` / Contention dot | `#6e7681` / `#3b82f6` / `#f85149` | `0x6e7681` / `0x3b82f6` / `0xf85149` | `1.00` | `r = 4.5px` (`5px` contention) |
| **Ghost** | Placement preview fill / dashed stroke | `#2563eb` / `#3b82f6` | `0x2563eb` / `0x3b82f6` | `0.18` / `0.85` | `1.5px` dash `5/3` |
| **Marquee** | Box fill / solid border | `#2563eb` / `#3b82f6` | `0x2563eb` / `0x3b82f6` | `0.14` / `0.95` | `1.5px` solid |
| **Pinned Tray** | Top-right HUD dock backdrop / border | `#161b22` / `#30363d` (`--bg-panel` / `--border-default`) | `0x161b22` / `0x30363d` | `0.88 / 1.00` | `1px` border, `rx=10`, `8px` padding ([13](./13-zoom-pinned-io-components.md)) |
| **Pinned Card** | Backdrop / elevation skirt / floating border / label pill | `#1c2128` / `#010409` / `#93c5fd` | `0x1c2128` / `0x010409` / `0x93c5fd` | `0.96 / 0.65 / 0.55` | `1.5px` border (`0.95` hover), `rx=8`, `+16px` label pill reserve below if labeled ([13](./13-zoom-pinned-io-components.md)) |
| **Labels** | Default / Selected canvas `label` | `#e6edf3` / `#93c5fd` | `0xe6edf3` / `0x93c5fd` | `1.00` | `11px` mono/sans (`fontWeight: 600`) |
| **Labels** | Secondary text (pin names, `10t`, `IN`/`OUT`) | `#8b949e` (`#b1bac4` IC pins) | `0x8b949e` (`0xb1bac4`) | `1.00` | `9px` mono |
| **Warning** | Empty port label badge | `#fcd34d` text, `#d97706` fill, `#f59e0b` border | `0xfcd34d` / `0xd97706` / `0xf59e0b` | `1.00` / `0.22` / `1.00` | `1px` border, `rx=3` |
| **Actuators** | Idle (`0`) / Active (`1`) dashed zone & thumb | `#6e7681` / `#3b82f6` & `#2563eb` | `0x6e7681` / `0x3b82f6` / `0x2563eb` | `1.00` / `0.35` zone | Dashed `3/2`, thumb `#3b82f6` |
| **LEDs** | `COMP-010` lens & `add` halo | `LED_COLOR_TOKENS` (`red/green/yellow/blue`) | exact `tokens.css` | lens `1.0`, halo `0.65` (`0` unlit) | Specular `#ffffff` `alpha 0.85` |

---

## 4. Interaction, Camera & LOD Specifications

### 4.1 Interactive States & Tool UX
- **Wire Hover & Selection**: Hovering in `Select (V)` draws a `4px` `#93c5fd` (`alpha: 0.45`) under-halo with `cursor: pointer`. Clicking selects that individual `WireSegment` (`WireId`); `Shift`/`Ctrl`/`Cmd+Click` toggles it in `selectedWireIds`; `Delete`/`Backspace` deletes selected wires.
- **Pin & T-Junction Snap (`Wire (W)`)**: Snap radius is `0.45u` (`10.8px` world, min `10px` screen). Priority: Pin terminal > Existing wire segment (nearest integer projection) > Empty integer grid intersection. Active explicit bend waypoints render as `◆` (`half-diag = 5px`); `Escape` or right-click cancels the in-progress route.
- **Marquee Selection**: Empty-canvas drag in `Select (V)` exceeding `4px` screen distance starts a **Unified Intersecting** marquee box — selecting every world schematic component whose rotated world box overlaps the normalized marquee AABB and every wire segment intersecting it (`Shift`/`Ctrl`/`Cmd` unions/toggles; otherwise replaces). World-space marquee excludes the screen-space top-right Corner Pinned HUD (`pinnedHudLayer`).
- **`Snap: 1u / OFF`**: `GridX`/`GridY` remain strict integers (`web/src/core/ids.ts`). `Snap: 1u` quantizes live drag/ghost previews to `1u` (`24px`) steps; `Snap: OFF` tracks pixel-smooth pointer movement during drag/ghost preview (with a faint `1u` landing outline) and quantizes to `Math.round` integer grid coordinates on drop/commit. Wiring (`Wire (W)`) always snaps to integer grid lines.
- **Adaptive Zoom Bounds & Stepping (`1% – 400%`)**:
  - `MIN_CAMERA_ZOOM = 0.01` (`1%`), `MAX_CAMERA_ZOOM = 4.0` (`400%`), `MIN_ZOOM_PERCENT = 1`, `MAX_ZOOM_PERCENT = 400`.
  - Mouse wheel zoom uses smooth multiplicative cursor-centered stepping clamped to `[1%, 400%]`.
  - Toolbar `-`/`+` buttons and `Cmd/Ctrl + +/-` step through `ZOOM_STOPS = [1, 2, 5, 10, 15, 20, 25, 50, 75, ..., 400]` (fine `< 25%` stops `[1, 2, 5, 10, 15, 20, 25]` and `±25%` increments `>= 25%`, snapping wheel-zoomed values cleanly to the next stop).
- **`Fit` Camera Padding & Empty Canvas**:
  - **Non-empty schematic**: Computes the union AABB of all rotated component boxes (`+16px` label/halo margin) and wire endpoints, fits inside viewport with HUD-clearing padding `{ top: 68, right: 48, bottom: 68, left: 48 }`, clamps auto-fit zoom to `[FIT_MIN_ZOOM = 0.01, FIT_MAX_ZOOM = 1.50]`, and centers the bounds inside the padded rect.
  - **Empty schematic**: Sets `zoom = 1.0` (`100%`), `panX = 48`, `panY = 72` (places world origin `(0, 0)` cleanly below the top-left HUD pill so `(2, 2)` auto-placements appear clearly in the upper-left workspace).

### 4.2 Zoom Level-of-Detail & Major-Grid Attenuation (`1% – 400%`)

| Zoom Range | Grid (`gridVisible = true`) | Labels & Micro-Text | Pins, Wires, Handles & Pinned IO |
| :--- | :--- | :--- | :--- |
| **`>= 75%`** (`0.75..4.0`) | Minor `1u` dots (`#30363d`, `alpha 0.75`) + Major **`5u`** (`120px`) lines (`#21262d`, `alpha 0.85`) | All primary labels, DIP pin names, `Nt` clock text, `IN`/`OUT` tags, contention badge visible | Full detail (`r=3px` pin dots, `2px`/`3px` wires, `6px` handles); Corner Pinned HUD (`Pinned: ON`) at `100%` scale across all `1%–400%` |
| **`51% – 74%`** (`0.51..0.74`) | Minor `1u` dots fade (`alpha 0.35`) + Major **`5u`** lines (`alpha 0.85`) | All labels & micro-text visible | Full detail; Corner Pinned HUD active at `100%` screen scale |
| **`35% – 50%`** (`0.35..0.50`) | **Minor `1u` dots hidden** (`<= 50%`); Major **`5u`** (`120px`, `alpha 0.85`) lines stay visible | **Micro-labels hidden** (`< 50%`: DIP pin names, `Nt`, `IN`/`OUT`, contention pill); primary `label` stays visible | Pin dots hidden `< 45%` unless hovered/snapping; wire screen width clamped `>= 1.25px`; Corner Pinned HUD active |
| **`20% – 34%`** (`0.20..0.34`) | Minor `1u` dots hidden; Major **`5u`** (`120px`, `alpha 0.85`) lines stay visible | **Primary `label` hidden** (`< 35%`) except on selected/errored components | Wire screen width `>= 1.25px`; selection handles `>= 5px` screen; Corner Pinned HUD active |
| **`4% – 19%`** (`0.04..0.19`) | Minor `1u` dots hidden; Major **`25u`** (`600px` world, `alpha 0.55`) lines (`24–114px` screen spacing) | Primary `label` hidden except selected/errored | O(1)-bounded grid (`<= ~55` lines/axis); Corner Pinned HUD stays crisp at `100%` (`pinnedHudLayer`) |
| **`1% – 3%`** (`0.01..0.03`) | Minor `1u` dots hidden; Major **`125u`** (`3,000px` world, `alpha 0.40`) lines (`30–90px` screen spacing) | Primary `label` hidden except selected/errored | O(1)-bounded grid (`<= ~45` lines/axis, zero Moiré); Corner Pinned HUD stays crisp at `100%` (`pinnedHudLayer`) |
