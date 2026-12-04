# 15 — CPU Components Library Expansion (`COMP-037`–`COMP-047`) &amp; Net Tunnels (`REQ-NET-008`)

**Covered Requirements**: `COMP-037`–`COMP-047`, `COMP-035`, `REQ-NET-008`, `REQ-NET-002`, `REQ-NET-004`, `REQ-REND-001`, `REQ-REND-002`, `REQ-REND-006`, `REQ-EDIT-003`, `REQ-EDIT-007`, `REQ-UI-001`, `REQ-UI-003`, `REQ-COMP-001`–`004`, `REQ-SIM-001`–`004`, `REQ-SIM-011`, `ARCH-003`, `ARCH-005`, `IPC-006`

## 1. Wireframe Artboard (`1280 x 2650`, Sheet Scale: `1u = 28px`, Canonical World Scale: `1u = 24px`)

![15 — CPU Components Library Expansion and Net Tunnels Low-Fi Wireframe](./assets/15-cpu-components-library-and-tunnels.svg)

> **Scale &amp; Rotation Contract**: Matching [04-component-catalog-sheet.md](./04-component-catalog-sheet.md), [06-expanded-component-catalog.md](./06-expanded-component-catalog.md), and [10-component-library-expansion-2.md](./10-component-library-expansion-2.md), this sheet uses an enlarged **`1u = 28px`** inspection scale while the **canonical PixiJS world scale** (`web/src/renderer/theme.ts`) is **`1u = 24px`** at `100%` zoom. Every component anchors at its top-left rotated bounding box pivot (`(0, 0)` blue dot), places all pins at exact integer `(localX, localY)` intersections (`bitWidth = 1`, LSB-first top-to-bottom), and keeps pin text and component labels upright (`0°`) across `0°/90°/180°/270°` rotations.

---

## 2. Numbered Callout Specification

| Callout | Component / Panel | Visual, Pinout &amp; Interaction Contract | Requirement IDs |
| :---: | :--- | :--- | :--- |
| **1** | **Row 1 — 8-Bit &amp; 4-Bit Clocked Registers (`COMP-037` `seq_reg_8`, `COMP-038` `seq_reg_4`)** | Rectangular IC blocks under `'Sequential'` (`params: {}`, dirty-checked live `0xNN` / `0xN` hex readout badges per `ARCH-005`):<br/>• **`seq_reg_8` (`5 × 13u`)**: West `d0..d7 @(0,1..8)`, `1u` spacer + hairline at `y=9`, West `we @(0,10)`, `clk @(0,11)` (`>` chevron), `rst @(0,12)`; East `q0..q7 @(5,1..8)`.<br/>• **`seq_reg_4` (`5 × 9u`)**: West `d0..d3 @(0,1..4)`, `1u` spacer + hairline at `y=5`, West `we @(0,6)`, `clk @(0,7)` (`>` chevron), `rst @(0,8)`; East `q0..q3 @(5,1..4)` (aligns 1:1 with `arith_alu_8` flags `Z,C,N,V`).<br/>• Async active-high `rst = 1` clears stored value to `0` in `1 tick` and updates `prev_clk`; rising `clk` (`0→1`) loads `D` when `we == 1`, else holds (`we` unwired = `0` hold). | `COMP-037`, `COMP-038`, `REQ-SIM-002`, `REQ-SIM-011`, `ARCH-005` |
| **2** | **Row 1 — 8-Bit Program Counter (`COMP-039` `seq_pc_8`)** | `5 × 14u` (`120 × 336px` world) rectangular sequential IC under `'Sequential'` (`"8-BIT PC"` + live `0xNN` readout). West `d0..d7 @(0,1..8)`, `1u` spacer `y=9`, `load @(0,10)`, `inc @(0,11)`, `clk @(0,12)` (`>` chevron), `rst @(0,13)`; East `q0..q7 @(5,1..8)` and **`cout @(5,11)`**. Priority: async `rst = 1` clears `count = 0x00`; on rising `clk`: `load == 1` parallel-loads `D`, else `inc == 1` increments `(count + 1) & 0xFF`. `cout` is combinatorial (`1 tick` on `rst`, `load`, `inc`, `clk`): `cout = 1` iff `rst == 0 && load == 0 && inc == 1 && count == 0xFF` for synchronous 16-bit PC chaining (`low.cout → high.inc`). | `COMP-039`, `REQ-SIM-004`, `REQ-SIM-011`, `ARCH-005` |
| **3** | **Row 1 — 4-Phase Ring Counter (`COMP-041` `seq_ring_4`)** | `4 × 6u` (`96 × 144px` world) compact sequencer under `'Sequential'` (`"4-STEP"` + active phase pill `T0`..`T3`). West `clk @(0,1)` (`>` chevron), `halt @(0,3)`, **`rst @(0,4)`**; East 1-hot phase strobes `t0..t3 @(4,1..4)`. Cold start / `Reset` initializes `out_current = 0b0000` and settles `t0 = 1` (`0b0001`) on `Tick(0 → 1)`. Rising `clk` advances `step = (step + 1) & 3` when `halt == 0` and freezes when `halt == 1`. | `COMP-041`, `REQ-SIM-004`, `REQ-SIM-011`, `ARCH-005` |
| **4** | **Row 1 — 4×8 Dual-Port Register File (`COMP-040` `seq_regfile_4x8`)** | `7 × 22u` (`168 × 528px` world) tall IC under `'Sequential'` displaying dirty-checked `R0: 0x..`..`R3: 0x..` register badges. West (`17` pins): **`din0..din7 @(0,1..8)`**, `wa0..wa1 @(0,10..11)`, `we @(0,12)`, `ra0..ra1 @(0,14..15)`, `rb0..rb1 @(0,17..18)`, `clk @(0,20)` (`>`), `rst @(0,21)`. East (`16` outputs, requires `MAX_COMPONENT_OUTPUTS = 16`): `qa0..qa7 @(7,1..8)` and `qb0..qb7 @(7,10..17)` aligning **1:1 horizontally** with `arith_alu_8` (`COMP-033`) `a0..7`/`b0..7`. Dual-port reads `qa`/`qb` are combinatorial (`1 tick` on `ra`/`rb`/`rst`); rising `clk && we == 1` writes `regs[wa] = din` with `1 tick` write-through. | `COMP-040`, `COMP-033`, `REQ-SIM-004`, `REQ-SIM-011`, `ARCH-005` |
| **5** | **Row 1 — Reverse-Tapered 2:4 &amp; 3:8 Decoders (`COMP-042` `dec_2to4`, `COMP-043` `dec_3to8`)** | Combinational `1-tick` decoders placed under `'Multiplexers'` (`params: {}`), drawn with a **reverse-tapered trapezoid** silhouette (narrow West select/enable edge expanding linearly to the full East output span, visually mirroring `mux_*` trapezoids):<br/>• **`dec_2to4` (`4 × 6u`, `"2:4"`)**: West `sel0 @(0,2)`, `sel1 @(0,3)`, `en @(0,5)`; East `y0..y3 @(4,1..4)`.<br/>• **`dec_3to8` (`4 × 10u`, `"3:8"`)**: West `sel0..sel2 @(0,3..5)`, `en @(0,8)`; East `y0..y7 @(4,1..8)`.<br/>Outputs `y[i] = 1` iff `en == 1 && i == sel` (unwired `en = 0` keeps all outputs `0`). | `COMP-042`, `COMP-043`, `REQ-SIM-002`, `REQ-SIM-004`, `ARCH-005` |
| **6** | **Row 2 — Wide Multiplexers (`COMP-044` `mux_4to1_8`, `COMP-045` `mux_8to1_1`)** | Combinational `1-tick` tapered-trapezoid multiplexers under `'Multiplexers'` (`params: {}`, extending [10-component-library-expansion-2.md](./10-component-library-expansion-2.md)):<br/>• **`mux_4to1_8` (`5 × 39u`, `"4:1"`)**: `34` West inputs (`a0..7 @(0,1..8)`, `b0..7 @(0,10..17)`, `c0..7 @(0,19..26)`, `d0..7 @(0,28..35)`, `sel0..1 @(0,37..38)`) with `1u` spacers + hairlines at `y = 9, 18, 27, 36`; `8` East outputs `out0..out7 @(5,15..22)`.<br/>• **`mux_8to1_1` (`4 × 13u`, `"8:1"`)**: `11` West inputs (`in0..7 @(0,1..8)`, `sel0..2 @(0,10..12)`) with hairline at `y=9`; `1` East output **`out @(4,5)`**. | `COMP-044`, `COMP-045`, `REQ-SIM-004`, `ARCH-005` |
| **7** | **Row 2 — ASCII Key Input (`COMP-046` `io_ascii_input`: World, Armed Focus &amp; `96×148` HUD)** | Interactive `5 × 9u` (`120 × 216px` world) peripheral under `'Inputs & Sources'` with East `out0..out7 @(5,1..8)` and `params: { value?: 0..255 (default 65 = 0x41 'A'), pinned?: boolean }`:<br/>• **Hybrid Hit-Zone (`REQ-EDIT-007`)**: Outer housing (`(4,4)..(100,212)` world) selects/drags; inner dashed keycap actuator (`rect(14, 42, 90, 148)` world, `ascii-capture`) toggles keyboard capture (`armedAsciiInputId`) in Select mode or Wire mode (when no wire is in progress) with zero drag.<br/>• **Armed Focus State**: Renders `#2563EB` focus ring + `'ARMED'`/`'TYPE'` pill. Captures printable ASCII (`0x20..0x7E`), `Enter` (`0x0A`), and `Backspace` (`0x08`) via `InputKind::ByteSet = 3` (`IPC-006`), swallows `Delete`, passes `Ctrl/Cmd` shortcuts, and disarms on `Esc`, selection change, modal open, IC Peek, tool switch (`wire`/`pan`), placement arm, or blur (while simulation `Reset` preserves `armedAsciiInputId` and resets output byte to `params.value` / `65`).<br/>• **Corner HUD PiP (`REQ-REND-006`)**: Added as the **10th** eligible `PINNABLE_IO_TYPE_IDS` type (`PINNED_DISPLAY_SPECS.io_ascii_input = { dispCx: 52, dispCy: 108, cardW: 96, cardH: 148 }`, `+16px` label pill when labeled, pins/wires omitted). | `COMP-046`, `REQ-REND-006`, `REQ-EDIT-007`, `IPC-006`, `ARCH-005` |
| **8** | **Row 2 — Logic High Constant Source (`COMP-047` `io_const_1`)** | `2 × 2u` (`48 × 48px` world) non-interactive rail badge (`"VCC"` / bold `"1"` tinted `#2563EB`) under `'Inputs & Sources'` with single East output `out @(2,1)`. Schedules `out = 1` on `Tick(0 → 1)` initial settling and stays `1` across all ticks and `Reset`. **Excluded from `PINNABLE_IO_TYPE_IDS`** (toggle hidden; `params.pinned` rejected). Also notes `COMP-035` (`mem_rw_64k`) combinatorial read + rising-edge write-through + `WriteMemory` `dout` sync (`SAMPLE-05` `6 → 5` primitives). | `COMP-047`, `COMP-035`, `REQ-REND-006`, `REQ-SIM-004` |
| **9** | **Row 2 — Net Tunnel (`REQ-NET-008` `anno_tunnel`: `0°/90°/180°/270°`, Warning &amp; Isolation)** | `2 × 2u` (`48 × 48px` world) pentagonal net-tag (`TUNNEL_CATALOG`) with single pin `io @(0,1)` at `0°` (`(1,0)` at `90°`, `(2,1)` at `180°`, `(1,2)` at `270°`), `"NET"` inner glyph, and external upright `labelLayer` tag via `getComponentLabelAnchor` (so long CPU net names like `ALU_OUT` never truncate).<br/>• **Blank-Label Warning**: Empty/whitespace `label` renders an amber `#D97706` outline + `'! Needs label'` pill and never aliases.<br/>• **Same-Scope Unioning &amp; Isolation**: `compileScope()` allocates a fresh `tunnelTokensByLabel: Map<string, number>` per scope, unioning pins with matching trimmed case-sensitive `label` (`'D0' != 'd0'`) via `uf.union`, stripping `anno_tunnel` from `FlattenedNetlist` (`ARCH-003`, `0` delay), preserving `MULTI_DRIVER_CONTENTION` (`REQ-NET-002`), and isolating Custom IC scopes (`extractSortedPorts` ignores tunnels). | `REQ-NET-008`, `REQ-NET-002`, `REQ-NET-004`, `REQ-COMP-004`, `ARCH-003` |
| **10** | **Row 3 — Preserved 10-Category Parts Palette Expansion** | Preserves `PALETTE_CATEGORY_ORDER` at exactly **10** categories (keeping `'Annotations'` at index `8` with `4` items): `'Multiplexers'` (`5 → 9` adding `mux_4to1_8`, `mux_8to1_1`, `dec_2to4`, `dec_3to8`), `'Sequential'` (`7 → 12` adding `seq_reg_8`, `seq_reg_4`, `seq_pc_8`, `seq_regfile_4x8`, `seq_ring_4`), `'Inputs & Sources'` (`4 → 6` adding `io_ascii_input`, `io_const_1`), and `'Subcircuit Ports'` (`2 → 3` adding `anno_tunnel` via `TUNNEL_CATALOG`). Static catalog expands `42 → 54` (`47` built-ins + `2` ports + `1` tunnel + `4` annotations). | `REQ-UI-001`, `COMP-037`–`047`, `REQ-NET-008` |
| **11** | **Row 3 — Contextual Property Inspector Panels (`io_ascii_input`, `anno_tunnel`, CPU Parts)** | • **`io_ascii_input`**: Shows `PINNED HUD DISPLAY` (`Pin to corner HUD`), **`Click to Type (Capture Keyboard)`** / **`Capturing Keyboard... (Esc)`** toggle (calls `blur()` on click; disabled in `activePeekIc`), **`Initial / Reset Byte (0..255)`** inputs (decimal/hex/char defaulting to **`65` / `0x41` / `'A'`**) + quick presets (`'A' (0x41)`, `' ' (0x20)`, `'0' (0x30)`, `'\n' (0x0A)`), and live SAB Byte Readout.<br/>• **`anno_tunnel`**: Shows `Label` input + trimmed net-key preview (or amber blank warning), **`Rotation (R)`** `0° | 90° | 180° | 270°` buttons (unlike pinless `isAnnotationTypeId`), **Scope-Isolation Notice**, and live `io` pin state.<br/>• **`COMP-037`..`045`, `047`**: Display live hex/phase/channel SAB readouts, pin states, and standard Label/Rotation/Duplicate/Delete controls (`io_const_1` omits `Pin to corner HUD`). | `REQ-UI-003`, `REQ-COMP-004`, `REQ-REND-006`, `REQ-NET-008`, `COMP-037`–`047` |

---

## 3. Canonical Footprint &amp; Pin Summary Table (`0°` Default Orientation)

| `ID` | `typeId` | Display Name | `PaletteCategory` | Grid (`W × H`) | Inputs (`(localX, localY)`, `bitWidth = 1`) | Outputs (`(localX, localY)`, `bitWidth = 1`) | `defaultParams` / `defaultLabel` |
| :--- | :--- | :--- | :--- | :---: | :--- | :--- | :--- |
| `COMP-037` | `seq_reg_8` | `8-Bit Register` | `Sequential` | `5 × 13u` | `d0..d7` `(0,1..8)`, `we` `(0,10)`, `clk` `(0,11)`, `rst` `(0,12)` **(11)** | `q0..q7` `(5,1..8)` **(8)** | `{}` / `""` |
| `COMP-038` | `seq_reg_4` | `4-Bit Register` | `Sequential` | `5 × 9u` | `d0..d3` `(0,1..4)`, `we` `(0,6)`, `clk` `(0,7)`, `rst` `(0,8)` **(7)** | `q0..q3` `(5,1..4)` **(4)** | `{}` / `""` |
| `COMP-039` | `seq_pc_8` | `8-Bit Program Counter` | `Sequential` | `5 × 14u` | `d0..d7` `(0,1..8)`, `load` `(0,10)`, `inc` `(0,11)`, `clk` `(0,12)`, `rst` `(0,13)` **(12)** | `q0..q7` `(5,1..8)`, `cout` `(5,11)` **(9)** | `{}` / `""` |
| `COMP-040` | `seq_regfile_4x8` | `4x8 Register File` | `Sequential` | `7 × 22u` | `din0..din7` `(0,1..8)`, `wa0..wa1` `(0,10..11)`, `we` `(0,12)`, `ra0..ra1` `(0,14..15)`, `rb0..rb1` `(0,17..18)`, `clk` `(0,20)`, `rst` `(0,21)` **(17)** | `qa0..qa7` `(7,1..8)`, `qb0..qb7` `(7,10..17)` **(16)** | `{}` / `""` |
| `COMP-041` | `seq_ring_4` | `4-Phase Ring Counter` | `Sequential` | `4 × 6u` | `clk` `(0,1)`, `halt` `(0,3)`, `rst` `(0,4)` **(3)** | `t0..t3` `(4,1..4)` **(4)** | `{}` / `""` |
| `COMP-042` | `dec_2to4` | `2:4 Decoder` | `Multiplexers` | `4 × 6u` | `sel0` `(0,2)`, `sel1` `(0,3)`, `en` `(0,5)` **(3)** | `y0..y3` `(4,1..4)` **(4)** | `{}` / `""` |
| `COMP-043` | `dec_3to8` | `3:8 Decoder` | `Multiplexers` | `4 × 10u` | `sel0..sel2` `(0,3..5)`, `en` `(0,8)` **(4)** | `y0..y7` `(4,1..8)` **(8)** | `{}` / `""` |
| `COMP-044` | `mux_4to1_8` | `4:1 MUX (8-Bit)` | `Multiplexers` | `5 × 39u` | `a0..a7` `(0,1..8)`, `b0..b7` `(0,10..17)`, `c0..c7` `(0,19..26)`, `d0..d7` `(0,28..35)`, `sel0..1` `(0,37..38)` **(34)** | `out0..out7` `(5,15..22)` **(8)** | `{}` / `""` |
| `COMP-045` | `mux_8to1_1` | `8:1 MUX (1-Bit)` | `Multiplexers` | `4 × 13u` | `in0..in7` `(0,1..8)`, `sel0..sel2` `(0,10..12)` **(11)** | `out` `(4,5)` **(1)** | `{}` / `""` |
| `COMP-046` | `io_ascii_input` | `ASCII Key Input` | `Inputs & Sources` | `5 × 9u` | `—` **(0)** | `out0..out7` `(5,1..8)` **(8)** | `{ value: 65 }` / `""` |
| `COMP-047` | `io_const_1` | `Constant HIGH (1)` | `Inputs & Sources` | `2 × 2u` | `—` **(0)** | `out` `(2,1)` **(1)** | `{}` / `""` |
| `REQ-NET-008` | `anno_tunnel` | `Net Tunnel` | `Subcircuit Ports` | `2 × 2u` | `io` `(0,1)` **(1)** *(non-sim alias pin)* | `—` **(0)** | `{}` / `""` |

---

## 4. `io_ascii_input` Armed Capture &amp; Auto-Disarm State Machine

```mermaid
flowchart TD
    Idle["Idle (armedAsciiInputId === null)<br/>Normal global shortcuts active"]
    Arm["Click World Keycap (Select / Wire idle)<br/>OR Corner HUD Card OR Inspector Capture Button<br/>(No-op if activePeekIc !== null)"]
    Armed["Armed (armedAsciiInputId === comp.id)<br/>#2563EB focus ring + ARMED / TYPE pill"]

    Idle -- "toggle-ascii-capture" --> Arm
    Arm --> Armed

    Armed -- "Printable (0x20..0x7E) | Enter (0x0A) | BS (0x08)" --> Poke["pokeByteInput(id, code) -&gt; InputKind::ByteSet (IPC-006)<br/>0-tick live update, zero Undo entries"]
    Poke --> Armed

    Armed -- "Delete key" --> Swallow["Swallowed (preventDefault: true)<br/>Does NOT delete component"]
    Swallow --> Armed

    Armed -- "Ctrl/Cmd + S / Z / D" --> ModPass["Pass through to Editor mod shortcut"]
    ModPass --> Armed

    Armed -- "Sim Reset" --> ResetByte["Restore byte to params.value (default 65)<br/>Keep armedAsciiInputId active"]
    ResetByte --> Armed

    Armed -- "Esc | Click away / Deselect | Modal open |<br/>IC Peek | Tool Wire/Pan | Arm palette | Blur | Delete/Undo" --> Idle
```
