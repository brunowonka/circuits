# Component Library Specification (`COMPONENTS.md`)

**Document Status**: Active Draft (Initial Primitives Defined)  
**Companion Specifications**:
- [REQUIREMENTS.md](file:///home/agy/projects/circuits/REQUIREMENTS.md) — Normative functional requirements (`REQ-*`)
- [ARCHITECTURE.md](file:///home/agy/projects/circuits/ARCHITECTURE.md) — System architecture & `SharedArrayBuffer` IPC (`ARCH-*`, `IPC-*`)

**Conventions**:
- Every supported built-in component has a permanent requirement ID (`COMP-NNN`) for implementation and test tracking, and a unique `snake_case` **Code Identifier (`typeId`)** shared across TypeScript schemas, serialized project JSON, and the Rust/Wasm netlist compiler.
- Pin positions and visual orientations are described at default rotation (`0°`), where inputs enter on the **West (left)** edge and outputs exit on the **East (right)** edge. All components support `0°`, `90°`, `180°`, and `270°` rotation (**REQ-EDIT-003**) and the common `label: string` property (**REQ-COMP-004**); only component-specific properties are listed under **Configurable Properties** below.
- All pins in v1 have `bitWidth = 1` (**REQ-NET-003**), carrying binary values `0` or `1` (**REQ-SIM-001**), with undriven inputs defaulting to `0` (**REQ-SIM-002**).

---

## Component Summary Index

| Req ID | Code Identifier (`typeId`) | Name | Category | Inputs | Outputs | Stateful? |
| :--- | :--- | :--- | :--- | :---: | :---: | :---: |
| **COMP-001** | `gate_not` | NOT Gate (Inverter) | Logic Gates | 1 (`in`) | 1 (`out`) | No |
| **COMP-002** | `gate_and` | AND Gate | Logic Gates | 2 (`a`, `b`) | 1 (`out`) | No |
| **COMP-003** | `gate_nand` | NAND Gate | Logic Gates | 2 (`a`, `b`) | 1 (`out`) | No |
| **COMP-004** | `gate_or` | OR Gate | Logic Gates | 2 (`a`, `b`) | 1 (`out`) | No |
| **COMP-005** | `gate_nor` | NOR Gate | Logic Gates | 2 (`a`, `b`) | 1 (`out`) | No |
| **COMP-006** | `gate_xor` | XOR Gate | Logic Gates | 2 (`a`, `b`) | 1 (`out`) | No |
| **COMP-007** | `io_button` | Momentary Push-Button | Inputs & Sources | 0 | 1 (`out`) | Interactive |
| **COMP-008** | `io_switch` | Toggle Switch | Inputs & Sources | 0 | 1 (`out`) | Interactive |
| **COMP-009** | `io_clock` | Clock Source | Inputs & Sources | 0 | 1 (`out`) | Engine-Timed |
| **COMP-010** | `io_led` | Single-Color LED | Indicators & Displays | 1 (`in`) | 0 | No |

---

## 1. Combinational Logic Gates

### COMP-001: NOT Gate (Inverter)
- **Code Identifier (`typeId`)**: `gate_not`
- **Visual Style**:
  - Standard IEEE/ANSI inverter symbol: an equilateral/isosceles triangle pointing East with a circular inversion bubble at its apex, drawn with crisp vector strokes over a dark/subtle component fill.
  - Grid footprint: `2 × 2` grid units; input pin stub centered on West edge, output pin stub extending from the East inversion bubble.
- **Inputs & Outputs**:
  - **Inputs**: `in` (index `0`, West, 1-bit)
  - **Outputs**: `out` (index `0`, East, 1-bit)
- **Internal Signal Behavior**:
  - Boolean equation: $\text{out} = \neg \text{in}$ (`0 → 1`, `1 → 0`).
  - Propagation delay: `1 simulation tick` (**REQ-SIM-004**). Initial netlist load schedules an evaluation on tick `0 → 1` so `out` settles to `1` when `in == 0`.
- **Configurable Properties**: None.

---

### COMP-002: AND Gate
- **Code Identifier (`typeId`)**: `gate_and`
- **Visual Style**:
  - Standard IEEE/ANSI D-shaped AND symbol: flat vertical West backplate transitioning into a semicircular East nose.
  - Grid footprint: `3 × 2` grid units; two symmetric input pin stubs on the West edge (top `a`, bottom `b`), single output stub centered on the East nose.
- **Inputs & Outputs**:
  - **Inputs**: `a` (index `0`, West-top, 1-bit), `b` (index `1`, West-bottom, 1-bit)
  - **Outputs**: `out` (index `0`, East, 1-bit)
- **Internal Signal Behavior**:
  - Boolean equation: $\text{out} = a \land b$.
  - Truth table: `out = 1` if and only if `a == 1` and `b == 1`; otherwise `0`.
  - Propagation delay: `1 simulation tick`. Power-on / Reset output: `0`.
- **Configurable Properties**: None.

---

### COMP-003: NAND Gate
- **Code Identifier (`typeId`)**: `gate_nand`
- **Visual Style**:
  - Standard IEEE/ANSI D-shaped AND body (**COMP-002**) with a circular inversion bubble on the East output apex.
  - Grid footprint: `3 × 2` grid units.
- **Inputs & Outputs**:
  - **Inputs**: `a` (index `0`, West-top, 1-bit), `b` (index `1`, West-bottom, 1-bit)
  - **Outputs**: `out` (index `0`, East, 1-bit)
- **Internal Signal Behavior**:
  - Boolean equation: $\text{out} = \neg(a \land b)$.
  - Truth table: `out = 0` if and only if `a == 1` and `b == 1`; otherwise `1`.
  - Propagation delay: `1 simulation tick` (supports cross-coupled SR latches naturally per **REQ-SIM-006**).
- **Configurable Properties**: None.

---

### COMP-004: OR Gate
- **Code Identifier (`typeId`)**: `gate_or`
- **Visual Style**:
  - Standard IEEE/ANSI curved shield OR symbol: concave curved West input arc meeting at a pointed East ogive apex.
  - Grid footprint: `3 × 2` grid units; two symmetric input pin stubs on West arc (`a`, `b`), single output stub at East apex.
- **Inputs & Outputs**:
  - **Inputs**: `a` (index `0`, West-top, 1-bit), `b` (index `1`, West-bottom, 1-bit)
  - **Outputs**: `out` (index `0`, East, 1-bit)
- **Internal Signal Behavior**:
  - Boolean equation: $\text{out} = a \lor b$.
  - Truth table: `out = 0` if and only if `a == 0` and `b == 0`; otherwise `1`.
  - Propagation delay: `1 simulation tick`. Power-on / Reset output: `0`.
- **Configurable Properties**: None.

---

### COMP-005: NOR Gate
- **Code Identifier (`typeId`)**: `gate_nor`
- **Visual Style**:
  - Standard IEEE/ANSI curved OR body (**COMP-004**) with a circular inversion bubble at the East output apex.
  - Grid footprint: `3 × 2` grid units.
- **Inputs & Outputs**:
  - **Inputs**: `a` (index `0`, West-top, 1-bit), `b` (index `1`, West-bottom, 1-bit)
  - **Outputs**: `out` (index `0`, East, 1-bit)
- **Internal Signal Behavior**:
  - Boolean equation: $\text{out} = \neg(a \lor b)$.
  - Truth table: `out = 1` if and only if `a == 0` and `b == 0`; otherwise `0`.
  - Propagation delay: `1 simulation tick` (supports cross-coupled NOR latches naturally per **REQ-SIM-006**).
- **Configurable Properties**: None.

---

### COMP-006: XOR Gate
- **Code Identifier (`typeId`)**: `gate_xor`
- **Visual Style**:
  - Standard IEEE/ANSI XOR symbol: curved OR body (**COMP-004**) preceded on the West side by a parallel secondary concave input arc separated by a narrow gap.
  - Grid footprint: `3 × 2` grid units; input pin stubs attach cleanly to the outer West arc.
- **Inputs & Outputs**:
  - **Inputs**: `a` (index `0`, West-top, 1-bit), `b` (index `1`, West-bottom, 1-bit)
  - **Outputs**: `out` (index `0`, East, 1-bit)
- **Internal Signal Behavior**:
  - Boolean equation: $\text{out} = a \oplus b$.
  - Truth table: `out = 1` when `a != b`; `out = 0` when `a == b`.
  - Propagation delay: `1 simulation tick`. Power-on / Reset output: `0`.
- **Configurable Properties**: None.

---

## 2. Interactive Inputs & Clock Sources

### COMP-007: Momentary Push-Button
- **Code Identifier (`typeId`)**: `io_button`
- **Visual Style**:
  - Square tactile PCB push-button housing (outer frame = selection/drag hit-zone per **REQ-EDIT-007**) containing a centered circular plunger cap (inner actuator = live press hit-zone).
  - Unpressed plunger renders raised with a subtle highlight ring; while pressed (`1`), the plunger visually depresses and illuminates with a high-state accent ring.
  - Grid footprint: `2 × 2` grid units; output pin stub centered on East edge.
- **Inputs & Outputs**:
  - **Inputs**: None
  - **Outputs**: `out` (index `0`, East, 1-bit)
- **Internal Signal Behavior**:
  - Default / unpressed output: `0`.
  - On `pointerdown` inside the inner plunger hit-zone: enqueues `state = 1` into the `SharedArrayBuffer` `Atomics` input ring buffer (**IPC-006** in [ARCHITECTURE.md](file:///home/agy/projects/circuits/ARCHITECTURE.md)), driving `out = 1` on the next processed tick.
  - On `pointerup`, `pointercancel`, or window blur: enqueues `state = 0`, returning `out = 0`.
  - On simulation **Reset**: resets `out = 0` (unless physically held down).
- **Configurable Properties**: None.

---

### COMP-008: Toggle Switch
- **Code Identifier (`typeId`)**: `io_switch`
- **Visual Style**:
  - Rectangular switch housing (outer frame = selection/drag hit-zone per **REQ-EDIT-007**) with an inner pill-shaped toggle rocker/lever (`0` / `1` badge) as the live actuator hit-zone.
  - In state `0`, lever sits in the Off/West position with dim indicator; in state `1`, lever snaps to the On/East position with bright high-state tint.
  - Grid footprint: `2 × 2` grid units; output pin stub centered on East edge.
- **Inputs & Outputs**:
  - **Inputs**: None
  - **Outputs**: `out` (index `0`, East, 1-bit)
- **Internal Signal Behavior**:
  - Clicking the inner actuator flips stored switch state (`0 → 1` or `1 → 0`) and pushes the new value into the `Atomics` input ring buffer (**IPC-006** in [ARCHITECTURE.md](file:///home/agy/projects/circuits/ARCHITECTURE.md)).
  - State persists across live schematic edits (**REQ-SIM-011**).
  - On simulation **Reset**: restores `out` to `defaultState` (default `0`).
- **Configurable Properties**:
  - `defaultState`: `0 | 1` (default `0`) — state assumed on initial load or simulation Reset.

---

### COMP-009: Clock Source
- **Code Identifier (`typeId`)**: `io_clock`
- **Visual Style**:
  - Square oscillator block framing a crisp square-wave glyph (`⎍`) that pulses/tints between low and high state colors in sync with its live output, plus a small subtitle badge showing its configured period/frequency.
  - Grid footprint: `2 × 2` grid units; output pin stub centered on East edge.
- **Inputs & Outputs**:
  - **Inputs**: None
  - **Outputs**: `out` (index `0`, East, 1-bit)
- **Internal Signal Behavior**:
  - Scheduled natively inside the Rust simulation engine (**REQ-SIM-007**).
  - Starts at `out = 0` on tick `0` (and after **Reset**).
  - Toggles `out` (`0 → 1`, `1 → 0`) every `halfPeriodTicks` simulation ticks (`period = 2 × halfPeriodTicks`, 50% duty cycle).
  - Supports **Step Next Clock Edge** (**REQ-SIM-010**) and $O(1)$ idle fast-forwarding (**REQ-SIM-008**).
  - Internal phase/next-edge counter is preserved across live schematic edits via `ComponentId` (**REQ-SIM-011**).
- **Configurable Properties**:
  - `halfPeriodTicks`: `integer >= 1` (default `10` ticks, i.e., full period = `20` gate-delay ticks). *(UI inspector **MAY** also display the effective Hz equivalent based on the active target tick rate, or allow entering target Hz which maps to `halfPeriodTicks`.)*

---

## 3. Visual Indicators & Outputs

### COMP-010: Single-Color LED
- **Code Identifier (`typeId`)**: `io_led`
- **Visual Style**:
  - Circular domed 5mm-style LED bezel on a compact mounting base.
  - Rendered using layered PixiJS sprites (**REQ-REND-001**, **REQ-REND-003**):
    1. Dark metallic/plastic bezel ring.
    2. Inner diffused lens sprite (dim dark-tinted color when `in == 0`; bright saturated color with white specular hot-spot when `in == 1`).
    3. Soft radial halo sprite rendered with `blendMode = 'add'` (`alpha = 0` when `in == 0`; glowing colored halo when `in == 1`).
  - Grid footprint: `2 × 2` grid units; single input pin stub centered on the West edge.
- **Inputs & Outputs**:
  - **Inputs**: `in` (index `0`, West, 1-bit)
  - **Outputs**: None
- **Internal Signal Behavior**:
  - Purely observational sink (does not schedule downstream gate events; renderer reads `node_states[inNodeId]` directly from `SharedArrayBuffer` each animation frame).
  - Unlit when `in == 0`; illuminated when `in == 1`.
- **Configurable Properties**:
  - `color`: `'red' | 'green' | 'yellow' | 'blue'` (default `'red'`), mapped to theme palette constants:
    - `'red'`: Lit `#FF2E4C`, Unlit `#3D1018`
    - `'green'`: Lit `#22FF66`, Unlit `#0E3B1D`
    - `'yellow'`: Lit `#FFD426`, Unlit `#3D330D`
    - `'blue'`: Lit `#2EA8FF`, Unlit `#0E2A40`
