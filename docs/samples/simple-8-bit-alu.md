# SAMPLE-07: Simple 8-Bit ALU

- **Sample ID**: `SAMPLE-07`
- **Slug (`id`)**: `simple-8-bit-alu`
- **Title**: `Simple 8-Bit ALU`
- **Static Bundle Path**: `/samples/simple-8-bit-alu.json`
- **Normative Coverage**: **REQ-STOR-005**, **REQ-STOR-009**, **REQ-EDIT-009**, **REQ-EDIT-010**, **REQ-COMP-001**, **COMP-010**, **COMP-018**, **COMP-021**, **COMP-033**
- **Decision Log Reference**: [decision-log/009-storage-zoom-pinning-placement-and-alu-sample.md §5](../../decision-log/009-storage-zoom-pinning-placement-and-alu-sample.md#5-r5--simple-8-bit-alu-sample-sample-07-req-stor-009--e2e-file-cap), [decision-log/010-pinned-hud-global-toggle-and-sample-layout.md §4](../../decision-log/010-pinned-hud-global-toggle-and-sample-layout.md#4-sample-07-simple-8-bit-alujson-non-overlapping-status-led-layout-009-51-superseded-req-stor-009), & [decision-log/011-multiline-note-elements.md §5](../../decision-log/011-multiline-note-elements.md#5-sample-07-alu-sample-consolidation-webpublicsamplessimple-8-bit-alujson-req-stor-009)

---

## 1. Description

**Manifest Description**: *"Demonstrates the 8-bit combinational ALU with three 8-bit inputs (A, B, Opcode [2:0]), an 8-bit output scope, and four status flag LEDs (ZERO, CARRY, NEG, OVF)."*

This sample wires three interactive `8-Bit Input Config` sources (`Operand A`, `Operand B`, and 3-bit `Opcode [2:0]`) into the built-in `8-Bit ALU` (**COMP-033** `arith_alu_8`), driving an `8-Bit Scope` (`Result`) and four color-coded status flag LEDs (`ZERO`, `CARRY`, `NEG`, `OVF`) with zero wire crossings. On load, default inputs `A = 5`, `B = 3`, and `Opcode = 000` (`ADD`) settle in `1` simulation tick to `Result = 8` with all four status flags low (`0`).

---

## 2. Circuit Architecture & Components

### 2.1 Component Inventory

| Role | `typeId` | Qty | Configuration / Properties | Notes |
| :--- | :--- | :---: | :--- | :--- |
| **Operand A** | `io_input_8` (**COMP-018**) | 1 | `label: "Operand A"`, `value: 5`, `radix: "dec"` | `out0..out7` drive `ALU.a0..a7` |
| **Operand B** | `io_input_8` (**COMP-018**) | 1 | `label: "Operand B"`, `value: 3`, `radix: "dec"` | `out0..out7` drive `ALU.b0..b7` |
| **Opcode Selector** | `io_input_8` (**COMP-018**) | 1 | `label: "Opcode [2:0]"`, `value: 0`, `radix: "bin"` | `out0..out2` drive `ALU.op0..op2`; `out3..out7` intentionally unconnected |
| **8-Bit Combinational ALU** | `arith_alu_8` (**COMP-033**) | 1 | `label: "ALU"` | Strictly combinational (`1` tick delay); live opcode badge |
| **Output Scope** | `io_scope_8` (**COMP-021**) | 1 | `label: "Result"`, `radix: "dec"`, `signed: false` | `in0..in7` driven by `ALU.out0..out7` |
| **ZERO Flag LED** | `io_led` (**COMP-010**) | 1 | `label: "ZERO"`, `color: "green"` | Driven by `ALU.zero` |
| **CARRY Flag LED** | `io_led` (**COMP-010**) | 1 | `label: "CARRY"`, `color: "yellow"` | Driven by `ALU.carry` |
| **NEG Flag LED** | `io_led` (**COMP-010**) | 1 | `label: "NEG"`, `color: "blue"` | Driven by `ALU.neg` |
| **OVF Flag LED** | `io_led` (**COMP-010**) | 1 | `label: "OVF"`, `color: "red"` | Driven by `ALU.ovf` |

**Total Primitive Count**: `9` active primitives (`+` organizational `anno_box`, `anno_label`, and `anno_inline_note` annotations; `customIcs: []`).

### 2.2 Wiring & Zero-Crossing Routing

- **Inputs (West of `ALU` at `(18, 4)`)**:
  - `Operand A` (`(4, 2)`): `out0..out7` (`x = 9, y = 3..10`) route via staggered non-crossing vertical channels to `ALU.a0..a7` (`x = 18, y = 5..12`).
  - `Operand B` (`(4, 13)`): `out0..out7` (`x = 9, y = 14..21`) route via `8` straight horizontal wires to `ALU.b0..b7` (`x = 18, y = 14..21`).
  - `Opcode [2:0]` (`(4, 24)`): `out0..out2` (`x = 9, y = 25..27`) route via staggered non-crossing channels (`x = 11, 13, 15`) up to `ALU.op0..op2` (`x = 18, y = 23..25`). **`out3..out7` (`y = 28..32`) remain intentionally unconnected** (only low 3 bits `op[2:0]` select the 8 ALU operations).
- **Outputs & Status LEDs (East of `ALU`)**:
  - `Result` (`(32, 8)`): `in0..in7` (`x = 32, y = 9..16`) connect via `8` straight horizontal wires from `ALU.out0..out7` (`x = 24, y = 9..16`).
  - Status LEDs (`x = 32`, `4u` vertical pitch giving `>= 20px` clear below `Result` at `y = 8..17` and between every LED so upward labels never collide) fan out via descending zero-crossing staircase channels (`x = 30, 29, 28, 27`, clearing `anno_box id: 2` at `x = 26`) from `ALU` East pins (`x = 24, y = 18..21`):
    - `ZERO` (`(32, 19)`, `in @(32, 20)`, `green`) $\leftarrow$ `ALU.zero` (`(24, 18) -> (30, 18) -> (30, 20) -> (32, 20)`)
    - `CARRY` (`(32, 23)`, `in @(32, 24)`, `yellow`) $\leftarrow$ `ALU.carry` (`(24, 19) -> (29, 19) -> (29, 24) -> (32, 24)`)
    - `NEG` (`(32, 27)`, `in @(32, 28)`, `blue`) $\leftarrow$ `ALU.neg` (`(24, 20) -> (28, 20) -> (28, 28) -> (32, 28)`)
    - `OVF` (`(32, 31)`, `in @(32, 32)`, `red`) $\leftarrow$ `ALU.ovf` (`(24, 21) -> (27, 21) -> (27, 32) -> (32, 32)`)

---

## 3. Functional Requirements & Signal Behavior

### 3.1 Opcode Truth Table & Status Flag Semantics (`COMP-033`)

For inputs $A, B \in \{0..255\}$ and 3-bit opcode $\text{op} = \text{Opcode}[2:0] \in \{0..7\}$ (`1 simulation tick` propagation delay per **REQ-SIM-004**):

| `op[2:0]` | Mnemonic | Operation (`Result` 8-bit) | `CARRY` (`yellow`) | `OVF` (`red`) |
| :---: | :--- | :--- | :--- | :--- |
| `000` (`0`) | `ADD` | `(A + B) & 0xFF` | `1` if `A + B > 255` else `0` | `1` on signed 8-bit overflow |
| `001` (`1`) | `SUB` | `(A - B) & 0xFF` | `1` if `A < B` (borrow) else `0` | `1` on signed 8-bit overflow |
| `010` (`2`) | `ROL` | `((A << 1) \| (A >> 7)) & 0xFF` | `(A >> 7) & 1` | `0` |
| `011` (`3`) | `ROR` | `((A >> 1) \| (A << 7)) & 0xFF` | `A & 1` | `0` |
| `100` (`4`) | `AND` | `A & B` | `0` | `0` |
| `101` (`5`) | `OR` | `A \| B` | `0` | `0` |
| `110` (`6`) | `XOR` | `A ^ B` | `0` | `0` |
| `111` (`7`) | `NEG` | `(!A + 1) & 0xFF` | `1` if `A != 0` else `0` | `1` if `A == 0x80` (`128`) else `0` |

- **Universal Flags**: `ZERO` (`green`) = `1` iff `Result == 0x00`; `NEG` (`blue`) = `(Result >> 7) & 1`.
- **Upper Selector Bits Ignored**: Setting bits `[7:3]` on `Opcode [2:0]` (e.g., `value = 8` vs `value = 0`) has zero effect on `ALU` because `out3..out7` are intentionally unwired.

---

## 4. Organizational Annotations & Layout

- **`anno_box` Regions** (**REQ-EDIT-009**):
  1. `Inputs (A, B, Opcode)` (`id: 1`, `(1, 0)`, `10 × 37`) — frames `Operand A`, `Operand B`, and `Opcode [2:0]`.
  2. `8-Bit Combinational ALU` (`id: 2`, `(16, 1)`, `10 × 27`) — frames `arith_alu_8` (`ALU`).
  3. `Output & Status Flags` (`id: 3`, `(30, 5)`, `width: 10`, `height: 30`, spanning `y: 5..35`) — frames `Result` (`io_scope_8`) and the four `4u`-pitched status `io_led` indicators cleanly above `anno_box` `id: 1` (`y = 37`).
- **`anno_inline_note` Opcode Reference** (**REQ-EDIT-010**):
  - `id: 4` (`(42, 5)`, `width: 18`, `height: 10`, `lineStyle: "solid"`, `fontSize: "sm"`, header `label: "Opcode Reference (op[2:0])"`) — consolidates all 8 opcode mnemonics (`000 ADD : A + B` through `111 NEG : -A (2's comp)`) into a single multiline `params.text` inline note region.
- **`anno_label` Callouts** (**REQ-EDIT-009**):
  - `id: 14` (`(2, 34)`, `"op[2:0] only; bits [7:3] unused"` inside `Inputs`).

---

## 5. E2E Verification Criteria

An automated E2E test suite verifying `SAMPLE-07` under the real Rust/Wasm simulation engine (`WasmSimBackend`) and `MockSimBackend` **MUST** assert:

1. **Bundle, Inventory & Zero-Crossing Geometry**:
   - `/samples/simple-8-bit-alu.json` passes `importProjectBundle()` (`customIcs: []`, zero `port_input`/`port_output`) and `compileSchematic()` with zero errors/warnings, zero mid-wire pin crossings (`T5-P7-13`), zero wire crossings, exact active primitive inventory (`3 × io_input_8`, `1 × arith_alu_8`, `1 × io_scope_8`, `4 × io_led` with `green`/`yellow`/`blue`/`red`), and exact annotation inventory (`3 × anno_box`, `1 × anno_label`, `1 × anno_inline_note` at `id: 4` `(42, 5)` `18 × 10` holding the 8-line Opcode Reference).
2. **Default Load Vector (`A = 5, B = 3, OP = 0`)**:
   - After `1` simulation tick (`Tick(1)`), `Result === 8`, `ZERO === 0`, `CARRY === 0`, `NEG === 0`, `OVF === 0`.
3. **All 8 Opcodes & Status Flag Vectors (`ByteSet` Pokes, `1` Tick Settle Each)**:
   - `OP = 1` (`SUB`), `A = 5, B = 5` $\rightarrow$ `Result = 0`, `ZERO = 1`, `CARRY = 0`, `NEG = 0`, `OVF = 0`.
   - `OP = 0` (`ADD`), `A = 200, B = 100` $\rightarrow$ `Result = 44`, `ZERO = 0`, `CARRY = 1`, `NEG = 0`, `OVF = 0`.
   - `OP = 0` (`ADD`), `A = 127, B = 1` $\rightarrow$ `Result = 128`, `ZERO = 0`, `CARRY = 0`, `NEG = 1`, `OVF = 1`.
   - `OP = 2` (`ROL`), `A = 0x81` $\rightarrow$ `Result = 0x03`, `CARRY = 1`.
   - `OP = 3` (`ROR`), `A = 0x81` $\rightarrow$ `Result = 0xC0`, `CARRY = 1`, `NEG = 1`.
   - `OP = 4/5/6` (`AND`/`OR`/`XOR`), `A = 0xAA, B = 0x55` $\rightarrow$ `0x00 (Z=1)`, `0xFF (N=1)`, `0xFF (N=1)`.
   - `OP = 7` (`NEG`), `A = 0x80` $\rightarrow$ `Result = 0x80`, `CARRY = 1`, `NEG = 1`, `OVF = 1`.
   - `OP = 8` (`(8 & 7) == 0` with upper bit `3` high), `A = 5, B = 3` $\rightarrow$ identical to `OP = 0` (`Result = 8`), confirming `out3..out7` are unwired.
4. **Reset & Backend Parity**:
   - `workspace.reset()` restores `A = 5, B = 3, OP = 0` (`Result = 8`, all flags `0`); `WasmSimBackend` and `MockSimBackend` produce identical outputs across all test vectors.
