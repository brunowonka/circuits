# Coding Style & Engineering Standards (`CODE_STYLE.md`)

**Companion Documents**:
- [REQUIREMENTS.md](file:///home/agy/projects/circuits/REQUIREMENTS.md) — Normative product & functional requirements
- [ARCHITECTURE.md](file:///home/agy/projects/circuits/ARCHITECTURE.md) — System architecture, repository layout & IPC design
- [COMPONENTS.md](file:///home/agy/projects/circuits/COMPONENTS.md) — Built-in component specifications

---

## 1. Rust Guidelines (`crates/sim-core` & `crates/sim-wasm`)

### 1.1 Dependency Discipline
- **`STYLE-RS-001` — Zero Runtime Dependencies in `sim-core`**: `crates/sim-core` **MUST** have zero `[dependencies]` in `Cargo.toml`, relying strictly on the Rust standard library (`std`). `proptest` is permitted under `[dev-dependencies]` for randomized invariant testing.
- **`STYLE-RS-002` — Minimal FFI Dependencies in `sim-wasm`**: `crates/sim-wasm` **MUST** restrict its dependencies to `sim-core`, `wasm-bindgen`, `serde`, and `serde_json` for JSON netlist deserialization at the Worker boundary.

### 1.2 Semantic Typing & Parse-Don't-Validate
- **`STYLE-RS-003` — Ubiquitous Semantic Newtypes**: Bare primitive integers and booleans (`u32`, `u64`, `usize`, `u8`, `bool`) **MUST NOT** cross module or public API boundaries when representing domain concepts. Use explicit semantic types:
  - `NodeId(u32)` — dense validated node index
  - `ComponentId(u64)` — stable monotonic component identity (`1 ..= (1 << 53) - 1`, JS-safe integer; `0` reserved as empty sentinel) across live hot-reloads
  - `PinIndex(u8)` — component-local pin slot
  - `Tick(u64)` — absolute simulation timestamp
  - `HalfPeriodTicks(NonZeroU64)` — non-zero clock half-period (making zero-period clocks unrepresentable)
  - `LogicLevel` — `#[repr(u8)] enum LogicLevel { Low = 0, High = 1 }`
- **`STYLE-RS-004` — Parse, Don't Validate (`ValidatedNetlist`)**: Raw deserialized netlist inputs **MUST** pass through a fallible constructor (`ValidatedNetlist::try_from(...) -> Result<ValidatedNetlist, NetlistError>`) that proves node-index bounds, pin arity, and clock parameters upfront so core simulation stepping operates on guaranteed-valid invariants without runtime panics.
- **`STYLE-RS-005` — Exhaustive Pattern Matching**: Prefer exhaustive `match` statements without wildcard `_ =>` arms on `ComponentKind` and `LogicLevel` enums so adding a new variant forces compile-time handling everywhere.

### 1.3 Safety, Error Handling & Workspace Lints
- **`STYLE-RS-006` — No Unsafe in Core**: `crates/sim-core` **MUST** declare `#![forbid(unsafe_code)]`.
- **`STYLE-RS-007` — Panic-Free Library Code**: Workspace Clippy lints **MUST** enforce `clippy::unwrap_used = "deny"` and `clippy::expect_used = "deny"` across all non-test library targets. Recoverable or boundary failures **MUST** return descriptive `Result<T, E>` domain errors (`#[cfg(test)]` modules may allow `unwrap`/`expect` for concise assertions).
- **`STYLE-RS-008` — Formatting & Clippy Cleanliness**: All Rust crates **MUST** pass `cargo fmt --check` and `cargo clippy --workspace --all-targets -- -D warnings` with zero warnings.

---

## 2. TypeScript & Svelte Guidelines (`web/`)

- **`STYLE-TS-001` — Strict Compiler Configuration**: `tsconfig.json` **MUST** enable `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, and `noImplicitOverride: true`.
- **`STYLE-TS-002` — Branded Domain Identifiers**: `web/src/core/` **MUST** use branded TypeScript types (`NodeId`, `ComponentId`, `WireId`, `SubcircuitId`, `GridX`, `GridY`) mirroring Rust's semantic newtypes to prevent accidental ID mix-ups at compile time (`ComponentId` is a branded `number` allocated monotonically in `1 .. Number.MAX_SAFE_INTEGER` so it serializes losslessly as a plain JSON number into Rust's `ComponentId(u64)`).
- **`STYLE-TS-003` — Pure Headless `core/` Boundary**: Files under `web/src/core/` **MUST NOT** import `svelte`, `pixi.js`, `window`, or `document` APIs. Rendering (`web/src/renderer/`), Worker IPC (`web/src/worker/`), storage (`web/src/storage/`), and UI (`web/src/ui/`) depend inward on `core/`, never the reverse.
- **`STYLE-TS-004` — Unified Formatting & Linting**: TypeScript and Svelte code **MUST** pass `biome check` (`@biomejs/biome`), `svelte-check`, and `tsc --noEmit` with zero errors or warnings.

---

## 3. Testing & Verification Standards

- **`STYLE-TEST-001` — Rust Unit & Timing Suites**: `crates/sim-core` **MUST** include unit and multi-tick waveform tests covering:
  - Every `COMP-NNN` component in [COMPONENTS.md](file:///home/agy/projects/circuits/COMPONENTS.md).
  - Asynchronous feedback loops (cross-coupled `NAND`/`NOR` SR latches, `NOT` ring oscillators).
  - Engine clock scheduling and $O(1)$ idle fast-forwarding.
  - Live hot-reload state preservation for unchanged `ComponentId`s and state reset for changed/removed components.
  - Invalid netlist rejection cases (`NetlistError` variants).
- **`STYLE-TEST-002` — Rust Property-Based Invariants (`proptest`)**: `crates/sim-core` **MUST** maintain `proptest` suites verifying simulation determinism across identical runs, zero-tick step idempotency, and equivalence between continuous runs vs. split `advance_ticks` batches.
- **`STYLE-TEST-003` — Frontend Headless Suites (`Vitest`)**: `web/` **MUST** maintain Vitest unit suites covering Manhattan wire net-merging/splitting, T-junction detection, rubber-banding dogleg routing on drag, multi-driver contention detection, recursive subcircuit flattening and cycle rejection, Undo/Redo command invertibility, `localStorage` quota-exceeded graceful rollback/error handling, and `SharedArrayBuffer` `Atomics` ring-buffer operations.
- **`STYLE-TEST-004` — Portable Shell Scripts**: Top-level POSIX shell scripts under `./scripts/` (wired to `web/package.json` `npm` scripts) **MUST** provide single-command execution for Wasm builds (`build-wasm.sh`), dev server startup (`dev.sh`), formatting, and full Rust + TypeScript verification (`check.sh`) without requiring `make` or `just`.
