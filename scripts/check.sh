#!/usr/bin/env sh
set -eu

export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
ROOT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$ROOT_DIR"

export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-1}"
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=256}"

if ! command -v cargo >/dev/null 2>&1 || ! rustc --version >/dev/null 2>&1; then
  echo "ERROR: Active Rust toolchain (rustc/cargo) is not configured yet." >&2
  exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "ERROR: Node.js / npm is not installed yet." >&2
  exit 1
fi

echo "=== [1/5] Rust Formatting (cargo fmt) ==="
cargo fmt --all -- --check

echo "=== [2/5] Rust Lints (cargo clippy) ==="
cargo clippy --workspace --all-targets -- -D warnings

echo "=== [3/5] Rust Unit Tests (cargo test) ==="
cargo test --workspace

echo "=== [4/5] Rust Wasm Target Check (wasm32-unknown-unknown) ==="
cargo check --package sim-wasm --target wasm32-unknown-unknown

echo "=== [5/5] Frontend Biome, Svelte, TypeScript & Vitest Checks ==="
cd "$ROOT_DIR/web"
npm run check
