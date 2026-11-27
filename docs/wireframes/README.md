# Low-Fidelity UI Wireframes (`docs/wireframes/`)

This directory contains the low-fidelity SVG and Markdown wireframe suite for **Circuits** (Browser Digital Circuit Simulator), authored and validated according to the [designer](../../.agents/skills/designer/SKILL.md) workspace skill.

**Normative Baselines**:
- [REQUIREMENTS.md](../../REQUIREMENTS.md) — Functional UI, editing, rendering, subcircuit, and storage requirements
- [COMPONENTS.md](../../COMPONENTS.md) — Built-in component visual footprints, pinouts, and properties
- [ARCHITECTURE.md](../../ARCHITECTURE.md) — Svelte 5 chrome + PixiJS v8 WebGL2 canvas + Worker `SharedArrayBuffer` IPC

---

## 1. Wireframe Index

| Spec Document | Artboard SVG | Viewport | Primary Scope |
| :--- | :--- | :---: | :--- |
| [01-workspace-shell.md](./01-workspace-shell.md) | [01-workspace-shell.svg](./assets/01-workspace-shell.svg) | `1280 x 800` | Application shell: Top Transport & Telemetry Bar, Left Searchable Parts Palette, Central Grid Viewport, Right Property Inspector, Bottom Status Strip. |
| [02-inspector-and-canvas-states.md](./02-inspector-and-canvas-states.md) | [02-inspector-and-canvas-states.svg](./assets/02-inspector-and-canvas-states.svg) | `1280 x 860` | Contextual Inspector modes (empty, `io_clock`/`io_led`, multi-select), ghost placement, Manhattan routing & T-junctions, rubber-banding, hybrid hit-zones, and multi-driver contention banner. |
| [03-modals-and-persistence.md](./03-modals-and-persistence.md) | [03-modals-and-persistence.svg](./assets/03-modals-and-persistence.svg) | `1280 x 900` | Project Manager & `.json` import/export modal, Package Subcircuit as Custom IC modal, and `localStorage` ~5MB `QuotaExceededError` recovery dialog. |
| [04-component-catalog-sheet.md](./04-component-catalog-sheet.md) | [04-component-catalog-sheet.svg](./assets/04-component-catalog-sheet.svg) | `1280 x 1160` | `1u = 28px` sheet (`1u = 24px` canonical world) footprints for `COMP-001`–`COMP-010`, `port_input`/`port_output` markers, Custom IC blocks, upright `0°` `label` placement, and top-left rotation pivots. |
| [05-renderer-theme-and-canvas-spec.md](./05-renderer-theme-and-canvas-spec.md) | [05-renderer-theme-and-canvas-spec.svg](./assets/05-renderer-theme-and-canvas-spec.svg) | `1280 x 920` | Dark Hardware CAD hex/alpha palette (`theme.ts`), interactive wire/marquee/`Snap`/`Fit` states, multi-driver contention canvas overlay, and 4-tier `25%–400%` zoom LOD matrix. |
| [06-expanded-component-catalog.md](./06-expanded-component-catalog.md) | [06-expanded-component-catalog.svg](./assets/06-expanded-component-catalog.svg) | `1280 x 1480` | `1u = 28px` sheet (`1u = 24px` canonical world) footprints & pin coordinates for `COMP-011`–`COMP-021`: flip-flops (`ff_d`, `ff_sr`, `ff_jk`, `ff_t`), `seq_latch_8`, `seq_counter_8`, `arith_adder_8`, `io_input_8`, `io_7seg`, `io_color_led`, and `io_scope_8`. |
| [07-expanded-inspector-and-palette.md](./07-expanded-inspector-and-palette.md) | [07-expanded-inspector-and-palette.svg](./assets/07-expanded-inspector-and-palette.svg) | `1280 x 920` | Expanded 7-category Parts Palette (`Sequential`, `Arithmetic`), dual `▲`/`▼` hit-zones (`io_input_8`), decoded `BIN`/`DEC`/`DEC±`/`HEX` states (`io_scope_8`), `io_7seg` polarity, `io_color_led` RGB332 states, and contextual Inspector controls. |
| [08-visual-annotations.md](./08-visual-annotations.md) | [08-visual-annotations.svg](./assets/08-visual-annotations.svg) | `1280 x 920` | `'Annotations'` palette category (`anno_box`, `anno_label`), `annotationBackLayer` z-order, dashed/solid & `sm`/`md`/`lg` styles, hollow-interior hit-testing & marquee, 4-corner resize handles, upright `0°` lock, and contextual Property Inspector panels. |
| [09-sample-project-picker.md](./09-sample-project-picker.md) | [09-sample-project-picker.svg](./assets/09-sample-project-picker.svg) | `1280 x 900` | Project Manager `Sample Projects` tab (`role="tablist"`, hidden sidebar, `1fr` card list), 4 curated sample cards, in-memory loading policy, dirty-project confirmation banner, manifest/bundle error-with-`Retry` states, and `fitToView()`. |
| [10-component-library-expansion-2.md](./10-component-library-expansion-2.md) | [10-component-library-expansion-2.svg](./assets/10-component-library-expansion-2.svg) | `1280 x 2760` | `1u = 28px` sheet (`1u = 24px` canonical world) footprints & pin coordinates for `COMP-022`–`COMP-036`: wide `AND`/`NOR` gates, `gate_xnor`, `2:1`/`4:1` MUXes, `seq_roll_latch_8`, `arith_alu_8`, `io_ascii_display`, `mem_rw_64k`, and `io_dot_matrix_16` (`REQ-REND-004`). |
| [11-memory-detail-modal.md](./11-memory-detail-modal.md) | [11-memory-detail-modal.svg](./assets/11-memory-detail-modal.svg) | `1280 x 960` | Modal D (`MemoryDetailModal.svelte`, extending `001 §1.7`): virtualized `4,096`-row (`16,384 × 32-bit` words) hybrid Hex/ASCII editor, `BE`/`LE` byte order, inline Hex & ASCII byte editing, Jump-to-Address, `Save edits to Initial Image`, ROM lock/unlock, `Clear`/`Restore`, and `modalFocus.ts` `Esc` precedence. |
| [12-expanded-palette-and-inspector-2.md](./12-expanded-palette-and-inspector-2.md) | [12-expanded-palette-and-inspector-2.svg](./assets/12-expanded-palette-and-inspector-2.svg) | `1280 x 960` | 10-category `PartsPalette` (`Multiplexers`, `Memory`), live VRAM/ALU/Memory canvas states (double-click trigger, `scaleMode: 'nearest'`), and contextual Inspector panels (ALU opcode table, ASCII buffer preview, Dot Matrix color picker, Memory RAM/ROM + modal button). |

---

## 2. Screen & Modal Navigation Map

```mermaid
flowchart LR
    Shell["01. Workspace Shell<br/>(Palette + PixiJS Canvas + Inspector)"]

    Shell -- "Click Project Switcher (Top-Left)" --> ProjModal["03A. Project Manager Modal<br/>(IndexedDB / localStorage / .json)"]
    ProjModal -- "Switch to 'Sample Projects' Tab" --> SampleModal["09. Sample Project Picker<br/>(Sample Projects Tab, Manifest &amp; Load)"]
    Shell -- "Click '+ Package Current as IC'" --> ICModal["03B. Package Custom IC Modal<br/>(Port Detection & Cycle Check)"]
    Shell -- "Save hits ~5MB localStorage limit" --> QuotaModal["03C. Quota Exceeded Dialog<br/>(Switch to IndexedDB or Export .json)"]
    ProjModal -- "Save/Import hits ~5MB limit" --> QuotaModal

    Shell -- "Canvas Selection Changes" --> InspStates["02A. Contextual Inspector<br/>(None / Single Part / Multi-Select)"]
    Shell -- "Place, Wire, Drag, or Short Net" --> CanvasStates["02B. Canvas Tool & Error States<br/>(Ghost, Waypoint, Hit-Zone, Contention)"]
    Shell -- "PixiJS Render, Zoom LOD & Theme" --> RenderSpec["05. Renderer Theme, Snap/Fit & LOD<br/>(Dark CAD Tokens, Overlay, 25%-400%)"]
    Shell -- "Sequential, Arithmetic & 8-Bit I/O" --> ExpandedSpec["06 / 07. Expanded Catalog, Palette & Inspector<br/>(COMP-011..021, Dual Hit-Zones, 7-Seg/RGB332/Scope)"]
    Shell -- "Visual Group Boxes & Labels" --> AnnoSpec["08. Visual Annotations<br/>(anno_box / anno_label, Back Layer, Resize)"]
    Shell -- "MUXes, ALU, Memory & VRAM Displays" --> Expansion2Spec["10 / 12. Component Expansion II, 10-Cat Palette &amp; Inspector<br/>(COMP-022..036, Nearest Dot Matrix, ALU Table)"]
    Shell -- "Double-Click mem_rw_64k / Inspector Button" --> MemModal["11. Memory Detail View Modal<br/>(64 KiB Hybrid 32-Bit Hex/ASCII Editor, ROM Lock)"]
```

---

## 3. Global Viewport & Panel Sizing Budget

Designed for modern desktop viewports (`>= 1024px` wide; canonical baseline `1280 x 800`, scaling fluidly to `1920 x 1080+`):

| Region | Layer | Dimensions | Resize / Overflow Behavior |
| :--- | :--- | :--- | :--- |
| **Top Transport & Project Bar** | Svelte 5 | `100% width x 52px height` | Fixed top bar; project title truncates with ellipsis before compressing transport controls. |
| **Left Searchable Parts Palette** | Svelte 5 | `248px width x calc(100vh - 80px)` | Fixed width (collapsible via toggle); independent vertical scroll across part categories. |
| **Central Schematic Viewport** | PixiJS v8 + HUD | `flex: 1` (`744px` @ `1280` width) | WebGL2 `<canvas>` fills all remaining horizontal/vertical space; floating tool/zoom HUD overlays sit at `16px` inset. |
| **Right Property Inspector** | Svelte 5 | `288px width x calc(100vh - 80px)` | Fixed width; switches contextually between Circuit Summary (`0` selected), Component Inspector (`1` selected), and Batch Actions (`2+` selected). |
| **Bottom Diagnostics Strip** | Svelte 5 | `100% width x 28px height` | Fixed footer displaying live grid coordinates, compiled node/primitive counts, netlist health, and storage status. |

---

## 4. Global Keyboard Shortcuts

| Shortcut | Action | Requirement |
| :--- | :--- | :--- |
| `Space` (hold + drag) / Middle-Drag | Pan schematic camera | `REQ-EDIT-001` |
| `Scroll Wheel` / `Cmd/Ctrl + +/-` | Cursor-centered zoom (`25%` – `400%`) | `REQ-EDIT-001` |
| `V` / `W` | Switch between Select tool (`V`) and Orthogonal Wire tool (`W`) | `REQ-EDIT-003`, `REQ-EDIT-004` |
| `R` / `Shift+R` | Rotate selected component(s) or active ghost placement `+90°` / `-90°` | `REQ-EDIT-003` |
| `Delete` / `Backspace` | Delete selected components and wire segments | `REQ-EDIT-003` |
| `Cmd/Ctrl + Z` / `Cmd/Ctrl + Shift + Z` | Undo / Redo schematic command | `REQ-EDIT-008` |
| `Cmd/Ctrl + D` | Duplicate selected components and internal wires | `REQ-EDIT-003` |
| `Cmd/Ctrl + S` | Save active project to configured storage backend | `REQ-UI-004`, `REQ-STOR-001` |
| `Escape` | Cancel active part placement, wire routing, or close open modal | `REQ-EDIT-003` |

---

## 5. Requirement-to-Wireframe Traceability Matrix

| Requirement IDs | Summary | Covered In |
| :--- | :--- | :--- |
| `REQ-UI-001` | Searchable categorized parts palette (primitives + custom ICs) | [01-workspace-shell.md](./01-workspace-shell.md) |
| `REQ-UI-002`, `REQ-SIM-009`, `REQ-SIM-010`, `IPC-007` | Transport controls (`Run`, `Pause`, `+1 Tick`, `Step Edge`, `Reset`), speed control (`1 Hz`–`MHz`), live telemetry | [01-workspace-shell.md](./01-workspace-shell.md) |
| `REQ-UI-003`, `REQ-COMP-004` | Contextual Property Inspector & common component `label` | [01-workspace-shell.md](./01-workspace-shell.md), [02-inspector-and-canvas-states.md](./02-inspector-and-canvas-states.md) |
| `REQ-UI-004`, `REQ-STOR-001`–`004` | Project Manager, dual `IndexedDB`/`localStorage`, `.json` bundles, ~5MB `QuotaExceededError` recovery | [02-inspector-and-canvas-states.md](./02-inspector-and-canvas-states.md), [03-modals-and-persistence.md](./03-modals-and-persistence.md) |
| `REQ-UI-005`, `REQ-STOR-005`, `REQ-STOR-006` | Sample Project Picker tab (`role="tablist"`, hidden sidebar), static `/samples/manifest.json` &amp; `/samples/<slug>.json` in-memory loading, 4 curated sample circuits (`anno_box`/`anno_label`), dirty-edit prompt, error-retry states, `fitToView()` | [09-sample-project-picker.md](./09-sample-project-picker.md), [03-modals-and-persistence.md](./03-modals-and-persistence.md) |
| `REQ-EDIT-001`–`008` | Infinite grid pan/zoom, live editing, rotate/marquee, Manhattan routing, T-junctions, rubber-banding, hybrid hit-zones, Undo/Redo | [01-workspace-shell.md](./01-workspace-shell.md), [02-inspector-and-canvas-states.md](./02-inspector-and-canvas-states.md), [05-renderer-theme-and-canvas-spec.md](./05-renderer-theme-and-canvas-spec.md) |
| `REQ-EDIT-009` | Visual organizational annotations (`anno_box`, `anno_label`: back-layering, hollow-interior hit-testing & marquee, 4-corner resize, upright `0°`, zero simulation effect) | [08-visual-annotations.md](./08-visual-annotations.md) |
| `REQ-NET-002`, `REQ-NET-004`, `REQ-NET-006`, `REQ-NET-007` | Multi-driver contention block, Custom IC packaging, port markers, circular subcircuit rejection | [02-inspector-and-canvas-states.md](./02-inspector-and-canvas-states.md), [03-modals-and-persistence.md](./03-modals-and-persistence.md), [04-component-catalog-sheet.md](./04-component-catalog-sheet.md), [05-renderer-theme-and-canvas-spec.md](./05-renderer-theme-and-canvas-spec.md) |
| `REQ-REND-001`–`003`, `REQ-REND-005`, `ARCH-005` | Cached geometry tinting, `0`/`1` wire state contrast, additive LED halo glow, viewport culling & zoom LOD | [01-workspace-shell.md](./01-workspace-shell.md), [04-component-catalog-sheet.md](./04-component-catalog-sheet.md), [05-renderer-theme-and-canvas-spec.md](./05-renderer-theme-and-canvas-spec.md) |
| `REQ-REND-004`, `IPC-004` | Crisp pixel-screen scaling (`scaleMode: 'nearest'`), SAB VRAM slots for ASCII marquee (`25x1`) & Dot Matrix (`16x16`) | [10-component-library-expansion-2.md](./10-component-library-expansion-2.md), [12-expanded-palette-and-inspector-2.md](./12-expanded-palette-and-inspector-2.md) |
| `REQ-UI-006` *(proposed)* | Memory Detail View Modal (`MemoryDetailModal.svelte`: virtualized 32-bit Hex/ASCII editor, `BE`/`LE`, ROM lock, `WriteMemory` + `initialChunks`) | [11-memory-detail-modal.md](./11-memory-detail-modal.md), [12-expanded-palette-and-inspector-2.md](./12-expanded-palette-and-inspector-2.md) |
| `COMP-001`–`COMP-010` | Normative built-in logic gates, button, switch, clock source, and single-color LED | [04-component-catalog-sheet.md](./04-component-catalog-sheet.md) |
| `COMP-011`–`COMP-021` | Flip-flops (`ff_d`, `ff_sr`, `ff_jk`, `ff_t`), 8-bit latch/counter/adder, 8-bit input config, 7-segment display, 8-bit color LED, and 8-bit scope | [06-expanded-component-catalog.md](./06-expanded-component-catalog.md), [07-expanded-inspector-and-palette.md](./07-expanded-inspector-and-palette.md) |
| `COMP-022`–`COMP-036` | Rolling 8-bit latch, `2:1`/`4:1` MUXes, wide 4-/8-input `AND`/`NOR`, `XNOR`, 8-bit ALU, ASCII rolling display, 64 KiB R/W memory, 16×16 dot matrix | [10-component-library-expansion-2.md](./10-component-library-expansion-2.md), [11-memory-detail-modal.md](./11-memory-detail-modal.md), [12-expanded-palette-and-inspector-2.md](./12-expanded-palette-and-inspector-2.md) |

---

## 6. Validation

Run the automated wireframe validator whenever any `.md` or `.svg` file in this directory changes:

```bash
python3 .agents/skills/designer/scripts/validate-wireframes.py
```
