#!/usr/bin/env sh
set -eu

export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
ROOT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$ROOT_DIR"

export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-1}"
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=1024}"
BASE_URL="${BASE_URL:-./}"

usage() {
  echo "Usage: $0 <user@host:/remote/path/> [rsync-options...]" >&2
  echo "Example: $0 root@brunodalbo.com:/www/circuits/" >&2
  echo "Environment: BASE_URL (default: ./)" >&2
}

if [ "$#" -lt 1 ] || [ "$1" = "-h" ] || [ "$1" = "--help" ]; then
  usage
  [ "$#" -ge 1 ] && exit 0
  exit 1
fi

DEST="$1"
shift

for cmd in npm rsync ssh; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "ERROR: '$cmd' is not installed or not on PATH." >&2
    exit 1
  fi
done

echo "=== [1/3] Building Wasm package ==="
"$ROOT_DIR/scripts/build-wasm.sh"

echo "=== [2/3] Building production frontend (base: $BASE_URL) ==="
if [ ! -d "$ROOT_DIR/web/node_modules" ]; then
  npm --prefix "$ROOT_DIR/web" install
fi
npm --prefix "$ROOT_DIR/web" run build -- --base="$BASE_URL"

if [ ! -f "$ROOT_DIR/web/dist/index.html" ]; then
  echo "ERROR: Build did not produce web/dist/index.html." >&2
  exit 1
fi

echo "=== [3/3] Syncing web/dist/ to $DEST ==="
rsync -avz --delete -e ssh "$@" "$ROOT_DIR/web/dist/" "$DEST"

echo "=== Publish complete ==="
