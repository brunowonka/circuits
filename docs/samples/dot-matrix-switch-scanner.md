# SAMPLE-06: 256-Switch 16×16 Dot Matrix Scanner

- **Sample ID**: `SAMPLE-06`
- **Slug (`id`)**: `dot-matrix-switch-scanner`
- **Title**: `256-Switch 16×16 Dot Matrix Scanner`
- **Static Bundle Path**: `/samples/dot-matrix-switch-scanner.json`
- **Normative Coverage**: **REQ-STOR-005**, **REQ-STOR-008**, **REQ-EDIT-001**, **REQ-EDIT-007**, **REQ-EDIT-009**, **REQ-REND-004**, **REQ-REND-006**, **COMP-001**, **COMP-008**, **COMP-009**, **COMP-016**, **COMP-026**, **COMP-036**
- **Decision Log Reference**: [decision-log/008-component-library-expansion-and-samples.md §5.3](../../decision-log/008-component-library-expansion-and-samples.md#53-sample-06-256-toggle-switches-1616-grid--1616-dot-matrix-display-dot-matrix-switch-scanner) & [decision-log/010-pinned-hud-global-toggle-and-sample-layout.md §3](../../decision-log/010-pinned-hud-global-toggle-and-sample-layout.md#3-sample-06-dot-matrix-switch-scannerjson-display-only-pinning-009-34-superseded-req-rend-006-req-stor-008)

---

## 1. Description

**Manifest Description**: *"Scans a 16×16 grid of 256 toggle switches through an 85-MUX 256:1 tree and 8-bit address counter onto a matching 16×16 dot matrix display."*

This sample arranges `256` interactive toggle switches (`io_switch`) in a clean `16 × 16` visual grid (`row = 0..15` top-to-bottom, `col = 0..15` left-to-right) matching the `16 × 16` raster pixel layout of `io_dot_matrix_16`. A free-running `io_clock` (`halfPeriodTicks: 10`) and `seq_counter_8` sweep every 8-bit pixel address `0x00..0xFF` continuously through a flat 4-level `256:1` multiplexer tree (`85 × mux_4to1_1`), committing each sampled switch state onto the corresponding dot matrix pixel on the inverted clock edge (`!Clock`).

---

## 2. Circuit Architecture & Components

### 2.1 Component Inventory

| Role | `typeId` | Qty | Configuration / Properties | Notes |
| :--- | :--- | :---: | :--- | :--- |
| **16×16 Switch Matrix** | `io_switch` (**COMP-008**) | 256 | `defaultState: 0`, unpinned (`pinned` omitted), `6u × 6u` pitch (`92u × 92u`) | Grid index `(row << 4) \| col` for `row, col ∈ 0..15` |
| **256:1 Scanner MUX Tree** | `mux_4to1_1` (**COMP-026**) | 85 | `64` L1 (`q0,q1`) + `16` L2 (`q2,q3`) + `4` L3 (`q4,q5`) + `1` L4 (`q6,q7`) | Pure combinational `4`-tick settle (`1` tick/level) |
| **Scan Clock** | `io_clock` (**COMP-009**) | 1 | `label: "Scan Clock"`, `halfPeriodTicks: 10` | `20`-tick period; full 256-pixel scan = `5,120` ticks |
| **Scan Address Counter** | `seq_counter_8` (**COMP-016**) | 1 | `label: "Scan Addr"` | `q0..q7` drive `io_dot_matrix_16.a0..a7` and MUX selects |
| **Pixel Commit Inverter** | `gate_not` (**COMP-001**) | 1 | `label: "!Clock"` | Commits `(addr, val)` on falling half-cycle of `Scan Clock` |
| **16×16 Framebuffer Display** | `io_dot_matrix_16` (**COMP-036**) | 1 | `label: "Dot Matrix"`, `color: "red"`, `pinned: true` | `row = addr[7:4]`, `col = addr[3:0]`, `16 × 16` `R8_UNORM` VRAM |

**Total Primitive Count**: `345` active primitives (+ `13` `anno_box`, `2` `anno_label` annotations; `customIcs: []`).

### 2.2 Spatial Grid & 256:1 Multiplexer Mapping

- **Switch Grid Pitch (`6u × 6u`)**: Switch `(row, col)` is placed at `(72 + 6*col, 100 + 6*row)`. Each `2 × 2` switch leaves `4u` horizontal and vertical clearance (`96px` at 100% zoom) so every rocker inner actuator is directly clickable (**REQ-EDIT-007** / `T5-P7-14`) without wire overlaps or mid-wire pin crossings (`T5-P7-13`).
- **4-Way Quadrant Exit**: Each `8 × 8` quadrant splits into four `4 × 4` blocks exiting symmetrically (`64` wires per side: Left, Top, Right, Bottom) directly into four `16`-MUX L1 banks (`rotations 180°, 270°, 0°, 90°`).
- **Address Bit Allocation (`addr = (row << 4) | col`)**:
  - `q1, q0` (`col[1:0]`): selects 1-of-4 switches inside `L1[row, col >> 2]`.
  - `q3, q2` (`col[3:2]`): selects 1-of-4 column groups inside `L2[row]`.
  - `q5, q4` (`row[1:0]`): selects 1-of-4 rows inside `L3[row >> 2]`.
  - `q7, q6` (`row[3:2]`): selects final pixel `val` inside `L4`.

---

## 3. Functional Requirements & Signal Behavior

### 3.1 Timing Budget (`20`-Tick Scan Cycle)

1. **Address Advance (`Scan Clock` rises at `T = 10, 30, ...`)**:
   - `seq_counter_8.q0..q7` transitions to `addr` at `T + 1` (`T = 11, 31, ...`).
2. **4-Level MUX Propagation (`4` ticks)**:
   - `L1` settles at `T + 2`, `L2` at `T + 3`, `L3` at `T + 4`, and `L4.out` (`io_dot_matrix_16.val`) at `T + 5` (`T = 15, 35, ...`).
3. **Pixel Commit (`!Clock` rises at `T = 21, 41, ...`)**:
   - `io_dot_matrix_16` samples `(a0..a7, val)` with **`6` ticks of setup margin** and writes `pixels[addr] = val ? 0xFF : 0x00` at `T = 22, 42, ...`.
4. **Full Frame Refresh (`256 × 20 = 5,120` ticks)**:
   - Every toggle (on `0 → 1` or off `1 → 0`) on any of the `256` switches propagates to its exact `(row, col)` dot matrix pixel within `<= 5,120` ticks (`~5 ms` at 1 MHz simulation rate per **REQ-SIM-009**).

---

## 4. Organizational Annotations & Layout

- **`anno_box` Regions** (**REQ-EDIT-009**, all dimensions within `5..=100`):
  - `16x16 Switch Matrix (Row = addr[7:4], Col = addr[3:0])` (`96 × 97`)
  - L1 MUX Bank boxes (`L1 Left (Rows 0-7)`, `L1 Left (Rows 8-15)`, `L1 Right (Rows 0-7)`, `L1 Right (Rows 8-15)`, `L1 Top (Cols 0-7)`, `L1 Top (Cols 8-15)`, `L1 Bottom (Cols 0-7)`, `L1 Bottom (Cols 8-15)`)
  - `L2 MUXes (16x 4:1)` / `L2 MUXes (Rows 8-15)`
  - `L3 + L4 MUXes` (`26 × 100`)
  - `Scanner Clock, Counter & 16x16 Dot Matrix` (`52 × 34`)
- **`anno_label` Callouts**:
  - `Cols 0..15 (addr[3:0]) ->`
  - `Rows 0..15 (addr[7:4])`

---

## 5. E2E Verification Criteria

An automated E2E test suite verifying `SAMPLE-06` under the real Rust/Wasm simulation engine (`WasmSimBackend`) and `MockSimBackend` **MUST** assert:

1. **Bundle, Inventory & Geometric Integrity**:
   - `/samples/dot-matrix-switch-scanner.json` passes `importProjectBundle()` (`customIcs: []`, zero `port_input`/`port_output`) and `compileSchematic()` with zero errors/warnings, zero mid-wire pin crossings (`T5-P7-13`), zero overlapping collinear wires, exact component inventory (`256 × io_switch` with `params.pinned === undefined`, `85 × mux_4to1_1`, `1 × io_clock`, `1 × gate_not`, `1 × seq_counter_8`, `1 × io_dot_matrix_16` [`id: 366`] with `params.pinned: true`), and monotonic `16 × 16` switch grid coordinates.
2. **Corner-HUD Display Pinning, World Switch Hit-Testing & Nearest-Neighbor Rendering**:
   - Every one of the `256` unpinned `io_switch` inner actuators in world space passes direct unobstructed `hitTestCanvasPoint` (**REQ-EDIT-007**, `T5-P7-14`) across zoom levels where switch hitboxes are distinct (`>= 35%`, e.g., `50%`, as well as `Fit` / `100%` world switch grid views).
   - Across `1%–400%` zoom (including `computeFitCamera` zoom and `50%–100%` switch-bank zoom where `(374, 54)` is off-screen), when `pinnedEnabled === true`, `pinnedHudLayer` renders the `io_dot_matrix_16` PiP card at `100%` screen scale in the top-right corner with `BufferImageSource` `scaleMode: 'nearest'` (**REQ-REND-004**, **REQ-REND-006**) while keeping the world `io_dot_matrix_16` and all wires intact on `componentLayer`/`wireLayer`.
3. **Multi-Switch Pattern Scan (Corners, Diagonals & Toggle Off)**:
   - Toggling switches at corners `(0,0)`, `(0,15)`, `(15,0)`, `(15,15)`, diagonal `(r, r)`, and arbitrary off-diagonal coordinates `(3, 11)`, `(10, 5)` and advancing a full scan (`>= 5,120` ticks) lights exact pixels `0xFF` at `(row << 4) | col` while leaving untouched switches at `0x00`.
   - Toggling a previously lit switch back off (`1 → 0`) and running another full scan clears that exact pixel back to `0x00` while preserving all remaining lit pixels.
4. **Reset & Backend Parity**:
   - `workspace.reset()` restores all switches to `defaultState: 0` and clears all `256` VRAM pixels to `0x00`; `WasmSimBackend` and `MockSimBackend` produce byte-identical `256`-byte VRAM snapshots after multi-switch patterns.
