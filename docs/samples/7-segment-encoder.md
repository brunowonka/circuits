# SAMPLE-04: 7-Segment Encoder

- **Sample ID**: `SAMPLE-04`
- **Slug (`id`)**: `7-segment-encoder`
- **Title**: `7-Segment Encoder`
- **Static Bundle Path**: `/samples/7-segment-encoder.json`
- **Normative Coverage**: **REQ-STOR-005**, **REQ-STOR-006**, **REQ-EDIT-009**, **COMP-001**, **COMP-002**, **COMP-003**, **COMP-004**, **COMP-006**, **COMP-010**, **COMP-018**, **COMP-019**
- **Decision Log Reference**: [decision-log/007-sample-project-picker.md §3.4](../../decision-log/007-sample-project-picker.md#34-sample-4-7-segment-encoder-ambiguity-13)

---

## 1. Description

**Manifest Description**: *"Decodes an 8-bit input (values 0–9) onto a 7-segment display using 42 logic gates, blanking the display and lighting a red LED whenever input exceeds 9."*

This sample builds a combinational BCD-to-7-segment decoder and full 8-bit range detector out of `42` basic logic gates (`gate_not`, `gate_and`, `gate_or`, `gate_xor`, `gate_nand`). An `8-Bit Input Config` (**COMP-018** `io_input_8`, default `value: 0, radix: 'dec'`) feeds its low four bits (`b0..b3`) to the digit decoder and all eight bits (`b0..b7`) to the `> 9` detector. For inputs `0..9`, the red `7-Segment Display` (**COMP-019** `io_7seg`) renders the selected decimal digit and the `> 9` red `io_led` stays off; for any input `10..255`, the `> 9` LED lights up and all seven segments (`a..g`) blank cleanly to `0`.

---

## 2. Circuit Architecture & Components

### 2.1 Component Inventory

| Role | `typeId` | Qty | Configuration / Properties | Notes |
| :--- | :--- | :---: | :--- | :--- |
| **8-Bit Numeric Input** | `io_input_8` (**COMP-018**) | 1 | `label: "Input"`, `value: 0`, `radix: "dec"` | Outputs `out0..out7` (`b0..b7`) |
| **Shared Inverters & Subterms** | `gate_not`, `gate_xor`, `gate_nand` | 9 | `5 × gate_not`, `3 × gate_xor`, `1 × gate_nand` | `nb0..nb2`, `xor20/10/21`, `eq20/10`, `nand10` |
| **8-Bit `> 9` Detector & Enable** | `gate_or`, `gate_and`, `gate_not` | 7 | `5 × gate_or`, `1 × gate_and`, `1 × gate_not` | Computes `gt9` (`10..255`) and `valid = NOT(gt9)` |
| **BCD Segment Logic (`a_bcd..g_bcd`)** | `gate_or`, `gate_and` | 19 | `13 × gate_or`, `6 × gate_and` | Decodes `b0..b3` for `0..9` |
| **Segment Blanking (`a..g`)** | `gate_and` | 7 | `7 × gate_and` | `seg = AND(seg_bcd, valid)` |
| **7-Segment Display** | `io_7seg` (**COMP-019**) | 1 | `label: "Digit"`, `color: "red"`, `activeLow: false` | `a..g` driven; `dp` unwired (`0`) |
| **Out-of-Range Indicator** | `io_led` (**COMP-010**) | 1 | `label: "> 9"`, `color: "red"` | Wired to `gt9` |

**Total Primitive Gate Count**: `42` gates (`6 × gate_not`, `14 × gate_and`, `18 × gate_or`, `3 × gate_xor`, `1 × gate_nand`).

---

## 3. Functional Requirements & Signal Behavior

### 3.1 Normative Boolean Equations

Let $b_0..b_7$ correspond to `io_input_8` outputs `out0..out7` (LSB-first):

1. **Shared Inverters & Subterms (`9` gates)**:
   $$\text{nb}_0 = \neg b_0 \qquad \text{nb}_1 = \neg b_1 \qquad \text{nb}_2 = \neg b_2$$
   $$\text{xor}_{20} = b_2 \oplus b_0 \qquad \text{eq}_{20} = \neg \text{xor}_{20}$$
   $$\text{xor}_{10} = b_1 \oplus b_0 \qquad \text{eq}_{10} = \neg \text{xor}_{10}$$
   $$\text{xor}_{21} = b_2 \oplus b_1 \qquad \text{nand}_{10} = \neg(b_1 \land b_0)$$
2. **Full 8-Bit Out-of-Range Detector (`7` gates)**:
   $$\text{hi}_{76} = b_7 \lor b_6 \qquad \text{hi}_{54} = b_5 \lor b_4 \qquad \text{hi}_{4..7} = \text{hi}_{76} \lor \text{hi}_{54}$$
   $$\text{or}_{21} = b_2 \lor b_1 \qquad \text{bcd\_gt9} = b_3 \land \text{or}_{21}$$
   $$\text{gt9} = \text{hi}_{4..7} \lor \text{bcd\_gt9} \qquad \text{valid} = \neg \text{gt9}$$
   - `gt9 === 1` **if and only if** input $\in \{10..255\}$; `valid === 1` **if and only if** input $\in \{0..9\}$.
3. **BCD Segment Equations for `0..9` (`19` gates)**:
   - $a_{\text{bcd}} = (b_3 \lor b_1) \lor \text{eq}_{20}$
   - $b_{\text{bcd}} = \text{nb}_2 \lor \text{eq}_{10}$
   - $c_{\text{bcd}} = (b_2 \lor \text{nb}_1) \lor b_0$
   - $d_{\text{bcd}} = (b_3 \lor (\text{nb}_2 \land (b_1 \lor \text{nb}_0))) \lor (b_2 \land \text{xor}_{10})$
   - $e_{\text{bcd}} = \text{nb}_0 \land (\text{nb}_2 \lor b_1)$
   - $f_{\text{bcd}} = b_3 \lor ((\text{nb}_1 \land \text{nb}_0) \lor (b_2 \land \text{nand}_{10}))$
   - $g_{\text{bcd}} = b_3 \lor ((b_1 \land \text{nb}_0) \lor \text{xor}_{21})$
4. **Output Blanking (`7` gates)**:
   - For each segment $s \in \{a, b, c, d, e, f, g\}$: $s = s_{\text{bcd}} \land \text{valid}$.
   - `io_7seg.dp` is unwired (`0` per **REQ-SIM-002**).

### 3.2 Complete Output Truth Table (`0..255`)

| Input Value | `b3 b2 b1 b0` | `a` | `b` | `c` | `d` | `e` | `f` | `g` | `dp` | `> 9` LED (`gt9`) | Rendered Output |
| :---: | :---: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :---: | :--- |
| `0` | `0000` | `1` | `1` | `1` | `1` | `1` | `1` | `0` | `0` | `0` | Digit `0` |
| `1` | `0001` | `0` | `1` | `1` | `0` | `0` | `0` | `0` | `0` | `0` | Digit `1` |
| `2` | `0010` | `1` | `1` | `0` | `1` | `1` | `0` | `1` | `0` | `0` | Digit `2` |
| `3` | `0011` | `1` | `1` | `1` | `1` | `0` | `0` | `1` | `0` | `0` | Digit `3` |
| `4` | `0100` | `0` | `1` | `1` | `0` | `0` | `1` | `1` | `0` | `0` | Digit `4` |
| `5` | `0101` | `1` | `0` | `1` | `1` | `0` | `1` | `1` | `0` | `0` | Digit `5` |
| `6` | `0110` | `1` | `0` | `1` | `1` | `1` | `1` | `1` | `0` | `0` | Digit `6` |
| `7` | `0111` | `1` | `1` | `1` | `0` | `0` | `0` | `0` | `0` | `0` | Digit `7` |
| `8` | `1000` | `1` | `1` | `1` | `1` | `1` | `1` | `1` | `0` | `0` | Digit `8` |
| `9` | `1001` | `1` | `1` | `1` | `1` | `0` | `1` | `1` | `0` | `0` | Digit `9` |
| `10..15` | `1010..1111` | `0` | `0` | `0` | `0` | `0` | `0` | `0` | `0` | **`1`** | Blank + `> 9` Lit |
| `16..255` | `0000..1111` (`b4..b7 != 0`) | `0` | `0` | `0` | `0` | `0` | `0` | `0` | `0` | **`1`** | Blank + `> 9` Lit |

### 3.3 Unit-Delay Tick Timing (`REQ-SIM-004`)

- **Pure Combinational DAG**: Zero feedback loops, zero oscillation.
- **`> 9` Red LED (`gt9`)**: Settles within **`3` ticks** (`hi76`/`hi54`/`or21` $\rightarrow$ `hi4_7`/`bcd_gt9` $\rightarrow$ `gt9`).
- **7-Segment Pins (`a..g`)**: Settle within **`6` ticks** (`valid` settles at tick `4`, while deepest segment `d_bcd` has `5` gate levels [`b0 → nb0 → (b1 | nb0) → (nb2 & (b1 | nb0)) → (b3 | ...) → d_bcd`] $\rightarrow$ output blanking `AND` at tick `6`).

---

## 4. Organizational Annotations & Layout

- **`anno_box` Regions** (**REQ-EDIT-009**):
  1. `8-Bit Input (0-9 Displayed on 7-Seg)` — frames `io_input_8`.
  2. `BCD-to-7-Segment Gate Decoder` — frames the shared subterms, BCD equations, and blanking gates.
  3. `Out-of-Range (> 9) Detector` — frames the 8-bit `gt9` / `valid` logic.
  4. `7-Segment Display & > 9 Indicator` — frames `io_7seg` and the red `> 9` `io_led`.
- **`anno_label` Callouts**:
  - `Low 4 bits (b0..b3) decode 0-9`
  - `Values 10..255 blank display & light > 9 LED`
  - `6-tick combinational delay`
- **Grid Compliance**: Stacked 2-input gates maintain `dy >= 3` grid units; no wire crosses an unconnected pin coordinate.

---

## 5. E2E Verification Criteria

An automated E2E test suite verifying `SAMPLE-04` under the real Rust/Wasm simulation engine (`SimEngine`) **MUST** assert all of the following:

1. **Bundle & Sample Picker Load**:
   - Loading `/samples/7-segment-encoder.json` passes `importProjectBundle()` and `compileSchematic()` with zero errors/contention, activates with `isDirty === false` and `lastSavedAt === null`, and performs zero storage writes.
2. **Default Power-On State (`value = 0`)**:
   - Within `6` ticks, `io_7seg` segments `a..f = 1`, `g = 0`, `dp = 0` (digit `0`), and `> 9` LED `= 0` (settling within `3` ticks).
3. **Exhaustive 256-Value Sweep (`0..255`)**:
   - Stepping through **every byte value `0..255`** via `ByteSet` and advancing `>= 6` ticks per value:
     - For `0..9`: `io_7seg` (`a..g`) matches the exact digit truth table in §3.2, `dp === 0`, and `> 9` LED `=== 0`.
     - For `10..15`: `io_7seg` (`a..g, dp`) are all `0` (blanked), and `> 9` LED `=== 1`.
     - For `16..255`: `io_7seg` (`a..g, dp`) are all `0` (blanked), and `> 9` LED `=== 1`.
4. **Interactive Boundary Transitions**:
   - Stepping `9 → 10` extinguishes all 7 segments within `6` ticks and illuminates `> 9` within `3` ticks; stepping `10 → 9` extinguishes `> 9` within `3` ticks and restores digit `9` within `6` ticks; wrapping `0 → 255` blanks the display within `6` ticks and lights `> 9` within `3` ticks.
5. **Reset Behavior**:
   - Invoking simulation **Reset** restores `Input = 0`, digit `0` on `io_7seg` within `6` ticks, and `> 9` LED `= 0` within `3` ticks.
