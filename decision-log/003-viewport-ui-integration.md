# 003: Viewport `<PixiCanvas>` Swap, UI Integration & Verification Tooling

This decision log records the architectural, tooling, and E2E-compatibility decisions made during Milestone M3 (`m3_viewport_ui`) while swapping `<CanvasPlaceholderList>` for `<PixiCanvas>` inside `SchematicViewport.svelte`, integrating `WorkspaceLogic` / `WorkspaceStore` with `web/src/core/` (M1) and `web/src/renderer/` (M2), and completing Phase 3 Inspector Mode A2/A3 updates.

- **Date**: `2026-11-23`
- **Milestone**: `M3 (m3_viewport_ui)` → Phase 3 (`3C`)
- **Phases Covered**: Phase 3 (`web/src/ui/`, `web/src/renderer/`, `scripts/check.sh`) + M4 E2E handoff note
- **Supersedes (partial)**: [002 §4](./002-rendering-engine.md#4-verification-scope--residual-caveats) (`256 MB` `NODE_OPTIONS` cap for `./scripts/check.sh`)

---

## 1. Verification Heap Default (`256 MB` → `512 MB`)

- **Context**: Introducing `pixi.js@^8.6.0` (`764` `.d.ts` files / `~29 MB` of type declarations) expanded the TypeScript program memory footprint to `~234 MB` under `tsc --noEmit` and caused `svelte-check` to hit V8's `256 MB` heap ceiling (`exit 134`) during `./scripts/check.sh` without manual environment overrides (`002 §4`).
- **Decision**: Bump the default `NODE_OPTIONS` heap cap in `scripts/check.sh:9` and `DEVELOPMENT.md:15` from `--max-old-space-size=256` to `--max-old-space-size=512`.
- **Rationale & Scope**:
  - `svelte-check` and `tsc --noEmit` run cleanly out of the box with zero caller overrides while Vitest and `vite build` runtime footprints remain compact.
  - Historical log [002 §4](./002-rendering-engine.md#4-verification-scope--residual-caveats) is left unaltered per [decision-log/README.md §3](./README.md#3-how-to-maintain-this-decision-log) and explicitly superseded here.

---

## 2. `<PixiCanvas>` Swap & Temporary Retention of `CanvasPlaceholderList.svelte`

- **Context**: `web/src/ui/components/SchematicViewport.svelte` previously mounted `<CanvasPlaceholderList>` at the Phase 3 swap boundary (`001 §2`). Meanwhile, the existing Phase 2 E2E suites `web/src/e2e/tier1_features.test.ts:83` and `web/src/e2e/tier3_pairwise.test.ts:31` statically import `../ui/components/CanvasPlaceholderList.svelte?raw` and assert its `onpointerdown=`, `onpointerup=`, and `onpointercancel=` attributes.
- **Decision**:
  - Unmount `<CanvasPlaceholderList>` from `SchematicViewport.svelte` and replace it with `<PixiCanvas {workspace} />` (`web/src/ui/components/PixiCanvas.svelte`), removing the temporary CSS dot-grid, scroll padding, and `<main>` pointer/click handlers so `PixiSchematicRenderer` owns canvas events and Vite production builds tree-shake `CanvasPlaceholderList.svelte` out of `web/dist/`.
  - **Retain `web/src/ui/components/CanvasPlaceholderList.svelte` untouched on disk during M3** because `web/src/e2e/` is locked out-of-scope until Milestone M4 (`m4_final_e2e`).
- **M4 Follow-Up**: In M4, migrate those two static `?raw` checks in `web/src/e2e/tier1_features.test.ts` and `web/src/e2e/tier3_pairwise.test.ts` onto `PixiCanvas.svelte` / `PixiSchematicRenderer.ts`, and delete `CanvasPlaceholderList.svelte` from disk once no E2E test imports it.

---

## 3. Single-`rAF` Scene Sync Gating & Mode A2 Read-Only Peek Wiring

- **Decision**:
  - `PixiCanvas.svelte` separates structural `renderer.syncState(...)` calls (triggered inside `workspace.logic.subscribe` only when schematic, selection, diagnostics, compiled node/wire/junction maps, tool mode, armed type, ghost rotation, preferences, or `peekIcStack` change) from `workspace.registerFrameHook(...)` -> `renderer.updateLiveSignals(...)` at the end of `pollTelemetryNow()` (`002 §1.9`). Pure telemetry ticks skip `syncState(...)`.
  - When `workspace.activePeekIc !== null` (`Mode A2`, `002 §2.1`), `PixiCanvas.svelte` feeds `peek.schematic` and `workspace.activePeekJunctionPoints` with `readOnly: true` and zeroed live signals, skips `updateLiveSignals` telemetry hooks, and calls `renderer.fitToView()` on stack transitions.
  - `WorkspaceLogic` blocks all schematic-mutating commands, `undo`/`redo`, `pressButton`/`toggleSwitch`, and editing shortcuts (`w`, `r`, `Delete`/`Backspace`, `Ctrl/Cmd+Z/Y/D`) while `peekIcStack.length > 0`, maps `Escape` to `exitIcPeek()`, and maps `f` to `fitToView()`.
