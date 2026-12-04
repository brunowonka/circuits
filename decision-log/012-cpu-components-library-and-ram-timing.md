# 012: CPU Components Library Expansion, Combinatorial RAM Timing & Net Tunnels

This decision log records the reconciled specification, architectural, simulation-engine, renderer, UI/UX, storage, and curated-sample decisions for **Phase 12 — CPU Components Library Expansion (`COMP-037`–`COMP-047`), Combinatorial `COMP-035`, `SAMPLE-05` Rework & `anno_tunnel` (`REQ-NET-008`)** (`ORIGINAL_REQUEST.md` `2026-12-04`, sourced from `cpu-components-and-ram-spec.md`): (1) revising **`COMP-035` (`mem_rw_64k`)** from rising-edge clocked reads to **purely combinatorial (`1 tick`) reads** with rising-edge write-through and `WriteMemory` `dout` synchronization, (2) reworking **`SAMPLE-05` (`hello-world-memory-display`)** from `6` to `5` active primitives for combinatorial ROM reads, (3) adding **`COMP-037`–`COMP-047`** (8-bit/4-bit registers, 8-bit program counter, 4×8 dual-port register file requiring `MAX_COMPONENT_OUTPUTS = 16`, 4-phase ring counter, 2:4/3:8 decoders in `'Multiplexers'`, 4:1×8 and 8:1×1 MUXes, interactive `io_ascii_input` with default `65` `'A'` + keyboard capture + Corner HUD pinning, and `io_const_1` constant high source), and (4) including **`anno_tunnel` (`REQ-NET-008`)** in `'Subcircuit Ports'` with scope-isolated trimmed case-sensitive label unioning.

- **Date**: `2026-12-04`
- **Phases Covered**: Phase 12 (`M1`–`M6`)
- **Extends / Reconciles**:
  - [008 §1–§2, §5](./008-component-library-expansion-and-samples.md) (updates `COMP-035` `mem_rw_64k` read timing and `SAMPLE-05` topology; enlarges `OutputNodes` capacity from `12` to `16`; retains the `10` `PaletteCategory` groups)
  - [009 §3](./009-storage-zoom-pinning-placement-and-alu-sample.md#3-r3--zoom-pinned-interactive-io-components-req-rend-006--sample-06-pinning) & [010 §1](./010-pinned-hud-global-toggle-and-sample-layout.md) (expands `PINNABLE_IO_TYPE_IDS` from `9` to `10` eligible `io_*` types by adding `io_ascii_input`, while excluding `io_const_1`)
  - [011 §1](./011-multiline-note-elements.md#1-classification-compiler-stripping--data-model-req-edit-010-arch-003-req-stor-003-req-comp-004) (keeps `ANNOTATION_CATALOG` at `4` pinless `0°`-locked types while placing `anno_tunnel` in a dedicated `TUNNEL_CATALOG` under `'Subcircuit Ports'`)

---

## 1. `COMP-035` (`mem_rw_64k`) Combinatorial Read & `SAMPLE-05` Rework

### 1.1 `mem_rw_64k` Combinatorial Reads, Write-Through & `WriteMemory` `dout` Sync
- **Ambiguity**: The Phase 8 specification (`008 §2.4`) modeled `mem_rw_64k` with synchronous rising-edge (`clk 0→1`) reads and "No-Change" writes, requiring an extra inverter (`!clk`) and half-cycle clocking for instruction/data fetch. For a clean 8-bit CPU sampler, instruction fetch (`PC -> ROM -> Decode`) and zero-clock ROM/LUT usage require unclocked combinatorial address lookup, and live `WriteMemory` RPC edits in Modal D must reflect on `dout0..dout7` if the currently addressed byte changes.
- **Decision**: Update **`COMP-035` (`mem_rw_64k`)** in [COMPONENTS.md](../COMPONENTS.md) §7 and [IPC_PROTOCOL.md](../IPC_PROTOCOL.md) §3.2–§3.4, §4.2 (keeping footprint `7 × 30`, pin indices/coordinates, `initialChunks`, and `readOnly` persistence 100% backward-compatible):
  - **Initial Load / `Reset` (`Tick(0 → 1)`)**: Initializes `mem[0..65536]` from `initialChunks` (zero-filled elsewhere), `dout_current = 0x00`, `prev_clk = Low`, and schedules an initial evaluation on `Tick(0 → 1)` so `dout0..dout7` settles to `mem[addr]` (i.e. `mem[0x0000]` when `a0..a15` are `0`) on tick `1` without requiring any `clk` edge.
  - **Combinatorial Read (`1 simulation tick` propagation delay, `REQ-SIM-004`)**: `dout` continuously reflects `mem[addr]` (`addr = Σ (a[i] << i)`), regardless of `clk` or `rw` state. Leaving `clk` and `rw` unwired (`0` per `REQ-SIM-002`) operates cleanly as an unclocked combinatorial ROM/LUT.
  - **Rising-Edge Clocked Write with Write-Through (`prev_clk == 0 && curr_clk == 1`)**: If `rw == 1 && !readOnly`, commits `mem[addr] = Σ (din[i] << i)` AND updates `dout0..dout7 = din` at `T + 1` (write-through semantics so `dout == mem[addr]` holds continuously). If `rw == 0` or `readOnly == true`, `mem` is unchanged. Transitions on `din0..din7` or `rw` without a rising `clk` edge never mutate `mem` or `dout`.
  - **Idle-Jump Guard (`needs_tick_work` / `hasPendingGateChange`)**: Returns `true` whenever `mem[addr] != dout_current || curr_clk != prev_clk`.
  - **Fanout Registration (`crates/sim-core/src/engine.rs`)**: Registers **all 16 `addr_nodes` (`a0..a15`) AND `clk_node`** in `next_fanout` via `push_unique_fanout`.
  - **`WriteMemory` RPC `dout` Sync (`write_memory_slice`)**: Validates args and mutates `mem[start..end]` **without** synchronously advancing `current_tick`, `dout_current`, or `node_states`. In `engine.rs`, after mutating `mem`, checks `unit.needs_tick_work(...)` and enqueues `unit_idx` onto `self.current_queue` (if not already scheduled in the current epoch) so `dout` syncs on the very next tick (`T + 1`) and `clear_idle_queue()` does not skip it. (`MockSimEngine.hasPendingGateChange()` iterates `evalUnits` and detects `mem[addr] !== unit.doutCurrent` automatically.)

### 1.2 `SAMPLE-05` (`hello-world-memory-display`) 5-Primitive Rework (`REQ-STOR-008`)
- **Decision**: Because combinatorial `COMP-035` updates `dout` `1 tick` after `Addr Counter` increments (before `Clock` rises), hitting `0xFF` mid-cycle in the old `6`-primitive circuit would reset `Addr Counter` `15` ticks early. Rework `web/public/samples/hello-world-memory-display.json` and [docs/samples/hello-world-memory-display.md](../docs/samples/hello-world-memory-display.md) to **`5` active primitives**:
  - Remove `gate_not` (`!Clock`, `id: 6`) and its `clk` wires (`Message ROM.clk` and `Message ROM.rw` remain unwired).
  - Wire `gate_and_8.out` (`0xFF Detector`) to **both** `Addr Counter.rst` and `ASCII Display.rst` (`io_ascii_display.rst @(0, 11)` asynchronously clears all 25 characters to `' '` in `1 tick`).
  - Update `Message ROM` `initialChunks` to `18` bytes (`0x00..0x0F`: `"Hello World     "`, `0x10`: `0x00` no-op holding the full string across `T = 310..330`, `0x11`: `0xFF` sentinel; Base64 `"SGVsbG8gV29ybGQgICAgIAD/"`).
  - Verified timeline (`halfPeriodTicks = 10`): `T = 1` `ROM.dout = 'H'`; `T = 10..310` (`16` rising edges) shift in `"Hello World     "`; `T = 330` (17th rising edge) `Addr` becomes `0x11` (`T = 331`) -> `ROM.dout = 0xFF` (`T = 332`) -> `rst = 1` (`T = 333`) -> both clear (`T = 334`) -> `ROM.dout = 'H'` (`T = 335`) -> `rst = 0` (`T = 336`, `prev_clk == 1` preserved); `T = 350` restarts cleanly. E2E `phase9_samples.test.ts` (`T2-P9-02`, `T3-P9-03`) shifts initial sampling offset to `T = 15` (`+20` per step) and asserts `5` active primitives.

---

## 2. Part 4 Inclusion: Named Net Tunnels (`anno_tunnel`, `REQ-NET-008`)

- **Ambiguity**: `cpu-components-and-ram-spec.md` Part 4 proposed `anno_tunnel` as optional, leaving open whether it belongs in `'Subcircuit Ports'` or `'Annotations'`, whether it rotates, and how blank or cross-scope labels behave.
- **Decision**: **Include** `anno_tunnel` (`"Net Tunnel"`) under new normative requirement **`REQ-NET-008`** (`REQ-NET-` prefix preserves `audit-status.sh` 12-prefix parity):
  - **Catalog & Category Boundary (`web/src/core/catalog.ts`)**: Place in **`'Subcircuit Ports'`** (keeping `PALETTE_CATEGORY_ORDER` at `10` categories, `'Annotations'` at index `8`, `PORT_MARKER_CATALOG` at `2` items, and `ANNOTATION_CATALOG` at `4` items). Export a dedicated `TUNNEL_CATALOG: readonly ComponentDescriptor[]` (`1` item) merged into `STATIC_CATALOG_BY_TYPE` and `getAllCatalogDescriptors()`. `BUILTIN_CATALOG` grows `36 -> 47`; total static catalog grows `42 -> 54` (`47 + 2 + 1 + 4`).
  - **`isTunnelTypeId` vs `isAnnotationTypeId` (`web/src/core/schematic.ts`)**: Export `export type TunnelTypeId = 'anno_tunnel'` and `isTunnelTypeId()`. Keep `isAnnotationTypeId()` strictly for the `4` pinless `0°`-locked visual annotations (`anno_box`, `anno_label`, `anno_note`, `anno_inline_note`). Thus `anno_tunnel` automatically inherits `0°/90°/180°/270°` rotation, wire/pin routing, `isolatedPins` isolation on drop/duplicate, live `io` pin readout in `PropertyInspector.svelte`, and exclusion from `PINNABLE_IO_TYPE_IDS`.
  - **Footprint & Pin Coordinates**: `2 × 2` (`48 × 48px`), single `io` pin (`bitWidth: 1`, `index: 0`, `localX: 0, localY: 1`), `defaultLabel: ''`, `defaultParams: {}`. Rotated world offsets: `0° -> (0, 1)`, `90° -> (1, 0)`, `180° -> (2, 1)`, `270° -> (1, 2)`.
  - **Scope-Isolated Compilation & Stripping (`web/src/core/compiler.ts`)**:
    - Label matching key: `const key = comp.label.trim()` (**trimmed** leading/trailing whitespace, **case-sensitive** exact match).
    - Empty/whitespace-only `key.length === 0` tunnels **never** union with any other tunnel and display an amber `#F59E0B` warning outline + `'! Needs label'` pill on canvas and validation notice in the Inspector.
    - Each `compileScope()` invocation allocates a fresh local `tunnelTokensByLabel = new Map<string, number>()`, guaranteeing tunnels union **strictly within the same schematic scope** and never cross Custom IC boundaries or sibling instances.
    - Stripped completely prior to `FlattenedNetlist` (`ARCH-003`) with zero `sim-core` or IPC changes and zero tick delay; multi-output contention across same-label tunnels triggers `MULTI_DRIVER_CONTENTION` (`REQ-NET-002`); excluded from `extractSortedPorts()` / `validateCustomIcForPackaging()` (`REQ-NET-007`).

---

## 3. Catalog Expansion (`COMP-037`–`COMP-047`), `OutputNodes` & Palette Placement

### 3.1 `PaletteCategory` for Decoders & `MAX_COMPONENT_OUTPUTS = 16`
- **Decision**:
  - Place `dec_2to4` (`COMP-042`) and `dec_3to8` (`COMP-043`) under existing **`'Multiplexers'`** (`5 -> 9` items), preserving `PALETTE_CATEGORY_ORDER` (`10` categories) and `'Annotations'` index `8` asserted by existing Phase 6/8 tests.
  - Enlarge `MAX_COMPONENT_OUTPUTS` in `crates/sim-core/src/types.rs` from `12` to **`16`** and add `OutputNodes::from_16([NodeId; 16])` so `seq_regfile_4x8` (`16` outputs) remains inline with zero heap indirection.

### 3.2 Reconciled Pinouts, Naming & Timing (`COMP-037`–`COMP-047`)
All multi-bit pins are `bitWidth: 1` and **LSB-first top-to-bottom** (`SPEC.md` §3.1):
- **`COMP-037` (`seq_reg_8`, `8-Bit Register`, `'Sequential'`, `5 × 13`)**: Inputs (`11`): `d0..d7 @(0,1..8)`, `we @(0,10)`, `clk @(0,11)`, `rst @(0,12)`. Outputs (`8`): `q0..q7 @(5,1..8)`. Async active-high `rst` (updates `prev_clk`); rising `clk` captures `d` when `we == 1`. Live `0xNN` canvas badge.
- **`COMP-038` (`seq_reg_4`, `4-Bit Register`, `'Sequential'`, `5 × 9`)**: Inputs (`7`): `d0..d3 @(0,1..4)`, `we @(0,6)`, `clk @(0,7)`, `rst @(0,8)`. Outputs (`4`): `q0..q3 @(5,1..4)`. Identical 4-bit semantics; live `0xN` canvas badge.
- **`COMP-039` (`seq_pc_8`, `8-Bit Program Counter`, `'Sequential'`, `5 × 14`)**: Inputs (`12`, correcting draft prose typo `(11)`): `d0..d7 @(0,1..8)`, `load @(0,10)`, `inc @(0,11)`, `clk @(0,12)`, `rst @(0,13)`. Outputs (`9`): `q0..q7 @(5,1..8)`, `cout @(5,11)`. Priority: `rst == 1` -> `0x00`; else rising `clk`: `load == 1` -> `d`, else `inc == 1` -> `(count + 1) & 0xFF`. `cout` is combinational `1-tick`: `1` iff `rst == 0 && load == 0 && inc == 1 && next_count == 0xFF` (fanout registers `clk`, `rst`, `load`, and `inc`). Live `0xNN` canvas badge.
- **`COMP-040` (`seq_regfile_4x8`, `4x8 Register File`, `'Sequential'`, `7 × 22`)**: Inputs (`17`): `din0..din7 @(0,1..8)`, `wa0..wa1 @(0,10..11)`, `we @(0,12)`, `ra0..ra1 @(0,14..15)`, `rb0..rb1 @(0,17..18)`, `clk @(0,20)`, `rst @(0,21)`. Outputs (`16`): `qa0..qa7 @(7,1..8)`, `qb0..qb7 @(7,10..17)`. Clocked rising-edge write (`we == 1`) + async `rst` + combinatorial `1-tick` dual-port read (`qa = regs[ra]`, `qb = regs[rb]`; fanout registers `ra0, ra1, rb0, rb1, clk, rst`). Live `R0: 0x..`..`R3: 0x..` canvas readouts.
- **`COMP-041` (`seq_ring_4`, `4-Phase Ring Counter`, `'Sequential'`, `4 × 6`)**: Inputs (`3`): `clk @(0,1)`, `halt @(0,3)`, `rst @(0,4)`. Outputs (`4`): `t0..t3 @(4,1..4)`. Cold load / `Reset` initializes `step = 0, prev_clk = 0, out_current = 0b0000`, settling `t0 = 1, t1..t3 = 0` on `Tick(0 → 1)`. Async `rst == 1` resets `step = 0`; rising `clk` with `halt == 0` advances `(step + 1) & 3`. Live active phase indicator.
- **`COMP-042` (`dec_2to4`, `2:4 Decoder`, `'Multiplexers'`, `4 × 6`)**: Inputs (`3`): `sel0 @(0,2)`, `sel1 @(0,3)`, `en @(0,5)`. Outputs (`4`): `y0..y3 @(4,1..4)`. Reverse-tapered trapezoid; `y[i] = 1` iff `en == 1 && i == s` (`1 tick`).
- **`COMP-043` (`dec_3to8`, `3:8 Decoder`, `'Multiplexers'`, `4 × 10`)**: Inputs (`4`): `sel0..sel2 @(0,3..5)`, `en @(0,8)`. Outputs (`8`): `y0..y7 @(4,1..8)`. Reverse-tapered trapezoid; `y[i] = 1` iff `en == 1 && i == s` (`1 tick`).
- **`COMP-044` (`mux_4to1_8`, `4:1 MUX (8-Bit)`, `'Multiplexers'`, `5 × 39`)**: Inputs (`34`): `a0..a7 @(0,1..8)`, `b0..b7 @(0,10..17)`, `c0..c7 @(0,19..26)`, `d0..d7 @(0,28..35)`, `sel0 @(0,37)`, `sel1 @(0,38)`. Outputs (`8`): `out0..out7 @(5,15..22)`.
- **`COMP-045` (`mux_8to1_1`, `8:1 MUX (1-Bit)`, `'Multiplexers'`, `4 × 13`)**: Inputs (`11`): `in0..in7 @(0,1..8)`, `sel0..sel2 @(0,10..12)`. Outputs (`1`): `out @(4,5)`.
- **`COMP-046` (`io_ascii_input`, `ASCII Key Input`, `'Inputs & Sources'`, `5 × 9`)**: Inputs (`0`), Outputs (`8`): `out0..out7 @(5,1..8)`, `defaultParams: { value: 65 }` (`0x41` `'A'`).
- **`COMP-047` (`io_const_1`, `Constant HIGH (1)`, `'Inputs & Sources'`, `2 × 2`)**: Inputs (`0`), Outputs (`1`): `out @(2,1)`. `EvalUnitRuntime::ConstOne` initializes `current_output = Low` on cold load/Reset so `Tick(0 → 1)` settles `0 → 1` and propagates downstream; remains `1` permanently.

---

## 4. `io_ascii_input` (`COMP-046`) Default `65`, Corner HUD Pinning & Keyboard Capture

### 4.1 Default `65` (`0x41` `'A'`) & `PINNABLE_IO_TYPE_IDS` (`9 -> 10`)
- **Decision**:
  - Every `io_ascii_input` fallback site across Rust (`crates/sim-core/src/netlist.rs`), `MockSimEngine` (`web/src/worker/mockSimEngine.ts`), catalog (`web/src/core/catalog.ts`), `WorkspaceLogic` (`web/src/ui/state/workspaceLogic.ts`), `SchematicScene.ts`, and `PropertyInspector.svelte` **MUST** default omitted `params.value` to **`65`** (`0x41` `'A'`), while `io_input_8` continues defaulting omitted `params.value` to `0`.
  - Add `'io_ascii_input'` to `PINNABLE_IO_TYPE_IDS` (`9 -> 10` eligible types in `REQ-REND-006`) so users can pin the ASCII Key Input to the corner HUD alongside `io_ascii_display` at low zoom. Exclude `'io_const_1'` (passive constant rail like `io_clock`).
  - Reuses SPSC `InputKind::ByteSet = 3` (`IPC-006`) and Rust `ComponentRuntimeRef::Input8` with zero wire-format changes.

### 4.2 Headless Keyboard Capture Arming Lifecycle (`WorkspaceLogic`)
- **Decision**: Track `armedAsciiInputId: ComponentId | null` (`armAsciiInput`, `toggleArmAsciiInput`, `syncArmedAsciiInputIfMissing`) in `web/src/ui/state/workspaceLogic.ts` (zero DOM imports, `ARCH-004`):
  - **Arming**: Clicking the world or HUD keycap actuator (`(14, 42, 90, 148)` / `PINNED_DISPLAY_SPECS.io_ascii_input`) or clicking the Inspector `"Click to Type (Capture Keyboard)"` toggle button (calling `.blur()` on click) toggles `armedAsciiInputId` when `!disposed && peekIcStack.length === 0`.
  - **Auto-Disarm**: Automatically clears `armedAsciiInputId` on `Escape` (preceding selection clear / peek exit), selection changes away from `armedAsciiInputId`, opening any modal, entering IC peek, arming palette placement, switching to `'wire'`/`'pan'`, component removal/type change, project load, or `handleWindowBlur()`. Simulation `reset()` preserves `armedAsciiInputId` if the component still exists while resetting output byte to `params.value ?? 65`.
  - **Key Precedence (`handleKeyDown`)**: Evaluated after `isTextInputTarget` (`<input>`/`<textarea>`/`<select>`, NOT `<button>`) and `activeModal !== 'none'`. While armed (`!mod && !alt`): `Escape` disarms; `Enter` pokes `0x0A`; `Backspace` pokes `0x08`; single-char `0x20..0x7E` pokes `charCodeAt(0)`; `Delete` is swallowed (`preventDefault: true`) so it does not delete the armed component; `Ctrl/Cmd+*` passes through to standard shortcuts.

---

## 5. Traceability, Wireframes & Test Impact (M1–M6)

- **Normative IDs (`audit-status.sh`)**: Adds **`REQ-NET-008`** and **`COMP-037`..`COMP-047`** (`122 -> 134` tracked items at 100% parity); updates `COMP-035`, `REQ-REND-006`, and `REQ-STOR-008` / `SAMPLE-05`.
- **Wireframes (`validate-wireframes.py`)**: M1 Designer adds `docs/wireframes/15-cpu-components-library-and-tunnels.{md,svg}` and updates `13-zoom-pinned-io-components.md` (`9 -> 10` pinned IO types) and `docs/wireframes/README.md`.
- **Existing Tests Requiring Expected-Value Updates in M2–M5**:
  - `web/src/core/catalog.test.ts` (`BUILTIN_CATALOG` `36 -> 47`, total static catalog `42 -> 54`, `'Multiplexers'` `5 -> 9`, `'Subcircuit Ports'` `2 -> 3`, `TUNNEL_CATALOG`).
  - `crates/sim-core/tests/domain_and_netlist.rs` (`MAX_COMPONENT_OUTPUTS == 16`), `engine_simulation.rs` & `engine_proptest.rs` (`COMP-035` combinatorial read + write-through + `WriteMemory` sync, `SAMPLE-05` 5-primitive smoke, `COMP-037`..`047` unit & oracle coverage).
  - `web/src/worker/__tests__/parity.test.ts` (`mem_rw_64k` combinatorial read + `WriteMemory` sync, `SAMPLE-05` mini trace, `COMP-037`..`047`).
  - `web/src/e2e/phase8_t1_features.test.ts`, `phase8_t2_boundaries.test.ts`, `phase8_t3_pairwise.test.ts`, `phase8_t4_scenarios.test.ts` (`COMP-035` combinatorial read/write-through expectations, `searchCatalog('Multiplexers')`, `searchCatalog('ascii')`, `PALETTE_CATEGORY_ORDER`).
  - `web/src/e2e/phase9_samples.test.ts` (`SAMPLE-05` 5 primitives, `T = 15` offset, zero `gate_not`), `phase10_r1_r5.test.ts` (`P10-R3-01` `9 -> 10` pinnable IO types), `tier1_features.test.ts` (`allowedE2eSources` + cap `41 -> 42`), `tier2_boundaries.test.ts` (`42 -> 54`), plus new `web/src/e2e/phase12_cpu_components.test.ts`.
