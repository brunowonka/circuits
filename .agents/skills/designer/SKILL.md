---
name: designer
description: >-
  UI/UX low-fidelity wireframing and visual specification workflow for the circuits repository.
  Activate this skill when asked to create, update, review, or validate UI wireframes, screen
  layouts, interaction flows, modal states, or component visual spec sheets in docs/wireframes/,
  or when translating wireframes into Svelte 5 chrome (web/src/ui/) and PixiJS v8 visuals (web/src/renderer/).
---

# Circuits UI/UX Designer (`designer`)

This skill governs how low-fidelity wireframes and interaction specifications are authored, organized, and validated under `docs/wireframes/` for the browser digital circuit simulator.

## 1. Design Principles & Scope

1. **Structure & Behavior Before Polish**: Wireframes are intentionally **low-fidelity**—grayscale structural boxes, crisp strokes, monospace/sans system typography, and explicit annotations. Do not add decorative gradients, drop shadows, or final dark-theme color tuning at the wireframe stage; reserve those for high-fi mockups or implementation.
2. **Normative Alignment**: Every wireframe screen, control, and component footprint must trace directly to the repository specifications:
   - [REQUIREMENTS.md](../../../REQUIREMENTS.md) (`REQ-UI-*`, `REQ-EDIT-*`, `REQ-REND-*`, `REQ-STOR-*`, `REQ-NET-*`, `REQ-SIM-*`, `REQ-COMP-*`)
   - [COMPONENTS.md](../../../COMPONENTS.md) (`COMP-001`–`COMP-010` grid footprints, pinouts, hybrid hit-zones, and configurable properties)
   - [ARCHITECTURE.md](../../../ARCHITECTURE.md) (`ARCH-005` cached geometry tinting, `IPC-006` lock-free input pokes, `IPC-007` live telemetry)
3. **Paired Artifacts (SVG + Markdown)**: Never ship an unannotated SVG or a prose-only UI wall of text. Every wireframe topic pairs:
   - One or more **standalone SVG artboards** (`docs/wireframes/assets/NN-<slug>.svg`) showing spatial layout, proportions, grid units, and numbered callout badges (`1`, `2`, ...).
   - A **Markdown specification** (`docs/wireframes/NN-<slug>.md`) embedding the SVG (`![...](./assets/NN-<slug>.svg)`) and documenting layout budgets, numbered callouts, interactive states, keyboard shortcuts, and requirement IDs.

---

## 2. Directory & Naming Conventions

Maintain `docs/wireframes/` using numbered, topic-scoped files:

```text
docs/wireframes/
├── README.md                              # Screen index, navigation Mermaid flow, layout budget & ID coverage matrix
├── 01-workspace-shell.md                  # Full application shell (toolbar, palette, canvas, inspector)
├── 02-inspector-and-canvas-states.md      # Contextual inspector modes, wiring/drag states, hybrid hit-zones & contention errors
├── 03-modals-and-persistence.md           # Project manager, Custom IC packager & localStorage quota recovery modals
├── 04-component-catalog-sheet.md          # Grid-accurate primitive & custom IC symbol footprints
└── assets/
    ├── 01-workspace-shell.svg
    ├── 02-inspector-and-canvas-states.svg
    ├── 03-modals-and-persistence.svg
    └── 04-component-catalog-sheet.svg
```

When adding new features (e.g., 7-segment displays, bus splitters, pixel screens, waveform viewers), append sequential `NN-<slug>.md` + `assets/NN-<slug>.svg` pairs and register them in `docs/wireframes/README.md`.

---

## 3. Low-Fi SVG Artboard Standards

Read [references/svg-conventions.md](./references/svg-conventions.md) when creating or editing `.svg` artboards for ready-to-use `<style>` blocks, grid `<pattern>` defs, and callout macros. Enforce these core rules on every SVG:

1. **Self-Contained & Offline-Safe**:
   - Declare `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 W H" width="W" height="H">`.
   - Zero external URLs (`http://`, `https://` fonts or images) and zero `<script>` tags so SVGs render identically in IDE previews, GitHub Markdown, and offline browsers.
   - Standardize canvas width at `1280` (`1280x800` for full-viewport workspace screens; `1280xH` for multi-state boards and symbol sheets).
2. **Restricted Low-Fi Wireframe Palette**:
   - **Grayscale Structure**: Canvas `#F8F9FA`, Panel `#FFFFFF`, Subtle Fill `#F1F3F5`, Control Fill `#E9ECEF`, Muted Grid/Placeholder `#CED4DA`, Border `#ADB5BD`, Primary Ink `#212529`, Secondary Ink `#495057` / `#6C757D`.
   - **Semantic Functional Accents Only**:
     - `#2563EB` (Wireframe Blue) — Active selection, High (`1`) signal wires, primary action focus, or active inner-actuator hit-zone.
     - `#D97706` (Callout Amber) — Numbered annotation badges and dimension callouts.
     - `#DC2626` (Error Red) — Multi-driver contention shorts, cycle errors, and storage quota alerts.
3. **Schematic Grid & Hit-Zone Fidelity**:
   - Draw schematic component wireframes on an explicit uniform grid (`1u = 24px` on full-canvas views or `1u = 28px` on component spec sheets) matching `COMPONENTS.md` footprints (`2x2` or `3x2` grid units). Keep grid-unit dimension badges (`2x2`, `3x2`) on component spec sheets and the Inspector—do **not** clutter UI Parts Palette rows with grid dimensions.
   - Explicitly distinguish **outer body selection frames** from **inner live-actuator hit-zones** (dashed inner boundary) on interactive parts like `io_button` and `io_switch` (`REQ-EDIT-007`).

---

## 4. Markdown Wireframe Spec Template

Each `docs/wireframes/NN-<slug>.md` file must include:

1. **Header & Normative Coverage**: Brief purpose statement and list of covered `REQ-*`, `COMP-*`, and `IPC-*` IDs.
2. **Embedded Wireframe Artboard**: Relative Markdown image embed `![Title](./assets/NN-<slug>.svg)`.
3. **Regions & Sizing Budget** *(for layout screens)*: Fixed vs. flexible pixel/grid dimensions and collapse/scroll rules.
4. **Numbered Callout Specification**: Markdown table mapping every callout badge (`1`..`N`) on the SVG to its UI element, behavior/data source, and normative requirement ID(s).
5. **State & Interaction Matrix / Flow**: Empty, idle, active/running, hover/drag, and error/edge-case behaviors (use Mermaid `flowchart` or `stateDiagram-v2` for multi-step modal or tool state transitions).

---

## 5. Workflow & Validation

1. **Inspect Specs First**: Read the relevant sections of `REQUIREMENTS.md` and `COMPONENTS.md` before sketching so pin counts, property names (`label`, `defaultState`, `halfPeriodTicks`, `color`), and error flows match the codebase contract.
2. **Author SVG + Markdown Together**: Keep callout numbers in the `.svg` strictly synchronized 1-to-1 with the callout table in the companion `.md`.
3. **Update `docs/wireframes/README.md`**: Keep the screen index and requirement coverage table current whenever files or requirements change.
4. **Run Automated Wireframe Validation**: Always run the validation script after creating or editing any file in `docs/wireframes/`:

```bash
python3 .agents/skills/designer/scripts/validate-wireframes.py
```

Treat any XML syntax error, broken relative link, orphaned SVG, external URL dependency, or missing required attribute reported by `validate-wireframes.py` as a blocker before finishing.
