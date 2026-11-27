# 12 — Expanded 10-Category Parts Palette & Contextual Property Inspectors

**Covered Requirements**: `REQ-UI-001`, `REQ-UI-003`, `REQ-UI-006` *(proposed)*, `REQ-COMP-004`, `REQ-REND-001`, `REQ-REND-004`, `ARCH-003`, `ARCH-005`, `IPC-004`, `IPC-007`, `COMP-022`–`COMP-036`

## 1. Wireframe Artboard (`1280 x 960`)

![12 — Expanded 10-Category Parts Palette and Contextual Property Inspectors Low-Fi Wireframe](./assets/12-expanded-palette-and-inspector-2.svg)

---

## 2. 10-Category Palette Budget & Category Order

Updates [07-expanded-inspector-and-palette.md](./07-expanded-inspector-and-palette.md) and [08-visual-annotations.md](./08-visual-annotations.md) from 8 to **10 ordered `PaletteCategory` groups** (`web/src/core/catalog.ts`, `PartsPalette.svelte`):

| Order | Category Name | Entries (`typeId`) | Row Styling & Clutter Policy |
| :---: | :--- | :--- | :--- |
| **1** | `'Logic Gates'` (`11`) | `gate_not`, `gate_and`, `gate_nand`, `gate_or`, `gate_nor`, `gate_xor`, **`gate_xnor`**, **`gate_and_4`**, **`gate_and_8`**, **`gate_nor_4`**, **`gate_nor_8`** | Compact 2-column chip grid (`shortGateName()` strips `" Gate"`, rendering concise labels like `XNOR`, `4-Input AND` / `8-Input NOR` without clipping in `248px`). |
| **2** | `'Multiplexers'` (`5`) | **`mux_2to1_1`**, **`mux_2to1_4`**, **`mux_2to1_8`**, **`mux_4to1_1`**, **`mux_4to1_4`** | Full-width rows with trapezoid glyph; **zero** grid dimension clutter (`SKILL.md §3`). |
| **3** | `'Sequential'` (`7`) | `ff_d`, `ff_sr`, `ff_jk`, `ff_t`, `seq_latch_8`, `seq_counter_8`, **`seq_roll_latch_8`** | Full-width rows with leading glyph + concise display name. |
| **4** | `'Memory'` (`1`) | **`mem_rw_64k`** | Full-width row (`64 KiB R/W Memory`) with memory grid glyph. |
| **5** | `'Arithmetic'` (`2`) | `arith_adder_8`, **`arith_alu_8`** | Full-width rows (`8-Bit Adder`, `8-Bit ALU`). |
| **6** | `'Inputs & Sources'` (`4`) | `io_button`, `io_switch`, `io_clock`, `io_input_8` | Full-width rows. |
| **7** | `'Indicators & Displays'` (`6`) | `io_led`, `io_7seg`, `io_color_led`, `io_scope_8`, **`io_ascii_display`**, **`io_dot_matrix_16`** | Full-width rows (`ASCII Rolling Display`, `16×16 Dot Matrix`). |
| **8** | `'Subcircuit Ports'` (`2`) | `port_input`, `port_output` | Full-width rows. |
| **9** | `'Annotations'` (`2`) | `anno_box`, `anno_label` | Full-width rows. |
| **10** | `'Custom ICs'` (`N`) | User-saved `custom_*` + `+ Package Current as IC...` | Full-width rows with `in→out` pin count on custom ICs. |

---

## 3. Numbered Callout Specification

| Callout | UI Element / State | Behavior & Data Contract | Requirement IDs |
| :---: | :--- | :--- | :--- |
| **1** | **Search & Expanded `Logic Gates (11)` Grid** | Search filters across display name, `PaletteCategory`, and `typeId` (e.g., searching `"mux"`, `"alu"`, `"64k"`, `"matrix"` expands matching categories automatically). `Logic Gates` keeps the 2-column `.gate-grid` with `shortGateName()` keeping labels concise inside `248px`. | `REQ-UI-001`, `COMP-028`–`032` |
| **2** | **New `'Multiplexers'` & `'Memory'` Categories** | Positioned at order #2 (between `Logic Gates` and `Sequential`) and order #4 (between `Sequential` and `Arithmetic`) so 10 categories stay scannable without awkward wrapping in the `248px` rail. Rows display glyph + name only (no `W × Hu` dimensions). | `REQ-UI-001`, `COMP-023`–`027`, `COMP-035` |
| **3** | **Canvas: `io_ascii_display` VRAM States** | Displays `25` fixed-width characters inside the dark OLED well (`#0D1117`). Initializes to `25 × 0x20` (spaces). New printable bytes scroll left; `0x00` is a no-op; `0xFF` or `rst = 1` clears all 25 slots. Renderer updates cached `Pixi.Text` only when SAB `VRAM_DIR.DIRTY_GENERATION` changes (`ARCH-005`). | `COMP-034`, `IPC-004`, `ARCH-005` |
| **4** | **Canvas: `io_dot_matrix_16` Nearest-Neighbor Scaling** | `16 × 16` `R8_UNORM` SAB VRAM (`IPC-004`) copied into a reusable non-shared `Uint8Array` staging buffer only on dirty frames and uploaded to a PixiJS `BufferImageSource` with **`scaleMode: 'nearest'`** (`REQ-REND-004`), tinted by `LED_COLOR_TOKENS[color].lit` over an unlit dark cell grid. | `COMP-036`, `REQ-REND-004`, `IPC-004`, `ARCH-005` |
| **5** | **Canvas: `arith_alu_8` Live Opcode Badge** | Upper-right body renders a dirty-checked `Pixi.Text` pill showing the active decoded mnemonic (`ADD`, `SUB`, `ROL`, `ROR`, `AND`, `OR`, `XOR`, `NEG`) directly from `node_states[op0..op2]`, updating in place with zero geometry rebuilds (`ARCH-005`). | `COMP-033`, `REQ-REND-001`, `ARCH-005` |
| **6** | **Canvas: `mem_rw_64k` RAM/ROM Badge & Double-Click** | Renders `RAM (R/W)` or `ROM (RO)` badge driven by `params.readOnly` (the component render `sig` includes `readOnly` and excludes `initialChunks`). Single-click/drag selects and moves the `7 × 30u` body without inner-actuator interference; **double-clicking** in Select mode (`V`) opens Modal D ([11-memory-detail-modal.md](./11-memory-detail-modal.md)). | `COMP-035`, `REQ-UI-006`, `ARCH-005` |
| **7** | **Inspector: `arith_alu_8` Truth Table & Live Op** | Displays live decoded operation (`OP 000 (ADD)`), `A`/`B` -> `OUT` hex/dec summary, 4 live flag pills (`Z`, `C`, `N`, `V`), and the complete `000`–`111` opcode truth table with the active `op` row highlighted. | `REQ-UI-003`, `COMP-033` |
| **8** | **Inspector: `mem_rw_64k` Mode Toggle & Modal Trigger** | Exposes `Memory Mode` segmented toggle (`RAM (R/W)` \| `ROM (Read-Only)`, bound to `params.readOnly`), full-width primary **`Inspect / Edit Memory...`** button (opening Modal D), persisted `initialChunks` byte summary, and live `ADDR` / `DIN` / `RW` / `DOUT` SAB pin readout. | `REQ-UI-003`, `REQ-UI-006`, `COMP-035` |
| **9** | **Inspector: `io_ascii_display` Buffer Preview & Rules** | Reads the `25 × 1` VRAM slice to display a live 25-character monospace preview box, current `D0..7`/`CLK`/`RST` pin states, and `0x00`/`0xFF`/`0x20..0x7E`/`RST` rules. (`seq_roll_latch_8`, `mux_*`, `gate_and_4/8`, `gate_nor_4/8`, `gate_xnor` also display concise truth/equation cards + live pin summaries matching existing `seq_*` / `gate_*` panels.) | `REQ-UI-003`, `COMP-022`–`032`, `COMP-034` |
| **10** | **Inspector: `io_dot_matrix_16` Color Picker & Readout** | Exposes the 4-swatch `LED Pixel Color` picker (`red`, `green`, `yellow`, `blue` from `LED_COLOR_TOKENS`), live lit pixel count (`N / 256`), live decoded `Addr` (`Row 0..15, Col 0..15`), `VAL`/`CLK`/`RST` pin states, and raster mapping + `scaleMode: 'nearest'` note. | `REQ-UI-003`, `REQ-REND-004`, `COMP-036` |
