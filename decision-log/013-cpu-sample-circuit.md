# 013: Simple 8-Bit CPU Curated Sample Circuit (`SAMPLE-08`, `REQ-STOR-010`)

This decision log records the reconciled specification, CPU microarchitecture, timing, tooling, and verification decisions for **Phase 13 — Simple 8-Bit CPU Curated Sample (`SAMPLE-08`: `simple-cpu-ascii-dot-matrix`, `REQ-STOR-010`)**: (1) resolving the `SAMPLE-07` / `REQ-STOR-008`–`009` ID collision from `ORIGINAL_REQUEST.md` to **`SAMPLE-08`** (`simple-cpu-ascii-dot-matrix`) and **`REQ-STOR-010`** (`7 -> 8` curated samples, `134 -> 135` tracked items), (2) locking the unit-delay **4-phase (`halfPeriodTicks: 5`) CPU architecture**, 16-bit (`IR` + `IMM`) 8-instruction ISA, `ALU_OP_MUX` (`mux_2to1_4`), boot preamble clearing `RAM[0x00..0x01]` for canvas `Reset` parity, `anno_tunnel` distribution, and Corner HUD pinning (`io_ascii_input` + `io_dot_matrix_16`), (3) placing the deterministic builder/assembler at **`scripts/generate-cpu-sample.mjs`** and bumping the `web/src/e2e/` file cap **`42 -> 43`** for **`web/src/e2e/phase13_cpu_sample.test.ts`**, and (4) bumping the default verification heap cap in `scripts/check.sh` and `DEVELOPMENT.md` from **`512 MB` to `1024 MB`** (superseding [003 §1](./003-viewport-ui-integration.md#1-verification-heap-default-256-mb--512-mb)).

- **Date**: `2026-12-04`
- **Phases Covered**: Phase 13 (`M1`–`M5`)
- **Supersedes / Extends**:
  - [003 §1](./003-viewport-ui-integration.md#1-verification-heap-default-256-mb--512-mb) (supersedes `512 MB` `NODE_OPTIONS` default in `scripts/check.sh:9` and `DEVELOPMENT.md:15` with `1024 MB`)
  - [009 §5](./009-storage-zoom-pinning-placement-and-alu-sample.md#5-r5--simple-8-bit-alu-sample-sample-07-req-stor-009--e2e-file-cap) & [012](./012-cpu-components-library-and-ram-timing.md) (expands curated samples `7 -> 8`, tracked items `134 -> 135`, and `web/src/e2e/` file cap `42 -> 43`)

---

## 1. `SAMPLE-08` & `REQ-STOR-010` Supersession (`SAMPLE-07` Collision Resolution)

- **Ambiguity**: `ORIGINAL_REQUEST.md` embeds an earlier task brief referring to the CPU sample as `SAMPLE-07` (`6 -> 7` manifest-count assertions) and suggesting extending `REQ-STOR-008` or adding `REQ-STOR-009`. However, the repository baseline (`REQUIREMENTS.md`, `STATUS.md`, `web/public/samples/manifest.json`, `docs/samples/README.md`) already ships **`SAMPLE-07`** (`simple-8-bit-alu`) under **`REQ-STOR-009`**, bringing the baseline count to `7` curated samples and `134` tracked requirement IDs.
- **Decision**:
  - Register the new curated CPU sample sequentially as **`SAMPLE-08`** (`simple-cpu-ascii-dot-matrix`, titled `"Simple 8-Bit CPU: ASCII Glyph Renderer"`):
    - `id`: `"simple-cpu-ascii-dot-matrix"`
    - `title`: `"Simple 8-Bit CPU: ASCII Glyph Renderer"`
    - `path`: `"/samples/simple-cpu-ascii-dot-matrix.json"`
    - `docPath`: `"docs/samples/simple-cpu-ascii-dot-matrix.md"`
  - Add normative requirement **`REQ-STOR-010`** (`Simple 8-Bit CPU Curated Sample Circuit`) in [REQUIREMENTS.md](../REQUIREMENTS.md) §7 and [STATUS.md](../STATUS.md) §1.7 (preserving the `REQ-STOR-` prefix for `audit-status.sh` 100% parity; total tracked items `134 -> 135`), and add **`SAMPLE-08`** to [STATUS.md](../STATUS.md) §5 and [docs/samples/README.md](../docs/samples/README.md).
  - Update existing manifest-count assertions **`7 -> 8`** (rather than `6 -> 7`) across `web/src/storage/sampleCatalog.test.ts`, `web/src/e2e/phase7_t1_features.test.ts`, `phase7_t2_boundaries.test.ts`, `phase7_t3_pairwise.test.ts`, `phase7_t4_scenarios.test.ts` (`fitCount` and `samplesList` length `7 -> 8`), `phase7_t5_adversarial.test.ts`, `phase9_samples.test.ts`, and `phase10_r1_r5.test.ts`.
  - Update Sample Picker wireframes (`docs/wireframes/09-sample-project-picker.md`, `docs/wireframes/assets/09-sample-project-picker.svg`, `docs/wireframes/README.md`) for `8` curated samples and add `'REQ-STOR-010'` to `EXPECTED_UI_IDS` (`49 -> 50`) in `.agents/skills/designer/scripts/validate-wireframes.py`.

---

## 2. 4-Phase CPU Timing & Architecture (`halfPeriodTicks: 5`)

- **Context**: In `crates/sim-core/src/engine.rs` (`SimEngine::step_single_tick()`), `io_clock` (`halfPeriodTicks = H`) toggles at `T + 1` and enqueues `CLK` fanout for `T + 2`; rising-edge sequential primitives sample steady inputs at `T_edge` and commit outputs at `T_edge + 1`. Combinational logic therefore has `2H - 1` ticks between consecutive rising edges to settle.
- **Decision**:
  - **Clock Timing (`halfPeriodTicks: 5`)**: Configure `SYS_CLK` (`io_clock`) with `halfPeriodTicks: 5` (`10` ticks per phase, `40` ticks per 4-phase instruction):
    - **`T0` (Fetch Opcode, `t0 = 1`)**: `ROM.a = [0x00 : PC]`, `PC.inc = t0 | t1 = 1`, `IR.we = t0 = 1`. Settling depth is `3` ticks (`T0` start `k+1 -> ROM_ADDR_MUX k+2 -> PROG_FONT_ROM.dout k+3`), leaving `7` ticks margin before `T0 -> T1` (`2` ticks margin on initial boot `Tick(0)->Tick(5)`).
    - **`T1` (Fetch Immediate, `t1 = 1`)**: `ROM.a = [0x00 : PC]`, `PC.inc = t0 | t1 = 1`, `IMM.we = t1 = 1`. Settling depth is `3` ticks (`7` ticks margin); `OP_DEC`, `REGFILE`, and `BR_COND_MUX` settle in parallel by `k+13`.
    - **`T2` (Execute / Read / ALU / Font Lookup, `t2 = 1`)**: Worst-case `LDF` path `T23_OR (k+22) -> LDF_EXEC_AND (k+23) -> ROM_AHI_MUX/ROM_ALO_MUX (k+24) -> PROG_FONT_ROM.dout (k+25) -> IMM_OR_ROM_MUX (k+26) -> WB_MUX (k+27)` settles `3` ticks before `T3` and `13` ticks before `T3 -> T0` writeback. Gating `LDF_EXEC_AND = OP_LDF & (t2 | t3)` keeps `ROM.a = [MAR_HI : R[rs]]` stable across both `T2` and `T3` until `REGFILE` latches `WB_MUX.out` on `T3 -> T0`, then drops cleanly during `T0` (`k+44`, `6` ticks before `T0 -> T1`).
    - **`T3` (Writeback / Commit / I/O Strobe / Branch, `t3 = 1`)**: Commit enables (`RF_WE_AND`, `FLAGS_WE_AND`, `RAM_RW_AND`, `BR_TAKE_AND`, `OUT_EN_AND`) settle at `k+32`; `PORT_DEC` (`dec_2to4`) drives `y0..y3` at `k+33`, creating a clean single rising edge on `io_dot_matrix_16.clk` (`y2`) latching `val = QB[7]` at `DOT_XY` on `k+34` (`6` ticks before `T3 -> T0`) or pulsing `io_dot_matrix_16.rst` via `DOT_CLR_OR` (`y3 | RST`). Rising edge `T3 -> T0` commits `REGFILE`, `FLAGS`, `DATA_RAM`, `MAR_HI`, `DOT_XY`, `PC.load`, and advances `seq_ring_4` `t3 -> t0`.
  - **ISA & `ALU_OP_MUX` (`mux_2to1_4`)**: Use a 16-bit (`IR` + `IMM`) 8-instruction ISA (`LDI`, `ALU`/`ADDI`, `LDM`, `STM`, `LDF`, `IN`, `OUT`, `BR`) with `IR[7:5]=op`, `IR[4:3]=rd/cond/port`, `IR[2:1]=rs`, and `IR[0]=imm_mode`. Insert `ALU_OP_MUX` (`mux_2to1_4`, `a = IMM[2:0]`, `b = 0` unwired, `sel = IMM_MODE`) alongside `ALU_B_MUX` (`mux_2to1_8`) so `imm_mode = 1` forces `alu_op = 000` (`ADD`, enabling `ADDI Rd, imm8`) while `imm_mode = 0` selects `ALU(Rd, Rs, IMM[2:0])`.
  - **Harvard Memory Map & Boot Preamble**:
    - `PROG_FONT_ROM` (`mem_rw_64k`, `readOnly: true`, `clk`/`rw`/`din` unwired): `0x0000..0x0063` holds the `50`-instruction (`100`-byte) program; `0x2000..0x7E1F` holds all `95` printable ASCII characters (`0x20..0x7E`, `32` bytes/char in MSB-first `16×16` raster order upscaled `2×2` from a deterministic `8×8` monospace bitmap table, `' '` `0x20` = `32 × 0x00`), encoded with canonical RFC 4648 sparse `initialChunks` (`>= 16` zero-byte split).
    - `DATA_RAM` (`mem_rw_64k`, `readOnly: false`, `a[15:8] = 0`): `RAM[0x0000]` = `last_char`, `RAM[0x0001]` = `render_count`. The program begins with a **boot preamble (`0x00..0x05`: `LDI R0, 0`; `STM [0x00], R0`; `STM [0x01], R0`)** so pressing the canvas `Reset` `io_button` (which resets registers/PC/dot-matrix via `RST`/`DOT_CLR_OR` without clearing `mem_rw_64k` contents) clears `RAM[0x00..0x01]` and triggers a fresh redraw identical to `workspace.reset()`.
    - Performance budget: Boot + initial `'A'` (`1,135` instructions × `40` ticks) = `45,400` ticks; subsequent character redraw `<= 1,132` instructions × `40` ticks = `<= 45,280` ticks (`50,000` ticks guaranteed sufficient).
  - **Clean Routing, Annotations & Corner HUD Pinning**:
    - Distribute `CLK`, `RST`, `VCC`, `T0..T3`, decoded op strobes, register outputs, and buses via `anno_tunnel` (**REQ-NET-008**) to achieve zero `compileSchematic()` diagnostics (**REQ-NET-002**), zero collinear wire overlaps, and zero mid-wire unconnected pin crossings (`assertZeroPinCrossingsAndOverlaps`).
    - Group the `38` active primitives into `5` labeled `anno_box` regions (`width, height in 5..=100`, `rotation: 0`) with `anno_label` callouts (**REQ-EDIT-009**) and an `anno_inline_note` ISA/memory/port reference card (**REQ-EDIT-010**).
    - Set `pinned: true` on `ASCII_KEY` (`io_ascii_input`, default `value: 65` `'A'`) and `DOT_MATRIX` (`io_dot_matrix_16`, `color: 'green'`) (**REQ-REND-006**) so both interactive I/O peripherals remain usable at `100%` scale in the top-right Corner HUD when `fitToView()` zooms out on the full CPU.

---

## 3. Deterministic Generator (`scripts/generate-cpu-sample.mjs`) & E2E File Cap (`42 -> 43`)

- **Decision**:
  - Place the deterministic generator/assembler at **`scripts/generate-cpu-sample.mjs`** (pure Node ESM, zero external dependencies, supporting `node scripts/generate-cpu-sample.mjs` to emit `web/public/samples/simple-cpu-ascii-dot-matrix.json` and `node scripts/generate-cpu-sample.mjs --check` to verify byte-identical reproducibility). Keeping it in `scripts/` outside `web/src/` avoids polluting `web/tsconfig.json`, `web/biome.json`, and `web/src/e2e/tier1_features.test.ts` (`T1-F16-03`/`T1-F16-04`) import/count guards.
  - Add dedicated E2E verification in **`web/src/e2e/phase13_cpu_sample.test.ts`**, register `'./phase13_cpu_sample.test.ts'` in `allowedE2eSources` (`web/src/e2e/tier1_features.test.ts`) and `allowedE2eTestFiles` (`web/src/e2e/tier4_scenarios.test.ts`), and bump the `web/src/e2e/` file cap **`42 -> 43`** (`39` `.test.ts` + `4` helpers, extending `011 §6` / Phase 12 `42`).

---

## 4. Verification Heap Default (`512 MB -> 1024 MB`, Superseding `003 §1`)

- **Context**: With `126` TypeScript/Svelte files across `web/src/`, `svelte-check` exceeded the `512 MB` `NODE_OPTIONS` heap cap (`exit 134` at `~520 MB`) when running `./scripts/check.sh` without a manual environment override.
- **Decision**: Bump the default `NODE_OPTIONS` heap cap in `scripts/check.sh:9` and `DEVELOPMENT.md:15` from `--max-old-space-size=512` to **`--max-old-space-size=1024`**, explicitly superseding [003 §1](./003-viewport-ui-integration.md#1-verification-heap-default-256-mb--512-mb) so `./scripts/check.sh` and `npm --prefix web run check` pass reliably out of the box.
