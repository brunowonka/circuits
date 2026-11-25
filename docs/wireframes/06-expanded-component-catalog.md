# 06 — Expanded Component Visual Catalog & Grid Footprint Sheet

**Covered Requirements**: `REQ-COMP-001`–`004`, `REQ-EDIT-003`, `REQ-EDIT-007`, `REQ-REND-001`, `REQ-REND-003`, `ARCH-005`, `IPC-006`, `IPC-007`, `COMP-011`–`COMP-021`

## 1. Wireframe Artboard (`1280 x 1480`, Sheet Scale: `1u = 28px`, Canonical World Scale: `1u = 24px`)

![06 — Expanded Component Visual Catalog and Grid Footprint Sheet Low-Fi Wireframe](./assets/06-expanded-component-catalog.svg)

> **Scale Reconciliation**: Matching [04-component-catalog-sheet.md](./04-component-catalog-sheet.md), this specification sheet uses an inspection scale of **`1u = 28px`** for pin-label legibility (`SKILL.md §3`). The **canonical PixiJS world scale** (`web/src/renderer/theme.ts`) is **`1u = 24px`** at `100%` zoom, where `pinSnapRadiusUnits = 0.45` (`10.8px`). Every pin sits on an exact integer `(localX, localY)` intersection with `>= 1.0u` spacing so snap targets never overlap.

---

## 2. Numbered Callout Specification

| Callout | Catalog Group | Geometry, Pin & Tinting Rules | Requirement IDs |
| :---: | :--- | :--- | :--- |
| **1** | **Row 1 — Edge-Triggered Flip-Flops (`COMP-011`–`COMP-014`)** | Rising-edge (`clk 0->1`, `1 tick` delay) rectangular IC bodies inset `8px` from West/East pin edges (`4px` top/bottom margin, `rx = 4` world) with `8px` straight pin stubs and an ANSI/IEEE clock chevron `>` on `clk @(0,2)`:<br/>• **`ff_d` (`3 x 3u`)** & **`ff_t` (`3 x 3u`)**: West `d`/`t @(0,1)` and `clk @(0,2)`; East `q @(3,1)` and `q_bar @(3,2)` (`Q` + crisp `1.25px` vector overbar stroke).<br/>• **`ff_sr` (`3 x 4u`)** & **`ff_jk` (`3 x 4u`)**: West `s`/`j @(0,1)`, `clk @(0,2)`, `r`/`k @(0,3)`; East `q @(3,1)` and `q_bar @(3,3)`.<br/>• Power-on / Simulation Reset initializes `Q = 0, Q_bar = 1`. Pin text stays upright (`0°`) across `0°/90°/180°/270°` rotations. | `COMP-011`–`COMP-014`, `REQ-COMP-004`, `REQ-EDIT-003` |
| **2** | **Row 2 — 8-Bit Input Config (`COMP-018` `io_input_8`)** | `5 x 9u` (`120 x 216px` world) interactive 8-bit constant source driving East `out0..out7 @(5,1..8)` (LSB `out0` at `y = 1`, MSB `out7` at `y = 8`):<br/>• **Dual Hybrid Hit-Zones (`REQ-EDIT-007`)**: Outer housing frames selection/drag; top dashed **`▲` (`inc`)** and bottom dashed **`▼` (`dec`)** hit-zones call `stopPropagation()` and step the live byte `(val ± 1) & 0xFF` via `IPC-006` without adding Undo entries.<br/>• **Center Value Well**: Displays radix pill (`BIN` \| `DEC` \| `HEX`) and dirty-checked live value (`10101100`, `172`, or `0xAC`). Clicking the center well selects/drags without stepping. | `COMP-018`, `REQ-EDIT-007`, `IPC-006`, `ARCH-005` |
| **3** | **Row 2 — 7-Segment Display (`COMP-019` `io_7seg`)** | `5 x 9u` (`120 x 216px` world) direct-mapped indicator with West `a, b, c, d, e, f, g, dp @(0,1..8)` (no built-in BCD decoder):<br/>• Recessed dark well houses 7 beveled hexagonal mitered segment polygons (`a..g`) plus circular `dp`, pre-built in PixiJS (`ARCH-005`).<br/>• Live frame updates mutate `.tint` between `LED_COLOR_TOKENS[color].unlit` and `.lit` (`'red' \| 'green' \| 'yellow' \| 'blue'`) and toggle an additive bloom pass (`REQ-REND-003`). `activeLow: true` inverts segment illumination (`0 = On`). | `COMP-019`, `REQ-REND-003`, `ARCH-005` |
| **4** | **Row 2 — 8-Bit Color LED (`COMP-020` `io_color_led`)** | `4 x 9u` (`96 x 216px` world) 256-color RGB332 indicator with West `b0, b1, g0, g1, g2, r0, r1, r2 @(0,1..8)`:<br/>• Packs `(r2<<7)\|(r1<<6)\|(r0<<5)\|(g2<<4)\|(g1<<3)\|(g0<<2)\|(b1<<1)\|b0`.<br/>• `0x00` renders unlit dark polycarbonate lens (`#1E2430`) with halo hidden; `> 0x00` scales 3/3/2-bit channels to 24-bit `#RRGGBB`, tints the diffused lens + specular dot, and activates the additive radial halo sprite (`REQ-REND-003`). | `COMP-020`, `REQ-REND-003`, `ARCH-005` |
| **5** | **Row 2 — 8-Bit Scope (`COMP-021` `io_scope_8`)** | `5 x 9u` (`120 x 216px` world) live 8-bit bus monitor with West `in0..in7 @(0,1..8)` aligned horizontally bit-for-bit with `io_input_8`, `seq_latch_8`, and `seq_counter_8`:<br/>• Recessed OLED readout shows `"SCOPE"`, radix badge (`BIN` \| `DEC` \| `DEC±` \| `HEX`), and dirty-checked decoded value (`10101100`, `172`, `-84`, or `0xAC`).<br/>• Bottom 8-pip live bit-bar renders MSB `in7` (left) to LSB `in0` (right) via zero-allocation `.tint` mutations (`#3b82f6` vs `#484f58`). | `COMP-021`, `REQ-REND-001`, `IPC-007`, `ARCH-005` |
| **6** | **Row 3 — 8-Bit Latch (`COMP-015` `seq_latch_8`)** | `4 x 11u` (`96 x 264px` world) level-sensitive 8-bit D-latch: West `d0..d7 @(0,1..8)` + `en @(0,10)` separated by an internal `y = 9u` divider; East `q0..q7 @(4,1..8)`. Transparent while `en == 1` (`Q = D`, `1 tick`); holds `Q` when `en == 0`. Reset clears `Q = 0x00`. | `COMP-015`, `REQ-COMP-004` |
| **7** | **Row 3 — 8-Bit Counter (`COMP-016` `seq_counter_8`)** | `4 x 9u` (`96 x 216px` world) compact synchronous/resettable 8-bit binary up-counter (no `cout` pin, matching `9u` I/O module height): West `clk @(0,3)` (with `>` chevron) and `rst @(0,5)`; East `q0..q7 @(4,1..8)`. Active-high `rst == 1` clears `Q = 0x00`; rising `clk` with `rst == 0` increments `(Q + 1) & 0xFF`. | `COMP-016`, `REQ-COMP-004` |
| **8** | **Row 3 — 8-Bit Adder (`COMP-017` `arith_adder_8`)** | `5 x 20u` (`120 x 480px` world) combinational `1 tick` ripple-carry adder: West `a0..a7 @(0,1..8)`, `b0..b7 @(0,10..17)`, `cin @(0,19)` with `1u` separator gaps at `y = 9u` and `y = 18u`; centered East `sum0..sum7 @(5,6..13)` and `cout @(5,15)` separated at `y = 14u`. Computes `{cout, sum[7:0]} = A + B + cin`. | `COMP-017`, `REQ-COMP-001` |

---

## 3. Canonical Footprint & Pin Summary Table (`0°` Default Orientation)

| Req ID | `typeId` | Display Name | Grid Size (`W x H`) | West Input Pins (`(localX, localY)`, `bitWidth = 1`) | East Output Pins (`(localX, localY)`, `bitWidth = 1`) | Hybrid Hit-Zone? |
| :--- | :--- | :--- | :---: | :--- | :--- | :---: |
| `COMP-011` | `ff_d` | D Flip-Flop | `3 x 3u` | `d` `(0,1)`, `clk` `(0,2)` | `q` `(3,1)`, `q_bar` `(3,2)` | No |
| `COMP-012` | `ff_sr` | SR Flip-Flop | `3 x 4u` | `s` `(0,1)`, `clk` `(0,2)`, `r` `(0,3)` | `q` `(3,1)`, `q_bar` `(3,3)` | No |
| `COMP-013` | `ff_jk` | JK Flip-Flop | `3 x 4u` | `j` `(0,1)`, `clk` `(0,2)`, `k` `(0,3)` | `q` `(3,1)`, `q_bar` `(3,3)` | No |
| `COMP-014` | `ff_t` | T Flip-Flop | `3 x 3u` | `t` `(0,1)`, `clk` `(0,2)` | `q` `(3,1)`, `q_bar` `(3,2)` | No |
| `COMP-015` | `seq_latch_8` | 8-Bit Latch | `4 x 11u` | `d0..d7` `(0,1..8)`, `en` `(0,10)` | `q0..q7` `(4,1..8)` | No |
| `COMP-016` | `seq_counter_8` | 8-Bit Counter | `4 x 9u` | `clk` `(0,3)`, `rst` `(0,5)` | `q0..q7` `(4,1..8)` | No |
| `COMP-017` | `arith_adder_8` | 8-Bit Adder | `5 x 20u` | `a0..a7` `(0,1..8)`, `b0..b7` `(0,10..17)`, `cin` `(0,19)` | `sum0..sum7` `(5,6..13)`, `cout` `(5,15)` | No |
| `COMP-018` | `io_input_8` | 8-Bit Input Config | `5 x 9u` | — | `out0..out7` `(5,1..8)` | Yes (`▲` / `▼` actuators) |
| `COMP-019` | `io_7seg` | 7-Segment Display | `5 x 9u` | `a, b, c, d, e, f, g, dp` `(0,1..8)` | — | No |
| `COMP-020` | `io_color_led` | 8-Bit Color LED | `4 x 9u` | `b0, b1, g0, g1, g2, r0, r1, r2` `(0,1..8)` | — | No |
| `COMP-021` | `io_scope_8` | 8-Bit Scope | `5 x 9u` | `in0..in7` `(0,1..8)` | — | No |
