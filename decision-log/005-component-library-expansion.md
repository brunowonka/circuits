# 005: Component Library Expansion (`COMP-011`–`COMP-021`)

This decision log records the reconciled architectural, component-catalog, wire-protocol, simulation-engine, persistence, UI, and PixiJS v8 rendering decisions for expanding the built-in component library from `COMP-001`–`COMP-010` to `COMP-001`–`COMP-021` (`ff_d`, `ff_sr`, `ff_jk`, `ff_t`, `seq_latch_8`, `seq_counter_8`, `arith_adder_8`, `io_input_8`, `io_7seg`, `io_color_led`, and `io_scope_8`). It documents every resolved specification ambiguity from `ORIGINAL_REQUEST.md` along with options considered, rationale, and exact specification/codebase references across `REQUIREMENTS.md`, `ARCHITECTURE.md`, `COMPONENTS.md`, `IPC_PROTOCOL.md`, `CODE_STYLE.md`, `crates/`, `web/src/`, and `docs/wireframes/`.

- **Date**: `2026-11-25`
- **Phases Covered**: Component Library Expansion (`COMP-011`–`COMP-021` across spec/wireframe, `sim-core`, `sim-wasm`, `web/src/core/`, `web/src/worker/`, `web/src/storage/`, `web/src/renderer/`, and `web/src/ui/`)
- **Reconciles / Extends**: `COMPONENTS.md`, `IPC_PROTOCOL.md §3, §4.2, §6, §7.1, §9`, `docs/wireframes/`, and [004](./004-simulation-engine.md)

---

## 1. Pin Architecture, Palette Organization & Layout Invariants

### 1.1 Discrete `bitWidth: 1` Pins vs. Multi-Bit Bus Wires (`REQ-NET-003`, `REQ-SIM-003`)
- **Ambiguity**: The 8-bit latch (`seq_latch_8`), 8-bit counter (`seq_counter_8`), 8-bit adder (`arith_adder_8`), 8-bit input (`io_input_8`), 7-segment display (`io_7seg`), 8-bit color LED (`io_color_led`), and 8-bit scope (`io_scope_8`) operate on 8-bit values, whereas `schemaVersion: 1` currently enforces `bitWidth === 1` across every pin and wire.
- **Options Considered**:
  1. **Option A — Discrete `bitWidth: 1` pins (LSB-first `0..7`)**: Keep `bitWidth: 1` on all pins and wires (`schemaVersion: 1` unchanged), exposing 8 individually wirable 1-bit pins on 8-bit components.
  2. **Option B — Multi-bit bus wires (`bitWidth: 8`) + splitter/merger primitives**: Extend `WireSegment.bitWidth`, Manhattan routing (`routing.ts`), rubber-banding (`rubberband.ts`), union-find compilation (`compiler.ts`), `PortDescriptor`, and storage schemas to support `8`-bit bundles alongside new bus splitter/merger components.
- **Decision**: **Option A** (discrete `bitWidth: 1` pins, **LSB-first** `index 0` = bit `0` at top `localY = 1` through `index 7` = bit `7` at `localY = 8` at `0°` rotation).
- **Rationale & References**:
  - `ORIGINAL_REQUEST.md:10` explicitly specifies direct segment pins (`a 7 segment display (8 pins including the decimal. Inputs are mapped to segments directly)`) and does not request bus wires or splitters.
  - Every layer currently enforces `bitWidth === 1`: `COMPONENTS.md:11`, `crates/sim-core/src/types.rs:71` (`BitWidth::ONE`), `crates/sim-core/src/netlist.rs:310-325` (`UnsupportedBitWidth`), `crates/sim-wasm/src/dto.rs:247-287`, `web/src/core/schematic.ts:36,49`, `web/src/core/catalog.ts:26`, `web/src/worker/mockSimEngine.ts:96`.
  - `IPC_PROTOCOL.md:184` already wraps every pin in `NetlistPinBinding { bitWidth, nodes }`, so future $N$-bit bus expansion remains cleanly additive under `schemaVersion: 1` without invalidating discrete-pin components (`REQ-COMP-003`).

### 1.2 Strictly West Inputs / East Outputs & Label Anchor Compatibility (`COMPONENTS.md`, `ARCH-005`)
- **Ambiguity**: Multi-pin components (`seq_latch_8`, `seq_counter_8`, `arith_adder_8`) have auxiliary control/carry pins (`en`, `clk`, `rst`, `cin`, `cout`) that could be placed either on North/South edges or along the West/East edges.
- **Options Considered**:
  1. **Option A — Strictly West inputs (`localX = 0`) and East outputs (`localX = gridWidth`)** at integer `localY >= 1` (`1u` vertical pitch).
  2. **Option B — Multi-edge pins** (e.g., `cin`/`rst` on North edge, `cout`/`en` on South edge).
- **Decision**: **Option A** — all inputs strictly on West (`localX = 0`), all outputs strictly on East (`localX = gridWidth`), integer `localY >= 1`.
- **Rationale & References**:
  - Complies uniformly with `COMPONENTS.md:10` (`0°` rotation convention) and `web/src/core/catalog.ts:245-266` (`buildCustomIcDescriptor`).
  - `web/src/renderer/hitTest.ts:546-578` (`getComponentLabelAnchor`) anchors component labels and warning pills directly above the North edge (`minY - margin` at `0°`/`180°`) and to the East edge (`maxX + margin` at `90°`/`270°`); placing pins on North/South edges would collide with component labels and require vertical stub variants in `web/src/renderer/SchematicScene.ts:1292-1298`.
  - **Reconciled Footprints & Control Pin Spacing**:
    - `seq_latch_8` (`4×11`): `d0..d7 @(0,1..8)`, 1u spacer at `localY = 9`, `en @(0,10)`, `q0..q7 @(4,1..8)` (clean visual separation between the 8-bit data bus and `en`).
    - `seq_counter_8` (`4×9`): `clk @(0,3)`, `rst @(0,5)` centered vertically opposite `q0..q7 @(4,1..8)`.
    - `arith_adder_8` (`5×20`): `a0..a7 @(0,1..8)`, 1u spacer at `localY = 9`, `b0..b7 @(0,10..17)`, 1u spacer at `localY = 18`, `cin @(0,19)`; `sum0..sum7 @(5,6..13)`, 1u spacer at `localY = 14`, `cout @(5,15)` (outputs vertically centered across the two 8-bit operand groups while keeping strict `1u` grid alignment).

### 1.3 Palette Categories (`web/src/core/catalog.ts`, `PartsPalette.svelte`)
- **Ambiguity**: `web/src/core/catalog.ts:15-20` defines 5 `PaletteCategory` values (`'Logic Gates'`, `'Inputs & Sources'`, `'Indicators & Displays'`, `'Subcircuit Ports'`, `'Custom ICs'`), which lack dedicated categories for sequential and arithmetic parts.
- **Options Considered**:
  1. Fold flip-flops, latches, counters, and adders into `'Logic Gates'`.
  2. Add `'Flip-Flops & Sequential'` + `'Arithmetic'`.
  3. Add `'Sequential'` + `'Arithmetic'` (7 ordered groups).
- **Decision**: **Option 3** — 7 ordered `PaletteCategory` groups:
  1. `'Logic Gates'` (`COMP-001`–`COMP-006`)
  2. `'Sequential'` (`COMP-011`–`COMP-016`: `ff_d`, `ff_sr`, `ff_jk`, `ff_t`, `seq_latch_8`, `seq_counter_8`)
  3. `'Arithmetic'` (`COMP-017`: `arith_adder_8`)
  4. `'Inputs & Sources'` (`COMP-007`–`COMP-009`, `COMP-018`: `io_input_8`)
  5. `'Indicators & Displays'` (`COMP-010`, `COMP-019`: `io_7seg`, `COMP-020`: `io_color_led`, `COMP-021`: `io_scope_8`)
  6. `'Subcircuit Ports'` (`port_input`, `port_output`)
  7. `'Custom ICs'` (`custom_*`)
- **Rationale**: Keeps the left palette sidebar concise (`'Sequential'` avoids line-wrapping in the narrow palette rail) while cleanly separating combinational gates, sequential state elements, arithmetic blocks, sources, and displays.

---

## 2. Canonical Component Roster & Behavioral Decisions (`COMP-011`–`COMP-021`)

All pin coordinates `(localX, localY)` are at `0°` rotation. All combinational and sequential components obey a unified **1 simulation tick propagation delay (`REQ-SIM-004`)**, and undriven inputs default to `0` (`REQ-SIM-002`).

| `COMP-ID` | `typeId` | Display Name | Category | `W × H` | Inputs (`index: name @(x,y)`) | Outputs (`index: name @(x,y)`) | Params (`Wire` / `Visual-Only`) |
| :--- | :--- | :--- | :--- | :---: | :--- | :--- | :--- |
| **COMP-011** | `ff_d` | D Flip-Flop | Sequential | `3 × 3` | `[0]: d @(0,1)`, `[1]: clk @(0,2)` | `[0]: q @(3,1)`, `[1]: q_bar @(3,2)` | None |
| **COMP-012** | `ff_sr` | SR Flip-Flop | Sequential | `3 × 4` | `[0]: s @(0,1)`, `[1]: clk @(0,2)`, `[2]: r @(0,3)` | `[0]: q @(3,1)`, `[1]: q_bar @(3,3)` | None |
| **COMP-013** | `ff_jk` | JK Flip-Flop | Sequential | `3 × 4` | `[0]: j @(0,1)`, `[1]: clk @(0,2)`, `[2]: k @(0,3)` | `[0]: q @(3,1)`, `[1]: q_bar @(3,3)` | None |
| **COMP-014** | `ff_t` | T Flip-Flop | Sequential | `3 × 3` | `[0]: t @(0,1)`, `[1]: clk @(0,2)` | `[0]: q @(3,1)`, `[1]: q_bar @(3,2)` | None |
| **COMP-015** | `seq_latch_8` | 8-Bit Latch | Sequential | `4 × 11` | `[0..7]: d0..d7 @(0,1..8)`, `[8]: en @(0,10)` | `[0..7]: q0..q7 @(4,1..8)` | None |
| **COMP-016** | `seq_counter_8` | 8-Bit Counter | Sequential | `4 × 9` | `[0]: clk @(0,3)`, `[1]: rst @(0,5)` | `[0..7]: q0..q7 @(4,1..8)` | None |
| **COMP-017** | `arith_adder_8` | 8-Bit Adder | Arithmetic | `5 × 20` | `[0..7]: a0..a7 @(0,1..8)`, `[8..15]: b0..b7 @(0,10..17)`, `[16]: cin @(0,19)` | `[0..7]: sum0..sum7 @(5,6..13)`, `[8]: cout @(5,15)` | None |
| **COMP-018** | `io_input_8` | 8-Bit Input Config | Inputs & Sources | `5 × 9` | `[]` | `[0..7]: out0..out7 @(5,1..8)` | **Wire**: `value?: number` (`0..255`, default `0`)<br>**Visual**: `radix?: 'bin'\|'dec'\|'hex'` (default `'dec'`) |
| **COMP-019** | `io_7seg` | 7-Segment Display | Indicators & Displays | `5 × 9` | `[0..7]: a, b, c, d, e, f, g, dp @(0,1..8)` | `[]` | **Visual**: `color?: LedColor` (default `'red'`), `activeLow?: boolean` (default `false`) |
| **COMP-020** | `io_color_led` | 8-Bit Color LED | Indicators & Displays | `4 × 9` | `[0..7]: b0, b1, g0, g1, g2, r0, r1, r2 @(0,1..8)` | `[]` | None |
| **COMP-021** | `io_scope_8` | 8-Bit Scope | Indicators & Displays | `5 × 9` | `[0..7]: in0..in7 @(0,1..8)` | `[]` | **Visual**: `radix?: 'bin'\|'dec'\|'hex'` (default `'dec'`), `signed?: boolean` (default `false`) |

### 2.1 Common Flip-Flops (`COMP-011`–`COMP-014`: `ff_d`, `ff_sr`, `ff_jk`, `ff_t`)
- **Ambiguities**:
  1. Which flip-flop types to include (`"all types of common flip flops (jk set reset D at least)"` in `ORIGINAL_REQUEST.md:10`).
  2. Whether `ff_sr` is clocked or unclocked.
  3. Clock edge polarity (rising vs. falling vs. configurable).
  4. Behavior of `ff_sr` when `S=1, R=1` on a clock edge.
  5. Whether asynchronous `set`/`reset` pins are included in v1.
  6. Initial `Tick(0 -> 1)` power-on state of `Q` and `Q_bar`.
- **Options & Decisions**:
  - **Roster**: Include **`ff_t` (`COMP-014`)** alongside `ff_d`, `ff_sr`, `ff_jk` so all four canonical common flip-flops are available.
  - **SR Variant**: `ff_sr` is a **clocked rising-edge SR flip-flop** (`s, clk, r -> q, q_bar`), matching the clocked interface of `ff_d`/`ff_jk`/`ff_t`. Unclocked SR latches remain naturally constructible from cross-coupled `gate_nand`/`gate_nor` (`REQ-SIM-006`, `IPC_PROTOCOL.md §3.4.B`), and level-sensitive storage is covered by `seq_latch_8`.
  - **Clock Polarity & Async Pins**: Fixed **rising-edge (`prev_clk == Low && curr_clk == High`)**; async preset/clear pins are omitted in v1 to keep footprints compact (`3×3` / `3×4`) and pin semantics unambiguous.
  - **`ff_sr` `(S=1, R=1)` Conflict**: Considered (a) setting both `Q=0, Q_bar=0` or `1, 1`, (b) introducing an error/X state, or (c) **hold (`Q_next = Q`, `Q_bar = !Q`)**. Chose **(c) hold** because `REQ-SIM-001` enforces strict 2-state binary logic (`0 | 1`) and holding preserves the deterministic `Q_bar = !Q` complementary invariant without arbitrary reset/set bias.
  - **Power-On `Tick(0 -> 1)` Settling**: All nodes initialize to `0` at `Tick(0)` (`REQ-SIM-002`). Each flip-flop starts with `stored_q = Low`, `prev_clk = Low`, `out_q_current = Low`, `out_q_bar_current = Low`. `apply_netlist` enqueues all flip-flops for `Tick(0 -> 1)` so `q_bar` settles `0 -> 1` at `Tick(1)` (`Q = 0, Q_bar = 1`), consistent with `COMP-001` (`gate_not`), `COMP-003` (`gate_nand`), and `COMP-005` (`gate_nor`) (`IPC_PROTOCOL.md §3.4.A`).

### 2.2 8-Bit Latch (`COMP-015`: `seq_latch_8`)
- **Ambiguities**: Level-sensitive transparent D-latch vs. edge-triggered 8-bit register; presence of reset/output-enable pins.
- **Decision**: **Level-sensitive transparent 8-bit D-latch** (`d0..d7 @(0,1..8)`, `en @(0,10)` -> `q0..q7 @(4,1..8)`), no extra reset/OE pin in v1.
- **Behavior (`1 tick` propagation delay)**:
  - `en == High (1)` at evaluation tick `T`: captures `stored_value = d_byte` and drives `q0..q7` to `d0..d7` at `T + 1`.
  - `en == Low (0)` at evaluation tick `T`: holds `stored_value` and `q0..q7` unchanged regardless of `d0..d7` changes.
  - `ColdReset` / `Reset`: `stored_value = 0x00`, `out_current = 0x00`.
- **Rationale**: Directly fulfills `"an 8 bit latch"` in `ORIGINAL_REQUEST.md:10` and complements the edge-triggered flip-flops (`COMP-011`–`014`) with a true level-sensitive register block.

### 2.3 8-Bit Counter (`COMP-016`: `seq_counter_8`)
- **Ambiguities**: Asynchronous vs. synchronous reset, reset polarity (active-high vs. active-low), simultaneous `rst=1` + `clk` rising edge priority, and whether `en`/`cout`/`up_down` pins are needed.
- **Options Considered**:
  1. Minimal `clk` + active-high asynchronous `rst` (`q0..q7` outputs).
  2. Full counter with `en`, `load`, `up_down`, and `cout` ripple carry.
- **Decision**: **Option 1** — rising-edge `clk @(0,3)` (increments mod-256 via `wrapping_add(1)`), **asynchronous active-high `rst @(0,5)`** with priority over `clk`.
- **Exact Priority Rule (`1 tick` delay)**:
  - If `rst == High (1)` at evaluation tick `T`: `count_next = 0` (`0x00`), overriding any simultaneous `clk` rising edge at `T`, **and updating `prev_clk = curr_clk`** so releasing `rst` while `clk` stays `High` does not produce a spurious rising edge.
  - Else if `prev_clk == Low && curr_clk == High`: `count_next = count.wrapping_add(1)`.
  - Else: `count_next = count`.
- **Rationale**: Matches `ORIGINAL_REQUEST.md:10` (`"an 8 bit counter (with reset pin to restart)"`), avoids extra control pins that must be tied High just to count, and mirrors `io_led`/`io_7seg` active-high conventions (`1` = asserted).

### 2.4 8-Bit Adder (`COMP-017`: `arith_adder_8`)
- **Ambiguities**: Whether to include `cin` and `cout`, and propagation delay (`1 tick` vs. multi-tick ripple).
- **Decision**: Full 8-bit combinational adder (`a0..a7`, `b0..b7`, `cin` -> `sum0..sum7`, `cout`) with **1 simulation tick** propagation delay (`REQ-SIM-004`).
- **Behavior**: `total: u16 = (a_byte as u16) + (b_byte as u16) + (cin as u16)`; `sum = (total & 0xFF) as u8`, `cout = if total > 0xFF { High } else { Low }`. Unwired `cin` defaults to `0` (`REQ-SIM-002`).
- **Rationale**: Including `cin` and `cout` costs only 2 pins while enabling overflow detection and multi-byte chaining (`16-bit+` adders), and unwired `cin = 0` stays zero-friction for 8-bit addition.

### 2.5 8-Bit Input Config (`COMP-018`: `io_input_8`)
- **Ambiguities**:
  1. Which params cross the netlist wire boundary (`ARCH-003`) vs. visual-only metadata.
  2. Whether canvas `▲`/`▼` clicks clamp at `0..255` or wrap modulo-256, and whether they create Undo history entries (`REQ-EDIT-008`).
  3. How Inspector `value` edits interact with `Reset` and `LoadMode::PreserveState`.
- **Decision**:
  - **Params Split (`ARCH-003`)**:
    - Wire param (`IPC_PROTOCOL.md §3.1` `IoInput8Params`): `value?: number` (`0..255` integer, default `0`), validated into `ByteValue(u8)` in `sim-core` and serialized into `FlattenedNetlist`. Inspector edits to `value` dispatch `UpdateComponentPropsCommand` (creating an Undo entry).
    - Visual-only param: `radix?: 'bin' | 'dec' | 'hex'` (default `'dec'`), persisted in `web/src/storage/codec.ts` and **stripped** prior to netlist serialization (`ARCH-003`).
  - **Canvas `▲`/`▼` Arrows**: Wrap **modulo-256** (`255 + 1 -> 0`, `0 - 1 -> 255`), execute as **0-delay live simulation pokes** via `InputKind::ByteSet = 3` (`IPC-006`) without triggering netlist recompile or creating Undo entries (`REQ-EDIT-007`, `REQ-EDIT-008`), matching `io_button` and `io_switch` canvas actuation.
  - **`Reset` & `LoadMode::PreserveState` (`IPC_PROTOCOL.md §3.4`)**:
    - `ColdReset` / `Reset`: `current_value = default_value` (`params.value ?? 0`), `has_been_actuated = false`; outputs `out0..out7` driven immediately at `Tick(0)`.
    - `PreserveState` for matching `(ComponentId, IoInput8)`:
      - If `new_default_value != old.default_value` (Inspector `value` edit): updates both `default_value = new_default_value` and `current_value = new_default_value` immediately at `current_tick`, enqueueing downstream fanout for changed bits. (Unlike `io_switch`'s `defaultState` power-on parameter, `io_input_8`'s Inspector label is `Value` directly—so users expect editing `Value` in the Inspector to update the active output immediately.)
      - Else if `!old.has_been_actuated && current_tick == Tick(0)`: updates `current_value = new_default_value`.
      - Else (unrelated schematic edit): preserves `old.current_value` and `old.has_been_actuated` untouched.
  - **Multi-Zone Hit-Testing (`REQ-EDIT-007`)**: Extend `web/src/renderer/hitTest.ts:92-136` (`getInnerActuatorBounds`) to support multi-zone actuators (`getInnerActuatorZones` returning `ActuatorHitZone[]` tagged with `'button' | 'switch' | 'input8-inc' | 'input8-dec'`) so `▲` and `▼` zones inside `io_input_8` intercept pointer clicks cleanly without initiating drag/selection.

### 2.6 7-Segment Display (`COMP-019`: `io_7seg`)
- **Ambiguities**: Pin order (`a..g, dp`), color configurability, and active-high vs. common-anode active-low support.
- **Decision**:
  - **Pin Order**: `[0]: a`, `[1]: b`, `[2]: c`, `[3]: d`, `[4]: e`, `[5]: f`, `[6]: g`, `[7]: dp` (`@(0,1..8)`), `0` outputs (observational sink).
  - **Visual-Only Params (`ARCH-003`)**: `color?: LedColor` (default `'red'`, reusing `LED_COLOR_TOKENS` in `web/src/core/catalog.ts:61-66`) and `activeLow?: boolean` (default `false`; when `true`, segment lights on `0` instead of `1`, supporting common-anode wiring without external inverters). Both stripped before netlist serialization and persisted in `codec.ts`.
  - **Rendering (`ARCH-005`, `REQ-REND-003`)**: Pre-built segment `Graphics` + additive glow halo layers mutated exclusively via `.tint`/`.alpha`/`.visible` in `updateLiveSignals`.

### 2.7 8-Bit Color LED (`COMP-020`: `io_color_led`)
- **Ambiguities**: Which 8-bit color encoding to use (indexed palette vs. RGB332), exact channel bit order, 8-bit channel expansion formula, and `0x00` off-state appearance.
- **Options Considered**:
  1. Fixed 256-entry lookup palette (non-intuitive bit wiring).
  2. Standard **RGB332** (`[0..7]: b0, b1, g0, g1, g2, r0, r1, r2` LSB-first), where `R[7:5]`, `G[7:5]`, `B[1:0]` map cleanly to the upper/middle/lower pins.
- **Decision**: **Option 2 — Standard RGB332**:
  - `byte = (b0) | (b1 << 1) | (g0 << 2) | (g1 << 3) | (g2 << 4) | (r0 << 5) | (r1 << 6) | (r2 << 7)`
  - `r3 = (byte >>> 5) & 0x07` → `R8 = (r3 << 5) | (r3 << 2) | (r3 >>> 1)` (`[0, 36, 73, 109, 146, 182, 219, 255]`)
  - `g3 = (byte >>> 2) & 0x07` → `G8 = (g3 << 5) | (g3 << 2) | (g3 >>> 1)` (`[0, 36, 73, 109, 146, 182, 219, 255]`)
  - `b2 = byte & 0x03` → `B8 = b2 * 85` (`[0, 85, 170, 255]`)
  - `rgbHex = (R8 << 16) | (G8 << 8) | B8`
  - **Off-State (`byte === 0x00`)**: Lens `.tint = #1E2430` (dark unlit glass well), specular `.alpha = ledSpecularUnlit`, additive halo `.visible = false` (`alpha = 0`). When `byte > 0x00`, lens and halo `.tint = rgbHex` and halo `.visible = true` (`REQ-REND-003`).
- **Rationale**: Bit-replication reaches true full white (`0xFF -> #FFFFFF`), full primaries (`0xE0 -> #FF0000`, `0x1C -> #00FF00`, `0x03 -> #0000FF`), and smooth grays, while `#1E2430` keeps unlit LEDs legible against the dark CAD bezel.

### 2.8 8-Bit Scope (`COMP-021`: `io_scope_8`)
- **Ambiguities**: Display radix configuration, signed vs. unsigned decimal support, exact text formatting across `'bin' | 'dec' | 'hex'`, and `ARCH-005` `Pixi.Text` update strategy.
- **Decision**:
  - **Pins**: `[0..7]: in0..in7 @(0,1..8)` LSB-first, `0` outputs (observational sink).
  - **Visual-Only Params (`ARCH-003`)**: `radix?: 'bin' | 'dec' | 'hex'` (default `'dec'`), `signed?: boolean` (default `false`; applies two's-complement `-128..127` conversion when `radix === 'dec'`). Both stripped before netlist serialization and persisted in `codec.ts`.
  - **Text Formatting Contract** (shared formatting utility for `io_scope_8` and `io_input_8`):
    - `'bin'`: 8-char zero-padded binary string (`10101100`) paired with a `BIN` header badge (saves horizontal bezel width inside `5×9` vs. `0b` prefix).
    - `'dec'`: unsigned `0..255` (`172`) when `!signed`; signed two's-complement `byte >= 128 ? byte - 256 : byte` (`-84`) when `signed === true` (for `io_scope_8`).
    - `'hex'`: `'0x'` + 2-digit uppercase hex (`0xAC`).
  - **`ARCH-005` Dirty-Checked `Pixi.Text`**: Pre-allocate `Pixi.Text` once in `buildComponentEntry` (`SchematicScene.ts`) and track `lastDisplayedByte`, `lastDisplayedRadix`, and `lastDisplayedSigned`. Inside `updateLiveSignals`, format text and update `textObj.text` **only when** the byte value, radix, or signed flag changed—guaranteeing zero steady-frame string allocations or Canvas2D texture re-uploads.

---

## 3. IPC, SPSC Ring & Simulation Engine Architecture

### 3.1 `InputKind::ByteSet = 3` & `& 0xff` SPSC Slot Widening (`IPC-006`)
- **Ambiguity**: `ArenaProducer.tryWriteSlotToRing` (`web/src/worker/arena.ts:305`) already writes `(level & 0xff) | ((kind & 0xff) << 8)` into slot `+0x08`, whereas `ArenaConsumer.drainUpTo` (`arena.ts:416`) masks `(packed & 0x01) as LogicLevel`, `web/src/worker/protocol.ts:40-43` only defines `ButtonSet = 1` and `SwitchSet = 2`, and `WasmSimEngine::apply_input_poke` (`crates/sim-wasm/src/lib.rs:122-136`) rejects `level > 1`.
- **Options Considered**:
  1. Emit 8 separate 1-bit pin pokes over the SPSC ring per `io_input_8` click.
  2. Introduce `InputKind::ByteSet = 3` (`INPUT_KIND_BYTE_SET = 3`) and widen `ArenaConsumer.drainUpTo` to `packed & 0xff`.
- **Decision**: **Option 2**.
- **Rationale & References**:
  - `IPC_PROTOCOL.md §6.1` already reserves bits `0..7` of `+0x08` for the value payload and bits `8..15` for `inputKind`.
  - Delivering an 8-bit `ByteSet` in one 16-byte SPSC slot updates `out0..out7` atomically at `current_tick` (zero intermediate bit glitches, zero Undo history, single coalesced `pendingPokes` entry per `ComponentId`).
  - `WasmSimEngine::apply_input_poke(&mut self, component_id: u64, input_kind: u8, value: u8) -> bool` (`crates/sim-wasm/src/lib.rs:122`) keeps its exact `wasm-bindgen` ABI signature, dispatching `ButtonSet`/`SwitchSet` via `LogicLevel::from_u8(value)` and `ByteSet` via `ByteValue(value)`.

### 3.2 Multi-Output `ComponentKind` & Unified `EvalUnitRuntime` (`crates/sim-core/`)
- **Ambiguity**: `crates/sim-core/src/types.rs:411-424` defines `ComponentKind::output_node(self) -> Option<NodeId>`, and `crates/sim-core/src/engine.rs:73-77, 130-198` pairs `fanout: Vec<Vec<usize>>` with single-output `gates: Vec<GateRuntime>`, which cannot represent 2-output flip-flops (`q`, `q_bar`), 8-output latches/counters, or 9-output adders.
- **Decision**:
  1. **Domain Newtypes (`STYLE-RS-003`)**: Add `ByteValue(pub u8)` and `InputPayload { Bit(LogicLevel), Byte(ByteValue) }` in `crates/sim-core/src/types.rs`; replace `output_node` with fixed-size output iteration (`for_each_output_node`) so `ComponentKind` remains `Copy + Eq + Hash` with zero heap allocations and exhaustive matching (`STYLE-RS-005`).
  2. **Unified `EvalUnitRuntime` (`crates/sim-core/src/engine.rs`)**: Replace `gates: Vec<GateRuntime>` with `eval_units: Vec<EvalUnitRuntime>` (`Gate`, `FlipFlop`, `Latch8`, `Counter8`, `Adder8`) sharing `fanout: Vec<Vec<usize>>`, `current_queue`, `next_queue`, and `scheduled_epoch` $O(1)$ event deduplication (`REQ-SIM-005`).
  3. **4-Phase Multi-Output Commit**: Phase 1 reads tick-`T` `node_states` (and unit state) and buffers multi-node + register updates; Phase 4 commits `node_states`, updates internal registers (`stored_q`, `prev_clk`, `stored_value`, `count`, `current_*`), and calls `enqueue_fanout` for **each individual output `NodeId` whose `LogicLevel` changed**.

### 3.3 `clear_idle_queue()` & `MockSimEngine::hasPendingGateChange()` Clock-Edge Guard (`REQ-SIM-008`)
- **Ambiguity**: `SimEngine::clear_idle_queue` (`crates/sim-core/src/engine.rs:539-554`) and `MockSimEngine::hasPendingGateChange` (`web/src/worker/mockSimEngine.ts:640-647`) fast-forward across idle ticks to `min_ticks_until_clock_edge()` whenever queued components would not change their output nodes.
- **Critical Concurrency/Correctness Hazard**: On a falling clock edge (`1 -> 0`) into a flip-flop (`ff_*`) or counter (`seq_counter_8`), outputs do **not** change—only `prev_clk` transitions `High -> Low`. If `clear_idle_queue()` cleared `current_queue` without executing that tick, `prev_clk` would stay `High`, causing the subsequent rising edge (`0 -> 1`) to be missed completely.
- **Decision**: Both `EvalUnitRuntime::needs_tick_work(&self, node_states: &[LogicLevel]) -> bool` (`sim-core`) and `MockSimEngine::hasPendingGateChange()` (`mockSimEngine.ts`) **MUST** return `true` when **any** output would change **OR** (for `FlipFlop` and `Counter8`) when `read_node(clk) != prev_clk`. Thus a falling clock edge consumes 1 tick to update `prev_clk = Low` before $O(1)$ idle jumping resumes.

### 3.4 `LoadMode::PreserveState` Migration & `MockSimEngine` Parity (`REQ-SIM-011`)
- **Decision**:
  - `PreserveState` (`crates/sim-core/src/engine.rs` & `web/src/worker/mockSimEngine.ts`) migrates state strictly by `(ComponentId, ComponentKindId)`:
    - `ff_*`: restores `(stored_q, prev_clk, out_q_current, out_q_bar_current)` and writes `out_q_current`/`out_q_bar_current` onto the new output `NodeId`s.
    - `seq_latch_8`: restores `(stored_value, out_current)` and writes bits onto `q0..q7`.
    - `seq_counter_8`: restores `(count, prev_clk, out_current)` and writes bits onto `q0..q7`.
    - `arith_adder_8`: restores `(current_sum, current_cout)` and writes onto `sum0..sum7, cout`.
    - `io_input_8`: applies §2.5 `value` live-edit rule.
  - After restoring outputs onto `node_states`, `apply_netlist` scans `eval_units` and schedules any unit with `needs_tick_work(&node_states) == true` into `current_queue` for `current_tick + 1`.
  - `web/src/worker/mockSimEngine.ts` mirrors all 11 `PIN_SIGNATURES`, `io_input_8.params.value` validation, `INPUT_KIND_BYTE_SET = 3`, `prevClk` tracking, `hasPendingGateChange()` guard, and `PreserveState` rules so `'degraded-mock'` / `MockSimBackend` stay 100% equivalent to `sim-core` (verified via differential Vitest suites against `sim_wasm_bg.wasm`).

---

## 4. Verification & Compatibility Notes

- **Spec / Status Parity**: `IPC_PROTOCOL.md` retains all existing `IPC-001`–`IPC-007` identifiers cleanly and aligns with `COMPONENTS.md` `COMP-001`–`COMP-021` for `.agents/skills/pm/scripts/audit-status.sh` parity.
- **Deferred Scope**: Multi-bit bus wires/splitters (`bitWidth > 1`), asynchronous preset/clear pins on flip-flops, and bidirectional/tristate pins remain out of scope for `schemaVersion: 1` (`REQ-NET-003`, `REQ-SIM-001`).
