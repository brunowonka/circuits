# SAMPLE-08: Simple 8-Bit CPU: ASCII Glyph Renderer

- **Sample ID**: `SAMPLE-08`
- **Slug (`id`)**: `simple-cpu-ascii-dot-matrix`
- **Title**: `Simple 8-Bit CPU: ASCII Glyph Renderer`
- **Static Bundle Path**: `/samples/simple-cpu-ascii-dot-matrix.json`
- **Generator Script**: [`scripts/generate-cpu-sample.mjs`](../../scripts/generate-cpu-sample.mjs) (`--check` verifies byte-identical reproducibility)
- **Normative Coverage**: **REQ-STOR-005**, **REQ-STOR-007**, **REQ-STOR-010**, **REQ-NET-008**, **REQ-EDIT-009**, **REQ-EDIT-010**, **REQ-REND-006**, **COMP-033**, **COMP-035**–**COMP-047**
- **Decision Log Reference**: [decision-log/013-cpu-sample-circuit.md](../../decision-log/013-cpu-sample-circuit.md)

---

## 1. Description

**Manifest Description**: *"Executes a stored 16-bit machine-code program from 64 KiB ROM on a 4-phase 8-bit CPU, caching keystrokes in Data RAM and blitting 16×16 ASCII font bitmaps onto the dot matrix."*

This sample implements a complete stored-program 8-bit Harvard-architecture CPU constructed strictly from built-in simulation primitives (`38` active ICs), named Net Tunnels (`anno_tunnel`), and organizational annotations (`anno_box`, `anno_label`, `anno_inline_note`). On boot, the CPU executes a 50-instruction (`100`-byte) machine-code program stored in `PROG_FONT_ROM` (`mem_rw_64k`, `readOnly: true`), polls `ASCII_KEY` (`io_ascii_input`, initial `'A'` = `0x41`), caches `last_char` (`RAM[0x0000]`) and `render_count` (`RAM[0x0001]`) in `DATA_RAM` (`mem_rw_64k`, `readOnly: false`), looks up each character's `16×16` raster bitmap in ROM (`0x2000..0x7E1F` via zero-multiply `MAR_HI:Rs` page indexing), and blits all `256` pixels onto `DOT_MATRIX` (`io_dot_matrix_16`, `color: "green"`, `pinned: true`).

---

## 2. Circuit Architecture & Components

### 2.1 Component Inventory (`38` Active Primitives)

| Functional Region (`anno_box`) | Role / Label | `typeId` | Qty | Configuration / Notes |
| :--- | :--- | :--- | :---: | :--- |
| **1. Clock, Reset & 4-Phase Control** | `SYS_CLK` | `io_clock` (**COMP-009**) | 1 | `halfPeriodTicks: 5` (`10` ticks/phase, `40` ticks/instruction) |
| | `RESET` | `io_button` (**COMP-007**) | 1 | Drives global async `RST` |
| | `VCC` | `io_const_1` (**COMP-047**) | 1 | Constant `1` tie-off rail |
| | `PHASE` | `seq_ring_4` (**COMP-041**) | 1 | One-hot `T0, T1, T2, T3` sequencer |
| **2. Program Counter & 64 KiB ROM** | `PC` | `seq_pc_8` (**COMP-039**) | 1 | 8-bit program counter (`inc = T0 \| T1`, `load = BR_TAKE`) |
| | `PC_INC_OR`, `T23_OR` | `gate_or` (**COMP-004**) | 2 | Fetch increment & `LDF` active window (`T2 \| T3`) |
| | `LDF_EXEC_AND` | `gate_and` (**COMP-002**) | 1 | `OP_LDF & (T2 \| T3)` |
| | `BR_TAKE_AND` | `gate_and_4` (**COMP-028**) | 1 | `T3 & OP_BR & BR_COND_MET & VCC` |
| | `ROM_ALO_MUX`, `ROM_AHI_MUX` | `mux_2to1_8` (**COMP-025**) | 2 | Switches ROM address between `[0x00:PC]` and `[MAR_HI:QB]` |
| | `PROG_FONT_ROM` | `mem_rw_64k` (**COMP-035**) | 1 | `readOnly: true`, canonical RFC 4648 sparse `initialChunks` |
| | `IR`, `IMM` | `seq_reg_8` (**COMP-037**) | 2 | Latched on `T0` (`IR`) and `T1` (`IMM`) |
| | `OP_DEC` | `dec_3to8` (**COMP-043**) | 1 | Decodes `IR[7:5]` into `OP_LDI`..`OP_BR` |
| **3. ALU, Register File & Writeback** | `REGFILE` | `seq_regfile_4x8` (**COMP-040**) | 1 | `R0..R3` (`wa/ra = IR[4:3]`, `rb = IR[2:1]`); `qa` aligned 1:1 with `ALU.a` |
| | `ALU_B_MUX` | `mux_2to1_8` (**COMP-025**) | 1 | Selects `QB` (`imm=0`) or `IMM` (`imm=1`) |
| | `ALU_OP_MUX` | `mux_2to1_4` (**COMP-024**) | 1 | Selects `IMM[2:0]` (`imm=0`) or `000 ADD` (`imm=1`) |
| | `ALU` | `arith_alu_8` (**COMP-033**) | 1 | 8-bit combinational ALU (`ADD/SUB/ROL/ROR/AND/OR/XOR/NEG`) |
| | `FLAGS` | `seq_reg_4` (**COMP-038**) | 1 | Latches `[zero, carry, neg, ovf]` on `T3 & OP_ALU` |
| | `FLAGS_WE_AND`, `RF_WE_AND` | `gate_and` (**COMP-002**) | 2 | `T3`-gated write-enable strobes |
| | `NOT_Z` | `gate_not` (**COMP-001**) | 1 | Produces `FLAG_NZ = !FLAG_Z` |
| | `BR_COND_MUX` | `mux_4to1_1` (**COMP-026**) | 1 | Selects `[VCC, FLAG_Z, FLAG_NZ, FLAG_C]` by `IR[4:3]` |
| | `RF_WE_MUX`, `WB_SEL1_MUX` | `mux_8to1_1` (**COMP-045**) | 2 | Opcode writeback enable & MUX high select bit |
| | `WB_SEL0_OR` | `gate_or` (**COMP-004**) | 1 | `OP_LDM \| OP_IN` |
| | `IMM_OR_ROM_MUX` | `mux_2to1_8` (**COMP-025**) | 1 | Selects `IMM` (`LDI`) or `ROM_D` (`LDF`) |
| | `WB_MUX` | `mux_4to1_8` (**COMP-044**) | 1 | Writeback channels: `0=ALU`, `1=RAM`, `2=IMM/ROM`, `3=ASCII_KEY` |
| **4. Data RAM (64 KiB R/W)** | `RAM_RW_AND` | `gate_and` (**COMP-002**) | 1 | `T3 & OP_STM` |
| | `DATA_RAM` | `mem_rw_64k` (**COMP-035**) | 1 | `readOnly: false`, `a[7:0] = IMM`, `a[15:8] = 0`, `din = QB` |
| **5. I/O Ports & 16×16 Dot Matrix** | `ASCII_KEY` | `io_ascii_input` (**COMP-046**) | 1 | `value: 65` (`'A'`), `pinned: true` |
| | `OUT_EN_AND` | `gate_and` (**COMP-002**) | 1 | `T3 & OP_OUT` |
| | `PORT_DEC` | `dec_2to4` (**COMP-042**) | 1 | Decodes `IR[4:3]` into `p0..p3` (`OUT_MAR_HI`, `OUT_DOT_XY`, `OUT_DOT_PIX`, `OUT_DOT_CLR`) |
| | `MAR_HI`, `DOT_XY` | `seq_reg_8` (**COMP-037**) | 2 | Font page (`p0`) and pixel raster address (`p1`) |
| | `DOT_CLR_OR` | `gate_or` (**COMP-004**) | 1 | `OUT_DOT_CLR \| RST` |
| | `DOT_MATRIX` | `io_dot_matrix_16` (**COMP-036**) | 1 | `color: "green"`, `pinned: true`, `a = DOT_XY`, `val = QB[7]`, `clk = p2` |

**Total Primitive Count**: `38` active primitives (`+` `anno_tunnel` portals, `5` `anno_box` regions, `4` `anno_label` callouts, and `1` `anno_inline_note` ISA/memory/port reference card; `customIcs: []`).

### 2.2 Corner HUD Pinning (`REQ-REND-006`)

Only `ASCII_KEY` (`io_ascii_input`, `{ value: 65, pinned: true }`) and `DOT_MATRIX` (`io_dot_matrix_16`, `{ color: 'green', pinned: true }`) are pinned by default so the user can type live ASCII characters and observe the green `16×16` glyph output at `100%` scale in the top-right Corner HUD even when zoomed out to view the entire CPU.

---

## 3. Instruction Set, Harvard Memory Map & Timing

### 3.1 16-Bit Instruction Format (`IR` + `IMM`)

- **Byte 0 (`IR`)**: `[7:5] = op (0..7)`, `[4:3] = rd / cond / port (0..3)`, `[2:1] = rs (0..3)`, `[0] = imm_mode`.
- **Byte 1 (`IMM`)**: 8-bit immediate, Data RAM address (`[0x00:IMM]`), ROM branch target, or `ALU` opcode (`IMM[2:0]` when `imm_mode == 0`).

| `op[2:0]` | Mnemonic | Operation | Writeback / Side Effect |
| :---: | :--- | :--- | :--- |
| `000` (`0`) | `LDI Rd, imm8` | `R[rd] ← IMM` | `WB = 2` (`IMM`), `RF_WE = 1` |
| `001` (`1`) | `ALU Rd, Rs` / `ADDI Rd, imm8` | `imm=0`: `R[rd] ← ALU(R[rd], R[rs], IMM[2:0])`; `imm=1`: `R[rd] ← R[rd] + IMM` | `WB = 0` (`ALU.out`), `RF_WE = 1`, `FLAGS_WE = 1` |
| `010` (`2`) | `LDM Rd, [imm8]` | `R[rd] ← RAM[0x00:IMM]` | `WB = 1` (`RAM_D`), `RF_WE = 1` |
| `011` (`3`) | `STM [imm8], Rs` | `RAM[0x00:IMM] ← R[rs]` | `RAM_RW = 1` |
| `100` (`4`) | `LDF Rd, Rs` | `R[rd] ← ROM[MAR_HI : R[rs]]` | `WB = 2` (`ROM_D`), `RF_WE = 1` |
| `101` (`5`) | `IN  Rd` | `R[rd] ← ASCII_KEY` | `WB = 3` (`ASCII_IN`), `RF_WE = 1` |
| `110` (`6`) | `OUT port, Rs` | `p0`: `MAR_HI ← R[rs]`; `p1`: `DOT_XY ← R[rs]`; `p2`: pixel clock (`val = R[rs][7]`); `p3`: clear matrix | `PORT_DEC.en = T3 & OP_OUT` |
| `111` (`7`) | `BR  cond, target8` | If `[1, Z, !Z, C][cond] == 1`: `PC ← IMM` | `PC.load = T3 & OP_BR & BR_COND_MET` |

### 3.2 Memory Map & `16×16` Font Format

- **`PROG_FONT_ROM` (`mem_rw_64k`, `readOnly: true`)**:
  - `0x0000..0x0063`: `50`-instruction (`100`-byte) boot, polling, and `16×16` raster blit program (`LDI R0, 0` → `STM [0x00], R0` → `STM [0x01], R0` → `poll_loop` → `on_new_char` → `byte_loop` × `32` bytes × `8` pixels).
  - `0x2000..0x7E1F`: `95` printable ASCII characters (`0x20..0x7E`), each stored at page `(ascii << 8)` as `32` bytes (`16` rows × `2` bytes/row, MSB-first raster order upscaled `2×2` from a crisp `8×8` monospace font; `' '` `0x20` is `32 × 0x00`).
- **`DATA_RAM` (`mem_rw_64k`, `readOnly: false`, `initialChunks` omitted)**:
  - `0x0000`: `last_char` (initialized to `0x00` by the boot preamble, updated to the active ASCII byte before rendering).
  - `0x0001`: `render_count` (incremented via `LDM` → `ADDI 1` → `STM` on every character render).

### 3.3 4-Phase Timing Budget (`halfPeriodTicks = 5`)

- `T0` (`10` ticks): Fetch opcode into `IR` (`PC += 1`).
- `T1` (`10` ticks): Fetch operand/address into `IMM` (`PC += 1`).
- `T2` (`10` ticks): Combinational decode, `REGFILE` read, `ALU`, `DATA_RAM` read, and `LDF` font ROM lookup settle comfortably within `7` ticks (`3+` ticks margin before `T3`).
- `T3` (`10` ticks): `OUT` I/O strobes (`DOT_MATRIX.clk` on `p2`) pulse mid-`T3`, and on `T3 → T0` rising `CLK`, `REGFILE`, `FLAGS`, `DATA_RAM`, `MAR_HI`, `DOT_XY`, and `PC` branch load commit simultaneously.
- **Render Cycle Budget**: Boot + initial `'A'` takes `1,135` instructions × `40` ticks = **`45,400` ticks** (`<= 50,000` ticks per character render).

---

## 4. Organizational Annotations & Layout

- **`anno_box` Regions** (**REQ-EDIT-009**):
  1. `Clock, Reset & 4-Phase Control` (`(2, 2)`, `46 × 25`, `dashed`)
  2. `Program Counter & 64 KiB ROM` (`(50, 2)`, `100 × 58`, `dashed`)
  3. `ALU, Register File & Writeback` (`(152, 2)`, `100 × 86`, `dashed`)
  4. `Data RAM (64 KiB R/W)` (`(2, 29)`, `46 × 52`, `dashed`)
  5. `I/O Ports & 16x16 Dot Matrix` (`(50, 62)`, `100 × 44`, `solid`)
- **`anno_inline_note`** (**REQ-EDIT-010**):
  - `8-Bit CPU ISA, Memory & Port Map` (`(152, 90)`, `100 × 16`, `solid`, `fontSize: "sm"`) placed outside all 5 `anno_box` regions.
- **`anno_label` Callouts**:
  - `halfPeriod=5t (10t/phase, 40t/instr)`
  - `RAM[0x00]=last_char | RAM[0x01]=render_count`
  - `0x0000 Code | 0x2000..0x7E1F 16x16 Font`
  - `Click keycap to type ASCII (0x20..0x7E)`

---

## 5. E2E Verification Criteria

An automated E2E test suite verifying `SAMPLE-08` against both `WasmSimBackend` and `MockSimBackend` **MUST** assert:

1. **Clean Load, Inventory & Zero-Crossing Geometry**:
   - `/samples/manifest.json` lists `8` entries with `simple-cpu-ascii-dot-matrix` at index `7`.
   - Loading via Sample Picker preserves `isDirty === false`, `lastSavedAt === null`, `0` storage writes, `customIcs: []`, `0` `compileSchematic()` diagnostics, `0` collinear wire overlaps, `0` mid-wire pin crossings (`assertZeroPinCrossingsAndOverlaps`), `5` `anno_box` regions (`width, height in 5..=100`, `rotation: 0`), `anno_inline_note` ISA reference, `ASCII_KEY` + `DOT_MATRIX` `pinned: true`, and actuator hit-testing passes at both `1000×700` and `600×400` `computeFitCamera`.
2. **Power-On `'A'` Render & Data RAM Verification**:
   - Advancing `50,000` ticks renders the exact `256`-byte `16×16` glyph bitmap for `'A'` (`0x41`) in `DOT_MATRIX` VRAM, with `RAM[0x0000] === 0x41` and `RAM[0x0001] === 1`.
3. **Live ASCII Input Sequence (`'A'` → `'Z'` → `' '` → `'?'`)**:
   - Poking `ASCII_KEY` via `InputKind::ByteSet` (`0x5A`, `0x20`, `0x3F`) and advancing `50,000` ticks per character updates `RAM[0x0000]` to `0x5A`, `0x20`, `0x3F`, increments `RAM[0x0001]` to `2, 3, 4`, and updates all `256` bytes of `DOT_MATRIX` VRAM to match each character's ROM glyph (`' '` `0x20` clears all `256` bytes to `0x00`).
4. **Idle Stability & Dual Reset Verification**:
   - Advancing `10,000` extra ticks with `ASCII_KEY` unchanged leaves `RAM[0x0001] === 4` and VRAM unchanged.
   - `workspace.reset()` clears Data RAM and `DOT_MATRIX` VRAM, restores `ASCII_KEY` to `0x41`, and re-running `50,000` ticks renders `'A'` with `RAM[0x0001] === 1`.
   - Pressing and releasing the canvas `RESET` `io_button` while running clears `DOT_MATRIX` VRAM, reboots from `0x00`, and re-renders the active `ASCII_KEY` character with `RAM[0x0001] === 1`.
5. **Wasm vs. Mock Parity**:
   - `WasmSimBackend` and `MockSimBackend` produce byte-identical `256`-byte `DOT_MATRIX` VRAM and Data RAM (`0x0000..0x0010`) slices across all test vectors.
