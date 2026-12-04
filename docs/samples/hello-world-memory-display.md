# SAMPLE-05: Hello World ASCII Memory Loop

- **Sample ID**: `SAMPLE-05`
- **Slug (`id`)**: `hello-world-memory-display`
- **Title**: `Hello World ASCII Memory Loop`
- **Static Bundle Path**: `/samples/hello-world-memory-display.json`
- **Normative Coverage**: **REQ-STOR-005**, **REQ-STOR-007**, **REQ-STOR-008**, **REQ-EDIT-009**, **COMP-016**, **COMP-017**, **COMP-029**, **COMP-034**, **COMP-035**
- **Decision Log Reference**: [decision-log/012-cpu-components-library-and-ram-timing.md](../../decision-log/012-cpu-components-library-and-ram-timing.md) (originally [decision-log/008 §5.2](../../decision-log/008-component-library-expansion-and-samples.md#52-sample-05-hello-world-xff-memory--ascii-rolling-display-loop-hello-world-memory-display))

---

## 1. Description

**Manifest Description**: *"Streams \"Hello World     \\xFF\" from a 64 KiB ROM through an 8-bit address counter into a 25-character ASCII rolling display, clearing and looping on 0xFF."*

This sample demonstrates a self-looping combinatorial-ROM-to-ASCII-display controller built from `5` active simulation primitives: a `10`-tick half-period clock (`io_clock`), an 8-bit address counter (`seq_counter_8`), a read-only `64 KiB R/W Memory` (`mem_rw_64k`, `readOnly: true`) pre-loaded with the 18-byte sequence `"Hello World     \x00\xFF"`, an 8-input AND sentinel detector (`gate_and_8`), and a 25-character `ASCII Rolling Display` (`io_ascii_display`). Leaving `Message ROM.clk` and `Message ROM.rw` unwired demonstrates pure combinatorial ROM reads (`dout = mem[addr]` in `1` tick), while `0x00` holds the completed `"         Hello World     "` banner for one full `20`-tick clock period before `0xFF` triggers the dual async reset (`Addr Counter.rst` + `ASCII Display.rst`) cleanly.

---

## 2. Circuit Architecture & Components

### 2.1 Schematic Block Diagram

```text
+-------------------------------------------------------------------+
| Clock & Address Counter                                           |
|                                                                   |
|  +---------+          +--------------+                            |
|  |  Clock  |--out-+-->|clk           |                            |
|  | (H=10t) |      |   | Addr Counter |q0..q7                      |
|  +---------+      |   | (seq_cntr_8) |======+                     |
|                   |   |          rst |<-+   |                     |
|                   |   +--------------+  |   |                     |
+-------------------|---------------------|---|---------------------+
                    |                     |   |
                    |   +-----------------|---|---------------+
                    |   | 64 KiB Program ROM  |               |
                    |   |                 |   v               |
                    |   |            a0..a7+-------------+    |
                    |   |                  | Message ROM |    |
                    |   |  (clk,rw unwired)| (mem_rw_64k)|    |
                    |   |                  |  readOnly   |    |
                    |   |                  +-------------+    |
                    |   |                        |dout0..dout7|
                    |   +------------------------|------------+
                    |                            +======+=====+
                    |                            |      |     |
+-------------------|----------------------------|------v-----|-----+
| Display & 0xFF Loop Reset                      |   +-----------+  |
|                   |                            |   |   ASCII   |  |
|                   +----------------------------|-->|clk Display|  |
|                                                |   |    (25ch) |  |
|                                                |   |        rst|<-+--+
|                                                |   +-----------+  |  |
|                                                |                  |  |
|                                                |   +-----------+  |  |
|                                                +-->|in0..7 0xFF|--+--+
|                                                    | Detector  |out  |
|                                                    +-----------+     |
+----------------------------------------------------------------------+
```

### 2.2 Component Inventory

| Role | `typeId` | Qty | Configuration / Properties | Notes |
| :--- | :--- | :---: | :--- | :--- |
| **System Clock** | `io_clock` (**COMP-017**) | 1 | `label: "Clock"`, `halfPeriodTicks: 10` | Drives `Addr Counter.clk` and `ASCII Display.clk` |
| **Address Counter** | `seq_counter_8` (**COMP-016**) | 1 | `label: "Addr Counter"` | `q0..q7` drive `Message ROM.a0..a7`; `rst` driven by `0xFF Detector.out` |
| **Message ROM** | `mem_rw_64k` (**COMP-035**) | 1 | `label: "Message ROM"`, `readOnly: true`, `initialChunks: [{ offset: 0, dataB64: "SGVsbG8gV29ybGQgICAgIAD/" }]` | Holds `"Hello World     \x00\xFF"` (`0x0000..0x0011`); `a8..a15`, `din0..7`, `rw`, `clk` all unwired (`0` = combinatorial Read) |
| **ASCII Marquee** | `io_ascii_display` (**COMP-034**) | 1 | `label: "ASCII Display"` | `d0..d7` wired to `dout0..dout7`; `clk` wired to `Clock.out`; `rst` wired to `0xFF Detector.out` |
| **0xFF Loop Detector** | `gate_and_8` (**COMP-029**) | 1 | `label: "0xFF Detector"` | `in0..in7` wired to `dout0..dout7`; `out` drives both `Addr Counter.rst` and `ASCII Display.rst` |

**Total Primitive Count**: `5` active primitives (+ `3` `anno_box`, `4` `anno_label` annotations; `customIcs: []`).

### 2.3 Signal & Memory Image Layout

- **Initial ROM Payload (`0x0000..0x0011`, `18` bytes)**:
  - `0x00..0x0F` (`16` bytes): `"Hello World     "` (`0x48, 0x65, 0x6C, 0x6C, 0x6F, 0x20, 0x57, 0x6F, 0x72, 0x6C, 0x64, 0x20, 0x20, 0x20, 0x20, 0x20`)
  - `0x10` (`1` byte): `0x00` (`io_ascii_display` no-op byte — holds `"         Hello World     "` on screen for one full `20`-tick period)
  - `0x11` (`1` byte): `0xFF` (sentinel — triggers async reset of both `Addr Counter` and `ASCII Display`)
  - `0x0012..0xFFFF`: `0x00`
- **Canonical Sparse Encoding (`REQ-STOR-007`)**: `[{ offset: 0, dataB64: "SGVsbG8gV29ybGQgICAgIAD/" }]`.

---

## 3. Functional Requirements & Exact Tick Timeline

With `io_clock` `halfPeriodTicks = 10` (`20`-tick period; rising edges at `T = 10, 30, 50, ...`):

1. **Initial Combinatorial Settle (`T = 1`)**:
   - At `Tick(0 → 1)`, `Message ROM` reads `mem[0x0000]` combinationally (`1` tick delay, zero `clk` edge required) and drives `dout = 'H'` (`0x48`), `9` ticks before the first rising `Clock` edge at `T = 10`.
2. **Character Streaming & Hold (`T = 15..315`, safe mid-cycle checkpoints every `20` ticks)**:
   - `T = 10 → 11`: `Clock` rises; `ASCII Display` appends `'H'` (`24 spaces + "H"`), `Addr Counter` increments `0x00 → 0x01`, and at `T = 12` `Message ROM` drives `'e'` (`0x65`).
   - At `T = 15, 35, 55, ..., 315` (`16` cycles): characters `'H'`, `'e'`, `'l'`, `'l'`, `'o'`, `' '`, `'W'`, `'o'`, `'r'`, `'l'`, `'d'`, `' '`, `' '`, `' '`, `' '`, `' '` shift monotonically into `ASCII Display`, settling at `T = 315` with `"         Hello World     "` and `Addr Counter.q == 0x10` (`ROM.dout == 0x00`).
3. **`0x00` No-Op & `0xFF` Dual Async Reset (`T = 330..336`)**:
   - `T = 330 → 331` (`17th` rising edge): `Clock` rises while `ROM.dout == 0x00` (no-op; display keeps `"         Hello World     "`), and `Addr Counter` increments `0x10 → 0x11`.
   - `T = 332`: `Message ROM` outputs `mem[0x11] = 0xFF`.
   - `T = 333`: `0xFF Detector` (`gate_and_8`) drives `out = 1` onto both `Addr Counter.rst` and `ASCII Display.rst`.
   - `T = 334`: `Addr Counter` clears `q` to `0x00` AND `ASCII Display` asynchronously clears all `25` cells to spaces (`0x20`).
   - `T = 335`: `Message ROM` outputs `mem[0x00] = 'H'` (`0x48`); at this checkpoint, `ASCII Display` shows `25` spaces and `Addr Counter.q == 0x00`.
   - `T = 336`: `0xFF Detector` deasserts `rst = 0` (`prev_clk == 1` preserved on both `Addr Counter` and `ASCII Display`).
4. **Cycle 2 Restart (`T = 355`)**:
   - `T = 350 → 351` (`18th` rising edge): `Clock` rises with `ROM.dout == 'H'` and `rst == 0`, appending a single `'H'` (`24 spaces + "H"`, zero duplicate `'H'`) and incrementing `Addr Counter` to `0x01`.
   - Checkpoint `T = 355` confirms `"                        H"`, and repeating `+20` steps reproduces `"         Hello World     "` at `T = 655` and clears again at `T = 675`.

---

## 4. Organizational Annotations & Layout

- **`anno_box` Regions** (**REQ-EDIT-009**):
  1. `Clock & Address Counter` (`20 × 37`) — frames `io_clock` and `seq_counter_8`.
  2. `64 KiB Program ROM` (`15 × 37`) — frames `mem_rw_64k` (`Message ROM`).
  3. `Display & 0xFF Loop Reset` (`23 × 37`) — frames `io_ascii_display` and `gate_and_8` (`0xFF Detector`).
- **`anno_label` Callouts**:
  - `Half-period = 10 ticks`
  - `Combinatorial ROM: dout = mem[addr]`
  - `0x00..0x11: Hello World     \x00\xFF`
  - `0xFF clears display & resets counter`

---

## 5. E2E Verification Criteria

An automated E2E test suite verifying `SAMPLE-05` under the real Rust/Wasm simulation engine (`WasmSimBackend`) and `MockSimBackend` **MUST** assert:

1. **Bundle & Sample Picker Load**:
   - `/samples/hello-world-memory-display.json` passes `importProjectBundle()` (`customIcs: []`, zero `port_input`/`port_output`, `5` active primitives with no `gate_not`) and `compileSchematic()` with zero diagnostics and zero mid-wire pin crossings or overlaps, loads cleanly with `isDirty === false` and `lastSavedAt === null`, and performs zero storage writes.
2. **ROM Configuration & `ReadMemory` RPC**:
   - `mem_rw_64k` has `readOnly === true` and `ReadMemory` RPC returns `"Hello World     \x00\xFF"` (`18` bytes) at `0x0000..0x0011` followed by `0x00`.
3. **First Cycle & Zero Duplicate `'H'` (`T = 15..315`)**:
   - Stepping from `T = 15` in `+20`-tick increments shifts `'H'`, `'e'`, ..., `' '` monotonically into `io_ascii_display` (`25`-byte VRAM), ending at `T = 315` with `"         Hello World     "` and zero duplicate `'H'`.
4. **`0xFF` Screen Clear & Multi-Cycle Loop (`T = 335, 355, 655, 675`)**:
   - At `T = 335` (`315 + 20`), `io_ascii_display` clears to `25` ASCII spaces (`' '.repeat(25)`) and `seq_counter_8` resets to `0x00`; at `T = 355`, cycle 2 starts cleanly with a single `'H'`, reaches `"         Hello World     "` at `T = 655`, and clears again at `T = 675`.
5. **Renderer & Engine Parity**:
   - `PixiSchematicRenderer` renders the live marquee text inside the stage display tree, and `WasmSimBackend` produces byte-identical VRAM across multiple cycles compared to `MockSimBackend`.
