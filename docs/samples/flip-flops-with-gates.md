# SAMPLE-03: Flip-Flops with Gates

- **Sample ID**: `SAMPLE-03`
- **Slug (`id`)**: `flip-flops-with-gates`
- **Title**: `Flip-Flops with Gates`
- **Static Bundle Path**: `/samples/flip-flops-with-gates.json`
- **Normative Coverage**: **REQ-STOR-005**, **REQ-STOR-006**, **REQ-EDIT-009**, **COMP-001**, **COMP-002**, **COMP-004**, **COMP-006**, **COMP-007**, **COMP-008**, **COMP-010**, **COMP-011**, **COMP-012**, **COMP-013**, **COMP-014**
- **Decision Log Reference**: [decision-log/007-sample-project-picker.md §3.3](../../decision-log/007-sample-project-picker.md#33-sample-3-flip-flops-with-gates-ambiguity-12)

---

## 1. Description

**Manifest Description**: *"Showcases RS, JK, D, and T edge-triggered flip-flops built solely from logic gates, sharing one clock button with individual input switches and Q/Q̄ LEDs."*

This sample implements all four canonical clocked flip-flop families—**RS**, **JK**, **D**, and **T**—entirely from basic logic gates inside four separate annotated regions. Every flip-flop is clocked by one shared `io_button` (`Clock`) via a shared `CLK_bar = NOT(CLK)` inverter, configured by individual `io_switch` inputs (`S`, `R`, `J`, `K`, `D`, `T`), and observed via complementary green (`Q`) and yellow (`Q_bar`) `io_led` indicators matching the exact truth tables of **COMP-011**–**COMP-014**.

---

## 2. Circuit Architecture & Components

### 2.1 Component Inventory

| Region | Inputs (`io_switch` / `io_button`) | Primitive Gates | Indicators (`io_led`) |
| :--- | :--- | :--- | :--- |
| **Shared Clock Input** | `1 × io_button` (`Clock`) | `1 × gate_not` (`CLK_bar = NOT(CLK)`) | — |
| **D Flip-Flop** | `1 × io_switch` (`D`, `defaultState: 0`) | `10`-gate Consensus-MUX Master-Slave DFF + `1 × gate_not` (`Q_bar`) = `11` gates | `Q` (`green`), `Q_bar` (`yellow`) |
| **T Flip-Flop** | `1 × io_switch` (`T`, `defaultState: 0`) | `1 × gate_xor` (`D_T`) + `10`-gate DFF + `1 × gate_not` (`Q_bar`) = `12` gates | `Q` (`green`), `Q_bar` (`yellow`) |
| **JK Flip-Flop** | `2 × io_switch` (`J`, `K`, `defaultState: 0`) | `1 × gate_not` (`K_bar`), `2 × gate_and`, `1 × gate_or` (`D_JK`) + `10`-gate DFF + `1 × gate_not` (`Q_bar`) = `15` gates | `Q` (`green`), `Q_bar` (`yellow`) |
| **RS Flip-Flop** | `2 × io_switch` (`S`, `R`, `defaultState: 0`) | `1 × gate_not` (`R_bar`), `2 × gate_and`, `2 × gate_or` (`D_SR`) + `10`-gate DFF + `1 × gate_not` (`Q_bar`) = `16` gates | `Q` (`green`), `Q_bar` (`yellow`) |

**Totals**: `1 × io_button`, `6 × io_switch`, `8 × io_led` (`4` green `Q`, `4` yellow `Q_bar`), `55` primitive gates (`1` shared + `11` + `12` + `15` + `16`).

### 2.2 Gate-Level Equations per Flip-Flop

Each region uses the **10-gate Consensus-MUX Master-Slave Positive-Edge DFF** (`Qm` captured when `CLK = 0`, transferred to `Q` on `CLK: 0 → 1`) plus `Q_bar = NOT(Q)`:

1. **D Flip-Flop (`11` gates)**:
   $$D_{\text{in}} = D \qquad Q_{\text{bar}} = \neg Q$$
2. **T Flip-Flop (`12` gates)**:
   $$D_T = Q \oplus T \qquad Q_{\text{bar}} = \neg Q$$
3. **JK Flip-Flop (`15` gates)**:
   $$K_{\text{bar}} = \neg K \qquad D_{JK} = (J \land Q_{\text{bar}}) \lor (K_{\text{bar}} \land Q) \qquad Q_{\text{bar}} = \neg Q$$
4. **RS Flip-Flop (`16` gates)** (strictly matching **COMP-012** `ff_sr` `11 -> Hold`):
   $$R_{\text{bar}} = \neg R \qquad S_{\text{only}} = S \land R_{\text{bar}} \qquad \text{Hold\_en} = S \lor R_{\text{bar}}$$
   $$\text{Keep\_Q} = \text{Hold\_en} \land Q \qquad D_{SR} = S_{\text{only}} \lor \text{Keep\_Q} \qquad Q_{\text{bar}} = \neg Q$$

---

## 3. Functional Requirements & Signal Behavior

### 3.1 Rising-Edge Truth Tables (`CLK: 0 → 1`)

| Flip-Flop | Inputs | Next State $Q^+$ | $\overline{Q}^+$ | Behavioral Parity |
| :--- | :--- | :---: | :---: | :--- |
| **D** | `D = 0` | `0` (Reset) | `1` | **COMP-011** (`ff_d`) |
| **D** | `D = 1` | `1` (Set) | `0` | **COMP-011** (`ff_d`) |
| **T** | `T = 0` | $Q$ (Hold) | $\neg Q$ | **COMP-014** (`ff_t`) |
| **T** | `T = 1` | $\neg Q$ (Toggle once per edge) | $Q$ | **COMP-014** (`ff_t`) |
| **JK** | `J = 0, K = 0` | $Q$ (Hold) | $\neg Q$ | **COMP-013** (`ff_jk`) |
| **JK** | `J = 1, K = 0` | `1` (Set) | `0` | **COMP-013** (`ff_jk`) |
| **JK** | `J = 0, K = 1` | `0` (Reset) | `1` | **COMP-013** (`ff_jk`) |
| **JK** | `J = 1, K = 1` | $\neg Q$ (Toggle once per edge) | $Q$ | **COMP-013** (`ff_jk`) |
| **RS** | `S = 0, R = 0` | $Q$ (Hold) | $\neg Q$ | **COMP-012** (`ff_sr`) |
| **RS** | `S = 1, R = 0` | `1` (Set) | `0` | **COMP-012** (`ff_sr`) |
| **RS** | `S = 0, R = 1` | `0` (Reset) | `1` | **COMP-012** (`ff_sr`) |
| **RS** | `S = 1, R = 1` | **$Q$ (Hold)** | $\neg Q$ | **COMP-012** (`ff_sr` `11 -> Hold`) |

### 3.2 Normative Invariants & Timing

1. **Complementary Outputs**: After settling, every flip-flop **MUST** maintain `Q_bar === !Q` across all input states (including `S = 1, R = 1`).
2. **Single-Toggle Hold Safety (`io_button = 1`)**: Because `CLK_bar = 0` locks every Master latch while `Clock` is pressed, holding `io_button = 1` for `5..N` ticks (or `4..N` ticks for `Q` alone) causes `T = 1` and `JK = 11` to toggle **at most once** per rising edge with zero race-around oscillation.
3. **Timing Contract**:
   - **`ColdReset` (`CLK = 0`, all switches `0`)**: `Q = 0` (`Tick(0)`), `Q_bar = 1` (`Tick(1)`), `Qm = 0` (`Tick(1)`) — settles cleanly within **`2` ticks**.
   - **Input switch change while `CLK = 0`**: Combinational next-state + Master `Qm` captures the new value within **`7` ticks** (RS chain `R → R_bar → Hold_en → Keep_Q → D_SR → A_m → T_m → Q_m` is `7` ticks).
   - **Rising clock edge (`io_button = 1` held `>= 5` ticks to verify both `Q` and `Q_bar`, or `>= 4` ticks for `Q`)**: `Q` settles in **`3` ticks (`0 → 1`) / `4` ticks (`1 → 0`)** and `Q_bar` settles in **`4` ticks (`1 → 0`) / `5` ticks (`0 → 1`)**.
   - **Falling clock edge (`io_button = 0`, released `>= 7` ticks before next edge)**: Master latch re-arms with current feedback within **`7` ticks** (`>= 7` ticks required for RS feedback chain).

---

## 4. Organizational Annotations & Layout

- **`anno_box` Regions** (**REQ-EDIT-009**):
  1. `Shared Clock Input` — frames the shared `io_button` and `CLK_bar` inverter.
  2. `RS Flip-Flop` — frames `S`, `R`, `16` gates, `Q`, and `Q_bar`.
  3. `JK Flip-Flop` — frames `J`, `K`, `15` gates, `Q`, and `Q_bar`.
  4. `D Flip-Flop` — frames `D`, `11` gates, `Q`, and `Q_bar`.
  5. `T Flip-Flop` — frames `T`, `12` gates, `Q`, and `Q_bar`.
- **`anno_label` Callouts**:
  - Pin and state labels (`S`, `R`, `J`, `K`, `D`, `T`, `Q`, `Q_bar`) and compact truth-table / rising-edge reminders (`RS 11 = Hold`, `JK 11 & T=1 toggle once per press`).
- **Grid Compliance**: Stacked 2-input gates maintain `dy >= 3` grid units; no wire crosses an unconnected pin coordinate.

---

## 5. E2E Verification Criteria

An automated E2E test suite verifying `SAMPLE-03` under the real Rust/Wasm simulation engine (`SimEngine`) **MUST** assert all of the following:

1. **Bundle & Sample Picker Load**:
   - Loading `/samples/flip-flops-with-gates.json` passes `importProjectBundle()` and `compileSchematic()` with zero errors/contention, activates with `isDirty === false` and `lastSavedAt === null`, and performs zero storage writes.
2. **`ColdReset` Settling (`2` ticks, `CLK = 0`, switches `= 0`)**:
   - All 4 `Q` LEDs `= 0`, all 4 `Q_bar` LEDs `= 1`, zero oscillation over idle ticks.
3. **D Flip-Flop Transitions** (each cycle across §§3–6: set switch + wait `>= 7` ticks, press `Clock` `>= 5` ticks when verifying both `Q` and `Q_bar` [or `>= 4` ticks for `Q`], release `>= 7` ticks):
   - `D = 1` $\rightarrow$ `Q = 1, Q_bar = 0` (`Q` updates at `3` ticks, `Q_bar` at `4` ticks).
   - `D = 0` $\rightarrow$ `Q = 0, Q_bar = 1` (`Q` updates at `4` ticks, `Q_bar` at `5` ticks).
4. **T Flip-Flop & Sustained Press Immunity**:
   - `T = 0` across a clock pulse holds `Q`.
   - `T = 1` with `Clock` held `1` for `20` consecutive ticks toggles `Q` **exactly once** (`0 → 1`), and a second pulse toggles `1 → 0`.
5. **JK Flip-Flop Full Truth Table**:
   - `J=1, K=0` $\rightarrow$ `1`; `J=0, K=0` $\rightarrow$ holds `1`; `J=0, K=1` $\rightarrow$ `0`; `J=0, K=0` $\rightarrow$ holds `0`; `J=1, K=1` with `20`-tick sustained press toggles `0 → 1` once, and next pulse toggles `1 → 0`.
6. **RS Flip-Flop Full Truth Table (`11 -> Hold`)**:
   - `S=1, R=0` $\rightarrow$ `1`; `S=0, R=0` $\rightarrow$ holds `1`; `S=1, R=1` $\rightarrow$ **holds `Q = 1, Q_bar = 0`**; `S=0, R=1` $\rightarrow$ `0`; `S=1, R=1` $\rightarrow$ **holds `Q = 0, Q_bar = 1`**.
7. **Reset Behavior**:
   - Invoking simulation **Reset** restores all switches to `0`, `Q = 0`, and `Q_bar = 1` within `2` ticks.
