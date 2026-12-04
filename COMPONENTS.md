# Component Library Specification (`COMPONENTS.md`)

**Document Status**: Active Specification (`COMP-001`–`COMP-047`, plus Non-Simulation Schematic Annotations & Net Tunnels)  
**Companion Specifications**:
- [REQUIREMENTS.md](file:///home/agy/projects/circuits/REQUIREMENTS.md) — Normative functional requirements (`REQ-*`)
- [ARCHITECTURE.md](file:///home/agy/projects/circuits/ARCHITECTURE.md) — System architecture & `SharedArrayBuffer` IPC (`ARCH-*`, `IPC-*`)

**Conventions**:
- Every supported built-in component has a permanent requirement ID (`COMP-NNN`) for implementation and test tracking, and a unique `snake_case` **Code Identifier (`typeId`)** shared across TypeScript schemas, serialized project JSON, and the Rust/Wasm netlist compiler.
- Built-in Palette Categories (`10` ordered groups) are `'Logic Gates'`, `'Multiplexers'` (also hosting binary decoders `dec_2to4` / `dec_3to8`), `'Sequential'`, `'Memory'`, `'Arithmetic'`, `'Inputs & Sources'`, `'Indicators & Displays'`, `'Subcircuit Ports'` (also hosting `anno_tunnel`), `'Annotations'`, and `'Custom ICs'`.
- Pin positions and visual orientations are described at default rotation (`0°`), where inputs enter on the **West (left)** edge (`localX = 0`) and outputs exit on the **East (right)** edge (`localX = gridWidth`). All components support `0°`, `90°`, `180°`, and `270°` rotation (**REQ-EDIT-003**) and the common `label: string` property (**REQ-COMP-004**); only component-specific properties are listed under **Configurable Properties** below.
- **Corner HUD Pinning (`pinned?: boolean`, default `false`)**: Strictly the 10 eligible interactive/display `io_*` primitives (**COMP-007** `io_button`, **COMP-008** `io_switch`, **COMP-010** `io_led`, **COMP-018** `io_input_8`, **COMP-019** `io_7seg`, **COMP-020** `io_color_led`, **COMP-021** `io_scope_8`, **COMP-034** `io_ascii_display`, **COMP-036** `io_dot_matrix_16`, **COMP-046** `io_ascii_input`) expose `pinned?: boolean` (**REQ-REND-006**, omitted on serialize when `false`, stripped prior to `FlattenedNetlist` per **ARCH-003**). When `true` and the global `Pinned` toggle (`pinnedEnabled`) is ON, the schematic component remains in place on the canvas with its wires intact while a synchronized upright (`0°`) `100%`-scale PiP card of its main display/actuator body renders inside the top-right `pinnedHudLayer` across `1%–400%` zoom (`16px` label reserve below labeled cards, omitted wires and pin stubs). **COMP-009** (`io_clock`), **COMP-047** (`io_const_1`), and all non-IO/port/memory/annotation/tunnel/custom types exclude `pinned`.
- All pins in v1 have `bitWidth = 1` (**REQ-NET-003**), carrying binary values `0` or `1` (**REQ-SIM-001**), with undriven inputs defaulting to `0` (**REQ-SIM-002**). Multi-bit ports (`COMP-015`–`COMP-046`) expose discrete 1-bit pins indexed **LSB-first** from top (`bit 0` at lowest `localY`, e.g., `localY = 1`) to bottom (`bit N-1`) at `0°` rotation.

---

## Component Summary Index

| Req ID | Code Identifier (`typeId`) | Name | Category | Inputs | Outputs | Stateful? |
| :--- | :--- | :--- | :--- | :---: | :---: | :---: |
| **COMP-001** | `gate_not` | NOT Gate (Inverter) | Logic Gates | 1 (`in`) | 1 (`out`) | No |
| **COMP-002** | `gate_and` | AND Gate | Logic Gates | 2 (`a`, `b`) | 1 (`out`) | No |
| **COMP-003** | `gate_nand` | NAND Gate | Logic Gates | 2 (`a`, `b`) | 1 (`out`) | No |
| **COMP-004** | `gate_or` | OR Gate | Logic Gates | 2 (`a`, `b`) | 1 (`out`) | No |
| **COMP-005** | `gate_nor` | NOR Gate | Logic Gates | 2 (`a`, `b`) | 1 (`out`) | No |
| **COMP-006** | `gate_xor` | XOR Gate | Logic Gates | 2 (`a`, `b`) | 1 (`out`) | No |
| **COMP-007** | `io_button` | Momentary Push-Button | Inputs & Sources | 0 | 1 (`out`) | Interactive |
| **COMP-008** | `io_switch` | Toggle Switch | Inputs & Sources | 0 | 1 (`out`) | Interactive |
| **COMP-009** | `io_clock` | Clock Source | Inputs & Sources | 0 | 1 (`out`) | Engine-Timed |
| **COMP-010** | `io_led` | Single-Color LED | Indicators & Displays | 1 (`in`) | 0 | No |
| **COMP-011** | `ff_d` | D Flip-Flop | Sequential | 2 (`d`, `clk`) | 2 (`q`, `q_bar`) | Clocked (`0→1` edge) |
| **COMP-012** | `ff_sr` | SR Flip-Flop | Sequential | 3 (`s`, `clk`, `r`) | 2 (`q`, `q_bar`) | Clocked (`0→1` edge) |
| **COMP-013** | `ff_jk` | JK Flip-Flop | Sequential | 3 (`j`, `clk`, `k`) | 2 (`q`, `q_bar`) | Clocked (`0→1` edge) |
| **COMP-014** | `ff_t` | T Flip-Flop | Sequential | 2 (`t`, `clk`) | 2 (`q`, `q_bar`) | Clocked (`0→1` edge) |
| **COMP-015** | `seq_latch_8` | 8-Bit Latch | Sequential | 9 (`d0..d7`, `en`) | 8 (`q0..q7`) | Level-Sensitive (`en == 1`) |
| **COMP-016** | `seq_counter_8` | 8-Bit Counter | Sequential | 2 (`clk`, `rst`) | 8 (`q0..q7`) | Clocked (`0→1`) + Async `rst` |
| **COMP-017** | `arith_adder_8` | 8-Bit Adder | Arithmetic | 17 (`a0..a7`, `b0..b7`, `cin`) | 9 (`sum0..sum7`, `cout`) | No |
| **COMP-018** | `io_input_8` | 8-Bit Input Config | Inputs & Sources | 0 | 8 (`out0..out7`) | Interactive (Byte) |
| **COMP-019** | `io_7seg` | 7-Segment Display | Indicators & Displays | 8 (`a`, `b`, `c`, `d`, `e`, `f`, `g`, `dp`) | 0 | No |
| **COMP-020** | `io_color_led` | 8-Bit Color LED | Indicators & Displays | 8 (`b0`, `b1`, `g0`, `g1`, `g2`, `r0`, `r1`, `r2`) | 0 | No |
| **COMP-021** | `io_scope_8` | 8-Bit Scope | Indicators & Displays | 8 (`in0..in7`) | 0 | No |
| **COMP-022** | `seq_roll_latch_8` | Rolling 8-Bit Latch | Sequential | 14 (`d0..d7`, `load`, `dir`, `cin`, `thru_c`, `clk`, `rst`) | 9 (`q0..q7`, `cout`) | Clocked (`0→1`) + Async `rst` |
| **COMP-023** | `mux_2to1_1` | 2:1 MUX (1-Bit) | Multiplexers | 3 (`a`, `b`, `sel`) | 1 (`out`) | No |
| **COMP-024** | `mux_2to1_4` | 2:1 MUX (4-Bit) | Multiplexers | 9 (`a0..a3`, `b0..b3`, `sel`) | 4 (`out0..out3`) | No |
| **COMP-025** | `mux_2to1_8` | 2:1 MUX (8-Bit) | Multiplexers | 17 (`a0..a7`, `b0..b7`, `sel`) | 8 (`out0..out7`) | No |
| **COMP-026** | `mux_4to1_1` | 4:1 MUX (1-Bit) | Multiplexers | 6 (`a`, `b`, `c`, `d`, `sel0`, `sel1`) | 1 (`out`) | No |
| **COMP-027** | `mux_4to1_4` | 4:1 MUX (4-Bit) | Multiplexers | 18 (`a0..a3`, `b0..b3`, `c0..c3`, `d0..d3`, `sel0`, `sel1`) | 4 (`out0..out3`) | No |
| **COMP-028** | `gate_and_4` | 4-Input AND Gate | Logic Gates | 4 (`in0..in3`) | 1 (`out`) | No |
| **COMP-029** | `gate_and_8` | 8-Input AND Gate | Logic Gates | 8 (`in0..in7`) | 1 (`out`) | No |
| **COMP-030** | `gate_nor_4` | 4-Input NOR Gate | Logic Gates | 4 (`in0..in3`) | 1 (`out`) | No |
| **COMP-031** | `gate_nor_8` | 8-Input NOR Gate | Logic Gates | 8 (`in0..in7`) | 1 (`out`) | No |
| **COMP-032** | `gate_xnor` | XNOR Gate | Logic Gates | 2 (`a`, `b`) | 1 (`out`) | No |
| **COMP-033** | `arith_alu_8` | 8-Bit ALU | Arithmetic | 19 (`a0..a7`, `b0..b7`, `op0..op2`) | 12 (`out0..out7`, `zero`, `carry`, `neg`, `ovf`) | No |
| **COMP-034** | `io_ascii_display` | ASCII Rolling Display | Indicators & Displays | 10 (`d0..d7`, `clk`, `rst`) | 0 | Clocked (`0→1`) + Async `rst` (25B VRAM) |
| **COMP-035** | `mem_rw_64k` | 64 KiB R/W Memory | Memory | 26 (`a0..a15`, `din0..din7`, `rw`, `clk`) | 8 (`dout0..dout7`) | Clocked Write (`0→1`) / Comb. Read 64 KiB RAM/ROM |
| **COMP-036** | `io_dot_matrix_16` | 16×16 Dot Matrix | Indicators & Displays | 11 (`a0..a7`, `val`, `clk`, `rst`) | 0 | Clocked (`0→1`) + Async `rst` (256B VRAM) |
| **COMP-037** | `seq_reg_8` | 8-Bit Register | Sequential | 11 (`d0..d7`, `we`, `clk`, `rst`) | 8 (`q0..q7`) | Clocked (`0→1`) + Async `rst` |
| **COMP-038** | `seq_reg_4` | 4-Bit Register | Sequential | 7 (`d0..d3`, `we`, `clk`, `rst`) | 4 (`q0..q3`) | Clocked (`0→1`) + Async `rst` |
| **COMP-039** | `seq_pc_8` | 8-Bit Program Counter | Sequential | 12 (`d0..d7`, `load`, `inc`, `clk`, `rst`) | 9 (`q0..q7`, `cout`) | Clocked (`0→1`) + Async `rst` |
| **COMP-040** | `seq_regfile_4x8` | 4x8 Register File | Sequential | 17 (`din0..din7`, `wa0..wa1`, `we`, `ra0..ra1`, `rb0..rb1`, `clk`, `rst`) | 16 (`qa0..qa7`, `qb0..qb7`) | Clocked Write (`0→1`) / Comb. Read + Async `rst` |
| **COMP-041** | `seq_ring_4` | 4-Phase Ring Counter | Sequential | 3 (`clk`, `halt`, `rst`) | 4 (`t0..t3`) | Clocked (`0→1`) + Async `rst` |
| **COMP-042** | `dec_2to4` | 2:4 Decoder | Multiplexers | 3 (`sel0`, `sel1`, `en`) | 4 (`y0..y3`) | No |
| **COMP-043** | `dec_3to8` | 3:8 Decoder | Multiplexers | 4 (`sel0..sel2`, `en`) | 8 (`y0..y7`) | No |
| **COMP-044** | `mux_4to1_8` | 4:1 MUX (8-Bit) | Multiplexers | 34 (`a0..a7`, `b0..b7`, `c0..c7`, `d0..d7`, `sel0`, `sel1`) | 8 (`out0..out7`) | No |
| **COMP-045** | `mux_8to1_1` | 8:1 MUX (1-Bit) | Multiplexers | 11 (`in0..in7`, `sel0..sel2`) | 1 (`out`) | No |
| **COMP-046** | `io_ascii_input` | ASCII Key Input | Inputs & Sources | 0 | 8 (`out0..out7`) | Interactive (ASCII Byte) |
| **COMP-047** | `io_const_1` | Constant HIGH (1) | Inputs & Sources | 0 | 1 (`out`) | No (Constant `1`) |

---

## 1. Combinational Logic Gates

### COMP-001: NOT Gate (Inverter)
- **Code Identifier (`typeId`)**: `gate_not`
- **Visual Style**:
  - Standard IEEE/ANSI inverter symbol: an equilateral/isosceles triangle pointing East with a circular inversion bubble at its apex, drawn with crisp vector strokes over a dark/subtle component fill.
  - Grid footprint: `2 × 2` grid units; input pin stub centered on West edge, output pin stub extending from the East inversion bubble.
- **Inputs & Outputs**:
  - **Inputs**: `in` (index `0`, West, 1-bit)
  - **Outputs**: `out` (index `0`, East, 1-bit)
- **Internal Signal Behavior**:
  - Boolean equation: $\text{out} = \neg \text{in}$ (`0 → 1`, `1 → 0`).
  - Propagation delay: `1 simulation tick` (**REQ-SIM-004**). Initial netlist load schedules an evaluation on tick `0 → 1` so `out` settles to `1` when `in == 0`.
- **Configurable Properties**: None.

---

### COMP-002: AND Gate
- **Code Identifier (`typeId`)**: `gate_and`
- **Visual Style**:
  - Standard IEEE/ANSI D-shaped AND symbol: flat vertical West backplate transitioning into a semicircular East nose.
  - Grid footprint: `3 × 2` grid units; two symmetric input pin stubs on the West edge (top `a`, bottom `b`), single output stub centered on the East nose.
- **Inputs & Outputs**:
  - **Inputs**: `a` (index `0`, West-top, 1-bit), `b` (index `1`, West-bottom, 1-bit)
  - **Outputs**: `out` (index `0`, East, 1-bit)
- **Internal Signal Behavior**:
  - Boolean equation: $\text{out} = a \land b$.
  - Truth table: `out = 1` if and only if `a == 1` and `b == 1`; otherwise `0`.
  - Propagation delay: `1 simulation tick`. Power-on / Reset output: `0`.
- **Configurable Properties**: None.

---

### COMP-003: NAND Gate
- **Code Identifier (`typeId`)**: `gate_nand`
- **Visual Style**:
  - Standard IEEE/ANSI D-shaped AND body (**COMP-002**) with a circular inversion bubble on the East output apex.
  - Grid footprint: `3 × 2` grid units.
- **Inputs & Outputs**:
  - **Inputs**: `a` (index `0`, West-top, 1-bit), `b` (index `1`, West-bottom, 1-bit)
  - **Outputs**: `out` (index `0`, East, 1-bit)
- **Internal Signal Behavior**:
  - Boolean equation: $\text{out} = \neg(a \land b)$.
  - Truth table: `out = 0` if and only if `a == 1` and `b == 1`; otherwise `1`.
  - Propagation delay: `1 simulation tick` (supports cross-coupled SR latches naturally per **REQ-SIM-006**).
- **Configurable Properties**: None.

---

### COMP-004: OR Gate
- **Code Identifier (`typeId`)**: `gate_or`
- **Visual Style**:
  - Standard IEEE/ANSI curved shield OR symbol: concave curved West input arc meeting at a pointed East ogive apex.
  - Grid footprint: `3 × 2` grid units; two symmetric input pin stubs on West arc (`a`, `b`), single output stub at East apex.
- **Inputs & Outputs**:
  - **Inputs**: `a` (index `0`, West-top, 1-bit), `b` (index `1`, West-bottom, 1-bit)
  - **Outputs**: `out` (index `0`, East, 1-bit)
- **Internal Signal Behavior**:
  - Boolean equation: $\text{out} = a \lor b$.
  - Truth table: `out = 0` if and only if `a == 0` and `b == 0`; otherwise `1`.
  - Propagation delay: `1 simulation tick`. Power-on / Reset output: `0`.
- **Configurable Properties**: None.

---

### COMP-005: NOR Gate
- **Code Identifier (`typeId`)**: `gate_nor`
- **Visual Style**:
  - Standard IEEE/ANSI curved OR body (**COMP-004**) with a circular inversion bubble at the East output apex.
  - Grid footprint: `3 × 2` grid units.
- **Inputs & Outputs**:
  - **Inputs**: `a` (index `0`, West-top, 1-bit), `b` (index `1`, West-bottom, 1-bit)
  - **Outputs**: `out` (index `0`, East, 1-bit)
- **Internal Signal Behavior**:
  - Boolean equation: $\text{out} = \neg(a \lor b)$.
  - Truth table: `out = 1` if and only if `a == 0` and `b == 0`; otherwise `0`.
  - Propagation delay: `1 simulation tick` (supports cross-coupled NOR latches naturally per **REQ-SIM-006**).
- **Configurable Properties**: None.

---

### COMP-006: XOR Gate
- **Code Identifier (`typeId`)**: `gate_xor`
- **Visual Style**:
  - Standard IEEE/ANSI XOR symbol: curved OR body (**COMP-004**) preceded on the West side by a parallel secondary concave input arc separated by a narrow gap.
  - Grid footprint: `3 × 2` grid units; input pin stubs attach cleanly to the outer West arc.
- **Inputs & Outputs**:
  - **Inputs**: `a` (index `0`, West-top, 1-bit), `b` (index `1`, West-bottom, 1-bit)
  - **Outputs**: `out` (index `0`, East, 1-bit)
- **Internal Signal Behavior**:
  - Boolean equation: $\text{out} = a \oplus b$.
  - Truth table: `out = 1` when `a != b`; `out = 0` when `a == b`.
  - Propagation delay: `1 simulation tick`. Power-on / Reset output: `0`.
- **Configurable Properties**: None.

---

### COMP-028: 4-Input AND Gate
- **Code Identifier (`typeId`)**: `gate_and_4`
- **Visual Style**:
  - Tall IEEE/ANSI D-shaped AND symbol with flat vertical West backplate, direct horizontal input stubs at `(0, 1..4)` (zero vertical-bus collision), and curved East nose to `out`.
  - Grid footprint: `3 × 5` grid units.
- **Inputs & Outputs**:
  - **Inputs**: `in0`..`in3` (indices `0..3`, West at `(0, 1)`..`(0, 4)`, 1-bit each)
  - **Outputs**: `out` (index `0`, East at `(3, 2)`, 1-bit)
- **Internal Signal Behavior**:
  - Boolean equation: $\text{out} = \bigwedge_{i=0}^{3} \text{in}_i$ (`1` iff all 4 inputs are `1`; otherwise `0`).
  - Undriven inputs default to `0` (**REQ-SIM-002**). Propagation delay: `1 simulation tick` (**REQ-SIM-004**). Power-on / Reset output: `0`.
- **Configurable Properties**: None.

---

### COMP-029: 8-Input AND Gate
- **Code Identifier (`typeId`)**: `gate_and_8`
- **Visual Style**:
  - Tall IEEE/ANSI D-shaped AND symbol with flat vertical West backplate, direct horizontal input stubs at `(0, 1..8)` (aligning 1-to-1 with 8-bit outputs such as `mem_rw_64k.dout0..7` for `0xFF` decoding), and curved East nose to `out`.
  - Grid footprint: `3 × 9` grid units.
- **Inputs & Outputs**:
  - **Inputs**: `in0`..`in7` (indices `0..7`, West at `(0, 1)`..`(0, 8)`, 1-bit each)
  - **Outputs**: `out` (index `0`, East at `(3, 4)`, 1-bit)
- **Internal Signal Behavior**:
  - Boolean equation: $\text{out} = \bigwedge_{i=0}^{7} \text{in}_i$ (`1` iff all 8 inputs are `1`, i.e., `0xFF`; otherwise `0`).
  - Undriven inputs default to `0` (**REQ-SIM-002**). Propagation delay: `1 simulation tick` (**REQ-SIM-004**). Power-on / Reset output: `0`.
- **Configurable Properties**: None.

---

### COMP-030: 4-Input NOR Gate
- **Code Identifier (`typeId`)**: `gate_nor_4`
- **Visual Style**:
  - Tall IEEE/ANSI curved OR shield with direct horizontal input stubs at `(0, 1..4)` and a circular East inversion bubble (`r = 4.5px`) before `out`.
  - Grid footprint: `3 × 5` grid units.
- **Inputs & Outputs**:
  - **Inputs**: `in0`..`in3` (indices `0..3`, West at `(0, 1)`..`(0, 4)`, 1-bit each)
  - **Outputs**: `out` (index `0`, East at `(3, 2)`, 1-bit)
- **Internal Signal Behavior**:
  - Boolean equation: $\text{out} = \neg \bigvee_{i=0}^{3} \text{in}_i$ (`1` iff all 4 inputs are `0`; otherwise `0`).
  - Propagation delay: `1 simulation tick` (**REQ-SIM-004**). Initial netlist load schedules an evaluation on tick `0 → 1` so `out` settles `0 → 1` when all inputs are `0`.
- **Configurable Properties**: None.

---

### COMP-031: 8-Input NOR Gate
- **Code Identifier (`typeId`)**: `gate_nor_8`
- **Visual Style**:
  - Tall IEEE/ANSI curved OR shield with direct horizontal input stubs at `(0, 1..8)` (zero-flag / `0x00` detector) and a circular East inversion bubble (`r = 4.5px`) before `out`.
  - Grid footprint: `3 × 9` grid units.
- **Inputs & Outputs**:
  - **Inputs**: `in0`..`in7` (indices `0..7`, West at `(0, 1)`..`(0, 8)`, 1-bit each)
  - **Outputs**: `out` (index `0`, East at `(3, 4)`, 1-bit)
- **Internal Signal Behavior**:
  - Boolean equation: $\text{out} = \neg \bigvee_{i=0}^{7} \text{in}_i$ (`1` iff all 8 inputs are `0`, i.e., `0x00`; otherwise `0`).
  - Propagation delay: `1 simulation tick` (**REQ-SIM-004**). Initial netlist load schedules an evaluation on tick `0 → 1` so `out` settles `0 → 1` when all inputs are `0`.
- **Configurable Properties**: None.

---

### COMP-032: XNOR Gate
- **Code Identifier (`typeId`)**: `gate_xnor`
- **Visual Style**:
  - Standard IEEE/ANSI XOR body (**COMP-006**) with stepped West lead-ins at `(0, 0)` and `(0, 2)`, dual concave West input arc, and a circular East inversion bubble (`r = 4.5px`) before `out`.
  - Grid footprint: `3 × 2` grid units.
- **Inputs & Outputs**:
  - **Inputs**: `a` (index `0`, West-top at `(0, 0)`, 1-bit), `b` (index `1`, West-bottom at `(0, 2)`, 1-bit)
  - **Outputs**: `out` (index `0`, East at `(3, 1)`, 1-bit)
- **Internal Signal Behavior**:
  - Boolean equation: $\text{out} = \neg(a \oplus b)$ (`1` iff `a == b`; `0` iff `a != b`).
  - Propagation delay: `1 simulation tick` (**REQ-SIM-004**). Initial netlist load schedules an evaluation on tick `0 → 1` so `out` settles `0 → 1` when `a == 0` and `b == 0`.
- **Configurable Properties**: None.

---

## 2. Interactive Inputs & Clock Sources

### COMP-007: Momentary Push-Button
- **Code Identifier (`typeId`)**: `io_button`
- **Visual Style**:
  - Square tactile PCB push-button housing (outer frame = selection/drag hit-zone per **REQ-EDIT-007**) containing a centered circular plunger cap (inner actuator = live press hit-zone).
  - Unpressed plunger renders raised with a subtle highlight ring; while pressed (`1`), the plunger visually depresses and illuminates with a high-state accent ring.
  - Grid footprint: `2 × 2` grid units; output pin stub centered on East edge.
- **Inputs & Outputs**:
  - **Inputs**: None
  - **Outputs**: `out` (index `0`, East, 1-bit)
- **Internal Signal Behavior**:
  - Default / unpressed output: `0`.
  - On `pointerdown` inside the inner plunger hit-zone: enqueues `state = 1` into the `SharedArrayBuffer` `Atomics` input ring buffer (**IPC-006** in [ARCHITECTURE.md](file:///home/agy/projects/circuits/ARCHITECTURE.md)), driving `out = 1` on the next processed tick.
  - On `pointerup`, `pointercancel`, or window blur: enqueues `state = 0`, returning `out = 0`.
  - On simulation **Reset**: resets `out = 0` (unless physically held down).
- **Configurable Properties**:
  - `pinned?: boolean` (default `false`) — when `true` and global `Pinned` is ON, mirrors the push-button plunger body upright at `100%` screen scale inside the top-right corner Pinned HUD across `1%–400%` zoom while keeping the schematic component in place on the canvas (**REQ-REND-006**).

---

### COMP-008: Toggle Switch
- **Code Identifier (`typeId`)**: `io_switch`
- **Visual Style**:
  - Rectangular switch housing (outer frame = selection/drag hit-zone per **REQ-EDIT-007**) with an inner pill-shaped toggle rocker/lever (`0` / `1` badge) as the live actuator hit-zone.
  - In state `0`, lever sits in the Off/West position with dim indicator; in state `1`, lever snaps to the On/East position with bright high-state tint.
  - Grid footprint: `2 × 2` grid units; output pin stub centered on East edge.
- **Inputs & Outputs**:
  - **Inputs**: None
  - **Outputs**: `out` (index `0`, East, 1-bit)
- **Internal Signal Behavior**:
  - Clicking the inner actuator flips stored switch state (`0 → 1` or `1 → 0`) and pushes the new value into the `Atomics` input ring buffer (**IPC-006** in [ARCHITECTURE.md](file:///home/agy/projects/circuits/ARCHITECTURE.md)).
  - State persists across live schematic edits (**REQ-SIM-011**).
  - On simulation **Reset**: restores `out` to `defaultState` (default `0`).
- **Configurable Properties**:
  - `defaultState`: `0 | 1` (default `0`) — state assumed on initial load or simulation Reset.
  - `pinned?: boolean` (default `false`) — when `true` and global `Pinned` is ON, mirrors the switch rocker body upright at `100%` screen scale inside the top-right corner Pinned HUD across `1%–400%` zoom while keeping the schematic component in place on the canvas (**REQ-REND-006**).

---

### COMP-009: Clock Source
- **Code Identifier (`typeId`)**: `io_clock`
- **Visual Style**:
  - Square oscillator block framing a crisp square-wave glyph (`⎍`) that pulses/tints between low and high state colors in sync with its live output, plus a small subtitle badge showing its configured period/frequency.
  - Grid footprint: `2 × 2` grid units; output pin stub centered on East edge.
- **Inputs & Outputs**:
  - **Inputs**: None
  - **Outputs**: `out` (index `0`, East, 1-bit)
- **Internal Signal Behavior**:
  - Scheduled natively inside the Rust simulation engine (**REQ-SIM-007**).
  - Starts at `out = 0` on tick `0` (and after **Reset**).
  - Toggles `out` (`0 → 1`, `1 → 0`) every `halfPeriodTicks` simulation ticks (`period = 2 × halfPeriodTicks`, 50% duty cycle).
  - Supports **Step Next Clock Edge** (**REQ-SIM-010**) and $O(1)$ idle fast-forwarding (**REQ-SIM-008**).
  - Internal phase/next-edge counter is preserved across live schematic edits via `ComponentId` (**REQ-SIM-011**).
- **Configurable Properties**:
  - `halfPeriodTicks`: `integer >= 1` (default `10` ticks, i.e., full period = `20` gate-delay ticks). *(UI inspector **MAY** also display the effective Hz equivalent based on the active target tick rate, or allow entering target Hz which maps to `halfPeriodTicks`.)*

---

### COMP-018: 8-Bit Input Config
- **Code Identifier (`typeId`)**: `io_input_8`
- **Visual Style**:
  - Rectangular byte-input housing (outer frame = selection/drag hit-zone per **REQ-EDIT-007**) containing a centered digital readout, radix badge (`BIN` / `DEC` / `HEX`), and two separate clickable inner actuator buttons: top **`▲`** (increment) and bottom **`▼`** (decrement).
  - Readout text texture is dirty-checked and updated only when the formatted display string changes (**REQ-REND-001**).
  - Grid footprint: `5 × 9` grid units; 8 East output pin stubs `out0..out7` at `(5, 1..8)`.
- **Inputs & Outputs**:
  - **Inputs**: None
  - **Outputs**: `out0`..`out7` (indices `0..7`, East at `(5, 1)`..`(5, 8)`, 1-bit each, LSB-first: `out[i] = (value >> i) & 1`)
- **Internal Signal Behavior**:
  - Initial load & simulation **Reset**: initializes live byte to `value` (default `0`).
  - Clicking canvas **`▲`** increments `(live + 1) & 0xFF` (wrapping `255 → 0`) and clicking **`▼`** decrements `(live + 255) & 0xFF` (wrapping `0 → 255`), pushing an atomic `ByteSet` event into the `SharedArrayBuffer` `Atomics` input ring buffer (**IPC-006** in [ARCHITECTURE.md](file:///home/agy/projects/circuits/ARCHITECTURE.md)) with 0-delay live update and **no** Undo history entry.
  - Live runtime byte persists across unrelated live schematic edits (**REQ-SIM-011**).
  - Editing `value` in the Property Inspector executes an undoable property command (**REQ-EDIT-008**, **REQ-UI-003**) and updates both `value` and the live runtime byte.
  - Canvas text formatting: `'bin'` zero-padded 8 bits (e.g. `10101100` with `BIN` badge), `'dec'` unsigned decimal (`0`..`255`, e.g. `172`), `'hex'` `0x`-prefixed 2-digit uppercase (e.g. `0xAC`).
- **Configurable Properties**:
  - `value?: number`: integer `0..255` (default `0`) — initial byte value assumed on load or simulation Reset.
  - `radix?: 'bin' | 'dec' | 'hex'` (default `'dec'`) — display number base on the schematic canvas.
  - `pinned?: boolean` (default `false`) — when `true` and global `Pinned` is ON, mirrors the `▲`/`▼` + readout display frame upright at `100%` screen scale without pin stubs/labels inside the top-right corner Pinned HUD across `1%–400%` zoom while keeping the schematic component in place (**REQ-REND-006**).

---

### COMP-046: ASCII Key Input
- **Code Identifier (`typeId`)**: `io_ascii_input`
- **Visual Style**:
  - Interactive keycap housing (`5 × 9` grid units, outer frame = selection/drag hit-zone per **REQ-EDIT-007**) containing an inner clickable keycap actuator (`(14, 42, 90, 148)` px) displaying the live printable character glyph (e.g. `'A'`, or mnemonic `'NUL'`/`'SPC'`/`'BS'`/`'\n'`/`'DEL'`/`0xNN` for non-printable bytes), a hex subtitle (`0x41`), and a subtle focus ring (`#3b82f6` + `'ARMED'`/`'TYPE'` micro-pill) when armed for keyboard typing.
  - East outputs `out0..out7` at `(5, 1..8)`. Readout text updates only when the formatted byte or armed state changes (**REQ-REND-001**, **ARCH-005**).
- **Inputs & Outputs**:
  - **Inputs**: None
  - **Outputs**: `out0`..`out7` (indices `0..7`, East at `(5, 1)`..`(5, 8)`, 1-bit each, LSB-first: `out[i] = (liveByte >> i) & 1`)
- **Internal Signal Behavior**:
  - Initial load & simulation **Reset**: initializes `liveByte` to `value` (default **`65`** = `0x41` `'A'`).
  - Clicking the inner keycap actuator (on the canvas in `Select`/`Wire` mode or in the Corner HUD) or clicking the Property Inspector capture button arms keyboard capture on the canvas (cleared on `Escape`, selection change away from the component, modal open, Custom IC Peek entry, palette placement arming, switching to `Wire`/`Pan` tool, component deletion, project load, or window blur—without triggering single-key editor shortcuts such as `w`/`f`/`Space` or `Delete` while armed). Simulation **Reset** preserves armed focus if the component still exists.
  - While armed, pressing any printable ASCII key (`0x20..0x7E`), `Enter` (`0x0A`), or `Backspace` (`0x08`) enqueues an atomic `InputKind::ByteSet` (`3`) event into the `SharedArrayBuffer` SPSC input ring (**IPC-006**) with `0`-delay live update and **no** Undo history entry (`Ctrl/Cmd+*` shortcuts pass through).
  - Live runtime byte persists across unrelated live schematic edits (**REQ-SIM-011**).
  - Editing `value` in the Property Inspector executes an undoable property command (**REQ-EDIT-008**, **REQ-UI-003**) and updates both `value` and the live runtime byte.
- **Configurable Properties**:
  - `value?: number`: integer `0..255` (default **`65`** = `'A'`) — initial byte assumed on load or simulation Reset (editable via character, hex/dec input, or quick presets in the Property Inspector).
  - `pinned?: boolean` (default `false`) — when `true` and global `Pinned` is ON, mirrors the keycap display/capture actuator upright at `100%` screen scale without pin stubs/labels inside the top-right corner Pinned HUD across `1%–400%` zoom while keeping the schematic component in place (**REQ-REND-006**).

---

### COMP-047: Constant HIGH (1)
- **Code Identifier (`typeId`)**: `io_const_1`
- **Visual Style**:
  - Compact `2 × 2` non-interactive rail badge (`VCC` / bold `1` glyph tinted with high-state wire color) with a single East output pin stub `out @(2, 1)` (eliminating floating `gate_not` or accidental-click `io_switch` workarounds when tying `en = 1` or `inc = 1`).
- **Inputs & Outputs**:
  - **Inputs**: None
  - **Outputs**: `out` (index `0`, East at `(2, 1)`, 1-bit)
- **Internal Signal Behavior**:
  - On cold load / simulation **Reset**, starts at `Low` at `Tick(0)` and schedules `out = 1` on `Tick(0 → 1)` initial settling, remaining `1` permanently across all ticks.
  - Live hot-reload preserves `current_output` (`High` stays `High`; newly placed instances settle `0 → 1` in `1 tick`).
- **Configurable Properties**: None (`pinned` is **NOT** eligible on `io_const_1`).

---

## 3. Visual Indicators & Outputs

### COMP-010: Single-Color LED
- **Code Identifier (`typeId`)**: `io_led`
- **Visual Style**:
  - Circular domed 5mm-style LED bezel on a compact mounting base.
  - Rendered using layered PixiJS sprites (**REQ-REND-001**, **REQ-REND-003**):
    1. Dark metallic/plastic bezel ring.
    2. Inner diffused lens sprite (dim dark-tinted color when `in == 0`; bright saturated color with white specular hot-spot when `in == 1`).
    3. Soft radial halo sprite rendered with `blendMode = 'add'` (`alpha = 0` when `in == 0`; glowing colored halo when `in == 1`).
  - Grid footprint: `2 × 2` grid units; single input pin stub centered on the West edge.
- **Inputs & Outputs**:
  - **Inputs**: `in` (index `0`, West, 1-bit)
  - **Outputs**: None
- **Internal Signal Behavior**:
  - Purely observational sink (does not schedule downstream gate events; renderer reads `node_states[inNodeId]` directly from `SharedArrayBuffer` each animation frame).
  - Unlit when `in == 0`; illuminated when `in == 1`.
- **Configurable Properties**:
  - `color`: `'red' | 'green' | 'yellow' | 'blue'` (default `'red'`), mapped to theme palette constants:
    - `'red'`: Lit `#FF2E4C`, Unlit `#3D1018`
    - `'green'`: Lit `#22FF66`, Unlit `#0E3B1D`
    - `'yellow'`: Lit `#FFD426`, Unlit `#3D330D`
    - `'blue'`: Lit `#2EA8FF`, Unlit `#0E2A40`
  - `pinned?: boolean` (default `false`) — when `true` and global `Pinned` is ON, mirrors the LED bezel/lens/halo body upright at `100%` screen scale inside the top-right corner Pinned HUD across `1%–400%` zoom while keeping the schematic component in place (**REQ-REND-006**).

---

### COMP-019: 7-Segment Display
- **Code Identifier (`typeId`)**: `io_7seg`
- **Visual Style**:
  - Dark display bezel housing a classic angled 7-segment LED character (`a` top, `b` top-right, `c` bottom-right, `d` bottom, `e` bottom-left, `f` top-left, `g` center) plus a circular decimal point (`dp`) at bottom-right.
  - Rendered using cached segment/dot geometry with per-frame `.tint` between unlit and lit `COMP-010` palette tokens plus additive GPU glow halos (`blendMode = 'add'`, **REQ-REND-001**, **REQ-REND-003**, **ARCH-005**).
  - Grid footprint: `5 × 9` grid units; 8 West input pin stubs `a, b, c, d, e, f, g, dp` at `(0, 1..8)`.
- **Inputs & Outputs**:
  - **Inputs**: `a` (index `0`, `(0, 1)`), `b` (index `1`, `(0, 2)`), `c` (index `2`, `(0, 3)`), `d` (index `3`, `(0, 4)`), `e` (index `4`, `(0, 5)`), `f` (index `5`, `(0, 6)`), `g` (index `6`, `(0, 7)`), `dp` (index `7`, `(0, 8)`) — 1-bit each.
  - **Outputs**: None
- **Internal Signal Behavior**:
  - Purely observational sink (renderer reads `node_states` for pins `0..7` directly from `SharedArrayBuffer` each frame).
  - Direct segment mapping (no BCD decoder). A segment illuminates when its input equals `activeLow ? 0 : 1`. When `activeLow` is `false` (default), unwired inputs (`0`, **REQ-SIM-002**) remain unlit.
- **Configurable Properties**:
  - `color?: LedColor` (`'red' | 'green' | 'yellow' | 'blue'`, default `'red'`) — uses the same palette tokens as **COMP-010**.
  - `activeLow?: boolean` (default `false`) — when `true`, logic `0` illuminates the segment and logic `1` turns it off.
  - `pinned?: boolean` (default `false`) — when `true` and global `Pinned` is ON, mirrors the 7-segment bezel face upright at `100%` screen scale without pin stubs/labels inside the top-right corner Pinned HUD across `1%–400%` zoom while keeping the schematic component in place (**REQ-REND-006**).

---

### COMP-020: 8-Bit Color LED
- **Code Identifier (`typeId`)**: `io_color_led`
- **Visual Style**:
  - Rectangular dark housing framing a large circular domed RGB diffuser lens + additive radial halo (`blendMode = 'add'`, **REQ-REND-001**, **REQ-REND-003**, **ARCH-005**).
  - Grid footprint: `4 × 9` grid units; 8 West input pin stubs at `(0, 1..8)`.
- **Inputs & Outputs**:
  - **Inputs**: `b0` (index `0`, `(0, 1)`), `b1` (index `1`, `(0, 2)`), `g0` (index `2`, `(0, 3)`), `g1` (index `3`, `(0, 4)`), `g2` (index `4`, `(0, 5)`), `r0` (index `5`, `(0, 6)`), `r1` (index `6`, `(0, 7)`), `r2` (index `7`, `(0, 8)`) — 1-bit each.
  - **Outputs**: None
- **Internal Signal Behavior**:
  - Purely observational sink reading pins `0..7` from `SharedArrayBuffer` as an **RGB332** byte (`r = (r2 << 2) | (r1 << 1) | r0`, `g = (g2 << 2) | (g1 << 1) | g0`, `b = (b1 << 1) | b0`).
  - When `rgb332 === 0x00` (all inputs `0` / unwired), the lens renders dark/unlit with halo `alpha = 0`.
  - When `rgb332 > 0`, channels expand to 24-bit RGB (`R = (r << 5) | (r << 2) | (r >> 1)`, `G = (g << 5) | (g << 2) | (g >> 1)`, `B = b * 85`) to dynamically tint the lens and additive halo.
- **Configurable Properties**:
  - `pinned?: boolean` (default `false`) — when `true` and global `Pinned` is ON, mirrors the circular RGB diffuser lens body upright at `100%` screen scale without pin stubs/labels inside the top-right corner Pinned HUD across `1%–400%` zoom while keeping the schematic component in place (**REQ-REND-006**).

---

### COMP-021: 8-Bit Scope
- **Code Identifier (`typeId`)**: `io_scope_8`
- **Visual Style**:
  - Recessed digital numeric probe housing featuring a live formatted text readout, radix/sign badge (`BIN` / `DEC` / `DEC±` / `HEX`), and 8 West input pin stubs.
  - Readout text texture is dirty-checked and updated only when the formatted display string changes (**REQ-REND-001**).
  - Grid footprint: `5 × 9` grid units; 8 West input pin stubs `in0..in7` at `(0, 1..8)`.
- **Inputs & Outputs**:
  - **Inputs**: `in0`..`in7` (indices `0..7`, West at `(0, 1)`..`(0, 8)`, 1-bit each, LSB-first)
  - **Outputs**: None
- **Internal Signal Behavior**:
  - Purely observational sink reading pins `0..7` from `SharedArrayBuffer` into unsigned byte `raw = Σ (in[i] << i)` (`0..255`).
  - Text formatting rules (example for `0xAC` = `172`):
    - `radix === 'bin'`: 8-bit zero-padded binary `10101100` with `BIN` badge (`signed` ignored).
    - `radix === 'dec'`: `172` when `signed === false`; two's-complement `-84` (`-128..127`) when `signed === true`.
    - `radix === 'hex'`: `0xAC` (`0x00`..`0xFF`, `signed` ignored).
- **Configurable Properties**:
  - `radix?: 'bin' | 'dec' | 'hex'` (default `'dec'`) — display number base.
  - `signed?: boolean` (default `false`) — when `true` and `radix === 'dec'`, formats the 8-bit value as two's-complement signed (`-128..127`).
  - `pinned?: boolean` (default `false`) — when `true` and global `Pinned` is ON, mirrors the scope OLED well + bit-bar upright at `100%` screen scale without pin stubs/labels inside the top-right corner Pinned HUD across `1%–400%` zoom while keeping the schematic component in place (**REQ-REND-006**).

---

### COMP-034: ASCII Rolling Display
- **Code Identifier (`typeId`)**: `io_ascii_display`
- **Visual Style**:
  - Wide terminal bezel (`15 × 12` grid units) with a `2.5u` West pin column (`d0..d7`, `CLK` triangular chevron `>`, `RST`) separated from a recessed `#0D1117` OLED text well rendering a single-line **25-character** monospace ASCII marquee.
  - Renderer updates the cached `Pixi.Text` only when the component's SAB `VRAM_DIR.DIRTY_GENERATION` advances (**IPC-004**, **ARCH-005**, **REQ-REND-001**).
- **Inputs & Outputs**:
  - **Inputs**: `d0`..`d7` (indices `0..7`, West at `(0, 1)`..`(0, 8)`, 1-bit each, LSB-first ASCII byte), `clk` (index `8`, `(0, 10)`, 1-bit), `rst` (index `9`, `(0, 11)`, 1-bit)
  - **Outputs**: None (stateful VRAM observational sink)
- **Internal Signal Behavior**:
  - Maintains a `25`-byte display buffer (`1 × 25`, indices `0..24`), initialized to `25 × 0x20` (ASCII space `' '`) on initial load and **Reset** (`prev_clk = 0`).
  - Backed by a `25 × 1` `R8_UNORM` (`PIXEL_FORMAT = 1`, `STRIDE_BYTES = 25`, `BYTE_LENGTH = 25`, `64B`-aligned pool stride) SAB VRAM slice (**IPC-004**).
  - **Asynchronous Active-High Reset (`rst == 1`)**: Clears all 25 slots to `0x20` (`' '`) in `1 simulation tick` regardless of `clk`, updating `prev_clk = curr_clk` and marking VRAM dirty if changed.
  - **Rising `clk` (`rst == 0 && prev_clk == 0 && curr_clk == 1`)** (`byte = Σ (d[i] << i)`):
    - `0x00`: **No-op** (buffer unchanged).
    - `0xFF`: **Clear screen** (sets all 25 bytes to `0x20` `' '`).
    - `0x20..=0x7E` (printable ASCII): Shifts existing characters left (`buf[0..23] = buf[1..24]`) and appends `buf[24] = byte`.
    - `0x01..=0x1F` or `0x7F..=0xFE` (non-printable control/extended bytes): Shifts existing characters left and appends replacement `0x3F` (`'?'`) at `buf[24]`.
  - Live hot-reload preserves `(buf, prev_clk)` across matching `(ComponentId, typeId)` and marks VRAM dirty (**REQ-SIM-011**).
- **Configurable Properties**:
  - `pinned?: boolean` (default `false`) — when `true` and global `Pinned` is ON, mirrors the `25×1` ASCII OLED well upright at `100%` screen scale without pin column/stubs/labels inside the top-right corner Pinned HUD across `1%–400%` zoom while keeping the schematic component in place (**REQ-REND-006**).

---

### COMP-036: 16×16 Dot Matrix
- **Code Identifier (`typeId`)**: `io_dot_matrix_16`
- **Visual Style**:
  - Square pixel-matrix housing (`14 × 14` grid units) with a `2.5u` West pin column (`a0..a7`, `VAL`, `CLK` chevron `>`, `RST`) and a centered `16 × 16` LED pixel grid over a subtle unlit cell backing.
  - Backed by a `16 × 16` `R8_UNORM` SAB VRAM slice (**IPC-004**) copied into a reusable non-shared `Uint8Array` staging buffer only on dirty frames and uploaded to a PixiJS `BufferImageSource` with **`scaleMode = 'nearest'`** (**REQ-REND-004**, **ARCH-005**), tinted by `LED_COLOR_TOKENS[color].lit` (**COMP-010**).
- **Inputs & Outputs**:
  - **Inputs**: `a0`..`a7` (indices `0..7`, West at `(0, 1)`..`(0, 8)`, 1-bit each, LSB-first pixel address), `val` (index `8`, `(0, 10)`, 1-bit pixel value `0 = Off`, `1 = Lit`), `clk` (index `9`, `(0, 11)`, 1-bit), `rst` (index `10`, `(0, 12)`, 1-bit)
  - **Outputs**: None (stateful VRAM observational sink)
- **Internal Signal Behavior**:
  - Maintains a `256`-byte raster pixel buffer (`0x00` = Off, `0xFF` = Lit), cleared to all `0x00` on initial load and **Reset** (`prev_clk = 0`).
  - **Raster Coordinate Mapping**: `addr = Σ (a[i] << i)` (`0..255`); `row (Y) = (addr >> 4) & 0x0F` (`0` = top .. `15` = bottom); `col (X) = addr & 0x0F` (`0` = left .. `15` = right); pixel index = `row * 16 + col = addr`.
  - **Asynchronous Active-High Reset (`rst == 1`)**: Clears all 256 pixels to `0x00` in `1 simulation tick` while updating `prev_clk = curr_clk`, marking VRAM dirty if changed.
  - **Rising `clk` (`rst == 0 && prev_clk == 0 && curr_clk == 1`)**: Writes `pixels[addr] = (val == 1) ? 0xFF : 0x00`, marking VRAM dirty if changed.
  - Live hot-reload preserves `(pixels, prev_clk)` across matching `(ComponentId, typeId)` and marks VRAM dirty (**REQ-SIM-011**).
- **Configurable Properties**:
  - `color?: LedColor` (`'red' | 'green' | 'yellow' | 'blue'`, default `'red'`) — visual pixel tint using **COMP-010** `LED_COLOR_TOKENS` (stripped prior to `FlattenedNetlist` per **ARCH-003**).
  - `pinned?: boolean` (default `false`) — when `true` and global `Pinned` is ON, mirrors the `16×16` matrix bezel upright at `100%` screen scale without pin column/stubs/labels inside the top-right corner Pinned HUD across `1%–400%` zoom (sharing `BufferImageSource` texture) while keeping the schematic component in place (**REQ-REND-006**).

---

## 4. Sequential Logic & Flip-Flops

### COMP-011: D Flip-Flop
- **Code Identifier (`typeId`)**: `ff_d`
- **Visual Style**:
  - Rectangular IC-style block with crisp border, centered `D-FF` / pin labels (`D`, triangular clock chevron `>` on `clk`, `Q`, `Q̄`).
  - Grid footprint: `3 × 3` grid units; West inputs `d @(0, 1)`, `clk @(0, 2)`; East outputs `q @(3, 1)`, `q_bar @(3, 2)`.
- **Inputs & Outputs**:
  - **Inputs**: `d` (index `0`, `(0, 1)`, 1-bit), `clk` (index `1`, `(0, 2)`, 1-bit)
  - **Outputs**: `q` (index `0`, `(3, 1)`, 1-bit), `q_bar` (index `1`, `(3, 2)`, 1-bit)
- **Internal Signal Behavior**:
  - Rising-edge triggered (`clk` transition `0 → 1`): captures `d` (`Q⁺ = d`, `Q̄⁺ = ¬Q⁺`) with `1 simulation tick` propagation delay (**REQ-SIM-004**).
  - Initial power-on / Reset / Tick `0 → 1` settling: `Q = 0`, `Q_bar = 1`, `prev_clk = 0`.
  - Live hot-reload preserves `(q, prev_clk)` across matching `(ComponentId, typeId)` (**REQ-SIM-011**).
- **Configurable Properties**: None.

---

### COMP-012: SR Flip-Flop
- **Code Identifier (`typeId`)**: `ff_sr`
- **Visual Style**:
  - Rectangular IC-style block with pin labels (`S`, triangular clock chevron `>` on `clk`, `R`, `Q`, `Q̄`).
  - Grid footprint: `3 × 4` grid units; West inputs `s @(0, 1)`, `clk @(0, 2)`, `r @(0, 3)`; East outputs `q @(3, 1)`, `q_bar @(3, 3)`.
- **Inputs & Outputs**:
  - **Inputs**: `s` (index `0`, `(0, 1)`, 1-bit), `clk` (index `1`, `(0, 2)`, 1-bit), `r` (index `2`, `(0, 3)`, 1-bit)
  - **Outputs**: `q` (index `0`, `(3, 1)`, 1-bit), `q_bar` (index `1`, `(3, 3)`, 1-bit)
- **Internal Signal Behavior**:
  - Rising-edge triggered (`clk` transition `0 → 1`) with `1 simulation tick` propagation delay (**REQ-SIM-004**):
    - `S = 0, R = 0`: Hold (`Q⁺ = Q`)
    - `S = 1, R = 0`: Set (`Q⁺ = 1`)
    - `S = 0, R = 1`: Reset (`Q⁺ = 0`)
    - `S = 1, R = 1`: Hold (`Q⁺ = Q`), preserving complementary invariant `Q_bar = !Q`.
  - Initial power-on / Reset / Tick `0 → 1` settling: `Q = 0`, `Q_bar = 1`, `prev_clk = 0`.
  - Live hot-reload preserves `(q, prev_clk)` (**REQ-SIM-011**).
- **Configurable Properties**: None.

---

### COMP-013: JK Flip-Flop
- **Code Identifier (`typeId`)**: `ff_jk`
- **Visual Style**:
  - Rectangular IC-style block with pin labels (`J`, triangular clock chevron `>` on `clk`, `K`, `Q`, `Q̄`).
  - Grid footprint: `3 × 4` grid units; West inputs `j @(0, 1)`, `clk @(0, 2)`, `k @(0, 3)`; East outputs `q @(3, 1)`, `q_bar @(3, 3)`.
- **Inputs & Outputs**:
  - **Inputs**: `j` (index `0`, `(0, 1)`, 1-bit), `clk` (index `1`, `(0, 2)`, 1-bit), `k` (index `2`, `(0, 3)`, 1-bit)
  - **Outputs**: `q` (index `0`, `(3, 1)`, 1-bit), `q_bar` (index `1`, `(3, 3)`, 1-bit)
- **Internal Signal Behavior**:
  - Rising-edge triggered (`clk` transition `0 → 1`) with `1 simulation tick` propagation delay (**REQ-SIM-004**):
    - `J = 0, K = 0`: Hold (`Q⁺ = Q`)
    - `J = 1, K = 0`: Set (`Q⁺ = 1`)
    - `J = 0, K = 1`: Reset (`Q⁺ = 0`)
    - `J = 1, K = 1`: Toggle (`Q⁺ = !Q`), with `Q_bar = !Q⁺`.
  - Initial power-on / Reset / Tick `0 → 1` settling: `Q = 0`, `Q_bar = 1`, `prev_clk = 0`.
  - Live hot-reload preserves `(q, prev_clk)` (**REQ-SIM-011**).
- **Configurable Properties**: None.

---

### COMP-014: T Flip-Flop
- **Code Identifier (`typeId`)**: `ff_t`
- **Visual Style**:
  - Rectangular IC-style block with pin labels (`T`, triangular clock chevron `>` on `clk`, `Q`, `Q̄`).
  - Grid footprint: `3 × 3` grid units; West inputs `t @(0, 1)`, `clk @(0, 2)`; East outputs `q @(3, 1)`, `q_bar @(3, 2)`.
- **Inputs & Outputs**:
  - **Inputs**: `t` (index `0`, `(0, 1)`, 1-bit), `clk` (index `1`, `(0, 2)`, 1-bit)
  - **Outputs**: `q` (index `0`, `(3, 1)`, 1-bit), `q_bar` (index `1`, `(3, 2)`, 1-bit)
- **Internal Signal Behavior**:
  - Rising-edge triggered (`clk` transition `0 → 1`) with `1 simulation tick` propagation delay (**REQ-SIM-004**):
    - `T = 0`: Hold (`Q⁺ = Q`)
    - `T = 1`: Toggle (`Q⁺ = !Q`), with `Q_bar = !Q⁺`.
  - Initial power-on / Reset / Tick `0 → 1` settling: `Q = 0`, `Q_bar = 1`, `prev_clk = 0`.
  - Live hot-reload preserves `(q, prev_clk)` (**REQ-SIM-011**).
- **Configurable Properties**: None.

---

### COMP-015: 8-Bit Latch
- **Code Identifier (`typeId`)**: `seq_latch_8`
- **Visual Style**:
  - Rectangular multi-bit sequential block (`8-BIT LATCH`) with West data pins `D0..D7` at `(0, 1..8)` and separated enable pin `EN` at `(0, 10)`, plus East outputs `Q0..Q7` at `(4, 1..8)`.
  - Grid footprint: `4 × 11` grid units.
- **Inputs & Outputs**:
  - **Inputs**: `d0`..`d7` (indices `0..7`, `(0, 1)`..`(0, 8)`, 1-bit each, LSB-first), `en` (index `8`, `(0, 10)`, 1-bit)
  - **Outputs**: `q0`..`q7` (indices `0..7`, `(4, 1)`..`(4, 8)`, 1-bit each, LSB-first)
- **Internal Signal Behavior**:
  - Level-sensitive transparent D-latch:
    - When `en == 1`: captures `d0..d7` onto `q0..q7` after `1 simulation tick` propagation delay (**REQ-SIM-004**).
    - When `en == 0` (including undriven `en`, **REQ-SIM-002**): holds its previously latched 8-bit value regardless of `d0..d7` transitions.
  - Initial power-on / Reset: `0x00` (`q0..q7 = 0`).
  - Live hot-reload preserves the latched byte across matching `(ComponentId, typeId)` (**REQ-SIM-011**).
- **Configurable Properties**: None.

---

### COMP-016: 8-Bit Counter
- **Code Identifier (`typeId`)**: `seq_counter_8`
- **Visual Style**:
  - Rectangular counter block (`8-BIT CTR`) with West inputs `CLK` (triangular chevron `>`) at `(0, 3)` and `RST` at `(0, 5)`, and East outputs `Q0..Q7` at `(4, 1..8)`.
  - Grid footprint: `4 × 9` grid units.
- **Inputs & Outputs**:
  - **Inputs**: `clk` (index `0`, `(0, 3)`, 1-bit), `rst` (index `1`, `(0, 5)`, 1-bit)
  - **Outputs**: `q0`..`q7` (indices `0..7`, `(4, 1)`..`(4, 8)`, 1-bit each, LSB-first)
- **Internal Signal Behavior**:
  - Asynchronous active-high `rst == 1` clears `count = 0` (`q0..q7 = 0`) in `1 simulation tick` regardless of `clk` state, taking priority over a simultaneous rising `clk` edge (while still updating `prev_clk` so releasing `rst` does not synthesize a false edge).
  - When `rst == 0`, rising-edge `clk` (`0 → 1`) increments `count = (count + 1) mod 256` with `1 simulation tick` propagation delay (**REQ-SIM-004**), mapping `q[i] = (count >> i) & 1`.
  - Initial power-on / Reset: `count = 0`, `prev_clk = 0`.
  - Live hot-reload preserves `(count, prev_clk)` across matching `(ComponentId, typeId)` (**REQ-SIM-011**).
- **Configurable Properties**: None.

---

### COMP-022: Rolling 8-Bit Latch
- **Code Identifier (`typeId`)**: `seq_roll_latch_8`
- **Visual Style**:
  - Tall rectangular sequential IC block (`5 × 16` grid units) with West parallel inputs `D0..D7` at `(0, 1..8)`, a `1u` spacer/hairline at `localY = 9`, West control pins `LOAD @(0, 10)`, `DIR @(0, 11)`, `CIN @(0, 12)`, `THRU_C @(0, 13)`, `CLK @(0, 14)` (ANSI `>` chevron), `RST @(0, 15)`, and East outputs `Q0..Q7` at `(5, 1..8)` plus `COUT` at `(5, 10)`.
- **Inputs & Outputs**:
  - **Inputs**: `d0`..`d7` (indices `0..7`, `(0, 1)`..`(0, 8)`), `load` (index `8`, `(0, 10)`), `dir` (index `9`, `(0, 11)`), `cin` (index `10`, `(0, 12)`), `thru_c` (index `11`, `(0, 13)`), `clk` (index `12`, `(0, 14)`), `rst` (index `13`, `(0, 15)`) — 1-bit each
  - **Outputs**: `q0`..`q7` (indices `0..7`, `(5, 1)`..`(5, 8)`), `cout` (index `8`, `(5, 10)`) — 1-bit each
- **Internal Signal Behavior**:
  - **Asynchronous Active-High Reset (`rst == 1`)**: Overrides `clk` and `load`; sets `stored_value = 0x00`, `stored_cout = 0` at `T + 1` while still updating `prev_clk = curr_clk` (preventing false rising edges when `rst` releases while `clk == 1`).
  - **Rising `clk` (`rst == 0 && prev_clk == 0 && curr_clk == 1`)** (`1 simulation tick` propagation delay, **REQ-SIM-004**):
    - `load == 1`: captures `next_val = d_byte`, `next_cout = 0`.
    - `load == 0` and `dir == 0` (Roll Left): `next_cout = (stored_value >> 7) & 1`; `bit_in = (thru_c == 1) ? cin : next_cout`; `next_val = ((stored_value << 1) & 0xFF) | bit_in`.
    - `load == 0` and `dir == 1` (Roll Right): `next_cout = stored_value & 1`; `bit_in = (thru_c == 1) ? cin : next_cout`; `next_val = (stored_value >> 1) | (bit_in << 7)`.
  - Undriven inputs default to `0` (**REQ-SIM-002**), so leaving `thru_c` unwired performs true 8-bit circular rotation while outputting the rolled-out bit on `cout`.
  - Initial power-on / Reset: `stored_value = 0x00`, `stored_cout = 0`, `prev_clk = 0`.
  - Live hot-reload preserves `(stored_value, stored_cout, prev_clk, out_current, out_cout_current)` across matching `(ComponentId, typeId)` (**REQ-SIM-011**).
- **Configurable Properties**: None.

---

### COMP-037: 8-Bit Register
- **Code Identifier (`typeId`)**: `seq_reg_8`
- **Visual Style**:
  - Rectangular IC block (`8-BIT REG`) with a dirty-checked live `0xNN` uppercase hex readout badge in the upper-center body (**REQ-REND-001**, **ARCH-005**), West data pins `D0..D7` at `(0, 1..8)`, `1u` spacer at `y = 9`, West control pins `WE @(0, 10)`, `CLK @(0, 11)` (`>` chevron), `RST @(0, 12)`, and East outputs `Q0..Q7` at `(5, 1..8)`.
  - Grid footprint: `5 × 13` grid units.
- **Inputs & Outputs**:
  - **Inputs**: `d0`..`d7` (indices `0..7`, `(0, 1)`..`(0, 8)`), `we` (index `8`, `(0, 10)`), `clk` (index `9`, `(0, 11)`), `rst` (index `10`, `(0, 12)`) — 1-bit each.
  - **Outputs**: `q0`..`q7` (indices `0..7`, `(5, 1)`..`(5, 8)`) — 1-bit each, LSB-first.
- **Internal Signal Behavior**:
  - **Asynchronous Active-High Reset (`rst == 1`)**: Clears `stored = 0x00` (`q0..q7 = 0`) in `1 simulation tick` regardless of `clk` or `we`, while updating `prev_clk = curr_clk` (preventing false edges on `rst` release).
  - **Rising `clk` (`rst == 0 && prev_clk == 0 && curr_clk == 1`)** (`1 simulation tick` propagation delay, **REQ-SIM-004**):
    - If `we == 1`: captures `stored = Σ (d[i] << i)` onto `q0..q7`.
    - If `we == 0` (including unwired `we`, **REQ-SIM-002**): holds `stored` unchanged.
  - Initial power-on / Reset: `stored = 0x00`, `prev_clk = 0`.
  - Live hot-reload preserves `(stored, prev_clk, out_current)` across matching `(ComponentId, typeId)` (**REQ-SIM-011**).
- **Configurable Properties**: None.

---

### COMP-038: 4-Bit Register
- **Code Identifier (`typeId`)**: `seq_reg_4`
- **Visual Style**:
  - Compact rectangular IC block (`4-BIT REG`) with dirty-checked live `0xN` uppercase hex readout badge (**REQ-REND-001**, **ARCH-005**), West `D0..D3 @(0, 1..4)`, `1u` spacer at `y = 5`, `WE @(0, 6)`, `CLK @(0, 7)` (`>` chevron), `RST @(0, 8)`, and East `Q0..Q3 @(5, 1..4)` (ideal for latching `arith_alu_8` status flags `Z, C, N, V`).
  - Grid footprint: `5 × 9` grid units.
- **Inputs & Outputs**:
  - **Inputs**: `d0`..`d3` (indices `0..3`, `(0, 1)`..`(0, 4)`), `we` (index `4`, `(0, 6)`), `clk` (index `5`, `(0, 7)`), `rst` (index `6`, `(0, 8)`) — 1-bit each.
  - **Outputs**: `q0`..`q3` (indices `0..3`, `(5, 1)`..`(5, 4)`) — 1-bit each, LSB-first.
- **Internal Signal Behavior**:
  - Identical timing to **COMP-037** over 4 bits (`0x0..0xF`).
  - Initial power-on / Reset: `stored = 0x0`, `prev_clk = 0`.
  - Live hot-reload preserves `(stored, prev_clk, out_current)` across matching `(ComponentId, typeId)` (**REQ-SIM-011**).
- **Configurable Properties**: None.

---

### COMP-039: 8-Bit Program Counter
- **Code Identifier (`typeId`)**: `seq_pc_8`
- **Visual Style**:
  - Rectangular sequential block (`8-BIT PC`) with dirty-checked live `0xNN` uppercase hex readout badge (**REQ-REND-001**, **ARCH-005**), West parallel jump-target inputs `D0..D7 @(0, 1..8)`, `1u` spacer at `y = 9`, West controls `LOAD @(0, 10)`, `INC @(0, 11)`, `CLK @(0, 12)` (`>` chevron), `RST @(0, 13)`, and East `Q0..Q7 @(5, 1..8)` plus ripple carry-out `COUT @(5, 11)`.
  - Grid footprint: `5 × 14` grid units.
- **Inputs & Outputs**:
  - **Inputs**: `d0`..`d7` (indices `0..7`, `(0, 1)`..`(0, 8)`), `load` (index `8`, `(0, 10)`), `inc` (index `9`, `(0, 11)`), `clk` (index `10`, `(0, 12)`), `rst` (index `11`, `(0, 13)`) — 1-bit each.
  - **Outputs**: `q0`..`q7` (indices `0..7`, `(5, 1)`..`(5, 8)`), `cout` (index `8`, `(5, 11)`) — 1-bit each.
- **Internal Signal Behavior**:
  - **Asynchronous Active-High Reset (`rst == 1`)**: Clears `count = 0x00` in `1 simulation tick` while updating `prev_clk = curr_clk`.
  - **Rising `clk` (`rst == 0 && prev_clk == 0 && curr_clk == 1`)** (`1 simulation tick` propagation delay, **REQ-SIM-004**):
    - Priority `1` (`load == 1`): parallel-loads `count = Σ (d[i] << i)` (branch / jump).
    - Priority `2` (`load == 0 && inc == 1`): increments `count = (count + 1) & 0xFF`.
    - Otherwise (`load == 0 && inc == 0`): holds `count` unchanged.
  - **Synchronous Chaining Carry-Out (`cout`)**: Combinational `1-tick` ripple-carry enable (`cout = 1` iff `rst == 0 && load == 0 && inc == 1 && next_count == 0xFF`; else `0`), reacting in `1 tick` to `load`, `inc`, `rst`, or `count` transitions so two `seq_pc_8` blocks (`low.cout → high.inc`) form a synchronous 16-bit Program Counter.
  - Initial power-on / Reset: `count = 0x00`, `cout = 0`, `prev_clk = 0`.
  - Live hot-reload preserves `(count, prev_clk, out_current, cout_current)` across matching `(ComponentId, typeId)` (**REQ-SIM-011**).
- **Configurable Properties**: None.

---

### COMP-040: 4x8 Register File
- **Code Identifier (`typeId`)**: `seq_regfile_4x8`
- **Visual Style**:
  - Tall IC housing (`7 × 22` grid units, `"REGFILE 4×8"`) displaying live dirty-checked hex readouts for all 4 registers (`R0: 0x..` through `R3: 0x..`) inside the body (**REQ-REND-001**, **ARCH-005**), with `>` clock chevron on `CLK`.
  - East outputs `QA0..QA7 @(7, 1..8)` and `QB0..QB7 @(7, 10..17)` align **1-to-1 horizontally** with `arith_alu_8` (**COMP-033**) West inputs `A0..A7 @(0, 1..8)` and `B0..B7 @(0, 10..17)` for straight horizontal datapath wiring.
- **Inputs & Outputs**:
  - **Inputs** (`17` West pins): `din0`..`din7` (indices `0..7`, `(0, 1)`..`(0, 8)`), `wa0`..`wa1` (indices `8..9`, `(0, 10)`..`(0, 11)`), `we` (index `10`, `(0, 12)`), `ra0`..`ra1` (indices `11..12`, `(0, 14)`..`(0, 15)`), `rb0`..`rb1` (indices `13..14`, `(0, 17)`..`(0, 18)`), `clk` (index `15`, `(0, 20)`), `rst` (index `16`, `(0, 21)`) — 1-bit each.
  - **Outputs** (`16` East pins): `qa0`..`qa7` (indices `0..7`, `(7, 1)`..`(7, 8)`), `qb0`..`qb7` (indices `8..15`, `(7, 10)`..`(7, 17)`) — 1-bit each.
- **Internal Signal Behavior**:
  - Maintains `regs: [u8; 4]`, initialized to `[0; 4]` on initial load and **Reset** (`prev_clk = 0`).
  - **Asynchronous Active-High Reset (`rst == 1`)**: Clears `regs = [0; 4]` in `1 simulation tick` while updating `prev_clk = curr_clk`.
  - **Rising `clk` Write (`rst == 0 && prev_clk == 0 && curr_clk == 1`)**: If `we == 1`, writes `regs[(wa1 << 1) | wa0] = Σ (din[i] << i)` with `1-tick` output write-through propagation if currently selected by `ra` or `rb`.
  - **Combinatorial Dual Read (`1 simulation tick` propagation delay, **REQ-SIM-004**)**: `qa` continuously outputs `regs[(ra1 << 1) | ra0]` and `qb` continuously outputs `regs[(rb1 << 1) | rb0]`.
  - Live hot-reload preserves `(regs, prev_clk, qa_current, qb_current)` across matching `(ComponentId, typeId)` (**REQ-SIM-011**).
- **Configurable Properties**: None.

---

### COMP-041: 4-Phase Ring Counter
- **Code Identifier (`typeId`)**: `seq_ring_4`
- **Visual Style**:
  - Compact sequencer block (`4-STEP`, 4-phase step generator) with West `CLK @(0, 1)` (`>` chevron), `HALT @(0, 3)`, `RST @(0, 4)`, active-phase highlight, and East 1-hot phase strobes `T0..T3 @(4, 1..4)`.
  - Grid footprint: `4 × 6` grid units.
- **Inputs & Outputs**:
  - **Inputs**: `clk` (index `0`, `(0, 1)`), `halt` (index `1`, `(0, 3)`), `rst` (index `2`, `(0, 4)`) — 1-bit each.
  - **Outputs**: `t0`..`t3` (indices `0..3`, `(4, 1)`..`(4, 4)`) — 1-bit each.
- **Internal Signal Behavior**:
  - Maintains `step` in `0..=3` (`t[i] = 1` iff `i == step`, else `0`).
  - **Initial Load / Reset / `Tick(0 → 1)` Settling**: Initializes `step = 0`, `prev_clk = 0`, `out_current = 0b0000`, settling `t0 = 1, t1..t3 = 0` on `Tick(0 → 1)`.
  - **Asynchronous Active-High Reset (`rst == 1`)**: Resets `step = 0` (`t0 = 1, t1..t3 = 0`) in `1 simulation tick` while updating `prev_clk = curr_clk`.
  - **Rising `clk` (`rst == 0 && prev_clk == 0 && curr_clk == 1`)**: If `halt == 0`, advances `step = (step + 1) & 3` in `1 simulation tick`; if `halt == 1`, holds `step` unchanged (clean CPU `HLT` freeze).
  - Live hot-reload preserves `(step, prev_clk, out_current)` across matching `(ComponentId, typeId)` (**REQ-SIM-011**).
- **Configurable Properties**: None.

---

## 5. Arithmetic Blocks

### COMP-017: 8-Bit Adder
- **Code Identifier (`typeId`)**: `arith_adder_8`
- **Visual Style**:
  - Tall rectangular arithmetic block (`8-BIT ADD`) with grouped West operand inputs `A0..A7` (`(0, 1..8)`), `B0..B7` (`(0, 10..17)`), and carry-in `CIN` (`(0, 19)`), plus centered East sum outputs `SUM0..SUM7` (`(5, 6..13)`) and carry-out `COUT` (`(5, 15)`).
  - Grid footprint: `5 × 20` grid units.
- **Inputs & Outputs**:
  - **Inputs**: `a0`..`a7` (indices `0..7`, `(0, 1)`..`(0, 8)`), `b0`..`b7` (indices `8..15`, `(0, 10)`..`(0, 17)`), `cin` (index `16`, `(0, 19)`) — 1-bit each.
  - **Outputs**: `sum0`..`sum7` (indices `0..7`, `(5, 6)`..`(5, 13)`), `cout` (index `8`, `(5, 15)`) — 1-bit each.
- **Internal Signal Behavior**:
  - Purely combinational unsigned 8-bit addition with `1 simulation tick` propagation delay (**REQ-SIM-004**):
    $$\text{total} = \left(\sum_{i=0}^{7} a_i 2^i\right) + \left(\sum_{i=0}^{7} b_i 2^i\right) + \text{cin}$$
    $$\text{sum}_i = (\text{total} \gg i) \land 1 \quad (i \in 0..7), \qquad \text{cout} = (\text{total} \gg 8) \land 1$$
  - Undriven inputs default to `0` (**REQ-SIM-002**). Power-on / Reset / Tick `0 → 1` settling with `0` inputs produces `sum0..sum7 = 0`, `cout = 0`.
- **Configurable Properties**: None.

---

### COMP-033: 8-Bit ALU
- **Code Identifier (`typeId`)**: `arith_alu_8`
- **Visual Style**:
  - Tall rectangular arithmetic block (`6 × 22` grid units) with grouped West inputs `A0..A7` (`(0, 1..8)`), `1u` spacer at `y = 9`, `B0..B7` (`(0, 10..17)`), `1u` spacer at `y = 18`, and `OP0..OP2` (`(0, 19..21)`), plus centered East outputs `OUT0..OUT7` (`(6, 5..12)`), `1u` spacer at `y = 13`, and status flags `ZERO`, `CARRY`, `NEG`, `OVF` (`(6, 14..17)`).
  - Upper-right body renders a dirty-checked live decoded operation mnemonic badge (`ADD`, `SUB`, `ROL`, `ROR`, `AND`, `OR`, `XOR`, `NEG`) read from `op0..op2` (**ARCH-005**, **REQ-REND-001**). When selected, the Property Inspector (**REQ-UI-003**) **MUST** display the full `000`–`111` opcode truth table with the active opcode highlighted and live `Z/C/N/V` flag states.
- **Inputs & Outputs**:
  - **Inputs**: `a0`..`a7` (indices `0..7`, `(0, 1)`..`(0, 8)`), `b0`..`b7` (indices `8..15`, `(0, 10)`..`(0, 17)`), `op0`..`op2` (indices `16..18`, `(0, 19)`..`(0, 21)`) — 1-bit each
  - **Outputs**: `out0`..`out7` (indices `0..7`, `(6, 5)`..`(6, 12)`), `zero` (index `8`, `(6, 14)`), `carry` (index `9`, `(6, 15)`), `neg` (index `10`, `(6, 16)`), `ovf` (index `11`, `(6, 17)`) — 1-bit each
- **Internal Signal Behavior**:
  - **Strictly Combinatorial (`1 simulation tick` propagation delay, zero clocks, zero latches, **REQ-SIM-004**)**: Let $A = \sum_{i=0}^{7} a_i 2^i$, $B = \sum_{i=0}^{7} b_i 2^i$, and $\text{op} = (\text{op}_2 \ll 2) \mid (\text{op}_1 \ll 1) \mid \text{op}_0$:

  | `op` (`op2 op1 op0`) | Mnemonic | Operation (`out` 8-bit) | `carry` (`C`) | `ovf` (`V`) |
  | :---: | :--- | :--- | :--- | :--- |
  | `0` (`000`) | `ADD` | `(A + B) & 0xFF` | `1` if `A + B > 255` else `0` | `((!(A ^ B)) & (A ^ out) & 0x80) != 0` |
  | `1` (`001`) | `SUB` | `(A - B) & 0xFF` | `1` if `A < B` (unsigned borrow) else `0` | `((A ^ B) & (A ^ out) & 0x80) != 0` |
  | `2` (`010`) | `ROL` | `((A << 1) \| (A >> 7)) & 0xFF` (`B` ignored) | `(A >> 7) & 1` (MSB rolled out) | `0` |
  | `3` (`011`) | `ROR` | `((A >> 1) \| (A << 7)) & 0xFF` (`B` ignored) | `A & 1` (LSB rolled out) | `0` |
  | `4` (`100`) | `AND` | `A & B` | `0` | `0` |
  | `5` (`101`) | `OR` | `A \| B` | `0` | `0` |
  | `6` (`110`) | `XOR` | `A ^ B` | `0` | `0` |
  | `7` (`111`) | `NEG` | `(!A + 1) & 0xFF` (2's complement of `A`, `B` ignored) | `1` if `A != 0` (borrow from `0 - A`) else `0` | `1` if `A == 0x80` (`-128`) else `0` |

  - *(Bitwise `~A` is achievable via `XOR` (`110`) with `B = 0xFF`.)*
  - **Universal Status Flags** (computed identically for all 8 opcodes):
    - `zero` (`Z`): `1` iff `out == 0x00`; otherwise `0`.
    - `neg` (`N`): `(out >> 7) & 1` (MSB / 2's-complement sign bit of `out`).
  - Undriven inputs default to `0` (`op = 000 ADD`, `A = 0`, `B = 0`, settling `out = 0x00`, `zero = 1` on `Tick(0 → 1)`).
- **Configurable Properties**: None.

---

## 6. Multiplexers & Decoders

All multiplexers and decoders belong to the **`'Multiplexers'`** palette category and execute purely combinational selection/decoding with `1 simulation tick` propagation delay (**REQ-SIM-004**). Multiplexers use a **tapered trapezoid silhouette** (full West channel span tapering linearly to wrap the East output span, with internal `dividerStroke` channel separators and centered `"2:1"` / `"4:1"` / `"8:1"` badge), while binary decoders use a **reverse-tapered trapezoid silhouette** (narrow West select/enable edge expanding linearly to wrap the full East output span, with centered `"2:4"` / `"3:8"` badge). Unwired select/enable inputs default to `0` (**REQ-SIM-002**).

### COMP-023: 2:1 MUX (1-Bit)
- **Code Identifier (`typeId`)**: `mux_2to1_1`
- **Visual Style**: Tapered trapezoid (`3 × 5` grid units).
- **Inputs & Outputs**:
  - **Inputs**: `a` (index `0`, `(0, 1)`), `b` (index `1`, `(0, 2)`), `sel` (index `2`, `(0, 4)`) — 1-bit each
  - **Outputs**: `out` (index `0`, `(3, 2)`, 1-bit)
- **Internal Signal Behavior**: $\text{out} = (\text{sel} == 0) \ ? \ a : b$ (`1 tick`). Power-on / Reset: `0`.
- **Configurable Properties**: None.

---

### COMP-024: 2:1 MUX (4-Bit)
- **Code Identifier (`typeId`)**: `mux_2to1_4`
- **Visual Style**: Tapered trapezoid (`4 × 12` grid units) with horizontal dividers at `y = 5` and `y = 10`.
- **Inputs & Outputs**:
  - **Inputs**: `a0`..`a3` (indices `0..3`, `(0, 1)`..`(0, 4)`), `b0`..`b3` (indices `4..7`, `(0, 6)`..`(0, 9)`), `sel` (index `8`, `(0, 11)`) — 1-bit each
  - **Outputs**: `out0`..`out3` (indices `0..3`, `(4, 4)`..`(4, 7)`, 1-bit each)
- **Internal Signal Behavior**: For $i \in 0..3$: $\text{out}_i = (\text{sel} == 0) \ ? \ a_i : b_i$ (`1 tick`). Power-on / Reset: `0x0`.
- **Configurable Properties**: None.

---

### COMP-025: 2:1 MUX (8-Bit)
- **Code Identifier (`typeId`)**: `mux_2to1_8`
- **Visual Style**: Tapered trapezoid (`4 × 20` grid units) with horizontal dividers at `y = 9` and `y = 18`.
- **Inputs & Outputs**:
  - **Inputs**: `a0`..`a7` (indices `0..7`, `(0, 1)`..`(0, 8)`), `b0`..`b7` (indices `8..15`, `(0, 10)`..`(0, 17)`), `sel` (index `16`, `(0, 19)`) — 1-bit each
  - **Outputs**: `out0`..`out7` (indices `0..7`, `(4, 6)`..`(4, 13)`, 1-bit each)
- **Internal Signal Behavior**: For $i \in 0..7$: $\text{out}_i = (\text{sel} == 0) \ ? \ a_i : b_i$ (`1 tick`). Power-on / Reset: `0x00`.
- **Configurable Properties**: None.

---

### COMP-026: 4:1 MUX (1-Bit)
- **Code Identifier (`typeId`)**: `mux_4to1_1`
- **Visual Style**: Tapered trapezoid (`3 × 8` grid units) with horizontal divider at `y = 5`.
- **Inputs & Outputs**:
  - **Inputs**: `a` (index `0`, `(0, 1)`), `b` (index `1`, `(0, 2)`), `c` (index `2`, `(0, 3)`), `d` (index `3`, `(0, 4)`), `sel0` (index `4`, `(0, 6)`), `sel1` (index `5`, `(0, 7)`) — 1-bit each
  - **Outputs**: `out` (index `0`, `(3, 4)`, 1-bit)
- **Internal Signal Behavior**: Let $s = (\text{sel}_1 \ll 1) \mid \text{sel}_0$. Outputs `[a, b, c, d][s]` (`1 tick`). Power-on / Reset: `0`.
- **Configurable Properties**: None.

---

### COMP-027: 4:1 MUX (4-Bit)
- **Code Identifier (`typeId`)**: `mux_4to1_4`
- **Visual Style**: Tapered trapezoid (`4 × 23` grid units) with horizontal dividers at `y = 5, 10, 15, 20`.
- **Inputs & Outputs**:
  - **Inputs**: `a0`..`a3` (indices `0..3`, `(0, 1..4)`), `b0`..`b3` (indices `4..7`, `(0, 6..9)`), `c0`..`c3` (indices `8..11`, `(0, 11..14)`), `d0`..`d3` (indices `12..15`, `(0, 16..19)`), `sel0` (index `16`, `(0, 21)`), `sel1` (index `17`, `(0, 22)`) — 1-bit each
  - **Outputs**: `out0`..`out3` (indices `0..3`, `(4, 9)`..`(4, 12)`, 1-bit each)
- **Internal Signal Behavior**: Let $s = (\text{sel}_1 \ll 1) \mid \text{sel}_0$. For $i \in 0..3$: outputs `[a_i, b_i, c_i, d_i][s]` (`1 tick`). Power-on / Reset: `0x0`.
- **Configurable Properties**: None.

---

### COMP-042: 2:4 Decoder
- **Code Identifier (`typeId`)**: `dec_2to4`
- **Visual Style**: Reverse-tapered trapezoid silhouette (`4 × 6` grid units, narrow West select/enable edge expanding linearly to the East 4-output span, centered `"2:4"` badge).
- **Inputs & Outputs**:
  - **Inputs**: `sel0` (index `0`, `(0, 2)`), `sel1` (index `1`, `(0, 3)`), `en` (index `2`, `(0, 5)`) — 1-bit each
  - **Outputs**: `y0`..`y3` (indices `0..3`, `(4, 1)`..`(4, 4)`, 1-bit each)
- **Internal Signal Behavior**: Combinational `1-tick` propagation delay (**REQ-SIM-004**): let $s = (\text{sel}_1 \ll 1) \mid \text{sel}_0$. For $i \in 0..3$, $y_i = 1$ iff $(\text{en} == 1 \land i == s)$; otherwise `0`. Doubles as a 1:4 Demultiplexer when a write strobe or clock pulse drives `en`. Power-on / Reset: `0x0`.
- **Configurable Properties**: None.

---

### COMP-043: 3:8 Decoder
- **Code Identifier (`typeId`)**: `dec_3to8`
- **Visual Style**: Reverse-tapered trapezoid silhouette (`4 × 10` grid units, centered `"3:8"` badge).
- **Inputs & Outputs**:
  - **Inputs**: `sel0`..`sel2` (indices `0..2`, `(0, 3)`..`(0, 5)`), `en` (index `3`, `(0, 8)`) — 1-bit each
  - **Outputs**: `y0`..`y7` (indices `0..7`, `(4, 1)`..`(4, 8)`, 1-bit each)
- **Internal Signal Behavior**: Combinational `1-tick` propagation delay (**REQ-SIM-004**): let $s = (\text{sel}_2 \ll 2) \mid (\text{sel}_1 \ll 1) \mid \text{sel}_0$. For $i \in 0..7$, $y_i = 1$ iff $(\text{en} == 1 \land i == s)$; otherwise `0`. Power-on / Reset: `0x00`.
- **Configurable Properties**: None.

---

### COMP-044: 4:1 MUX (8-Bit)
- **Code Identifier (`typeId`)**: `mux_4to1_8`
- **Visual Style**: Tapered trapezoid (`5 × 39` grid units, `"4:1"` badge) with horizontal channel dividers at `y = 9, 18, 27, 36`.
- **Inputs & Outputs**:
  - **Inputs** (`34` West pins): `a0`..`a7` (indices `0..7`, `(0, 1)`..`(0, 8)`), `b0`..`b7` (indices `8..15`, `(0, 10)`..`(0, 17)`), `c0`..`c7` (indices `16..23`, `(0, 19)`..`(0, 26)`), `d0`..`d7` (indices `24..31`, `(0, 28)`..`(0, 35)`), `sel0` (index `32`, `(0, 37)`), `sel1` (index `33`, `(0, 38)`) — 1-bit each
  - **Outputs** (`8` East pins): `out0`..`out7` (indices `0..7`, `(5, 15)`..`(5, 22)`, 1-bit each)
- **Internal Signal Behavior**: Combinational `1-tick` selection: let $s = (\text{sel}_1 \ll 1) \mid \text{sel}_0$. For $i \in 0..7$: $\text{out}_i = [a_i, b_i, c_i, d_i][s]$. Power-on / Reset: `0x00`.
- **Configurable Properties**: None.

---

### COMP-045: 8:1 MUX (1-Bit)
- **Code Identifier (`typeId`)**: `mux_8to1_1`
- **Visual Style**: Tapered trapezoid (`4 × 13` grid units, `"8:1"` badge) with horizontal divider at `y = 9`; West `in0..in7 @(0, 1..8)` align 1-to-1 with 8-bit outputs for direct bit indexing.
- **Inputs & Outputs**:
  - **Inputs**: `in0`..`in7` (indices `0..7`, `(0, 1)`..`(0, 8)`), `sel0`..`sel2` (indices `8..10`, `(0, 10)`..`(0, 12)`) — 1-bit each
  - **Outputs**: `out` (index `0`, `(4, 5)`, 1-bit)
- **Internal Signal Behavior**: Combinational `1-tick` selection: let $s = (\text{sel}_2 \ll 2) \mid (\text{sel}_1 \ll 1) \mid \text{sel}_0$; $\text{out} = \text{in}[s]$. Power-on / Reset: `0`.
- **Configurable Properties**: None.

---

## 7. Memory

### COMP-035: 64 KiB R/W Memory
- **Code Identifier (`typeId`)**: `mem_rw_64k`
- **Visual Style**:
  - Tall rectangular IC housing (`7 × 30` grid units) displaying a **`RAM (R/W)`** or **`ROM (RO)`** mode badge (`readOnly`) in the upper body, West address pins `A0..A15` at `(0, 1..16)`, `1u` spacer at `y = 17`, West data input `DIN0..DIN7` at `(0, 18..25)`, `1u` spacer at `y = 26`, West controls `RW @(0, 27)` and `CLK @(0, 28)` (`>` chevron), and East data output `DOUT0..DOUT7` at `(7, 10..17)`.
  - Uses a split data bus (`din0..din7` West + `dout0..dout7` East) to preserve strict `0 | 1` logic (**REQ-SIM-001**) and single-driver net invariants (**REQ-NET-002**).
  - Double-clicking the component body on the canvas (Select mode `V`, outside Custom IC Peek) or clicking **`Inspect / Edit Memory...`** in the Property Inspector opens the **Memory Detail View Modal** (**REQ-UI-006**). The renderer's component `sig` includes `readOnly` and **MUST NOT** serialize `initialChunks` (**ARCH-005**).
- **Inputs & Outputs**:
  - **Inputs**: `a0`..`a15` (indices `0..15`, `(0, 1)`..`(0, 16)`, LSB-first 16-bit address), `din0`..`din7` (indices `16..23`, `(0, 18)`..`(0, 25)`, LSB-first 8-bit write data), `rw` (index `24`, `(0, 27)`, `0 = Read / Hold`, `1 = Write Enable`), `clk` (index `25`, `(0, 28)`, rising-edge `0 → 1` write clock) — 1-bit each
  - **Outputs**: `dout0`..`dout7` (indices `0..7`, `(7, 10)`..`(7, 17)`, LSB-first 8-bit read data) — 1-bit each
- **Internal Signal Behavior**:
  - Holds `65,536` bytes (`64 KiB`, addresses `0x0000..0xFFFF`).
  - **Initial Load / Simulation `Reset`**: Initializes `mem[0..65536]` from `initialChunks` (zero-filled wherever unspecified), sets `dout_current = 0x00`, `prev_clk = 0`, and **schedules an initial evaluation on `Tick(0 → 1)`** so `dout0..dout7` settles to `mem[addr]` (i.e. `mem[0x0000]` when `a0..a15` are `0`) on tick `1` without requiring any `clk` edge.
  - **Combinatorial Read (`1 simulation tick` propagation delay, **REQ-SIM-004**)**:
    - `dout` always reflects `mem[addr]` (`addr = Σ (a[i] << i)`), regardless of `clk` or `rw` state.
    - Whenever any `a0..a15` input transitions on tick `T`, `dout0..dout7` updates to `mem[addr]` on tick `T + 1`. Leaving `clk` and `rw` unwired (`0` per **REQ-SIM-002**) operates cleanly as an unclocked combinatorial ROM/LUT.
  - **Synchronous Rising-Edge Write (`prev_clk == 0 && curr_clk == 1`)**:
    - Sampled on rising `clk` (`0 → 1`): if `rw == 1` and `!readOnly`, commits `mem[addr] = Σ (din[i] << i)` and updates `dout0..dout7 = din` at `T + 1` (write-through semantics so `dout == mem[addr]` holds continuously).
    - If `rw == 0` or `readOnly == true`, rising `clk` does not mutate `mem`.
    - Transitions on `din0..din7` or `rw` without a rising `clk` edge never mutate `mem` or `dout`, protecting memory from combinational decode glitches and setup-time skew.
  - **On-Demand Inspection & Live Editing (`WriteMemory` RPC)**: `ReadMemory` and `WriteMemory` Worker RPCs read/overwrite live `mem[0..65536]` slices on demand (`WriteMemory` succeeds regardless of `readOnly` when explicitly unlocked in Modal D). When `WriteMemory` mutates `mem` at or covering the currently addressed `addr`, the engine **MUST** also queue/sync `dout` (evaluating on the next tick `T + 1` if `mem[addr] != dout_current`, without synchronously advancing `current_tick` or `node_states`).
  - **Idle-Jump Guard (`needs_tick_work`)**: Returns `true` whenever `mem[addr] != dout_current` or `curr_clk != prev_clk`.
  - **Live Hot-Reload (`REQ-SIM-011`)**: Preserves live `mem[0..65536]`, `dout_current`, and `prev_clk` across matching `(ComponentId, typeId)` while updating `readOnly` and `initialChunks` (for subsequent `Reset`).
- **Configurable Properties**:
  - `readOnly?: boolean` (default `false`) — when `true`, operates as ROM (ignores `rw == 1` simulation clock edges and opens Modal D with ROM protection locked).
  - `initialChunks?: readonly MemoryChunkDto[]` (omitted when empty) — sparse non-zero initial byte runs `{ offset: number; dataB64: string }` (`offset` integer `0..65535`, RFC 4648 base64 `dataB64` decoding to `1..=65536` bytes with `offset + len <= 65536`) persisted compactly per **REQ-STOR-007**.

---

## 8. Non-Simulation Schematic Annotations & Net Tunnels

The items in this section are **schematic/compiler annotations** rather than `COMP-NNN` simulation primitives: they are tracked under **REQ-NET-007** (`port_input`, `port_output`), **REQ-NET-008** (`anno_tunnel`), **REQ-EDIT-009** (`anno_box`, `anno_label`), and **REQ-EDIT-010** (`anno_note`, `anno_inline_note`), and are stripped prior to `FlattenedNetlist` upload (**ARCH-003**) so they never enter `sim-core` or `sim-wasm`.

| Requirement ID | Code Identifier (`typeId`) | Name | Category | Default `W × H` | Pins (`In / Out`) | Rotation |
| :--- | :--- | :--- | :--- | :---: | :---: | :---: |
| **REQ-NET-007** | `port_input` | Input Port | Subcircuit Ports | `2 × 2` | `0 / 1` (`out`) | `0°`–`270°` |
| **REQ-NET-007** | `port_output` | Output Port | Subcircuit Ports | `2 × 2` | `1` (`in`) `/ 0` | `0°`–`270°` |
| **REQ-NET-008** | `anno_tunnel` | Net Tunnel | Subcircuit Ports | `2 × 2` | `1` (`io`) `/ 0` | `0°`–`270°` |
| **REQ-EDIT-009** | `anno_box` | Box | Annotations | `8 × 6` (`2..100`) | `0 / 0` | Upright `0°` only |
| **REQ-EDIT-009** | `anno_label` | Label | Annotations | `4 × 1` (dynamic text width) | `0 / 0` | Upright `0°` only |
| **REQ-EDIT-010** | `anno_note` | Note | Annotations | `2 × 2` (fixed) | `0 / 0` | Upright `0°` only |
| **REQ-EDIT-010** | `anno_inline_note` | Inline Note | Annotations | `10 × 6` (`2..100`) | `0 / 0` | Upright `0°` only |

### Subcircuit Port Markers (`port_input`, `port_output` — `REQ-NET-007`)
- **Code Identifiers (`typeId`)**: `port_input` (East `out` pin at `(2, 1)`), `port_output` (West `in` pin at `(0, 1)`), `2 × 2` footprint, supporting `0°`/`90°`/`180°`/`270°` rotation (**REQ-EDIT-003**) and required `label` pin naming (**REQ-COMP-004**).
- **Behavior**: Zero standalone simulation effect; stripped during `compileSchematic` (**ARCH-003**) and aliased with zero tick delay when flattening custom ICs (**REQ-NET-005**).

### Net Tunnel (`anno_tunnel` — `REQ-NET-008`)
- **Code Identifier (`typeId`)**: `anno_tunnel` (Palette Category: `'Subcircuit Ports'`, `2 × 2` grid footprint, default `label: ''`, `defaultParams: {}`).
- **Pins & Rotation**:
  - Single 1-bit schematic/compiler alias pin `io` (index `0`, `localX: 0, localY: 1` at `0°`).
  - Supports `0°`/`90°`/`180°`/`270°` rotation (**REQ-EDIT-003**) with rotated `io` pin world offset `(0, 1)` at `0°` (tag points East), `(1, 0)` at `90°` (points South), `(2, 1)` at `180°` (points West), and `(1, 2)` at `270°` (points North).
- **Visual Style**:
  - `2 × 2` (`48 × 48px`) pentagonal net-tag body with compact `"NET"` inner glyph and upright trimmed `label` rendered externally in `labelLayer` via `getComponentLabelAnchor`. When `comp.label.trim() === ''`, displays an amber `#F59E0B` outline and `'! Needs label'` warning pill on canvas and a validation notice in the Property Inspector.
- **Compiler & Scope Isolation**:
  - Purely a schematic/compiler net-aliasing marker stripped prior to `FlattenedNetlist` (**ARCH-003**) with zero `sim-core`/IPC involvement and zero tick delay.
  - Inside `compileScope()` (`web/src/core/compiler.ts`), all `anno_tunnel` pins within the **same schematic scope** (never crossing Custom IC boundaries or sibling Custom IC instances) sharing the same non-empty trimmed, case-sensitive `label` (`comp.label.trim()`) are unioned into the same `NodeId`, participating normally in `MULTI_DRIVER_CONTENTION` (**REQ-NET-002**) and live wire-state tinting (**REQ-REND-002**).
  - Tunnels with empty or whitespace-only `label` remain electrically isolated, and `anno_tunnel` is **never** treated as a Custom IC external port (`port_input`/`port_output`, **REQ-NET-007**). `pinned` is not eligible.

### Organizational Box (`anno_box` — `REQ-EDIT-009`)
- **Code Identifier (`typeId`)**: `anno_box` (Palette Category: `'Annotations'`, default `label: 'Group'`).
- **Visual Style & Layering**:
  - Semi-transparent rectangular organizational frame (`#161b22` at `alpha = 0.25`, `1.5px` `#6e7681` border in `'dashed'` or `'solid'` style, top-left inside header displaying `label`).
  - Always rendered in `annotationBackLayer` strictly behind wires, junctions, components, and floating labels.
  - Always remains upright (`0°` rotation; `RotateComponentsCommand` skips `anno_box`).
  - Default footprint: `8 × 6` grid units; interactively resizable via 4 corner handles (`NW`, `NE`, `SW`, `SE`) or Inspector steppers.
- **Inputs & Outputs**: None (`0` inputs, `0` outputs; zero simulation effect).
- **Hit-Testing & Selection**:
  - **Hollow interior**: clicking or marquee-dragging strictly inside the box interior selects components/wires inside without selecting the box.
  - Clicks on the border perimeter (`±hitTol`) or top-left header label rect select/drag the box (`hitTestCanvasPoint` lowest priority after resize handles, actuators, pins, components, wires, and `anno_label`); marquee selects `anno_box` only when intersecting any of its 4 border edges or header label rect.
- **Configurable Properties**:
  - `width?: number`: integer `2..100` (default `8`) — box width in grid units.
  - `height?: number`: integer `2..100` (default `6`) — box height in grid units.
  - `lineStyle?: 'dashed' | 'solid'` (default `'dashed'`) — border stroke pattern.

### Floating Label (`anno_label` — `REQ-EDIT-009`)
- **Code Identifier (`typeId`)**: `anno_label` (Palette Category: `'Annotations'`, default `label: 'Label'`).
- **Visual Style & Layering**:
  - Borderless floating schematic text rendered in `labelLayer` (above `anno_box` and wires; `#e6edf3` default, `#93c5fd` selected), always upright at `0°` rotation.
  - Placement footprint `4 × 1` grid units; dynamic canvas hit-box `max(2u, measuredTextWidth) × 1u`.
- **Inputs & Outputs**: None (`0` inputs, `0` outputs; zero simulation effect).
- **Configurable Properties**:
  - `fontSize?: 'sm' | 'md' | 'lg'` (default `'md'`, mapped to `sm = 12px`, `md = 14px`, `lg = 18px`).
  - Common `label: string` (**REQ-COMP-004**, displayed as **Text** in the Property Inspector).

### Compact Note (`anno_note` — `REQ-EDIT-010`)
- **Code Identifier (`typeId`)**: `anno_note` (Palette Category: `'Annotations'`, default `label: 'Note'`).
- **Visual Style & Layering**:
  - Compact `2 × 2` grid-unit (`48 × 48px`) folded-corner card inset `6px` from grid edges (`10 × 10px` dog-ear flap + `"NOTE"` micro-badge) rendered in `componentLayer`, locked upright at `0°` rotation (`RotateComponentsCommand` skips `anno_note`).
  - Displays `3` crisp horizontal line bars when `(params.text ?? '').trim().length > 0` (populated) or `2` dimmed dashed placeholder lines when empty.
  - Optional `label: string` (**REQ-COMP-004**) renders upright `0°` centered below the card in `labelLayer` (hidden when empty, LOD-gated below `zoom = 0.35` unless selected).
- **Inputs & Outputs**: None (`0` inputs, `0` outputs; stripped in `compileSchematic` per **ARCH-003** with zero simulation effect).
- **Hit-Testing & Modal Access**:
  - Solid `2 × 2` bounds tested in `hitTestCanvasPoint` at **Priority `3`** (above wires, `anno_label`, `anno_box`, and `anno_inline_note`, below pins and inner-actuators) so wires behind the card do not intercept clicks.
  - Double-clicking in Select mode (`V`, including read-only Custom IC Peek) or clicking **`Edit Note Text...`** / **`View Note Text...`** in the Property Inspector opens **Modal E (`NoteEditorModal`, `REQ-UI-007`)**.
- **Configurable Properties**:
  - `text?: string` (default `''`) — normalized plain-text multiline note body (`\r\n?` $\rightarrow$ `\n`, ASCII control characters stripped except `\n`/`\t`, max `16,384` characters; zero rich text).
  - Common `label: string` (**REQ-COMP-004**) — optional single-line caption/title.

### Inline Note (`anno_inline_note` — `REQ-EDIT-010`)
- **Code Identifier (`typeId`)**: `anno_inline_note` (Palette Category: `'Annotations'`, default `label: 'Inline Note'`).
- **Visual Style & Layering**:
  - Semi-transparent rectangular region (`#161b22` at `alpha = 0.25`, `1.5px` `#6e7681` border in `'dashed'` or `'solid'` style, default `10 × 6` grid units, interactively resizable via 4 corner handles across `2..100`), locked upright at `0°` rotation.
  - When `label.trim().length > 0`, renders a single-line top-left header (`11px` mono semi-bold) + `1px` `#30363d` hairline divider at `y + 24px`; when `label.trim() === ''`, the header collapses and body text starts at `y + 8px`.
  - Renders wrapped, clipped plain-text monospace `params.text` (`8px` horizontal padding, `breakWords: true`, explicit `\n` preserved, `sm = 12px` / `md = 14px` / `lg = 18px`, placeholder `"[Double-click to edit note...]"` when empty & selected) together with the frame and header inside **`annotationBackLayer`** strictly behind `wireLayer`, `junctionLayer`, `componentLayer`, and `labelLayer` so wires and logic gates remain unobstructed in front.
- **Inputs & Outputs**: None (`0` inputs, `0` outputs; stripped in `compileSchematic` per **ARCH-003** with zero simulation effect).
- **Hit-Testing, Marquee & Modal Access**:
  - **Hollow unoccupied interior**: `hitTestCanvasPoint` checks `anno_inline_note` at **Priority `6`** (border perimeter `±hitTol`, top-left header rect, OR `getInlineNoteBodyHitRect` rendered text/empty-prompt rect) so wires/components inside win and unoccupied interior allows marquee drags; `marqueeSelect` uses hollow-interior border + header intersection only.
  - Double-clicking the header, border, or body text in Select mode (`V`, including read-only Custom IC Peek) or clicking **`Edit Note Text...`** / **`View Note Text...`** in the Property Inspector opens **Modal E (`NoteEditorModal`, `REQ-UI-007`)**.
- **Configurable Properties**:
  - `width?: number`: integer `2..100` (default `10`) — region width in grid units.
  - `height?: number`: integer `2..100` (default `6`) — region height in grid units.
  - `lineStyle?: 'dashed' | 'solid'` (default `'dashed'`) — border stroke pattern.
  - `fontSize?: 'sm' | 'md' | 'lg'` (default `'sm'`, mapped to `sm = 12px`, `md = 14px`, `lg = 18px`) — monospace body font size.
  - `text?: string` (default `''`) — normalized plain-text multiline note body (max `16,384` characters; zero rich text).
  - Common `label: string` (**REQ-COMP-004**) — optional single-line header label.
