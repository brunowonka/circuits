# Build, Test & Development Guide (`DEVELOPMENT.md`)

**Companion Documents**:
- [AGENTS.md](AGENTS.md) — High-level repository context & documentation map
- [CODE_STYLE.md](CODE_STYLE.md) — Normative Rust & TypeScript coding, lint & testing standards (`STYLE-*`)
- [ARCHITECTURE.md](ARCHITECTURE.md) — System stack, module boundaries & Cross-Origin Isolation (`ARCH-006`)
- [PLAN.md](PLAN.md) | [STATUS.md](STATUS.md)

---

## 1. Toolchains & Environment Prerequisites

- **Rust (Stable)**: `rustc`, `cargo`, `rustfmt`, `clippy`, target `wasm32-unknown-unknown`, and `wasm-bindgen` CLI (`$HOME/.cargo/bin` and `$HOME/.local/bin` are automatically prepended by `./scripts/*.sh`).
- **Frontend**: Node.js LTS and `npm` (dependencies managed in `web/`).
- **Resource Defaults**: Top-level scripts default to `CARGO_BUILD_JOBS=1` and `NODE_OPTIONS=--max-old-space-size=1024` (override via environment variables when desired).
- **Cross-Origin Isolation (`ARCH-006`)**: `SharedArrayBuffer` requires `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. Both `web/vite.config.ts` (dev & preview) and `scripts/serve-static.py` emit these headers automatically.

---

## 2. Primary Repository Scripts (`./scripts/`)

Run these portable POSIX scripts from the repository root (`STYLE-TEST-004`):

| Task | Command | What It Runs |
| :--- | :--- | :--- |
| **Full Verification Gate** | `./scripts/check.sh` | `cargo fmt --check`, `cargo clippy -D warnings`, `cargo test --workspace`, `sim-wasm` `wasm32-unknown-unknown` check, and `web` `npm run check` (Biome + `svelte-check` + `tsc` + Vitest). |
| **Build Wasm Package** | `./scripts/build-wasm.sh` | Builds `crates/sim-wasm` (`--release`, `wasm32-unknown-unknown`) and generates `wasm-bindgen` ES module bindings into `web/src/wasm-pkg/`. |
| **Start Dev Server** | `./scripts/dev.sh` | Launches the Vite dev server in `web/` (falls back to `scripts/serve-static.py` if `node_modules` is absent). |
| **Static COOP/COEP Server** | `./scripts/dev.sh --static` | Serves `web/dist` (or `web/public`) via `scripts/serve-static.py` with Cross-Origin Isolation headers (`--host`, `--port`, `--dir` supported). |

---

## 3. Targeted Rust Commands (Repo Root)

```bash
# Format all Rust crates / verify formatting
cargo fmt --all
cargo fmt --all -- --check

# Lint all workspace targets (unwrap/expect and unsafe are denied in library code)
cargo clippy --workspace --all-targets -- -D warnings

# Run all Rust unit & property-based tests (or filter a specific test)
cargo test --workspace
cargo test -p sim-core <test_name>

# Verify Wasm FFI crate compiles for the browser target
cargo check --package sim-wasm --target wasm32-unknown-unknown
```

---

## 4. Targeted Frontend Commands (`web/`)

Run from `/home/agy/projects/circuits/web` (or pass `--prefix web` from the root):

```bash
# Install dependencies (first-time setup or after package.json changes)
npm install

# Combined frontend gate (Biome lint + svelte-check + tsc + Vitest)
npm run check

# Individual checks & formatting
npm run lint          # biome check src vite.config.ts
npm run format        # biome format --write src vite.config.ts
npm run typecheck     # svelte-check --tsconfig ./tsconfig.json && tsc --noEmit
npm run test          # vitest run (or: npx vitest run <path-or-pattern>)

# Build & preview production bundle
npm run build
npm run preview
```

---

## 5. Persona-Based Agent Skills

Additional workflow and review gates are encapsulated in persona-based agent skills under `.agents/skills/` and loaded on demand when relevant to the task.
