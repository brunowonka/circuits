---
name: pm
description: >-
  Project management workflow for the circuits repository. Activate this skill when asked to
  check project status, choose or plan next steps, break down milestones, add or modify
  requirements/components, or update PLAN.md and STATUS.md before or after implementation work.
---

# Circuits Project Manager (`pm`)

This skill governs how agents read the specification suite, drive execution in `PLAN.md`, and maintain 1-to-1 requirement traceability in `STATUS.md`.

## 1. Document Suite Roles

Always respect the separation of concerns across the project root documents:

| File | Role | ID Prefixes |
| :--- | :--- | :--- |
| [PLAN.md](../../../PLAN.md) | Active phase, next actionable slices, execution strategy, and exit criteria. | — |
| [STATUS.md](../../../STATUS.md) | Canonical implementation checklist & test evidence for every requirement ID. | Tracks all below |
| [REQUIREMENTS.md](../../../REQUIREMENTS.md) | Product & functional requirements (simulation, editor, UI, storage). | `REQ-*` |
| [ARCHITECTURE.md](../../../ARCHITECTURE.md) | Stack, repository layout, threading, and `SharedArrayBuffer` IPC design. | `ARCH-*`, `IPC-*` |
| [COMPONENTS.md](../../../COMPONENTS.md) | Built-in component visual styles, `typeId`s, pinouts, behaviors, and properties. | `COMP-*` |
| [CODE_STYLE.md](../../../CODE_STYLE.md) | Rust & TypeScript coding conventions, semantic typing, lints, and testing gates. | `STYLE-*` |

## 2. Standard PM Workflow

### A. Starting a Session or Picking the Next Task
1. Read [PLAN.md](../../../PLAN.md) (`Current Focus` + active phase section) and the `Summary Rollup` in [STATUS.md](../../../STATUS.md).
2. Read only the relevant sections of `REQUIREMENTS.md`, `ARCHITECTURE.md`, `COMPONENTS.md`, and `CODE_STYLE.md` matching the targeted IDs for the current slice.
3. Before coding a non-trivial slice, ensure `PLAN.md` `Current Focus` names the exact slice being tackled and mark active items `[~]` in `STATUS.md` if pausing mid-phase.

### B. Completing Implementation Work
1. **Verify Quality Gates & Audit First**: Never mark an ID `[x]` in `STATUS.md` based solely on writing code. Run the applicable verification gates defined in `CODE_STYLE.md` (`./scripts/check.sh`) and apply the [`tech-lead`](../tech-lead/SKILL.md) audit checklist (`bash .agents/skills/tech-lead/scripts/audit-codebase.sh`) when completing a milestone or non-trivial slice.
2. **Record Concrete Evidence**: When transitioning an item in `STATUS.md` from `[ ]` or `[~]` to `[x]`, populate the **Evidence** column with concise module and test paths (e.g., `crates/sim-core/src/engine.rs; tests::clock_fast_forward`).
3. **Component Sub-Stages**: In Section 3 of `STATUS.md`, each `COMP-NNN` item tracks three sub-checkboxes (`Catalog (P2)`, `Render/UX (P3)`, `Sim Engine (P4)`). Only mark the top-level `COMP-NNN` status `[x]` once all three sub-stages are `[x]`; use `[~]` once at least one sub-stage is complete.
4. **Advance `PLAN.md`**: Update `Current Focus` and `Next Actionable Step` in `PLAN.md` so the next session knows immediately where to resume.

### C. Adding or Modifying Specifications
1. Place new items in the proper spec document (`REQ-*` in `REQUIREMENTS.md`, `ARCH-*`/`IPC-*` in `ARCHITECTURE.md`, `COMP-*` in `COMPONENTS.md`, `STYLE-*` in `CODE_STYLE.md`) with a unique sequential ID—never reuse retired IDs.
2. Add or update the matching row in `STATUS.md` in the same turn, and map it to a phase in `PLAN.md`.

## 3. Auditing Parity & Rollup Counts

Whenever `STATUS.md` or any spec file is edited, run the audit script to verify 100% ID parity (no missing or orphaned IDs) and inspect exact status counts:

```bash
bash .agents/skills/pm/scripts/audit-status.sh
```

Update the `Summary Rollup` table at the top of `STATUS.md` to match the counts reported by `audit-status.sh`.
