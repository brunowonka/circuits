# System Architecture (`ARCHITECTURE.md`)

**Companion Documents**:
- [REQUIREMENTS.md](file:///home/agy/projects/circuits/REQUIREMENTS.md) — Normative product & functional requirements
- [IPC_PROTOCOL.md](file:///home/agy/projects/circuits/IPC_PROTOCOL.md) — Normative UI ↔ Simulation Worker wire schema, `SharedArrayBuffer` byte layout & `Atomics` SPSC protocol
- [COMPONENTS.md](file:///home/agy/projects/circuits/COMPONENTS.md) — Built-in component specifications
- [CODE_STYLE.md](file:///home/agy/projects/circuits/CODE_STYLE.md) — Coding standards, semantic typing, lints & testing gates

---

## 1. Technology Stack

| Layer | Choice | Architectural Role |
| :--- | :--- | :--- |
| **Simulation Core** | **Stable Rust (`crates/sim-core`)** | Pure, zero-dependency event-driven digital simulation library; natively testable with `cargo test`. |
| **Wasm Boundary** | **Rust + `wasm-bindgen` (`crates/sim-wasm`)** | Thin FFI wrapper deserializing JSON netlists (`serde_json`) into validated `sim-core` types. |
| **Execution & IPC** | **Dedicated Web Worker + `SharedArrayBuffer` (`Atomics`)** | Isolates MHz simulation stepping from main-thread UI/rendering; exposes node states, peripheral VRAM, telemetry, and a lock-free input queue without `postMessage` copying. |
| **Build & Language** | **Vite + TypeScript** | Dev/build pipeline configured with COOP/COEP headers, native Worker + Wasm bundling, and strict static types. |
| **UI Chrome** | **Svelte 5** | Reactive chrome for parts palette, simulation transport bar, property inspector, and project manager. |
| **Schematic & Hardware Canvas** | **PixiJS v8 (WebGL2 / WebGPU)** | Batched 2D GPU rendering: cached geometry with per-frame `.tint` updates, additive light glow for LEDs/displays, and direct `Uint8Array` → WebGL texture uploads for screens. |
| **Persistence** | **`IndexedDB` + `localStorage` (UI Prefs) + JSON** | Projects and custom subcircuit libraries persist exclusively in `IndexedDB`, lightweight UI preferences live in `localStorage`, and `.json` bundles handle portable import/export. |

---

## 2. System Data-Flow & Threading Diagram

```mermaid
flowchart TB
    subgraph MainThread["Browser Main Thread (60fps UI & Render)"]
        Svelte["Svelte 5 Chrome<br/>(Palette, Toolbar, Inspector, Projects)"]
        Editor["Headless TS Core (web/src/core)<br/>(Manhattan Grid, Subcircuit Flattener, Compiler)"]
        Pixi["PixiJS v8 WebGL2 Renderer<br/>(Tint Wires/LEDs, Upload Screen Textures)"]
        IDB[("IndexedDB + JSON<br/>(Projects & Custom Parts DB)")]
        Prefs[("localStorage<br/>(UI Preferences Only)")]
    end

    subgraph SAB["SharedArrayBuffer Arena"]
        Nodes["Node States (Uint8Array: 0/1)"]
        VRAM["Peripheral Buffers (Screen/Matrix VRAM)"]
        InputQ["Lock-Free Input Ring Buffer (Atomics)"]
        Telemetry["Tick Counter & Achieved Hz"]
    end

    subgraph SimWorker["Dedicated Simulation Web Worker"]
        Wasm["Rust / Wasm Engine (sim-wasm + sim-core)<br/>(Event-Driven Unit-Delay + Clock Scheduler)"]
    end

    Svelte <--> Editor
    Svelte <--> Prefs
    Editor <--> IDB
    Editor -- "Hot-Swap Flattened JSON Netlist (on edit)" --> Wasm
    Pixi -- "Actuator Click (Switch/Button)" --> InputQ
    InputQ -- "Drain Input Events" --> Wasm
    Wasm -- "~60Hz Slice Copy (Active Nodes & VRAM)" --> Nodes
    Wasm --> VRAM
    Wasm --> Telemetry
    Nodes -- "Zero-Copy Read" --> Pixi
    VRAM -- "texSubImage2D" --> Pixi
    Telemetry --> Svelte
```

---

## 3. Canonical Repository Layout

```text
circuits/
├── .agents/
│   └── skills/
│       ├── pm/                # Workspace skill for driving PLAN.md & auditing STATUS.md
│       └── tech-lead/         # Workspace skill for code audits & architecture/style verification
├── Cargo.toml                 # Workspace root ([workspace], [workspace.lints])
├── crates/
│   ├── sim-core/              # Pure Rust simulation engine (0 runtime deps; proptest dev-dep)
│   └── sim-wasm/              # Thin wasm-bindgen + serde/serde_json FFI boundary
├── scripts/                   # Portable POSIX shell scripts (build-wasm, dev, test, check)
├── web/                       # Vite + TypeScript + Svelte 5 + PixiJS v8 application
│   ├── package.json
│   ├── biome.json
│   └── src/
│       ├── core/              # Headless TS domain (branded IDs, schematic, router, compiler, history)
│       ├── worker/            # Simulation Web Worker, SharedArrayBuffer arena & Atomics queue
│       ├── renderer/          # PixiJS v8 WebGL2 geometry cache, tinting & peripheral textures
│       ├── storage/           # IndexedDB project persistence, localStorage UI prefs & portable JSON bundles
│       └── ui/                # Svelte 5 chrome (palette, transport bar, inspector, modals)
├── PLAN.md                    # Active roadmap, milestones & next planned steps
├── STATUS.md                  # 1-to-1 requirement implementation & test tracker
├── REQUIREMENTS.md            # Normative functional & product requirements
├── ARCHITECTURE.md            # System architecture, threading & IPC specification
├── IPC_PROTOCOL.md            # Normative UI ↔ Worker netlist, SAB byte layout & Atomics spec
├── COMPONENTS.md              # Normative built-in component catalog
└── CODE_STYLE.md              # Coding style, semantic typing, lints & testing standards
```

---

## 4. Architectural Invariants (`ARCH`)

| ID | Title | Specification |
| :--- | :--- | :--- |
| **ARCH-001** | **Client-Only Execution** | All editing, compilation, simulation, rendering, and storage run inside the browser with no backend server dependency. |
| **ARCH-002** | **Stable Rust Compilation** | Rust crates compile on the **stable** Rust toolchain (`wasm32-unknown-unknown`) without requiring nightly `-Z build-std`. |
| **ARCH-003** | **Visual vs. Simulation Separation** | `sim-core` and `sim-wasm` have zero knowledge of 2D coordinates, rotations, wire waypoints, UI styling, or subcircuit hierarchy; the frontend flattens schematics into primitive components and dense `0..N-1` `NodeId`s before upload, stripping non-electrical schematic metadata such as `ComponentParams.pinned` before `FlattenedNetlist` and applying `PlacedComponent.isolatedPins` pin-to-net union isolation during `compileSchematic()` without altering `sim-core`. |
| **ARCH-004** | **Headless Frontend Core** | `web/src/core/` owns schematic data structures, Manhattan routing, rubber-banding, subcircuit flattening, netlist compilation, and Undo/Redo without importing Svelte, PixiJS, or DOM APIs. |
| **ARCH-005** | **Geometry Caching & GPU Tinting** | PixiJS builds component bodies, wire paths, LED lenses, and display segments once on placement/edit in tintable white geometry; 60fps simulation frames only mutate GPU `.tint` / alpha values and stream dirty VRAM textures (sharing `io_dot_matrix_16`'s `BufferImageSource` + `Texture` between world and corner HUD sprites), while corner-HUD pinned IO cards render upright at `100%` scale inside screen-space `pinnedHudLayer` (3rd child of `stage`) across `1%–400%` zoom when `pinnedEnabled` is `true` using pre-allocated card frames/backdrops, off-screen `updateLiveSignals()` culling exemption, and zero per-frame allocations. |
| **ARCH-006** | **Cross-Origin Isolation** | Vite dev/preview servers and production static hosting emit `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` headers so `SharedArrayBuffer` is enabled. |

---

## 5. Worker Execution & Zero-Copy IPC Design (`IPC`)

*(Normative byte-level offsets, control message unions, and `Atomics` memory-ordering sequences are specified in [IPC_PROTOCOL.md](file:///home/agy/projects/circuits/IPC_PROTOCOL.md).)*

| ID | Title | Specification |
| :--- | :--- | :--- |
| **IPC-001** | **Dedicated Simulation Worker** | The Wasm simulation instance runs inside a dedicated Web Worker so multi-megahertz tick batches never block main-thread input handling or 60fps PixiJS rendering. |
| **IPC-002** | **SharedArrayBuffer Arena** | A JS-allocated `SharedArrayBuffer` arena is shared between the Main Thread and the Worker, eliminating per-frame `postMessage` serialization. |
| **IPC-003** | **Node State Slice** | A contiguous `Uint8Array` view (`node_states`) in the arena maps `node_states[nodeId]` directly to `0` or `1`. |
| **IPC-004** | **Peripheral VRAM Slices** | Dedicated byte slices in the arena back high-bandwidth peripherals (dot matrices, RGB framebuffer screens) for direct `texSubImage2D` WebGL texture updates. |
| **IPC-005** | **Worker Frame Sync (Growth-Safe)** | At ~60Hz display cadence, the Worker copies active node states and dirty peripheral buffers from Wasm linear memory into the `SharedArrayBuffer` arena, shielding the Main Thread from Wasm `memory.grow()` buffer detachment while keeping Rust on stable Cargo. |
| **IPC-006** | **Lock-Free Input Ring Buffer** | Main-thread interactive pokes (button press/release, switch toggle) write into an `Atomics` single-producer single-consumer ring buffer in the `SharedArrayBuffer`, drained by the Worker prior to each tick batch. |
| **IPC-007** | **Live Telemetry Header** | Atomic header slots in the `SharedArrayBuffer` publish elapsed tick count, achieved tick rate (Hz/MHz), and run/pause status for Svelte UI display. |
