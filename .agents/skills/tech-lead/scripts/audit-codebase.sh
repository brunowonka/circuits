#!/usr/bin/env bash
set -euo pipefail

# Automated architectural boundary, dependency, lint, and test guardrail checker
# for the circuits repository (used by the 'tech-lead' skill).

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
cd "$ROOT_DIR"

FAILURES=0

pass() { printf "  [PASS] %s\n" "$1"; }
skip() { printf "  [SKIP] %s\n" "$1"; }
fail() { printf "  [FAIL] %s\n" "$1" >&2; FAILURES=$((FAILURES + 1)); }

echo "=== Tech Lead Automated Codebase Audit ==="

# 1. Spec & STATUS.md parity check (if pm audit script exists)
echo "--- 1. Specification & Tracker Parity ---"
if [[ -x ".agents/skills/pm/scripts/audit-status.sh" ]]; then
  if .agents/skills/pm/scripts/audit-status.sh >/dev/null; then
    pass "STATUS.md has 100% ID parity with normative specs"
  else
    fail "STATUS.md is out of sync with normative specs (run .agents/skills/pm/scripts/audit-status.sh)"
  fi
fi

# 2. Rust Workspace & Dependency Rules (STYLE-RS-001, STYLE-RS-002, STYLE-RS-006, STYLE-RS-007)
echo "--- 2. Rust Architecture & Style Guardrails ---"
if [[ -f "crates/sim-core/Cargo.toml" ]]; then
  # Extract lines under [dependencies] up to the next [section]
  CORE_DEPS="$(awk '
    /^\[dependencies\]/ { in_deps=1; next }
    /^\[/ { in_deps=0 }
    in_deps && $0 !~ /^[[:space:]]*(#|$)/ { print }
  ' crates/sim-core/Cargo.toml)"
  if [[ -z "$CORE_DEPS" ]]; then
    pass "STYLE-RS-001: crates/sim-core has zero runtime [dependencies]"
  else
    fail "STYLE-RS-001: crates/sim-core/Cargo.toml contains forbidden runtime dependencies: $CORE_DEPS"
  fi

  if [[ -f "crates/sim-core/src/lib.rs" ]] && grep -q '#!\[forbid(unsafe_code)\]' crates/sim-core/src/lib.rs; then
    pass "STYLE-RS-006: crates/sim-core/src/lib.rs declares #![forbid(unsafe_code)]"
  else
    fail "STYLE-RS-006: crates/sim-core/src/lib.rs is missing #![forbid(unsafe_code)]"
  fi

  # Check for unauthorized lint bypasses in non-test files
  BYPASSES="$(grep -rnE 'allow\(clippy::(unwrap_used|expect_used)\)' crates/sim-core/src/ 2>/dev/null | grep -v 'tests' || true)"
  if [[ -z "$BYPASSES" ]]; then
    pass "STYLE-RS-007: No unwrap_used/expect_used lint bypasses in sim-core library code"
  else
    fail "STYLE-RS-007: Found unwrap/expect lint bypass in sim-core: $BYPASSES"
  fi
else
  skip "crates/sim-core not scaffolded yet"
fi

if [[ -f "crates/sim-wasm/Cargo.toml" ]]; then
  DISALLOWED_WASM_DEPS="$(awk '
    /^\[dependencies\]/ { in_deps=1; next }
    /^\[/ { in_deps=0 }
    in_deps && $0 !~ /^[[:space:]]*(#|$)/ {
      split($0, parts, "=")
      gsub(/[[:space:]]/, "", parts[1])
      if (parts[1] != "" && parts[1] != "sim-core" && parts[1] != "wasm-bindgen" && parts[1] != "serde" && parts[1] != "serde_json") {
        print parts[1]
      }
    }
  ' crates/sim-wasm/Cargo.toml)"
  if [[ -z "$DISALLOWED_WASM_DEPS" ]]; then
    pass "STYLE-RS-002: crates/sim-wasm dependencies strictly limited to allowed FFI set"
  else
    fail "STYLE-RS-002: crates/sim-wasm has disallowed dependencies: $DISALLOWED_WASM_DEPS"
  fi
else
  skip "crates/sim-wasm not scaffolded yet"
fi

if [[ -f "Cargo.toml" ]]; then
  if grep -q 'unwrap_used' Cargo.toml && grep -q 'expect_used' Cargo.toml; then
    pass "STYLE-RS-007: Root Cargo.toml configures clippy unwrap_used & expect_used lints"
  else
    fail "STYLE-RS-007: Root Cargo.toml is missing workspace lints for unwrap_used / expect_used"
  fi
else
  skip "Root Cargo.toml not scaffolded yet"
fi

# 3. Frontend Headless Core & Config Guardrails (ARCH-004, ARCH-006, STYLE-TS-001, STYLE-TS-003)
echo "--- 3. Frontend Architecture & TypeScript Guardrails ---"
if [[ -d "web/src/core" ]]; then
  FORBIDDEN_IMPORTS="$(grep -rnE "(from ['\"](svelte|pixi\.js|\.\./renderer|\.\./ui|\.\./worker)|window\.|document\.)" web/src/core/ 2>/dev/null || true)"
  if [[ -z "$FORBIDDEN_IMPORTS" ]]; then
    pass "ARCH-004 / STYLE-TS-003: web/src/core/ has zero Svelte, PixiJS, UI, Renderer, or DOM imports"
  else
    fail "ARCH-004 / STYLE-TS-003: Forbidden non-headless dependency in web/src/core/: $FORBIDDEN_IMPORTS"
  fi
else
  skip "web/src/core not scaffolded yet"
fi

if [[ -f "web/tsconfig.json" ]]; then
  MISSING_TS_FLAGS=()
  for flag in '"strict"' '"noUncheckedIndexedAccess"' '"exactOptionalPropertyTypes"' '"noImplicitOverride"'; do
    if ! grep -q "$flag" web/tsconfig.json; then
      MISSING_TS_FLAGS+=("$flag")
    fi
  done
  if [[ "${#MISSING_TS_FLAGS[@]}" -eq 0 ]]; then
    pass "STYLE-TS-001: web/tsconfig.json enables all required strict compiler flags"
  else
    fail "STYLE-TS-001: web/tsconfig.json missing flags: ${MISSING_TS_FLAGS[*]}"
  fi
else
  skip "web/tsconfig.json not scaffolded yet"
fi

if [[ -f "web/vite.config.ts" ]]; then
  if grep -q "Cross-Origin-Opener-Policy" web/vite.config.ts && grep -q "Cross-Origin-Embedder-Policy" web/vite.config.ts; then
    pass "ARCH-006: web/vite.config.ts configures COOP/COEP headers for SharedArrayBuffer"
  else
    fail "ARCH-006: web/vite.config.ts is missing COOP/COEP headers"
  fi
else
  skip "web/vite.config.ts not scaffolded yet"
fi

# 4. Full Verification Suite (./scripts/check.sh)
echo "--- 4. Build, Lint & Test Suite Execution ---"
if [[ -x "scripts/check.sh" ]]; then
  if ./scripts/check.sh; then
    pass "STYLE-TEST-004: ./scripts/check.sh passed all Rust & TypeScript gates"
  else
    fail "STYLE-TEST-004: ./scripts/check.sh reported errors"
  fi
else
  skip "scripts/check.sh not scaffolded yet"
fi

echo "=========================================="
if [[ "$FAILURES" -eq 0 ]]; then
  echo "AUDIT RESULT: PASS (0 automated guardrail violations)"
  exit 0
else
  echo "AUDIT RESULT: FAIL ($FAILURES violation(s) detected)" >&2
  exit 1
fi
