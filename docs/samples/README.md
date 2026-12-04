# Curated Sample Circuits Specification (`docs/samples/`)

**Document Status**: Active Specification (`SAMPLE-01`–`SAMPLE-08`)  
**Companion Specifications**:
- [REQUIREMENTS.md](../../REQUIREMENTS.md) — Normative functional requirements (**REQ-UI-005**, **REQ-STOR-005**, **REQ-STOR-006**, **REQ-STOR-008**, **REQ-STOR-009**, **REQ-STOR-010**, **REQ-REND-006**, **REQ-EDIT-009**)
- [COMPONENTS.md](../../COMPONENTS.md) — Built-in component `typeId`s, pinouts, timing, and properties (**COMP-001**–**COMP-047**)
- [decision-log/007-sample-project-picker.md](../../decision-log/007-sample-project-picker.md) — Locked Phase 7 architectural, UX, and digital-logic decisions
- [decision-log/008-component-library-expansion-and-samples.md](../../decision-log/008-component-library-expansion-and-samples.md) — Locked Phase 8–9 component expansion & sample decisions (**SAMPLE-05**, **SAMPLE-06**)
- [decision-log/009-storage-zoom-pinning-placement-and-alu-sample.md](../../decision-log/009-storage-zoom-pinning-placement-and-alu-sample.md) — Locked Phase 10 decisions (**SAMPLE-07** Simple 8-Bit ALU)
- [decision-log/010-pinned-hud-global-toggle-and-sample-layout.md](../../decision-log/010-pinned-hud-global-toggle-and-sample-layout.md) — Locked Phase 10 Follow-Up decisions (Corner Pinned HUD, **SAMPLE-06** display-only pinning, and **SAMPLE-07** `4u` ALU LED layout)
- [decision-log/013-cpu-sample-circuit.md](../../decision-log/013-cpu-sample-circuit.md) — Locked Post-Phase 12 CPU sample decisions (**SAMPLE-08** Simple 8-Bit CPU: ASCII Glyph Renderer)
- [PLAN.md](../../PLAN.md) & [STATUS.md](../../STATUS.md) — Execution roadmap and live sample verification status

---

## 1. Curated Sample Index

| Sample ID | Slug (`id`) | Title | Static Bundle Path | Key Components & Primitives | Specification |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **SAMPLE-01** | `8-bit-adder-with-gates` | 8-Bit Adder with Gates | `/samples/8-bit-adder-with-gates.json` | `io_input_8`, `gate_xor`, `gate_and`, `gate_or`, `arith_adder_8`, `io_scope_8`, `io_led` | [8-bit-adder-with-gates.md](./8-bit-adder-with-gates.md) |
| **SAMPLE-02** | `8-bit-counter-with-gates` | 8-Bit Counter with Gates | `/samples/8-bit-counter-with-gates.json` | `io_button`, `gate_not`, `gate_and`, `gate_or`, `gate_xor`, `seq_counter_8`, `io_scope_8` | [8-bit-counter-with-gates.md](./8-bit-counter-with-gates.md) |
| **SAMPLE-03** | `flip-flops-with-gates` | Flip-Flops with Gates | `/samples/flip-flops-with-gates.json` | `io_button`, `io_switch`, `gate_not`, `gate_and`, `gate_or`, `gate_xor`, `io_led` | [flip-flops-with-gates.md](./flip-flops-with-gates.md) |
| **SAMPLE-04** | `7-segment-encoder` | 7-Segment Encoder | `/samples/7-segment-encoder.json` | `io_input_8`, `gate_not`, `gate_and`, `gate_nand`, `gate_or`, `gate_xor`, `io_7seg`, `io_led` | [7-segment-encoder.md](./7-segment-encoder.md) |
| **SAMPLE-05** | `hello-world-memory-display` | Hello World ASCII Memory Loop | `/samples/hello-world-memory-display.json` | `io_clock`, `gate_not`, `seq_counter_8`, `mem_rw_64k`, `gate_and_8`, `io_ascii_display` | [hello-world-memory-display.md](./hello-world-memory-display.md) |
| **SAMPLE-06** | `dot-matrix-switch-scanner` | 256-Switch 16×16 Dot Matrix Scanner | `/samples/dot-matrix-switch-scanner.json` | `io_switch` (`×256`), `mux_4to1_1` (`×85`), `io_clock`, `gate_not`, `seq_counter_8`, `io_dot_matrix_16` (`pinned`) | [dot-matrix-switch-scanner.md](./dot-matrix-switch-scanner.md) |
| **SAMPLE-07** | `simple-8-bit-alu` | Simple 8-Bit ALU | `/samples/simple-8-bit-alu.json` | `io_input_8` (`×3`), `arith_alu_8`, `io_scope_8`, `io_led` (`×4`) | [simple-8-bit-alu.md](./simple-8-bit-alu.md) |
| **SAMPLE-08** | `simple-cpu-ascii-dot-matrix` | Simple 8-Bit CPU: ASCII Glyph Renderer | `/samples/simple-cpu-ascii-dot-matrix.json` | `io_clock`, `io_button`, `io_const_1`, `seq_ring_4`, `seq_pc_8`, `seq_reg_8`, `seq_reg_4`, `seq_regfile_4x8`, `mem_rw_64k` (`×2`), `arith_alu_8`, `dec_2to4`, `dec_3to8`, `mux_2to1_4`, `mux_2to1_8`, `mux_4to1_1`, `mux_4to1_8`, `mux_8to1_1`, `io_ascii_input` (`pinned`), `io_dot_matrix_16` (`pinned`), `anno_tunnel` | [simple-cpu-ascii-dot-matrix.md](./simple-cpu-ascii-dot-matrix.md) |

---

## 2. Static Manifest & Bundle Endpoint Contract (`REQ-STOR-005`)

- **Manifest File**: `web/public/samples/manifest.json` served at `/samples/manifest.json` (resolved relative to Vite `BASE_URL` in browser builds via `resolvePublicAssetUrl` and served with `application/json; charset=utf-8` + COOP/COEP headers by `scripts/serve-static.py`).
- **Manifest Schema (`SampleManifestV1`)**:
  ```json
  {
    "schemaVersion": 1,
    "samples": [
      {
        "id": "8-bit-adder-with-gates",
        "title": "8-Bit Adder with Gates",
        "description": "...",
        "path": "/samples/8-bit-adder-with-gates.json",
        "docPath": "docs/samples/8-bit-adder-with-gates.md"
      }
    ]
  }
  ```
  - `schemaVersion` **MUST** equal `1`.
  - Each `samples[]` entry **MUST** define a unique kebab-case `id` matching `/^[a-z0-9]+(?:-[a-z0-9]+)*$/`, non-empty trimmed `title` and `description`, a relative `path` matching `/^\/?samples\/[a-z0-9-]+\.json$/` (no `..`, no protocol scheme, no `//`, no query/hash), and an optional relative `docPath`.
- **Bundle Payload (`ProjectBundleV1`)**:
  - Every `web/public/samples/<slug>.json` **MUST** conform strictly to `ProjectBundleV1` (`format: 'circuits-project-bundle'`, `schemaVersion: 1`, `exportedAt`, `project`, `customIcs: []`) and pass `importProjectBundle()` and `codec.ts` invariants (**REQ-STOR-003**).
  - Loading a sample opens a clean in-memory working copy (`preserveId: false`, clean `title` without `(Imported)` suffix, `lastSavedAt = null`, `isDirty = false`) without writing to `IndexedDB` until the user explicitly saves (**REQ-STOR-005**).

---

## 3. Shared Gate, Pinout & Schematic Layout Rules

All eight curated sample circuits **MUST** conform to [COMPONENTS.md](../../COMPONENTS.md) and compiler invariants:

1. **Allowed Primitives**: Gate-level sample circuits (**SAMPLE-01**–**SAMPLE-04**) **MUST** build their showcased logic strictly from the basic 1-input/2-input primitives `gate_not` (**COMP-001**), `gate_and` (**COMP-002**), `gate_nand` (**COMP-003**), `gate_or` (**COMP-004**), `gate_nor` (**COMP-005**), and `gate_xor` (**COMP-006**), without using Phase 8 wide/XNOR gates. Expanded Phase 9 system samples (**SAMPLE-05**–**SAMPLE-06**) showcase the Phase 8 primitives (`mem_rw_64k`, `io_ascii_display`, `gate_and_8`, `mux_4to1_1`, `io_dot_matrix_16`) alongside `io_clock`, `seq_counter_8`, `gate_not`, and `io_switch` (with `SAMPLE-06` pinning only `io_dot_matrix_16` to the corner HUD by default per **REQ-REND-006**). **SAMPLE-07** (`simple-8-bit-alu`) showcases `arith_alu_8` (**COMP-033**) driven by three `io_input_8` inputs (`Operand A`, `Operand B`, 3-bit `Opcode [2:0]`) and monitored by `io_scope_8` (`Result`) and four color-coded `io_led` status flags. **SAMPLE-08** (`simple-cpu-ascii-dot-matrix`, generated deterministically via `scripts/generate-cpu-sample.mjs`) showcases the complete Phase 12 CPU primitive suite (**COMP-037**–**COMP-047**) plus `mem_rw_64k`, `arith_alu_8`, `io_dot_matrix_16` (`pinned`), `io_button`, `io_clock`, and `anno_tunnel` (**REQ-NET-008**).
2. **Stacked 2-Input Gate Spacing (`dy >= 3`)**: All 2-input gates expose `a @(0, 0)` and `b @(0, 2)` at `0°` rotation. Vertically stacked 2-input gates **MUST** be separated by at least `3` grid units (`dy >= 3`) so adjacent input pins never short together.
3. **Zero Unintended Pin Crossings**: Orthogonal wire segments (`REQ-EDIT-004`) **MUST NOT** pass across unconnected component pin coordinates, and every compiled netlist **MUST** produce zero `MULTI_DRIVER_CONTENTION` errors (**REQ-NET-002**).
4. **LSB-First Multi-Bit Pin Indexing**: Multi-bit primitives (`io_input_8`, `io_scope_8`, `arith_adder_8`, `seq_counter_8`) expose pins LSB-first (`bit 0` at `localY = 1` through `bit 7` at `localY = 8` at `0°`). `io_7seg` exposes active-high direct segment pins `a, b, c, d, e, f, g, dp` at `(0, 1..8)`.
5. **Button Hold Safety (`io_button`)**: Because `io_button` (**COMP-007**) holds logic `1` across multiple simulation ticks while pressed (`pointerdown` → `pointerup`), sequential gate-level circuits (**SAMPLE-02**, **SAMPLE-03**) **MUST** use hazard-free positive-edge-triggered Master-Slave topologies rather than level-sensitive latches or uncompensated `NOT(clk)` skew paths.

---

## 4. Organizational Annotations (`REQ-EDIT-009`, `REQ-STOR-006`, `REQ-STOR-008`)

Every curated sample circuit **MUST** organize and explain its functional regions using visual organizational annotations (**REQ-EDIT-009**):
- **`anno_box`**: Frames major functional blocks (e.g., inputs, gate-level stage, reference IC, output indicators) with `width` / `height` in `2..=100`, `rotation: 0`, descriptive inside header `label`, and `'dashed'` or `'solid'` `lineStyle`.
- **`anno_label`**: Provides upright (`rotation: 0`, `fontSize: 'sm' | 'md' | 'lg'`) section callouts, truth-table/equation summaries, and timing comparison notes (e.g., gate-ripple vs. built-in IC delay).
- Both `anno_box` and `anno_label` are stripped prior to `FlattenedNetlist` upload (**ARCH-003**) and exert zero simulation effect.

---

## 5. E2E Verification Policy (`REQ-STOR-006`, `REQ-STOR-008`)

Before any curated sample is marked `[x]` in [STATUS.md](../../STATUS.md):
1. Its `web/public/samples/<slug>.json` bundle **MUST** parse cleanly via `importProjectBundle()` and compile via `compileSchematic()` with zero diagnostics/contention.
2. Loading it through `WorkspaceLogic` via the **Sample Projects** flow **MUST** preserve `isDirty === false`, avoid storage writes, pause any active run, and invoke `fitToView()`.
3. Automated E2E tests running against the real compiled Rust/Wasm simulation engine (`SimEngine`) **MUST** verify every functional vector, timing budget, edge/hold safety rule, and boundary condition defined in Section 5 of that sample's specification document.
