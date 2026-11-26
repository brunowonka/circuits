# SAMPLE-02: 8-Bit Counter with Gates

- **Sample ID**: `SAMPLE-02`
- **Slug (`id`)**: `8-bit-counter-with-gates`
- **Title**: `8-Bit Counter with Gates`
- **Static Bundle Path**: `/samples/8-bit-counter-with-gates.json`
- **Normative Coverage**: **REQ-STOR-005**, **REQ-STOR-006**, **REQ-EDIT-009**, **COMP-001**, **COMP-002**, **COMP-004**, **COMP-006**, **COMP-007**, **COMP-016**, **COMP-021**
- **Decision Log Reference**: [decision-log/007-sample-project-picker.md §3.2](../../decision-log/007-sample-project-picker.md#32-sample-2-8-bit-counter-with-gates-ambiguity-11)

---

## 1. Description

**Manifest Description**: *"Drives a 95-gate synchronous 8-bit counter (master-slave D flip-flops + carry-enable chain) and a parallel 8-bit counter IC from one push-button clock."*

This sample implements a complete 8-bit rising-edge-triggered synchronous binary counter solely out of 1-input/2-input basic logic gates, clocked by a shared momentary push-button (`io_button`) alongside a built-in `8-Bit Counter` IC (**COMP-016** `seq_counter_8`). Each counter drives its own `8-Bit Scope` (`Gate Counter` and `IC Counter`) so users can step or pulse the manual clock and compare the 4-tick Master-Slave gate propagation delay (`3` ticks `0 → 1` / `4` ticks `1 → 0`) against the 1-tick built-in IC.

---

## 2. Circuit Architecture & Components

### 2.1 Component Inventory

| Role | `typeId` | Qty | Configuration / Properties | Notes |
| :--- | :--- | :---: | :--- | :--- |
| **Manual Clock Button** | `io_button` (**COMP-007**) | 1 | `label: "Clock"` | Drives shared `CLK` net |
| **Shared Clock Inverter** | `gate_not` (**COMP-001**) | 1 | `CLK_bar = NOT(CLK)` | Shared complementary clock |
| **8 × Consensus-MUX Master-Slave DFF** | `gate_and`, `gate_or` | 80 | `8 × (6 × gate_and + 4 × gate_or)` | Hazard-free positive-edge storage for `Q0..Q7` |
| **Synchronous Toggle / Carry-Enable Chain** | `gate_not`, `gate_and`, `gate_xor` | 14 | `1 × gate_not`, `6 × gate_and`, `7 × gate_xor` | Computes next-state `D0..D7` |
| **Gate Counter Scope** | `io_scope_8` (**COMP-021**) | 1 | `label: "Gate Counter"`, `radix: "dec"`, `signed: false` | Wired to `Q0..Q7` on `in0..in7` |
| **Parallel Reference IC** | `seq_counter_8` (**COMP-016**) | 1 | `label: "8-Bit Counter IC"` | `clk` from `io_button`, `rst` unwired (`0`) |
| **IC Counter Scope** | `io_scope_8` (**COMP-021**) | 1 | `label: "IC Counter"`, `radix: "dec"`, `signed: false` | Wired to `q0..q7` on `in0..in7` |

**Total Primitive Gate Count**: `95` gates (`2 × gate_not`, `54 × gate_and`, `32 × gate_or`, `7 × gate_xor`).

### 2.2 Gate-Level Topology Details

1. **Shared Clock Distribution**:
   - `CLK = io_button.out`
   - `CLK_bar = NOT(CLK)` (`1` `gate_not`)
2. **10-Gate Consensus-MUX Master-Slave Positive-Edge DFF** (per bit $i \in \{0..7\}$):
   - **Master Latch** (transparent when `CLK = 0`, locked when `CLK = 1`):
     $$A_{m,i} = D_i \land \text{CLK\_bar} \qquad B_{m,i} = Q_{m,i} \land \text{CLK} \qquad C_{m,i} = D_i \land Q_{m,i}$$
     $$T_{m,i} = A_{m,i} \lor B_{m,i} \qquad Q_{m,i} = T_{m,i} \lor C_{m,i}$$
   - **Slave Latch** (locked when `CLK = 0`, transparent when `CLK = 1`):
     $$A_{s,i} = Q_{m,i} \land \text{CLK} \qquad B_{s,i} = Q_i \land \text{CLK\_bar} \qquad C_{s,i} = Q_{m,i} \land Q_i$$
     $$T_{s,i} = A_{s,i} \lor B_{s,i} \qquad Q_i = T_{s,i} \lor C_{s,i}$$
3. **Synchronous Toggle / Carry-Enable Chain** (`14` gates):
   - $D_0 = \neg Q_0$ (`1 × gate_not`)
   - $D_1 = Q_1 \oplus Q_0$ (`1 × gate_xor`, with $T_1 = Q_0$)
   - For $i = 2..7$:
     $$T_i = T_{i-1} \land Q_{i-1} \quad (\text{`6 × gate\_and`}) \qquad D_i = Q_i \oplus T_i \quad (\text{`6 × gate\_xor`})$$

---

## 3. Functional Requirements & Signal Behavior

### 3.1 Why Consensus-MUX Master-Slave Topology Is Required

Under unit-delay simulation (**REQ-SIM-004**), naive gate counters fail in three known ways that this topology eliminates:
1. **No `Tick(0)` Latch Oscillation**: Symmetric cross-coupled `NAND`/`NOR` latches initialize all nodes to `0` at `Tick(0)` and oscillate `(0,0) ↔ (1,1)` when both control inputs start neutral. The Consensus-MUX equations initialize cleanly at `0` with zero oscillation.
2. **No 3-Input NAND Dependency**: Classic 6-NAND edge-triggered DFFs (7474) require a 3-input `NAND` gate, which is not in `COMP-001`–`COMP-006`.
3. **No Clock-Skew Race or Power-On Ripple Glitch**: Because $\text{CLK\_bar}$ lags $\text{CLK}$ by `1` tick, the consensus terms ($D_i \land Q_{m,i}$ and $Q_{m,i} \land Q_i$) bridge the 1-tick skew window without dropping the held bit, and synchronous clocking avoids ripple $Q_{\text{bar},0}$ rising at `Tick(1)` and falsely clocking higher bits.

### 3.2 Normative Timing & `io_button` Hold Safety

1. **`ColdReset` Settling (`CLK = 0`)**:
   - `seq_counter_8` initializes at `0x00`.
   - Gate counter settles (`D0 = 1 -> Qm0 = 1`, `Q0..Q7 = 0x00`) within **`5` ticks** (`Tick(5)`) with zero oscillation across any idle duration.
2. **Rising Clock Edge (`io_button`: `0 → 1`, minimum hold `>= 4` ticks)**:
   - `seq_counter_8` (`IC Counter`) increments by `+1` in **`1` tick** post-press.
   - Master-Slave DFF bits (`Gate Counter`) settle in **`3` ticks (`0 → 1`)** (`A_s → T_s → Q`) and **`4` ticks (`1 → 0`)** due to the 1-tick `CLK_bar` lag (`CLK_bar → B_s → T_s → Q`); the full 8-bit `Gate Counter` settles within **`4` ticks** post-press (vs `1` tick for `seq_counter_8`).
   - While `io_button = 1` remains held for any duration `>= 4` ticks (`4..N` ticks), `CLK_bar = 0` keeps every Master latch locked, so `Gate Counter` increments **exactly once** per button press with zero oscillation or continuous cycling.
3. **Falling Clock Edge (`io_button`: `1 → 0`, minimum release `>= 10` ticks before next press)**:
   - The synchronous carry-enable chain (`Q0 → T2..T7 → D7`) and Master latch capture (`Qm7`) settle cleanly within **`10` ticks** post-release (`>= 10` ticks release required before the next rising edge).
4. **8-Bit Wrap-Around**:
   - On the 256th rising clock edge (`255 → 0`), both `Gate Counter` and `IC Counter` wrap cleanly from `255` (`0xFF`) to `0` (`0x00`).

---

## 4. Organizational Annotations & Layout

- **`anno_box` Regions** (**REQ-EDIT-009**):
  1. `Manual Clock` — frames `io_button` and `CLK_bar` inverter.
  2. `Gate-Level Synchronous 8-Bit Counter (95 Gates)` — frames the 8 Master-Slave DFFs, the synchronous carry-enable chain, and `Gate Counter`.
  3. `Built-In Reference IC (seq_counter_8)` — frames `seq_counter_8` and `IC Counter`.
- **`anno_label` Callouts**:
  - `Master-Slave DFFs`
  - `Carry-Enable Chain`
  - `4-tick delay vs 1-tick IC`
  - `Press & release Clock button to increment`
- **Grid Compliance**: Stacked 2-input gates maintain `dy >= 3` grid units; no wire crosses an unconnected pin coordinate.

---

## 5. E2E Verification Criteria

An automated E2E test suite verifying `SAMPLE-02` under the real Rust/Wasm simulation engine (`SimEngine`) **MUST** assert all of the following:

1. **Bundle & Sample Picker Load**:
   - Loading `/samples/8-bit-counter-with-gates.json` passes `importProjectBundle()` and `compileSchematic()` with zero errors/contention, activates with `isDirty === false` and `lastSavedAt === null`, and writes nothing to `IndexedDB`/`localStorage`.
2. **`ColdReset` Settling**:
   - Advancing `5` ticks with `io_button = 0` yields `Gate Counter === 0` and `IC Counter === 0`; advancing `20` more idle ticks produces zero spurious changes.
3. **Multi-Pulse Counting & Timing Comparison**:
   - Driving `N = 1..16` clock cycles (each cycle: `io_button = 1` held `>= 4` ticks, then `io_button = 0` released `>= 10` ticks):
     - After `1` tick of `io_button = 1`, `IC Counter` (`seq_counter_8`) already equals `k`, while `Gate Counter` settles to `k` after `>= 4` ticks (`3` ticks for `0 → 1` bits, `4` ticks for `1 → 0` bits).
     - At end of each cycle `k`, `Gate Counter === k` and `IC Counter === k`.
4. **Sustained Hold Safety (`io_button = 1` held `>= 20` ticks)**:
   - Pressing and holding `io_button = 1` for `25` consecutive ticks increments `Gate Counter` and `IC Counter` **exactly once**, with zero oscillation or extra increments while held.
5. **8-Bit Wrap-Around (`255 → 0`)**:
   - Running `256` valid clock cycles (`press 4t + release 10t`) advances both `Gate Counter` and `IC Counter` through `255` and wraps cleanly to `0` on cycle `256`.
6. **Reset Behavior**:
   - Invoking simulation **Reset** restores both `Gate Counter` and `IC Counter` to `0` after `5` settling ticks.
