---
name: tech-lead
description: >-
  Performs rigorous code audits, architectural boundary checks, correctness reviews, and style
  verification for the circuits repository. Activate this skill when asked to review or audit code,
  verify adherence to ARCHITECTURE.md and CODE_STYLE.md, validate milestone completion before
  marking requirements done, or hunt for subtle concurrency, simulation, or rendering bugs.
---

# Circuits Tech Lead (`tech-lead`)

This skill governs technical reviews and codebase audits across Rust (`crates/`), WebAssembly IPC (`web/src/worker/`), headless TypeScript (`web/src/core/`), PixiJS rendering (`web/src/renderer/`), and Svelte UI (`web/src/ui/`).

## 1. Normative Reference Baseline

Every audit judges code strictly against the project's four normative specifications:
- [ARCHITECTURE.md](../../../ARCHITECTURE.md) (`ARCH-*`, `IPC-*`)
- [CODE_STYLE.md](../../../CODE_STYLE.md) (`STYLE-RS-*`, `STYLE-TS-*`, `STYLE-TEST-*`)
- [REQUIREMENTS.md](../../../REQUIREMENTS.md) (`REQ-*`)
- [COMPONENTS.md](../../../COMPONENTS.md) (`COMP-*`)

---

## 2. Audit Procedure

### Step 1: Run the Automated Guardrail Audit
Always start by running the automated boundary, dependency, lint, and test audit script:

```bash
bash .agents/skills/tech-lead/scripts/audit-codebase.sh
```

Treat any non-zero exit or reported violation from `audit-codebase.sh` as an immediate **BLOCKER**.

### Step 2: Deep Semantic & Correctness Inspection
Automated linters cannot catch leaky domain modeling, subtle race conditions, or GPU anti-patterns. Manually inspect modified/targeted modules against each checklist below:

#### A. Rust Semantic Typing & Invariant Proof (`crates/sim-core`, `crates/sim-wasm`)
1. **No Bare Primitives Across Boundaries (`STYLE-RS-003`)**: Flag any struct field or function signature using raw `u32`, `u64`, `usize`, `u8`, or `bool` to represent `NodeId`, `ComponentId`, `PinIndex`, `Tick`, `HalfPeriodTicks`, or `LogicLevel`.
2. **Parse, Don't Validate (`STYLE-RS-004`)**: Verify `ValidatedNetlist` proves every `ComponentId` is in `1 ..= (1 << 53) - 1`, `NodeId < node_count`, pin arity per `ComponentKind`, and `NonZeroU64` clock period at construction time. Flag runtime simulation loops that silently clamp, skip, or ignore invalid indices.
3. **Exhaustive Matching (`STYLE-RS-005`)**: Flag wildcard `_ =>` match arms on `ComponentKind` or `LogicLevel` that could silently swallow newly added variants.
4. **Lint Bypass Audit (`STYLE-RS-006`, `STYLE-RS-007`)**: Flag any `#[allow(clippy::unwrap_used)]`, `#[allow(clippy::expect_used)]`, or `unreachable!()` / `panic!()` in non-test library code.
5. **Visual Leakage (`ARCH-003`)**: Confirm Rust types contain zero UI/layout data (coordinates, rotations, colors, labels, wire bends, or subcircuit hierarchy).

#### B. Worker Concurrency & `SharedArrayBuffer` IPC (`web/src/worker/`)
1. **Ring Buffer Memory Ordering (`IPC-006`)**: Verify the SPSC input ring buffer writes payload slots *before* publishing the updated write index via `Atomics.store`, and reads the write index via `Atomics.load` *before* reading payload slots. Check wrap-around modulo arithmetic and full-buffer backpressure handling.
2. **Wasm Memory Growth Safety (`IPC-005`)**: Ensure `wasm.memory.buffer` views are re-created after any potential Wasm allocation inside the Worker, and are **never** exposed directly outside the Worker.
3. **Zero Per-Frame `postMessage` (`IPC-002`, `IPC-007`)**: Confirm continuous simulation ticks and 60Hz render reads operate exclusively over the `SharedArrayBuffer` arena, reserving `postMessage` strictly for low-frequency lifecycle/netlist commands.

#### C. Simulation & Netlist Semantics (`crates/sim-core`, `web/src/core/`)
1. **Power-On Inverting Gates (`COMP-001`, `COMP-003`, `COMP-005`)**: Verify `NOT`, `NAND`, and `NOR` gates with initial `0` inputs schedule output transitions properly on netlist load/reset instead of remaining stuck at `0`.
2. **Event Deduplication (`REQ-SIM-005`)**: Confirm a component whose multiple inputs flip on the same tick `T` is evaluated cleanly once for tick `T + 1` without duplicate output glitches.
3. **Idle Clock Jump Accuracy (`REQ-SIM-008`)**: Verify fast-forwarding when the gate queue is empty never overshoots the earliest scheduled clock edge or requested `advance_ticks(N)` budget.
4. **Hot-Reload State Migration (`REQ-SIM-011`, `REQ-NET-005`)**: Verify state is migrated strictly by `(ComponentId, ComponentKind)` (so replacing a switch or clock with a different `typeId` at the same ID resets cleanly, while untouched nested subcircuit instances keep their path-interned monotonic `ComponentId`s and state across edits and Undo/Redo).
5. **Editor Graph Integrity (`REQ-NET-002`, `REQ-NET-006`, `REQ-EDIT-008`)**: Check multi-driver net rejection, transitive subcircuit cycle detection, and exact Undo/Redo state restoration (no orphaned wire junctions or stale IDs after undo).

#### D. PixiJS v8 Rendering & Headless Isolation (`web/src/renderer/`, `web/src/core/`)
1. **Zero Per-Frame Geometry Rebuilds (`ARCH-005`, `REQ-REND-001`)**: Flag any `Graphics.clear()`, `moveTo`/`lineTo`, or display-object allocation inside the 60fps animation tick loop. Per-frame updates must only mutate `.tint`, `.alpha`, `.visible`, or upload dirty VRAM slices via `texSubImage2D`.
2. **GPU Resource Disposal**: Verify removed components/wires call `.destroy()` on detached PixiJS `Container`/`Graphics`/`Texture` instances so live editing never leaks WebGL memory.
3. **Hybrid Hit-Testing (`REQ-EDIT-007`)**: Confirm `io_button` and `io_switch` inner actuators stop propagation of drag/selection gestures and handle `pointerupoutside` / `pointercancel` / window `blur` so momentary buttons cannot get stuck High (`1`).

#### E. Test Sufficiency (`STYLE-TEST-001` – `003`)
- Verify tests assert **behavioral edge cases and failure modes** (oscillating loops, contention errors, cyclic subcircuits, `proptest` batch-splitting equivalence), not merely happy-path smoke checks.

---

## 3. Audit Output Format

Present every audit using this structured report:

1. **Verdict**: `PASS` | `PASS WITH MINORS` | `CHANGES REQUIRED`
2. **Automated Gate Summary**: Result of `audit-codebase.sh` (dependencies, boundaries, lints, typechecks, test suites).
3. **Findings** (ordered by severity; omit empty tiers):
   - **`[BLOCKER]`** — Violates a `MUST` requirement, breaks `ARCH-*`/`IPC-*`/`STYLE-*` rules, panics/leaks, or has a correctness/concurrency bug. Must be fixed before merging or marking `[x]` in `STATUS.md`.
   - **`[MAJOR]`** — Significant test gap, `SHOULD` violation, performance regression risk, or weak semantic typing.
   - **`[MINOR]`** — Edge-case ergonomics, clarity, or non-critical cleanup.
   - *Format each finding as*: `- **[SEVERITY] [SPEC-ID]** \`path/to/file:line\` — Problem description and concrete fix.`
4. **Sign-Off for `STATUS.md`**: Explicitly list which requirement IDs are verified ready to be marked `[x]` and which remain blocked.
