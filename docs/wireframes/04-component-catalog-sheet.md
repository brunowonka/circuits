# 04 — Component Visual Catalog & Grid Footprint Sheet

**Covered Requirements**: `REQ-COMP-001`–`004`, `REQ-EDIT-003`, `REQ-EDIT-007`, `REQ-NET-003`–`005`, `REQ-NET-007`, `REQ-REND-001`–`003`, `ARCH-005`, `COMP-001`–`COMP-010`

## 1. Wireframe Artboard (`1280 x 1160`, Sheet Scale: `1u = 28px`, Canonical World Scale: `1u = 24px`)

![04 — Component Visual Catalog and Grid Footprint Sheet Low-Fi Wireframe](./assets/04-component-catalog-sheet.svg)

> **Scale Reconciliation**: This catalog artboard is drawn at an enlarged **`1u = 28px`** inspection scale for legibility (`SKILL.md §3`). The **canonical PixiJS world scale** (`web/src/renderer/theme.ts` and `tokens.css`) is **`1u = 24px`** at `100%` zoom, as detailed in [05-renderer-theme-and-canvas-spec.md](./05-renderer-theme-and-canvas-spec.md). All pin coordinates `(localX, localY)` in `web/src/core/catalog.ts` are **authoritative**.

---

## 2. Numbered Callout Specification

| Callout | Catalog Group | Geometry, Pin & Tinting Rules | Requirement IDs |
| :---: | :--- | :--- | :--- |
| **1** | **Row 1 — Combinational Logic Gates (`COMP-001`–`COMP-006`)** | Standard IEEE/ANSI vector silhouettes built once in PixiJS (`ARCH-005`), bounded strictly inside `[0..W*24] x [0..H*24]` at `1u = 24px`:<br/>• `gate_not` (`2 x 2u`): West `in` at `(0, 1u)`, East `out` at `(2u, 1u)`.<br/>• Two-input gates (`gate_and`, `gate_nand`, `gate_or`, `gate_nor`, `gate_xor`, `3 x 2u`): West `a` at `(0, 0)` and `b` at `(0, 2u)` with **stepped orthogonal lead-in stubs** at `x = 6px` (`(0,0)->(6,0)->(6,12)->(entryX,12)` and `(0,48)->(6,48)->(6,36)->(entryX,36)` at `1u=24px`) so vertical bus wires passing down `x = 0` never overlap gate input stubs; East `out` at `(3u, 1u)`.<br/>• Inverting gates (`gate_not`, `gate_nand`, `gate_nor`) place a `r = 4.5px` inversion bubble at the East nose prior to the output pin stub. | `COMP-001`–`006`, `REQ-COMP-001`, `ARCH-005` |
| **2** | **Row 2 — Momentary Push-Button (`COMP-007` `io_button`)** | `2 x 2u` (`48 x 48px` world) square housing (`rect(3, 5, 38, 38, rx=5)`, outer selection/drag frame) framing a centered circular plunger (`cx=22, cy=24, r=14px` inner actuator hit-zone; inner cap `r=8.5px`) and East `out` at `(2u, 1u)` (`(41, 24) -> (48, 24)`). Pressing inside the plunger enqueues `1`; releasing (`pointerup` / `pointerupoutside` / `pointercancel` / `window.blur`) enqueues `0`. | `COMP-007`, `REQ-EDIT-007` |
| **3** | **Row 2 — Toggle Switch (`COMP-008` `io_switch`)** | `2 x 2u` (`48 x 48px` world) rectangular housing (`rect(3, 5, 38, 38, rx=5)`, outer selection/drag frame) containing an inner horizontal pill rocker (`32 x 20px`, `rx=10`, thumb `r=6.5px`, `0` West / `1` East) and East `out` at `(2u, 1u)`. Clicking the inner rocker flips state live without initiating a canvas drag; simulation **Reset** restores `defaultState` (`0 \| 1`). | `COMP-008`, `REQ-EDIT-007` |
| **4** | **Row 2 — Clock Source (`COMP-009` `io_clock`)** | `2 x 2u` (`48 x 48px` world) oscillator block framing a square-wave glyph whose `.tint` pulses between `#6e7681` (`0`) and `#3b82f6` (`1`) in sync with `node_states[out]`, paired with a compact tick-half-period subtitle (`${halfPeriodTicks}t`, e.g. `10t`), and East `out` at `(2u, 1u)`. | `COMP-009`, `REQ-REND-001` |
| **5** | **Row 3 — Single-Color LED (`COMP-010` `io_led`)** | `2 x 2u` (`48 x 48px` world, West `in` at `(0, 1u)`) rendered from three cached PixiJS layers: (1) static bezel base (`rect(7, 5, 38, 38, rx=9)`), (2) diffused circular lens (`cx=26, cy=24, r=12.5px`) tinted between unlit (`#3D1018`, etc.) and lit (`#FF2E4C`, etc.) colors + specular dot (`r=3.5px`), and (3) additive radial halo sprite (`r=32px`, `blendMode = 'add'`, `alpha = 0` when `in == 0`, `alpha = 0.65` when `in == 1`). | `COMP-010`, `REQ-REND-003`, `ARCH-005` |
| **6** | **Row 3 — Packaged Custom Subcircuit IC (`REQ-NET-004`)** | Rectangular DIP-style IC block (`4 x Nu = 96 x N*24px` world) with body `rect(8, 4, 80, N*24 - 8, rx=5)`, top orientation notch semicircle (`r=8px` at `(48, 4)`), centered name badge, West input stubs `(0, i+1u)` + labels, and East output stubs `(4u, i+1u)` + labels. Grid height scales automatically with port count (`max(2u, max(inputs, outputs) + 1u)`). Flattens recursively to primitive components with path-interned `ComponentId`s before simulation upload. | `REQ-NET-004`, `REQ-NET-005` |
| **7** | **Row 3 — Top-Left Rotated Pivot & Upright `0°` `label` Rules (`REQ-COMP-004`, `REQ-EDIT-003`)** | Every placed component's `(comp.x, comp.y)` anchors the **top-left corner of its rotated `[rotW x rotH]` grid bounding box** per `getComponentPinWorldPositions()` in `web/src/core/catalog.ts` (`0°`: `(px, py)`; `90°`: `(h - py, px)`; `180°`: `(w - px, h - py)`; `270°`: `(py, w - px)`). Its optional `label: string` always renders upright (`0°`) in `labelLayer` with clearance `margin = isLed ? 14 : isSelected ? 12 : 8`:<br/>• **`0°` & `180°`**: Centered above box (`x = boxX + boxW/2, y = boxY - margin, anchor = (0.5, 1.0)`).<br/>• **`90°` & `270°`**: Left-aligned East-middle (`x = boxX + boxW + margin, y = boxY + boxH/2, anchor = (0.0, 0.5)`), staying clear of North/South pin wires on every component including `gate_not`, `3x2u` gates, and `custom_*` ICs. | `REQ-COMP-004`, `REQ-EDIT-003` |
| **8** | **Row 4 — Subcircuit Port Markers (`port_input`, `port_output`) & Empty-Label Warning** | `2 x 2u` (`48 x 48px` world) directional net-alias flags (`isPortMarker: true`, zero simulation delay):<br/>• **`port_input`** (`out` at `(2u, 1u)`): Flat-West pentagon `(4,10)->(30,10)->(40,24)->(30,38)->(4,38)` with centered `"IN"` glyph and `(40,24)->(48,24)` stub.<br/>• **`port_output`** (`in` at `(0, 1u)`): West-notched chevron `(8,10)->(34,10)->(44,24)->(34,38)->(8,38)->(14,24)` with centered `"OUT"` glyph and `(0,24)->(14,24)` stub.<br/>• **Empty-Label Warning**: When `comp.label.trim().length === 0`, the border tints `#f59e0b` and an amber pill (`"! Needs label"`, `#fcd34d` text on `#d97706` `alpha 0.22`) renders at the upright label anchor. | `REQ-NET-007`, `REQ-COMP-004` |

---

## 3. Canonical Footprint & Pin Summary Table (at `0°` Default Orientation, `catalog.ts`-Authoritative)

| Req ID | `typeId` | Grid Size (`W x H`) | West Input Pins (`(localX, localY)`, `bitWidth = 1`) | East Output Pins (`(localX, localY)`, `bitWidth = 1`) | Hybrid Inner Hit-Zone? |
| :--- | :--- | :---: | :--- | :--- | :---: |
| `COMP-001` | `gate_not` | `2 x 2u` | `in` (idx `0`, `(0, 1)`) | `out` (idx `0`, `(2, 1)`) | No |
| `COMP-002` | `gate_and` | `3 x 2u` | `a` (idx `0`, `(0, 0)`), `b` (idx `1`, `(0, 2)`) | `out` (idx `0`, `(3, 1)`) | No |
| `COMP-003` | `gate_nand` | `3 x 2u` | `a` (idx `0`, `(0, 0)`), `b` (idx `1`, `(0, 2)`) | `out` (idx `0`, `(3, 1)`) | No |
| `COMP-004` | `gate_or` | `3 x 2u` | `a` (idx `0`, `(0, 0)`), `b` (idx `1`, `(0, 2)`) | `out` (idx `0`, `(3, 1)`) | No |
| `COMP-005` | `gate_nor` | `3 x 2u` | `a` (idx `0`, `(0, 0)`), `b` (idx `1`, `(0, 2)`) | `out` (idx `0`, `(3, 1)`) | No |
| `COMP-006` | `gate_xor` | `3 x 2u` | `a` (idx `0`, `(0, 0)`), `b` (idx `1`, `(0, 2)`) | `out` (idx `0`, `(3, 1)`) | No |
| `COMP-007` | `io_button` | `2 x 2u` | — | `out` (idx `0`, `(2, 1)`) | Yes (circular plunger `r=14px`) |
| `COMP-008` | `io_switch` | `2 x 2u` | — | `out` (idx `0`, `(2, 1)`) | Yes (pill rocker `32x20px`) |
| `COMP-009` | `io_clock` | `2 x 2u` | — | `out` (idx `0`, `(2, 1)`) | No |
| `COMP-010` | `io_led` | `2 x 2u` | `in` (idx `0`, `(0, 1)`) | — | No |
| `REQ-NET-007` | `port_input` | `2 x 2u` | — | `out` (idx `0`, `(2, 1)`) | No |
| `REQ-NET-007` | `port_output` | `2 x 2u` | `in` (idx `0`, `(0, 1)`) | — | No |
| `REQ-NET-004` | `custom_*` | `4 x Nu` | `0..M` designated `Input` ports at `(0, i + 1)` | `0..K` designated `Output` ports at `(4, i + 1)` | No |
