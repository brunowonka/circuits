# Software Requirements Specification (SRS): Browser Digital Circuit Simulator

**Document Status**: Active Baseline  
**Companion Specifications**:
- [ARCHITECTURE.md](file:///home/agy/projects/circuits/ARCHITECTURE.md) — Technology stack, system data-flow, repository layout, and Worker/`SharedArrayBuffer` IPC (`ARCH-*`, `IPC-*`)
- [COMPONENTS.md](file:///home/agy/projects/circuits/COMPONENTS.md) — Built-in component visuals, `typeId`s, pinouts, behaviors, and properties (`COMP-*`)
- [CODE_STYLE.md](file:///home/agy/projects/circuits/CODE_STYLE.md) — Rust & TypeScript coding conventions, semantic typing, lints, and testing gates (`STYLE-*`)

**Requirement Conventions**: Keywords **MUST**, **MUST NOT**, **SHOULD**, and **MAY** are to be interpreted as normative requirements per RFC 2119. Every atomic requirement carries a permanent, unique identifier (`REQ-<DOMAIN>-<NNN>`) for implementation and verification tracking.

---

## 1. System Scope & Baseline Compliance (`SYS`)

| ID | Title | Specification |
| :--- | :--- | :--- |
| **REQ-SYS-001** | **Browser-Native Operation** | The simulator **MUST** run entirely client-side in modern desktop web browsers with no remote server required for editing, simulation, or project persistence. |
| **REQ-SYS-002** | **Architecture Compliance** | The system implementation **MUST** conform to the technology stack, thread isolation, and `SharedArrayBuffer` IPC design specified in [ARCHITECTURE.md](file:///home/agy/projects/circuits/ARCHITECTURE.md). |
| **REQ-SYS-003** | **Component Catalog Compliance** | All built-in components **MUST** conform to the specifications in [COMPONENTS.md](file:///home/agy/projects/circuits/COMPONENTS.md). |
| **REQ-SYS-004** | **Engineering & Style Compliance** | All source code, module boundaries, lints, and automated test suites **MUST** conform to [CODE_STYLE.md](file:///home/agy/projects/circuits/CODE_STYLE.md). |

---

## 2. Simulation Engine & Timing Semantics (`SIM`)

| ID | Title | Specification |
| :--- | :--- | :--- |
| **REQ-SIM-001** | **2-State Binary Logic** | Every electrical node in the simulation engine **MUST** hold a strictly binary state: `0` (Low) or `1` (High). |
| **REQ-SIM-002** | **Undriven Node Default** | Any node or component input pin with no driving output connected **MUST** default to logic `0`. |
| **REQ-SIM-003** | **1-Bit Engine Primitives** | All nodes in the simulation engine **MUST** represent 1-bit signals (`0` or `1`). |
| **REQ-SIM-004** | **Unified Gate-Delay Tick** | Simulation time **MUST** advance in discrete integer ticks where `1 tick` equals `1 primitive gate propagation delay`. |
| **REQ-SIM-005** | **Event-Driven Propagation** | The engine **MUST** use an event-driven scheduling queue: only components connected to nodes whose state actually transitioned (`0→1` or `1→0`) on tick `T` **MUST** be queued for evaluation on tick `T + 1`. |
| **REQ-SIM-006** | **Asynchronous Feedback Support** | Cross-coupled gate latches (e.g., `NAND`/`NOR` SR latches) and asynchronous feedback loops (e.g., `NOT` ring oscillators) **MUST** simulate naturally via unit-delay ticks without halting or throwing combinational-loop errors. |
| **REQ-SIM-007** | **Engine-Owned Clock Scheduling** | Clock source components **MUST** be scheduled natively inside the simulation engine using configurable tick periods (`P` ticks per half-period) rather than external UI timers. Any newly created, pasted, duplicated, undo-restored, or type-swapped clock source (`io_clock`) loaded during a running or paused simulation at engine tick `T` with half-period `H = halfPeriodTicks >= 1` **MUST** automatically synchronize its initial output level and next-edge countdown to the global `Tick(0)` phase (`current_output = 1` if `(T / H) % 2 == 1` else `0`; `ticks_until_next_edge = H - (T % H)`). |
| **REQ-SIM-008** | **Idle Clock Fast-Forwarding** | When the gate event queue becomes empty before the next scheduled clock edge, the engine **SHOULD** advance the tick counter directly to the next scheduled clock transition in $O(1)$ time. |
| **REQ-SIM-009** | **Multi-Speed Continuous Execution** | Continuous simulation **MUST** support target tick rates scaling from `1 Hz` visual gate-ripple inspection up to `MHz+` speeds suitable for scanning dot matrices and pixel displays. |
| **REQ-SIM-010** | **Transport & Stepping Modes** | The simulator **MUST** support five execution actions: **Run**, **Pause**, **Step 1 Gate Tick** (advance 1 tick), **Step Next Clock Edge** (advance until the next clock transition), and **Reset** (restore all sequential/peripheral state and nodes to initial power-on state). |
| **REQ-SIM-011** | **Live Hot-Reload State Continuity** | When the circuit topology is edited while running or paused, the engine **MUST** preserve the internal state (latches, flip-flops, clock phases, RAM/VRAM) of all components whose stable `ComponentId` and `typeId` remain unchanged across the edit (clamping `ticks_until_next_edge` into `1..=new_half` when a surviving clock's `halfPeriodTicks` changes), whereas newly added or type-swapped `io_clock` instances **MUST** synchronize to the global `Tick(0)` phase (**REQ-SIM-007**). |

---

## 3. Netlist Compilation & Hierarchical Subcircuits (`NET`)

| ID | Title | Specification |
| :--- | :--- | :--- |
| **REQ-NET-001** | **Dense Node Compilation** | Connected schematic wire segments and pins **MUST** compile into contiguous `0..N-1` integer `NodeId`s for simulation and state indexing. |
| **REQ-NET-002** | **Multi-Driver Contention Prevention** | Connecting two or more driving output pins onto the same electrical net **MUST** be prevented or visually flagged and blocked before simulation compilation. |
| **REQ-NET-003** | **Bus-Extensible Pin & Wire Schema** | Component pin and wire schemas **MUST** carry an explicit `bitWidth` field (v1 value `1`) so future $N$-bit bus wires and splitters can flatten down to 1-bit simulation nodes without breaking saved schemas. |
| **REQ-NET-004** | **Custom Subcircuit (IC) Packaging** | Users **MUST** be able to package a saved circuit containing designated `Input` and `Output` port markers (**REQ-NET-007**) into a reusable custom IC part in the parts library. |
| **REQ-NET-005** | **Recursive Subcircuit Flattening** | Custom subcircuit instances **MUST** be recursively flattened into primitive components and 1-bit nodes prior to simulation upload, assigning stable path-interned monotonic `ComponentId`s (`1 .. Number.MAX_SAFE_INTEGER`) so nested stateful parts preserve state during live edits and Undo/Redo (**REQ-SIM-011**). |
| **REQ-NET-006** | **Subcircuit Cycle Rejection** | The editor **MUST** detect and reject circular subcircuit dependencies (direct or transitive). |
| **REQ-NET-007** | **Subcircuit Input & Output Port Markers** | The schematic editor **MUST** provide dedicated `Input` and `Output` port markers whose sole role is to tag internal electrical nets as external West input pins or East output pins for custom IC packaging (**REQ-NET-004**). Port markers **MUST** have zero simulation behavior—they are schematic/compiler annotations (not `COMPONENTS.md` simulation primitives) that are stripped prior to `FlattenedNetlist` upload (**ARCH-003**), neither driving signals nor scheduling events in standalone simulation, and aliasing caller nets directly to marked internal nets with zero tick delay during flattening (**REQ-NET-005**). Each marker's `label` (**REQ-COMP-004**) defines the exposed pin name (requiring unique non-empty port names on package), ordered deterministically top-to-bottom by schematic `Y` coordinate (tie-broken left-to-right by `X`). |

---

## 4. Schematic Editing & Wiring (`EDIT`)

| ID | Title | Specification |
| :--- | :--- | :--- |
| **REQ-EDIT-001** | **Infinite Grid Viewport** | The schematic canvas **MUST** provide smooth cursor-centered zoom and pan over a uniform grid-snapped coordinate space. |
| **REQ-EDIT-002** | **Live Editing While Running** | Users **MUST** be able to place, move, rotate, wire, edit properties, and delete components while the simulation is actively running, automatically hot-reloading the updated netlist. |
| **REQ-EDIT-003** | **Component Manipulation** | Users **MUST** be able to place parts from the palette, single-select, marquee box-select, drag-move, rotate (`0°`, `90°`, `180°`, `270°`), copy/paste/duplicate, and delete components and wires. |
| **REQ-EDIT-004** | **Manhattan Orthogonal Wiring** | Wires **MUST** route strictly horizontally and vertically along grid lines, supporting user-placed intermediate bend waypoints. |
| **REQ-EDIT-005** | **T-Junctions & Net Merging** | Terminating or starting a wire on an existing wire segment **MUST** merge both into one electrical net and display a visible junction dot wherever 3 or more orthogonal segments meet. |
| **REQ-EDIT-006** | **Rubber-Banding Connected Wires** | Dragging placed components that have wires attached **MUST** keep attached wire endpoints bound to their pins and automatically adjust orthogonal dogleg segments to maintain connections. |
| **REQ-EDIT-007** | **Hybrid Actuator vs. Frame Hit-Testing** | Clicking/pressing an **inner actuator** zone of an interactive part (switch, push-button, or multi-zone input controls such as increment/decrement arrows) **MUST** actuate its live simulation state without moving the part, whereas clicking/dragging its **outer body frame** (or marquee-selecting) **MUST** select/move the component. |
| **REQ-EDIT-008** | **Undo / Redo History** | All schematic mutations (placement, movement, rotation, wiring, deletion, property edits) **MUST** be undoable and redoable via a bounded command history (`Ctrl/Cmd+Z`, `Ctrl/Cmd+Shift+Z`). |
| **REQ-EDIT-009** | **Visual Organizational Annotations** | The schematic editor **MUST** provide non-simulation organizational annotation items—a labeled **Box** (`anno_box`: grid `width`/`height` in `2..=100`, `dashed`/`solid` border, top-left inside header `label`, always rendered in the back layer behind wires, junctions, and components, with hollow-interior border/header hit-testing, hollow-interior marquee selection, and 4-corner canvas resize handles) and a floating **Label** (`anno_label`: `sm`/`md`/`lg` text rendered above boxes and wires)—that always remain upright (`0°` rotation), support Undo/Redo (**REQ-EDIT-008**) and `schemaVersion: 1` persistence (**REQ-STOR-003**), and are stripped prior to `FlattenedNetlist` compilation (**ARCH-003**) with zero effect on simulation. |

---

## 5. Visual Feedback & Display Peripherals (`REND`)

| ID | Title | Specification |
| :--- | :--- | :--- |
| **REQ-REND-001** | **60fps Cached-Geometry Rendering** | The schematic canvas **MUST** maintain interactive pan/zoom and live signal visualization without rebuilding static vector paths on each simulation frame, and live decoded text readouts (such as numeric inputs and scopes) **MUST** only update canvas text textures when the formatted display string changes (per **ARCH-005**). |
| **REQ-REND-002** | **Live Wire & Pin State Coloring** | Wires and pins **MUST** visually distinguish logic `0` (dim/low color) and logic `1` (bright/high color) in real time. |
| **REQ-REND-003** | **Hardware Illumination & Glow** | Illuminated indicators (single-color LEDs, RGB LEDs, 7-segment bars, dot-matrix pixels) **SHOULD** render soft light emission using additive GPU blending and dynamic RGB tinting. |
| **REQ-REND-004** | **Crisp Pixel-Screen Scaling** | Framebuffer-backed pixel screens (including the `16 × 16` dot matrix display `io_dot_matrix_16` backed by SAB VRAM **IPC-004**) **MUST** upload dirty slices using a reusable non-shared staging buffer and render with crisp nearest-neighbor pixel edges (`scaleMode: 'nearest'`) across all viewport zoom levels without per-frame heap allocations (**ARCH-005**). |
| **REQ-REND-005** | **Off-Screen Viewport Culling** | Off-screen components and wires outside the active camera viewport **SHOULD** be skipped during per-frame visual state updates on large schematics. |

---

## 6. Application UI Chrome (`UI`)

| ID | Title | Specification |
| :--- | :--- | :--- |
| **REQ-UI-001** | **Searchable Parts Palette** | The UI **MUST** provide a categorized, searchable parts palette listing all built-in primitives ([COMPONENTS.md](file:///home/agy/projects/circuits/COMPONENTS.md)) and user-packaged custom ICs. |
| **REQ-UI-002** | **Simulation Transport & Telemetry Bar** | The UI **MUST** provide controls for Run/Pause, Step 1 Gate Tick, Step Next Clock Edge, Reset, target simulation speed control, and a live achieved tick-rate (Hz/kHz/MHz) and tick-count readout. |
| **REQ-UI-003** | **Property Inspector** | Selecting a component **MUST** display an inspector panel allowing live viewing and editing of its `label` (**REQ-COMP-004**) and any component-specific properties defined in [COMPONENTS.md](file:///home/agy/projects/circuits/COMPONENTS.md). |
| **REQ-UI-004** | **Project Manager** | The UI **MUST** provide a project switcher/dialog to create, open, save, rename, duplicate, delete, export, and import circuit projects. |
| **REQ-UI-005** | **Sample Project Picker Tab & Loading Flow** | The Project Manager modal (**REQ-UI-004**) **MUST** provide a WAI-ARIA `tablist` switching between **Saved Projects** and **Sample Projects** (`ArrowLeft`/`ArrowRight`/`Home`/`End` keyboard navigation, hiding the storage sidebar while **Sample Projects** is active, and preserving modal focus trapping and `Escape` handling). The **Sample Projects** tab **MUST** display each sample's `title` and `description` from the static manifest (**REQ-STOR-005**) with a **Load** action, clear loading (`role="status"`), empty, and error-with-**Retry** states, an unsaved-changes confirmation prompt (`Save & Continue` / `Discard Edits` / `Cancel`) evaluated before fetching when the active workspace is dirty, validation of the fetched bundle before resetting the active canvas, and automatic viewport fit (`fitToView()`) upon successful sample load. |
| **REQ-UI-006** | **Memory Detail View Modal** | Selecting or double-clicking `mem_rw_64k` on the canvas (in Select mode outside Custom IC Peek) or clicking **`Inspect / Edit Memory...`** in the Property Inspector (**REQ-UI-003**) **MUST** open a focus-trapped Memory Detail View modal (`role="dialog"`, `aria-modal="true"`) rendering all `65,536` bytes (`16,384` × `32`-bit words) in a virtualized **4 × 32-bit words (`16` bytes) per row** (`4,096` rows) hybrid Hex/ASCII table defaulting to Byte-Order (`BE`) with an optional Little-Endian (`LE`) toggle, `Jump to Address` (`0x0000`–`0xFFFF`), live `Tick` / `ADDR` readout with on-demand `ReadMemory`/`WriteMemory` Worker RPCs (zero per-frame `postMessage` polling when closed), direct inline 32-bit Hex word and byte-by-byte ASCII editing, a **`Save edits to Initial Image`** toggle (default `true`, syncing live RAM and undoable `initialChunks`), 2-step `Clear Memory...` and `Restore Initial` actions, ROM protection lock (`Unlock ROM Editing`) when `readOnly === true` (strictly read-only under Custom IC Peek), and layered `Escape` cancellation. |

---

## 7. Persistence & Portability (`STOR`)

| ID | Title | Specification |
| :--- | :--- | :--- |
| **REQ-STOR-001** | **Dual Browser Project Storage (`IndexedDB` & `localStorage`)** | Users **MUST** be able to save and load projects and custom subcircuit definitions using either browser `IndexedDB` or `localStorage`. |
| **REQ-STOR-002** | **UI Preferences Persistence** | User interface preferences (grid visibility, snap toggle, default storage backend, panel states, theme) **MAY** be persisted in `localStorage`. |
| **REQ-STOR-003** | **Self-Contained JSON Export & Import** | Exporting a project **MUST** produce a standalone `.json` file bundling the root schematic along with all transitive custom subcircuit definitions it uses, and importing a `.json` bundle **MUST** restore both into the selected local storage backend. |
| **REQ-STOR-004** | **Graceful `localStorage` Quota Handling** | When saving a project to `localStorage` exceeds the browser's ~5MB storage quota (`QuotaExceededError`), the application **MUST** fail gracefully without crashing or corrupting previously saved entries, and **MUST** display a clear error message offering to save to `IndexedDB` or export as a `.json` file instead. |
| **REQ-STOR-005** | **Static Sample Manifest & Bundle Endpoint** | The application **MUST** serve a static JSON manifest at `/samples/manifest.json` and per-sample `ProjectBundleV1` JSON payloads (**REQ-STOR-003**) at `/samples/<slug>.json` with `application/json` MIME type, resolving relative asset paths against Vite `BASE_URL` while rejecting protocol schemes, query/hash injections, and `..` path traversal. Sample catalog and bundle loaders **MUST** validate manifest entries (`schemaVersion: 1`, unique slug `id`, `title`, `description`, `path`, optional `docPath`), support injectable `fetchFn` for headless/Node testing without runtime `node:fs` imports (**ARCH-001**), cancel/ignore stale overlapping fetches (`AbortController`, request tokens, `sessionEpoch`), pause any running simulation, and activate each loaded sample as a clean in-memory working copy (`isDirty === false`, `lastSavedAt = null`, clean `title`) without writing to `IndexedDB` or `localStorage` until the user explicitly saves (**REQ-STOR-001**, **REQ-STOR-004**). |
| **REQ-STOR-006** | **Curated Sample Circuits & Documentation** | The repository **MUST** ship four curated, self-contained sample circuits (`8-bit-adder-with-gates`, `8-bit-counter-with-gates`, `flip-flops-with-gates`, `7-segment-encoder`) built exclusively from supported catalog primitives (**REQ-COMP-001**) and accompanied by an index and per-sample requirements documentation under `docs/samples/`. Each curated sample **MUST** use `anno_box` and `anno_label` organizational annotations (**REQ-EDIT-009**) to explain functional circuit regions and **MUST** pass automated E2E behavioral verification against its documented requirements. |
| **REQ-STOR-007** | **Compact Memory Image Persistence** | `mem_rw_64k` (`readOnly?: boolean`, `initialChunks?: MemoryChunkDto[]`) **MUST** serialize and validate `64 KiB` initial memory contents sparsely using canonical RFC 4648 base64 runs (`offset` in `0..=65535`, decoded length `1..=65536` with `offset + len <= 65536`, splitting non-zero runs separated by `>= 16` zero bytes and omitting `initialChunks` entirely when empty) across `ProjectDocument`, `ProjectBundleV1` (**REQ-STOR-003**), and `FlattenedNetlist`, without bloating empty circuits or forcing per-frame canvas re-renders (**ARCH-005**). |
| **REQ-STOR-008** | **Expanded Curated Sample Circuits** | Strictly after all Phase 8 components (**COMP-022**–**COMP-036**) pass full verification (**REQ-SYS-003**, **REQ-SYS-004**), the repository **MUST** ship two additional annotated (`anno_box`/`anno_label`, **REQ-EDIT-009**) curated sample circuits registered in `/samples/manifest.json` (**REQ-STOR-005**) with per-sample specs in `docs/samples/` and automated E2E behavioral verification: (`SAMPLE-05` `hello-world-memory-display`) looping `"Hello World     \xFF"` from `mem_rw_64k` ROM into `io_ascii_display` and resetting via `gate_and_8` on `0xFF`, and (`SAMPLE-06` `dot-matrix-switch-scanner`) scanning a `16 × 16` grid of `256` `io_switch` toggles through a `mux_4to1_1` tree onto `io_dot_matrix_16`. |

---

## 8. Component Library Rules (`COMP`)

| ID | Title | Specification |
| :--- | :--- | :--- |
| **REQ-COMP-001** | **Normative Component Catalog** | Every built-in component **MUST** implement the `typeId`, visual style, pinout, tick-level signal behavior, and configurable properties specified in [COMPONENTS.md](file:///home/agy/projects/circuits/COMPONENTS.md). |
| **REQ-COMP-002** | **Shared `typeId` Identity** | Each component's `typeId` **MUST** serve as its canonical identifier across UI catalog entries, saved project JSON, and simulation netlists. |
| **REQ-COMP-003** | **Backward-Compatible Catalog Growth** | Adding new `COMP-NNN` definitions to [COMPONENTS.md](file:///home/agy/projects/circuits/COMPONENTS.md) **MUST NOT** break compatibility with saved projects using existing `typeId`s. |
| **REQ-COMP-004** | **Common Component Properties** | Every component instance **MUST** support a common `label: string` property (default `""`) rendered adjacent to the component on the canvas and editable in the Property Inspector (**REQ-UI-003**), without repeating `label` in per-component schemas. |
