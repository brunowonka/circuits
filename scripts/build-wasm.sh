#!/usr/bin/env sh
set -eu

export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
ROOT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$ROOT_DIR"

export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-1}"

if ! command -v wasm-bindgen >/dev/null 2>&1; then
  echo "ERROR: wasm-bindgen CLI is not installed or not on PATH." >&2
  exit 1
fi

echo "=== Building sim-wasm (wasm32-unknown-unknown) ==="
cargo build --package sim-wasm --target wasm32-unknown-unknown --release

echo "=== Generating wasm-bindgen ES module bindings ==="
mkdir -p web/src/wasm-pkg
wasm-bindgen \
  --target web \
  --out-dir web/src/wasm-pkg \
  target/wasm32-unknown-unknown/release/sim_wasm.wasm
