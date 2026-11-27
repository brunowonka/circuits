# SAMPLE-05: Hello World ASCII Memory Loop

- **Sample ID**: `SAMPLE-05`
- **Slug (`id`)**: `hello-world-memory-display`
- **Title**: `Hello World ASCII Memory Loop`
- **Static Bundle Path**: `/samples/hello-world-memory-display.json`
- **Normative Coverage**: **REQ-STOR-005**, **REQ-STOR-007**, **REQ-STOR-008**, **REQ-EDIT-009**, **COMP-001**, **COMP-016**, **COMP-017**, **COMP-029**, **COMP-034**, **COMP-035**
- **Decision Log Reference**: [decision-log/008-component-library-expansion-and-samples.md §5.2](../../decision-log/008-component-library-expansion-and-samples.md#52-sample-05-hello-world-xff-memory--ascii-rolling-display-loop-hello-world-memory-display)

---

## 1. Description

**Manifest Description**: *"Streams \"Hello World     \\xFF\" from a 64 KiB ROM through an 8-bit address counter into a 25-character ASCII rolling display, clearing and looping on 0xFF."*

This sample demonstrates a self-looping ROM-to-ASCII-display controller built from `6` active simulation primitives: a `10`-tick half-period clock (`io_clock`), an inverted-clock phase inverter (`gate_not`), an 8-bit address counter (`seq_counter_8`), a read-only `64 KiB R/W Memory` (`mem_rw_64k`, `readOnly: true`) pre-loaded with the 17-byte sequence `"Hello World     \xFF"`, an 8-input AND sentinel detector (`gate_and_8`), and a 25-character `ASCII Rolling Display` (`io_ascii_display`). Complementary `!Clock` phasing eliminates setup/hold races between ROM address updates, character capture, and `0xFF` loop reset so every cycle restarts cleanly with zero duplicate `'H'` characters.

---

## 2. Circuit Architecture & Components

### 2.1 Component Inventory

| Role | `typeId` | Qty | Configuration / Properties | Notes |
| :--- | :--- | :---: | :--- | :--- |
| **System Clock** | `io_clock` (**COMP-017**) | 1 | `label: "Clock"`, `halfPeriodTicks: 10` | Drives counter, ASCII display, and `!Clock` |
| **Phase Inverter** | `gate_not` (**COMP-001**) | 1 | `label: "!Clock"` | Rising edge occurs on falling half-cycle of `Clock` |
| **Address Counter** | `seq_counter_8` (**COMP-016**) | 1 | `label: "Addr Counter"` | `q0..q7` drive `mem_rw_64k.a0..a7` |
| **Message ROM** | `mem_rw_64k` (**COMP-035**) | 1 | `label: "Message ROM"`, `readOnly: true`, `initialChunks: [{ offset: 0, dataB64: "SGVsbG8gV29ybGQgICAgIP8=" }]` | Holds `"Hello World     \xFF"` (`0x0000..0x0010`); `a8..a15`, `din0..7`, `rw` unwired (`0` = Read) |
| **ASCII Marquee** | `io_ascii_display` (**COMP-034**) | 1 | `label: "ASCII Display"` | `d0..d7` wired to `dout0..dout7`; `rst` unwired (`0`) |
| **0xFF Loop Detector** | `gate_and_8` (**COMP-029**) | 1 | `label: "0xFF Detector"` | `in0..in7` wired to `dout0..dout7`; `out` drives `Addr Counter.rst` |

**Total Primitive Count**: `6` active primitives (+ `3` `anno_box`, `4` `anno_label` annotations; `customIcs: []`).

### 2.2 Signal & Memory Image Layout

- **Initial ROM Payload (`0x0000..0x0010`, `17` bytes)**:
  - `0x00..0x0F` (`16` bytes): `"Hello World     "` (`0x48, 0x65, 0x6C, 0x6C, 0x6F, 0x20, 0x57, 0x6F, 0x72, 0x6C, 0x64, 0x20, 0x20, 0x20, 0x20, 0x20`)
  - `0x10` (`1` byte): `0xFF` (clear-screen & loop-reset sentinel)
  - `0x0011..0xFFFF`: `0x00`
- **Canonical Sparse Encoding (`REQ-STOR-007`)**: `[{ offset: 0, dataB64: "SGVsbG8gV29ybGQgICAgIP8=" }]`.

---

## 3. Functional Requirements & Signal Behavior

### 3.1 Complementary `!Clock` Phasing (Glitch-Free Timing Proof)

With `io_clock` `halfPeriodTicks = 10` (`20`-tick period):
1. **Prefetch on Falling Half-Cycle (`!Clock` rises at `T = 1, 21, 41, ...`)**:
   - `mem_rw_64k` latches `a0..a7 = Addr Counter.q0..q7` on `!Clock` rising edge and drives `dout0..dout7 = mem[addr]` `1` tick later (`T = 2, 22, 42, ...`), leaving `8` ticks of setup margin before `Clock` rises.
2. **Display Capture & Counter Increment (`Clock` rises at `T = 10, 30, 50, ...`)**:
   - `io_ascii_display` captures stable `mem.dout` (`'H'` at `T = 10`, `'e'` at `T = 30`, ..., `' '` at `T = 310`), shifting the 25-character marquee left by `1` cell per cycle.
   - Simultaneously at `T = 10, 30, ...`, `seq_counter_8` increments `addr → addr + 1` (`1` tick delay); `mem_rw_64k` ignores the address change until the next `!Clock` rising edge (`T = 21, 41, ...`), preventing any duplicate `'H'` or mid-cycle data corruption.
3. **`0xFF` Clear & Async Counter Reset (`T = 321..351`)**:
   - At `T = 321`, `!Clock` reads `mem[0x10] = 0xFF` (`T = 322`).
   - At `T = 323`, `gate_and_8` asserts `Addr Counter.rst = 1`, asynchronously resetting `Addr Counter.q` to `0x00` at `T = 324` (`6` ticks before `T = 330`).
   - At `T = 330`, `Clock` rises while `mem.dout == 0xFF`: `io_ascii_display` clears all 25 cells to spaces (`0x20`), while `Addr Counter.rst == 1` holds `q = 0x00`.
   - At `T = 341`, `!Clock` reads `mem[0x00] = 'H'` (`T = 342`), deasserting `gate_and_8.out` (`rst = 0`) at `T = 343`, so `T = 350` cleanly clocks `'H'` and restarts the loop indefinitely.

---

## 4. Organizational Annotations & Layout

- **`anno_box` Regions** (**REQ-EDIT-009**):
  1. `Clock & Address Counter` (`20 × 37`) — frames `io_clock`, `seq_counter_8`, and `gate_not` (`!Clock`).
  2. `64 KiB Program ROM` (`15 × 37`) — frames `mem_rw_64k` (`Message ROM`).
  3. `Display & 0xFF Loop Reset` (`23 × 37`) — frames `io_ascii_display` and `gate_and_8` (`0xFF Detector`).
- **`anno_label` Callouts**:
  - `Half-period = 10 ticks`
  - `!Clock reads ROM on falling half-cycle`
  - `0x00..0x10: Hello World     \xFF`
  - `0xFF clears display & resets counter`

---

## 5. E2E Verification Criteria

An automated E2E test suite verifying `SAMPLE-05` under the real Rust/Wasm simulation engine (`WasmSimBackend`) and `MockSimBackend` **MUST** assert:

1. **Bundle & Sample Picker Load**:
   - `/samples/hello-world-memory-display.json` passes `importProjectBundle()` (`customIcs: []`, zero `port_input`/`port_output`) and `compileSchematic()` with zero diagnostics and zero mid-wire pin crossings (`T5-P7-13`), loads cleanly with `isDirty === false` and `lastSavedAt === null`, and performs zero storage writes.
2. **ROM Configuration & `ReadMemory` RPC**:
   - `mem_rw_64k` has `readOnly === true` and `ReadMemory` RPC returns `"Hello World     \xFF"` (`17` bytes) at `0x0000..0x0010` followed by `0x00`.
3. **First Cycle & Zero Duplicate `'H'`**:
   - Stepping clock edges from `0` through `16` cycles shifts `'H'`, `'e'`, ..., `' '` monotonically into `io_ascii_display` (`25`-byte VRAM), ending with `"         Hello World     "` and zero duplicate `'H'`.
4. **`0xFF` Screen Clear & Multi-Cycle Loop**:
   - On the 17th clock cycle (`0xFF`), `io_ascii_display` clears to `25` ASCII spaces (`' '.repeat(25)`) and `seq_counter_8` resets to `0x00`; continuing through cycles `18..33` reproduces `"         Hello World     "` cleanly on cycle 2.
5. **Renderer & Engine Parity**:
   - `PixiSchematicRenderer` renders the live marquee text inside the stage display tree, and `WasmSimBackend` produces byte-identical VRAM across multiple cycles compared to `MockSimBackend`.
