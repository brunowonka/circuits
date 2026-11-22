#!/usr/bin/env sh
set -eu

export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
ROOT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$ROOT_DIR"

if [ "${1:-}" = "--static" ]; then
  shift
  exec python3 "$ROOT_DIR/scripts/serve-static.py" "$@"
fi

if command -v npm >/dev/null 2>&1 && [ -d "$ROOT_DIR/web/node_modules" ]; then
  cd "$ROOT_DIR/web"
  exec npm run dev -- "$@"
fi

echo "Notice: npm or web/node_modules not ready; starting temporary COOP/COEP static server instead." >&2
exec python3 "$ROOT_DIR/scripts/serve-static.py" "$@"
