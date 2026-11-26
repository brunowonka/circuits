# SAMPLE-01: 8-Bit Adder with Gates

- **Sample ID**: `SAMPLE-01`
- **Slug (`id`)**: `8-bit-adder-with-gates`
- **Title**: `8-Bit Adder with Gates`
- **Static Bundle Path**: `/samples/8-bit-adder-with-gates.json`
- **Normative Coverage**: **REQ-STOR-005**, **REQ-STOR-006**, **REQ-EDIT-009**, **COMP-002**, **COMP-004**, **COMP-006**, **COMP-010**, **COMP-017**, **COMP-018**, **COMP-021**
- **Decision Log Reference**: [decision-log/007-sample-project-picker.md §3.1](../../decision-log/007-sample-project-picker.md#31-sample-1-8-bit-adder-with-gates-ambiguity-10)

---

## 1. Description

**Manifest Description**: *"Wires two shared 8-bit inputs through a 37-gate ripple-carry adder and a parallel 8-bit adder IC, comparing sum scopes and overflow LEDs."*

This sample demonstrates how 8-bit unsigned binary addition is constructed from discrete combinational logic gates (**Half Adder** for bit 0 plus seven cascaded **Full Adders** for bits 1–7) and compares its output and multi-tick ripple propagation delay side-by-side against the built-in `8-Bit Adder` IC (**COMP-017** `arith_adder_8`). On load, default inputs `A = 150` and `B = 120` produce `150 + 120 = 270 = 14` with `Overflow = 1`, immediately demonstrating both 8-bit modular summation and carry overflow.

---

## 2. Circuit Architecture & Components

### 2.1 Component Inventory

| Role | `typeId` | Qty | Configuration / Properties | Notes |
| :--- | :--- | :---: | :--- | :--- |
| **Shared Operand A** | `io_input_8` (**COMP-018**) | 1 | `label: "A"`, `value: 150`, `radix: "dec"` | Outputs `out0..out7` feed both adders |
| **Shared Operand B** | `io_input_8` (**COMP-018**) | 1 | `label: "B"`, `value: 120`, `radix: "dec"` | Outputs `out0..out7` feed both adders |
| **Bit 0 Half Adder** | `gate_xor` + `gate_and` | 2 | `1 × gate_xor`, `1 × gate_and` | Computes `S0` and `C1` ($C_0 = 0$) |
| **Bits 1–7 Full Adders** | `gate_xor`, `gate_and`, `gate_or` | 35 | `7 × (2 × gate_xor + 2 × gate_and + 1 × gate_or)` | Computes `S1..S7` and `C2..C8` |
| **Gate Sum Scope** | `io_scope_8` (**COMP-021**) | 1 | `label: "Gate Sum"`, `radix: "dec"`, `signed: false` | Wired to `S0..S7` on `in0..in7` |
| **Gate Overflow LED** | `io_led` (**COMP-010**) | 1 | `label: "Overflow"`, `color: "red"` | Wired to `C8` |
| **Parallel Reference IC** | `arith_adder_8` (**COMP-017**) | 1 | `label: "8-Bit Adder IC"` | `a0..a7` from `A`, `b0..b7` from `B`, `cin` unwired (`0`) |
| **IC Sum Scope** | `io_scope_8` (**COMP-021**) | 1 | `label: "IC Sum"`, `radix: "dec"`, `signed: false` | Wired to `sum0..sum7` on `in0..in7` |
| **IC Carry LED** | `io_led` (**COMP-010**) | 1 | `label: "Carry Out"`, `color: "red"` | Wired to `cout` |

**Total Primitive Gate Count**: `37` gates (`15 × gate_xor`, `15 × gate_and`, `7 × gate_or`).

### 2.2 Signal Routing & Fanout

- Each output bit `A.out[i]` and `B.out[i]` (`i = 0..7`) forks cleanly via T-junctions (**REQ-EDIT-005**) to both the gate-level slice `i` (`Ai`, `Bi`) and `arith_adder_8` (`a[i]`, `b[i]`).
- `arith_adder_8.cin` is left unwired so it defaults deterministically to logic `0` (**REQ-SIM-002**).
- Gate sum outputs `S0..S7` drive `Gate Sum.in0..in7` LSB-first; final carry `C8` drives `Overflow.in`.

---

## 3. Functional Requirements & Signal Behavior

### 3.1 Normative Behavior

1. **Pure Combinational Topology**: The circuit **MUST** form an acyclic combinational DAG (`0` feedback loops) with zero `MULTI_DRIVER_CONTENTION` errors (**REQ-NET-002**).
2. **Bit 0 Half Adder Equations** (with implicit $C_0 = 0$):
   $$S_0 = A_0 \oplus B_0 \qquad C_1 = A_0 \land B_0$$
3. **Bits $1..7$ Full Adder Equations** (5 gates per bit slice $i \in \{1..7\}$):
   $$X_{1,i} = A_i \oplus B_i \qquad G_{1,i} = A_i \land B_i$$
   $$S_i = X_{1,i} \oplus C_i \qquad P_{1,i} = X_{1,i} \land C_i \qquad C_{i+1} = P_{1,i} \lor G_{1,i}$$
4. **Arithmetic Equivalence**: For every input pair $(A, B) \in \{0..255\}^2$, once settled:
   $$\text{total} = A + B \in 0..510$$
   $$\text{Gate Sum} = \text{IC Sum} = \text{total} \bmod 256 \qquad \text{Overflow} = \text{Carry Out} = \left\lfloor \frac{\text{total}}{256} \right\rfloor$$

### 3.2 Unit-Delay Tick Timing (`REQ-SIM-004`)

| Signal Path | Settling Delay (Ticks) | Notes |
| :--- | :---: | :--- |
| **`arith_adder_8` (`IC Sum`, `Carry Out`)** | `1` tick | Built-in single-tick combinational block (**COMP-017**) |
| **Bit 0 (`S0`, `C1`)** | `1` tick | 1 gate depth (`XOR`, `AND`) |
| **Slice $i$ Carry (`C_{i+1}`, $i \ge 1$)** | $1 + 2i$ ticks | Carry ripples through `AND` + `OR` at each slice |
| **Bit 7 Sum (`S7`)** | `14` ticks (worst case) | `X1_7` ready at tick `1`, `C7` arrives at tick `13`, `S7 = XOR(X1_7, C7)` at tick `14` |
| **Final Overflow (`C8`)** | **`15` ticks** (worst case) | $1 + 7 \times 2 = 15$ ticks (`C7` at `13` $\rightarrow$ `P1_7` at `14` $\rightarrow$ `C8` at `15`) |

- Because `arith_adder_8` settles in `1` tick while the ripple chain settles up to `15` ticks later, stepping tick-by-tick (`+1 Tick`) lets users observe the ripple delay difference before both scopes and overflow LEDs converge at `Tick(15)`.

---

## 4. Organizational Annotations & Layout

- **`anno_box` Regions** (**REQ-EDIT-009**):
  1. `Shared 8-Bit Inputs` — frames `A` and `B` (`io_input_8`).
  2. `Gate-Level 8-Bit Ripple-Carry Adder (37 Gates)` — frames the Bit 0 Half Adder, Bits 1–7 Full Adders, `Gate Sum`, and `Overflow` LED.
  3. `Built-In Reference IC (arith_adder_8)` — frames `arith_adder_8`, `IC Sum`, and `Carry Out` LED.
- **`anno_label` Callouts**:
  - `Bit 0 Half Adder`
  - `Bits 1..7 Full Adders`
  - `15-tick ripple vs 1-tick IC`
  - `150 + 120 = 270 -> Sum 14, Overflow 1`
- **Grid Compliance**: Stacked 2-input gates maintain `dy >= 3` grid units; no wire crosses an unconnected pin coordinate.

---

## 5. E2E Verification Criteria

An automated E2E test suite verifying `SAMPLE-01` under the real Rust/Wasm simulation engine (`SimEngine`) **MUST** assert all of the following:

1. **Bundle & Sample Picker Load**:
   - Loading `/samples/8-bit-adder-with-gates.json` passes `importProjectBundle()` and `compileSchematic()` with zero errors/contention, activates with `isDirty === false` and `lastSavedAt === null`, and performs zero writes to `IndexedDB`/`localStorage`.
2. **Default Power-On Case (`A = 150, B = 120`)**:
   - At `Tick(1)`: `IC Sum === 14` and `Carry Out === 1`.
   - After `>= 15` ticks (`Tick(15)`): `Gate Sum === 14`, `Overflow === 1`, matching `IC Sum === 14` and `Carry Out === 1`.
3. **Worst-Case Full Ripple Carry (`A = 255, B = 1`)**:
   - Inject `A = 255, B = 1` via `ByteSet`; confirm `IC Sum === 0, Carry Out === 1` after `1` tick, and confirm `Gate Sum === 0, Overflow === 1` once `15` ticks have elapsed (carry propagates across all 8 stages `C1..C8`).
4. **Boundary & Non-Overflow Vectors**:
   - `(0, 0)` $\rightarrow$ `Sum = 0, Overflow = 0` after `>= 15` ticks.
   - `(15, 25)` $\rightarrow$ `Sum = 40, Overflow = 0` after `>= 15` ticks.
   - `(85, 170)` $\rightarrow$ `Sum = 255, Overflow = 0` after `>= 15` ticks.
   - `(255, 255)` $\rightarrow$ `Sum = 254, Overflow = 1` after `>= 15` ticks.
5. **Reset Behavior**:
   - Invoking simulation **Reset** restores default `A = 150, B = 120` and after `>= 15` ticks yields `Gate Sum = IC Sum = 14`, `Overflow = Carry Out = 1`.
