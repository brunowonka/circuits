# 04 — Component Visual Catalog & Grid Footprint Sheet

**Covered Requirements**: `REQ-COMP-001`–`004`, `REQ-EDIT-003`, `REQ-EDIT-007`, `REQ-NET-003`–`005`, `REQ-REND-001`–`003`, `ARCH-005`, `COMP-001`–`COMP-010`

## 1. Wireframe Artboard (`1280 x 880`, Scale: `1u = 28px`)

![04 — Component Visual Catalog and Grid Footprint Sheet Low-Fi Wireframe](./assets/04-component-catalog-sheet.svg)

---

## 2. Numbered Callout Specification

| Callout | Catalog Group | Geometry, Pin & Tinting Rules | Requirement IDs |
| :---: | :--- | :--- | :--- |
| **1** | **Row 1 — Combinational Logic Gates (`COMP-001`–`COMP-006`)** | Standard IEEE/ANSI vector silhouettes built once in PixiJS (`ARCH-005`):<br/>• `gate_not` uses a `2 x 2u` footprint with single West `in` and East `out` centered on the midline.<br/>• Two-input gates (`gate_and`, `gate_nand`, `gate_or`, `gate_nor`, `gate_xor`) use a `3 x 2u` footprint with symmetric West inputs `a` (top) and `b` (bottom) and centered East output `out`.<br/>• Inverting gates (`gate_not`, `gate_nand`, `gate_nor`) place a `r = 4.5px` inversion bubble at the East nose prior to the output pin stub. | `COMP-001`–`006`, `REQ-COMP-001`, `ARCH-005` |
| **2** | **Row 2 — Momentary Push-Button (`COMP-007` `io_button`)** | `2 x 2u` square housing (outer selection/drag frame) framing a centered circular plunger (`r = 17px` inner actuator hit-zone). Pressing inside the plunger enqueues `1`; releasing (`pointerup` / `pointercancel` / `blur`) enqueues `0`. | `COMP-007`, `REQ-EDIT-007` |
| **3** | **Row 2 — Toggle Switch (`COMP-008` `io_switch`)** | `2 x 2u` rectangular housing (outer selection/drag frame) containing an inner horizontal pill rocker (`0` West / `1` East). Clicking the inner rocker flips state live without initiating a canvas drag; simulation **Reset** restores `defaultState` (`0 \| 1`). | `COMP-008`, `REQ-EDIT-007` |
| **4** | **Row 2 — Clock Source (`COMP-009` `io_clock`)** | `2 x 2u` oscillator block framing a square-wave glyph whose `.tint` pulses between low and high theme colors in sync with `node_states[out]`, paired with a compact tick-half-period subtitle (`10t`). | `COMP-009`, `REQ-REND-001` |
| **5** | **Row 3 — Single-Color LED (`COMP-010` `io_led`)** | `2 x 2u` indicator rendered from three cached PixiJS layers: (1) static bezel base, (2) diffused circular lens tinted between unlit (`#3D1018`, etc.) and lit (`#FF2E4C`, etc.) colors, and (3) additive radial halo sprite (`blendMode = 'add'`, `alpha = 0` when `in == 0`, glowing when `in == 1`). | `COMP-010`, `REQ-REND-003`, `ARCH-005` |
| **6** | **Row 3 — Packaged Custom Subcircuit IC (`REQ-NET-004`)** | Rectangular DIP-style IC block with top orientation notch, centered name badge, West input stubs + labels, and East output stubs + labels. Grid height scales automatically with port count (`max(2u, max(inputs, outputs) + 1u)`). Flattens recursively to primitive components with path-interned `ComponentId`s before simulation upload. | `REQ-NET-004`, `REQ-NET-005` |
| **7** | **Row 3 — Common `label` & 4-Way Rotation (`0°/90°/180°/270°`)** | Every placed component rotates cleanly around its grid bounding-box center in `90°` steps (`REQ-EDIT-003`). Its optional `label: string` (`REQ-COMP-004`) remains upright (`0°` text orientation) and shifts clear of rotated pin stubs so labels never collide with wires or upside-down glyphs. | `REQ-COMP-004`, `REQ-EDIT-003` |

---

## 3. Canonical Footprint & Pin Summary Table (at `0°` Default Orientation)

| Req ID | `typeId` | Grid Size (`W x H`) | West Input Pins (`bitWidth = 1`) | East Output Pins (`bitWidth = 1`) | Hybrid Inner Hit-Zone? |
| :--- | :--- | :---: | :--- | :--- | :---: |
| `COMP-001` | `gate_not` | `2 x 2u` | `in` (idx `0`, mid) | `out` (idx `0`, mid) | No |
| `COMP-002` | `gate_and` | `3 x 2u` | `a` (idx `0`, top), `b` (idx `1`, bot) | `out` (idx `0`, mid) | No |
| `COMP-003` | `gate_nand` | `3 x 2u` | `a` (idx `0`, top), `b` (idx `1`, bot) | `out` (idx `0`, mid) | No |
| `COMP-004` | `gate_or` | `3 x 2u` | `a` (idx `0`, top), `b` (idx `1`, bot) | `out` (idx `0`, mid) | No |
| `COMP-005` | `gate_nor` | `3 x 2u` | `a` (idx `0`, top), `b` (idx `1`, bot) | `out` (idx `0`, mid) | No |
| `COMP-006` | `gate_xor` | `3 x 2u` | `a` (idx `0`, top), `b` (idx `1`, bot) | `out` (idx `0`, mid) | No |
| `COMP-007` | `io_button` | `2 x 2u` | — | `out` (idx `0`, mid) | Yes (circular plunger) |
| `COMP-008` | `io_switch` | `2 x 2u` | — | `out` (idx `0`, mid) | Yes (pill rocker) |
| `COMP-009` | `io_clock` | `2 x 2u` | — | `out` (idx `0`, mid) | No |
| `COMP-010` | `io_led` | `2 x 2u` | `in` (idx `0`, mid) | — | No |
| `REQ-NET-004` | `custom_*` | `4 x Nu` | `0..M` designated `Input` ports | `0..K` designated `Output` ports | No |
