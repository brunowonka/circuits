# 07 — Expanded Parts Palette, Hybrid Input & Property Inspector

**Covered Requirements**: `REQ-UI-001`, `REQ-UI-003`, `REQ-COMP-004`, `REQ-EDIT-007`, `REQ-REND-001`, `REQ-REND-003`, `ARCH-005`, `IPC-006`, `IPC-007`, `COMP-011`–`COMP-021`

## 1. Wireframe Artboard (`1280 x 920`)

![07 — Expanded Parts Palette, Hybrid Input and Property Inspector Low-Fi Wireframe](./assets/07-expanded-inspector-and-palette.svg)

---

## 2. Palette Category & Region Budget

| Region / Category | Component Entries (`typeId`) | Layout Rules |
| :--- | :--- | :--- |
| **Left Parts Palette (`248px` world / `268px` sheet)** | **1. `Logic Gates`**: `gate_not`, `gate_and`, `gate_nand`, `gate_or`, `gate_nor`, `gate_xor`<br/>**2. `Sequential`**: `ff_d`, `ff_sr`, `ff_jk`, `ff_t`, `seq_latch_8`, `seq_counter_8`<br/>**3. `Arithmetic`**: `arith_adder_8`<br/>**4. `Inputs & Sources`**: `io_button`, `io_switch`, `io_clock`, `io_input_8`<br/>**5. `Indicators & Displays`**: `io_led`, `io_7seg`, `io_color_led`, `io_scope_8`<br/>**6. `Subcircuit Ports`**: `port_input`, `port_output`<br/>**7. `Custom ICs`**: user-saved `custom_*` + `+ Package Current as IC...` | `Logic Gates` uses a compact 2-column grid; all other categories render full-width rows with leading glyphs and zero grid-dimension clutter (`SKILL.md §3`). Search filters by display name, category, or `typeId`. |
| **Center Canvas Previews** | `io_input_8`, `io_scope_8`, `io_7seg`, `io_color_led` | Demonstrates `REQ-EDIT-007` dual hit-zones, `BIN`/`DEC`/`DEC±`/`HEX` states, `activeLow` polarity, and RGB332 lens + halo states at `1u = 24px` world semantics. |
| **Right Property Inspector (`288px` world)** | Contextual `COMPONENT PARAMETERS` panels | Retains uniform `IDENTITY & TRANSFORM` (`label`, `0°/90°/180°/270°` rotation, footprint) and `LIVE PINS & NETS` across all 11 new components. |

---

## 3. Numbered Callout Specification

| Callout | UI Element / State | Behavior & Data Contract | Requirement IDs |
| :---: | :--- | :--- | :--- |
| **1** | **Expanded 7-Category Parts Palette** | Preserves existing categories while introducing **`Sequential`** (`ff_d`, `ff_sr`, `ff_jk`, `ff_t`, `seq_latch_8`, `seq_counter_8`) and **`Arithmetic`** (`arith_adder_8`) right after `Logic Gates`, plus `io_input_8` under `Inputs & Sources` and `io_7seg`, `io_color_led`, `io_scope_8` under `Indicators & Displays`. Active placement highlights the selected row (`JK Flip-Flop`). | `REQ-UI-001`, `COMP-011`–`021` |
| **2** | **`io_input_8` Dual Hybrid Hit-Zones & Radix States** | Partitions pointer hit-testing (`getInnerActuatorZones`) into three vertical zones:<br/>• **Top `▲` (`inc`) & Bottom `▼` (`dec`) dashed zones**: Call `stopPropagation()` and enqueue an `IPC-006` `ByteSet` event (`(val + 1) & 0xFF` / `(val - 1) & 0xFF`, wrapping `255 <-> 0`) without mutating Undo history or `params.value`.<br/>• **Center Readout Well**: Part of the outer selection/drag frame; formats live byte as `BIN` (`10101100` w/ `BIN` badge), `DEC` (`172`), or `HEX` (`0xAC`), driving East `out0..out7` (`LSB` top -> `MSB` bottom). | `COMP-018`, `REQ-EDIT-007`, `IPC-006` |
| **3** | **`io_scope_8` Decoded Readouts & 8-Pip Bit-Bar** | Reads live `SharedArrayBuffer` `node_states[in0..in7]` (`IPC-007`) at 60fps. Renders dirty-checked upright `0°` text (`ARCH-005`) in `BIN` (`10101100`), unsigned `DEC` (`172`), signed two's-complement `DEC±` (`-84` when `signed: true`), or `HEX` (`0xAC`), plus an 8-pip live bit-bar (`MSB in7` left -> `LSB in0` right). | `COMP-021`, `REQ-REND-001`, `IPC-007`, `ARCH-005` |
| **4** | **`io_7seg` Polarity States (`Active High` vs `Active Low`)** | Direct 1:1 pin-to-segment illumination (`a..g, dp` with no BCD decoder). When `activeLow: false` (default), logic `1` lights the segment; when `activeLow: true`, logic `0` lights the segment and logic `1` dims it. | `COMP-019`, `REQ-REND-003`, `ARCH-005` |
| **5** | **`io_color_led` RGB332 Lens & Halo States** | Maps `R[7:5] = r2..r0`, `G[4:2] = g2..g0`, `B[1:0] = b1..b0` to 24-bit `#RRGGBB`. Byte `0x00` renders an unlit dark lens with the additive halo hidden; any byte `> 0x00` tints the diffused lens + specular dot and shows the additive radial halo (`REQ-REND-003`). | `COMP-020`, `REQ-REND-003`, `ARCH-005` |
| **6** | **Inspector — `io_input_8` Config (`COMP-018`)** | Exposes **Display Radix** (`BIN` \| `DEC` \| `HEX`), **Initial / Reset Value** (`−` stepper, radix-aware parser accepting `0..255` / `0x00..0xFF` / `0b[01]{1,8}`, `+` stepper, inline validation error on out-of-range input), **Quick Presets** (`0 (0x00)`, `128 (0x80)`, `255 (0xFF)`), and a live `SAB` summary (`172 \| 0xAC \| 10101100`). | `REQ-UI-003`, `REQ-COMP-004`, `COMP-018` |
| **7** | **Inspector — `io_scope_8` Config (`COMP-021`)** | Exposes **Display Radix** (`BIN` \| `DEC` \| `HEX`), **Decimal Sign** (`Unsigned (0..255)` \| `Signed (-128..127)`, active when `radix === 'dec'` and muted otherwise), and simultaneous live decoded readouts across all three bases. | `REQ-UI-003`, `COMP-021` |
| **8** | **Inspector — `io_7seg`, `io_color_led` & Sequential/Arithmetic Info** | • **`io_7seg`**: 4-swatch `Segment Color` (`red`, `green`, `yellow`, `blue`) + `Input Polarity` (`Active High (1=On)` \| `Active Low (0=On)`).<br/>• **`io_color_led`**: Live `#RRGGBB` color chip, `0xBB` hex value, and `RGB332` bit-weight legend.<br/>• **`COMP-011`–`017`**: Characteristic truth/edge/reset rule card plus live multi-bit summary on `seq_latch_8`, `seq_counter_8`, and `arith_adder_8`. | `REQ-UI-003`, `REQ-COMP-004`, `COMP-011`–`017`, `COMP-019`, `COMP-020` |

---

## 4. `io_input_8` Live Poke vs. Reset Authority State Machine

```mermaid
stateDiagram-v2
    [*] --> Idle: Load / Reset (liveByte = params.value, default 0)
    Idle --> LivePoked: Click Canvas ▲/▼ (IPC-006 ByteSet, mod 256, no Undo)
    LivePoked --> LivePoked: Click Canvas ▲/▼ (updates SAB liveByte only)
    LivePoked --> Idle: Click Reset (restores params.value)
    Idle --> ParamsUpdated: Edit Inspector Initial Value or Radix (Undoable)
    LivePoked --> ParamsUpdated: Edit Inspector Initial Value (Undoable, pushes new liveByte)
    ParamsUpdated --> Idle: Reset / Hot-Swap Netlist
```
