# 008: Component Library Expansion II (`COMP-022`–`COMP-036`), Memory Detail Modal & Curated Samples

This decision log records the reconciled architectural, component-catalog, simulation-engine, `SharedArrayBuffer` VRAM, Worker RPC, persistence, PixiJS v8 rendering, UI/Modal, wireframe, and sample-circuit decisions for **Phase 8** (expanding the built-in component library by 15 primitives `COMP-022`–`COMP-036`, activating `REQ-REND-004`, adding `Modal D: MemoryDetailModal.svelte` under `REQ-UI-006`, and adding compact memory persistence under `REQ-STOR-007`) and **Phase 9** (shipping two new curated sample circuits `SAMPLE-05` and `SAMPLE-06` under `REQ-STOR-008`, strictly sequenced after Phase 8 passes). It resolves every specification ambiguity identified in `ORIGINAL_REQUEST.md` across `REQUIREMENTS.md`, `COMPONENTS.md`, `IPC_PROTOCOL.md`, `PLAN.md`, `STATUS.md`, `docs/wireframes/10`–`12`, `crates/`, and `web/src/`.

- **Date**: `2026-11-26`
- **Phases Covered**: Phase 8 — Component Library Expansion II (`COMP-022`–`COMP-036`, `REQ-UI-006`, `REQ-STOR-007`, `REQ-REND-004`); Phase 9 — Expanded Curated Sample Circuits (`SAMPLE-05`, `SAMPLE-06`, `REQ-STOR-008`)
- **Reconciles / Extends**: `COMPONENTS.md`, `REQUIREMENTS.md`, `IPC_PROTOCOL.md §3, §4.1–4.3, §5.6–5.7, §7.1–7.2`, `PLAN.md`, `STATUS.md`, `docs/wireframes/10`–`12`, [001 §1.7](./001-svelte-ui-shell.md#17-exact-3-wireframed-modals-only-no-standalone-settings-or-truth-table-modals), [005](./005-component-library-expansion.md), [006](./006-clock-sync-and-visual-annotations.md), and [007](./007-sample-project-picker.md)

---

## 1. Catalog Organization, `PaletteCategory`, Output Capacity & Requirement IDs

### 1.1 `10` Ordered `PaletteCategory` Groups (`COMPONENTS.md`, `web/src/core/catalog.ts`, `PartsPalette.svelte`)
- **Ambiguity**: `COMPONENTS.md:10` and `decision-log/006` define 8 `PaletteCategory` groups (`'Logic Gates'`, `'Sequential'`, `'Arithmetic'`, `'Inputs & Sources'`, `'Indicators & Displays'`, `'Subcircuit Ports'`, `'Annotations'`, `'Custom ICs'`), leaving open where the 5 multiplexers (`COMP-023`–`027`) and the 64 KiB memory (`COMP-035`) belong.
- **Options Considered**:
  1. **Option A — Reuse Existing 8 Categories**: Place MUXes inside `'Logic Gates'` or `'Arithmetic'`, and `mem_rw_64k` inside `'Sequential'`. (Overloads `'Logic Gates'` to 16 items and conflates signal routing / memory arrays with combinational arithmetic or flip-flops.)
  2. **Option B — `10` Ordered `PaletteCategory` Groups**: Add dedicated `'Multiplexers'` and `'Memory'` categories.
- **Decision**: **Option B — `10` ordered `PaletteCategory` groups**:
  1. `'Logic Gates'` (`11`: `COMP-001`–`006`, `COMP-028`–`032`) — compact 2-column `.gate-grid` using `shortGateName()` (strips `" Gate"`, rendering `XNOR`, `4-Input AND`, `8-Input AND`, `4-Input NOR`, `8-Input NOR` without clipping inside `248px`).
  2. `'Multiplexers'` (`5`: `COMP-023`–`027`) — full-width rows with trapezoid glyph.
  3. `'Sequential'` (`7`: `COMP-011`–`016`, `COMP-022`) — full-width rows.
  4. `'Memory'` (`1`: `COMP-035`) — full-width row.
  5. `'Arithmetic'` (`2`: `COMP-017`, `COMP-033`) — full-width rows.
  6. `'Inputs & Sources'` (`4`: `COMP-007`–`009`, `COMP-018`) — full-width rows.
  7. `'Indicators & Displays'` (`6`: `COMP-010`, `COMP-019`–`021`, `COMP-034`, `COMP-036`) — full-width rows.
  8. `'Subcircuit Ports'` (`2`: `port_input`, `port_output`) — full-width rows.
  9. `'Annotations'` (`2`: `anno_box`, `anno_label`) — full-width rows.
  10. `'Custom ICs'` (`N` + `+ Package Current as IC...`) — full-width rows.
  *(All non-gate rows omit grid dimensions to prevent clutter in the `248px` rail per [12-expanded-palette-and-inspector-2.md](../docs/wireframes/12-expanded-palette-and-inspector-2.md).)*
- **Rationale & References**: Keeps `'Logic Gates'` focused and `'Multiplexers'` / `'Memory'` concise so category headers never wrap in `PartsPalette.svelte` (`248px` rail).

### 1.2 Rust `OutputNodes` Capacity Enlargement (`crates/sim-core/src/types.rs`)
- **Ambiguity**: `crates/sim-core/src/types.rs:438` sizes `OutputNodes::nodes` as `[NodeId; 9]`, which accommodates `arith_adder_8` (`9` outputs) and `seq_roll_latch_8` (`9` outputs) but cannot hold `arith_alu_8` (`12` outputs: `out0..7` + `zero`, `carry`, `neg`, `ovf`).
- **Options Considered**:
  1. **Option A — Heap-allocated `Vec<NodeId>` per evaluation unit**: Adds heap pointer indirection on every hot-loop signal emission.
  2. **Option B — Enlarge fixed-size inline array `[NodeId; 12]` (`MAX_COMPONENT_OUTPUTS = 12`)**: Preserves zero-indirection stack/inline layout in `SimEngine`.
- **Decision**: **Option B** — Enlarge `OutputNodes::nodes` to `[NodeId; 12]` (`MAX_COMPONENT_OUTPUTS = 12`).
- **Rationale & References**: Zero heap allocations in the unit-delay event loop (`REQ-SIM-005`, `REQ-SIM-009`), negligible struct size increase (`+12` bytes per component).

### 1.3 `audit-status.sh` Prefix Constraint & New Requirement IDs (`REQUIREMENTS.md`, `STATUS.md`)
- **Ambiguity**: How to number the new functional requirements for Modal D (`MemoryDetailModal`), compact `mem_rw_64k` persistence, and Phase 9 sample circuits without breaking `.agents/skills/pm/scripts/audit-status.sh` (which is read-only and hardcodes 12 prefixes in lines `48–61`).
- **Options Considered**:
  1. **Option A — Extend Existing `REQ-UI-*` & `REQ-STOR-*` Prefixes**: Add `REQ-UI-006`, `REQ-STOR-007`, and `REQ-STOR-008` in `REQUIREMENTS.md`, activate `REQ-REND-004` in Phase 8 (`PLAN.md` / `STATUS.md`), add `COMP-022`–`036` in `COMPONENTS.md` / `STATUS.md`, and add `SAMPLE-05`–`06` in `STATUS.md` Section 5.
  2. **Option B — Invent New Prefixes (e.g. `REQ-MEM-*`)**: Breaks `audit-status.sh` `TOTAL_ALL` parity because `.agents/skills/` cannot be modified.
- **Decision**: **Option A** — All new requirements strictly reuse the 12 hardcoded prefixes:
  - **`REQ-UI-006`**: *Memory Detail View Modal* (`Modal D` `MemoryDetailModal.svelte`, extending `001 §1.7`).
  - **`REQ-STOR-007`**: *Compact Memory Image Persistence* (`mem_rw_64k` `readOnly` & sparse base64 `initialChunks`).
  - **`REQ-STOR-008`**: *Expanded Curated Sample Circuits (`SAMPLE-05`, `SAMPLE-06`)* (Phase 9, strictly sequenced after Phase 8).
  - **`REQ-REND-004`**: *Crisp Pixel-Screen Scaling* (`io_dot_matrix_16` `BufferImageSource` `scaleMode: 'nearest'`, targeted in Phase 8).
- **Rationale & References**: Guarantees `bash .agents/skills/pm/scripts/audit-status.sh` exits `0` with 100% parity (`101 -> 119` tracked items: `100 [x]`, `0 [~]`, `19 [ ]` prior to Phase 8 implementation).

---

## 2. Resolved Component Specifications (`COMP-022`–`COMP-036`)

All 15 new primitives preserve `bitWidth = 1` discrete pins (`REQ-NET-003`, `REQ-SIM-003`), strict `0 | 1` logic (`REQ-SIM-001`), undriven input default `0` (`REQ-SIM-002`), West inputs (`localX = 0`) / East outputs (`localX = gridWidth`) at `0°` rotation, LSB-first indexing, `0°/90°/180°/270°` rotation (`REQ-EDIT-003`), common `label` (`REQ-COMP-004`), and `1 simulation tick` propagation delay (`REQ-SIM-004`).

### 2.1 Rolling 8-Bit Latch with Carry (`COMP-022`: `seq_roll_latch_8`)
- **Ambiguities**: Level-sensitive enable vs rising-edge `clk`; parallel load availability; left/right direction control; 8-bit circular roll vs 9-bit roll-through-carry when `cin` is unwired (`0`); async reset and `PreserveState` behavior.
- **Options Considered**:
  1. **Option A — 9-bit rotate-through-carry only**: Requires external `cout -> cin` wire for circular byte rotation; leaving `cin` unwired (`0`) degenerates into a zero-fill shift register.
  2. **Option B — 8-bit circular rotate only (no `cin`)**: Prevents chaining or external carry injection.
  3. **Option C — Dual-mode via `thru_c` pin (`0 = 8-bit circular`, `1 = 9-bit through cin`) + rising-edge `clk` + parallel `load` + `dir` + async `rst`**: When `thru_c` is unwired (`0` per `REQ-SIM-002`), executes true 8-bit circular roll while outputting the rolled-out bit on `cout`; when `thru_c == 1`, shifts `cin` into the vacated bit and rolled-out bit into `cout`.
- **Decision**: **Option C** (`5 × 16` footprint; West: `d0..d7 @(0,1..8)`, spacer `y=9`, `load @(0,10)`, `dir @(0,11)`, `cin @(0,12)`, `thru_c @(0,13)`, `clk @(0,14)`, `rst @(0,15)`; East: `q0..q7 @(5,1..8)`, `cout @(5,10)`; `params: {}`).
- **Behavior**:
  - Async active-high `rst == 1`: clears `stored_value = 0x00`, `stored_cout = 0` at `T + 1` while updating `prev_clk = curr_clk` (matching `COMP-016` so releasing `rst` while `clk == 1` never creates a false rising edge).
  - Rising `clk` (`rst == 0 && prev_clk == 0 && curr_clk == 1`): if `load == 1`, loads `d0..d7` with `cout = 0`; else rolls Left (`dir == 0`, `cout = bit 7`) or Right (`dir == 1`, `cout = bit 0`) using `bit_in = (thru_c == 1) ? cin : cout`.
  - Idle-jump guard (`needs_tick_work`): returns `true` whenever outputs differ or `curr_clk != prev_clk`.
  - `PreserveState` (`REQ-SIM-011`): migrates `(stored_value, stored_cout, prev_clk, out_current, out_cout_current)` by `(ComponentId, SeqRollLatch8)`.
- **Rationale & References**: Supports standalone circular byte rolling out of the box (unwired `thru_c = 0`) and multi-byte/ALU carry-chain rotation (`thru_c = 1`), matching `seq_counter_8` reset safety.

### 2.2 Multiplexers (`COMP-023`–`COMP-027`)
- **Ambiguities**: Exact count from prompt (*"2:1 and 1-bit , 4-bit and 8-bit MUX"* + *"4:1 1-bit and 4-bit MUX"*), channel pin naming, `sel` placement, combinational timing, and visual silhouette.
- **Options Considered**:
  1. **Silhouette**: Rectangular IC frame vs **tapered trapezoid** (full West input height tapering to wrap East output span, internal channel `dividerStroke` hairlines, `"2:1"`/`"4:1"` badge).
  2. **Naming & Layout**: `in0/in1` vs `a/b(/c/d)` LSB-first with `1u` vertical spacers and bottom West `sel` / `sel0..sel1`.
- **Decision**:
  - **5 combinational (`1-tick`) components** (`params: {}`): `mux_2to1_1` (`3×5`), `mux_2to1_4` (`4×12`), `mux_2to1_8` (`4×20`), `mux_4to1_1` (`3×8`), `mux_4to1_4` (`4×23`).
  - **Tapered trapezoid silhouette** (`10-component-library-expansion-2.md` Callout #3), immediately distinguishable from rectangular registers/ALUs at `50%` zoom LOD (`ARCH-005`) and in dense `256:1` MUX trees (`SAMPLE-06`).
  - Channel naming uses `a`, `b` (and `c`, `d` for 4:1) LSB-first (`a0..a3`, `a0..a7`) separated by `1u` spacers; `sel` / `sel0..sel1` sit at bottom West (`sel = 0 -> a`, `1 -> b`, `2 -> c`, `3 -> d`). Unwired `sel` (`0`) safely selects channel `a`.
- **Rationale & References**: Consistent with `arith_adder_8` (`a0..a7`, `b0..b7`) and `seq_latch_8` (`1u` control spacer).

### 2.3 Wide 4-/8-Input Gates (`COMP-028`–`COMP-031`) & XNOR (`COMP-032`)
- **Ambiguity (`"4 and 8 bit NOR and AND gate"`)**: Does the prompt request 4-/8-input single-bit reduction gates (`in0..inN -> out`) or 4-/8-bit bitwise parallel dual-operand gates (`A, B -> out0..N`)?
- **Options Considered**:
  1. **Option A — 4-Input and 8-Input Wide Reduction Gates** (`gate_and_4`, `gate_and_8`, `gate_nor_4`, `gate_nor_8`), plus 2-input `gate_xnor`.
  2. **Option B — 4-Bit and 8-Bit Bitwise Dual-Operand Vector Gates** (`A[0..3] & B[0..3]`, etc.).
- **Decision**: **Option A — 4-Input and 8-Input Wide Reduction Gates**:
  - `gate_and_4` (`3×5`, `in0..in3 @(0,1..4) -> out @(3,2)`)
  - `gate_and_8` (`3×9`, `in0..in7 @(0,1..8) -> out @(3,4)`)
  - `gate_nor_4` (`3×5`, `in0..in3 @(0,1..4) -> out @(3,2)`, settles `0 -> 1` on `Tick(0→1)`)
  - `gate_nor_8` (`3×9`, `in0..in7 @(0,1..8) -> out @(3,4)`, settles `0 -> 1` on `Tick(0→1)`)
  - `gate_xnor` (`3×2`, `a @(0,0)`, `b @(0,2) -> out @(3,1)`, stepped lead-ins matching `gate_xor`, East inversion bubble `r = 4.5px`, settles `0 -> 1` on `Tick(0→1)`).
- **Rationale & References**:
  1. **Sample 1 (`SAMPLE-05`) & Address/Zero Decoding**: `gate_and_8` directly detects `0xFF` on `mem_rw_64k.dout0..7` in **1 tick** to reset `seq_counter_8`, and `gate_nor_8` directly detects `0x00` (Zero flag / zero-page decode) in 1 tick.
  2. **Zero Redundancy**: `arith_alu_8` (`COMP-033`) already provides 8-bit bitwise `AND`, `OR`, and `XOR`, whereas bitwise `OR`/`XOR`/`NOT` gates were not requested.
  3. **Wire Ergonomics & Symbol Geometry**: Direct horizontal stubs at `y = 1..4` / `y = 1..8` align 1-to-1 with 4-bit/8-bit vertical buses with zero doglegs (`10-component-library-expansion-2.md` Callout #1).

### 2.4 8-Bit Combinatorial ALU (`COMP-033`: `arith_alu_8`)
- **Ambiguities**: Minimum `op` bit width, CPU-friendly opcode mapping, `SUB`/`NEG`/`ROL`/`ROR` carry & overflow semantics, flag set, canvas/inspector documentation UX.
- **Options Considered**:
  1. **4-bit `op0..op3` (`16` slots)** vs **3-bit `op0..op2` (`8` slots)**.
  2. **Borrow (`carry = 1` when `A < B`) vs Inverted Borrow (`carry = 1` when `A >= B`)** on `SUB`.
- **Decision**:
  - **Strictly Combinatorial (`1 simulation tick`, zero clocks, `6 × 22` footprint, `params: {}`)**:
    - West (`19` pins): `a0..a7 @(0,1..8)`, spacer `y=9`, `b0..b7 @(0,10..17)`, spacer `y=18`, `op0..op2 @(0,19..21)`.
    - East (`12` pins): `out0..out7 @(6,5..12)`, spacer `y=13`, `zero @(6,14)`, `carry @(6,15)`, `neg @(6,16)`, `ovf @(6,17)`.
  - **Minimal 3-Bit Opcode Encoding (`op = (op2 << 2) | (op1 << 1) | op0`)**:
    - `op[2:1] == 00`: Binary Arithmetic (`000` `ADD` `(A + B) & 0xFF`, `001` `SUB` `(A - B) & 0xFF`, `op0` = subtract bit).
    - `op[2:1] == 01`: Bit Roll (`010` `ROL` `((A << 1) | (A >> 7)) & 0xFF`, `011` `ROR` `((A >> 1) | (A << 7)) & 0xFF`, `op0` = direction matching `seq_roll_latch_8.dir`!).
    - `op[2] == 1`: Bitwise Logic (`100` `AND`, `101` `OR`, `110` `XOR`) + `111` `NEG` (2's complement `(!A + 1) & 0xFF`). *(Bitwise `~A` is achievable via `XOR` with `B = 0xFF`.)*
  - **Status Flag Rules**:
    - Universal flags: `zero` (`Z`) = `1` iff `out == 0x00`; `neg` (`N`) = `(out >> 7) & 1`.
    - `carry` (`C`): `ADD` `1` if `A + B > 255`; `SUB` `1` if `A < B` (unsigned borrow); `ROL` `(A >> 7) & 1`; `ROR` `A & 1`; `NEG` `1` if `A != 0` (`0 - A` borrows); `AND`/`OR`/`XOR` `0`.
    - `ovf` (`V`): `ADD` `((!(A ^ B)) & (A ^ out) & 0x80) != 0`; `SUB` `((A ^ B) & (A ^ out) & 0x80) != 0`; `NEG` `1` if `A == 0x80` (`-128`); `ROL`/`ROR`/`AND`/`OR`/`XOR` `0`.
  - **Canvas & Inspector UX**: Canvas upper-right body renders a dirty-checked `Pixi.Text` decoded mnemonic badge (`ADD`..`NEG`) read from `node_states[op0..op2]` (`ARCH-005`). `PropertyInspector.svelte` displays live `OP`, `A`/`B -> OUT`, `Z/C/N/V` pills, and the full `000`–`111` truth table with the active row highlighted (`12-expanded-palette-and-inspector-2.md` Callouts #5 & #7).
- **Rationale & References**: Packs all 6 requested operation families cleanly into 3 bits with structured `op[2:1]` bit-slice decoding for future CPU instruction fields.

### 2.5 ASCII Rolling Display (`COMP-034`: `io_ascii_display`)
- **Ambiguities**: Display shape (`1×25` single-line vs `5×5`), scroll direction, initial contents, `0x00`/`0xFF`/non-printable bytes, optional `rst`, VRAM vs `postMessage`.
- **Decision**:
  - **Single-Line `1 × 25` Marquee (`15 × 12` footprint, `params: {}`)**: West `d0..d7 @(0,1..8)`, spacer `y=9`, `clk @(0,10)`, `rst @(0,11)`; `0` outputs.
  - **Scroll & Control Semantics**: Initialized to `25 × 0x20` (`' '`). Async `rst == 1` clears all 25 slots to `0x20` in `1 tick` (updating `prev_clk`). On rising `clk` (`rst == 0`): `0x00` = no-op; `0xFF` = clear all 25 slots to `0x20`; `0x20..=0x7E` = shift left (`buf[0..23] = buf[1..24]`) and append `byte` at `buf[24]`; all other bytes (`0x01..=0x1F`, `0x7F..=0xFE`) shift left and append `0x3F` (`'?'`).
  - **VRAM & Renderer (`IPC-004`, `ARCH-005`)**: Backed by a `25 × 1` `R8_UNORM` SAB VRAM slice (`64B` pool stride). `SchematicScene` updates cached monospace `Pixi.Text` only when `DIRTY_GENERATION` advances (`0` per-frame allocations). `PreserveState` migrates `(buf, prev_clk)` and marks VRAM dirty.

### 2.6 Generic 64 KiB R/W Memory (`COMP-035`: `mem_rw_64k`)
- **Critical Ambiguity (`"8 bits I/O"` vs `REQ-SIM-001` & `REQ-NET-002`)**: `ORIGINAL_REQUEST.md:15` mentions *"8 bits I/O"*, whereas `sim-core` forbids Hi-Z `'Z'` (`REQ-SIM-001`) and multi-driver nets (`REQ-NET-002`, `MultiDriverNode`).
- **Options Considered**:
  1. **Option A — Split Data Bus (`din0..din7` West + `dout0..dout7` East)**: Preserves single-driver binary nets and `schemaVersion: 1`.
  2. **Option B — Introduce Tri-State / Hi-Z Logic**: Breaks `REQ-SIM-001`, `REQ-NET-002`, `ValidatedNetlist`, and `compiler.ts`.
- **Decision**: **Option A (Split Data Bus)** with `rw` polarity **`0 = Read`, `1 = Write`** (`7 × 30` footprint; West: `a0..a15 @(0,1..16)`, spacer `y=17`, `din0..din7 @(0,18..25)`, spacer `y=26`, `rw @(0,27)`, `clk @(0,28)`; East: `dout0..dout7 @(7,10..17)`).
  - Unwired `rw` defaults to `0` (`REQ-SIM-002`), making unwired memory safely Read-Only.
  - **Clock Timing (`1 tick`)**: Rising `clk` (`0 → 1`) reads `dout_next = mem[addr]` when `rw == 0`; writes `mem[addr] = din` (unless `readOnly == true`) and holds `dout` unchanged (No-Change synchronous SRAM) when `rw == 1`. Power-on / `Reset` initializes `mem[0..65536]` from `initialChunks` (zero-filled elsewhere) and `dout_current = 0x00`. `PreserveState` keeps live `mem`, `dout_current`, and `prev_clk` while updating `readOnly` & `initialChunks`.
  - **Configurable Properties & Compact Persistence (`REQ-STOR-007`)**:
    - `readOnly?: boolean` (default `false`; `true` = ROM mode).
    - `initialChunks?: readonly MemoryChunkDto[]` (`{ offset: 0..65535, dataB64: string }` RFC 4648 base64 decoding to `1..=65536` bytes with `offset + len <= 65536`). Canonical encoder splits non-zero runs separated by `>= 16` zero bytes (`0` bytes in JSON when empty; `48` bytes for Sample 1 `"Hello World     \xFF"`).
  - **Canvas Render `sig` & Modal Trigger**: Render `sig` includes `params.readOnly` (for `RAM (R/W)` / `ROM (RO)` canvas badge) and **excludes** `params.initialChunks` (preventing 64 KiB string hashing per frame). Opening Modal D uses the Inspector **`Inspect / Edit Memory...`** button or **canvas double-click** in Select mode (`V`, `activePeekIc === null`), leaving single-click reserved for selection/drag (not a `REQ-EDIT-007` inner actuator).
  - **Worker RPCs (`IPC_PROTOCOL.md §4.1–4.2`)**: `ReadMemory` -> `MemoryData`, `WriteMemory` -> `CommandAck` (`WasmSimEngine::copy_memory_slice` / `write_memory_slice` + `MockSimEngine` parity), yielding zero per-frame `postMessage` traffic when the modal is closed.

### 2.7 256 (16×16) Dot Matrix Display (`COMP-036`: `io_dot_matrix_16`)
- **Ambiguities**: Pin names, `addr[7:0]` coordinate mapping, optional `rst`, VRAM rendering, and `REQ-REND-004`.
- **Decision**:
  - **Raster Row-Major Mapping (`14 × 14` footprint)**: West `a0..a7 @(0,1..8)`, spacer `y=9`, `val @(0,10)`, `clk @(0,11)`, `rst @(0,12)`; `0` outputs. `row (Y) = (addr >> 4) & 0x0F` (`0` top..`15` bottom), `col (X) = addr & 0x0F` (`0` left..`15` right), pixel index = `row * 16 + col = addr`.
  - **Simulation**: `256`-byte buffer (`0x00` = Off, `0xFF` = Lit), cleared on `ColdReset`/`Reset` or async `rst == 1`. Rising `clk` (`rst == 0`) commits `pixels[addr] = (val == 1) ? 0xFF : 0x00`. `PreserveState` migrates `(pixels, prev_clk)` and marks VRAM dirty.
  - **VRAM & `REQ-REND-004` (`IPC-004`, `ARCH-005`)**: Backed by `16 × 16` `R8_UNORM` SAB VRAM (`256B` payload/stride). Renderer copies dirty frames into a reusable non-shared `Uint8Array` staging buffer and uploads to a PixiJS `BufferImageSource` with **`scaleMode: 'nearest'`** (fulfilling **`REQ-REND-004`**), tinted by `LED_COLOR_TOKENS[color].lit` over an unlit dark grid.
  - **Configurable Properties**: `color?: LedColor` (`'red' | 'green' | 'yellow' | 'blue'`, default `'red'`, visual-only stripped prior to `FlattenedNetlist` per `ARCH-003`).

---

## 3. Memory Detail View Modal (`Modal D: MemoryDetailModal.svelte`, `REQ-UI-006`)

### 3.1 Extending Modal Inventory (`decision-log/001 §1.7`)
- **Ambiguity**: `decision-log/001 §1.7` previously capped application dialogs at 3 modals (`ProjectManagerModal`, `PackageIcModal`, `QuotaExceededModal`).
- **Decision**: Reconcile `decision-log/001 §1.7` by adding **Modal D (`MemoryDetailModal.svelte`, `activeModal = 'memory-detail'`)** integrated with `modalFocus.ts` (`setupModalFocus`, `trapModalTabKey`, `role="dialog"`, `aria-modal="true"`).

### 3.2 Hybrid 32-Bit Word Table Layout, Byte Order, Editing & ROM Protection (`11-memory-detail-modal.md`)
- **Options Considered (Table Density)**:
  1. `1 × 32-bit word` (`4B`) per row (`16,384` virtual rows).
  2. **`4 × 32-bit words` (`16B`) per row (`4,096` virtual rows)** (`BASE ADDR` | `WORD +0` | `WORD +4` | `WORD +8` | `WORD +C` | `ASCII (16 BYTES)`).
- **Decision**: **Option 2 (`4 × 32-bit words` / `16B` per row = `4,096` virtual rows at `36px` row height)**, matching standard hex-dump layouts (`Sample 1` `"Hello World     "` fits intact on row `0x0000` with `0xFF` at `0x0010`), keeping DOM virtualization 4× lighter (`~20` rows mounted), and fitting `min(1040px, calc(100vw - 32px))` with zero horizontal scroll.
- **32-Bit Word Byte Order**: Defaults to **`Byte-Order (BE)`** (`[b0, b1, b2, b3]` -> `B0 B1 B2 B3`) so 32-bit hex words align left-to-right with the 16-byte `ASCII` column; includes an optional **`Little-Endian (LE)`** toggle (`B3 B2 B1 B0`) while `ASCII` always stays sequential `b0..b15`.
- **Inline Hex/ASCII Editing & Persistence**:
  - Hex word cells accept `1..8` hex digits (optional `0x`, left-padded on commit, `Enter` commits via `WriteMemory` and advances to next word).
  - ASCII byte slots accept printable `0x20..0x7E`, committing immediately via `WriteMemory`, updating the 32-bit Hex word live, and auto-advancing `+1` byte (`Backspace` steps `-1`).
  - `Save edits to Initial Image` toggle (default `true`): commits **both** `WriteMemory` RPC and undoable `UpdateComponentPropsCommand` (`params.initialChunks`) when enabled, or `WriteMemory` only when unchecked.
  - **ROM Protection & Custom IC Peek**: When `params.readOnly === true`, editing/Clear/Restore open locked behind `ROM Protection Active — Cells Locked` until **`Unlock ROM Editing`** is clicked (`WriteMemory` works on ROM when unlocked). When `activePeekIc !== null`, editing is strictly disabled with no unlock control.
  - **`Escape` Precedence**: (1) cancel active inline Hex/ASCII edit -> (2) dismiss `Clear Memory` 2-step confirmation -> (3) close Modal D and restore focus.

---

## 4. SAB VRAM Transport & Arena Cutover (`IPC_PROTOCOL.md §4.2–4.3, §5.6–5.7, §7.1–7.2`)

1. **Deterministic Netlist-Order VRAM Assignment**: `io_ascii_display` (`25×1`, `R8_UNORM`, `25B` payload / `64B` stride) and `io_dot_matrix_16` (`16×16`, `R8_UNORM`, `256B` payload / `256B` stride) receive sequential VRAM descriptor slots `0 .. ACTIVE_VRAM_COUNT - 1`.
2. **Dynamic Arena Growth**: `SimulationClient.loadNetlist()` calculates required `vramDirEntries` and `vramPoolByteLength` from `FlattenedNetlist` and reallocates `nextArena` whenever `nodeCount > maxNodes || requiredVramEntries > vramDirMaxEntries || requiredVramBytes > vramPoolByteLength`.
3. **Release Ordering (`IPC-004`, `IPC-005`)**: `sim.worker.ts` copies dirty slices from `WasmSimEngine::sync_vram_slice_ptr()` into SAB `VRAM_POOL` **strictly before** incrementing `DIRTY_GENERATION` via `Atomics.store`, and `MockSimBackend` / `MockSimEngine` implement 100% parity (including `ReadMemory` / `WriteMemory`).

---

## 5. Expanded Curated Sample Circuits & Strict Phase Sequencing (`SAMPLE-05`, `SAMPLE-06`, `REQ-STOR-008`)

### 5.1 Strict Sequencing (`ORIGINAL_REQUEST.md:23`)
- **Decision**: Phase 8 (`COMP-022`–`COMP-036`, `REQ-UI-006`, `REQ-STOR-007`, `REQ-REND-004`) **MUST** reach 100% completion (`[x]` across Catalog, Render/UX, Sim Engine, `./scripts/check.sh`, and `audit-codebase.sh`) **before** Phase 9 (`SAMPLE-05`, `SAMPLE-06`, `REQ-STOR-008`) begins.

### 5.2 `SAMPLE-05`: `"Hello World     \xFF"` Memory → ASCII Rolling Display Loop (`hello-world-memory-display`)
- **Topology (`6` components)**:
  - `io_clock` (`halfPeriodTicks: 10`) -> `seq_counter_8.clk`, `io_ascii_display.clk`, and `gate_not.in`.
  - `gate_not.out` (`!clock`) -> `mem_rw_64k.clk` (memory reads on `clock` falling half-cycle, eliminating setup/hold race).
  - `seq_counter_8.q0..q7` -> `mem_rw_64k.a0..a7` (`a8..a15` unwired = `0`, `rw` unwired = `0` Read).
  - `mem_rw_64k` (`readOnly: true`, `initialChunks: [{ offset: 0, dataB64: "SGVsbG8gV29ybGQgICAgIP8=" }]` = `"Hello World     \xFF"`).
  - `mem_rw_64k.dout0..dout7` -> `io_ascii_display.d0..d7` and `gate_and_8.in0..in7`.
  - `gate_and_8.out` -> `seq_counter_8.rst` (`0xFF` triggers async reset to `0` before the next `!clock` edge, immediately after `io_ascii_display` clocks `0xFF` to clear the 25-char screen and loop cleanly to `'H'` at `0x0000` with zero duplicate `'H'`!).

### 5.3 `SAMPLE-06`: 256 Toggle Switches (`16×16` Grid) → `16×16` Dot Matrix Display (`dot-matrix-switch-scanner`)
- **Topology (`345` primitives, `~450` `NodeId`s `<< 4096`)**:
  - `256` × `io_switch` (`2×2` footprint) placed in a `16 × 16` visual grid at `4u × 4u` pitch (`64u × 64u`), `row = 0..15` top-to-bottom, `col = 0..15` left-to-right (`index = (row << 4) | col`), matching `io_dot_matrix_16` raster coordinates (`row = addr[7:4]`, `col = addr[3:0]`).
  - `85` × `mux_4to1_1` (`64` L1 + `16` L2 + `4` L3 + `1` L4) forming a `256:1` scanner tree driven by `seq_counter_8.q0..q7` (`4` ticks combinational settle).
  - `io_clock` (`halfPeriodTicks: 10`) -> `seq_counter_8.clk` and `gate_not.in`; `gate_not.out` (`!clock`) -> `io_dot_matrix_16.clk` (`6` ticks of setup margin); `L4.out` -> `io_dot_matrix_16.val`.
  - Full `256`-pixel refresh takes `5,120` ticks (`< 1 ms` at MHz simulation speed per `REQ-SIM-009`).

### 5.4 Verification Caveat (`web/src/e2e/tier1_features.test.ts:1820-1869`)
- `tier1_features.test.ts` enforces `allowedE2eSources` and `fileCount <= 33` (currently at `33` files). Phase 8 and Phase 9 E2E tests **MUST** either extend existing allowed E2E files or explicitly update `allowedE2eSources` and the file cap in `tier1_features.test.ts`.
