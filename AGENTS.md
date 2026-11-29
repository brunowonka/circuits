# Circuits — Repository Context (`AGENTS.md`)

**Circuits** is a browser-native digital logic schematic editor and event-driven binary circuit simulator. Everything runs client-side: a stable-Rust WebAssembly simulation engine executes inside a dedicated Web Worker and communicates with a 60fps Svelte 5 UI and PixiJS v8 WebGL2/WebGPU canvas over a zero-copy `SharedArrayBuffer` + `Atomics` arena.

## Repository Layout & Strict Boundaries

- `crates/sim-core/` — Pure Rust unit-delay event simulation engine (`#![forbid(unsafe_code)]`, **zero** runtime dependencies, zero UI/coordinate/hierarchy concepts).
- `crates/sim-wasm/` — Thin `wasm-bindgen` + `serde`/`serde_json` FFI boundary around `sim-core`.
- `web/src/core/` — Pure headless TypeScript domain (branded IDs, schematic graph, Manhattan router, subcircuit flattener, netlist compiler, Undo/Redo). **Must never** import Svelte, PixiJS, Worker, UI, Renderer, or DOM APIs.
- `web/src/worker/` — Dedicated Simulation Web Worker, `SharedArrayBuffer` arena, `Atomics` SPSC input ring buffer, and Main-Thread RPC/telemetry client.
- `web/src/renderer/` — PixiJS v8 cached-geometry schematic renderer (60fps updates mutate GPU `.tint`/alpha and dirty VRAM textures rather than rebuilding geometry).
- `web/src/ui/` & `web/src/storage/` — Svelte 5 CAD chrome (palette, transport bar, inspector, modals), `IndexedDB` + `.json` bundle project persistence, and `localStorage` UI preferences.
- `scripts/` — Portable shell and Python scripts for Wasm builds, dev servers, and verification gates.
- `decision-log/` — Monotonically numbered architectural & implementation decision logs indexed across project phases.

## Documentation Map (Read on Demand)

Do not load every specification upfront; read only the documents relevant to your current task:

| Task or Topic | Document to Read |
| :--- | :--- |
| Active phase, roadmap & next actionable slice | [PLAN.md](PLAN.md) |
| Live requirement checklist & test evidence (`120` IDs) | [STATUS.md](STATUS.md) |
| Chronological decision log, phase-by-phase trade-offs & resolved ambiguities | [decision-log/README.md](decision-log/README.md) |
| Build, test, lint & dev server commands | [DEVELOPMENT.md](DEVELOPMENT.md) |
| UI/UX low-fidelity wireframes, modal flows & component spec sheets | [docs/wireframes/README.md](docs/wireframes/README.md) |
| Stack, module boundaries & threading invariants (`ARCH-*`, `IPC-*`) | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Main Thread ↔ Worker `postMessage`, netlist JSON & `SharedArrayBuffer` byte spec | [IPC_PROTOCOL.md](IPC_PROTOCOL.md) |
| Product & functional requirements (`REQ-*`) | [REQUIREMENTS.md](REQUIREMENTS.md) |
| Built-in gates, inputs & indicator specifications (`COMP-*`) | [COMPONENTS.md](COMPONENTS.md) |
| Rust & TypeScript semantic typing, lint & test rules (`STYLE-*`) | [CODE_STYLE.md](CODE_STYLE.md) |

## Dev Server (Vite on `localhost` Only)

To stand up the Vite dev server from the repository root:

1. **Build Wasm bindings** (required on a fresh checkout/worktree or after Rust changes):
   ```sh
   ./scripts/build-wasm.sh
   ```
2. **Install frontend dependencies** (required if `web/node_modules/` does not exist; otherwise `./scripts/dev.sh` falls back to `scripts/serve-static.py` instead of Vite):
   ```sh
   npm --prefix web install
   ```
3. **Start Vite listening on `localhost` only** (COOP/COEP headers for `SharedArrayBuffer` are configured in [web/vite.config.ts](web/vite.config.ts)):
   ```sh
   ./scripts/dev.sh --host localhost
   ```
   (Equivalent to `npm --prefix web run dev -- --host localhost`. Never pass `--host 0.0.0.0` or bare `--host`.)
