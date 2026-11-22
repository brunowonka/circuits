#!/usr/bin/env sh
set -eu

export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
ROOT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$ROOT_DIR"

export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-1}"

echo "=== Building sim-wasm (wasm32-unknown-unknown) ==="
cargo build --package sim-wasm --target wasm32-unknown-unknown --release

echo "=== Generating wasm-bindgen ES module bindings ==="
mkdir -p web/src/wasm-pkg
wasm-bindgen \
  --target web \
  --out-dir web/src/wasm-pkg \
  target/wasm32-unknown-unknown/release/sim_wasm.wasm
